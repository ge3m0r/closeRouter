import { describe, expect, it } from 'vitest'
import { ProviderHealthTracker, ModelRouter } from '../packages/router/src/index.js'
import { ProviderRequestError, type ChatRequest, type LlmProvider, type ModelDescriptor } from '../packages/core/src/index.js'
import { ModelRegistry } from '../packages/registry/src/index.js'

class FailingProvider implements LlmProvider {
  readonly name = 'openai'
  async listModels() { return [] }
  async chat() { throw new Error('boom') }
}

class AuthFailingProvider implements LlmProvider {
  readonly name = 'openai'
  async listModels() { return [] }
  async chat() { throw new ProviderRequestError(this.name, 'unauthorized', 401) }
}

class WorkingProvider implements LlmProvider {
  constructor(readonly name: string) {}

  async listModels() { return [] }

  async chat(request: ChatRequest, model: ModelDescriptor) {
    return {
      value: {
        id: 'resp_1',
        model: model.id,
        provider: this.name,
        choices: [{ index: 0, finishReason: 'stop', message: { role: 'assistant', content: `ok:${request.model}` } }],
      },
      health: {
        ok: true,
        checkedAt: new Date().toISOString(),
        detail: 'healthy',
      },
    }
  }
}

class FlakyProvider implements LlmProvider {
  readonly name = 'openai'
  private calls = 0

  async listModels() { return [] }

  async chat(request: ChatRequest, model: ModelDescriptor) {
    this.calls += 1
    if (this.calls <= 2) {
      throw new Error('temporary upstream issue')
    }

    return {
      value: {
        id: 'resp_recovered',
        model: model.id,
        provider: this.name,
        choices: [{ index: 0, finishReason: 'stop', message: { role: 'assistant', content: `recovered:${request.model}` } }],
      },
      health: {
        ok: true,
        checkedAt: new Date().toISOString(),
        detail: 'recovered',
      },
    }
  }
}

function createRegistry() {
  const registry = new ModelRegistry()
  registry.register({
    id: 'smart-latest',
    family: 'chat',
    provider: 'openai',
    providerModelId: 'gpt-4.1-mini',
    capabilities: ['chat'],
    routes: [
      { provider: 'openai', providerModelId: 'gpt-4.1-mini', priority: 1 },
      { provider: 'anthropic', providerModelId: 'claude-3-5-sonnet-latest', priority: 2 },
    ],
  })
  return registry
}

describe('ModelRouter', () => {
  it('falls back across route candidates on the same logical model', async () => {
    const router = new ModelRouter(createRegistry(), {
      openai: new FailingProvider(),
      anthropic: new WorkingProvider('anthropic'),
    })

    const result = await router.chat({
      model: 'smart-latest',
      messages: [{ role: 'user', content: 'hello' }],
      metadata: {
        modelbank_selection_mode: 'auto',
        modelbank_selection_reasons: 'cost preference=balanced | selected fast path',
        modelbank_cost_preference: 'balanced',
        modelbank_estimated_input_tokens: '25',
        modelbank_estimated_total_tokens: '400',
      },
    })

    expect(result.provider).toBe('anthropic')
    expect(result.response.choices[0]?.message.content).toBe('ok:smart-latest')
    expect(result.attempts.some((entry) => entry.includes('openai:smart-latest:retryable-failed'))).toBe(true)
    expect(result.routeExplanation.strategy).toContain('latency')
    expect(result.routeExplanation.request.selectionMode).toBe('auto')
    expect(result.routeExplanation.request.costPreference).toBe('balanced')
    expect(result.routeExplanation.request.selectionReasons[0]).toContain('cost preference=balanced')
    expect(result.routeExplanation.candidates[0]?.provider).toBe('openai')
  })

  it('stops fallback on non-retryable provider errors', async () => {
    const router = new ModelRouter(createRegistry(), {
      openai: new AuthFailingProvider(),
      anthropic: new WorkingProvider('anthropic'),
    })

    await expect(router.chat({
      model: 'smart-latest',
      messages: [{ role: 'user', content: 'hello' }],
    })).rejects.toThrow(/non-retryable/i)
  })

  it('opens the circuit after consecutive retryable failures and skips the provider', async () => {
    let now = 0
    const healthTracker = new ProviderHealthTracker({
      failureThreshold: 2,
      cooldownMs: 60_000,
      now: () => now,
    })

    const router = new ModelRouter(createRegistry(), {
      openai: new FailingProvider(),
      anthropic: new WorkingProvider('anthropic'),
    }, {
      healthTracker,
    })

    await router.chat({
      model: 'smart-latest',
      messages: [{ role: 'user', content: 'hello' }],
    })
    now += 1
    const second = await router.chat({
      model: 'smart-latest',
      messages: [{ role: 'user', content: 'hello again' }],
    })
    const third = await router.chat({
      model: 'smart-latest',
      messages: [{ role: 'user', content: 'third request' }],
    })

    expect(second.attempts.some((entry) => entry.includes('openai:smart-latest:retryable-failed'))).toBe(true)
    expect(third.attempts[0]).toContain('openai:smart-latest:circuit-open')
    expect(healthTracker.getSnapshot('openai', true).circuitState).toBe('open')
    expect(third.provider).toBe('anthropic')
  })

  it('prefers a healthier lower-latency provider when dynamic scores beat static priority', async () => {
    const healthTracker = new ProviderHealthTracker()
    healthTracker.recordSuccess('openai', {
      ok: true,
      checkedAt: new Date().toISOString(),
      latencyMs: 900,
      detail: 'slow but healthy',
    })
    healthTracker.recordSuccess('anthropic', {
      ok: true,
      checkedAt: new Date().toISOString(),
      latencyMs: 50,
      detail: 'fast and healthy',
    })

    const router = new ModelRouter(createRegistry(), {
      openai: new WorkingProvider('openai'),
      anthropic: new WorkingProvider('anthropic'),
    }, {
      healthTracker,
    })

    const result = await router.chat({
      model: 'smart-latest',
      messages: [{ role: 'user', content: 'rank by health' }],
    })

    expect(result.provider).toBe('anthropic')
    expect(result.attempts[0]).toContain('anthropic:smart-latest:ok')
  })

  it('allows a provider to recover after cooldown expires', async () => {
    let now = 0
    const healthTracker = new ProviderHealthTracker({
      failureThreshold: 2,
      cooldownMs: 50,
      now: () => now,
    })

    const router = new ModelRouter(createRegistry(), {
      openai: new FlakyProvider(),
      anthropic: new WorkingProvider('anthropic'),
    }, {
      healthTracker,
    })

    await router.chat({ model: 'smart-latest', messages: [{ role: 'user', content: 'one' }] })
    now += 1
    await router.chat({ model: 'smart-latest', messages: [{ role: 'user', content: 'two' }] })
    expect(healthTracker.getSnapshot('openai', true).circuitState).toBe('open')

    now += 100
    const recovered = await router.chat({ model: 'smart-latest', messages: [{ role: 'user', content: 'three' }] })

    expect(recovered.provider).toBe('openai')
    expect(recovered.response.choices[0]?.message.content).toBe('recovered:smart-latest')
    expect(healthTracker.getSnapshot('openai', true).circuitState).toBe('closed')
  })
})
