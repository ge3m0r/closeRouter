import { readFile } from 'node:fs/promises'
import {
  ConfigurationError,
  ModelNotFoundError,
  hasCapabilities,
  type ModelCapability,
  type ModelDescriptor,
  type ProviderDescriptor,
} from '@modelbank/core'

export interface ModelRegistration extends ModelDescriptor {
  aliases?: string[]
  priority?: number
  routePriority?: number
  default?: boolean
}

export interface ModelRegistryConfig {
  models: ModelRegistration[]
}

export interface ProviderRegistryConfig {
  providers: ProviderDescriptor[]
}

const MODEL_FAMILIES = new Set<ModelRegistration['family']>(['chat'])
const MODEL_CAPABILITIES = new Set<ModelCapability>([
  'chat',
  'streaming',
  'tools',
  'structured-output',
  'vision',
  'reasoning',
  'embeddings',
])
const PROVIDER_TYPES = new Set<ProviderDescriptor['type']>(['openai-compatible', 'anthropic'])

export class ModelRegistry {
  private readonly models = new Map<string, ModelRegistration>()
  private readonly aliases = new Map<string, string>()

  register(model: ModelRegistration): void {
    this.models.set(model.id, model)
    this.aliases.set(model.id, model.id)

    for (const alias of model.aliases ?? []) {
      this.aliases.set(alias, model.id)
    }
  }

  registerMany(models: ModelRegistration[]): void {
    models.forEach((model) => this.register(model))
  }

  get(aliasOrId: string): ModelRegistration {
    const id = this.aliases.get(aliasOrId)
    if (!id) {
      throw new ModelNotFoundError(aliasOrId)
    }

    const model = this.models.get(id)
    if (!model) {
      throw new ModelNotFoundError(aliasOrId)
    }

    return model
  }

  getDefault(): ModelRegistration {
    const configuredDefault = process.env.MODELBANK_DEFAULT_MODEL
    if (configuredDefault) {
      return this.get(configuredDefault)
    }

    const explicitDefaults = this.list().filter((model) => model.default)
    if (explicitDefaults.length > 1) {
      throw new ConfigurationError('Multiple models are marked as default')
    }

    const explicitDefault = explicitDefaults[0]
    if (explicitDefault) {
      return explicitDefault
    }

    const firstByPriority = [...this.models.values()].sort(
      (left, right) => (left.priority ?? 100) - (right.priority ?? 100),
    )[0]

    if (!firstByPriority) {
      throw new ConfigurationError('No models are registered')
    }

    return firstByPriority
  }

  list(): ModelRegistration[] {
    return [...this.models.values()].sort((left, right) => left.id.localeCompare(right.id))
  }

  findByCapabilities(required: ModelCapability[]): ModelRegistration[] {
    return this.list().filter((model) => hasCapabilities(model, required))
  }
}

export async function loadModelRegistryConfig(filePath: string): Promise<ModelRegistryConfig> {
  const raw = await readFile(filePath, 'utf8')
  const parsed = parseJsonFile(raw, filePath) as ModelRegistryConfig
  validateModelRegistryConfig(parsed, filePath)
  return parsed
}

export async function createRegistryFromFile(filePath: string): Promise<ModelRegistry> {
  const config = await loadModelRegistryConfig(filePath)
  const registry = new ModelRegistry()
  registry.registerMany(config.models)
  return registry
}

export async function loadProviderRegistryConfig(filePath: string): Promise<ProviderRegistryConfig> {
  const raw = await readFile(filePath, 'utf8')
  const parsed = parseJsonFile(raw, filePath) as ProviderRegistryConfig
  validateProviderRegistryConfig(parsed, filePath)
  return parsed
}

function parseJsonFile(raw: string, filePath: string): unknown {
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid JSON'
    throw new ConfigurationError(`${filePath}: ${message}`)
  }
}

export function validateModelRegistryConfig(config: ModelRegistryConfig, filePath: string): void {
  if (!config || typeof config !== 'object' || !Array.isArray(config.models)) {
    throw new ConfigurationError(`${filePath}: "models" must be an array`)
  }

  const ids = new Set<string>()
  const aliases = new Set<string>()
  const defaults: string[] = []

  config.models.forEach((model, index) => {
    const prefix = `${filePath}: models[${index}]`
    assertNonEmptyString(model?.id, `${prefix}.id`)
    assertUnique(ids, model.id, `${prefix}.id`)
    assertUnique(aliases, model.id, `${prefix}.id`)
    assertEnum(model.family, MODEL_FAMILIES, `${prefix}.family`)
    assertNonEmptyString(model.provider, `${prefix}.provider`)
    assertNonEmptyString(model.providerModelId, `${prefix}.providerModelId`)
    assertCapabilities(model.capabilities, `${prefix}.capabilities`)

    if (model.displayName !== undefined) {
      assertNonEmptyString(model.displayName, `${prefix}.displayName`)
    }
    if (model.contextWindow !== undefined) {
      assertPositiveNumber(model.contextWindow, `${prefix}.contextWindow`)
    }
    if (model.maxOutputTokens !== undefined) {
      assertPositiveNumber(model.maxOutputTokens, `${prefix}.maxOutputTokens`)
    }
    if (model.priority !== undefined) {
      assertNumber(model.priority, `${prefix}.priority`)
    }
    if (model.routePriority !== undefined) {
      assertNumber(model.routePriority, `${prefix}.routePriority`)
    }
    if (model.default !== undefined && typeof model.default !== 'boolean') {
      throw new ConfigurationError(`${prefix}.default must be a boolean`)
    }
    if (model.default) {
      defaults.push(model.id)
    }
    if (model.aliases !== undefined) {
      if (!Array.isArray(model.aliases)) {
        throw new ConfigurationError(`${prefix}.aliases must be an array of strings`)
      }
      model.aliases.forEach((alias, aliasIndex) => {
        assertNonEmptyString(alias, `${prefix}.aliases[${aliasIndex}]`)
        assertUnique(aliases, alias, `${prefix}.aliases[${aliasIndex}]`)
      })
    }
    if (model.routes !== undefined) {
      if (!Array.isArray(model.routes) || model.routes.length === 0) {
        throw new ConfigurationError(`${prefix}.routes must be a non-empty array when provided`)
      }
      model.routes.forEach((route, routeIndex) => {
        const routePrefix = `${prefix}.routes[${routeIndex}]`
        assertNonEmptyString(route?.provider, `${routePrefix}.provider`)
        if (route.providerModelId !== undefined) {
          assertNonEmptyString(route.providerModelId, `${routePrefix}.providerModelId`)
        }
        if (route.baseUrl !== undefined) {
          assertNonEmptyString(route.baseUrl, `${routePrefix}.baseUrl`)
        }
        if (route.apiKey !== undefined) {
          assertNonEmptyString(route.apiKey, `${routePrefix}.apiKey`)
        }
        if (route.apiKeyEnv !== undefined) {
          assertNonEmptyString(route.apiKeyEnv, `${routePrefix}.apiKeyEnv`)
        }
        if (route.priority !== undefined) {
          assertNumber(route.priority, `${routePrefix}.priority`)
        }
      })
    }
  })

  if (defaults.length > 1) {
    throw new ConfigurationError(`${filePath}: Multiple models are marked as default (${defaults.join(', ')})`)
  }
}

export function validateProviderRegistryConfig(config: ProviderRegistryConfig, filePath: string): void {
  if (!config || typeof config !== 'object' || !Array.isArray(config.providers)) {
    throw new ConfigurationError(`${filePath}: "providers" must be an array`)
  }

  const ids = new Set<string>()

  config.providers.forEach((provider, index) => {
    const prefix = `${filePath}: providers[${index}]`
    assertNonEmptyString(provider?.id, `${prefix}.id`)
    assertUnique(ids, provider.id, `${prefix}.id`)
    assertEnum(provider.type, PROVIDER_TYPES, `${prefix}.type`)

    if (provider.displayName !== undefined) {
      assertNonEmptyString(provider.displayName, `${prefix}.displayName`)
    }
    if (provider.baseUrl !== undefined) {
      assertNonEmptyString(provider.baseUrl, `${prefix}.baseUrl`)
    }
    if (provider.apiKey !== undefined) {
      assertNonEmptyString(provider.apiKey, `${prefix}.apiKey`)
    }
    if (provider.apiKeyEnv !== undefined) {
      assertNonEmptyString(provider.apiKeyEnv, `${prefix}.apiKeyEnv`)
    }
    if (!provider.apiKey && !provider.apiKeyEnv) {
      throw new ConfigurationError(`${prefix} must define either apiKey or apiKeyEnv`)
    }
  })
}

function assertCapabilities(value: unknown, path: string): asserts value is ModelCapability[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ConfigurationError(`${path} must be a non-empty array`)
  }

  value.forEach((capability, index) => {
    if (typeof capability !== 'string' || !MODEL_CAPABILITIES.has(capability as ModelCapability)) {
      throw new ConfigurationError(`${path}[${index}] must be a supported capability`)
    }
  })
}

function assertEnum<T extends string>(value: unknown, allowed: Set<T>, path: string): asserts value is T {
  if (typeof value !== 'string' || !allowed.has(value as T)) {
    throw new ConfigurationError(`${path} must be one of: ${[...allowed].join(', ')}`)
  }
}

function assertNonEmptyString(value: unknown, path: string): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ConfigurationError(`${path} must be a non-empty string`)
  }
}

function assertNumber(value: unknown, path: string): asserts value is number {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw new ConfigurationError(`${path} must be a number`)
  }
}

function assertPositiveNumber(value: unknown, path: string): asserts value is number {
  assertNumber(value, path)
  if (value <= 0) {
    throw new ConfigurationError(`${path} must be greater than 0`)
  }
}

function assertUnique(values: Set<string>, value: string, path: string): void {
  if (values.has(value)) {
    throw new ConfigurationError(`${path} must be unique; received duplicate value "${value}"`)
  }
  values.add(value)
}





