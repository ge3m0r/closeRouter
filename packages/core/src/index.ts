export type ModelCapability =
  | 'chat'
  | 'streaming'
  | 'tools'
  | 'structured-output'
  | 'vision'
  | 'reasoning'
  | 'embeddings'

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool'

export interface ToolDefinition {
  type: 'function'
  function: {
    name: string
    description?: string
    parameters?: Record<string, unknown>
  }
}

export interface ToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

export interface ToolCallDelta {
  index?: number
  id?: string
  type?: 'function'
  function?: {
    name?: string
    arguments?: string
  }
}

export interface ChatMessage {
  role: ChatRole
  content: string
  name?: string
  toolCallId?: string
  toolCalls?: ToolCall[]
}

export interface ChatRequest {
  model: string
  messages: ChatMessage[]
  temperature?: number
  maxTokens?: number
  topP?: number
  stream?: boolean
  metadata?: Record<string, string>
  requiredCapabilities?: ModelCapability[]
  tools?: ToolDefinition[]
  toolChoice?: 'auto' | 'none' | { type: 'function'; function: { name: string } }
}

export interface EmbeddingRequest {
  model: string
  input: string | string[]
  dimensions?: number
  encodingFormat?: 'float' | 'base64'
  metadata?: Record<string, string>
  requiredCapabilities?: ModelCapability[]
}

export interface ChatChoice {
  index: number
  message: ChatMessage
  finishReason: 'stop' | 'length' | 'tool_calls' | 'error'
}

export interface UsageInfo {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
}

export interface ChatResponse {
  id: string
  model: string
  provider: string
  choices: ChatChoice[]
  usage?: UsageInfo
  raw?: unknown
}

export interface EmbeddingDataPoint {
  object: 'embedding'
  index: number
  embedding: number[] | string
}

export interface EmbeddingResponse {
  object: 'list'
  data: EmbeddingDataPoint[]
  model: string
  provider: string
  usage?: UsageInfo
  raw?: unknown
}

export interface ChatStreamChunk {
  id: string
  model: string
  provider: string
  index: number
  delta: Omit<Partial<ChatMessage>, 'toolCalls'> & { content?: string; toolCalls?: ToolCallDelta[] }
  finishReason?: ChatChoice['finishReason']
  usage?: UsageInfo
  raw?: unknown
}

export interface ModelRoute {
  provider: string
  providerModelId?: string
  baseUrl?: string
  apiKey?: string
  apiKeyEnv?: string
  priority?: number
}

export interface ModelDescriptor {
  id: string
  family: 'chat'
  provider: string
  providerModelId: string
  displayName?: string
  capabilities: ModelCapability[]
  contextWindow?: number
  maxOutputTokens?: number
  pricing?: {
    inputPer1M?: number
    outputPer1M?: number
  }
  metadata?: Record<string, string>
  baseUrl?: string
  apiKey?: string
  apiKeyEnv?: string
  routes?: ModelRoute[]
}

export type ProviderType = 'openai-compatible' | 'anthropic'

export interface ProviderDescriptor {
  id: string
  type: ProviderType
  displayName?: string
  baseUrl?: string
  apiKey?: string
  apiKeyEnv?: string
}

export interface ProviderHealth {
  ok: boolean
  latencyMs?: number
  checkedAt: string
  detail?: string
}

export interface ProviderResult<T> {
  value: T
  health?: ProviderHealth
}

export interface LlmProvider {
  readonly name: string
  listModels(): Promise<ModelDescriptor[]>
  chat(request: ChatRequest, model: ModelDescriptor): Promise<ProviderResult<ChatResponse>>
  chatStream?(request: ChatRequest, model: ModelDescriptor): AsyncIterable<ChatStreamChunk>
  embed?(request: EmbeddingRequest, model: ModelDescriptor): Promise<ProviderResult<EmbeddingResponse>>
}

export class ModelbankError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status = 500,
    public readonly details?: unknown,
  ) {
    super(message)
    this.name = 'ModelbankError'
  }
}

export class ModelNotFoundError extends ModelbankError {
  constructor(model: string) {
    super(`Model not found: ${model}`, 'MODEL_NOT_FOUND', 404)
    this.name = 'ModelNotFoundError'
  }
}

export class UnsupportedCapabilityError extends ModelbankError {
  constructor(model: string, capability: ModelCapability) {
    super(`Model ${model} does not support capability ${capability}`, 'UNSUPPORTED_CAPABILITY', 400)
    this.name = 'UnsupportedCapabilityError'
  }
}

export class ProviderRequestError extends ModelbankError {
  constructor(provider: string, message: string, status = 502, details?: unknown) {
    super(`[${provider}] ${message}`, 'PROVIDER_REQUEST_FAILED', status, details)
    this.name = 'ProviderRequestError'
  }
}

export class ConfigurationError extends ModelbankError {
  constructor(message: string) {
    super(message, 'CONFIGURATION_ERROR', 500)
    this.name = 'ConfigurationError'
  }
}

export function hasCapabilities(model: ModelDescriptor, required: ModelCapability[] = []): boolean {
  return required.every((capability) => model.capabilities.includes(capability))
}

export function toOpenAiLikeResponse(response: ChatResponse) {
  return {
    id: response.id,
    object: 'chat.completion',
    model: response.model,
    choices: response.choices.map((choice) => ({
      index: choice.index,
      finish_reason: choice.finishReason,
      message: {
        role: choice.message.role,
        content: choice.message.content,
        tool_calls: choice.message.toolCalls?.map((toolCall) => ({
          id: toolCall.id,
          type: toolCall.type,
          function: {
            name: toolCall.function.name,
            arguments: toolCall.function.arguments,
          },
        })),
      },
    })),
    usage: response.usage
      ? {
          prompt_tokens: response.usage.inputTokens,
          completion_tokens: response.usage.outputTokens,
          total_tokens: response.usage.totalTokens,
        }
      : undefined,
    provider: response.provider,
  }
}

export function toOpenAiLikeEmbeddingResponse(response: EmbeddingResponse) {
  return {
    object: response.object,
    data: response.data,
    model: response.model,
    usage: response.usage
      ? {
          prompt_tokens: response.usage.inputTokens,
          total_tokens: response.usage.totalTokens,
        }
      : undefined,
    provider: response.provider,
  }
}

export function toOpenAiLikeStreamChunk(chunk: ChatStreamChunk) {
  return {
    id: chunk.id,
    object: 'chat.completion.chunk',
    model: chunk.model,
    choices: [
      {
        index: chunk.index,
        delta: {
          role: chunk.delta.role,
          content: chunk.delta.content ?? '',
          tool_calls: chunk.delta.toolCalls?.map((toolCall) => ({
            index: toolCall.index,
            id: toolCall.id,
            type: toolCall.type,
            function: {
              name: toolCall.function?.name,
              arguments: toolCall.function?.arguments ?? '',
            },
          })),
        },
        finish_reason: chunk.finishReason ?? null,
      },
    ],
    usage: chunk.usage
      ? {
          prompt_tokens: chunk.usage.inputTokens,
          completion_tokens: chunk.usage.outputTokens,
          total_tokens: chunk.usage.totalTokens,
        }
      : undefined,
    provider: chunk.provider,
  }
}

export function toResponsesApiResponse(response: ChatResponse) {
  const firstChoice = response.choices[0]
  const message = firstChoice?.message
  const output: Array<Record<string, unknown>> = []
  const outputText = message?.content ?? ''

  if (outputText) {
    output.push({
      id: `${response.id}:output_${output.length}`,
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [
        {
          type: 'output_text',
          text: outputText,
        },
      ],
    })
  }

  for (const toolCall of message?.toolCalls ?? []) {
    output.push({
      id: `${response.id}:output_${output.length}`,
      type: 'function_call',
      call_id: toolCall.id,
      name: toolCall.function.name,
      arguments: toolCall.function.arguments,
      status: 'completed',
    })
  }

  return {
    id: response.id,
    object: 'response',
    model: response.model,
    status: 'completed',
    output,
    output_text: outputText,
    usage: response.usage
      ? {
          input_tokens: response.usage.inputTokens,
          output_tokens: response.usage.outputTokens,
          total_tokens: response.usage.totalTokens,
        }
      : undefined,
  }
}
