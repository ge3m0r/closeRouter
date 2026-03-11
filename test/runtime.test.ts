import { beforeEach, describe, expect, it } from 'vitest'
import type { ProviderDescriptor } from '../packages/core/src/index.js'
import { ModelRegistry } from '../packages/registry/src/index.js'
import {
  createProvidersFromConfig,
  enrichCapabilities,
  filterModelsForTenant,
  getProviderHealthStatuses,
  getProviderHealthTracker,
  getTenantPolicy,
  normalizeResponsesRequest,
  readProviderOverrides,
  resolveRequestModel,
} from '../packages/gateway/src/runtime.js'

function makeRequest(headers: Record<string, string>) {
  return { headers } as never
}

const providers: ProviderDescriptor[] = [
  {
    id: 'openai',
    type: 'openai-compatible',
    apiKeyEnv: 'OPENAI_API_KEY',
    baseUrl: 'https://api.openai.com',
  },
  {
    id: 'deepseek',
    type: 'openai-compatible',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    baseUrl: 'https://api.deepseek.com',
  },
  {
    id: 'anthropic',
    type: 'anthropic',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    baseUrl: 'https://api.anthropic.com',
  },
]

function createRegistry() {
  const registry = new ModelRegistry()
  registry.register({
    id: 'default-chat',
    family: 'chat',
    provider: 'openai',
    providerModelId: 'gpt-4.1-mini',
    capabilities: ['chat'],
    default: true,
    priority: 1,
    contextWindow: 200_000,
    pricing: {
      inputPer1M: 5,
      outputPer1M: 15,
    },
  })
  registry.register({
    id: 'fast-chat',
    family: 'chat',
    provider: 'deepseek',
    providerModelId: 'deepseek-chat',
    capabilities: ['chat'],
    priority: 2,
    contextWindow: 64_000,
    pricing: {
      inputPer1M: 0.5,
      outputPer1M: 1.5,
    },
  })
  registry.register({
    id: 'structured-chat',
    family: 'chat',
    provider: 'anthropic',
    providerModelId: 'claude-3-5-sonnet-latest',
    capabilities: ['chat', 'structured-output'],
    priority: 3,
    contextWindow: 128_000,
    pricing: {
      inputPer1M: 3,
      outputPer1M: 9,
    },
  })
  return registry
}

describe('gateway runtime helpers', () => {
  beforeEach(() => {
    process.env.MODELBANK_OVERRIDE_TENANTS = 'tenant-a,tenant-b'
    process.env.MODELBANK_TENANT_POLICIES = JSON.stringify({
      'tenant-a': {
        allowedModels: ['default-chat'],
        allowedProviders: ['openai'],
        allowProviderOverrides: false,
        defaultModel: 'default-chat',
      },
      'tenant-b': {
        allowedModels: ['fast-chat'],
        allowedProviders: ['deepseek'],
        allowProviderOverrides: true,
        defaultModel: 'fast-chat',
      },
    })
    process.env.OPENAI_API_KEY = 'sk-openai-env'
    process.env.DEEPSEEK_API_KEY = 'sk-deepseek-env'
    process.env.ANTHROPIC_API_KEY = 'sk-anthropic-env'
    delete process.env.MODELBANK_DEFAULT_MODEL
    getProviderHealthTracker().reset()
  })

  it('requires tenant whitelist before allowing provider overrides', () => {
    expect(() =>
      readProviderOverrides(
        makeRequest({
          'x-openai-api-key': 'sk-test',
        }),
        providers,
      ),
    ).toThrow(/tenant/i)
  })

  it('reads legacy and generic provider overrides when tenant is allowed', () => {
    const overrides = readProviderOverrides(
      makeRequest({
        'x-modelbank-tenant-id': 'tenant-b',
        'x-openai-api-key': 'sk-openai',
        'x-openai-base-url': 'https://openai.example.com',
        'x-modelbank-deepseek-api-key': 'sk-deepseek',
        'x-modelbank-deepseek-base-url': 'https://deepseek.example.com',
        'x-anthropic-api-key': 'sk-anthropic',
        'x-anthropic-base-url': 'https://anthropic.example.com',
      }),
      providers,
    )

    expect(overrides.openai?.apiKey).toBe('sk-openai')
    expect(overrides.openai?.baseUrl).toBe('https://openai.example.com')
    expect(overrides.deepseek?.apiKey).toBe('sk-deepseek')
    expect(overrides.deepseek?.baseUrl).toBe('https://deepseek.example.com')
    expect(overrides.anthropic?.apiKey).toBe('sk-anthropic')
    expect(overrides.anthropic?.baseUrl).toBe('https://anthropic.example.com')
  })

  it('blocks provider overrides when tenant policy disallows them', () => {
    expect(() =>
      readProviderOverrides(
        makeRequest({
          'x-modelbank-tenant-id': 'tenant-a',
          'x-openai-api-key': 'sk-test',
        }),
        providers,
      ),
    ).toThrow(/not allowed/i)
  })

  it('creates providers from config and env-backed api keys', () => {
    const runtimeProviders = createProvidersFromConfig(providers)

    expect(runtimeProviders.openai?.name).toBe('openai')
    expect(runtimeProviders.deepseek?.name).toBe('deepseek')
    expect(runtimeProviders.anthropic?.name).toBe('anthropic')
  })

  it('reports provider health snapshots for configured providers', () => {
    const tracker = getProviderHealthTracker()
    tracker.recordFailure('openai', new Error('temporary upstream error'), true)

    const health = getProviderHealthStatuses(providers)
    const openai = health.find((item) => item.provider === 'openai')

    expect(openai?.available).toBe(true)
    expect(openai?.detail).toContain('temporary upstream error')
    expect(openai?.circuitState).toBe('closed')
  })

  it('filters models and resolves default model from tenant policy', () => {
    const registry = createRegistry()
    const visible = filterModelsForTenant(registry.list(), getTenantPolicy('tenant-a'), ['openai'])

    expect(visible).toHaveLength(1)
    expect(visible[0]?.id).toBe('default-chat')

    const request = makeRequest({ 'x-modelbank-tenant-id': 'tenant-b' })
    const resolved = resolveRequestModel({ messages: [{ role: 'user', content: 'hello' }] }, registry, providers, request)
    expect(resolved.model).toBe('fast-chat')
  })

  it('rejects tenant access to forbidden models', () => {
    const registry = createRegistry()
    const request = makeRequest({ 'x-modelbank-tenant-id': 'tenant-a' })

    expect(() =>
      resolveRequestModel({ model: 'fast-chat', messages: [{ role: 'user', content: 'hello' }] }, registry, providers, request),
    ).toThrow(/not allowed/i)
  })

  it('auto-selects a cheaper model for ordinary chat traffic', () => {
    const registry = createRegistry()
    const resolved = resolveRequestModel(
      {
        model: 'auto',
        messages: [{ role: 'user', content: 'hello there' }],
      },
      registry,
      providers,
      makeRequest({}),
    )

    expect(resolved.model).toBe('fast-chat')
    expect(resolved.metadata?.modelbank_selection_mode).toBe('auto')
    expect(resolved.metadata?.modelbank_cost_preference).toBe('balanced')
  })

  it('auto-selects a larger-context model when the request is too large for cheaper options', () => {
    const registry = createRegistry()
    const resolved = resolveRequestModel(
      {
        model: 'auto',
        messages: [{ role: 'user', content: 'large prompt' }],
        maxTokens: 8_000,
        metadata: {
          modelbank_cost_preference: 'low',
          modelbank_estimated_input_tokens: '90000',
        },
      },
      registry,
      providers,
      makeRequest({}),
    )

    expect(resolved.model).toBe('default-chat')
    expect(resolved.metadata?.modelbank_estimated_total_tokens).toBe('98000')
  })

  it('auto-selects a structured-output capable model when required', () => {
    const registry = createRegistry()
    const resolved = resolveRequestModel(
      {
        messages: [{ role: 'user', content: 'return json' }],
        requiredCapabilities: ['structured-output'],
      },
      registry,
      providers,
      makeRequest({}),
    )

    expect(resolved.model).toBe('structured-chat')
    expect(resolved.metadata?.modelbank_selection_reasons).toContain('required capabilities=structured-output')
  })

  it('normalizes responses requests and enriches required capabilities', () => {
    const normalized = normalizeResponsesRequest({
      model: 'smart-latest',
      input: 'hello',
      stream: true,
      tools: [
        {
          type: 'function',
          function: { name: 'ping' },
        },
      ],
    })

    const enriched = enrichCapabilities(normalized)
    expect(enriched.messages[0]?.content).toBe('hello')
    expect(enriched.requiredCapabilities).toContain('streaming')
    expect(enriched.requiredCapabilities).toContain('tools')
  })

  it('resolves a default model from registry metadata or env', () => {
    const registry = createRegistry()

    expect(registry.getDefault().id).toBe('default-chat')
    process.env.MODELBANK_DEFAULT_MODEL = 'fast-chat'
    expect(registry.getDefault().id).toBe('fast-chat')
  })
})
