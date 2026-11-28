# BranchLens（枝镜）开发与运行说明

## 本地开发命令

- 启动后端开发服务：`npm run dev:server`（通过 `tsx watch server/cli.ts --no-open` 运行，默认监听 `127.0.0.1:4950`）
- 启动前端开发服务：`npm run dev:web`（Vite 开发服务，固定端口 `5179`，`/api` 代理至 `http://127.0.0.1:4950`）
- 类型检查：`npm run typecheck`
- 后端测试：`npm test`
- 前端测试：`npm run test:web`
- 生产构建：`npm run build`（产物位于 `dist/web/` 与 `dist/cli.js`）

## 安全与环境变量说明

预览代理注入的桥接脚本使用**启动期一次性确定的不可变 origin 白名单**与主页面通信，双向 `postMessage` 均禁止使用通配符 `'*'`。

### `BRANCH_LENS_DEV`

- **作用**：显式开启开发模式（取值为 `'1'` 时生效）。
- **行为差异**：
  - **生产模式**（运行打包产物 `dist/cli.js` 且未设置 `BRANCH_LENS_DEV=1`）：白名单默认**只包含**主服务自身端口对应的 2 个 origin：`http://127.0.0.1:<主端口>` 和 `http://localhost:<主端口>`，**默认不包含 `5179`**。
  - **开发模式**（通过 `.ts` 源码入口运行如 `npm run dev:server`，或显式设置 `BRANCH_LENS_DEV=1`）：在主服务 2 个 origin 的基础上，额外加入前端 Vite 开发端口对应的 `http://127.0.0.1:5179` 与 `http://localhost:5179`（共 4 个 origin）。

### `BRANCH_LENS_EXTRA_ORIGINS`

- **作用**：按需向桥接白名单追加额外的本地主页面 origin（例如自定义前端开发端口）。
- **允许格式**：逗号分隔的 origin 列表，允许逗号前后带空格；每一项必须严格匹配 `http://127.0.0.1:<端口>` 或 `http://localhost:<端口>`，且 `<端口>` 为 `1..65535` 的无前导零整数。
  - 合法示例：`BRANCH_LENS_EXTRA_ORIGINS="http://127.0.0.1:5180, http://localhost:5180"`
- **启动失败条件**：以下任意情况均会导致服务在启动阶段直接抛出中文错误并退出，不会静默忽略：
  - 使用 `https://` 或其他协议；
  - 非 `127.0.0.1` / `localhost` 主机（如外部域名、局域网 IP、域名后缀伪装）；
  - 包含路径、查询参数、userinfo 或尾部斜杠（如 `http://localhost:5179/`）；
  - 使用通配符 `*`、缺少端口、端口超出 `1..65535` 或含前导零；
  - 存在空项（如末尾多余逗号 `http://localhost:5179,`）。

### `BRANCH_LENS_HOME`

- **作用**：指定 BranchLens 持久化数据目录（配置、缓存、快照、分支分析、worktree、撤销记录等），默认为 `~/.branch-lens`。自动化测试必须指向临时目录，不得污染宿主目录。
