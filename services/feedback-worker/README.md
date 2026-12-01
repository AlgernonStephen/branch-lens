# BranchLens 匿名反馈网关

工作台、官网和安装指南通过 `POST /api/feedback` 提交 `multipart/form-data`。成功时返回 HTTP 201，JSON 包含 `issueNumber`、`issueUrl` 和 `uploadedImagesCount`。截图与 Issue 公开可见。提交前请确认截图中没有敏感信息。文本会在服务端移除常见密钥和用户目录名，过长的日志会按 GitHub Issue 正文容量截断并标记。

## 准备工作

- 确认公开仓库 `AlgernonStephen/branch-lens-feedback-assets` 已创建，且 `main` 分支已有初始提交。
- 确认 `AlgernonStephen/branch-lens` 已开启 Issues，并建有 `triage`、`bug`、`enhancement` 标签。
- 使用 Cloudflare Workers Free 计划。每个 IP 的两段滑动窗口由 SQLite Durable Object 共享计数。部署会创建绑定和迁移。免费计划受请求、CPU、SQLite 写入和观测额度约束。参见 [Workers 限额](https://developers.cloudflare.com/workers/platform/limits/)、[Durable Objects 免费额度](https://developers.cloudflare.com/durable-objects/platform/pricing/)和 [Observability 免费额度](https://developers.cloudflare.com/observability/pricing/)。

两枚 Fine-grained PAT 可按仓库授予最小权限。

| Worker 密钥 | 选定仓库 | 权限 |
| --- | --- | --- |
| `GITHUB_TOKEN` | `branch-lens` | Issues: Read and write |
| `GITHUB_ASSETS_TOKEN` | `branch-lens-feedback-assets` | Contents: Read and write |

单个 Fine-grained PAT 的仓库权限会同时应用于所有选中的仓库。若使用单密钥模式，`GITHUB_TOKEN` 须选择这两个仓库并同时授予上述两项权限。参见 [创建细粒度 PAT](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#creating-a-fine-grained-personal-access-token)。

## 本地验证

单测和类型检查使用 Node.js 20+。已安装根仓依赖时可直接复用其中的 TypeScript 和 tsx。独立检出可在 Worker 目录执行 `npm install` 安装测试工具。

```sh
cd services/feedback-worker
npm run typecheck
npm test
```

Wrangler 4 的当前版本使用 Node.js 22.12+。运行 `npm run dev -- --port 8788` 启动本地 Worker，用 `curl -fsS http://127.0.0.1:8788/health` 检查服务。单测使用模拟上游。

## 上线

在 `services/feedback-worker` 目录执行。首次设置密钥时，Wrangler 可能提示创建 Worker，按提示确认。

```sh
npx wrangler login
npx wrangler secret put GITHUB_TOKEN
npx wrangler deploy
```

使用两枚 PAT 时，在部署前也执行 `npx wrangler secret put GITHUB_ASSETS_TOKEN`。密钥通过 Wrangler 交互输入。

把下方示例域名替换成部署命令输出的 Worker 域名。

```sh
curl -fsS https://branchlens-feedback-worker.example.workers.dev/health
# {"ok":true,"service":"branchlens-feedback-worker"}
```

需要启用 Turnstile 时，先在反馈页面接入对应站点的 widget，并在表单里提交 `turnstileToken`。随后执行 `npx wrangler secret put TURNSTILE_SECRET_KEY`。前端和网关应一起启用验证。参见 [Turnstile 服务端校验](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)。

### 回填前端地址

三个入口均使用完整的 `https://<Worker 域名>/api/feedback`。

- 工作台 `web/src/features/feedback/feedbackConfig.ts` 的 `DEFAULT_FEEDBACK_ENDPOINT`，或构建变量 `VITE_FEEDBACK_ENDPOINT`。
- 官网 `docs/app.js` 的 `FEEDBACK_ENDPOINT`。
- 安装指南 `docs/install-guide/app.js` 的 `FEEDBACK_ENDPOINT`。

新增网页来源时可配置 `ALLOWED_ORIGINS`，填写逗号分隔的完整源。直接打开本地文件的浏览器可能发送 `Origin: null`，此时请从回环地址或桌面自定义协议加载页面。
