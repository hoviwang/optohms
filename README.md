# OpenClaw × Hermes 联动工程（生产级模板）

本项目提供一个可运行的双服务架构：

- `openclaw_plugin/`：入口网关、任务路由、任务状态管理（TypeScript/Node.js）。
- `hermes_bridge/`：复杂任务执行引擎桥接层（Python/FastAPI）。

采用 **HTTP API + Callback** 模式，并包含以下能力：

- 任务状态流转：`queued/running/done/partial/error/timeout/cancelled`
- 任务超时处理
- 取消任务
- 错误处理
- HMAC 签名校验
- SQLite 持久化
- Docker / Docker Compose 部署

---

## 1. 项目结构

```text
.
├── .env.example
├── docker-compose.yml
├── openclaw_plugin
│   ├── Dockerfile
│   ├── package.json
│   ├── tsconfig.json
│   └── src
│       ├── db.ts
│       ├── hermesClient.ts
│       ├── index.ts
│       ├── security.ts
│       ├── timeoutManager.ts
│       └── types.ts
└── hermes_bridge
    ├── Dockerfile
    ├── main.py
    └── requirements.txt
```

---

## 2. 架构与路由逻辑

### OpenClaw Plugin（入口）

- `POST /api/tasks`
  1. 校验请求体
  2. 生成 `task_id`
  3. 写入 SQLite（状态 `queued`）
  4. 异步调用 Hermes `/execute`
  5. 成功后更新为 `running`，失败更新为 `error`
- `GET /api/tasks/{task_id}`
  - 返回任务状态、输入、结果、错误信息
- `POST /api/tasks/{task_id}/cancel`
  - 将任务标记为 `cancelled`
  - 最佳努力通知 Hermes 取消
- `POST /callback`
  - 验签后接收 Hermes 回调
  - 更新任务状态到 `done/partial/error/cancelled`

另外有后台超时扫描器，超过 `TASK_TIMEOUT_SECONDS` 的 `queued/running` 任务会被标记 `timeout`，并向 Hermes 发送取消请求（best-effort）。

### Hermes Bridge（执行）

- `POST /execute`
  - 验证 OpenClaw 签名
  - 落库任务并启动后台异步执行
- `POST /tasks/{task_id}/cancel`
  - 验签后设置取消标记
  - 执行协程轮询取消标记，触发回调 `cancelled`
- 内部执行流程 `run_job`
  - 模拟多阶段复杂任务
  - 正常回调 `done`
  - 可选回调 `partial`
  - 异常回调 `error`

---

## 3. 安全措施（基础）

- 服务间请求签名：`X-Signature` + HMAC-SHA256
- 回调签名校验（OpenClaw）
- `helmet` 安全响应头（OpenClaw）
- `express-rate-limit` 限流（OpenClaw）
- 请求体大小限制（OpenClaw）

> 生产环境建议：
> - 使用更强的网关认证策略（如 mTLS / JWT）
> - 密钥轮换
> - 更细粒度审计日志与告警

---

## 4. 快速启动（Docker）

```bash
cp .env.example .env
mkdir -p data/openclaw data/hermes
docker compose up --build
```

### 没有终端也能跑（Docker Desktop 图形界面）

如果你现在**没有终端环境**，可以直接用 Docker Desktop 的 GUI：

1. 安装并打开 Docker Desktop（Windows/Mac）。
2. 在 GitHub 页面下载本仓库 ZIP（`Code` -> `Download ZIP`），解压到本地。
3. 进入项目目录，把 `.env.example` 复制一份并重命名成 `.env`（双击改名即可）。
4. 打开 Docker Desktop -> `Containers` / `Images` 页面，选择 `Compose` 或 `Create from file`，导入项目里的 `docker-compose.yml`。
5. 点击 `Run` / `Start` 启动两个服务（`openclaw`、`hermes`）。
6. 在浏览器访问：
   - `http://localhost:3000/health`
   - `http://localhost:8000/health`
   看到 `{"ok":true}` 即启动成功。

> 如果你愿意用“最少命令”的方式，也可以只执行一次：
> `docker compose up --build`

服务端口：

- OpenClaw: `http://localhost:3000`
- Hermes: `http://localhost:8000`

健康检查：

```bash
curl http://localhost:3000/health
curl http://localhost:8000/health
```

---

## 5. API 示例

你可以使用 Postman、Insomnia 或 Apifox（无需写代码）直接调用下面 3 个接口。

### 5.1 创建任务

```bash
curl -X POST http://localhost:3000/api/tasks \
  -H 'Content-Type: application/json' \
  -d '{"query":"generate plan", "allow_partial": false}'
```

响应（示例）：

```json
{
  "task_id": "b4f4...",
  "status": "queued"
}
```

### 5.2 查询任务

```bash
curl http://localhost:3000/api/tasks/<task_id>
```

### 5.3 取消任务

```bash
curl -X POST http://localhost:3000/api/tasks/<task_id>/cancel
```

---

## 6. 本地开发（非 Docker）

### OpenClaw

```bash
cd openclaw_plugin
npm install
npm run dev
```

### Hermes

```bash
cd hermes_bridge
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

---

## 7. 状态枚举说明

- `queued`：已接收，等待执行
- `running`：执行中
- `done`：成功完成
- `partial`：部分完成，有可用结果
- `error`：执行失败
- `timeout`：超过 OpenClaw 超时阈值
- `cancelled`：被取消

---

## 8. 生产落地建议

- 将 SQLite 替换为 PostgreSQL（高并发/高可用）
- 对任务做幂等键、重试队列、死信队列
- 加入 OpenTelemetry tracing
- 回调失败重试与签名时间戳防重放
- 引入 RBAC / API Key 管理
