# 枝镜桌面客户端

桌面版通过工作区的 `branch-lens/launcher` 在 Electron 主进程启动服务，或连接由浏览器、CLI、DeepSeek Harness 已启动的共享服务。数据根目录由 `BRANCH_LENS_HOME` 指定，默认是 `~/.branch-lens`。窗口尺寸、位置和首次关闭偏好保存在 `desktop-state.json`，Electron 会话文件位于数据目录的 `desktop/`。退出桌面客户端时会停止由该客户端启动的服务，共享服务继续运行。

## 开发与验证

在仓库根目录使用 Node.js 22 与 npm 安装工作区依赖，再构建并打开 Electron。

```bash
npm install
npm run build:desktop
npm --workspace branch-lens-desktop run typecheck
npm --workspace branch-lens-desktop run start
```

`BRANCH_LENS_PORT` 可设置新服务的起始端口。开发态使用根目录 `dist/web`、`dist/prompts` 和 `dist/cli.js`。纯逻辑测试可直接运行 `node --test packages/desktop/tests/desktop.test.mjs`。重新生成应用和托盘图标可运行 `node packages/desktop/scripts/generate-icons.mjs`。

在 macOS 终端运行以下命令，可用临时数据目录生成 Electron 启动验收报告和窗口截图。

```bash
desktop_smoke_dir=$(mktemp -d)
BRANCH_LENS_HOME="$desktop_smoke_dir/data" \
BRANCH_LENS_DESKTOP_SMOKE=1 \
BRANCH_LENS_DESKTOP_SMOKE_OUT="$desktop_smoke_dir/result.json" \
BRANCH_LENS_DESKTOP_SMOKE_SCREENSHOT="$desktop_smoke_dir/window.png" \
npm --workspace branch-lens-desktop run start
```

报告记录页面根节点、实际 preload 键名及是否复用服务。`ok: true` 表示根节点存在且桥接键名吻合。Smoke 完成后自动退出。用同样的环境变量通过终端直接执行安装包内的 `BranchLens.app/Contents/MacOS/BranchLens`，可覆盖打包后的资源路径验收。

## 生成安装包

| 命令 | 目标 | 输出目录 |
| --- | --- | --- |
| `npm run dist:desktop` | 在 macOS 生成 Apple Silicon ARM64 DMG | `packages/desktop/release/` |
| `npm run dist:desktop:win` | 生成 Windows x64 NSIS 安装程序 | `packages/desktop/release/` |

Windows 安装程序采用向导模式，可选择安装目录。打包脚本把 Web、提示词、CLI 和共享内核运行依赖放入 Electron 资源目录，更新器由打包器作为应用依赖收集。构建和安装包生成都可在主控宿主机完成，首次运行所需下载取决于 Electron 及打包工具的本地缓存。

对于自己构建或经核验的未签名 macOS 安装包，先将 `BranchLens.app` 拖到「应用程序」并尝试打开。若系统阻止，打开「系统设置 → 隐私与安全性」，找到对应的枝镜拦截记录，点击「仍要打开」并按系统要求确认。系统通知的实际呈现还取决于 macOS 的应用签名和通知授权。

## 未安装系统 Node.js 时

| 功能 | 依赖与行为 |
| --- | --- |
| 分支树、代码差异、开发历程 | Electron 的内置 Node.js 运行服务，读取仓库仍需要系统 Git。 |
| AI 总结 | Electron 运行内核。AI 服务取决于可用的模型配置，使用 Codex 供给时需要本机 Codex CLI。 |
| 分支实时预览 | 按项目启动命令运行。需要 Node.js 或包管理器的项目可通过「帮助 → 本机环境检查」查看安装提示。 |
| 截图与视觉批注 | 复用本机 Chrome、Edge、Brave 或 Chromium。缺浏览器时可查看欢迎页或本机环境检查，也可配置 `BRANCH_LENS_CHROME_PATH`。 |

## 签名、公证与更新配置

`electron-builder.yml` 中的 `mac.identity: null` 用于本地未签名构建。正式发布时可配置 Developer ID 签名并启用 `mac.notarize`，认证信息通过构建机安全渠道提供。Windows 签名配置位于 `win.signtoolOptions`，证书由获授权的构建机提供。

自动更新默认关闭。需要先配置 `publish` 并构建包含 `app-update.yml` 的安装包，再通过 `BRANCH_LENS_DESKTOP_UPDATES=1` 显式启用。只有用户主动选择「检查更新」时才会联网查询，检查仅返回版本状态。实际发布仍由发布流程单独执行。

## 前端集成

桌面接口和动作类型由 `src/bridge.ts` 定义。前端使用 `window.branchLensDesktop` 识别桌面壳。窗口内的选择目录和拖放分别由 `pickFolder()` 和 `resolveDroppedPath(file)` 返回路径，由前端提交 `POST /api/repo/select`。原生菜单、Dock 拖放和第二实例命令行选中的仓库由主进程提交，`open-repo` 动作带回规范化路径用于刷新界面。

前端通过 `onAction` 接收原生菜单导航、主题、设置和更新动作，以及通知点击发送的 `open-task`。组件卸载时调用订阅返回的清理函数。前端收到 `check-updates` 后调用 `checkForUpdates()` 并展示结果。
