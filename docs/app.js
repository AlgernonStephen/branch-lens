/* ==========================================================================
   BranchLens (枝镜) Official Website Interactivity & Bilingual i18n
   ========================================================================== */

(() => {
  const I18N = {
    zh: {
      pageTitle: '枝镜 BranchLens · 本地多分支实时对比与 AI 视觉评审',
      'brand.name': '枝镜 BranchLens',
      'nav.compare': '实时对比',
      'nav.explain': 'AI 讲解',
      'nav.chronicle': '开发历程',
      'nav.install': '免费安装',
      'nav.download': '免费下载',
      'common.copy': '复制',
      'common.copied': '已复制到剪贴板',

      'hero.title': '别再切标签页找茬了。',
      'hero.subtitle': '同时跑起多个 Git 分支的真实网页，拉一下卷帘就能看清改版差别。点中自动标出的红框，让 AI 直接告诉你颜色、文案和源码到底动了哪儿。',
      'hero.cta': '下载 macOS 桌面版',
      'hero.orCli': '或一行命令在浏览器启动',
      'hero.stageA': 'main · 晴空蓝',
      'hero.stageB': 'feat/midnight-console · 午夜暗色',
      'hero.dragHint': '左右拖动卷帘体验对比',

      'mock.appName': '晴空 Horizon',
      'mock.nav1': '发布总览',
      'mock.nav2': '版本记录',
      'mock.nav3': '健康观测',
      'mock.nav4': '门禁巡检',
      'mock.bannerTitleA': 'v1.0 正式版灰度推进顺利',
      'mock.bannerDescA': '核心接口 P95 耗时下降 18%，4 项健康指标全部通过。',
      'mock.ctaA': '推进全量发布',
      'mock.bannerTitleB': '值守模式 · 夜间高对比灰度面板',
      'mock.bannerDescB': '高对比暗色方案已开启，当前放量 72%，错单率 0.02%。',
      'mock.ctaB': '确认全量切流',
      'mock.m1Label': '本周发布',
      'mock.m2Label': '通过率',
      'mock.m3Label': '首屏耗时',

      'compare.title': '几个分支同时跑，不用杀端口。',
      'compare.lead': '枝镜在后台自动用 Git Worktree 为每个分支起一套隔离预览。想挑哪两版对比，选一下直接并排同步滚动、拉卷帘或者按需一键抓全部分支缩略图。',
      'compare.tabSide': '左右并排同步',
      'compare.tabSideNote': '两边一起滚',
      'compare.tabTree': '分支树缩略图',
      'compare.tabTreeNote': '按需一键全抓',
      'compare.tabReal': '真实差异红框',
      'compare.tabRealNote': '自动定位改动',
      'compare.tabMatrix': '多端响应式矩阵',
      'compare.tabMatrixNote': '桌面与手机一屏看',

      'explain.title': '点一下红框，让 AI 自己交代。',
      'explain.lead': '页面不一样的地方会自动套上编号红框。打开 AI 讲解后，鼠标悬停两边同步高亮，点下去直接告诉你色值、字重、文案和对应的源码文件。',
      'explain.stop0': '#1 导航配色',
      'explain.stop1': '#2 标题字重',
      'explain.stop2': '#3 主按钮色块',

      'pillars.p1Title': '100% 本地运行，代码不出本机',
      'pillars.p1Desc': '服务只监听 127.0.0.1，配置、截图快照和会话历史全部存在本机目录，不需要注册账号，也不传云端。',
      'pillars.p2Title': '自动隔离环境，绝不抢端口',
      'pillars.p2Desc': '按需为每个对比分支创建独立 Worktree 并分配空闲端口，不用手动切分支、stash 或重启开发服务。',
      'pillars.p3Title': '不配 AI 也能马上上手',
      'pillars.p3Desc': '内置 4 步开箱引导。哪怕暂不配置 AI Key 或 Codex，分支树、代码差异、开发历程和实时对比都可以直接用。',

      'chronicle.title': '过三天回头看，依然记得当初为啥改。',
      'chronicle.lead': '把你的原话需求当成主标题，具体改动放在副标题，每天上面再附一段说人话的复盘总结。哪块页面看着不顺眼，圈个红框直接派给 Codex 返工。',
      'chronicle.tab1Title': '原话地图与每日复盘',
      'chronicle.tab1Desc': '把你的真实原话和每天进展串成清楚脉络',
      'chronicle.tab2Title': '圈框批注派给 Codex',
      'chronicle.tab2Desc': '在页面截图上直接框出问题，一键生成修复任务',
      'chronicle.tab3Title': '真实泳道画布实拍',
      'chronicle.tab3Desc': '合并删掉的老分支也能从 Git 记录里还原回来',

      'marquee.title': '这些折磨人的验收瞬间，以后一屏搞定',

      'bento.leftTitle': '独立桌面端，或一行命令开浏览器',
      'bento.leftDesc': '提供签名验证的 macOS 安装包，也支持终端运行 npx branch-lens。首次打开自带 4 步清爽引导，连刚 git init 还没提交的新仓库都会贴心提醒。',
      'bento.rightTitle': 'DeepSeek Harness 原生分屏插件',
      'bento.rightDesc': '装上同名插件 branch-lens-dsh 后，在聊天窗口按 Option+Shift+B 就能在右侧拉出分屏。左边继续跟 AI 聊需求，右边直接验页面、点红框。',

      'closing.title': '让每次改版，一眼看清。',
      'closing.subtitle': 'MIT 开源免费，全部跑在你自己的电脑上。挑一种你最顺手的方式，一分钟就能用起来。',
      'install.tabCli': '命令行 CLI',
      'install.tabMac': 'macOS 桌面端',
      'install.tabDsh': 'DeepSeek Harness',
      'closing.cta': '前往 GitHub Releases 下载 v0.3.0',

      'footer.tagline': '写给拿 AI 写前端的开发者：在合并代码之前，亲眼看清每一处视觉变化。',
      'footer.colProduct': '功能',
      'footer.colResources': '开源与获取',
      'footer.releases': 'macOS .dmg 安装包',
      'footer.dshPlugin': 'DeepSeek Harness 插件',
      'footer.installGuide': '完整安装指引',
      'footer.issues': '反馈与提建议',
      'footer.privacy': '所有源码、截图和对话记录只留在你的本地设备。',
    },

    en: {
      pageTitle: 'BranchLens · Local Multi-Branch Visual Review & AI Diff',
      'brand.name': 'BranchLens',
      'nav.compare': 'Compare',
      'nav.explain': 'AI Explain',
      'nav.chronicle': 'Chronicle',
      'nav.install': 'Install',
      'nav.download': 'Download',
      'common.copy': 'Copy',
      'common.copied': 'Copied to clipboard',

      'hero.title': 'Stop tab-switching to spot UI diffs.',
      'hero.subtitle': 'Run multiple Git branches side by side on your own machine, drag a live curtain across real pages, and click any red box to ask AI what changed.',
      'hero.cta': 'Download for macOS',
      'hero.orCli': 'Or launch in your browser with one command',
      'hero.stageA': 'main · Sky Light',
      'hero.stageB': 'feat/midnight-console · Midnight',
      'hero.dragHint': 'Drag the curtain left or right',

      'mock.appName': 'Horizon Console',
      'mock.nav1': 'Release Overview',
      'mock.nav2': 'Versions',
      'mock.nav3': 'Health',
      'mock.nav4': 'Checks',
      'mock.bannerTitleA': 'v1.0 rollout tracking smoothly',
      'mock.bannerDescA': 'Core API P95 latency dropped 18% with all 4 health checks green.',
      'mock.ctaA': 'Ship to 100%',
      'mock.bannerTitleB': 'On-call mode · High-contrast dark console',
      'mock.bannerDescB': 'Night console active at 72% traffic with 0.02% error rate.',
      'mock.ctaB': 'Confirm cutover',
      'mock.m1Label': 'Deploys this week',
      'mock.m2Label': 'Pass rate',
      'mock.m3Label': 'First paint',

      'compare.title': 'Run branches side by side, no port fights.',
      'compare.lead': 'BranchLens spins up isolated Git worktrees automatically for every branch you compare. Scroll both pages in sync, wipe a live curtain, or capture thumbnails across every branch on demand.',
      'compare.tabSide': 'Synced side by side',
      'compare.tabSideNote': 'Scroll in lockstep',
      'compare.tabTree': 'Branch thumbnails',
      'compare.tabTreeNote': 'Capture all on toggle',
      'compare.tabReal': 'Auto red-box diffs',
      'compare.tabRealNote': 'Highlight every shift',
      'compare.tabMatrix': 'Responsive matrix',
      'compare.tabMatrixNote': 'Desktop & mobile at once',

      'explain.title': 'Click any red box. Let AI explain it.',
      'explain.lead': 'Every visual difference gets a numbered red outline. Turn on AI Explain, hover to highlight both sides together, and click to see color swatches, typography changes, and the exact source files.',
      'explain.stop0': '#1 Nav theme',
      'explain.stop1': '#2 Heading weight',
      'explain.stop2': '#3 Primary CTA',

      'pillars.p1Title': '100% local, your code stays put',
      'pillars.p1Desc': 'Listens strictly on 127.0.0.1. Configs, snapshots, and session history stay on your disk with zero cloud uploads and no account required.',
      'pillars.p2Title': 'Isolated previews, zero port clashes',
      'pillars.p2Desc': 'Creates clean Git worktrees on demand with free ports so you never stash work, kill dev servers, or fight localhost collisions.',
      'pillars.p3Title': 'Works right out of the box without AI',
      'pillars.p3Desc': 'Guided 4-step setup gets you started fast. Branch tree, code diff, chronicle, and live side-by-side compare all work even without an API key.',

      'chronicle.title': 'Remember why every UI change happened.',
      'chronicle.lead': 'Your original prompts stay as card titles with concrete edits underneath, paired with a casual daily recap you can toggle anytime. Spot something off? Draw a box and hand it straight to Codex.',
      'chronicle.tab1Title': 'Prompt map & daily recaps',
      'chronicle.tab1Desc': 'Keep your original words at the top with plain daily summaries',
      'chronicle.tab2Title': 'Red-box handoff to Codex',
      'chronicle.tab2Desc': 'Circle an issue on the live screenshot and dispatch a fix task',
      'chronicle.tab3Title': 'Live swimlane canvas',
      'chronicle.tab3Desc': 'Even deleted merged branches are restored from Git history',

      'marquee.title': 'Built for the moments AI UI review gets messy',

      'bento.leftTitle': 'Native macOS app or one-line CLI',
      'bento.leftDesc': 'Grab the verified macOS .dmg or run npx branch-lens in any repo. First launch walks you through a clean 4-step setup, even guiding brand-new repos with zero commits.',
      'bento.rightTitle': 'Native split pane in DeepSeek Harness',
      'bento.rightDesc': 'Install branch-lens-dsh and press Option+Shift+B to open BranchLens right next to your chat. Keep prompting on the left while reviewing live pages on the right.',

      'closing.title': 'See every branch before you ship.',
      'closing.subtitle': 'Free, MIT open source, and 100% local on your machine. Pick the workflow that fits you and launch in under a minute.',
      'install.tabCli': 'Browser CLI',
      'install.tabMac': 'macOS App',
      'install.tabDsh': 'DeepSeek Harness',
      'closing.cta': 'Download v0.3.0 on GitHub Releases',

      'footer.tagline': 'Built for developers shipping UI with coding agents: inspect every real visual change before merging.',
      'footer.colProduct': 'Product',
      'footer.colResources': 'Open Source',
      'footer.releases': 'macOS .dmg Installer',
      'footer.dshPlugin': 'DeepSeek Harness Plugin',
      'footer.installGuide': 'Full Install Guide',
      'footer.issues': 'Issues & Feedback',
      'footer.privacy': 'All source code, screenshots, and logs stay strictly on your device.',
    },
  };

  const EXPLAIN_DATA = {
    zh: [
      {
        title: '#1 「发布总览」导航配色调整',
        file: 'src/styles/tokens.css',
        summary: 'A 版采用浅蓝底色配苹果蓝文字；B 版切换为深森绿底色配暖白文字，强化了编辑风侧栏层级。',
        swatches: [
          { color: '#e9f0ff', label: 'A 背景 #e9f0ff' },
          { color: '#13382a', label: 'B 背景 #13382a' },
          { color: '#0071e3', label: 'A 文字 #0071e3' },
          { color: '#fdfbf7', label: 'B 文字 #fdfbf7' },
        ],
      },
      {
        title: '#2 主横幅标题字重与底色变化',
        file: 'src/components/ReleaseBanner.tsx',
        summary: '标题字重由 500 提升至 700，底色由冷灰白调整为暖纸米白，阅读重心更集中在主横幅顶部。',
        swatches: [
          { color: '#f4f7fc', label: 'A 底色 #f4f7fc' },
          { color: '#f4efe4', label: 'B 底色 #f4efe4' },
          { color: '#0b1526', label: '字重 500 -> 700' },
        ],
      },
      {
        title: '#3 主操作按钮文案与高对比色块',
        file: 'src/components/ReleaseBanner.tsx',
        summary: '主按钮文案由「推进全量发布」改为「确认全量切流」，配色改为高对比暖黄底深炭字以突出二次确认感。',
        swatches: [
          { color: '#0071e3', label: 'A 按钮 #0071e3' },
          { color: '#fef08a', label: 'B 按钮 #fef08a' },
          { color: '#1c1917', label: 'B 文字 #1c1917' },
        ],
      },
    ],
    en: [
      {
        title: '#1 Navigation active item palette',
        file: 'src/styles/tokens.css',
        summary: 'Branch A uses ice-blue tint with Apple blue text. Branch B switches to deep forest green with warm ivory text for editorial contrast.',
        swatches: [
          { color: '#e9f0ff', label: 'A bg #e9f0ff' },
          { color: '#13382a', label: 'B bg #13382a' },
          { color: '#0071e3', label: 'A text #0071e3' },
          { color: '#fdfbf7', label: 'B text #fdfbf7' },
        ],
      },
      {
        title: '#2 Hero banner heading weight & surface',
        file: 'src/components/ReleaseBanner.tsx',
        summary: 'Font weight increased from 500 to 700 and card surface warmed from cool gray to paper cream, anchoring eye focus on the title.',
        swatches: [
          { color: '#f4f7fc', label: 'A surface #f4f7fc' },
          { color: '#f4efe4', label: 'B surface #f4efe4' },
          { color: '#0b1526', label: 'Weight 500 -> 700' },
        ],
      },
      {
        title: '#3 Primary CTA copy & high-contrast fill',
        file: 'src/components/ReleaseBanner.tsx',
        summary: 'Button label updated from "Ship to 100%" to "Confirm cutover", shifting from blue fill to high-contrast amber with dark ink.',
        swatches: [
          { color: '#0071e3', label: 'A fill #0071e3' },
          { color: '#fef08a', label: 'B fill #fef08a' },
          { color: '#1c1917', label: 'B text #1c1917' },
        ],
      },
    ],
  };

  const MARQUEE_ITEMS = {
    zh: [
      [
        'AI 同时跑了 4 版设计，一屏缩略图直接挑顺眼的',
        '不用杀端口，两个分支的本地服务自动隔离启动',
        '拉一下卷帘，暗色模式和浅色改版瞬间对齐',
        '页面有改动的地方自动画红框，不用肉眼找茬',
        '点中红框让 AI 直接讲色值、字重和对应源码',
        '手机和桌面断点排一屏，提前发现窄屏错位',
      ],
      [
        '把当时发给 AI 的原话当标题，三天后依然秒懂',
        '每天上面附一段大白话复盘，嫌碍眼随时一键藏起',
        '合并删掉的老分支也能从 Git 记录里还原回画布',
        '在截图上圈个框写句话，直接丢给 Codex 返工',
        '在 DeepSeek Harness 按 Option+Shift+B 右侧秒出分屏',
        '全在 127.0.0.1 本地跑，不注册账号不传代码',
      ],
    ],
    en: [
      [
        'Compare 4 AI design branches side by side with zero port fights',
        'Drag a live curtain across two real running localhost apps',
        'Auto-detected red diff boxes highlight every visual shift',
        'Click any red box to see swatches, copy diffs, and source files',
        'Inspect desktop and mobile breakpoints together in one matrix',
        'Toggle branch thumbnails on demand to capture every node at once',
      ],
      [
        'Keep your original prompts as card titles with edits underneath',
        'Read casual plain-language daily recaps, or toggle them off',
        'Restore deleted merged branches directly from Git history',
        'Circle a broken UI area and send a fix task straight to Codex',
        'Slide BranchLens open beside your chat in DeepSeek Harness',
        '100% local on 127.0.0.1, MIT open source, no cloud account',
      ],
    ],
  };

  const INSTALL_DATA = {
    zh: {
      cli: {
        cmd: 'git clone https://github.com/AlgernonStephen/branch-lens.git && cd branch-lens && npm ci && npm run build && node dist/cli.js',
        note: '支持 Node.js 20+ 与 Git，启动后自动打开本机 127.0.0.1:4950；公网 npm 发布后即可直接运行 npx branch-lens。',
      },
      mac: {
        cmd: 'https://github.com/AlgernonStephen/branch-lens/releases',
        note: '支持 Apple Silicon（arm64）macOS 桌面安装包 BranchLens-0.3.0-arm64.dmg，双击拖进应用程序即可使用。',
      },
      dsh: {
        cmd: 'dsh plugin --profile desktop add ./packages/dsh-plugin',
        note: '安装后在 DeepSeek Harness 内按 Option+Shift+B 即可在对话右侧拉出分屏，与 dsh-synapse 完美共存。',
      },
    },
    en: {
      cli: {
        cmd: 'git clone https://github.com/AlgernonStephen/branch-lens.git && cd branch-lens && npm ci && npm run build && node dist/cli.js',
        note: 'Requires Node.js 20+ and Git. Opens locally on 127.0.0.1:4950; once published on npm, npx branch-lens works directly.',
      },
      mac: {
        cmd: 'https://github.com/AlgernonStephen/branch-lens/releases',
        note: 'Grab the verified Apple Silicon BranchLens-0.3.0-arm64.dmg from GitHub Releases and drag it into Applications.',
      },
      dsh: {
        cmd: 'dsh plugin --profile desktop add ./packages/dsh-plugin',
        note: 'Press Option+Shift+B inside DeepSeek Harness to toggle the split workbench alongside your chat.',
      },
    },
  };

  const state = {
    lang: (() => {
      try {
        const saved = localStorage.getItem('branchlens_site_lang');
        if (saved === 'en' || saved === 'zh') return saved;
      } catch {}
      return navigator.language && !navigator.language.toLowerCase().startsWith('zh') ? 'en' : 'zh';
    })(),
    compareMode: 'side',
    explainIdx: 0,
    showcaseTab: 'recap',
    recapVisible: true,
    installTab: 'cli',
    curtainPct: 54,
    userDraggedCurtain: false,
  };

  function t(key) {
    return I18N[state.lang][key] || I18N.zh[key] || key;
  }

  let toastTimer = null;
  function showToast(message) {
    const el = document.getElementById('site-toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('is-open');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-open'), 1800);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    showToast(t('common.copied'));
  }

  // ==================== 1. i18n Render ====================
  function applyLanguage() {
    document.documentElement.lang = state.lang === 'en' ? 'en' : 'zh-CN';
    document.title = t('pageTitle');
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (key) el.textContent = t(key);
    });
    document.querySelectorAll('.lang-btn').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.lang === state.lang));
    });
    renderCompareStage();
    renderExplainPopover();
    renderShowcaseStage();
    renderMarquee();
    renderInstallBox();
  }

  // ==================== 2. Header Scroll & Hero Spotlight ====================
  const header = document.getElementById('site-header');
  const heroZone = document.getElementById('top');

  function updateHeaderStyle() {
    header.classList.toggle('is-scrolled', window.scrollY > 24);
  }
  window.addEventListener('scroll', updateHeaderStyle, { passive: true });
  window.addEventListener('resize', updateHeaderStyle, { passive: true });
  updateHeaderStyle();

  if (heroZone) {
    heroZone.addEventListener('pointermove', (e) => {
      const rect = heroZone.getBoundingClientRect();
      heroZone.style.setProperty('--light-x', `${((e.clientX - rect.left) / rect.width) * 100}%`);
      heroZone.style.setProperty('--light-y', `${((e.clientY - rect.top) / rect.height) * 100}%`);
      heroZone.classList.add('is-hovering');
    });
    heroZone.addEventListener('pointerleave', () => {
      heroZone.classList.remove('is-hovering');
    });
  }

  // ==================== 3. Interactive Hero Curtain (Endless Choreographed Auto-Sweep) ====================
  const curtain = document.getElementById('hero-curtain');
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function setCurtain(pct) {
    const clamped = Math.max(12, Math.min(88, pct));
    state.curtainPct = clamped;
    if (curtain) {
      curtain.style.setProperty('--cut', `${clamped}%`);
      curtain.setAttribute('aria-valuenow', String(Math.round(clamped)));
    }
  }

  function easeInOutCubic(x) {
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }

  if (curtain) {
    let dragging = false;
    let curtainHovered = false;
    let heroVisible = true;
    let resumeTimer = null;
    let cycleStart = 0;

    // Choreographed keyframes: pause -> glide right -> hold -> glide left -> hold -> return center
    const keyframes = [
      { dur: 0.9, from: 54, to: 54 },
      { dur: 1.5, from: 54, to: 77 },
      { dur: 1.0, from: 77, to: 77 },
      { dur: 2.0, from: 77, to: 25 },
      { dur: 1.1, from: 25, to: 25 },
      { dur: 1.5, from: 25, to: 54 },
    ];
    const totalDur = keyframes.reduce((acc, k) => acc + k.dur, 0);

    const setCurtainAutoClass = (playing) => {
      curtain.classList.toggle('is-autoplaying', playing);
    };

    const pauseCurtainAuto = (cooldownMs = 5000) => {
      state.userDraggedCurtain = true;
      setCurtainAutoClass(false);
      clearTimeout(resumeTimer);
      if (!prefersReducedMotion && cooldownMs > 0) {
        resumeTimer = setTimeout(() => {
          if (!dragging && !curtainHovered) {
            state.userDraggedCurtain = false;
            cycleStart = 0;
          }
        }, cooldownMs);
      }
    };

    const updateFromClientX = (clientX) => {
      const rect = curtain.getBoundingClientRect();
      const pct = ((clientX - rect.left) / rect.width) * 100;
      setCurtain(pct);
    };

    curtain.addEventListener('pointerenter', () => {
      curtainHovered = true;
      setCurtainAutoClass(false);
    });
    curtain.addEventListener('pointerleave', () => {
      curtainHovered = false;
      if (!dragging && !state.userDraggedCurtain && heroVisible && !prefersReducedMotion) {
        cycleStart = 0;
      }
    });
    curtain.addEventListener('pointerdown', (e) => {
      dragging = true;
      pauseCurtainAuto(6000);
      curtain.setPointerCapture(e.pointerId);
      updateFromClientX(e.clientX);
    });
    curtain.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      updateFromClientX(e.clientX);
    });
    const endDrag = () => {
      dragging = false;
      pauseCurtainAuto(5000);
    };
    curtain.addEventListener('pointerup', endDrag);
    curtain.addEventListener('pointercancel', endDrag);
    curtain.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') {
        pauseCurtainAuto(5000);
        setCurtain(state.curtainPct - 4);
      } else if (e.key === 'ArrowRight') {
        pauseCurtainAuto(5000);
        setCurtain(state.curtainPct + 4);
      }
    });

    if ('IntersectionObserver' in window) {
      new IntersectionObserver((entries) => {
        heroVisible = entries[0]?.isIntersecting ?? true;
      }, { threshold: 0.15 }).observe(curtain);
    }

    if (!prefersReducedMotion) {
      const tickCurtain = (ts) => {
        if (!dragging && !curtainHovered && !state.userDraggedCurtain && heroVisible) {
          setCurtainAutoClass(true);
          if (!cycleStart) cycleStart = ts;
          let tSec = ((ts - cycleStart) / 1000) % totalDur;
          for (const kf of keyframes) {
            if (tSec <= kf.dur) {
              const p = kf.dur > 0 ? easeInOutCubic(tSec / kf.dur) : 1;
              setCurtain(kf.from + (kf.to - kf.from) * p);
              break;
            }
            tSec -= kf.dur;
          }
        } else {
          setCurtainAutoClass(false);
        }
        requestAnimationFrame(tickCurtain);
      };
      requestAnimationFrame(tickCurtain);
    }
  }

  // ==================== 4. Compare Modes Stage (4 Full Choreographed Stories, Auto-Chaining) ====================
  const COMPARE_MODES = [
    { id: 'side', dur: 5400 },
    { id: 'tree', dur: 6200 },
    { id: 'real', dur: 5800 },
    { id: 'matrix', dur: 5600 },
  ];
  const compareSection = document.getElementById('compare');
  const compareModeList = document.querySelector('.mode-list');
  const CURSOR_SVG = `<span class="demo-ripple"></span><svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M5.5 3.5L18.5 12.2L12.1 13.6L9.4 19.6L5.5 3.5Z" fill="#0b1526" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round" /></svg>`;

  let compareStepTimers = [];
  let compareAdvanceTimer = null;
  let compareVisible = false;
  let compareStageHovered = false;

  function clearCompareTimers() {
    compareStepTimers.forEach((id) => clearTimeout(id));
    compareStepTimers = [];
    clearTimeout(compareAdvanceTimer);
    compareAdvanceTimer = null;
  }

  function moveStageCursor(container, cursor, targetEl, rx = 0.55, ry = 0.55) {
    if (!container || !cursor || !targetEl) return;
    const cRect = container.getBoundingClientRect();
    const tRect = targetEl.getBoundingClientRect();
    cursor.style.setProperty('--cx', `${Math.round(tRect.left - cRect.left + tRect.width * rx)}px`);
    cursor.style.setProperty('--cy', `${Math.round(tRect.top - cRect.top + tRect.height * ry)}px`);
    cursor.classList.add('is-visible');
  }

  function clickStageCursor(cursor, onClick) {
    if (!cursor) { onClick(); return; }
    cursor.classList.add('is-clicking');
    onClick();
    compareStepTimers.push(setTimeout(() => cursor.classList.remove('is-clicking'), 240));
  }

  function renderCompareStage() {
    clearCompareTimers();
    const host = document.getElementById('compare-stage');
    if (!host) return;
    const zh = state.lang === 'zh';

    const modeMeta = COMPARE_MODES.find((m) => m.id === state.compareMode) || COMPARE_MODES[0];

    if (state.compareMode === 'tree') {
      host.innerHTML = `
        <div class="stage-swap tree-demo-card" id="tree-demo-card">
          <div class="stage-cursor" id="compare-cursor" aria-hidden="true">${CURSOR_SVG}</div>
          <div class="tree-demo-bar">
            <button type="button" class="tree-demo-toggle" id="tree-demo-toggle">${zh ? '缩略图：关' : 'Thumbnails: Off'}</button>
            <span class="tree-demo-status" id="tree-demo-status">${zh ? '默认进入保持清爽关闭' : 'Off by default on entry'}</span>
          </div>
          <div class="tree-demo-grid">
            <div class="tree-mini-node" data-tree-node="0">
              <div class="tree-mini-head"><span>${zh ? '当前工作区' : 'Working Tree'}</span><span class="tree-mini-sha">5fad278</span></div>
              <div class="tree-mini-thumb">
                <div class="tree-thumb-slot">
                  <div class="tree-spinner"></div>
                  <div class="tree-thumb-ready" style="background:linear-gradient(135deg,#e8f3ff,#cbe3ff);color:#0b1526;">
                    <strong style="font-size:12px;">${zh ? '晴空蓝 · 工作区' : 'Sky Light · Draft'}</strong>
                    <span style="display:block;height:6px;width:65%;border-radius:4px;background:#0071e3;"></span>
                  </div>
                </div>
              </div>
            </div>
            <div class="tree-mini-node" data-tree-node="1">
              <div class="tree-mini-head"><span>main</span><span class="tree-mini-sha">91c0a3e</span></div>
              <div class="tree-mini-thumb">
                <div class="tree-thumb-slot">
                  <div class="tree-spinner"></div>
                  <div class="tree-thumb-ready" style="background:linear-gradient(135deg,#f8fbff,#e2ecfb);color:#0b1526;">
                    <strong style="font-size:12px;">${zh ? '主干 v1.0 稳定版' : 'Main v1.0 Stable'}</strong>
                    <span style="display:block;height:6px;width:54%;border-radius:4px;background:#3b9eff;"></span>
                  </div>
                </div>
              </div>
            </div>
            <div class="tree-mini-node" data-tree-node="2">
              <div class="tree-mini-head"><span>feat/midnight</span><span class="tree-mini-sha">b4e257d</span></div>
              <div class="tree-mini-thumb">
                <div class="tree-thumb-slot">
                  <div class="tree-spinner"></div>
                  <div class="tree-thumb-ready" style="background:linear-gradient(135deg,#081529,#102d5a);color:#f4f8ff;">
                    <strong style="font-size:12px;">${zh ? '午夜暗色值守台' : 'Midnight Console'}</strong>
                    <span style="display:block;height:6px;width:72%;border-radius:4px;background:#38bdf8;"></span>
                  </div>
                </div>
              </div>
            </div>
            <div class="tree-mini-node" data-tree-node="3">
              <div class="tree-mini-head"><span>feat/forest</span><span class="tree-mini-sha">2c1f771</span></div>
              <div class="tree-mini-thumb">
                <div class="tree-thumb-slot">
                  <div class="tree-spinner"></div>
                  <div class="tree-thumb-ready" style="background:linear-gradient(135deg,#13382a,#1f5742);color:#fdfbf7;">
                    <strong style="font-size:12px;">${zh ? '深森绿编辑版' : 'Forest Editorial'}</strong>
                    <span style="display:block;height:6px;width:60%;border-radius:4px;background:#fde68a;"></span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      `;

      const card = document.getElementById('tree-demo-card');
      const toggle = document.getElementById('tree-demo-toggle');
      const status = document.getElementById('tree-demo-status');
      const cursor = document.getElementById('compare-cursor');
      const nodes = card ? [...card.querySelectorAll('[data-tree-node]')] : [];

      if (prefersReducedMotion) {
        card?.classList.add('is-expanded');
        toggle?.classList.add('is-on');
        if (toggle) toggle.textContent = zh ? '缩略图：开' : 'Thumbnails: On';
        if (status) status.textContent = zh ? '已完成 (4/4)' : 'Done (4/4)';
        nodes.forEach((n) => n.classList.add('is-done'));
      } else {
        // Choreographed: cursor glides to toggle -> clicks -> expands all 4 -> captures 1..4 sequentially
        compareStepTimers.push(setTimeout(() => moveStageCursor(card, cursor, toggle, 0.65, 0.65), 350));
        compareStepTimers.push(setTimeout(() => {
          clickStageCursor(cursor, () => {
            toggle?.classList.add('is-on');
            if (toggle) toggle.textContent = zh ? '缩略图：开' : 'Thumbnails: On';
            card?.classList.add('is-expanded');
            if (status) status.textContent = zh ? '正在抓取 (1/4)…' : 'Capturing (1/4)…';
            nodes[0]?.classList.add('is-capturing');
          });
        }, 1050));

        const labels = zh
          ? ['当前工作区', 'main', 'feat/midnight', 'feat/forest']
          : ['working', 'main', 'feat/midnight', 'feat/forest'];

        [0, 1, 2, 3].forEach((i) => {
          const doneAt = 1850 + i * 760;
          compareStepTimers.push(setTimeout(() => {
            nodes[i]?.classList.remove('is-capturing');
            nodes[i]?.classList.add('is-done');
            if (i < 3) {
              nodes[i + 1]?.classList.add('is-capturing');
              if (status) status.textContent = zh ? `正在抓取 (${i + 2}/4)：${labels[i + 1]}` : `Capturing (${i + 2}/4): ${labels[i + 1]}`;
            } else {
              cursor?.classList.remove('is-visible');
              if (status) status.textContent = zh ? '已完成 (4/4) · 全部出图' : 'Completed (4/4) · Ready';
            }
          }, doneAt));
        });
      }
      scheduleNextCompareMode(modeMeta.dur);
      return;
    }

    if (state.compareMode === 'real') {
      host.innerHTML = `
        <div class="stage-swap scan-stage-card" id="scan-stage-card">
          <div class="stage-cursor" id="compare-cursor" aria-hidden="true">${CURSOR_SVG}</div>
          <div class="scan-beam" aria-hidden="true"></div>
          <div class="compare-stage-head">
            <strong id="scan-badge">${zh ? '↻ 正在扫描双边页面差异…' : '↻ Scanning both pages…'}</strong>
            <span class="mono" id="scan-jump-btn" style="color:var(--blue);font-weight:600;">${zh ? '定位差异' : 'Next diff'}</span>
          </div>
          <div class="compare-pair-grid" style="height:294px;">
            <div class="compare-pane" style="display:flex;flex-direction:column;gap:12px;">
              <div style="font-weight:600;font-size:14px;color:var(--blue);">A · main</div>
              <div class="scan-spot" data-scan-spot="1">
                <span class="scan-num">1</span>
                <div class="mini-block"><strong>${t('mock.bannerTitleA')}</strong></div>
              </div>
              <div class="scan-spot" data-scan-spot="2">
                <span class="scan-num">2</span>
                <div class="mini-block">${t('mock.m3Label')}: <strong>218 ms</strong></div>
              </div>
              <div class="scan-spot" data-scan-spot="3">
                <span class="scan-num">3</span>
                <div class="mini-block"><span class="mini-btn" style="margin-top:0;">${t('mock.ctaA')}</span></div>
              </div>
            </div>
            <div class="compare-pane is-forest" style="display:flex;flex-direction:column;gap:12px;">
              <div style="font-weight:600;font-size:14px;">B · feat/release-checklist</div>
              <div class="scan-spot" data-scan-spot="1">
                <span class="scan-num">1</span>
                <div class="mini-block"><strong>${t('mock.bannerTitleB')}</strong></div>
              </div>
              <div class="scan-spot" data-scan-spot="2">
                <span class="scan-num">2</span>
                <div class="mini-block" style="background:#f3ede0;color:#13382a;">${t('mock.m3Label')}: <strong>164 ms</strong></div>
              </div>
              <div class="scan-spot" data-scan-spot="3">
                <span class="scan-num">3</span>
                <div class="mini-block" style="background:#f3ede0;color:#13382a;"><span class="mini-btn" style="margin-top:0;background:#fef08a;color:#1c1917;">${t('mock.ctaB')}</span></div>
              </div>
            </div>
          </div>
        </div>
      `;

      const card = document.getElementById('scan-stage-card');
      const badge = document.getElementById('scan-badge');
      const jumpBtn = document.getElementById('scan-jump-btn');
      const cursor = document.getElementById('compare-cursor');
      const markSpot = (num, focused = false) => {
        card?.querySelectorAll(`[data-scan-spot="${num}"]`).forEach((el) => {
          el.classList.add('is-detected');
          if (focused) el.classList.add('is-focused');
        });
      };
      const clearFocus = () => {
        card?.querySelectorAll('.scan-spot.is-focused').forEach((el) => el.classList.remove('is-focused'));
      };

      if (prefersReducedMotion) {
        [1, 2, 3].forEach((n) => markSpot(n, n === 1));
        if (badge) badge.textContent = zh ? '● 发现 3 处页面差异' : '● Found 3 visual diffs';
      } else {
        // 1. Scan laser beam sweeps down both pages
        compareStepTimers.push(setTimeout(() => card?.classList.add('is-scanning'), 180));
        // 2. Red boxes snap in one by one
        compareStepTimers.push(setTimeout(() => markSpot(1), 1050));
        compareStepTimers.push(setTimeout(() => markSpot(2), 1400));
        compareStepTimers.push(setTimeout(() => {
          markSpot(3);
          if (badge) badge.textContent = zh ? '● 发现 3 处页面差异' : '● Found 3 visual diffs';
          if (jumpBtn) jumpBtn.textContent = zh ? '定位差异 (1/3) ↓' : 'Focus (1/3) ↓';
        }, 1750));
        // 3. Ghost cursor glides to "定位差异" and clicks through #1 -> #3
        compareStepTimers.push(setTimeout(() => moveStageCursor(card, cursor, jumpBtn, 0.5, 0.7), 2250));
        compareStepTimers.push(setTimeout(() => {
          clickStageCursor(cursor, () => {
            clearFocus();
            markSpot(1, true);
            if (jumpBtn) jumpBtn.textContent = zh ? '定位差异 (1/3) ↓' : 'Focus (1/3) ↓';
          });
        }, 2900));
        compareStepTimers.push(setTimeout(() => {
          clickStageCursor(cursor, () => {
            clearFocus();
            markSpot(3, true);
            if (jumpBtn) jumpBtn.textContent = zh ? '定位差异 (3/3) ↓' : 'Focus (3/3) ↓';
          });
        }, 4200));
      }
      scheduleNextCompareMode(modeMeta.dur);
      return;
    }

    if (state.compareMode === 'matrix') {
      host.innerHTML = `
        <div class="stage-swap matrix-demo-card" id="matrix-demo-card">
          <div class="stage-cursor" id="compare-cursor" aria-hidden="true">${CURSOR_SVG}</div>
          <div class="compare-stage-head">
            <strong>${zh ? '响应式视口切换' : 'Responsive Breakpoints'}</strong>
            <div class="matrix-vp-pills">
              <span class="matrix-vp-pill is-active" data-vp-pill="desktop">1440px</span>
              <span class="matrix-vp-pill" data-vp-pill="tablet">768px</span>
              <span class="matrix-vp-pill" data-vp-pill="mobile">375px</span>
            </div>
          </div>
          <div class="matrix-stage-body">
            <div class="matrix-device" id="matrix-device" data-vp="desktop">
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:14px;font-weight:600;margin-bottom:8px;">
                <span>${t('mock.appName')}</span>
                <span class="mono" id="matrix-vp-label" style="color:var(--blue);">1440px · Desktop</span>
              </div>
              <div class="mini-block" style="background:linear-gradient(120deg,#0071e3,#2997ff);color:#fff;">
                <strong>${t('mock.bannerTitleA')}</strong>
                <div><span class="matrix-device-cta" style="background:#fff;color:#0071e3;">${t('mock.ctaA')}</span></div>
              </div>
              <div class="matrix-device-metrics">
                <div class="mini-block"><strong>24</strong></div>
                <div class="mini-block"><strong>99.4%</strong></div>
                <div class="mini-block"><strong>164 ms</strong></div>
              </div>
            </div>
          </div>
        </div>
      `;

      const card = document.getElementById('matrix-demo-card');
      const device = document.getElementById('matrix-device');
      const vpLabel = document.getElementById('matrix-vp-label');
      const cursor = document.getElementById('compare-cursor');
      const setVp = (vp, labelText) => {
        if (device) device.dataset.vp = vp;
        if (vpLabel) vpLabel.textContent = labelText;
        card?.querySelectorAll('[data-vp-pill]').forEach((p) => {
          p.classList.toggle('is-active', p.dataset.vpPill === vp);
        });
      };

      if (!prefersReducedMotion) {
        const tabletPill = card?.querySelector('[data-vp-pill="tablet"]');
        const mobilePill = card?.querySelector('[data-vp-pill="mobile"]');
        const desktopPill = card?.querySelector('[data-vp-pill="desktop"]');
        compareStepTimers.push(setTimeout(() => moveStageCursor(card, cursor, tabletPill, 0.5, 0.7), 900));
        compareStepTimers.push(setTimeout(() => {
          clickStageCursor(cursor, () => setVp('tablet', '768px · Tablet'));
        }, 1550));
        compareStepTimers.push(setTimeout(() => moveStageCursor(card, cursor, mobilePill, 0.5, 0.7), 2750));
        compareStepTimers.push(setTimeout(() => {
          clickStageCursor(cursor, () => setVp('mobile', zh ? '375px · 手机满宽对齐' : '375px · Mobile Full-Width'));
        }, 3400));
        compareStepTimers.push(setTimeout(() => moveStageCursor(card, cursor, desktopPill, 0.5, 0.7), 4700));
      }
      scheduleNextCompareMode(modeMeta.dur);
      return;
    }

    // Mode 1 (Default): Side-by-side synced scrolling demo
    host.innerHTML = `
      <div class="stage-swap compare-stage-card">
        <div class="compare-stage-head">
          <strong>${zh ? '并排实时对比 · 同步滚动演示中' : 'Live Side by Side · Synced Scroll'}</strong>
          <span class="mono">A: main ⇄ B: feat/forest-editorial</span>
        </div>
        <div class="compare-pair-grid">
          <div class="compare-pane">
            <div class="sync-scrollbar" aria-hidden="true"></div>
            <div class="compare-scroll-inner">
              <div style="font-weight:600;font-size:14px;color:var(--blue);">A · main</div>
              <div class="mini-block diff-outline">
                <strong>${t('mock.bannerTitleA')}</strong>
                <div><span class="mini-btn">${t('mock.ctaA')}</span></div>
              </div>
              <div class="mini-block">
                <span>${t('mock.m3Label')}: <strong>218 ms</strong></span>
              </div>
              <div class="mini-block">
                <strong>${zh ? '最近发布记录' : 'Recent releases'}</strong>
                <div style="opacity:0.75;margin-top:4px;">${zh ? '核心结算页改版 · 已上线' : 'Checkout refresh · Live'}</div>
              </div>
              <div class="mini-block">
                <span>${zh ? '订单导出异步队列 · 灰度 30%' : 'Async export queue · 30%'}</span>
              </div>
            </div>
          </div>
          <div class="compare-pane is-forest">
            <div class="sync-scrollbar" aria-hidden="true"></div>
            <div class="compare-scroll-inner">
              <div style="font-weight:600;font-size:14px;">B · feat/forest-editorial</div>
              <div class="mini-block diff-outline">
                <strong>${t('mock.bannerTitleA')}</strong>
                <div><span class="mini-btn">${t('mock.ctaB')}</span></div>
              </div>
              <div class="mini-block" style="background:#f3ede0;color:#13382a;">
                <span>${t('mock.m3Label')}: <strong>164 ms</strong></span>
              </div>
              <div class="mini-block" style="background:#f3ede0;color:#13382a;">
                <strong>${zh ? '发布前门禁自检' : 'Pre-release checks'}</strong>
                <div style="opacity:0.8;margin-top:4px;">${zh ? '4 / 4 巡检项全部通过' : '4 / 4 checks passed'}</div>
              </div>
              <div class="mini-block" style="background:#f3ede0;color:#13382a;">
                <span>${zh ? '只读副本延迟 < 18ms' : 'Read replica latency < 18ms'}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    scheduleNextCompareMode(modeMeta.dur);
  }

  function scheduleNextCompareMode(durMs) {
    clearTimeout(compareAdvanceTimer);
    if (prefersReducedMotion || !compareVisible || compareStageHovered) {
      compareModeList?.classList.remove('is-autoplaying');
      return;
    }
    if (compareModeList) {
      compareModeList.style.setProperty('--tab-dur', `${(durMs / 1000).toFixed(2)}s`);
      compareModeList.classList.remove('is-autoplaying');
      void compareModeList.offsetWidth;
      compareModeList.classList.add('is-autoplaying');
    }
    compareAdvanceTimer = setTimeout(() => {
      const idx = COMPARE_MODES.findIndex((m) => m.id === state.compareMode);
      const next = COMPARE_MODES[(idx + 1) % COMPARE_MODES.length];
      selectCompareMode(next.id);
    }, durMs);
  }

  function selectCompareMode(mode) {
    state.compareMode = mode;
    document.querySelectorAll('[data-compare-mode]').forEach((b) => {
      b.setAttribute('aria-selected', String(b.dataset.compareMode === mode));
    });
    renderCompareStage();
  }

  document.querySelectorAll('[data-compare-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      // Clicking a mode immediately plays THAT mode's full animation from start, then keeps chaining to next!
      compareStageHovered = false;
      selectCompareMode(btn.dataset.compareMode);
    });
  });

  const compareStageEl = document.getElementById('compare-stage');
  if (compareStageEl) {
    compareStageEl.addEventListener('pointerenter', () => {
      compareStageHovered = true;
      clearTimeout(compareAdvanceTimer);
      compareModeList?.classList.remove('is-autoplaying');
    });
    compareStageEl.addEventListener('pointerleave', () => {
      compareStageHovered = false;
      if (compareVisible) {
        const meta = COMPARE_MODES.find((m) => m.id === state.compareMode) || COMPARE_MODES[0];
        scheduleNextCompareMode(meta.dur);
      }
    });
  }

  if (compareSection && 'IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      const nowVisible = entries[0]?.isIntersecting ?? false;
      if (nowVisible && !compareVisible) {
        compareVisible = true;
        renderCompareStage();
      } else if (!nowVisible) {
        compareVisible = false;
        clearCompareTimers();
        compareModeList?.classList.remove('is-autoplaying');
      }
    }, { threshold: 0.22 }).observe(compareSection);
  }

  // ==================== 5. Interactive Red-Box AI Explain (MosMos Ghost Cursor Autoplay) ====================
  const explainSlider = document.getElementById('explain-slider');
  const explainSection = document.getElementById('explain');
  const explainStage = document.getElementById('explain-stage');
  const explainCursor = document.getElementById('explain-cursor');

  function setExplainIndex(idx) {
    state.explainIdx = Math.max(0, Math.min(2, Number(idx)));
    if (explainSlider) {
      explainSlider.value = String(state.explainIdx);
      explainSlider.style.setProperty('--pct', `${(state.explainIdx / 2) * 100}%`);
    }
    document.querySelectorAll('[data-explain-idx]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(Number(btn.dataset.explainIdx) === state.explainIdx));
    });
    document.querySelectorAll('[data-hotspot]').forEach((hs) => {
      hs.classList.toggle('is-active', Number(hs.dataset.hotspot) === state.explainIdx);
    });
    renderExplainPopover();
  }

  function renderExplainPopover() {
    const box = document.getElementById('explain-popover');
    if (!box) return;
    const item = EXPLAIN_DATA[state.lang][state.explainIdx];
    box.innerHTML = `
      <div class="stage-swap">
        <div class="explain-pop-head">
          <span class="explain-pop-title">${item.title}</span>
          <span class="explain-pop-file">${item.file}</span>
        </div>
        <p class="explain-pop-summary">${item.summary}</p>
        <div class="swatch-row">
          ${item.swatches.map((s) => `
            <span class="swatch-item">
              <span class="swatch-dot" style="background:${s.color};"></span>
              <span>${s.label}</span>
            </span>
          `).join('')}
        </div>
      </div>
    `;
  }

  let explainVisible = false;
  let explainPaused = false;
  let explainTimers = [];
  let explainResumeTimer = null;

  function clearExplainTimers() {
    explainTimers.forEach((id) => clearTimeout(id));
    explainTimers = [];
  }

  function hideExplainCursor() {
    explainCursor?.classList.remove('is-visible', 'is-clicking');
  }

  function moveExplainCursorTo(idx) {
    if (!explainStage || !explainCursor) return;
    const targets = explainStage.querySelectorAll(`.explain-side.is-b [data-hotspot="${idx}"]`);
    const target = targets[0] || explainStage.querySelector(`[data-hotspot="${idx}"]`);
    if (!target) return;
    const stageRect = explainStage.getBoundingClientRect();
    const tRect = target.getBoundingClientRect();
    const cx = Math.round(tRect.left - stageRect.left + tRect.width * 0.68);
    const cy = Math.round(tRect.top - stageRect.top + tRect.height * 0.56);
    explainCursor.style.setProperty('--cx', `${cx}px`);
    explainCursor.style.setProperty('--cy', `${cy}px`);
    explainCursor.classList.add('is-visible');
  }

  function runExplainStep(nextIdx) {
    clearExplainTimers();
    if (prefersReducedMotion || !explainVisible || explainPaused) {
      hideExplainCursor();
      return;
    }
    // 1. Glide ghost cursor to target hotspot
    moveExplainCursorTo(nextIdx);
    // 2. Arrive -> hover highlight & click press with ripple
    explainTimers.push(setTimeout(() => {
      if (explainPaused || !explainVisible) return;
      explainCursor?.classList.add('is-clicking');
      setExplainIndex(nextIdx);
    }, 660));
    // 3. Release click
    explainTimers.push(setTimeout(() => {
      explainCursor?.classList.remove('is-clicking');
    }, 840));
    // 4. Hold so visitor reads swatches & diff -> move to next hotspot
    explainTimers.push(setTimeout(() => {
      runExplainStep((nextIdx + 1) % 3);
    }, 3400));
  }

  function pauseExplainAuto(cooldownMs = 5000) {
    explainPaused = true;
    clearExplainTimers();
    hideExplainCursor();
    clearTimeout(explainResumeTimer);
    if (!prefersReducedMotion && cooldownMs > 0) {
      explainResumeTimer = setTimeout(() => {
        explainPaused = false;
        if (explainVisible) runExplainStep((state.explainIdx + 1) % 3);
      }, cooldownMs);
    }
  }

  if (explainSlider) {
    explainSlider.addEventListener('input', () => {
      pauseExplainAuto(5500);
      setExplainIndex(explainSlider.value);
    });
  }
  document.querySelectorAll('[data-explain-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pauseExplainAuto(5500);
      setExplainIndex(btn.dataset.explainIdx);
    });
  });
  document.querySelectorAll('[data-hotspot]').forEach((hs) => {
    hs.addEventListener('mouseenter', () => {
      pauseExplainAuto(0);
      setExplainIndex(hs.dataset.hotspot);
    });
    hs.addEventListener('click', () => {
      pauseExplainAuto(5500);
      setExplainIndex(hs.dataset.hotspot);
    });
  });

  if (explainSection) {
    explainSection.addEventListener('pointerenter', () => {
      explainPaused = true;
      clearExplainTimers();
      hideExplainCursor();
    });
    explainSection.addEventListener('pointerleave', () => {
      clearTimeout(explainResumeTimer);
      explainResumeTimer = setTimeout(() => {
        explainPaused = false;
        if (explainVisible) runExplainStep((state.explainIdx + 1) % 3);
      }, 2400);
    });
    if ('IntersectionObserver' in window) {
      new IntersectionObserver((entries) => {
        explainVisible = entries[0]?.isIntersecting ?? false;
        if (explainVisible && !explainPaused) {
          runExplainStep((state.explainIdx + 1) % 3);
        } else {
          clearExplainTimers();
          hideExplainCursor();
        }
      }, { threshold: 0.25 }).observe(explainSection);
    }
  }

  // ==================== 6. Chronicle & Annotate 3-Tab Stage (All 3 Modes Animated & Auto-Chained) ====================
  const SHOWCASE_TABS = [
    { id: 'recap', dur: 6000 },
    { id: 'annotate', dur: 6200 },
    { id: 'canvas', dur: 5800 },
  ];
  const chronicleSection = document.getElementById('chronicle');
  const showcaseTabsEl = document.querySelector('.showcase-tabs');
  let showcaseStepTimers = [];
  let showcaseAdvanceTimer = null;
  let showcaseVisible = false;
  let showcaseStageHovered = false;

  function clearShowcaseTimers() {
    showcaseStepTimers.forEach((id) => clearTimeout(id));
    showcaseStepTimers = [];
    clearTimeout(showcaseAdvanceTimer);
    showcaseAdvanceTimer = null;
  }

  function renderShowcaseStage() {
    clearShowcaseTimers();
    const stage = document.getElementById('showcase-stage');
    if (!stage) return;
    const zh = state.lang === 'zh';
    const meta = SHOWCASE_TABS.find((tItem) => tItem.id === state.showcaseTab) || SHOWCASE_TABS[0];

    if (state.showcaseTab === 'canvas') {
      stage.innerHTML = `
        <div class="stage-swap swimlane-demo" id="swimlane-demo">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;font-size:14px;">
            <strong style="color:var(--text-primary);">${zh ? '按分支演进 · 自动还原已删合入老分支' : 'Branch Swimlane · Restores Deleted Merged Branches'}</strong>
            <span class="mono" id="swimlane-status" style="color:var(--blue);">${zh ? '回放提交拓扑…' : 'Replaying Git topology…'}</span>
          </div>
          <div class="swimlane-row">
            <span class="swimlane-rail-label">● main</span>
            <div class="swim-node" data-swim="0">
              <strong>#1 ${zh ? '初始化发布控制台' : 'Init console'}</strong>
              <div class="mono" style="color:var(--text-secondary);margin-top:4px;">1a54109</div>
            </div>
            <div class="swim-node" data-swim="1">
              <strong>#2 ${zh ? '浅蓝视觉体系' : 'Apple blue tokens'}</strong>
              <div class="mono" style="color:var(--text-secondary);margin-top:4px;">d2df862</div>
            </div>
            <div class="swim-node" data-swim="4">
              <strong>#5 ${zh ? '合入深森绿并发布 v1.0' : 'Merge forest & tag v1.0'}</strong>
              <div class="mono" style="color:#0e8a5f;margin-top:4px;">✓ merged · 5fad278</div>
            </div>
          </div>
          <div class="swimlane-row">
            <span class="swimlane-rail-label" style="color:var(--blue);">↳ feat/forest</span>
            <div></div>
            <div class="swim-node" data-swim="2">
              <strong>#3 ${zh ? '从 Git 合并记录还原' : 'Restored from --no-ff'}</strong>
              <div class="mono" style="color:var(--text-secondary);margin-top:4px;">2c1f771</div>
            </div>
            <div class="swim-node" data-swim="3">
              <strong>#4 ${zh ? '对比前后差异已保留' : 'Exact diff pair kept'}</strong>
              <div class="mono" style="color:var(--blue);margin-top:4px;">${zh ? '分支已删 · 记录完整' : 'Deleted branch · intact'}</div>
            </div>
          </div>
        </div>
      `;

      const demo = document.getElementById('swimlane-demo');
      const status = document.getElementById('swimlane-status');
      const nodes = [0, 1, 2, 3, 4].map((i) => demo?.querySelector(`[data-swim="${i}"]`));

      if (prefersReducedMotion) {
        nodes.forEach((n, idx) => {
          n?.classList.add('is-lit');
          if (idx === 4) n?.classList.add('is-merged');
        });
        if (status) status.textContent = zh ? '已还原 3 条历史合入分支' : '3 deleted merged branches restored';
      } else {
        const steps = [
          { at: 250, idx: 0, msg: zh ? '主干推进 #1' : 'Trunk commit #1' },
          { at: 1000, idx: 1, msg: zh ? '主干推进 #2' : 'Trunk commit #2' },
          { at: 1850, idx: 2, msg: zh ? '发现已合入老分支 feat/forest' : 'Found merged branch feat/forest' },
          { at: 2700, idx: 3, msg: zh ? '还原精确对比节点 #4' : 'Restored exact diff node #4' },
          { at: 3600, idx: 4, msg: zh ? '✓ 合入回流主干 · 历史完整可对比' : '✓ Merged back to main · Fully comparable', merged: true },
        ];
        steps.forEach((s) => {
          showcaseStepTimers.push(setTimeout(() => {
            nodes[s.idx]?.classList.add('is-lit');
            if (s.merged) nodes[s.idx]?.classList.add('is-merged');
            if (status) status.textContent = s.msg;
          }, s.at));
        });
      }
      scheduleNextShowcaseTab(meta.dur);
      return;
    }

    if (state.showcaseTab === 'annotate') {
      const fullPrompt = zh
        ? '“把右上角的确认按钮改回苹果蓝主色，字号加大 1px，在 375px 手机宽度下保持满宽。”'
        : '"Switch the top-right confirm button back to Apple blue, bump font size by 1px, and keep full width on 375px mobile."';
      stage.innerHTML = `
        <div class="stage-swap annotate-demo-grid">
          <div class="annotate-canvas">
            <div class="capture-target">
              <div class="capture-box" aria-hidden="true"></div>
              <svg class="capture-draw-cursor" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M5.5 3.5L18.5 12.2L12.1 13.6L9.4 19.6L5.5 3.5Z" fill="#0b1526" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round" />
              </svg>
              <strong style="display:block;margin-bottom:6px;">${t('mock.bannerTitleB')}</strong>
              <span style="font-size:14px;color:var(--text-secondary);">${zh ? '红框已锁定位置坐标、元素样式与关联源码文件' : 'Red box captures exact bounding rect, computed styles, and source file'}</span>
            </div>
          </div>
          <div class="annotate-composer">
            <strong style="font-size:16px;">${zh ? '红框批注浮窗' : 'Floating Annotator'}</strong>
            <div class="annotate-note" id="annotate-typed-note">${prefersReducedMotion ? fullPrompt : ''}</div>
            <button type="button" class="annotate-send" id="demo-send-codex">
              ${zh ? '✦ 交给 Codex 修复' : '✦ Send to Codex'}
            </button>
          </div>
        </div>
      `;
      const noteEl = document.getElementById('annotate-typed-note');
      const sendBtn = document.getElementById('demo-send-codex');

      if (!prefersReducedMotion && noteEl) {
        let charIdx = 0;
        const startTyping = () => {
          const step = () => {
            charIdx += 2;
            noteEl.textContent = fullPrompt.slice(0, charIdx);
            if (charIdx < fullPrompt.length) {
              showcaseStepTimers.push(setTimeout(step, 40));
            } else if (sendBtn) {
              showcaseStepTimers.push(setTimeout(() => {
                sendBtn.classList.add('is-dispatched');
                sendBtn.textContent = zh ? '✓ 已派发给 Codex 修复' : '✓ Sent to Codex';
              }, 420));
            }
          };
          step();
        };
        showcaseStepTimers.push(setTimeout(startTyping, 1250));
      }

      if (sendBtn) {
        sendBtn.addEventListener('click', () => {
          showToast(zh ? '演示：已将红框坐标与源码上下文打包发给 Codex' : 'Demo: packed red-box coordinates & source context for Codex');
        });
      }
      scheduleNextShowcaseTab(meta.dur);
      return;
    }

    // Tab 1: Interactive Prompt Map & Auto-Demonstrating Daily Recap Toggle
    stage.innerHTML = `
      <div class="stage-swap" id="recap-demo-stage" style="position:relative;">
        <div class="stage-cursor" id="recap-cursor" aria-hidden="true">${CURSOR_SVG}</div>
        <div class="chronicle-toolbar">
          <span class="chronicle-date tabular">2026-11-29 · ${zh ? '3 条需求推进' : '3 prompts shipped'}</span>
          <button type="button" class="toggle-pill" id="demo-recap-toggle" aria-pressed="${state.recapVisible}">
            <span>✦ ${zh ? (state.recapVisible ? '阶段总结：显示' : '阶段总结：已隐藏') : (state.recapVisible ? 'Daily recap: On' : 'Daily recap: Hidden')}</span>
          </button>
        </div>

        <div class="daily-recap-box" id="demo-recap-box" ${state.recapVisible ? '' : 'hidden'}>
          ✦ ${zh
            ? '今天主要围绕视觉验收顺手度打磨：把对比顶栏摆到正中间不乱跳了，补上了点红框让 AI 自己讲区别，又把对话原话提到了卡片主标题。'
            : 'Focused on making visual review effortless today: centered the compare toolbar so tabs never jump, added click-to-explain red boxes, and promoted your original prompts to card titles.'}
        </div>

        <div class="chronicle-cards">
          <article class="chronicle-node">
            <div class="chronicle-prompt">${zh ? '“并排对比按钮怎么跑最左边了，不应该在正中间吗？”' : '"Why did the compare view tabs drift left instead of staying centered?"'}</div>
            <div class="chronicle-sub">${zh ? '做了 · 顶栏对称三列居中对齐，切叠图零位移' : 'Done · Symmetric 3-column toolbar centering with 0px shift'}</div>
            <div class="chronicle-meta">e8ed8bd · 4 files</div>
          </article>

          <article class="chronicle-node">
            <div class="chronicle-prompt">${zh ? '“给自动标出的红框加个 AI 讲解按钮，点一下说清楚哪儿变了。”' : '"Add an AI Explain button so clicking any red diff box explains what changed."'}</div>
            <div class="chronicle-sub">${zh ? '做了 · 双侧悬停同步与带色块 AI 讲解浮窗' : 'Done · Dual hover sync & color-swatch AI explain popover'}</div>
            <div class="chronicle-meta">19b785f · 9 files</div>
          </article>

          <article class="chronicle-node">
            <div class="chronicle-prompt">${zh ? '“把我的原话放卡片主标题，每天下面给一段说人话的总结。”' : '"Put my original prompt as the card title and add a casual daily recap."'}</div>
            <div class="chronicle-sub">${zh ? '做了 · 主副标题分离与可隐藏的每日复盘横幅' : 'Done · Prompt/subtitle hierarchy & toggleable daily banner'}</div>
            <div class="chronicle-meta">22c189a · 13 files</div>
          </article>
        </div>
      </div>
    `;

    const recapRoot = document.getElementById('recap-demo-stage');
    const toggleBtn = document.getElementById('demo-recap-toggle');
    const recapBox = document.getElementById('demo-recap-box');
    const cursor = document.getElementById('recap-cursor');

    const applyRecapState = (vis) => {
      state.recapVisible = vis;
      if (recapBox) recapBox.hidden = !vis;
      if (toggleBtn) {
        toggleBtn.setAttribute('aria-pressed', String(vis));
        toggleBtn.innerHTML = `<span>✦ ${zh ? (vis ? '阶段总结：显示' : '阶段总结：已隐藏') : (vis ? 'Daily recap: On' : 'Daily recap: Hidden')}</span>`;
      }
    };

    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        clearShowcaseTimers();
        applyRecapState(!state.recapVisible);
      });
    }

    if (!prefersReducedMotion && !showcaseStageHovered) {
      // Gently demonstrate hiding -> showing the daily recap banner with ghost cursor
      showcaseStepTimers.push(setTimeout(() => moveStageCursor(recapRoot, cursor, toggleBtn, 0.55, 0.65), 1400));
      showcaseStepTimers.push(setTimeout(() => {
        clickStageCursor(cursor, () => applyRecapState(false));
      }, 2200));
      showcaseStepTimers.push(setTimeout(() => {
        clickStageCursor(cursor, () => applyRecapState(true));
      }, 3750));
      showcaseStepTimers.push(setTimeout(() => cursor?.classList.remove('is-visible'), 4600));
    }

    scheduleNextShowcaseTab(meta.dur);
  }

  function scheduleNextShowcaseTab(durMs) {
    clearTimeout(showcaseAdvanceTimer);
    if (prefersReducedMotion || !showcaseVisible || showcaseStageHovered) {
      showcaseTabsEl?.classList.remove('is-autoplaying');
      return;
    }
    if (showcaseTabsEl) {
      showcaseTabsEl.style.setProperty('--showcase-dur', `${(durMs / 1000).toFixed(2)}s`);
      showcaseTabsEl.classList.remove('is-autoplaying');
      void showcaseTabsEl.offsetWidth;
      showcaseTabsEl.classList.add('is-autoplaying');
    }
    showcaseAdvanceTimer = setTimeout(() => {
      const idx = SHOWCASE_TABS.findIndex((tItem) => tItem.id === state.showcaseTab);
      const next = SHOWCASE_TABS[(idx + 1) % SHOWCASE_TABS.length];
      selectShowcaseTab(next.id);
    }, durMs);
  }

  function selectShowcaseTab(tabId) {
    state.showcaseTab = tabId;
    document.querySelectorAll('[data-showcase]').forEach((el) => {
      el.setAttribute('aria-selected', String(el.dataset.showcase === tabId));
    });
    renderShowcaseStage();
  }

  document.querySelectorAll('[data-showcase]').forEach((tab) => {
    tab.addEventListener('click', () => {
      showcaseStageHovered = false;
      selectShowcaseTab(tab.dataset.showcase);
    });
  });

  const showcaseStageEl = document.getElementById('showcase-stage');
  if (showcaseStageEl) {
    showcaseStageEl.addEventListener('pointerenter', () => {
      showcaseStageHovered = true;
      clearTimeout(showcaseAdvanceTimer);
      showcaseTabsEl?.classList.remove('is-autoplaying');
    });
    showcaseStageEl.addEventListener('pointerleave', () => {
      showcaseStageHovered = false;
      if (showcaseVisible) {
        const meta = SHOWCASE_TABS.find((tItem) => tItem.id === state.showcaseTab) || SHOWCASE_TABS[0];
        scheduleNextShowcaseTab(meta.dur);
      }
    });
  }

  if (chronicleSection && 'IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      const nowVisible = entries[0]?.isIntersecting ?? false;
      if (nowVisible && !showcaseVisible) {
        showcaseVisible = true;
        renderShowcaseStage();
      } else if (!nowVisible) {
        showcaseVisible = false;
        clearShowcaseTimers();
        showcaseTabsEl?.classList.remove('is-autoplaying');
      }
    }, { threshold: 0.2 }).observe(chronicleSection);
  }

  // ==================== 7. Dual-Row Infinite Marquee ====================
  function renderMarquee() {
    const [r1, r2] = MARQUEE_ITEMS[state.lang];
    const row1 = document.getElementById('marquee-row-1');
    const row2 = document.getElementById('marquee-row-2');
    const renderItems = (list) => [...list, ...list].map((text) => `<span class="marquee-item">${text}</span>`).join('');
    if (row1) row1.innerHTML = renderItems(r1);
    if (row2) row2.innerHTML = renderItems(r2);
  }

  // ==================== 8. Install Box ====================
  function renderInstallBox() {
    const data = INSTALL_DATA[state.lang][state.installTab];
    const cmdEl = document.getElementById('install-cmd-text');
    const noteEl = document.getElementById('install-note');
    if (cmdEl) cmdEl.textContent = data.cmd;
    if (noteEl) noteEl.textContent = data.note;
  }

  document.querySelectorAll('[data-install]').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.installTab = tab.dataset.install;
      document.querySelectorAll('[data-install]').forEach((el) => {
        el.setAttribute('aria-selected', String(el === tab));
      });
      renderInstallBox();
    });
  });

  const heroCopyBtn = document.getElementById('hero-copy-btn');
  if (heroCopyBtn) {
    heroCopyBtn.addEventListener('click', () => copyText(heroCopyBtn.dataset.copy || 'npx branch-lens'));
  }
  const installCopyBtn = document.getElementById('install-copy-btn');
  if (installCopyBtn) {
    installCopyBtn.addEventListener('click', () => {
      const data = INSTALL_DATA[state.lang][state.installTab];
      copyText(data.cmd);
    });
  }

  // ==================== 9. Language Switcher ====================
  document.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.lang = btn.dataset.lang;
      try { localStorage.setItem('branchlens_site_lang', state.lang); } catch {}
      applyLanguage();
    });
  });

  // ==================== 10. Scroll Reveal Observer ====================
  const reveals = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        }
      }
    }, { threshold: 0.12 });
    reveals.forEach((el) => io.observe(el));
  } else {
    reveals.forEach((el) => el.classList.add('is-visible'));
  }

  // Initial render
  setCurtain(state.curtainPct);
  setExplainIndex(0);
  applyLanguage();
})();
