import {
  ConfigurationError,
  ProviderRequestError,
  type ChatRequest,
  type ChatResponse,
  type ChatStreamChunk,
  type EmbeddingRequest,
  type EmbeddingResponse,
  type LlmProvider,
  type ModelDescriptor,
  type ProviderResult,
  type ToolDefinition,
} from '@modelbank/core'

export interface OpenAiAdapterConfig {
  name?: string
  apiKey?: string
  baseUrl?: string
  defaultModels?: ModelDescriptor[]
}

export class OpenAiAdapter implements LlmProvider {
  readonly name: string
  private readonly apiKey?: string
  private readonly baseUrl: string
  private readonly models: ModelDescriptor[]

  constructor(config: OpenAiAdapterConfig) {
    this.name = config.name ?? 'openai'
    this.apiKey = config.apiKey ?? process.env.OPENAI_API_KEY
    this.baseUrl = (config.baseUrl ?? process.env.OPENAI_BASE_URL ?? 'https://api.openai.com').replace(/\/$/, '')
    this.models = config.defaultModels ?? []
  }

  async listModels(): Promise<ModelDescriptor[]> {
    return this.models
  }

  async chat(request: ChatRequest, model: ModelDescriptor): Promise<ProviderResult<ChatResponse>> {
    const apiKey = resolveApiKey(model, this.apiKey, this.name)
    const targetBaseUrl = (model.baseUrl ?? this.baseUrl).replace(/\/$/, '')
    const response = await fetch(`${targetBaseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(buildOpenAiBody(request, model, false)),
    })

    if (!response.ok) {
      const detail = await safeBody(response)
      throw new ProviderRequestError(this.name, `OpenAI request failed with ${response.status}`, response.status, detail)
    }

    const payload = (await response.json()) as OpenAiResponse
    return {
      value: {
        id: payload.id,
        model: model.id,
        provider: this.name,
        choices: payload.choices.map((choice) => ({
          index: choice.index,
          finishReason: mapFinishReason(choice.finish_reason),
          message: {
            role: choice.message.role,
            content: choice.message.content ?? '',
            toolCalls: choice.message.tool_calls?.map((toolCall) => ({
              id: toolCall.id,
              type: 'function',
              function: {
                name: toolCall.function.name,
                arguments: toolCall.function.arguments,
              },
            })),
          },
        })),
        usage: payload.usage
          ? {
              inputTokens: payload.usage.prompt_tokens,
              outputTokens: payload.usage.completion_tokens,
              totalTokens: payload.usage.total_tokens,
            }
          : undefined,
        raw: payload,
      },
    }
  }

  async *chatStream(request: ChatRequest, model: ModelDescriptor): AsyncIterable<ChatStreamChunk> {
    const apiKey = resolveApiKey(model, this.apiKey, this.name)
    const targetBaseUrl = (model.baseUrl ?? this.baseUrl).replace(/\/$/, '')
    const response = await fetch(`${targetBaseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(buildOpenAiBody(request, model, true)),
    })

    if (!response.ok || !response.body) {
      const detail = await safeBody(response)
      throw new ProviderRequestError(this.name, `OpenAI streaming request failed with ${response.status}`, response.status, detail)
    }

    for await (const event of parseSseEvents(response.body)) {
      if (event === '[DONE]') {
        return
      }

      const payload = JSON.parse(event) as OpenAiStreamResponse
      const choice = payload.choices[0]

      yield {
        id: payload.id,
        model: model.id,
        provider: this.name,
        index: choice?.index ?? 0,
        delta: {
          role: choice?.delta.role,
          content: choice?.delta.content ?? '',
          toolCalls: choice?.delta.tool_calls?.map((toolCall) => ({
            index: toolCall.index,
            id: toolCall.id,
            type: 'function',
            function: {
              name: toolCall.function?.name,
              arguments: toolCall.function?.arguments ?? '',
            },
          })),
        },
        finishReason: choice?.finish_reason ? mapFinishReason(choice.finish_reason) : undefined,
        usage: payload.usage
          ? {
              inputTokens: payload.usage.prompt_tokens,
              outputTokens: payload.usage.completion_tokens,
              totalTokens: payload.usage.total_tokens,
            }
          : undefined,
        raw: payload,
      }
    }
  }

  async embed(request: EmbeddingRequest, model: ModelDescriptor): Promise<ProviderResult<EmbeddingResponse>> {
    const apiKey = resolveApiKey(model, this.apiKey, this.name)
    const targetBaseUrl = (model.baseUrl ?? this.baseUrl).replace(/\/$/, '')
    const response = await fetch(`${targetBaseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: model.providerModelId,
        input: request.input,
        dimensions: request.dimensions,
        encoding_format: request.encodingFormat,
      }),
    })

    if (!response.ok) {
      const detail = await safeBody(response)
      throw new ProviderRequestError(this.name, `OpenAI embeddings request failed with ${response.status}`, response.status, detail)
    }

    const payload = (await response.json()) as OpenAiEmbeddingResponse
    return {
      value: {
        object: 'list',
        data: payload.data.map((item) => ({
          object: 'embedding',
          index: item.index,
          embedding: item.embedding,
        })),
        model: model.id,
        provider: this.name,
        usage: payload.usage
          ? {
              inputTokens: payload.usage.prompt_tokens,
              totalTokens: payload.usage.total_tokens,
            }
          : undefined,
        raw: payload,
      },
    }
  }
}

interface OpenAiToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

interface OpenAiResponse {
  id: string
  choices: Array<{
    index: number
    finish_reason: string | null
    message: {
      role: 'assistant'
      content: string | null
      tool_calls?: OpenAiToolCall[]
    }
  }>
  usage?: {
    prompt_tokens: number
    completion_tokens: number
    total_tokens: number
  }
}

interface OpenAiEmbeddingResponse {
  data: Array<{
    object: 'embedding'
    index: number
    embedding: number[]
  }>
  usage?: {
    prompt_tokens: number
    total_tokens: number
  }
}

interface OpenAiStreamResponse {
  id: string
  choices: Array<{
    index: number
    finish_reason: string | null
    delta: {
      role?: 'assistant'
      content?: string
      tool_calls?: Array<{
        index?: number
        id?: string
        function?: {
          name?: string
          arguments?: string
        }
      }>
    }
  }>
  usage?: {
    prompt_tokens: number
    completion_tokens: number
    total_tokens: number
  }
}

function buildOpenAiBody(request: ChatRequest, model: ModelDescriptor, stream: boolean) {
  return {
    model: model.providerModelId,
    messages: request.messages.map((message) => ({
      role: message.role,
      content: message.content,
      tool_call_id: message.toolCallId,
      tool_calls: message.toolCalls?.map((toolCall) => ({
        id: toolCall.id,
        type: toolCall.type,
        function: {
          name: toolCall.function.name,
          arguments: toolCall.function.arguments,
        },
      })),
    })),
    temperature: request.temperature,
    max_tokens: request.maxTokens,
    top_p: request.topP,
    stream,
    stream_options: stream ? { include_usage: true } : undefined,
    tools: request.tools?.map(toOpenAiTool),
    tool_choice: request.toolChoice,
  }
}

function toOpenAiTool(tool: ToolDefinition) {
  return {
    type: tool.type,
    function: {
      name: tool.function.name,
      description: tool.function.description,
      parameters: tool.function.parameters,
    },
  }
}

function resolveApiKey(model: ModelDescriptor, fallbackApiKey: string | undefined, providerName: string): string {
  const apiKey = model.apiKey ?? (model.apiKeyEnv ? process.env[model.apiKeyEnv] : undefined) ?? fallbackApiKey
  if (!apiKey) {
    throw new ConfigurationError(`${providerName} API key is required for model ${model.id}`)
  }
  return apiKey
}

async function safeBody(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return await response.text()
  }
}

async function* parseSseEvents(stream: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }

    buffer += decoder.decode(value, { stream: true })

    while (true) {
      const separatorIndex = buffer.indexOf('\n\n')
      if (separatorIndex === -1) {
        break
      }

      const rawEvent = buffer.slice(0, separatorIndex).replace(/\r/g, '')
      buffer = buffer.slice(separatorIndex + 2)

      const dataLines = rawEvent
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())

      if (dataLines.length > 0) {
        yield dataLines.join('\n')
      }
    }
  }
}

function mapFinishReason(reason: string | null): 'stop' | 'length' | 'tool_calls' | 'error' {
  if (reason === 'length') {
    return 'length'
  }

  if (reason === 'tool_calls' || reason === 'function_call') {
    return 'tool_calls'
  }

  if (reason === null || reason === 'stop') {
    return 'stop'
  }

  return 'error'
}






