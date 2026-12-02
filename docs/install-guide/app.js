(() => {
  'use strict';

  // REQ-047: 反馈直传网关单点配置（默认启用正式匿名 Worker，支持 window.__BRANCHLENS_FEEDBACK_ENDPOINT__ 覆写）
  const FEEDBACK_ENDPOINT =
    'https://branchlens-feedback-worker.branchlens-relay.workers.dev/api/feedback';
  function getFeedbackEndpoint() {
    if (typeof window !== 'undefined' && typeof window.__BRANCHLENS_FEEDBACK_ENDPOINT__ === 'string') {
      return window.__BRANCHLENS_FEEDBACK_ENDPOINT__.trim();
    }
    return FEEDBACK_ENDPOINT.trim();
  }

  const STORAGE_KEY = 'branch-lens-install-progress-v1';

  /* ========================================================================
     1. 安装向导数据（严格对齐 BranchLens v0.6.3 仓库现状与 README）
     ======================================================================== */

  function buildProfilePatchCommand(profile) {
    return `node -e '
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const file = path.join(os.homedir(), ".dsh", "profiles", "${profile}", "package.json");
const packs = path.join(os.homedir(), ".branch-lens", "dsh-local-packs");
const bl = "file:" + path.join(packs, "branch-lens-0.6.3.tgz");
const dsh = "file:" + path.join(packs, "branch-lens-dsh-0.6.3.tgz");
const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
pkg.dependencies = { ...pkg.dependencies, "branch-lens": bl, "branch-lens-dsh": dsh };
pkg.pnpm = { ...pkg.pnpm, overrides: { ...(pkg.pnpm && pkg.pnpm.overrides), "branch-lens": bl } };
pkg.overrides = { ...pkg.overrides, "branch-lens": bl };
pkg.dsh = pkg.dsh || {};
pkg.dsh.profile = pkg.dsh.profile || {};
const bundles = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : [];
if (!bundles.includes("branch-lens-dsh")) bundles.push("branch-lens-dsh");
pkg.dsh.profile.bundles = bundles;
fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\\n");
console.log("已更新", file);
'`;
  }

  function buildProfileJsonExample(profile) {
    return `// ~/.dsh/profiles/${profile}/package.json 关键字段（请将 /Users/你的用户名 替换为本机真实路径）
{
  "dependencies": {
    "branch-lens": "file:/Users/你的用户名/.branch-lens/dsh-local-packs/branch-lens-0.6.3.tgz",
    "branch-lens-dsh": "file:/Users/你的用户名/.branch-lens/dsh-local-packs/branch-lens-dsh-0.6.3.tgz"
  },
  "pnpm": {
    "overrides": {
      "branch-lens": "file:/Users/你的用户名/.branch-lens/dsh-local-packs/branch-lens-0.6.3.tgz"
    }
  },
  "overrides": {
    "branch-lens": "file:/Users/你的用户名/.branch-lens/dsh-local-packs/branch-lens-0.6.3.tgz"
  },
  "dsh": {
    "profile": {
      "bundles": ["branch-lens-dsh"]
    }
  }
}`;
  }

  const INSTALL_ROUTES = {
    'dsh-desktop:source': {
      calloutType: 'info',
      calloutHtml:
        '<strong>本地双 .tgz 打包路径（离线 / 源码调试）</strong>：<code>v0.6.3</code> 已同时支持 npm 官方安装与本地 <code>.tgz</code> 两种方式。从源码本地安装时，因插件依赖 <code>branch-lens@^0.6.3</code>，请先同时打包两个 <code>.tgz</code> 到 <code>~/.branch-lens/dsh-local-packs/</code> 再写入桌面版配置档，确保依赖全部走本地解析。',
      steps: [
        {
          id: 'clone-build',
          title: '克隆仓库并构建主程序与 DSH 插件',
          desc: '需要 Node.js 20+ 与 Git。先完成主仓构建，再构建 branch-lens-dsh 工作区。',
          codeTitle: 'Shell · 克隆并构建',
          code: `git clone https://github.com/AlgernonStephen/branch-lens.git
cd branch-lens
npm ci
npm run build
npm --workspace branch-lens-dsh run build`
        },
        {
          id: 'pack-tgz',
          title: '打包本地双 .tgz 到统一缓存目录',
          desc: '将 branch-lens-0.6.3.tgz 与 branch-lens-dsh-0.6.3.tgz 一起打包到 ~/.branch-lens/dsh-local-packs/，后续升级只需重新覆盖打包即可。',
          codeTitle: 'Shell · 生成本地双 .tgz',
          code: `mkdir -p ~/.branch-lens/dsh-local-packs
npm pack --pack-destination ~/.branch-lens/dsh-local-packs
npm --workspace branch-lens-dsh pack --pack-destination ~/.branch-lens/dsh-local-packs`
        },
        {
          id: 'patch-profile',
          title: '写入 ~/.dsh/profiles/desktop/package.json',
          desc: '同时写入 dependencies、overrides（防 pnpm/npm 回落公网查 404），并将 "branch-lens-dsh" 加入 dsh.profile.bundles，不覆盖你已有的其他插件。',
          codeTitle: 'Shell · 自动解析本机绝对路径并写入 desktop 配置档',
          code: buildProfilePatchCommand('desktop'),
          detailsSummary: '查看手动编辑 ~/.dsh/profiles/desktop/package.json 的关键字段示例',
          detailsCodeTitle: 'JSON · 手动核对参考',
          detailsCode: buildProfileJsonExample('desktop')
        },
        {
          id: 'install-restart',
          title: '安装配置档依赖并重启 DeepSeek Harness 桌面版',
          desc: '进入 desktop 配置档目录执行 pnpm install（若本机使用 npm 则运行 npm install）。安装完成后完全退出并重新打开 DeepSeek Harness 桌面客户端，顶栏即可看到「打开枝镜」入口。',
          codeTitle: 'Shell · 安装依赖（pnpm 或 npm）',
          code: `cd ~/.dsh/profiles/desktop
pnpm install
# 若本机未装 pnpm，可改用：
# npm install`
        },
        {
          id: 'doctor',
          title: '运行 7 项本机环境体检',
          desc: '确认 Node.js、Git、包管理器与本机 Chrome / 5 大官方编程助手 CLI 状态正常。',
          codeTitle: 'Shell · 在仓库目录运行自检',
          code: `node /path/to/branch-lens/dist/cli.js doctor`
        }
      ],
      footnoteHtml:
        '<strong>使用 dsh CLI 本地调试附注</strong>：如果使用命令行启动 DSH，也可以在仓库根目录执行 <code>dsh plugin --profile desktop add ./packages/dsh-plugin</code>（前提是配置档已解析本地 <code>branch-lens</code>），或不改配置档直接临时挂载补丁 <code>dsh web --patch ./packages/dsh-plugin/cordis.patch.yml</code>。'
    },

    'dsh-desktop:npm': {
      calloutType: 'info',
      calloutHtml:
        '<strong>npm 官方一键安装（v0.6.3）</strong>：已支持直接从 npm 安装 <code>branch-lens@0.6.3</code> 与 <code>branch-lens-dsh@0.6.3</code>；如需离线安装或源码二次开发，可切换左侧「GitHub 源码构建（本地 tgz）」。',
      steps: [
        {
          id: 'add-plugin',
          title: '向 DSH 桌面版配置档添加插件',
          desc: '使用默认配置档时可以去掉 --profile desktop 参数。',
          codeTitle: 'Shell · 官方一键安装',
          code: `dsh plugin --profile desktop add branch-lens-dsh`
        },
        {
          id: 'restart-desktop',
          title: '启动或重启 DeepSeek Harness 桌面版',
          desc: '重新启动后顶栏出现枝镜入口，快捷键为 Alt+Shift+B（macOS 为 ⌥⇧B）。',
          codeTitle: 'Shell · 启动桌面配置档',
          code: `dsh --profile desktop`
        },
        {
          id: 'doctor-npm',
          title: '核对本机 7 项环境状态',
          desc: '确认 Node.js 20+、Git、Chrome 与可选 AI / 多 Agent CLI 环境就绪。',
          codeTitle: 'Shell · 环境体检',
          code: `npx branch-lens doctor`
        }
      ],
      footnoteHtml: ''
    },

    'dsh-web:source': {
      calloutType: 'info',
      calloutHtml:
        '<strong>本地双 .tgz 打包路径（离线 / 源码调试）</strong>：针对 DeepSeek Harness 网页版（<code>web</code> 配置档），通过本地双 <code>.tgz</code> 写入 <code>~/.dsh/profiles/web/package.json</code>，确保离线或源码开发时全部依赖走本地解析（公网环境也可直接切换右侧 npm <code>0.6.3</code> 一键安装）。',
      steps: [
        {
          id: 'clone-build',
          title: '克隆仓库并构建主程序与 DSH 插件',
          desc: '在本地准备可运行的 dist 产物与插件构建输出。',
          codeTitle: 'Shell · 克隆并构建',
          code: `git clone https://github.com/AlgernonStephen/branch-lens.git
cd branch-lens
npm ci
npm run build
npm --workspace branch-lens-dsh run build`
        },
        {
          id: 'pack-tgz',
          title: '打包本地双 .tgz 到 ~/.branch-lens/dsh-local-packs/',
          desc: '同时打包主包与 DSH 插件包，确保内部依赖 branch-lens@^0.6.3 走本地文件解析。',
          codeTitle: 'Shell · 生成本地双 .tgz',
          code: `mkdir -p ~/.branch-lens/dsh-local-packs
npm pack --pack-destination ~/.branch-lens/dsh-local-packs
npm --workspace branch-lens-dsh pack --pack-destination ~/.branch-lens/dsh-local-packs`
        },
        {
          id: 'patch-profile',
          title: '写入 ~/.dsh/profiles/web/package.json',
          desc: '自动写入本地 file: 绝对路径、overrides 覆盖以及 dsh.profile.bundles 项 "branch-lens-dsh"。',
          codeTitle: 'Shell · 写入 web 配置档',
          code: buildProfilePatchCommand('web'),
          detailsSummary: '查看手动编辑 ~/.dsh/profiles/web/package.json 的关键字段示例',
          detailsCodeTitle: 'JSON · 手动核对参考',
          detailsCode: buildProfileJsonExample('web')
        },
        {
          id: 'install-start',
          title: '安装依赖并重启 DSH 网页版',
          desc: '安装完成后执行 dsh --profile web 重启服务，刷新浏览器页面即可在顶栏看到枝镜入口。',
          codeTitle: 'Shell · 安装并启动',
          code: `cd ~/.dsh/profiles/web
pnpm install
dsh --profile web`
        },
        {
          id: 'cli-patch-opt',
          title: '可选：通过 dsh CLI 直接挂接或临时试跑补丁',
          desc: '不想改动 web 配置档时，可直接从仓库根目录临时挂上 cordis.patch.yml 补丁预览效果。',
          codeTitle: 'Shell · CLI 本地挂接 / 临时补丁',
          code: `# 方式 A：若配置档已解析本地 branch-lens，可直接指向源码目录
dsh plugin --profile web add ./packages/dsh-plugin

# 方式 B：不改配置档，单次启动临时挂载补丁
dsh web --patch ./packages/dsh-plugin/cordis.patch.yml`
        }
      ],
      footnoteHtml:
        '默认允许的本机 DSH 界面来源为 <code>http://127.0.0.1:3080</code> 与 <code>http://localhost:3080</code>；如果网页版运行在其他端口，请在下方「配置生成」里添加 <code>dshUiOrigin</code> 或 <code>extraOrigins</code>。'
    },

    'dsh-web:npm': {
      calloutType: 'info',
      calloutHtml:
        '<strong>npm 官方一键安装（v0.6.3）</strong>：已支持直接从 npm 安装 <code>branch-lens-dsh@0.6.3</code> 并自动拉取 <code>branch-lens@^0.6.3</code>；如需离线部署或源码调试，可切换左侧「GitHub 源码构建（本地 tgz）」。',
      steps: [
        {
          id: 'add-web',
          title: '添加 branch-lens-dsh 插件到 web 配置档',
          desc: '如果平时使用默认配置档，去掉 --profile web 即可。',
          codeTitle: 'Shell · 官方一键安装',
          code: `dsh plugin --profile web add branch-lens-dsh
dsh --profile web`
        },
        {
          id: 'doctor-web',
          title: '运行 7 项本机环境体检',
          desc: '验证本机 Node.js、Git、Chrome 与可选 AI / 多 Agent CLI 环境状态。',
          codeTitle: 'Shell · 环境体检',
          code: `npx branch-lens doctor`
        }
      ],
      footnoteHtml: ''
    },

    'cli:source': {
      calloutType: 'info',
      calloutHtml:
        '<strong>源码构建与本地注册</strong>：源码构建后用 <code>npm link</code> 注册全局 <code>branch-lens</code> 命令，或者直接通过 <code>node dist/cli.js</code> 启动；如需直接免构建体验，也可切换右侧 npm <code>0.6.3</code> 一键安装。',
      steps: [
        {
          id: 'clone-build',
          title: '克隆仓库并构建前后端产物',
          desc: '需要 Node.js 20+ 与 Git。npm run build 会依次构建 Web 工作台和服务端 CLI。',
          codeTitle: 'Shell · 克隆并构建',
          code: `git clone https://github.com/AlgernonStephen/branch-lens.git
cd branch-lens
npm ci
npm run build`
        },
        {
          id: 'link-global',
          title: '全局注册 branch-lens 命令（或直接调用 dist/cli.js）',
          desc: '执行 npm link 后即可在任意项目目录直接输入 branch-lens；如果不想改动全局 bin，可跳过此步直接用 node 运行 dist/cli.js。',
          codeTitle: 'Shell · 注册全局命令',
          code: `npm link`
        },
        {
          id: 'start-repo',
          title: '在任意 Git 项目目录启动工作台',
          desc: '默认绑定 http://127.0.0.1:4950 并自动打开浏览器。若后台已在运行，对其他仓库执行会直接复用单实例并切换过去，不重复占端口。',
          codeTitle: 'Shell · 启动或切换仓库',
          code: `cd /path/to/your-project
branch-lens

# 未执行 npm link 时直接运行：
# node /path/to/branch-lens/dist/cli.js

# 切换到另一个本地仓库：
# branch-lens /path/to/other-repo`
        },
        {
          id: 'doctor-cli',
          title: '运行 7 项环境自检与查看完整参数',
          desc: '快速检查依赖项并查看端口、无浏览器打开等命令行选项。',
          codeTitle: 'Shell · 自检与帮助',
          code: `branch-lens doctor
branch-lens --help`
        }
      ],
      footnoteHtml:
        '数据默认保存在 <code>~/.branch-lens</code>（可通过 <code>BRANCH_LENS_HOME</code> 覆盖），与 DSH 插件及桌面端共享同一单实例服务。'
    },

    'cli:npm': {
      calloutType: 'info',
      calloutHtml:
        '<strong>npm 官方一键安装（v0.6.3）</strong>：已支持通过 <code>npx branch-lens</code> 或 <code>npm i -g branch-lens</code> 直接安装使用；如需离线打包或修改源码，可切换左侧「GitHub 源码构建（本地 tgz）」。',
      steps: [
        {
          id: 'npx-run',
          title: '进入任意 Git 项目直接免安装启动',
          desc: '默认在 http://127.0.0.1:4950 启动并自动打开浏览器。',
          codeTitle: 'Shell · 临时运行',
          code: `npx branch-lens`
        },
        {
          id: 'global-install',
          title: '日常频繁使用时全局安装',
          desc: '安装后可直接执行主启动、7 项环境体检与帮助子命令。',
          codeTitle: 'Shell · 全局安装与常用命令',
          code: `npm i -g branch-lens
branch-lens
branch-lens doctor
branch-lens --help`
        }
      ],
      footnoteHtml: ''
    },

    'desktop:source': {
      calloutType: 'info',
      calloutHtml:
        '<strong>macOS 原生 Chrome 轻壳（约 12 MB .dmg / 解压约 29 MB）</strong>：采用 Apple Swift 6 菜单栏原生轻壳 + 复用本机 Chrome（或 Canary / Edge / Brave / Arc）内核与 Node.js 20+，无地址栏独立应用窗口运行，支持 macOS 菜单栏常驻、原生文件夹选择、Dock 拖入仓库以及「设置 → 关于」应用内一键远程更新（自动校验 SHA-256 并原子替换重启）。',
      steps: [
        {
          id: 'clone-install',
          title: '确认本机前置环境并安装源码依赖',
          desc: '需要 Apple Swift 6（Xcode 或 Command Line Tools）、Node.js 20+、npm 以及本机 Chrome / Edge / Brave / Arc。',
          codeTitle: 'Shell · 准备源码与依赖',
          code: `git clone https://github.com/AlgernonStephen/branch-lens.git
cd branch-lens
npm ci`
        },
        {
          id: 'dist-pkg',
          title: '构建原生轻壳并生成约 12 MB 的 macOS ARM64 DMG',
          desc: '打包产物默认输出在 packages/desktop/release/，包含约 12 MB 的 BranchLens-0.6.3-arm64.dmg（解压 .app 约 29 MB）、.sha256 校验文件与 latest-mac.json。',
          codeTitle: 'Shell · 打包并校验原生轻壳',
          code: `# 构建前端、服务端与 Swift 6 原生轻壳并输出 ARM64 DMG
npm run dist:desktop

# 校验打包产物与签名完整性
npm --workspace branch-lens-desktop run verify:packaged`
        },
        {
          id: 'build-start',
          title: '本地启动打包好的原生轻壳应用',
          desc: '直接打开刚打出的 BranchLens.app，顶部菜单栏会出现枝镜图标，并以无地址栏独立窗口打开工作台。',
          codeTitle: 'Shell · 本地试跑',
          code: `npm --workspace branch-lens-desktop run start`
        },
        {
          id: 'macos-gatekeeper',
          title: 'macOS 本地 ad-hoc 签名应用首次放行步骤',
          desc: '将 BranchLens.app 拖入「应用程序」文件夹并双击尝试打开。若系统拦截提示未验证开发者，请打开「系统设置 → 隐私与安全性」，在下方找到枝镜的拦截记录并点击「仍要打开」完成确认。',
          codeTitle: '路径核对 · 打开系统放行入口',
          code: `open "x-apple.systempreferences:com.apple.preference.security"`
        }
      ],
      footnoteHtml:
        '退出桌面轻壳时只会停止由该轻壳拉起的服务，若复用 CLI 或 DSH 已启动的共享服务则会保持其继续运行；后续可在菜单栏「检查并更新…」或「设置 → 关于」一键远程更新。'
    },

    'desktop:npm': {
      calloutType: 'info',
      calloutHtml:
        '<strong>GitHub Releases 直接下载（v0.6.3 · 约 12 MB .dmg）</strong>：macOS 原生 Chrome 轻壳不通过 npm 全局安装，请前往 GitHub Releases 页面下载 <code>BranchLens-0.6.3-arm64.dmg</code>（Apple Silicon，约 12 MB 安装包 / 解压约 29 MB，告别 300 MB 臃肿客户端）。需本机已装 Node.js 20+ 与 Chrome / Edge / Brave / Arc，首次启动自动检测环境。',
      steps: [
        {
          id: 'download-release',
          title: '前往 GitHub Releases 下载约 12 MB 的原生轻壳安装包',
          desc: '在发布页下载 BranchLens-0.6.3-arm64.dmg（macOS Apple Silicon，附同目录 .sha256 校验文件）。',
          codeTitle: '下载页面地址',
          code: `https://github.com/AlgernonStephen/branch-lens/releases`
        },
        {
          id: 'allow-macos',
          title: '拖入「应用程序」并启动（支持菜单栏常驻与 Dock 拖入目录）',
          desc: '双击挂载 DMG 后将 BranchLens.app 拖到「应用程序」启动。如为未公证测试包触发系统拦截，前往「系统设置 → 隐私与安全性 → 仍要打开」放行即可。',
          codeTitle: 'macOS 快速打开隐私与安全性面板',
          code: `open "x-apple.systempreferences:com.apple.preference.security"`
        },
        {
          id: 'open-repo',
          title: '开箱 4 步引导确认 Chrome 与 Node.js 20+ 环境并打开项目',
          desc: '首次启动第 1 步会自动确认 Node.js 20+、Git、包管理器与本机 Chrome / Edge / Brave / Arc 内核（未装 Chrome 也会温和回退系统默认浏览器不阻断使用），随后可点击原生「选择文件夹…」或直接把项目拖到 Dock 图标。',
          codeTitle: '本机数据目录（与 CLI / DSH 共享）',
          code: `~/.branch-lens`
        },
        {
          id: 'remote-update',
          title: '应用内一键远程更新（自动校验 SHA-256 并原子替换重启）',
          desc: '发现新版本时顶栏设置按钮会出现静默微蓝点；点击 macOS 菜单栏「检查并更新…」或进入「设置 → 关于」即可一键下载、校验 SHA-256 完整性并自动原子替换重启（目录不可写时自动挂载 DMG 供访达覆盖）。',
          codeTitle: '可选：用 Homebrew 安装本机 Google Chrome',
          code: `brew install --cask google-chrome`
        }
      ],
      footnoteHtml:
        '退出桌面轻壳只会停止由本次轻壳启动的服务；独立浏览器配置与数据目录均保存在 <code>~/.branch-lens</code>（可通过 <code>BRANCH_LENS_HOME</code> 自定义）。'
    }
  };

  /* ========================================================================
     2. 工具函数：复制文本与本地勾选进度持久化
     ======================================================================== */

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    }
    return fallbackCopy(text);
  }

  function fallbackCopy(text) {
    return new Promise((resolve, reject) => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      try {
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) resolve();
        else reject(new Error('copy failed'));
      } catch (err) {
        document.body.removeChild(ta);
        reject(err);
      }
    });
  }

  function bindCopyFeedback(btn, textProvider) {
    let timer = null;
    btn.addEventListener('click', () => {
      const value = typeof textProvider === 'function' ? textProvider() : textProvider;
      copyText(value).then(() => {
        btn.textContent = '已复制';
        btn.classList.add('is-copied');
        clearTimeout(timer);
        timer = setTimeout(() => {
          btn.textContent = '复制';
          btn.classList.remove('is-copied');
        }, 1800);
      }).catch(() => {
        btn.textContent = '复制失败';
        clearTimeout(timer);
        timer = setTimeout(() => {
          btn.textContent = '复制';
        }, 1800);
      });
    });
  }

  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveProgress(data) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // 忽略隐私模式或受限环境下的存储错误
    }
  }

  /* ========================================================================
     3. 安装向导控制器
     ======================================================================== */

  let activeTarget = 'dsh-desktop';
  let activeSource = 'source';
  let progressStore = loadProgress();

  const targetTabs = document.getElementById('target-tabs');
  const sourceTabs = document.getElementById('source-tabs');
  const routeCallout = document.getElementById('route-callout');
  const installStepsEl = document.getElementById('install-steps');
  const routeFootnoteEl = document.getElementById('route-footnote');
  const progressReadout = document.getElementById('progress-readout');
  const resetProgressBtn = document.getElementById('reset-progress-btn');

  function getRouteKey() {
    return `${activeTarget}:${activeSource}`;
  }

  function updateSourceLabels() {
    const npmBtn = sourceTabs.querySelector('[data-source="npm"]');
    if (!npmBtn) return;
    npmBtn.textContent =
      activeTarget === 'desktop'
        ? 'GitHub Releases 直接下载（~12 MB DMG）'
        : 'npm 官方一键安装（0.6.3）';
  }

  function updateProgressReadout(route) {
    const key = getRouteKey();
    const checkedMap = progressStore[key] || {};
    const total = route.steps.length;
    const doneCount = route.steps.filter((s) => Boolean(checkedMap[s.id])).length;
    progressReadout.textContent = `已完成 ${doneCount} / ${total} 步`;
  }

  function renderInstallWizard() {
    updateSourceLabels();
    const key = getRouteKey();
    const route = INSTALL_ROUTES[key];
    if (!route) return;

    routeCallout.className = `route-callout${route.calloutType === 'warn' ? ' is-warn' : ''}`;
    routeCallout.innerHTML = route.calloutHtml;

    const checkedMap = progressStore[key] || {};
    installStepsEl.innerHTML = '';

    route.steps.forEach((step, idx) => {
      const isDone = Boolean(checkedMap[step.id]);
      const li = document.createElement('li');
      li.className = `step-row${isDone ? ' is-done' : ''}`;

      const indexCol = document.createElement('div');
      indexCol.className = 'step-index-col';

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'step-check';
      checkbox.checked = isDone;
      checkbox.id = `step-chk-${idx}`;
      checkbox.setAttribute('aria-label', `标记步骤 ${idx + 1} 已完成：${step.title}`);

      const numSpan = document.createElement('span');
      numSpan.className = 'step-num';
      numSpan.textContent = String(idx + 1).padStart(2, '0');

      checkbox.addEventListener('change', () => {
        if (!progressStore[key]) progressStore[key] = {};
        progressStore[key][step.id] = checkbox.checked;
        saveProgress(progressStore);
        li.classList.toggle('is-done', checkbox.checked);
        updateProgressReadout(route);
      });

      indexCol.append(checkbox, numSpan);

      const content = document.createElement('div');
      content.className = 'step-content';

      const title = document.createElement('h3');
      title.className = 'step-title';
      title.textContent = step.title;

      const desc = document.createElement('p');
      desc.className = 'step-desc';
      desc.textContent = step.desc;

      const codeBox = createCodeBox(step.codeTitle, step.code);
      content.append(title, desc, codeBox);

      if (step.detailsSummary && step.detailsCode) {
        const details = document.createElement('details');
        details.className = 'step-details';
        const summary = document.createElement('summary');
        summary.textContent = step.detailsSummary;
        const innerBox = createCodeBox(step.detailsCodeTitle || '参考片段', step.detailsCode);
        details.append(summary, innerBox);
        content.append(details);
      }

      li.append(indexCol, content);
      installStepsEl.append(li);
    });

    routeFootnoteEl.innerHTML = route.footnoteHtml || '';
    updateProgressReadout(route);
  }

  function createCodeBox(title, codeText) {
    const box = document.createElement('div');
    box.className = 'code-box';

    const head = document.createElement('div');
    head.className = 'code-box-head';

    const titleSpan = document.createElement('span');
    titleSpan.className = 'code-box-title';
    titleSpan.textContent = title;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'copy-btn';
    btn.textContent = '复制';
    bindCopyFeedback(btn, () => codeText);

    head.append(titleSpan, btn);

    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = codeText;
    pre.append(code);

    box.append(head, pre);
    return box;
  }

  function wireSegmentedGroup(container, attrName, roleAttr, onSelect) {
    const items = Array.from(container.querySelectorAll('.seg-item'));
    items.forEach((btn, index) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset[attrName];
        items.forEach((item) => {
          item.setAttribute(roleAttr, String(item === btn));
        });
        onSelect(val);
      });

      btn.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const nextIndex =
          e.key === 'ArrowRight'
            ? (index + 1) % items.length
            : (index - 1 + items.length) % items.length;
        items[nextIndex].focus();
        items[nextIndex].click();
      });
    });
  }

  wireSegmentedGroup(targetTabs, 'target', 'aria-selected', (val) => {
    activeTarget = val;
    renderInstallWizard();
  });

  wireSegmentedGroup(sourceTabs, 'source', 'aria-selected', (val) => {
    activeSource = val;
    renderInstallWizard();
  });

  resetProgressBtn.addEventListener('click', () => {
    const key = getRouteKey();
    delete progressStore[key];
    saveProgress(progressStore);
    renderInstallWizard();
  });

  renderInstallWizard();

  /* ========================================================================
     4. DSH 顶栏入口双样式实时体验器
     ======================================================================== */

  const WORKSPACES = {
    'aurora-web': { isGit: true, name: 'aurora-web', branches: 6 },
    'checkout-portal': { isGit: true, name: 'checkout-portal', branches: 4 },
    'meeting-notes': { isGit: false, name: 'meeting-notes', branches: 0 }
  };

  const simState = {
    entryStyle: 'minimal',
    hostTheme: 'light',
    view: 'chat', // 'chat' | 'workbench' | 'synapse'
    synapseInstalled: true,
    workspace: 'aurora-web',
    lastGitRepo: 'aurora-web',
    lastGitBranches: 6,
    dragOffsetX: 0
  };

  const dshSim = document.getElementById('dsh-sim');
  const dshStyleToggle = document.getElementById('dsh-style-toggle');
  const dshThemeToggle = document.getElementById('dsh-theme-toggle');
  const dshWorkspaceGroup = document.getElementById('dsh-workspace-group');
  const synapseToggle = document.getElementById('synapse-toggle');
  const simSynapse = document.getElementById('sim-synapse');
  const simBlWrap = document.getElementById('sim-bl-wrap');
  const simBlMinimal = document.getElementById('sim-bl-minimal');
  const simBlMinimalLabel = document.getElementById('sim-bl-minimal-label');
  const simBlKbd = document.getElementById('sim-bl-kbd');
  const simBlRecessed = document.getElementById('sim-bl-recessed');
  const simRecessedChat = document.getElementById('sim-recessed-chat');
  const simRecessedBl = document.getElementById('sim-recessed-bl');
  const simBranchCount = document.getElementById('sim-branch-count');
  const simWsLabel = document.getElementById('sim-ws-label');
  const simWbRepoStatus = document.getElementById('sim-wb-repo-status');
  const simPaneChat = document.getElementById('sim-pane-chat');
  const simPaneWorkbench = document.getElementById('sim-pane-workbench');
  const simPaneSynapse = document.getElementById('sim-pane-synapse');
  const simBackChatBtn = document.getElementById('sim-back-chat-btn');
  const simStatusText = document.getElementById('sim-status-text');
  const simDragHint = document.getElementById('sim-drag-hint');

  function syncStyleRadioUI() {
    dshStyleToggle.querySelectorAll('.seg-item').forEach((btn) => {
      btn.setAttribute('aria-checked', String(btn.dataset.entryStyle === simState.entryStyle));
    });
  }

  function renderDshSim() {
    dshSim.dataset.theme = simState.hostTheme;
    dshSim.dataset.mode = simState.view;

    simSynapse.hidden = !simState.synapseInstalled;
    if (!simState.synapseInstalled && simState.view === 'synapse') {
      simState.view = 'chat';
    }

    const isWorkbench = simState.view === 'workbench';
    const isSynapse = simState.view === 'synapse';

    // 切换极简单键与内凹白键
    simBlMinimal.hidden = simState.entryStyle !== 'minimal';
    simBlRecessed.hidden = simState.entryStyle !== 'recessed';

    // 更新极简单键文字与状态
    simBlMinimal.classList.toggle('is-open', isWorkbench);
    simBlMinimal.setAttribute('aria-pressed', String(isWorkbench));
    simBlMinimalLabel.textContent = isWorkbench ? '← 返回对话' : '打开枝镜';
    simBlKbd.hidden = isWorkbench;

    // 更新内凹白键选中态与实时分支数
    simRecessedChat.classList.toggle('is-active', !isWorkbench);
    simRecessedBl.classList.toggle('is-active', isWorkbench);
    simBranchCount.textContent = String(simState.lastGitBranches);

    // 更新 dsh-synapse 互斥高亮态
    simSynapse.querySelectorAll('.syn-btn').forEach((btn) => {
      const target = btn.dataset.synapseView;
      const active = target === 'map' ? isSynapse : !isSynapse && !isWorkbench;
      btn.classList.toggle('is-active', active);
    });

    // 更新工作区跟仓状态
    const ws = WORKSPACES[simState.workspace];
    simWsLabel.textContent = `工作区：${ws.name}`;
    if (ws.isGit) {
      simWbRepoStatus.textContent = `已自动跟仓至 Git 仓库：${simState.lastGitRepo}（${simState.lastGitBranches} 条本地分支）`;
    } else {
      simWbRepoStatus.textContent = `当前目录 ${ws.name} 非 Git 仓库，已保留上次打开的仓库：${simState.lastGitRepo}（${simState.lastGitBranches} 条本地分支）`;
    }

    // 切换内容画布
    simPaneChat.hidden = simState.view !== 'chat';
    simPaneWorkbench.hidden = !isWorkbench;
    simPaneSynapse.hidden = !isSynapse;

    // 拖拽偏移与状态栏
    simBlWrap.style.transform = `translateX(${simState.dragOffsetX}px)`;
    const viewName =
      simState.view === 'workbench'
        ? '枝镜全窗口工作台'
        : simState.view === 'synapse'
          ? 'dsh-synapse 会话地图（枝镜已自动收起）'
          : 'DSH 对话';
    const styleName = simState.entryStyle === 'minimal' ? '极简单键' : '内凹白键（含分支角标）';
    simStatusText.textContent = `当前视图：${viewName} · 外观：${styleName} · 快捷键 Alt+Shift+B（macOS ⌥⇧B）`;
    simDragHint.textContent = `拖拽偏移 ${Math.round(simState.dragOffsetX)}px · 双击入口复位 · 右键切换样式`;
  }

  wireSegmentedGroup(dshStyleToggle, 'entryStyle', 'aria-checked', (val) => {
    simState.entryStyle = val;
    renderDshSim();
  });

  wireSegmentedGroup(dshThemeToggle, 'hostTheme', 'aria-checked', (val) => {
    simState.hostTheme = val;
    renderDshSim();
  });

  wireSegmentedGroup(dshWorkspaceGroup, 'workspace', 'aria-checked', (val) => {
    simState.workspace = val;
    const ws = WORKSPACES[simState.workspace];
    if (ws && ws.isGit) {
      simState.lastGitRepo = ws.name;
      simState.lastGitBranches = ws.branches;
    }
    renderDshSim();
  });

  synapseToggle.addEventListener('change', () => {
    simState.synapseInstalled = synapseToggle.checked;
    renderDshSim();
  });

  simSynapse.querySelectorAll('.syn-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      simState.view = btn.dataset.synapseView === 'map' ? 'synapse' : 'chat';
      renderDshSim();
    });
  });

  let suppressClickAfterDrag = false;

  simBlMinimal.addEventListener('click', () => {
    if (suppressClickAfterDrag) {
      suppressClickAfterDrag = false;
      return;
    }
    simState.view = simState.view === 'workbench' ? 'chat' : 'workbench';
    renderDshSim();
  });

  simRecessedChat.addEventListener('click', () => {
    if (suppressClickAfterDrag) {
      suppressClickAfterDrag = false;
      return;
    }
    simState.view = 'chat';
    renderDshSim();
  });

  simRecessedBl.addEventListener('click', () => {
    if (suppressClickAfterDrag) {
      suppressClickAfterDrag = false;
      return;
    }
    simState.view = 'workbench';
    renderDshSim();
  });

  simBackChatBtn.addEventListener('click', () => {
    simState.view = 'chat';
    renderDshSim();
  });

  // 右键入口即时切换两种外观（还原真实 DSH 插件行为）
  simBlWrap.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    simState.entryStyle = simState.entryStyle === 'minimal' ? 'recessed' : 'minimal';
    syncStyleRadioUI();
    renderDshSim();
  });

  // 按住拖拽位置与双击复位（仅在拖动超过阈值时进入拖拽态，不拦截普通按钮点击）
  let dragging = false;
  let dragStartX = 0;
  let dragOriginOffset = 0;
  let movedDistance = 0;

  simBlWrap.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    dragStartX = e.clientX;
    dragOriginOffset = simState.dragOffsetX;
    movedDistance = 0;
  });

  window.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - dragStartX;
    movedDistance = Math.max(movedDistance, Math.abs(dx));
    if (movedDistance >= 5) {
      simBlWrap.classList.add('is-dragging');
      simState.dragOffsetX = Math.max(-96, Math.min(96, dragOriginOffset + dx));
      simBlWrap.style.transform = `translateX(${simState.dragOffsetX}px)`;
      simDragHint.textContent = `拖拽偏移 ${Math.round(simState.dragOffsetX)}px · 双击入口复位 · 右键切换样式`;
    }
  });

  function endDrag() {
    if (!dragging) return;
    dragging = false;
    simBlWrap.classList.remove('is-dragging');
    if (movedDistance >= 5) {
      suppressClickAfterDrag = true;
    }
  }

  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  simBlWrap.addEventListener('dblclick', () => {
    simState.dragOffsetX = 0;
    renderDshSim();
  });

  // 键盘快捷键 Alt+Shift+B 切换工作台
  document.addEventListener('keydown', (e) => {
    const fbModalEl = document.getElementById('guide-feedback-modal');
    if (fbModalEl && !fbModalEl.hidden) return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.altKey && e.shiftKey && e.code === 'KeyB') {
      e.preventDefault();
      simState.view = simState.view === 'workbench' ? 'chat' : 'workbench';
      renderDshSim();
    }
  });

  renderDshSim();

  /* ========================================================================
     5. 4 个聊天斜杠命令组装器（严格对齐 commands.ts 解析规则）
     ======================================================================== */

  const SLASH_META = {
    '/bl-open': { label: '打开枝镜分支拓扑视图' },
    '/bl-compare': { label: '打开两个分支的左右页面实时对比' },
    '/bl-diff': { label: '打开代码差异与右侧 AI 逐文件解读' },
    '/bl-chronicle': { label: '打开项目开发历程画布' }
  };

  let activeSlashCmd = '/bl-open';
  const slashCmdGroup = document.getElementById('slash-cmd-group');
  const slashBranchesInput = document.getElementById('slash-branches');
  const slashRouteInput = document.getElementById('slash-route');
  const slashPresetGroup = document.getElementById('slash-preset-group');
  const slashResultCode = document.getElementById('slash-result-code');
  const slashExplain = document.getElementById('slash-explain');
  const slashError = document.getElementById('slash-error');

  function renderSlashBuilder() {
    const branches = slashBranchesInput.value.trim();
    const route = slashRouteInput.value.trim();

    let errorText = '';
    if (branches && !/^\S+\.\.\S+$/.test(branches)) {
      errorText = '分支对格式应为 base..target（中间使用两个点且不含空格），例如 main..feature/orders。';
    } else if (route && (!route.startsWith('/') || /\s/.test(route))) {
      errorText = '页面路由必须以 / 开头且不能包含空格，例如 /orders 或 /Dashboard。';
    }

    const parts = [activeSlashCmd];
    if (branches) parts.push(branches);
    if (route) parts.push(route);
    const fullCommand = parts.join(' ');
    slashResultCode.textContent = fullCommand;

    const actionText = SLASH_META[activeSlashCmd].label;
    const branchExplain = branches
      ? `指定对比范围 ${branches}`
      : '未填写分支对时，默认以主干为基准，优先对比当前有未提交改动的工作区，其次是当前检出分支';
    const routeExplain = route ? `，并直接定位到路由 ${route}` : '';

    slashExplain.textContent = `执行效果：${actionText}（${branchExplain}${routeExplain}）。`;

    if (errorText) {
      slashError.textContent = errorText;
      slashError.hidden = false;
    } else {
      slashError.hidden = true;
      slashError.textContent = '';
    }
  }

  wireSegmentedGroup(slashCmdGroup, 'cmd', 'aria-checked', (val) => {
    activeSlashCmd = val;
    renderSlashBuilder();
  });

  const slashPresetChips = slashPresetGroup
    ? Array.from(slashPresetGroup.querySelectorAll('[data-slash-preset]'))
    : [];

  function setActiveSlashPreset(presetId) {
    slashPresetChips.forEach((chip) => {
      chip.setAttribute('aria-pressed', String(chip.dataset.slashPreset === presetId));
    });
  }

  slashBranchesInput.addEventListener('input', () => {
    setActiveSlashPreset('');
    renderSlashBuilder();
  });

  slashRouteInput.addEventListener('input', () => {
    setActiveSlashPreset('');
    renderSlashBuilder();
  });

  slashPresetChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      const preset = chip.dataset.slashPreset;
      setActiveSlashPreset(preset);
      if (preset === 'empty') {
        slashBranchesInput.value = '';
        slashRouteInput.value = '';
      } else if (preset === 'orders') {
        slashBranchesInput.value = 'main..feature/orders';
        slashRouteInput.value = '/orders';
      } else if (preset === 'dashboard') {
        slashBranchesInput.value = 'main..feat/hero-redesign';
        slashRouteInput.value = '/Dashboard';
      } else if (preset === 'route-only') {
        slashBranchesInput.value = '';
        slashRouteInput.value = '/checkout';
      }
      renderSlashBuilder();
    });
  });

  renderSlashBuilder();

  /* ========================================================================
     6. 核心工作台四场景速览
     ======================================================================== */

  const TOUR_VIEWS = {
    tree: {
      img: '../images/branch-tree.png',
      alt: '枝镜分支树拓扑视图截图',
      title: '分支树：一眼看清本地所有分支与未提交工作区',
      summary: '打开工作台首屏就是仓库的完整分支拓扑，当前还没 commit 的工作区改动也会作为实时节点挂在树上。',
      points: [
        '自动识别纯前端、纯后端、全栈或配置改动，卡片内嵌页面缩略图与最新提交摘要。',
        '任选两条分支标为 A（原版）与 B（对比版），一键开启实时对比或红框批注。',
        '内嵌多 Agent 任务轨迹时间线（自动标注 Codex / OpenCode / Claude Code 等），并提供带安全预检的过期分支清理建议。'
      ],
      cmd: '/bl-open'
    },
    compare: {
      img: '../images/live-compare.png',
      alt: '枝镜实时页面对比视图截图',
      title: '实时对比：不用反复 git checkout，两个版本同屏运行',
      summary: '在独立 git worktree 池里并排拉起两个分支的开发服务，自动复用依赖并隔离端口，不干扰你正在写代码的工作目录。',
      points: [
        '支持并排、卷帘拖杆、实时像素差异、透明叠图与单屏独览五种模式，按住 Space 瞬间闪回原版。',
        '静态分析全仓路由并在顶栏高亮本次改动波及到的页面，支持 Mock 免登与登录态同步。',
        '开启「点选元素」直接把界面组件连同源码位置派发给 5 大官方编程助手 CLI 或发起跨 Agent 赛马，内置多宽度响应式断点矩阵。'
      ],
      cmd: '/bl-compare main..feat/hero-redesign /Dashboard'
    },
    review: {
      img: '../images/visual-review.png',
      alt: '枝镜红框批注与视觉回归视图截图',
      title: '红框批注：哪里不顺眼，框出来直接派给 AI',
      summary: '自动截取两个分支的同路由画面并做像素聚类比对，用编号红框标出所有视觉变动区域与面积占比。',
      points: [
        '支持在红框新版、原版、卷帘、差异图之间切换，直观复核细微排版或对比度改动。',
        '勾选自动圈出的差异框或手动拉框补充意见，一键派发给任意已安装的官方 Agent CLI 或启动跨 Agent 赛马。',
        '一键生成包含改动摘要、受影响路由和视觉比对结果的 Markdown PR 描述草稿。'
      ],
      cmd: '/bl-compare main..feat/hero-redesign /apps/web-admin/'
    },
    chronicle: {
      img: '../images/chronicle-branch-light.png',
      alt: '枝镜开发历程画布与详情抽屉视图截图',
      title: '开发历程与执行轨迹：9 大主流 AI 编程工具纯本地只读统一聚合',
      summary: '统一只读聚合 Codex、DeepSeek Harness、Claude Code、Antigravity、Gemini CLI、Cursor、T3 Code、OpenCode、Orca 的本机对话记录、执行轨迹与 Git 拓扑；100% 本地只读日志、不读凭证 Token、不联网、零原生二进制膨胀。',
      points: [
        '随时切换「按分支」「按对话需求」「完整提交」三种粒度，多来源仓库自动呈现动态来源筛选器。',
        '内置三轨「执行轨迹」检查器，统一查看 9 大工具会话的模型思考、工具调用与真实耗时。',
        '在「设置 → 本机环境」可一目了然查看 9 工具本机探测状态，并按需独立启停每个只读日志来源。'
      ],
      cmd: '/bl-chronicle'
    }
  };

  const tourTabs = document.getElementById('tour-tabs');
  const tourImg = document.getElementById('tour-img');
  const tourTitle = document.getElementById('tour-title');
  const tourSummary = document.getElementById('tour-summary');
  const tourPoints = document.getElementById('tour-points');
  const tourCmd = document.getElementById('tour-cmd');

  function renderTour(key) {
    const view = TOUR_VIEWS[key];
    if (!view) return;
    tourImg.src = view.img;
    tourImg.alt = view.alt;
    tourTitle.textContent = view.title;
    tourSummary.textContent = view.summary;
    tourPoints.innerHTML = '';
    view.points.forEach((pt) => {
      const li = document.createElement('li');
      li.textContent = pt;
      tourPoints.append(li);
    });
    tourCmd.textContent = view.cmd;
  }

  wireSegmentedGroup(tourTabs, 'tour', 'aria-selected', renderTour);
  renderTour('tree');

  /* ========================================================================
     7. 可视化 cordis.patch.yml 配置生成器
     ======================================================================== */

  const YAML_DEFAULTS = {
    port: 4950,
    dataHome: '',
    defaultRepo: '',
    autoStart: true,
    panelCompact: true,
    dshUiOrigin: 'http://127.0.0.1:3080',
    extraOrigins: '',
    trustedHosts: '',
    mcpToolLoading: 'eager'
  };

  let cfgMcpLoading = YAML_DEFAULTS.mcpToolLoading;
  const cfgPort = document.getElementById('cfg-port');
  const cfgDataHome = document.getElementById('cfg-dataHome');
  const cfgDefaultRepo = document.getElementById('cfg-defaultRepo');
  const cfgDshUiOrigin = document.getElementById('cfg-dshUiOrigin');
  const cfgExtraOrigins = document.getElementById('cfg-extraOrigins');
  const cfgTrustedHosts = document.getElementById('cfg-trustedHosts');
  const cfgAutoStart = document.getElementById('cfg-autoStart');
  const cfgPanelCompact = document.getElementById('cfg-panelCompact');
  const cfgMcpGroup = document.getElementById('cfg-mcp-group');
  const cfgIncludeDefaults = document.getElementById('cfg-include-defaults');
  const yamlResetBtn = document.getElementById('yaml-reset-btn');
  const yamlResultCode = document.getElementById('yaml-result-code');
  const yamlError = document.getElementById('yaml-error');

  function yamlScalar(val) {
    if (typeof val === 'number' || typeof val === 'boolean') return String(val);
    const s = String(val);
    if (!s) return '""';
    if (/^[A-Za-z0-9_./:@~-]+$/.test(s) && !/^(true|false|null|~)$/i.test(s)) {
      return s;
    }
    return JSON.stringify(s);
  }

  function parseLines(raw) {
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }

  function renderYamlBuilder() {
    const errors = [];
    const portNum = Number(cfgPort.value);
    const validPort = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535;
    if (!validPort) {
      errors.push('port 必须是 1 到 65535 之间的整数。');
    }

    const dataHome = cfgDataHome.value.trim();
    const defaultRepo = cfgDefaultRepo.value.trim();
    const dshUiOrigin = cfgDshUiOrigin.value.trim() || YAML_DEFAULTS.dshUiOrigin;
    const extraOrigins = parseLines(cfgExtraOrigins.value);
    const trustedHosts = parseLines(cfgTrustedHosts.value);
    const autoStart = cfgAutoStart.checked;
    const panelCompact = cfgPanelCompact.checked;
    const includeDefaults = cfgIncludeDefaults.checked;

    for (const item of extraOrigins) {
      if (item.includes(',')) {
        errors.push('extraOrigins 每行只能填写一个来源，不能用逗号拼接。');
        break;
      }
      if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(item)) {
        errors.push(`extraOrigins 仅允许本机 127.0.0.1 或 localhost 来源，请检查：${item}`);
        break;
      }
    }

    const configLines = [];
    const pushScalar = (key, val, isDefault) => {
      if (!includeDefaults && isDefault) return;
      configLines.push(`    ${key}: ${yamlScalar(val)}`);
    };

    if (validPort) {
      pushScalar('port', portNum, portNum === YAML_DEFAULTS.port);
    }
    if (dataHome) {
      pushScalar('dataHome', dataHome, false);
    } else if (includeDefaults) {
      configLines.push('    dataHome: ~/.branch-lens');
    }
    pushScalar('autoStart', autoStart, autoStart === YAML_DEFAULTS.autoStart);
    if (defaultRepo) {
      pushScalar('defaultRepo', defaultRepo, false);
    }
    pushScalar('panelCompact', panelCompact, panelCompact === YAML_DEFAULTS.panelCompact);
    pushScalar('dshUiOrigin', dshUiOrigin, dshUiOrigin === YAML_DEFAULTS.dshUiOrigin);

    if (extraOrigins.length > 0) {
      configLines.push('    extraOrigins:');
      extraOrigins.forEach((origin) => {
        configLines.push(`      - ${yamlScalar(origin)}`);
      });
    } else if (includeDefaults) {
      configLines.push('    extraOrigins: []');
    }

    if (trustedHosts.length > 0) {
      configLines.push('    trustedHosts:');
      trustedHosts.forEach((host) => {
        configLines.push(`      - ${yamlScalar(host)}`);
      });
    } else if (includeDefaults) {
      configLines.push('    trustedHosts: []');
    }

    pushScalar('mcpToolLoading', cfgMcpLoading, cfgMcpLoading === YAML_DEFAULTS.mcpToolLoading);

    let yaml = '- id: branch-lens-dsh';
    if (configLines.length > 0) {
      yaml += `\n  config:\n${configLines.join('\n')}`;
    } else {
      yaml += '\n  # 当前全部为默认值，无需附加 config 字段即可直接使用';
    }

    yamlResultCode.textContent = yaml;

    if (errors.length > 0) {
      yamlError.textContent = errors.join(' ');
      yamlError.hidden = false;
    } else {
      yamlError.hidden = true;
      yamlError.textContent = '';
    }
  }

  [
    cfgPort,
    cfgDataHome,
    cfgDefaultRepo,
    cfgDshUiOrigin,
    cfgExtraOrigins,
    cfgTrustedHosts,
    cfgAutoStart,
    cfgPanelCompact,
    cfgIncludeDefaults
  ].forEach((el) => {
    el.addEventListener('input', renderYamlBuilder);
    el.addEventListener('change', renderYamlBuilder);
  });

  wireSegmentedGroup(cfgMcpGroup, 'mcpLoading', 'aria-checked', (val) => {
    cfgMcpLoading = val;
    renderYamlBuilder();
  });

  yamlResetBtn.addEventListener('click', () => {
    cfgPort.value = String(YAML_DEFAULTS.port);
    cfgDataHome.value = YAML_DEFAULTS.dataHome;
    cfgDefaultRepo.value = YAML_DEFAULTS.defaultRepo;
    cfgDshUiOrigin.value = YAML_DEFAULTS.dshUiOrigin;
    cfgExtraOrigins.value = YAML_DEFAULTS.extraOrigins;
    cfgTrustedHosts.value = YAML_DEFAULTS.trustedHosts;
    cfgAutoStart.checked = YAML_DEFAULTS.autoStart;
    cfgPanelCompact.checked = YAML_DEFAULTS.panelCompact;
    cfgIncludeDefaults.checked = false;
    cfgMcpLoading = YAML_DEFAULTS.mcpToolLoading;
    cfgMcpGroup.querySelectorAll('.seg-item').forEach((btn) => {
      btn.setAttribute('aria-checked', String(btn.dataset.mcpLoading === cfgMcpLoading));
    });
    renderYamlBuilder();
  });

  renderYamlBuilder();

  /* ========================================================================
     8. AI 编程工具 MCP 接入切换
     ======================================================================== */

  const MCP_SNIPPETS = {
    'codex:local': {
      title: 'Codex CLI 接入命令（本地源码构建）',
      code: 'codex mcp add branch-lens -- node /path/to/branch-lens/dist/cli.js mcp',
      note: '请先确保枝镜主服务在运行，并将 /path/to/branch-lens 替换为本机仓库绝对路径；若自定义了 BRANCH_LENS_HOME，两端需保持一致。枝镜内部派发的 Codex 任务已自动挂载，无需重复添加。'
    },
    'codex:npx': {
      title: 'Codex CLI 接入命令（npm 0.6.3）',
      code: 'codex mcp add branch-lens -- npx -y branch-lens mcp',
      note: '枝镜内部派发的 Codex 任务已自动挂载该 MCP 服务；若要在独立终端里的 Codex CLI 中读取枝镜批注与提交分支报告，可执行此命令。'
    },
    'claude:local': {
      title: 'Claude Code 接入命令（本地源码构建）',
      code: 'claude mcp add branch-lens -- node /path/to/branch-lens/dist/cli.js mcp',
      note: '将 /path/to/branch-lens 替换为本机已完成 npm run build 的仓库路径。接入后 Claude Code 可直接调用 9 个枝镜 MCP 工具。'
    },
    'claude:npx': {
      title: 'Claude Code 接入命令（npm 0.6.3）',
      code: 'claude mcp add branch-lens -- npx -y branch-lens mcp',
      note: '先确保枝镜主服务已启动；若自定义了 BRANCH_LENS_HOME，两端环境变量需保持一致。'
    },
    'cursor:local': {
      title: 'Cursor 项目配置 .cursor/mcp.json（本地源码构建）',
      code: `{
  "mcpServers": {
    "branch-lens": {
      "command": "node",
      "args": ["/path/to/branch-lens/dist/cli.js", "mcp"]
    }
  }
}`,
      note: '将以上内容写入项目根目录的 .cursor/mcp.json，并替换 /path/to/branch-lens 为本机真实仓库路径。'
    },
    'cursor:npx': {
      title: 'Cursor 项目配置 .cursor/mcp.json（npm 0.6.3）',
      code: `{
  "mcpServers": {
    "branch-lens": {
      "command": "npx",
      "args": ["-y", "branch-lens", "mcp"]
    }
  }
}`,
      note: '写入项目根目录的 .cursor/mcp.json，重启或刷新 Cursor MCP 连接即可看到 9 个枝镜工具。'
    }
  };

  let activeMcpTool = 'codex';
  let activeMcpMode = 'local';

  const mcpToolTabs = document.getElementById('mcp-tool-tabs');
  const mcpModeToggle = document.getElementById('mcp-mode-toggle');
  const mcpCodeTitle = document.getElementById('mcp-code-title');
  const mcpCodeOutput = document.getElementById('mcp-code-output');
  const mcpCodeNote = document.getElementById('mcp-code-note');

  function renderMcpSnippet() {
    const entry = MCP_SNIPPETS[`${activeMcpTool}:${activeMcpMode}`];
    if (!entry) return;
    mcpCodeTitle.textContent = entry.title;
    mcpCodeOutput.textContent = entry.code;
    mcpCodeNote.textContent = entry.note;
  }

  wireSegmentedGroup(mcpToolTabs, 'mcpTool', 'aria-selected', (val) => {
    activeMcpTool = val;
    renderMcpSnippet();
  });

  wireSegmentedGroup(mcpModeToggle, 'mcpMode', 'aria-checked', (val) => {
    activeMcpMode = val;
    renderMcpSnippet();
  });

  renderMcpSnippet();

  /* ========================================================================
     9. 静态代码块复制按钮绑定 & 顶部导航滚动定位
     ======================================================================== */

  document.querySelectorAll('.copy-btn[data-copy-target]').forEach((btn) => {
    const targetId = btn.dataset.copyTarget;
    bindCopyFeedback(btn, () => {
      const el = document.getElementById(targetId);
      return el ? el.textContent : '';
    });
  });

  const navLinks = Array.from(document.querySelectorAll('.site-nav a'));
  const sectionIds = navLinks.map((a) => a.getAttribute('href').slice(1));
  const sections = sectionIds.map((id) => document.getElementById(id)).filter(Boolean);

  function updateActiveNav() {
    const offset = 110;
    let currentId = sectionIds[0];
    for (const sec of sections) {
      if (sec.getBoundingClientRect().top <= offset) {
        currentId = sec.id;
      }
    }
    navLinks.forEach((a) => {
      a.classList.toggle('is-current', a.getAttribute('href') === `#${currentId}`);
    });
  }

  window.addEventListener('scroll', updateActiveNav, { passive: true });
  updateActiveNav();

  /* ========================================================================
     10. Drawing Sheet 工程图纸风反馈弹窗（REQ-047：附件 + 直传/降级双模式）
     ======================================================================== */

  const GUIDE_ISSUES_NEW_URL = 'https://github.com/AlgernonStephen/branch-lens/issues/new';
  const GUIDE_MAX_URL_LENGTH = 6000;
  const GUIDE_VERSION = 'v0.6.3';
  const GUIDE_MAX_ATTACHMENTS = 4;
  const GUIDE_COMPRESS_THRESHOLD = Math.round(1.8 * 1024 * 1024);
  const GUIDE_MAX_IMAGE_BYTES = 4 * 1024 * 1024;
  const GUIDE_MAX_TEXT_BYTES = 100 * 1024;
  const GUIDE_MAX_TOTAL_BYTES = 10 * 1024 * 1024;
  const GUIDE_MAX_COMPRESS_WIDTH = 1920;
  const GUIDE_ALLOWED_IMG_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
  const GUIDE_ALLOWED_IMG_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
  const GUIDE_ALLOWED_TXT_EXTS = new Set(['.txt', '.log', '.md', '.json']);
  const GUIDE_MIME_TO_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
  const GUIDE_EXT_TO_MIME = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.txt': 'text/plain',
    '.log': 'text/plain',
    '.md': 'text/markdown',
    '.json': 'application/json'
  };
  const GUIDE_TRUNCATE_NOTICE =
    '> ⚠️ 反馈内容较长，链接中已自动截断。请在弹窗中点击「复制 Markdown」后直接粘贴完整内容。';

  const GUIDE_FB_META = {
    bug: {
      label: 'Bug 反馈',
      category: 'bug',
      labels: ['bug', 'triage'],
      prefix: '[Bug] ',
      titlePlaceholder: '一句话概括遇到的问题（例如：安装或配置步骤中的报错）',
      descPlaceholder: '请描述遇到的问题、对应安装形态或复现步骤…'
    },
    feature: {
      label: '功能建议',
      category: 'feature',
      labels: ['enhancement', 'triage'],
      prefix: '[建议] ',
      titlePlaceholder: '一句话概括希望新增的功能或指引说明',
      descPlaceholder: '请描述你的使用场景与期望效果…'
    },
    ux: {
      label: '体验优化',
      category: 'polish',
      labels: ['enhancement', 'triage'],
      prefix: '[体验] ',
      titlePlaceholder: '一句话概括觉得不够顺手或不够清晰的地方',
      descPlaceholder: '请描述哪个步骤或交互可以做得更直观…'
    }
  };

  let guideFbKind = 'bug';
  let guideFbPreviewOpen = false;
  let guideFbCopyTimer = null;
  let guideFbPasteTimer = null;
  let guideFbImgCopyTimer = null;
  let guideFbDragDepth = 0;
  let guideFbAttSeq = 0;
  let guideFbSubmitting = false;
  let guideFbDragOver = false;
  let guideFbAttachments = [];
  let guideFbCopiedImageId = null;
  let guideFbSubmitted = null;

  const guideFbModal = document.getElementById('guide-feedback-modal');
  const guideFbDialog = guideFbModal ? guideFbModal.querySelector('.guide-fb-modal') : null;
  const guideFbClose = document.getElementById('guide-fb-close');
  const guideFbFormView = document.getElementById('guide-fb-form-view');
  const guideFbSuccessView = document.getElementById('guide-fb-success-view');
  const guideFbHoneypot = document.getElementById('guide-fb-honeypot');
  const guideFbKindGroup = document.getElementById('guide-fb-kind-group');
  const guideFbPrefix = document.getElementById('guide-fb-prefix');
  const guideFbTitleInput = document.getElementById('guide-fb-title-input');
  const guideFbDescInput = document.getElementById('guide-fb-desc-input');
  const guideFbFileInput = document.getElementById('guide-fb-file-input');
  const guideFbDropzone = document.getElementById('guide-fb-dropzone');
  const guideFbDropzoneTitle = document.getElementById('guide-fb-dropzone-title');
  const guideFbAttCounter = document.getElementById('guide-fb-att-counter');
  const guideFbPasteStatus = document.getElementById('guide-fb-paste-status');
  const guideFbAttError = document.getElementById('guide-fb-att-error');
  const guideFbAttList = document.getElementById('guide-fb-att-list');
  const guideFbIncludeEnv = document.getElementById('guide-fb-include-env');
  const guideFbEnvToggle = document.getElementById('guide-fb-env-toggle');
  const guideFbEnvPreview = document.getElementById('guide-fb-env-preview');
  const guideFbError = document.getElementById('guide-fb-error');
  const guideFbFallbackHint = document.getElementById('guide-fb-fallback-hint');
  const guideFbGatewayError = document.getElementById('guide-fb-gateway-error');
  const guideFbGatewayErrorText = document.getElementById('guide-fb-gateway-error-text');
  const guideFbGatewayGithub = document.getElementById('guide-fb-gateway-github');
  const guideFbGatewayCopy = document.getElementById('guide-fb-gateway-copy');
  const guideFbFootNote = document.getElementById('guide-fb-foot-note');
  const guideFbManualGithub = document.getElementById('guide-fb-manual-github');
  const guideFbCopyBtn = document.getElementById('guide-fb-copy');
  const guideFbSubmitBtn = document.getElementById('guide-fb-submit');
  const guideFbSuccessDesc = document.getElementById('guide-fb-success-desc');
  const guideFbSuccessIssueLink = document.getElementById('guide-fb-success-issue-link');
  const guideFbSuccessIssueNum = document.getElementById('guide-fb-success-issue-num');
  const guideFbSuccessIssueUrl = document.getElementById('guide-fb-success-issue-url');
  const guideFbSubmitAnother = document.getElementById('guide-fb-submit-another');
  const guideFbSuccessClose = document.getElementById('guide-fb-success-close');

  function guideGetExt(name) {
    const lower = String(name || '').trim().toLowerCase();
    const dot = lower.lastIndexOf('.');
    return dot > 0 && dot < lower.length - 1 ? lower.slice(dot) : '';
  }

  function guideFormatSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    const kb = bytes / 1024;
    if (kb < 1024) return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1).replace(/\.0$/, '')} KB`;
    return `${(kb / 1024).toFixed(2).replace(/\.?0+$/, '')} MB`;
  }

  function guideSanitizeLogText(raw) {
    return String(raw || '')
      .replace(/\/Users\/[^/\s"'`<>()[\]{}]+/g, '/Users/<redacted>')
      .replace(/\/home\/[^/\s"'`<>()[\]{}]+/g, '/home/<redacted>')
      .replace(/([A-Za-z]:\\Users\\)[^\\\s"'`<>()[\]{}]+/g, '$1<redacted>')
      .replace(/([A-Za-z]:\/Users\/)[^/\s"'`<>()[\]{}]+/g, '$1<redacted>')
      .replace(/\bgithub_pat_[A-Za-z0-9_-]{4,}/g, '[REDACTED_TOKEN]')
      .replace(/\b(?:ghp|gho|ghu|ghs|ghr|npm)_[A-Za-z0-9_-]{4,}/g, '[REDACTED_TOKEN]')
      .replace(/\bsk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{6,}/g, '[REDACTED_TOKEN]')
      .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_TOKEN]')
      .replace(/([?&](?:api_?key|key)=)[^&\s"'`<>()[\]{}#]+/gi, '$1[REDACTED_TOKEN]')
      .replace(/\b(x-(?:goog-)?api-key\s*[:=]\s*)[^\s"'`<>()[\]{},;]+/gi, '$1[REDACTED_TOKEN]')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi, 'Bearer [REDACTED_TOKEN]');
  }

  function guideReadFileText(file) {
    if (typeof file.text === 'function') return file.text();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => reject(reader.error || new Error('读取失败'));
      reader.readAsText(file);
    });
  }

  function guideCreateCanvas2D(w, h) {
    try {
      const c = document.createElement('canvas');
      if (typeof c.getContext !== 'function' || typeof c.toBlob !== 'function') return null;
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      return ctx ? { canvas: c, ctx } : null;
    } catch {
      return null;
    }
  }

  function guideCanvasToBlob(canvas, type, quality) {
    return new Promise((resolve) => {
      try {
        canvas.toBlob((blob) => resolve(blob || null), type, quality);
      } catch {
        resolve(null);
      }
    });
  }

  async function guideLoadDrawableImage(file) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bm = await createImageBitmap(file);
        return {
          width: bm.width,
          height: bm.height,
          draw: (ctx, w, h) => ctx.drawImage(bm, 0, 0, w, h),
          cleanup: () => { if (typeof bm.close === 'function') bm.close(); }
        };
      } catch {
        // fallback to HTMLImageElement
      }
    }
    if (typeof Image === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
    const objUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        const timer = setTimeout(() => { el.onload = null; el.onerror = null; reject(new Error('timeout')); }, 4000);
        el.onload = () => { clearTimeout(timer); resolve(el); };
        el.onerror = () => { clearTimeout(timer); reject(new Error('load failed')); };
        el.src = objUrl;
      });
      return {
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
        cleanup: () => { try { URL.revokeObjectURL(objUrl); } catch {} }
      };
    } catch {
      try { URL.revokeObjectURL(objUrl); } catch {}
      return null;
    }
  }

  async function guideCompressImageIfNeeded(file) {
    const mime = (file.type || '').toLowerCase();
    const ext = guideGetExt(file.name);
    if (file.size <= GUIDE_COMPRESS_THRESHOLD || mime === 'image/gif' || ext === '.gif') {
      return { file, compressed: false };
    }
    if (!guideCreateCanvas2D(1, 1)) return { file, compressed: false };
    const drawable = await guideLoadDrawableImage(file);
    if (!drawable || drawable.width <= 0 || drawable.height <= 0) return { file, compressed: false };
    try {
      const scale = drawable.width > GUIDE_MAX_COMPRESS_WIDTH ? GUIDE_MAX_COMPRESS_WIDTH / drawable.width : 1;
      const w = Math.max(1, Math.round(drawable.width * scale));
      const h = Math.max(1, Math.round(drawable.height * scale));
      const surface = guideCreateCanvas2D(w, h);
      if (!surface) return { file, compressed: false };
      drawable.draw(surface.ctx, w, h);

      let blob = await guideCanvasToBlob(surface.canvas, 'image/webp', 0.84);
      let outMime = 'image/webp';
      let outExt = 'webp';
      if (!blob || blob.type !== 'image/webp' || blob.size >= file.size) {
        const jpeg = await guideCanvasToBlob(surface.canvas, 'image/jpeg', 0.84);
        if (jpeg && (!blob || jpeg.size < blob.size)) {
          blob = jpeg;
          outMime = 'image/jpeg';
          outExt = 'jpg';
        }
      }
      if (!blob || blob.size <= 0 || blob.size >= file.size) return { file, compressed: false };
      const dot = (file.name || '').lastIndexOf('.');
      const nextName = dot > 0 ? `${file.name.slice(0, dot)}.${outExt}` : `${file.name || 'screenshot'}.${outExt}`;
      return {
        file: new File([blob], nextName, { type: blob.type || outMime, lastModified: file.lastModified || Date.now() }),
        compressed: true
      };
    } catch {
      return { file, compressed: false };
    } finally {
      drawable.cleanup();
    }
  }

  async function guideCopyImageToClipboard(file) {
    if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem === 'undefined') {
      return { ok: false, error: '当前浏览器暂不支持复制图片，请直接将图片拖入 GitHub 编辑器。' };
    }
    try {
      const mime = (file.type || 'image/png').toLowerCase();
      if (mime === 'image/png') {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': file })]);
        return { ok: true };
      }
      if (guideCreateCanvas2D(1, 1)) {
        const drawable = await guideLoadDrawableImage(file);
        if (drawable && drawable.width > 0 && drawable.height > 0) {
          try {
            const surface = guideCreateCanvas2D(drawable.width, drawable.height);
            if (surface) {
              drawable.draw(surface.ctx, drawable.width, drawable.height);
              const pngBlob = await guideCanvasToBlob(surface.canvas, 'image/png');
              if (pngBlob) {
                await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
                return { ok: true };
              }
            }
          } finally {
            drawable.cleanup();
          }
        }
      }
      await navigator.clipboard.write([new ClipboardItem({ [mime]: file })]);
      return { ok: true };
    } catch {
      return { ok: false, error: '复制图片失败，请检查剪贴板权限或直接拖入 GitHub 编辑器。' };
    }
  }

  function guideClassifyFile(file) {
    const name = file.name || 'unnamed';
    const ext = guideGetExt(name);
    const mime = (file.type || '').toLowerCase().trim();
    if (mime === 'image/svg+xml' || ext === '.svg') {
      return { ok: false, error: `不支持 SVG 文件「${name}」，请上传 PNG / JPEG / WebP / GIF 图片或文本日志。` };
    }
    if (GUIDE_ALLOWED_IMG_MIMES.has(mime)) {
      if (ext && !GUIDE_ALLOWED_IMG_EXTS.has(ext)) {
        return { ok: false, error: `不支持的文件类型「${name}」，仅支持常见图片与 .txt / .log / .md / .json 日志。` };
      }
      return { ok: true, kind: 'image', mime };
    }
    if (!mime && GUIDE_ALLOWED_IMG_EXTS.has(ext)) {
      return { ok: true, kind: 'image', mime: GUIDE_EXT_TO_MIME[ext] || 'image/png' };
    }
    if (GUIDE_ALLOWED_TXT_EXTS.has(ext)) {
      if (mime && (mime.startsWith('image/') || mime.startsWith('video/') || mime.startsWith('audio/') || mime.includes('msdownload'))) {
        return { ok: false, error: `不支持的文件类型「${name}」，请上传纯文本日志。` };
      }
      return { ok: true, kind: 'text', mime: mime || GUIDE_EXT_TO_MIME[ext] || 'text/plain' };
    }
    return { ok: false, error: `不支持的文件类型「${name}」，仅支持 PNG / JPEG / WebP / GIF 图片与 .txt / .log / .md / .json 日志。` };
  }

  function guideRevokeItem(item) {
    if (item && item.previewUrl && typeof URL.revokeObjectURL === 'function') {
      try { URL.revokeObjectURL(item.previewUrl); } catch {}
    }
  }

  function guideClearAttachments() {
    guideFbAttachments.forEach(guideRevokeItem);
    guideFbAttachments = [];
    guideFbCopiedImageId = null;
    if (guideFbAttError) guideFbAttError.hidden = true;
    if (guideFbPasteStatus) guideFbPasteStatus.hidden = true;
  }

  function guideResetForm() {
    guideClearAttachments();
    if (guideFbTitleInput) guideFbTitleInput.value = '';
    if (guideFbDescInput) guideFbDescInput.value = '';
    if (guideFbHoneypot) guideFbHoneypot.value = '';
    if (guideFbError) guideFbError.hidden = true;
    if (guideFbFallbackHint) guideFbFallbackHint.hidden = true;
    if (guideFbGatewayError) guideFbGatewayError.hidden = true;
    guideFbSubmitted = null;
    guideFbSubmitting = false;
    syncGuideFeedbackUI();
  }

  function guideNextScreenshotName(mime, usedSet) {
    const ext = GUIDE_MIME_TO_EXT[mime] || 'png';
    let idx = 1;
    while (
      usedSet.has(`screenshot-${idx}.png`) ||
      usedSet.has(`screenshot-${idx}.jpg`) ||
      usedSet.has(`screenshot-${idx}.webp`) ||
      usedSet.has(`screenshot-${idx}.gif`)
    ) {
      idx += 1;
    }
    const name = `screenshot-${idx}.${ext}`;
    usedSet.add(name);
    return name;
  }

  async function guideAddIncomingFiles(fileList, opts) {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    if (guideFbAttError) guideFbAttError.hidden = true;
    if (guideFbGatewayError) guideFbGatewayError.hidden = true;

    let totalBytes = guideFbAttachments.reduce((s, a) => s + a.size, 0);
    if (guideFbAttachments.length >= GUIDE_MAX_ATTACHMENTS) {
      if (guideFbAttError) {
        guideFbAttError.textContent = `最多支持 ${GUIDE_MAX_ATTACHMENTS} 个附件，请先移除已有附件后再添加。`;
        guideFbAttError.hidden = false;
      }
      return;
    }

    const added = [];
    let firstErr = '';
    for (const rawFile of incoming) {
      if (guideFbAttachments.length + added.length >= GUIDE_MAX_ATTACHMENTS) {
        if (!firstErr) firstErr = `最多支持 ${GUIDE_MAX_ATTACHMENTS} 个附件，超出的文件已忽略。`;
        break;
      }
      const cls = guideClassifyFile(rawFile);
      if (!cls.ok) {
        if (!firstErr) firstErr = cls.error;
        continue;
      }
      if (cls.kind === 'text') {
        if (rawFile.size > GUIDE_MAX_TEXT_BYTES) {
          if (!firstErr) firstErr = `文本日志「${rawFile.name}」（${guideFormatSize(rawFile.size)}）超过 100 KB 上限。`;
          continue;
        }
        let rawText = '';
        try {
          rawText = await guideReadFileText(rawFile);
        } catch {
          if (!firstErr) firstErr = `无法读取文本日志「${rawFile.name}」。`;
          continue;
        }
        const sanitizedContent = guideSanitizeLogText(rawText);
        const sanitizedFile = new File([sanitizedContent], rawFile.name, {
          type: cls.mime,
          lastModified: rawFile.lastModified || Date.now()
        });
        if (totalBytes + sanitizedFile.size > GUIDE_MAX_TOTAL_BYTES) {
          if (!firstErr) firstErr = `加入「${rawFile.name}」后附件总大小将超过 10 MB 上限。`;
          continue;
        }
        guideFbAttSeq += 1;
        added.push({
          id: `guide-att-${guideFbAttSeq}`,
          kind: 'text',
          file: sanitizedFile,
          name: sanitizedFile.name,
          size: sanitizedFile.size,
          compressed: false,
          sanitizedContent
        });
        totalBytes += sanitizedFile.size;
      } else {
        const { file: finalFile, compressed } = await guideCompressImageIfNeeded(rawFile);
        if (finalFile.size > GUIDE_MAX_IMAGE_BYTES) {
          if (!firstErr) firstErr = `图片「${rawFile.name}」（${guideFormatSize(finalFile.size)}）超过 4 MB 上限，请裁剪或压缩后重试。`;
          continue;
        }
        if (totalBytes + finalFile.size > GUIDE_MAX_TOTAL_BYTES) {
          if (!firstErr) firstErr = `加入「${finalFile.name}」后附件总大小将超过 10 MB 上限。`;
          continue;
        }
        guideFbAttSeq += 1;
        let previewUrl = '';
        try {
          if (typeof URL.createObjectURL === 'function') previewUrl = URL.createObjectURL(finalFile);
        } catch {}
        added.push({
          id: `guide-att-${guideFbAttSeq}`,
          kind: 'image',
          file: finalFile,
          name: finalFile.name,
          size: finalFile.size,
          compressed,
          previewUrl
        });
        totalBytes += finalFile.size;
      }
    }

    if (added.length) {
      guideFbAttachments.push(...added);
      if (opts && opts.fromPaste && guideFbPasteStatus) {
        guideFbPasteStatus.textContent = `✓ 已从剪贴板添加截图：${added.map((a) => a.name).join('、')}`;
        guideFbPasteStatus.hidden = false;
        clearTimeout(guideFbPasteTimer);
        guideFbPasteTimer = setTimeout(() => {
          guideFbPasteStatus.hidden = true;
        }, 2600);
      }
    }
    if (firstErr && guideFbAttError) {
      guideFbAttError.textContent = firstErr;
      guideFbAttError.hidden = false;
    }
    syncGuideFeedbackUI();
  }

  function detectGuidePlatformSummary() {
    const ua = (navigator.userAgent || '').toLowerCase();
    const plat = (navigator.platform || '').toLowerCase();
    const combined = `${plat} ${ua}`;
    let os = 'Unknown';
    if (combined.includes('mac') || combined.includes('darwin')) os = 'macOS';
    else if (combined.includes('win')) os = 'Windows';
    else if (combined.includes('linux') || combined.includes('x11')) os = 'Linux';

    let browser = 'Browser';
    if (ua.includes('edg/')) browser = 'Edge';
    else if (ua.includes('chrome/') && !ua.includes('edg/')) browser = 'Chrome';
    else if (ua.includes('firefox/')) browser = 'Firefox';
    else if (ua.includes('safari/') && !ua.includes('chrome/')) browser = 'Safari';
    return `${os} · ${browser}`;
  }

  function formatGuideEnvLines() {
    const viewport = `${Math.round(window.innerWidth || 0)}x${Math.round(window.innerHeight || 0)}`;
    return [
      '- 来源: 安装指南 (Install Guide)',
      `- 版本: ${GUIDE_VERSION}`,
      `- 平台: ${detectGuidePlatformSummary()}`,
      `- 视口: ${viewport}`
    ].join('\n');
  }

  function buildGuideTitle() {
    const meta = GUIDE_FB_META[guideFbKind] || GUIDE_FB_META.bug;
    const raw = (guideFbTitleInput.value || '').replace(/\s+/g, ' ').trim();
    if (!raw) return `${meta.prefix}${meta.label}`;
    const full = raw.toLowerCase().startsWith(meta.prefix.trim().toLowerCase())
      ? raw
      : `${meta.prefix}${raw}`;
    return full.length > 180 ? `${full.slice(0, 179)}…` : full;
  }

  function formatGuideTextAttachmentsMd() {
    const logs = guideFbAttachments.filter((a) => a.kind === 'text' && typeof a.sanitizedContent === 'string');
    if (!logs.length) return '';
    const blocks = logs.map((att) => {
      const safeName = att.name.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const content = att.sanitizedContent.replace(/\r\n/g, '\n').trimEnd();
      const runs = content.match(/`+/g) || [];
      let maxRun = 0;
      runs.forEach((r) => { if (r.length > maxRun) maxRun = r.length; });
      const fence = '`'.repeat(Math.max(3, maxRun + 1));
      const lower = att.name.toLowerCase();
      const lang = lower.endsWith('.json') ? 'json' : lower.endsWith('.md') ? 'markdown' : 'text';
      return `<details>\n<summary>📎 ${safeName}（已自动脱敏）</summary>\n\n${fence}${lang}\n${content}\n${fence}\n\n</details>`;
    });
    return `## 附带脱敏日志\n\n${blocks.join('\n\n')}`;
  }

  function buildGuideMarkdown(options) {
    const meta = GUIDE_FB_META[guideFbKind] || GUIDE_FB_META.bug;
    const desc = (guideFbDescInput.value || '').trim();
    const sections = [
      `## 反馈类型\n${meta.label}`,
      `## 问题描述\n${desc || '（请补充具体现象、对应安装形态或复现步骤）'}`
    ];
    if (!options || options.includeLogs !== false) {
      const logsMd = formatGuideTextAttachmentsMd();
      if (logsMd) sections.push(logsMd);
    }
    if (guideFbIncludeEnv.checked) {
      sections.push(`## 脱敏运行环境\n${formatGuideEnvLines()}`);
    }
    return sections.join('\n\n');
  }

  function composeGuideIssueUrl(labels, title, body) {
    const params = new URLSearchParams();
    params.set('labels', labels.join(','));
    params.set('title', title);
    params.set('body', body);
    return `${GUIDE_ISSUES_NEW_URL}?${params.toString()}`;
  }

  function buildGuideIssueUrl() {
    const meta = GUIDE_FB_META[guideFbKind] || GUIDE_FB_META.bug;
    const title = buildGuideTitle();
    const body = buildGuideMarkdown({ includeLogs: true });
    const direct = composeGuideIssueUrl(meta.labels, title, body);
    if (direct.length <= GUIDE_MAX_URL_LENGTH) return direct;

    if (guideFbAttachments.some((a) => a.kind === 'text')) {
      const withoutLogs = buildGuideMarkdown({ includeLogs: false });
      const candidateWithoutLogs = composeGuideIssueUrl(meta.labels, title, `${withoutLogs}\n\n${GUIDE_TRUNCATE_NOTICE}`);
      if (candidateWithoutLogs.length <= GUIDE_MAX_URL_LENGTH) return candidateWithoutLogs;
    }

    const desc = (guideFbDescInput.value || '').trim();
    const prefix = `## 反馈类型\n${meta.label}\n\n## 问题描述\n`;
    const suffix = guideFbIncludeEnv.checked
      ? `\n\n${GUIDE_TRUNCATE_NOTICE}\n\n## 脱敏运行环境\n${formatGuideEnvLines()}`
      : `\n\n${GUIDE_TRUNCATE_NOTICE}`;

    let lo = 0;
    let hi = desc.length;
    let best = composeGuideIssueUrl(meta.labels, title, `${prefix}${suffix}`);
    if (best.length > GUIDE_MAX_URL_LENGTH) {
      return composeGuideIssueUrl(meta.labels, title, GUIDE_TRUNCATE_NOTICE);
    }
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const cut = desc.slice(0, mid).trimEnd();
      const candidate = composeGuideIssueUrl(
        meta.labels,
        title,
        cut ? `${prefix}${cut}…${suffix}` : `${prefix}${suffix}`
      );
      if (candidate.length <= GUIDE_MAX_URL_LENGTH) {
        best = candidate;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  }

  function renderGuideAttachments() {
    if (!guideFbAttList) return;
    if (guideFbAttCounter) guideFbAttCounter.textContent = `${guideFbAttachments.length} / ${GUIDE_MAX_ATTACHMENTS}`;
    if (guideFbDropzone) {
      guideFbDropzone.classList.toggle('is-dragover', guideFbDragOver);
      guideFbDropzone.classList.toggle('is-full', guideFbAttachments.length >= GUIDE_MAX_ATTACHMENTS);
    }
    if (guideFbDropzoneTitle) {
      guideFbDropzoneTitle.textContent = guideFbDragOver
        ? '松开鼠标即可添加附件'
        : '点击选择、拖拽文件，或直接 ⌘+V / Ctrl+V 粘贴截图';
    }
    if (guideFbFileInput) {
      guideFbFileInput.disabled = guideFbSubmitting || guideFbAttachments.length >= GUIDE_MAX_ATTACHMENTS;
    }

    guideFbAttList.innerHTML = '';
    if (!guideFbAttachments.length) {
      guideFbAttList.hidden = true;
      return;
    }

    guideFbAttList.hidden = false;
    guideFbAttachments.forEach((item, index) => {
      const card = document.createElement('div');
      card.className = `guide-fb-att-card ${item.kind === 'image' ? 'is-image' : 'is-text'}`;

      if (item.kind === 'image') {
        const thumbWrap = document.createElement('div');
        thumbWrap.className = 'guide-fb-att-thumb-wrap';
        if (item.previewUrl) {
          const img = document.createElement('img');
          img.src = item.previewUrl;
          img.alt = item.name;
          img.className = 'guide-fb-att-thumb';
          thumbWrap.appendChild(img);
        }
        card.appendChild(thumbWrap);
      } else {
        const fileBox = document.createElement('div');
        fileBox.className = 'guide-fb-att-file-box';
        fileBox.setAttribute('aria-hidden', 'true');
        fileBox.textContent = String(index + 1).padStart(2, '0');
        card.appendChild(fileBox);
      }

      const meta = document.createElement('div');
      meta.className = 'guide-fb-att-meta';

      const nameEl = document.createElement('div');
      nameEl.className = 'guide-fb-att-name';
      nameEl.title = item.name;
      nameEl.textContent = item.name;
      meta.appendChild(nameEl);

      const subEl = document.createElement('div');
      subEl.className = 'guide-fb-att-sub';
      const sizeSpan = document.createElement('span');
      sizeSpan.textContent = guideFormatSize(item.size);
      subEl.appendChild(sizeSpan);

      if (item.kind === 'image' && item.compressed) {
        const tag = document.createElement('span');
        tag.className = 'guide-fb-att-tag is-accent';
        tag.textContent = '已压缩';
        subEl.appendChild(tag);
      } else if (item.kind === 'text') {
        const tag = document.createElement('span');
        tag.className = 'guide-fb-att-tag is-ok';
        tag.textContent = '已自动脱敏';
        subEl.appendChild(tag);
      }
      meta.appendChild(subEl);

      if (item.kind === 'image') {
        const copyImgBtn = document.createElement('button');
        copyImgBtn.type = 'button';
        copyImgBtn.className = 'guide-fb-copy-img-btn';
        copyImgBtn.disabled = guideFbSubmitting;
        copyImgBtn.textContent = guideFbCopiedImageId === item.id ? '已复制图片' : '复制图片';
        copyImgBtn.addEventListener('click', async () => {
          const res = await guideCopyImageToClipboard(item.file);
          if (!res.ok) {
            if (guideFbFallbackHint) {
              guideFbFallbackHint.textContent = res.error;
              guideFbFallbackHint.hidden = false;
            }
            return;
          }
          guideFbCopiedImageId = item.id;
          renderGuideAttachments();
          clearTimeout(guideFbImgCopyTimer);
          guideFbImgCopyTimer = setTimeout(() => {
            guideFbCopiedImageId = null;
            renderGuideAttachments();
          }, 1800);
        });
        meta.appendChild(copyImgBtn);
      }

      card.appendChild(meta);

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'guide-fb-att-remove';
      rmBtn.disabled = guideFbSubmitting;
      rmBtn.setAttribute('aria-label', `移除附件 ${item.name}`);
      rmBtn.textContent = '×';
      rmBtn.addEventListener('click', () => {
        guideRevokeItem(item);
        guideFbAttachments = guideFbAttachments.filter((a) => a.id !== item.id);
        if (guideFbAttError) guideFbAttError.hidden = true;
        syncGuideFeedbackUI();
      });
      card.appendChild(rmBtn);

      guideFbAttList.appendChild(card);
    });
  }

  function syncGuideFeedbackUI() {
    const meta = GUIDE_FB_META[guideFbKind] || GUIDE_FB_META.bug;
    const hasEndpoint = Boolean(getFeedbackEndpoint());

    if (guideFbFormView) guideFbFormView.hidden = Boolean(guideFbSubmitted);
    if (guideFbSuccessView) guideFbSuccessView.hidden = !guideFbSubmitted;

    if (guideFbSubmitted) {
      if (guideFbSuccessDesc) {
        guideFbSuccessDesc.textContent = guideFbSubmitted.uploadedImagesCount > 0
          ? `已为你创建公开 GitHub Issue，并同步上传 ${guideFbSubmitted.uploadedImagesCount} 张截图。`
          : '已为你创建公开 GitHub Issue，可在下方直接追踪处理进度。';
      }
      if (guideFbSuccessIssueLink) guideFbSuccessIssueLink.href = guideFbSubmitted.issueUrl;
      if (guideFbSuccessIssueNum) guideFbSuccessIssueNum.textContent = `ISSUE #${guideFbSubmitted.issueNumber}`;
      if (guideFbSuccessIssueUrl) guideFbSuccessIssueUrl.textContent = guideFbSubmitted.issueUrl;
      return;
    }

    if (guideFbPrefix) guideFbPrefix.textContent = `自动加前缀 ${meta.prefix.trim()}`;
    if (guideFbTitleInput) {
      guideFbTitleInput.placeholder = meta.titlePlaceholder;
      guideFbTitleInput.disabled = guideFbSubmitting;
    }
    if (guideFbDescInput) {
      guideFbDescInput.placeholder = meta.descPlaceholder;
      guideFbDescInput.disabled = guideFbSubmitting;
    }
    if (guideFbIncludeEnv) guideFbIncludeEnv.disabled = guideFbSubmitting;
    if (guideFbClose) guideFbClose.disabled = guideFbSubmitting;
    if (guideFbEnvToggle) {
      guideFbEnvToggle.setAttribute('aria-expanded', String(guideFbPreviewOpen));
      guideFbEnvToggle.textContent = guideFbPreviewOpen ? '收起附带内容 ▴' : '预览附带内容 ▾';
    }
    if (guideFbEnvPreview) {
      guideFbEnvPreview.hidden = !guideFbPreviewOpen;
      guideFbEnvPreview.textContent = formatGuideEnvLines();
    }
    if (guideFbFootNote) {
      guideFbFootNote.textContent = hasEndpoint
        ? '将通过反馈网关直接创建公开 GitHub Issue'
        : '跳转至公开 GitHub Issue 页面，提交前可继续编辑';
    }
    if (guideFbManualGithub) {
      guideFbManualGithub.hidden = !hasEndpoint;
      guideFbManualGithub.disabled = guideFbSubmitting;
    }
    if (guideFbCopyBtn) guideFbCopyBtn.disabled = guideFbSubmitting;
    if (guideFbSubmitBtn) {
      guideFbSubmitBtn.disabled = guideFbSubmitting;
      if (guideFbSubmitting) {
        guideFbSubmitBtn.textContent = '正在上传附件并提交…';
      } else {
        guideFbSubmitBtn.textContent = hasEndpoint ? '直接提交反馈 →' : '前往 GitHub 提交 Issue →';
      }
    }

    renderGuideAttachments();
  }

  function openGuideFeedback() {
    if (!guideFbModal) return;
    guideFbModal.hidden = false;
    if (guideFbError) guideFbError.hidden = true;
    syncGuideFeedbackUI();
    requestAnimationFrame(() => guideFbTitleInput && guideFbTitleInput.focus());
  }

  function closeGuideFeedback() {
    if (!guideFbModal || guideFbModal.hidden || guideFbSubmitting) return;
    if (guideFbSubmitted) guideResetForm();
    guideFbModal.hidden = true;
  }

  function handleGuideGitHubFallback() {
    if (!guideFbTitleInput.value.trim() && !guideFbDescInput.value.trim()) {
      guideFbError.textContent = '请先填写标题或问题描述，方便快速定位问题。';
      guideFbError.hidden = false;
      guideFbTitleInput.focus();
      return;
    }
    guideFbError.hidden = true;
    window.open(buildGuideIssueUrl(), '_blank', 'noopener,noreferrer');

    const imgs = guideFbAttachments.filter((a) => a.kind === 'image');
    if (imgs.length === 1) {
      guideCopyImageToClipboard(imgs[0].file).then((res) => {
        if (!guideFbFallbackHint) return;
        guideFbFallbackHint.textContent = res.ok
          ? '已为你复制截图，进入 GitHub 页面后按 ⌘+V（或 Ctrl+V）即可直接贴图。'
          : '已打开 GitHub 页面。当前环境暂不支持自动复制图片，请将截图拖入 GitHub 编辑器或点击卡片上的「复制图片」。';
        guideFbFallbackHint.hidden = false;
      });
    } else if (imgs.length > 1) {
      if (guideFbFallbackHint) {
        guideFbFallbackHint.textContent = '已附带多张截图，请点击上方卡片的「复制图片」逐张粘贴到 GitHub Issue 中。';
        guideFbFallbackHint.hidden = false;
      }
    } else if (guideFbFallbackHint) {
      guideFbFallbackHint.hidden = true;
    }
  }

  async function handleGuideDirectSubmit(endpoint) {
    if (guideFbSubmitting) return;
    const rawTitle = (guideFbTitleInput.value || '').replace(/\s+/g, ' ').trim();
    const rawDesc = (guideFbDescInput.value || '').trim();
    if (!rawTitle && !rawDesc) {
      guideFbError.textContent = '请先填写标题或问题描述，方便快速定位问题。';
      guideFbError.hidden = false;
      guideFbTitleInput.focus();
      return;
    }
    guideFbError.hidden = true;
    if (guideFbGatewayError) guideFbGatewayError.hidden = true;
    if (guideFbFallbackHint) guideFbFallbackHint.hidden = true;
    guideFbSubmitting = true;
    syncGuideFeedbackUI();

    const meta = GUIDE_FB_META[guideFbKind] || GUIDE_FB_META.bug;
    let derivedTitle = rawTitle;
    if (!derivedTitle && rawDesc) {
      const firstLine = rawDesc.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).find(Boolean) || rawDesc;
      derivedTitle = firstLine.slice(0, 48).trimEnd();
    }
    const finalTitle = derivedTitle.slice(0, 160);
    const finalBody = (rawDesc || derivedTitle).slice(0, 6000);

    const formData = new FormData();
    formData.append('category', meta.category);
    formData.append('title', finalTitle);
    formData.append('body', finalBody);
    if (guideFbIncludeEnv.checked) {
      formData.append('environment', formatGuideEnvLines().slice(0, 1500));
    }
    formData.append('website', guideFbHoneypot ? guideFbHoneypot.value : '');
    guideFbAttachments.slice(0, GUIDE_MAX_ATTACHMENTS).forEach((item) => {
      formData.append('attachments', item.file, item.name);
    });

    try {
      const res = await fetch(endpoint, { method: 'POST', body: formData });
      let data = null;
      try { data = await res.json(); } catch {}
      if ((res.ok || res.status === 200 || res.status === 201) && data && data.ok === true && typeof data.issueNumber === 'number' && typeof data.issueUrl === 'string' && /^https:\/\//i.test(data.issueUrl)) {
        guideFbSubmitting = false;
        guideFbSubmitted = {
          issueNumber: data.issueNumber,
          issueUrl: data.issueUrl,
          uploadedImagesCount: typeof data.uploadedImagesCount === 'number' ? data.uploadedImagesCount : 0
        };
        syncGuideFeedbackUI();
        return;
      }
      const serverErr = data && typeof data.error === 'string' ? data.error.trim() : '';
      guideFbSubmitting = false;
      let msg = serverErr;
      if (!msg) {
        if (res.status === 429 || (data && data.code === 'RATE_LIMITED')) {
          msg = '提交过于频繁，已触发限流保护。你的输入与附件均已保留，可稍后再试或改用 GitHub 手动提交。';
        } else if (res.status >= 500) {
          msg = '反馈服务暂时不可用，已保留你的输入与附件，请稍后重试或改用 GitHub 手动提交。';
        } else {
          msg = `提交失败（HTTP ${res.status}），已保留你的输入与附件，可改用 GitHub 手动提交。`;
        }
      }
      if (guideFbGatewayError && guideFbGatewayErrorText) {
        guideFbGatewayErrorText.textContent = msg;
        guideFbGatewayError.hidden = false;
      }
      syncGuideFeedbackUI();
    } catch {
      guideFbSubmitting = false;
      if (guideFbGatewayError && guideFbGatewayErrorText) {
        guideFbGatewayErrorText.textContent = '网络连接失败，无法到达反馈网关。已保留你的输入与附件，请重试或改用 GitHub 手动提交。';
        guideFbGatewayError.hidden = false;
      }
      syncGuideFeedbackUI();
    }
  }

  function handleGuideCopyMarkdown() {
    copyText(buildGuideMarkdown({ includeLogs: true })).then(() => {
      guideFbCopyBtn.textContent = '已复制';
      guideFbCopyBtn.classList.add('is-copied');
      clearTimeout(guideFbCopyTimer);
      guideFbCopyTimer = setTimeout(() => {
        guideFbCopyBtn.textContent = '复制 Markdown';
        guideFbCopyBtn.classList.remove('is-copied');
      }, 1800);
    }).catch(() => {
      guideFbCopyBtn.textContent = '复制失败';
      clearTimeout(guideFbCopyTimer);
      guideFbCopyTimer = setTimeout(() => {
        guideFbCopyBtn.textContent = '复制 Markdown';
      }, 1800);
    });
  }

  if (guideFbModal && guideFbKindGroup) {
    wireSegmentedGroup(guideFbKindGroup, 'fbKind', 'aria-checked', (val) => {
      if (guideFbSubmitting) return;
      guideFbKind = val;
      syncGuideFeedbackUI();
    });

    document.querySelectorAll('[data-feedback-trigger]').forEach((trigger) => {
      trigger.addEventListener('click', (e) => {
        e.preventDefault();
        openGuideFeedback();
      });
    });

    guideFbClose.addEventListener('click', closeGuideFeedback);
    if (guideFbSuccessClose) guideFbSuccessClose.addEventListener('click', closeGuideFeedback);
    if (guideFbSubmitAnother) {
      guideFbSubmitAnother.addEventListener('click', () => {
        guideResetForm();
        requestAnimationFrame(() => guideFbTitleInput && guideFbTitleInput.focus());
      });
    }
    guideFbModal.addEventListener('click', (e) => {
      if (e.target === guideFbModal) closeGuideFeedback();
    });
    if (guideFbDialog) {
      guideFbDialog.addEventListener('dragover', (e) => {
        if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault();
      });
      guideFbDialog.addEventListener('drop', (e) => {
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) e.preventDefault();
      });
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !guideFbModal.hidden) {
        e.preventDefault();
        closeGuideFeedback();
      }
    });

    window.addEventListener('resize', () => {
      if (!guideFbModal.hidden) syncGuideFeedbackUI();
    }, { passive: true });

    window.addEventListener('paste', (e) => {
      if (guideFbModal.hidden || guideFbSubmitted || guideFbSubmitting) return;
      const cd = e.clipboardData;
      if (!cd) return;
      const rawImgs = [];
      if (cd.items && cd.items.length) {
        for (const item of Array.from(cd.items)) {
          if (item.kind === 'file' && (item.type || '').toLowerCase().startsWith('image/')) {
            const f = item.getAsFile();
            if (f) rawImgs.push(f);
          }
        }
      }
      if (!rawImgs.length && cd.files && cd.files.length) {
        for (const f of Array.from(cd.files)) {
          if ((f.type || '').toLowerCase().startsWith('image/')) rawImgs.push(f);
        }
      }
      if (!rawImgs.length) return; // 纯文本绝不拦截
      e.preventDefault();
      const used = new Set(guideFbAttachments.map((a) => a.name.toLowerCase()));
      const renamed = rawImgs.map((f) => {
        const mime = (f.type || 'image/png').toLowerCase();
        if (mime === 'image/svg+xml') return f;
        return new File([f], guideNextScreenshotName(mime, used), { type: mime, lastModified: f.lastModified || Date.now() });
      });
      void guideAddIncomingFiles(renamed, { fromPaste: true });
    });

    if (guideFbDropzone && guideFbFileInput) {
      guideFbDropzone.addEventListener('click', () => {
        if (!guideFbSubmitting && guideFbAttachments.length < GUIDE_MAX_ATTACHMENTS) {
          guideFbFileInput.click();
        }
      });
      guideFbDropzone.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !guideFbSubmitting && guideFbAttachments.length < GUIDE_MAX_ATTACHMENTS) {
          e.preventDefault();
          guideFbFileInput.click();
        }
      });
      guideFbDropzone.addEventListener('dragenter', (e) => {
        e.preventDefault();
        e.stopPropagation();
        guideFbDragDepth += 1;
        guideFbDragOver = true;
        renderGuideAttachments();
      });
      guideFbDropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!guideFbDragOver) {
          guideFbDragOver = true;
          renderGuideAttachments();
        }
      });
      guideFbDropzone.addEventListener('dragleave', (e) => {
        e.preventDefault();
        e.stopPropagation();
        guideFbDragDepth = Math.max(0, guideFbDragDepth - 1);
        if (guideFbDragDepth === 0) {
          guideFbDragOver = false;
          renderGuideAttachments();
        }
      });
      guideFbDropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        guideFbDragDepth = 0;
        guideFbDragOver = false;
        renderGuideAttachments();
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
          void guideAddIncomingFiles(e.dataTransfer.files);
        }
      });
      guideFbFileInput.addEventListener('change', (e) => {
        const files = e.target.files ? Array.from(e.target.files) : [];
        e.target.value = '';
        if (files.length) void guideAddIncomingFiles(files);
      });
    }

    guideFbEnvToggle.addEventListener('click', () => {
      guideFbPreviewOpen = !guideFbPreviewOpen;
      syncGuideFeedbackUI();
    });

    [guideFbTitleInput, guideFbDescInput].forEach((input) => {
      input.addEventListener('input', () => {
        if (!guideFbError.hidden) guideFbError.hidden = true;
        if (guideFbGatewayError && !guideFbGatewayError.hidden) guideFbGatewayError.hidden = true;
      });
    });

    guideFbCopyBtn.addEventListener('click', handleGuideCopyMarkdown);
    if (guideFbGatewayCopy) guideFbGatewayCopy.addEventListener('click', handleGuideCopyMarkdown);
    if (guideFbManualGithub) guideFbManualGithub.addEventListener('click', handleGuideGitHubFallback);
    if (guideFbGatewayGithub) guideFbGatewayGithub.addEventListener('click', handleGuideGitHubFallback);

    guideFbSubmitBtn.addEventListener('click', () => {
      const endpoint = getFeedbackEndpoint();
      if (endpoint) {
        void handleGuideDirectSubmit(endpoint);
      } else {
        handleGuideGitHubFallback();
      }
    });

    syncGuideFeedbackUI();
  }
})();
