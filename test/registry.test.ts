import { describe, expect, it } from 'vitest'
import {
  validateModelRegistryConfig,
  validateProviderRegistryConfig,
} from '../packages/registry/src/index.js'

describe('registry config validation', () => {
  it('rejects duplicate default models with file-aware errors', () => {
    expect(() =>
      validateModelRegistryConfig(
        {
          models: [
            {
              id: 'default-chat',
              family: 'chat',
              provider: 'openai',
              providerModelId: 'gpt-4.1-mini',
              capabilities: ['chat'],
              default: true,
            },
            {
              id: 'fast-chat',
              family: 'chat',
              provider: 'deepseek',
              providerModelId: 'deepseek-chat',
              capabilities: ['chat'],
              default: true,
            },
          ],
        },
        'models.json',
      ),
    ).toThrow(/models\.json/i)
  })

  it('rejects invalid provider definitions with field references', () => {
    expect(() =>
      validateProviderRegistryConfig(
        {
          providers: [
            {
              id: 'openai',
              type: 'openai-compatible',
            },
          ],
        },
        'providers.json',
      ),
    ).toThrow(/providers\[0\].*apiKey/i)
  })

  it('rejects unsupported model capabilities with precise paths', () => {
    expect(() =>
      validateModelRegistryConfig(
        {
          models: [
            {
              id: 'default-chat',
              family: 'chat',
              provider: 'openai',
              providerModelId: 'gpt-4.1-mini',
              capabilities: ['chat', 'invalid-capability' as never],
            },
          ],
        },
        'models.json',
      ),
    ).toThrow(/models\[0\]\.capabilities\[1\]/i)
  })
})
