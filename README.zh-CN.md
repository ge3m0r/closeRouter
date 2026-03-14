[English README](README.md)

# modelbank 中文说明

modelbank 是一个支持多 provider 的 LLM Gateway，提供 OpenAI 兼容 API、内置 dashboard、本地用户与 API key 管理、配置编辑、计费与配额、文件存储、音频转写，以及运维观测能力。

本文档默认以 Linux 部署环境为基准，命令示例假设你使用：

- `bash`
- Linux 主机或容器环境
- 类似 `/srv/modelbank` 的部署路径

## 功能概览

- 兼容 OpenAI 的 `chat/completions`、`responses`、`embeddings`
- 多 provider 路由与 fallback
- 基于 session 的 dashboard 登录、本地用户和托管 API key
- 首次启动自动随机化 bootstrap admin 密码
- 可视化 dashboard：API key、计费、文件、模型测试、路由调试
- 配置预览、版本历史、回滚、热加载
- 按 key / tenant 的计费、配额与速率限制
- 错误追踪、慢请求分析、provider SLA、路由审计
- Docker、反向代理、备份、恢复、部署巡检工具

## 环境要求

- Node.js 20+
- npm 9+

## 快速启动

1. 安装依赖。

```bash
npm install
```

2. 准备本地配置文件。

```bash
cp .env.example .env.local
cp models.example.json models.json
cp providers.example.json providers.json
```

3. 在 `.env.local` 中至少写入一个 provider 的 API key。

```bash
printf '\nOPENAI_API_KEY=your-key\n' >> .env.local
```

4. 构建项目。

```bash
npm run build
```

5. 启动前先做 dry-run 校验。

```bash
node packages/gateway/dist/index.js --dry-run
```

6. 启动网关。

```bash
node packages/gateway/dist/index.js
```

7. 验证服务。

```bash
curl http://127.0.0.1:8080/health
curl http://127.0.0.1:8080/v1/models
```

8. 打开 dashboard。

- [http://127.0.0.1:8080/dashboard](http://127.0.0.1:8080/dashboard)

## 首次登录与 bootstrap admin 密码

第一次创建认证存储时，modelbank 会自动创建 bootstrap admin 用户。

相关环境变量：

- `MODELBANK_BOOTSTRAP_ADMIN_USERNAME`：默认是 `admin`
- `MODELBANK_BOOTSTRAP_ADMIN_PASSWORD`：可选，固定 bootstrap 密码
- `MODELBANK_BOOTSTRAP_ADMIN_PASSWORD_FILE`：写入 bootstrap 凭据的文件路径

默认密码文件路径：

```text
./logs/bootstrap-admin-password.txt
```

如果 `MODELBANK_BOOTSTRAP_ADMIN_PASSWORD` 为空，系统会自动生成随机密码并写入密码文件。

查看完整文件：

```bash
cat ./logs/bootstrap-admin-password.txt
```

只读取密码：

```bash
grep '^password=' ./logs/bootstrap-admin-password.txt | cut -d '=' -f2-
```

示例文件内容：

```text
# modelbank bootstrap admin credentials
username=admin
password=generated-or-configured-password
createdAt=2026-03-14T08:00:00.000Z
```

## 密码修改

现在支持两种密码轮换方式。

### 1. 在登录页修改密码

dashboard 登录页已经内置“修改密码”表单，登录前即可使用。

接口：

```http
POST /v1/auth/change-password
content-type: application/json
```

请求体：

```json
{
  "username": "admin",
  "currentPassword": "current-password",
  "newPassword": "new-password-123"
}
```

### 2. 登录后修改自己的密码

已登录用户也可以在 dashboard 或 API 中修改自己的密码。

接口：

```http
POST /v1/me/password
content-type: application/json
cookie: modelbank_session=...
```

请求体：

```json
{
  "currentPassword": "current-password",
  "newPassword": "new-password-123"
}
```

## Dashboard

`/dashboard` 当前包含这些主要页面：

- 登录页与首次启动向导
- 中英文切换
- 概览页与账户安全
- API key 管理
- 计费视图
- 文件管理与音频转写
- 模型测试
- 路由调试
- 运维观测
- 管理员配置管理与用户管理

## 主要 API

常用接口：

- `GET /health`
- `GET /v1/models`
- `GET /v1/providers`
- `POST /v1/chat/completions`
- `POST /v1/responses`
- `POST /v1/embeddings`
- `POST /v1/audio/transcriptions`
- `POST /v1/audio/translations`
- `POST /v1/files`
- `GET /v1/files`
- `GET /v1/files/:id`
- `GET /v1/files/:id/content`
- `DELETE /v1/files/:id`

dashboard 认证接口：

- `POST /v1/auth/login`
- `POST /v1/auth/change-password`
- `GET /v1/auth/me`
- `POST /v1/auth/logout`
- `POST /v1/me/password`

## 配置文件

常用文件：

- `models.json`
- `providers.json`
- `.env.local`
- `auth.users.json`

常用环境变量：

- `MODELBANK_MODELS_FILE`
- `MODELBANK_PROVIDERS_FILE`
- `MODELBANK_ENV_FILE`
- `MODELBANK_AUTH_FILE`
- `MODELBANK_REQUEST_LOG_STORE`
- `MODELBANK_REQUEST_LOG_DB_FILE`
- `MODELBANK_REQUEST_LOG_MYSQL_URL`
- `MODELBANK_REQUEST_LOG_MYSQL_TABLE`
- `MODELBANK_FILES_DIR`
- `MODELBANK_FILES_INDEX_FILE`

## Docker 部署

仓库已经内置 Linux 默认部署模板：

- [Dockerfile](Dockerfile)
- [deploy/docker-compose.dev.yml](deploy/docker-compose.dev.yml)
- [deploy/docker-compose.staging.yml](deploy/docker-compose.staging.yml)
- [deploy/docker-compose.prod.yml](deploy/docker-compose.prod.yml)
- [deploy/nginx/modelbank.conf](deploy/nginx/modelbank.conf)

生产环境示例：

```bash
docker build -t modelbank:latest .
docker compose -f deploy/docker-compose.prod.yml up -d
```

生产 compose 默认把状态持久化到：

- `/app/config`
- `/app/data`

## 推荐的 Linux 生产目录结构

```text
/srv/modelbank/
  deploy/
  models.json
  providers.json
  .env.local
  auth.users.json
  logs/
  storage/
  backups/
```

建议流程：

1. 把仓库放到 `/srv/modelbank`。
2. 配置和数据使用持久化目录，不要只依赖容器层。
3. 用 Nginx 做公网 TLS 终止。
4. 多实例共享日志时，优先使用 MySQL。
5. 定时执行备份和部署巡检。

## HTTPS 与反向代理

默认推荐的公网部署方式是：

- gateway 只监听内部 HTTP
- Nginx 在 `443` 做 TLS 终止
- Nginx 反向代理到 gateway 容器

相关文件：

- [deploy/nginx/modelbank.conf](deploy/nginx/modelbank.conf)
- [deploy/docker-compose.prod.yml](deploy/docker-compose.prod.yml)

最佳实践：

- 浏览器访问 dashboard 时使用真实证书链
- `MODELBANK_PUBLIC_BASE_URL` 与公网 HTTPS 地址保持一致
- 证书只读挂载到 `/etc/nginx/certs`
- reload 前先校验 Nginx 配置

## 环境分层

已提供：

- [deploy/env/dev.env.example](deploy/env/dev.env.example)
- [deploy/env/staging.env.example](deploy/env/staging.env.example)
- [deploy/env/prod.env.example](deploy/env/prod.env.example)

建议：

- `dev`：JSONL 或 SQLite，localhost
- `staging`：SQLite 或 MySQL，走测试域名 HTTPS
- `prod`：MySQL、HTTPS、备份与日志保留全部开启

## 备份、恢复与巡检

可用脚本：

- `npm run backup-state`
- `npm run restore-state -- --backup <dir> --dry-run`
- `npm run restore-state -- --backup <dir> --overwrite`
- `npm run doctor-deploy`

覆盖内容：

- 配置备份
- 用户存储备份
- 日志和文件存储备份
- 恢复预演与覆盖恢复
- 环境变量、路径、TLS、`/health`、MySQL 连通性巡检

## 计费、配额与观测

内置能力包括：

- 按 key / tenant 的配额
- 当前计费窗口账单汇总
- 按模型和 provider 的成本统计
- 错误追踪
- 慢请求分析
- provider SLA 视图
- 路由决策审计
- 告警聚合

常用接口：

- `/v1/me/billing`
- `/v1/admin/billing`
- `/v1/stats/*`
- `/v1/observability/*`

## 运维文档

建议继续查看：

- [deploy/upgrade-playbook.md](deploy/upgrade-playbook.md)
- [deploy/checklists/release-checklist.md](deploy/checklists/release-checklist.md)
- [deploy/checklists/recovery-checklist.md](deploy/checklists/recovery-checklist.md)

## 常见问题

### dashboard 数据接口返回 `401`

确认当前用户已经登录，并且角色具备对应页面权限。
普通用户只访问个人视图，`operator` / `admin` 才能访问更高权限页面。

### 没有生成 bootstrap 密码文件

密码文件是在第一次创建认证存储时写入的。
如果 `auth.users.json` 已经存在，系统不会再次生成 bootstrap 凭据。

### dashboard 能登录，但模型请求失败

检查：

- `.env.local` 里是否存在有效的 provider API key
- `models.json` 和 `providers.json` 是否引用了有效 provider
- `/health` 和 `/v1/providers` 是否反映了正确的运行时状态

### 生产环境部署巡检

```bash
npm run doctor-deploy
```

如果发现异常，再配合升级或恢复 checklist 处理。
