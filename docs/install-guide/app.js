(() => {
  'use strict';

  const STORAGE_KEY = 'branch-lens-install-progress-v1';

  /* ========================================================================
     1. 安装向导数据（严格对齐 BranchLens v0.3.5 仓库现状与 README）
     ======================================================================== */

  function buildProfilePatchCommand(profile) {
    return `node -e '
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const file = path.join(os.homedir(), ".dsh", "profiles", "${profile}", "package.json");
const packs = path.join(os.homedir(), ".branch-lens", "dsh-local-packs");
const bl = "file:" + path.join(packs, "branch-lens-0.3.5.tgz");
const dsh = "file:" + path.join(packs, "branch-lens-dsh-0.3.5.tgz");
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
    "branch-lens": "file:/Users/你的用户名/.branch-lens/dsh-local-packs/branch-lens-0.3.5.tgz",
    "branch-lens-dsh": "file:/Users/你的用户名/.branch-lens/dsh-local-packs/branch-lens-dsh-0.3.5.tgz"
  },
  "pnpm": {
    "overrides": {
      "branch-lens": "file:/Users/你的用户名/.branch-lens/dsh-local-packs/branch-lens-0.3.5.tgz"
    }
  },
  "overrides": {
    "branch-lens": "file:/Users/你的用户名/.branch-lens/dsh-local-packs/branch-lens-0.3.5.tgz"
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
        '<strong>本地双 .tgz 打包路径（离线 / 源码调试）</strong>：<code>v0.3.5</code> 已同时支持 npm 官方安装与本地 <code>.tgz</code> 两种方式。从源码本地安装时，因插件依赖 <code>branch-lens@^0.3.5</code>，请先同时打包两个 <code>.tgz</code> 到 <code>~/.branch-lens/dsh-local-packs/</code> 再写入桌面版配置档，确保依赖全部走本地解析。',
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
          desc: '将 branch-lens-0.3.5.tgz 与 branch-lens-dsh-0.3.5.tgz 一起打包到 ~/.branch-lens/dsh-local-packs/，后续升级只需重新覆盖打包即可。',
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
          desc: '确认 Node.js、Git、包管理器与本机 Chrome / Codex 状态正常。',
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
        '<strong>npm 官方一键安装（v0.3.5）</strong>：已支持直接从 npm 安装 <code>branch-lens@0.3.5</code> 与 <code>branch-lens-dsh@0.3.5</code>；如需离线安装或源码二次开发，可切换左侧「GitHub 源码构建（本地 tgz）」。',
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
          desc: '确认 Node.js 20+、Git、Chrome 与可选 AI / Codex 环境就绪。',
          codeTitle: 'Shell · 环境体检',
          code: `npx branch-lens doctor`
        }
      ],
      footnoteHtml: ''
    },

    'dsh-web:source': {
      calloutType: 'info',
      calloutHtml:
        '<strong>本地双 .tgz 打包路径（离线 / 源码调试）</strong>：针对 DeepSeek Harness 网页版（<code>web</code> 配置档），通过本地双 <code>.tgz</code> 写入 <code>~/.dsh/profiles/web/package.json</code>，确保离线或源码开发时全部依赖走本地解析（公网环境也可直接切换右侧 npm <code>0.3.5</code> 一键安装）。',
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
          desc: '同时打包主包与 DSH 插件包，确保内部依赖 branch-lens@^0.3.5 走本地文件解析。',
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
        '<strong>npm 官方一键安装（v0.3.5）</strong>：已支持直接从 npm 安装 <code>branch-lens-dsh@0.3.5</code> 并自动拉取 <code>branch-lens@^0.3.5</code>；如需离线部署或源码调试，可切换左侧「GitHub 源码构建（本地 tgz）」。',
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
          desc: '验证本机 Node.js、Git、Chrome 与可选 AI / Codex 环境状态。',
          codeTitle: 'Shell · 环境体检',
          code: `npx branch-lens doctor`
        }
      ],
      footnoteHtml: ''
    },

    'cli:source': {
      calloutType: 'info',
      calloutHtml:
        '<strong>源码构建与本地注册</strong>：源码构建后用 <code>npm link</code> 注册全局 <code>branch-lens</code> 命令，或者直接通过 <code>node dist/cli.js</code> 启动；如需直接免构建体验，也可切换右侧 npm <code>0.3.5</code> 一键安装。',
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
        '<strong>npm 官方一键安装（v0.3.5）</strong>：已支持通过 <code>npx branch-lens</code> 或 <code>npm i -g branch-lens</code> 直接安装使用；如需离线打包或修改源码，可切换左侧「GitHub 源码构建（本地 tgz）」。',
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
        '<strong>独立客户端（免常驻终端）</strong>：Electron 客户端内置 Node.js 运行时，支持原生文件夹选择器和直接拖入仓库目录。既可以直接从 GitHub Releases 下载安装包，也可以按以下步骤在本地打包。',
      steps: [
        {
          id: 'clone-install',
          title: '克隆仓库并安装依赖',
          desc: '本地打包建议使用 Node.js 22 与 npm。',
          codeTitle: 'Shell · 准备源码与依赖',
          code: `git clone https://github.com/AlgernonStephen/branch-lens.git
cd branch-lens
npm ci`
        },
        {
          id: 'build-start',
          title: '构建并本地直接启动 Electron 桌面端',
          desc: '如需先试跑再决定是否打安装包，可直接运行桌面端工作区。',
          codeTitle: 'Shell · 构建并运行',
          code: `npm run build:desktop
npm --workspace branch-lens-desktop run start`
        },
        {
          id: 'dist-pkg',
          title: '生成 macOS DMG 或 Windows 安装包',
          desc: '打包产物默认输出在 packages/desktop/release/ 目录。首次构建会自动拉取 Electron 打包组件。',
          codeTitle: 'Shell · 生成平台安装包',
          code: `# macOS Apple Silicon (ARM64 DMG)
npm run dist:desktop

# Windows x64 (NSIS 安装向导)
npm run dist:desktop:win`
        },
        {
          id: 'macos-gatekeeper',
          title: 'macOS 未签名应用首次放行步骤',
          desc: '将 BranchLens.app 拖入「应用程序」文件夹并双击尝试打开。若系统拦截提示未验证开发者，请打开「系统设置 → 隐私与安全性」，在下方找到枝镜的拦截记录并点击「仍要打开」完成确认。',
          codeTitle: '路径核对 · 打开系统放行入口',
          code: `open "x-apple.systempreferences:com.apple.preference.security"`
        }
      ],
      footnoteHtml:
        '退出桌面端时只会停止由该客户端拉起的服务，若连接的是由 CLI 或 DSH 启动的共享服务则会保持其继续运行。'
    },

    'desktop:npm': {
      calloutType: 'info',
      calloutHtml:
        '<strong>GitHub Releases 预构建下载（v0.3.5）</strong>：Electron 桌面客户端不通过 npm 全局安装，请前往 GitHub Releases 页面下载 <code>BranchLens-0.3.5-arm64.dmg</code>（macOS Apple Silicon 开箱即用，不依赖系统全局 Node.js）或 Windows 安装包。',
      steps: [
        {
          id: 'download-release',
          title: '前往 GitHub Releases 下载最新安装包',
          desc: '在发布页按系统下载 BranchLens-0.3.5-arm64.dmg（macOS ARM64）或 Windows x64 NSIS 安装程序。',
          codeTitle: '下载页面地址',
          code: `https://github.com/AlgernonStephen/branch-lens/releases`
        },
        {
          id: 'allow-macos',
          title: '安装并完成 macOS 首次放行（如为未签名构建）',
          desc: 'macOS 将 BranchLens.app 拖到「应用程序」后首次打开若遇拦截，前往「系统设置 → 隐私与安全性 → 仍要打开」放行；Windows 运行安装向导按提示选择安装目录即可。',
          codeTitle: 'macOS 快速打开隐私与安全性面板',
          code: `open "x-apple.systempreferences:com.apple.preference.security"`
        },
        {
          id: 'open-repo',
          title: '打开或拖入本地 Git 仓库',
          desc: '启动后可直接将项目文件夹拖进窗口，或通过欢迎页与「帮助 → 本机环境检查」核对 Git 与浏览器路径。',
          codeTitle: '本机数据目录（与 CLI / DSH 共享）',
          code: `~/.branch-lens`
        }
      ],
      footnoteHtml: ''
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
        ? 'GitHub Releases 直接下载'
        : 'npm 官方一键安装（0.3.5）';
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
        '内嵌 Codex 任务轨迹时间线，并提供带安全预检的过期分支清理建议。'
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
        '开启「点选元素」直接把界面组件连同源码位置塞进 Codex 任务，内置多宽度响应式断点矩阵。'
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
        '勾选自动圈出的差异框或手动拉框补充意见，一键转为带上下文的 Codex 修复任务。',
        '一键生成包含改动摘要、受影响路由和视觉比对结果的 Markdown PR 描述草稿。'
      ],
      cmd: '/bl-compare main..feat/hero-redesign /apps/web-admin/'
    },
    chronicle: {
      img: '../images/chronicle-branch-light.png',
      alt: '枝镜开发历程画布与详情抽屉视图截图',
      title: '开发历程：按分支、按每一轮对话回看项目演进',
      summary: '将 Git 拓扑、DeepSeek Harness / Codex 历史对话与任务交付汇总到一张可平移缩放的画布，并提供纵向编年视图。',
      points: [
        '随时切换「按分支」「按对话需求」「完整提交」三种粒度，后台增量润色通俗中文标题。',
        '点开右侧详情抽屉时画布自动避让不遮挡选中卡片，顶栏按 / 快速定位节点与 SHA。',
        '在详情抽屉里划选任意文字即可带着历史节点 ref / SHA 直接发起迭代或 Fork 新分支。'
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
      title: 'Codex CLI 接入命令（npm 0.3.5）',
      code: 'codex mcp add branch-lens -- npx -y branch-lens mcp',
      note: '枝镜内部派发的 Codex 任务已自动挂载该 MCP 服务；若要在独立终端里的 Codex CLI 中读取枝镜批注与提交分支报告，可执行此命令。'
    },
    'claude:local': {
      title: 'Claude Code 接入命令（本地源码构建）',
      code: 'claude mcp add branch-lens -- node /path/to/branch-lens/dist/cli.js mcp',
      note: '将 /path/to/branch-lens 替换为本机已完成 npm run build 的仓库路径。接入后 Claude Code 可直接调用 9 个枝镜 MCP 工具。'
    },
    'claude:npx': {
      title: 'Claude Code 接入命令（npm 0.3.5）',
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
      title: 'Cursor 项目配置 .cursor/mcp.json（npm 0.3.5）',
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
     10. Drawing Sheet 工程图纸风轻量反馈弹窗（REQ-046）
     ======================================================================== */

  const GUIDE_ISSUES_NEW_URL = 'https://github.com/AlgernonStephen/branch-lens/issues/new';
  const GUIDE_MAX_URL_LENGTH = 6000;
  const GUIDE_VERSION = 'v0.3.5';
  const GUIDE_TRUNCATE_NOTICE =
    '> ⚠️ 反馈内容较长，链接中已自动截断。请在弹窗中点击「复制 Markdown」后直接粘贴完整内容。';

  const GUIDE_FB_META = {
    bug: {
      label: 'Bug 反馈',
      labels: ['bug', 'triage'],
      prefix: '[Bug] ',
      titlePlaceholder: '一句话概括遇到的问题（例如：安装或配置步骤中的报错）',
      descPlaceholder: '请描述遇到的问题、对应安装形态或复现步骤…'
    },
    feature: {
      label: '功能建议',
      labels: ['enhancement', 'triage'],
      prefix: '[建议] ',
      titlePlaceholder: '一句话概括希望新增的功能或指引说明',
      descPlaceholder: '请描述你的使用场景与期望效果…'
    },
    ux: {
      label: '体验优化',
      labels: ['enhancement', 'triage'],
      prefix: '[体验] ',
      titlePlaceholder: '一句话概括觉得不够顺手或不够清晰的地方',
      descPlaceholder: '请描述哪个步骤或交互可以做得更直观…'
    }
  };

  let guideFbKind = 'bug';
  let guideFbPreviewOpen = false;
  let guideFbCopyTimer = null;

  const guideFbModal = document.getElementById('guide-feedback-modal');
  const guideFbClose = document.getElementById('guide-fb-close');
  const guideFbKindGroup = document.getElementById('guide-fb-kind-group');
  const guideFbPrefix = document.getElementById('guide-fb-prefix');
  const guideFbTitleInput = document.getElementById('guide-fb-title-input');
  const guideFbDescInput = document.getElementById('guide-fb-desc-input');
  const guideFbIncludeEnv = document.getElementById('guide-fb-include-env');
  const guideFbEnvToggle = document.getElementById('guide-fb-env-toggle');
  const guideFbEnvPreview = document.getElementById('guide-fb-env-preview');
  const guideFbError = document.getElementById('guide-fb-error');
  const guideFbCopyBtn = document.getElementById('guide-fb-copy');
  const guideFbSubmitBtn = document.getElementById('guide-fb-submit');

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

  function buildGuideMarkdown() {
    const meta = GUIDE_FB_META[guideFbKind] || GUIDE_FB_META.bug;
    const desc = (guideFbDescInput.value || '').trim();
    const sections = [
      `## 反馈类型\n${meta.label}`,
      `## 问题描述\n${desc || '（请补充具体现象、对应安装形态或复现步骤）'}`
    ];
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
    const body = buildGuideMarkdown();
    const direct = composeGuideIssueUrl(meta.labels, title, body);
    if (direct.length <= GUIDE_MAX_URL_LENGTH) return direct;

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

  function syncGuideFeedbackUI() {
    const meta = GUIDE_FB_META[guideFbKind] || GUIDE_FB_META.bug;
    if (guideFbPrefix) guideFbPrefix.textContent = `自动加前缀 ${meta.prefix.trim()}`;
    if (guideFbTitleInput) guideFbTitleInput.placeholder = meta.titlePlaceholder;
    if (guideFbDescInput) guideFbDescInput.placeholder = meta.descPlaceholder;
    if (guideFbEnvToggle) {
      guideFbEnvToggle.setAttribute('aria-expanded', String(guideFbPreviewOpen));
      guideFbEnvToggle.textContent = guideFbPreviewOpen ? '收起附带内容 ▴' : '预览附带内容 ▾';
    }
    if (guideFbEnvPreview) {
      guideFbEnvPreview.hidden = !guideFbPreviewOpen;
      guideFbEnvPreview.textContent = formatGuideEnvLines();
    }
  }

  function openGuideFeedback() {
    if (!guideFbModal) return;
    guideFbModal.hidden = false;
    if (guideFbError) guideFbError.hidden = true;
    syncGuideFeedbackUI();
    requestAnimationFrame(() => guideFbTitleInput && guideFbTitleInput.focus());
  }

  function closeGuideFeedback() {
    if (!guideFbModal || guideFbModal.hidden) return;
    guideFbModal.hidden = true;
  }

  if (guideFbModal && guideFbKindGroup) {
    wireSegmentedGroup(guideFbKindGroup, 'fbKind', 'aria-checked', (val) => {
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
    guideFbModal.addEventListener('click', (e) => {
      if (e.target === guideFbModal) closeGuideFeedback();
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !guideFbModal.hidden) {
        e.preventDefault();
        closeGuideFeedback();
      }
    });

    window.addEventListener('resize', () => {
      if (!guideFbModal.hidden) syncGuideFeedbackUI();
    }, { passive: true });

    guideFbEnvToggle.addEventListener('click', () => {
      guideFbPreviewOpen = !guideFbPreviewOpen;
      syncGuideFeedbackUI();
    });

    [guideFbTitleInput, guideFbDescInput].forEach((input) => {
      input.addEventListener('input', () => {
        if (!guideFbError.hidden) guideFbError.hidden = true;
      });
    });

    guideFbCopyBtn.addEventListener('click', () => {
      copyText(buildGuideMarkdown()).then(() => {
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
    });

    guideFbSubmitBtn.addEventListener('click', () => {
      if (!guideFbTitleInput.value.trim() && !guideFbDescInput.value.trim()) {
        guideFbError.textContent = '请先填写标题或问题描述，方便快速定位问题。';
        guideFbError.hidden = false;
        guideFbTitleInput.focus();
        return;
      }
      guideFbError.hidden = true;
      window.open(buildGuideIssueUrl(), '_blank', 'noopener,noreferrer');
    });

    syncGuideFeedbackUI();
  }
})();
