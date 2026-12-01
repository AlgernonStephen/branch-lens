# 枝镜桌面客户端

枝镜桌面端支持 Apple Silicon Mac（macOS 13 及以上）。原生轻壳在顶部菜单栏提供仓库选择、最近打开、预览控制和更新入口。安装 Node.js 20 或以上版本后，即可用本机 Chrome 或其他 Chromium 浏览器打开无地址栏工作台。也可以将 Git 项目文件夹拖到 Dock 图标上。

桌面端会复用同一数据目录中已启动的兼容枝镜服务。退出桌面端只会停止由本次轻壳启动的服务。数据和独立浏览器配置默认位于 `~/.branch-lens`，可通过 `BRANCH_LENS_HOME` 指定其他目录。

## 构建与验证

需要 Apple Swift 6（Xcode 或命令行工具）、Node.js 20+ 和 npm。在仓库根目录运行：

```bash
npm ci
npm run dist:desktop
npm --workspace branch-lens-desktop run verify:packaged
npm --workspace branch-lens-desktop test
```

`npm run build:desktop` 生成轻壳可执行文件。完整打包在 `packages/desktop/release/` 输出 ARM64 DMG、SHA-256 文件和 `latest-mac.json`。本地构建使用 ad-hoc 签名。

## 更新

从菜单栏选择「检查并更新…」。枝镜通过 GitHub Releases 获取版本和安装包信息，下载后核对 SHA-256 与安装包中的应用标识。应用目录可写时会完成替换并重启枝镜。需要手动操作时，访达会显示挂载的安装包，可将应用拖入「应用程序」并选择替换。
