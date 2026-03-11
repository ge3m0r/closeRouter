# closeRouter

`closeRouter` 是一个面向大模型调用的中间件网关, 也可以叫做`modelbank`。
它提供统一的 OpenAI-compatible 接口，对下可以接多个模型提供方，并支持：

- 多候选 provider 路由
- 流式输出
- tool calling
- `responses` 风格接口
- 请求级 provider override
- 基于租户白名单的 override 安全控制
- 请求日志和 usage 统计

## 适合什么场景

你可以把它当成一个本地或服务端的 LLM Gateway：

- 对外只暴露一套 `/v1/chat/completions`
- 内部根据 `providers.json` + `models.json` 路由到 OpenAI / Anthropic / OpenRouter / DeepSeek / Groq / Together / Moonshot / Qwen
- 某些租户允许临时切换上游 `base_url` 和 `api_key`
- 给上层应用、Agent、插件系统提供统一模型访问层

## 当前能力

- `GET /dashboard`
- `GET /health`
- `GET /v1/providers`
- `GET /v1/models`
- `GET /v1/models/available`
- `GET /v1/stats/models`
- `GET /v1/stats/models/daily`
- `GET /v1/stats/providers`
- `GET /v1/stats/tenants`
- `GET /v1/stats/endpoints`
- `POST /v1/chat/completions`
- `POST /v1/responses`
- OpenAI-compatible SSE 流式输出
- OpenAI / Anthropic tool calling 统一输出
- `models.json` 驱动的模型目录
- 多 route fallback
- 可切换的请求日志存储（JSONL / SQLite）
- 支持远程部署的 HTTP / HTTPS 访问

## 5 分钟启动

1. 安装依赖

```bash
npm install
```

2. 准备环境变量

可以直接参考 [`.env.example`](/Users/liugermer/Desktop/modelbank/.env.example)、[`models.example.json`](/Users/liugermer/Desktop/modelbank/models.example.json) 和 [`providers.example.json`](/Users/liugermer/Desktop/modelbank/providers.example.json)。最小只需要一个 provider 的 key，例如：

```powershell
$env:OPENAI_API_KEY="your-key"
```

3. 构建项目

```bash
npm run build
```

4. 启动前先做 dry-run 校验

```bash
node packages/gateway/dist/index.js --dry-run
```

5. 启动网关

```bash
node packages/gateway/dist/index.js
```

如果你只想检查配置是否能正常启动，但不真正监听端口：

```bash
node packages/gateway/dist/index.js --dry-run
```

6. 检查服务是否起来

```powershell
Invoke-RestMethod http://localhost:8080/health
```

7. 查看模型和 provider

```powershell
Invoke-RestMethod http://localhost:8080/v1/models
Invoke-RestMethod http://localhost:8080/v1/providers
```

8. 发一条最小聊天请求

```powershell
$body = @{
  model = "default-chat"
  messages = @(
    @{
      role = "user"
      content = "hello"
    }
  )
} | ConvertTo-Json -Depth 10

Invoke-RestMethod -Uri "http://localhost:8080/v1/chat/completions" -Method Post -ContentType "application/json" -Body $body
```

9. 打开 dashboard

直接访问 [http://localhost:8080/dashboard](http://localhost:8080/dashboard)

10. 查看统计接口

```powershell
Invoke-RestMethod http://localhost:8080/v1/stats/models
Invoke-RestMethod http://localhost:8080/v1/stats/providers
```

如果启动失败，控制台现在会打印：

- 当前端口
- `models.json` 路径
- `providers.json` 路径
- 配置错误原因
- 一份排查 checklist

## 环境要求

- Node.js `>= 20`
- npm `>= 9`

## Dashboard

启动服务后，可以直接打开：

- [http://localhost:8080/dashboard](http://localhost:8080/dashboard)

页面会直接消费现有 stats 和 provider health 接口，展示当前日志存储类型、远程访问地址，以及：

- 模型调用量
- provider 健康状态
- tenant 使用情况
- endpoint 分布
- 最近一段时间的 daily traffic

还可以直接在 dashboard 里编辑 `.env.local` 和 `models.json`。其中环境变量保存后会立即写入 `.env.local` 并应用到当前进程，`models.json` 保存后会先校验格式，但仍然需要重启网关才能重新加载模型目录。

## 启动

```bash
node packages/gateway/dist/index.js
```

如果你只想检查配置是否能正常启动，但不真正监听端口：

```bash
node packages/gateway/dist/index.js --dry-run
```

默认端口是 `8080`。

如果需要自定义配置路径或端口：

```powershell
$env:PORT="8080"
$env:MODELBANK_MODELS_FILE="./models.json"
$env:MODELBANK_PROVIDERS_FILE="./providers.json"
$env:MODELBANK_REQUEST_LOG_FILE="./logs/requests.jsonl"
$env:MODELBANK_REQUEST_LOG_STORE="jsonl"
$env:MODELBANK_REQUEST_LOG_DB_FILE="./logs/requests.sqlite"
node packages/gateway/dist/index.js
```

## 远程部署

如果你需要让 dashboard 和 API 在局域网或公网可访问，可以配置 host 和 public base URL：

```powershell
$env:MODELBANK_HOST="0.0.0.0"
$env:MODELBANK_PUBLIC_BASE_URL="https://gateway.example.com"
node packages/gateway/dist/index.js
```

如果你要直接由网关自己提供 HTTPS：

```powershell
$env:MODELBANK_HOST="0.0.0.0"
$env:MODELBANK_HTTP_ENABLED="true"
$env:MODELBANK_HTTPS_ENABLED="true"
$env:MODELBANK_HTTPS_PORT="8443"
$env:MODELBANK_TLS_CERT_FILE="C:\certs\fullchain.pem"
$env:MODELBANK_TLS_KEY_FILE="C:\certs\privkey.pem"
node packages/gateway/dist/index.js
```

这样 `/health` 和 dashboard 都会显示当前远程访问地址。生产环境里如果你已经有 Nginx、Caddy 或云负载均衡，也可以只开放 HTTP，让外层代理来做 HTTPS。
## 最小配置

至少配置一个 provider：

```bash
OPENAI_API_KEY=...
```

或者：

```bash
ANTHROPIC_API_KEY=...
```

## 目录说明

- `models.json`
  模型目录和路由配置
- `providers.json`
  provider 配置
- `packages/core/src/index.ts`
  统一类型定义
- `packages/router/src/index.ts`
  路由与 fallback
- `packages/gateway/src/index.ts`
  HTTP 网关入口
- `packages/gateway/src/runtime.ts`
  request 归一化、override、租户白名单
- `packages/gateway/src/logging.ts`
  请求日志写入与统计聚合

## models.json 怎么写

模型目录在 `models.json`。

一个模型可以：

- 直接绑定单一 provider
- 配置多个 `routes`
- 给每个 route 配不同的 `providerModelId`
- 给每个 route 配不同的默认 `baseUrl`

例子：

```json
{
  "models": [
    {
      "id": "default-chat",
      "aliases": ["smart-latest", "chat-main"],
      "family": "chat",
      "provider": "openai",
      "providerModelId": "gpt-4.1-mini",
      "capabilities": ["chat", "streaming", "tools", "structured-output"],
      "routes": [
        {
          "provider": "openai",
          "providerModelId": "gpt-4.1-mini",
          "baseUrl": "https://api.openai.com",
          "priority": 1
        },
        {
          "provider": "anthropic",
          "providerModelId": "claude-3-5-sonnet-latest",
          "baseUrl": "https://api.anthropic.com",
          "priority": 2
        }
      ]
    }
  ]
}
```

含义是：

- 优先走 OpenAI
- 如果失败，再 fallback 到 Anthropic

## 如何调用

### 查看模型列表

```bash
curl http://localhost:8080/v1/models
```

### 普通聊天

```bash
curl -X POST http://localhost:8080/v1/chat/completions \
  -H "content-type: application/json" \
  -d '{
    "model": "default-chat",
    "messages": [
      {"role": "system", "content": "You are concise."},
      {"role": "user", "content": "Explain this project in one sentence."}
    ]
  }'
```

### 流式聊天

```bash
curl -N http://localhost:8080/v1/chat/completions \
  -H "content-type: application/json" \
  -d '{
    "model": "default-chat",
    "stream": true,
    "messages": [
      {"role": "user", "content": "Say hello in three short lines."}
    ]
  }'
```

### Responses API

```bash
curl -X POST http://localhost:8080/v1/responses \
  -H "content-type: application/json" \
  -d '{
    "model": "default-chat",
    "input": "Summarize this project in one sentence."
  }'
```

## 统计接口

请求日志默认写到 `logs/requests.jsonl`，也可以切换到 SQLite。统计接口会从当前配置的存储层读取数据。

已有 `requests.jsonl` 时，可以先迁移：

```bash
npm run migrate-logs
```

如果你想定期清理旧日志，可以设置保留天数后执行：

```powershell
$env:MODELBANK_REQUEST_LOG_RETENTION_DAYS="30"
npm run prune-logs
```

如果你希望 dashboard 和统计接口在数据量变大后仍然保持更稳定的读取性能，可以切到 SQLite：

```powershell
$env:MODELBANK_REQUEST_LOG_STORE="sqlite"
$env:MODELBANK_REQUEST_LOG_DB_FILE="./logs/requests.sqlite"
node packages/gateway/dist/index.js
```

### MySQL ??

????????????? SQLite???????? MySQL ?? schema ????????

```bash
npm run export-mysql-logs
```

??????? SQLite ????? `logs/request_logs.mysql.sql`???????????????

????? modelbank ??? MySQL SQL dump ??? SQLite?

```bash
npm run import-mysql-logs
```

???? dashboard ? Admin Tools ?????

- `Export SQLite to MySQL SQL`
- `Import MySQL SQL to SQLite`

支持的筛选参数：

- `from`: 起始时间，支持日期或 datetime
- `to`: 结束时间，支持日期或 datetime
- `provider`: 只看某个 provider
- `tenant`: 只看某个 tenant，未带租户的请求会归到 `anonymous`

例子：

```bash
curl "http://localhost:8080/v1/stats/providers?from=2026-03-10T00:00:00.000Z&to=2026-03-12T23:59:59.000Z"
```

```bash
curl "http://localhost:8080/v1/stats/models?provider=openai&tenant=tenant-a"
```

聚合结果会包含：

- 请求总数、成功数、失败数
- streaming 请求数
- 平均耗时
- token 使用量
- `errorCategories` 错误分类统计

## Provider override

你可以在单个请求上临时指定上游 provider 的 key 和 base URL。
只有命中白名单的租户，才允许使用 override 头。

配置：

```bash
MODELBANK_OVERRIDE_TENANTS=tenant-a,tenant-b
```

请求头：

- `x-modelbank-tenant-id`
- `x-tenant-id`

OpenAI 兼容短头：

- `x-openai-api-key`
- `x-openai-base-url`

Anthropic 兼容短头：

- `x-anthropic-api-key`
- `x-anthropic-base-url`

## 测试

安装依赖后运行：

```bash
npm test
```

当前测试覆盖：

- 配置校验
- 多 route fallback
- provider override 白名单
- responses 请求归一化
- stats 时间范围与错误分类
- `/health`、`/v1/models`、`/v1/providers`、`/v1/stats/*` HTTP 集成测试

## 常见问题

### `Cannot find module '@modelbank/...'`

先确认你是在项目根目录运行：

```bash
npm install
npm run build
```

### provider override 不生效

先检查三件事：

- 是否带了对应 override 头
- 是否带了 `x-modelbank-tenant-id`
- 该租户是否在 `MODELBANK_OVERRIDE_TENANTS` 中

### 模型找不到

检查 `models.json`：

- 模型 `id` 是否写对
- `provider` 是否已配置 API key
- `routes` 中的 provider 是否存在

### 日志文件没生成

通常是因为：

- 请求还没打进来
- 没有写权限
- `MODELBANK_REQUEST_LOG_FILE` 指到了不可写目录







