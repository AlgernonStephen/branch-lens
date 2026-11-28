# 枝镜桌面客户端

Electron 客户端支持通过系统菜单、文件夹选择器或拖放打开 Git 仓库。开发历程以画布呈现，可切换「按分支」「按对话需求」「完整提交」，配置 AI 后后台生成通俗中文标题和摘要。详情抽屉打开时画布自动避让，按 `/` 可搜索定位节点，点击 `?` 可查看快捷键。

在 [GitHub Releases](https://github.com/AlgernonStephen/branch-lens/releases) 查找可用安装包，也可从源码构建。枝镜同时提供 `npx branch-lens` 浏览器工作台和 [DeepSeek Harness 插件 `branch-lens-dsh`](https://github.com/AlgernonStephen/branch-lens/tree/main/packages/dsh-plugin#readme)。完整功能见 [BranchLens 仓库](https://github.com/AlgernonStephen/branch-lens)。

桌面版通过工作区的 `branch-lens/launcher` 在 Electron 主进程启动服务，或连接由浏览器、CLI、DeepSeek Harness 已启动的共享服务。数据根目录由 `BRANCH_LENS_HOME` 指定，默认是 `~/.branch-lens`。窗口尺寸、位置和首次关闭偏好保存在 `desktop-state.json`，Electron 会话文件位于数据目录的 `desktop/`。退出桌面客户端时会停止由该客户端启动的服务，共享服务继续运行。

## 从源码运行

在仓库根目录使用 Node.js 22 与 npm 安装工作区依赖，再构建并打开 Electron。

```bash
npm ci
npm run build:desktop
npm --workspace branch-lens-desktop run start
```

`BRANCH_LENS_PORT` 可设置新服务的起始端口。可通过 `npm --workspace branch-lens-desktop run typecheck` 和 `npm --workspace branch-lens-desktop test` 验证桌面端代码。

## 生成安装包

| 命令 | 目标 | 输出目录 |
| --- | --- | --- |
| `npm run dist:desktop` | 在 macOS 生成 Apple Silicon ARM64 DMG | `packages/desktop/release/` |
| `npm run dist:desktop:win` | 生成 Windows x64 NSIS 安装程序 | `packages/desktop/release/` |

Windows 安装程序采用向导模式，可选择安装目录。首次构建时，打包工具可能需要下载 Electron 或其他打包组件。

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

自动更新默认关闭。配置 `publish` 并构建包含 `app-update.yml` 的安装包后，可通过 `BRANCH_LENS_DESKTOP_UPDATES=1` 启用版本检查。用户主动选择「检查更新」时，客户端联网查询版本状态。
