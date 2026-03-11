import {
  ConfigurationError,
  ProviderRequestError,
  type ChatMessage,
  type ChatRequest,
  type ChatResponse,
  type ChatStreamChunk,
  type LlmProvider,
  type ModelDescriptor,
  type ProviderResult,
} from '@modelbank/core'

export interface AnthropicAdapterConfig {
  name?: string
  apiKey?: string
  baseUrl?: string
  defaultModels?: ModelDescriptor[]
}

export class AnthropicAdapter implements LlmProvider {
  readonly name: string
  private readonly apiKey?: string
  private readonly baseUrl: string
  private readonly models: ModelDescriptor[]

  constructor(config: AnthropicAdapterConfig) {
    this.name = config.name ?? 'anthropic'
    this.apiKey = config.apiKey ?? process.env.ANTHROPIC_API_KEY
    this.baseUrl = (config.baseUrl ?? process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com').replace(/\/$/, '')
    this.models = config.defaultModels ?? []
  }

  async listModels(): Promise<ModelDescriptor[]> {
    return this.models
  }

  async chat(request: ChatRequest, model: ModelDescriptor): Promise<ProviderResult<ChatResponse>> {
    const apiKey = resolveApiKey(model, this.apiKey, this.name)
    const body = buildAnthropicBody(request, model, false)
    const targetBaseUrl = (model.baseUrl ?? this.baseUrl).replace(/\/$/, '')
    const response = await fetch(`${targetBaseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    })

    if (!response.ok) {
      const detail = await safeBody(response)
      throw new ProviderRequestError(this.name, `Anthropic request failed with ${response.status}`, response.status, detail)
    }

    const payload = (await response.json()) as AnthropicResponse
    return {
      value: {
        id: payload.id,
        model: model.id,
        provider: this.name,
        choices: [
          {
            index: 0,
            finishReason: payload.stop_reason === 'max_tokens' ? 'length' : payload.stop_reason === 'tool_use' ? 'tool_calls' : 'stop',
            message: {
              role: 'assistant',
              content: payload.content.filter((block) => block.type === 'text').map((block) => block.text).join(''),
              toolCalls: payload.content
                .filter((block) => block.type === 'tool_use')
                .map((block) => ({
                  id: block.id,
                  type: 'function' as const,
                  function: {
                    name: block.name,
                    arguments: JSON.stringify(block.input ?? {}),
                  },
                })),
            },
          },
        ],
        usage: payload.usage
          ? {
              inputTokens: payload.usage.input_tokens,
              outputTokens: payload.usage.output_tokens,
              totalTokens: payload.usage.input_tokens + payload.usage.output_tokens,
            }
          : undefined,
        raw: payload,
      },
    }
  }

  async *chatStream(request: ChatRequest, model: ModelDescriptor): AsyncIterable<ChatStreamChunk> {
    const apiKey = resolveApiKey(model, this.apiKey, this.name)
    const body = buildAnthropicBody(request, model, true)
    const targetBaseUrl = (model.baseUrl ?? this.baseUrl).replace(/\/$/, '')
    const response = await fetch(`${targetBaseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    })

    if (!response.ok || !response.body) {
      const detail = await safeBody(response)
      throw new ProviderRequestError(this.name, `Anthropic streaming request failed with ${response.status}`, response.status, detail)
    }

    let currentId = ''
    let currentToolId = ''
    let currentToolName = ''

    for await (const event of parseNamedSseEvents(response.body)) {
      if (event.data === '[DONE]') {
        return
      }

      const payload = JSON.parse(event.data) as AnthropicStreamEvent

      if (event.event === 'message_start') {
        currentId = payload.message?.id ?? currentId
        yield {
          id: currentId,
          model: model.id,
          provider: this.name,
          index: 0,
          delta: { role: 'assistant', content: '' },
          raw: payload,
        }
        continue
      }

      if (event.event === 'content_block_start' && payload.content_block?.type === 'tool_use') {
        currentToolId = payload.content_block.id ?? currentToolId
        currentToolName = payload.content_block.name ?? currentToolName
        yield {
          id: currentId,
          model: model.id,
          provider: this.name,
          index: payload.index ?? 0,
          delta: {
            toolCalls: [
              {
                index: payload.index ?? 0,
                id: currentToolId,
                type: 'function',
                function: {
                  name: currentToolName,
                  arguments: '',
                },
              },
            ],
          },
          raw: payload,
        }
        continue
      }

      if (event.event === 'content_block_delta' && payload.delta?.type === 'text_delta') {
        yield {
          id: currentId,
          model: model.id,
          provider: this.name,
          index: payload.index ?? 0,
          delta: { content: payload.delta.text ?? '' },
          raw: payload,
        }
        continue
      }

      if (event.event === 'content_block_delta' && payload.delta?.type === 'input_json_delta') {
        yield {
          id: currentId,
          model: model.id,
          provider: this.name,
          index: payload.index ?? 0,
          delta: {
            toolCalls: [
              {
                index: payload.index ?? 0,
                id: currentToolId,
                type: 'function',
                function: {
                  name: currentToolName,
                  arguments: payload.delta.partial_json ?? '',
                },
              },
            ],
          },
          raw: payload,
        }
        continue
      }

      if (event.event === 'message_delta') {
        const stopReason = payload.delta?.stop_reason === 'max_tokens'
          ? 'length'
          : payload.delta?.stop_reason === 'tool_use'
            ? 'tool_calls'
            : 'stop'

        yield {
          id: currentId,
          model: model.id,
          provider: this.name,
          index: 0,
          delta: { content: '' },
          finishReason: stopReason,
          usage: payload.usage
            ? {
                inputTokens: payload.usage.input_tokens,
                outputTokens: payload.usage.output_tokens,
                totalTokens: payload.usage.input_tokens + payload.usage.output_tokens,
              }
            : undefined,
          raw: payload,
        }
      }
    }
  }
}

interface AnthropicResponse {
  id: string
  content: Array<
    | { type: 'text'; text: string }
    | { type: 'tool_use'; id: string; name: string; input?: Record<string, unknown> }
  >
  stop_reason: string | null
  usage?: {
    input_tokens: number
    output_tokens: number
  }
}

interface AnthropicStreamEvent {
  index?: number
  message?: { id: string }
  content_block?: {
    type?: string
    id?: string
    name?: string
  }
  delta?: {
    type?: string
    text?: string
    partial_json?: string
    stop_reason?: string | null
  }
  usage?: {
    input_tokens: number
    output_tokens: number
  }
}

function buildAnthropicBody(request: ChatRequest, model: ModelDescriptor, stream: boolean) {
  const system = request.messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n\n')

  return {
    model: model.providerModelId,
    system: system || undefined,
    messages: request.messages.filter((message) => message.role !== 'system').map(toAnthropicMessage),
    temperature: request.temperature,
    max_tokens: request.maxTokens ?? model.maxOutputTokens ?? 1024,
    top_p: request.topP,
    stream,
    tools: request.tools?.map((tool) => ({
      name: tool.function.name,
      description: tool.function.description,
      input_schema: tool.function.parameters,
    })),
    tool_choice: request.toolChoice === 'none' ? { type: 'none' } : request.toolChoice === 'auto' || !request.toolChoice ? { type: 'auto' } : { type: 'tool', name: request.toolChoice.function.name },
  }
}

function toAnthropicMessage(message: ChatMessage) {
  if (message.role === 'assistant' && message.toolCalls?.length) {
    return {
      role: 'assistant',
      content: [
        ...(message.content ? [{ type: 'text', text: message.content }] : []),
        ...message.toolCalls.map((toolCall) => ({
          type: 'tool_use',
          id: toolCall.id,
          name: toolCall.function.name,
          input: safeJsonParse(toolCall.function.arguments),
        })),
      ],
    }
  }

  if (message.role === 'tool') {
    return {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: message.toolCallId,
          content: message.content,
        },
      ],
    }
  }

  return {
    role: message.role === 'assistant' ? 'assistant' : 'user',
    content: message.content,
  }
}

function resolveApiKey(model: ModelDescriptor, fallbackApiKey: string | undefined, providerName: string): string {
  const apiKey = model.apiKey ?? (model.apiKeyEnv ? process.env[model.apiKeyEnv] : undefined) ?? fallbackApiKey
  if (!apiKey) {
    throw new ConfigurationError(`${providerName} API key is required for model ${model.id}`)
  }
  return apiKey
}
function safeJsonParse(value: string): Record<string, unknown> {
  try {
    return JSON.parse(value) as Record<string, unknown>
  } catch {
    return { raw: value }
  }
}

async function safeBody(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return await response.text()
  }
}

async function* parseNamedSseEvents(stream: ReadableStream<Uint8Array>): AsyncIterable<{ event: string; data: string }> {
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

      let eventName = 'message'
      const dataLines: string[] = []
      for (const line of rawEvent.split('\n')) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim()
        }
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim())
        }
      }

      if (dataLines.length > 0) {
        yield { event: eventName, data: dataLines.join('\n') }
      }
    }
  }
}



