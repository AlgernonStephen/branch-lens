/* ==========================================================================
   BranchLens Official Site — Cupertino Optic + 1:1 Authentic Product Demos
   - Persistent sliding soft-blue active nav pill (click + scroll-spy)
   - Hero: 1:1 Real BranchLens Branch Topology Tree with Screen-Studio Camera
     Mouse-Tracking Zoom-In / Pan / Batch Thumbnails / Pick B / Launch Annotate
   - Compare: 1:1 Real Curtain, 1:1 Real Annotate Inspector, 1:1 Real Split, 1:1 Matrix
   - Explain: 1:1 Real AI Explain Popover over Real Horizon Diff Panes
   - Chronicle: 1:1 Real Chronicle Day Recap, Auto Page Scan, Restored Swimlanes
   ========================================================================== */

(() => {
  const I18N = {
    zh: {
      pageTitle: '枝镜 BranchLens · 可视化分支树与本地多分支实时评审',
      'brand.name': '枝镜',
      'brand.sub': 'BRANCHLENS',
      'nav.tree': '分支树',
      'nav.compare': '对比与批注',
      'nav.explain': 'AI 讲解',
      'nav.chronicle': '开发历程',
      'nav.install': '免费安装',
      'nav.download': '下载',
      'common.copy': '复制',
      'common.copied': '已复制到剪贴板',
      'logoPreview.label': 'Logo 对比',
      'logoPreview.opt02': '02 双镜叠影',
      'logoPreview.opt03': '03 棱镜折枝',

      'hero.title': '一棵分支树，看清每个版本。',
      'hero.subtitle': '分支开多了，早忘了哪个改了啥、长啥样。枝镜把所有版本摊成一棵树：改了哪点一下让 AI 讲成大白话，挑两版拉到一块儿当场比，哪里不一样直接圈给你看。',
      'hero.cta': '下载 macOS 桌面版',
      'hero.meta': 'macOS 14+ · Apple Silicon · 或终端运行',
      'hero.diffBanner': '已自动捕捉 3 处页面差异 · 点击红框即可让 AI 解读',

      'cmp.split': '并排',
      'cmp.curtain': '卷帘',
      'cmp.diff': '差异',
      'cmp.onion': '叠图',
      'cmp.routeChip': '总览工作台 /Dashboard',
      'cmp.scanning': '↻ 正在自动捕捉页面差异…',
      'cmp.found': '✦ 发现 3 处页面差异',
      'cmp.jumpIdle': '定位差异 ↓',
      'cmp.syncOn': '同步联动: 开',
      'cmp.clickTip2': '✦ 点击 AI 讲解 #2',
      'cmp.aiKind': '视觉升级',
      'cmp.aiTitle': 'Hero 看板视觉层次与主色',
      'cmp.aiSummary': '主横幅由静态灰白卡片升级为高对比科技蓝渐变，核心通过率 98.4% 更醒目。',
      'cmp.baseA': '原版 A',
      'cmp.branchB': '对比版 B',
      'cmp.aiDescA': '白底静态卡片，标题深黑，通过率 94.1%。',
      'cmp.aiDescB': '蓝青渐变高亮卡片，白字反差，通过率 98.4%。',

      'chrome.tree': '分支树',
      'chrome.compare': '实时对比',
      'chrome.annotate': '红框批注',
      'chrome.chronicle': '开发历程',
      'chrome.tasks': '任务',
      'chrome.logs': '日志',
      'chrome.settings': '设置',

      'bt.eyebrow': 'AURORA-WEB · 共 6 个版本',
      'bt.heading': '分支拓扑视图',
      'bt.sub': '点选任意两个分支开启全屏对比，或直接点击节点右下角快速对比原版。',
      'bt.search': '筛选分支或提交...',
      'bt.thumbsOff': '缩略图：关',
      'bt.thumbsOn': '缩略图：开',
      'bt.refresh': '刷新快照',
      'bt.aiAll': '✦ AI 分析全部分支',
      'bt.autoAi': '新分支自动分析：开',
      'bt.cleanup': '分支清理建议',
      'bt.statusIdle': '6 个分支 · 等待 AI 分析或抓图',
      'bt.statusAiDone': 'AI 摘要已就绪 (2/2)',
      'bt.statusExplainOpen': '已展开分支 AI 差异解读',
      'bt.statusDone': '缩略图已完成 (2/2)',
      'bt.badgeA': 'A 原版',
      'bt.badgeB': 'B 对比',
      'bt.trunkMsg': 'merge: 合入企业 SSO 鉴权模块',
      'bt.leftRaw': 'feat(hero): upgrade dashboard banner & CTA...',
      'bt.rightRaw': 'feat(billing): add webhook HMAC verify...',
      'bt.leftAi': '升级看板 Hero 视觉层次、主按钮胶囊态...',
      'bt.rightAi': '新增计费 Webhook HMAC-SHA256 验签...',
      'bt.explainBtn': '✦ 解读',
      'bt.collapseBtn': '收起',
      'bt.anCompared': '对比前置',
      'bt.anSource': 'AI API 解读',
      'bt.anSourceCodex': '✦ 内置 Agent · Codex',
      'bt.anMulti': '画面+代码',
      'bt.anLeftTag1': 'UI 改版',
      'bt.anLeftTag2': '主按钮',
      'bt.anLeftB1': '主横幅由灰白静态卡升级为蓝青渐变，核心通过率 98.4% 更醒目',
      'bt.anLeftB2': '右上按钮升级为高对比胶囊态「+ 一键发布 v2.4」，同步更新 KPI',
      'bt.anRightTag1': '后端安全',
      'bt.anRightTag2': '单测',
      'bt.anRightB1': '新增 Webhook HMAC-SHA256 验签与 5 分钟重放窗口校验',
      'bt.anRightB2': '非法签名直接返回 401 拦截，并补齐幂等重试集成测试',
      'bt.anCompareBtn': '直接对比前置版本 →',
      'bt.anReanalyze': '重新分析',
      'bt.btnCompare': '对比 →',
      'bt.btnAnnotate': '批注',
      'bt.dockLabel': '已选对比',
      'bt.dockPickB': 'B · 请点选第 2 个分支',
      'bt.dockClear': '清空',
      'bt.dockCompare': '开启实时对比 →',
      'bt.dockAnnotate': '开启红框批注 →',
      'bt.dockLaunched': '✓ 已进入红框批注',

      'reel.s0': '01 AI 分析与解读',
      'reel.s1': '02 一键抓缩略图',
      'reel.s2': '03 开启实时对比',
      'reel.s3': '04 捕捉差异与 AI 解读',
      'reel.hint': '点选步骤可随时跳段查看',

      'compare.title': '选好两版，拉卷帘、圈红框都能直接干。',
      'compare.lead': '后台自动用 Git Worktree 给每个对比分支分配独立端口。拉一下卷帘对齐改版，看着不顺眼的地方打开批注检查器直接派给 Codex，或一键切换桌面与手机视口。',
      'compare.tabCurtain': '实时卷帘对比',
      'compare.tabCurtainNote': '左右拖动瞬间对齐',
      'compare.tabAnnotate': '红框批注检查器',
      'compare.tabAnnotateNote': '圈框带源码交给 Codex',
      'compare.tabSide': '左右并排同步',
      'compare.tabSideNote': '双栏联动滚动',
      'compare.tabMatrix': '响应式视口切换',
      'compare.tabMatrixNote': '1440 / 768 / 375 一键验',
      'compare.openExt': '独立打开 ↗',

      'explain.title': '点中红框，让 AI 自己交代。',
      'explain.lead': '页面不一样的地方自动标上编号红框。打开「✦ AI 讲解 · 点红框」后，悬停两边同步亮起，点一下弹出原版 A 与对比版 B 的色值、字重和源码文件。',
      'explain.diffCount': '✦ 发现 10 处页面差异',
      'explain.aiBtn': '✦ AI 讲解 · 点红框',
      'explain.stop0': '#1 发布总览导航',
      'explain.stop1': '#3 主横幅主题',
      'explain.stop2': '#5 主行动按钮',

      'pillars.p1Title': '100% 本地运行，代码不出本机',
      'pillars.p1Desc': '仅监听 127.0.0.1，配置、快照与历史全部留在本地目录，无需注册账号，不上传云端。',
      'pillars.p2Title': '隔离预览环境，彻底告别端口冲突',
      'pillars.p2Desc': '按需为对比分支拉起独立 Worktree 和空闲端口，不用手动 stash 或重启服务。',
      'pillars.p3Title': '不配 AI 也能直接开箱使用',
      'pillars.p3Desc': '内置 4 步轻盈开箱引导。哪怕暂不配 AI Key，分支树、代码差异与实时对比照样完整可用。',

      'chronicle.title': '过三天回头看，依然记得当初为啥改。',
      'chronicle.lead': '把你发过的原话当成主标题，具体改动放在副标题，每天上面附一段大白话复盘。合完删掉的老分支也能从 Git 记录里还原回泳道画布。',
      'chronicle.tab1Title': '原话地图与每日复盘',
      'chronicle.tab1Desc': '真实需求原话配每日口语复盘，可一键收起',
      'chronicle.tab2Title': '全页自动扫描红框',
      'chronicle.tab2Desc': '自动定位两版所有像素与文案改动并逐处跳转',
      'chronicle.tab3Title': '历史合入泳道演进',
      'chronicle.tab3Desc': '哪怕合完早删掉的老分支，也能从记录里还原',

      'marquee.title': '每次用 AI 改完前端，验收终于不再抓狂',

      'bento.leftTitle': '独立桌面端，或一行命令起浏览器',
      'bento.leftDesc': '提供签名验签的 macOS 安装包，也支持终端运行 npx branch-lens。首次打开自带 4 步简洁向导，空仓库也会贴心提醒。',
      'bento.rightTitle': 'DeepSeek Harness 原生右侧分屏',
      'bento.rightDesc': '装上 branch-lens-dsh 插件后按 Option+Shift+B，在对话框右边直接滑出枝镜，边聊边看分支树、圈红框验页面。',

      'closing.title': '合并之前，亲眼看清。',
      'closing.subtitle': 'MIT 开源免费，全部跑在你自己的电脑上。挑一种顺手的方式，一分钟开始用。',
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
      'footer.privacy': '所有源码、截图与对话记录仅保留在你的本地设备。',
    },

    en: {
      pageTitle: 'BranchLens · Visual Branch Tree & Local Multi-Branch Review',
      'brand.name': 'BranchLens',
      'brand.sub': '',
      'nav.tree': 'Branch Tree',
      'nav.compare': 'Compare',
      'nav.explain': 'AI Explain',
      'nav.chronicle': 'Chronicle',
      'nav.install': 'Install',
      'nav.download': 'Download',
      'common.copy': 'Copy',
      'common.copied': 'Copied to clipboard',
      'logoPreview.label': 'Logo Preview',
      'logoPreview.opt02': '02 Twin-Lens',
      'logoPreview.opt03': '03 Prism Split',

      'hero.title': 'One branch tree. Every UI at a glance.',
      'hero.subtitle': 'Juggling too many branches to remember what changed? BranchLens lays every version out on one clear tree — let AI explain changes in plain words, pull any two side by side, and spot every difference at a glance.',
      'hero.cta': 'Download for macOS',
      'hero.meta': 'macOS 14+ · Apple Silicon · or launch via CLI',
      'hero.diffBanner': '3 clean visual diffs captured · Click any box for AI Explain',

      'cmp.split': 'Split',
      'cmp.curtain': 'Curtain',
      'cmp.diff': 'Diff',
      'cmp.onion': 'Onion',
      'cmp.routeChip': 'Dashboard /Dashboard',
      'cmp.scanning': '↻ Auto-capturing visual diffs…',
      'cmp.found': '✦ 3 visual diffs captured',
      'cmp.jumpIdle': 'Next diff ↓',
      'cmp.syncOn': 'Sync Scroll: On',
      'cmp.clickTip2': '✦ Click AI Explain #2',
      'cmp.aiKind': 'Visual upgrade',
      'cmp.aiTitle': 'Hero banner hierarchy & palette',
      'cmp.aiSummary': 'Upgraded from static neutral card to vivid blue-cyan gradient highlighting 98.4% pass rate.',
      'cmp.baseA': 'Base A',
      'cmp.branchB': 'Branch B',
      'cmp.aiDescA': 'Neutral white card, dark ink, 94.1% pass rate.',
      'cmp.aiDescB': 'Blue-cyan gradient banner, white ink, 98.4% pass rate.',

      'chrome.tree': 'Tree',
      'chrome.compare': 'Compare',
      'chrome.annotate': 'Annotate',
      'chrome.chronicle': 'Chronicle',
      'chrome.tasks': 'Tasks',
      'chrome.logs': 'Logs',
      'chrome.settings': 'Settings',

      'bt.eyebrow': 'AURORA-WEB · 6 VERSIONS',
      'bt.heading': 'Branch Topology',
      'bt.sub': 'Pick any two branches for full-screen compare, or click a node action to compare against main.',
      'bt.search': 'Filter branches or commits...',
      'bt.thumbsOff': 'Thumbnails: Off',
      'bt.thumbsOn': 'Thumbnails: On',
      'bt.refresh': 'Refresh',
      'bt.aiAll': '✦ AI Analyze All',
      'bt.autoAi': 'Auto-Analyze: On',
      'bt.cleanup': 'Cleanup',
      'bt.statusIdle': '6 branches · Ready for AI analysis',
      'bt.statusAiDone': 'AI summaries ready (2/2)',
      'bt.statusExplainOpen': 'Branch AI explanation open',
      'bt.statusDone': 'Thumbnails ready (2/2)',
      'bt.badgeA': 'A Base',
      'bt.badgeB': 'B Compare',
      'bt.trunkMsg': 'merge: enterprise SSO auth baseline',
      'bt.leftRaw': 'feat(hero): upgrade dashboard banner & CTA...',
      'bt.rightRaw': 'feat(billing): add webhook HMAC verify...',
      'bt.leftAi': 'Upgraded Hero hierarchy & pill primary CTA...',
      'bt.rightAi': 'Added billing Webhook HMAC-SHA256 check...',
      'bt.explainBtn': '✦ Explain',
      'bt.collapseBtn': 'Collapse',
      'bt.anCompared': 'vs Base',
      'bt.anSource': 'AI API Explain',
      'bt.anSourceCodex': '✦ Built-in Codex',
      'bt.anMulti': 'UI + Code',
      'bt.anLeftTag1': 'UI Redesign',
      'bt.anLeftTag2': 'CTA',
      'bt.anLeftB1': 'Upgraded static white banner to high-contrast blue gradient (98.4% pass rate).',
      'bt.anLeftB2': 'Replaced top-right button with pill "+ Release v2.4" and refreshed KPI cards.',
      'bt.anRightTag1': 'Security',
      'bt.anRightTag2': 'Tests',
      'bt.anRightB1': 'Added Webhook HMAC-SHA256 signature check with 5-minute replay guard.',
      'bt.anRightB2': 'Rejects invalid signatures with 401 and adds idempotent retry tests.',
      'bt.anCompareBtn': 'Compare against base →',
      'bt.anReanalyze': 'Re-analyze',
      'bt.btnCompare': 'Compare →',
      'bt.btnAnnotate': 'Annotate',
      'bt.dockLabel': 'Selected',
      'bt.dockPickB': 'B · Pick a 2nd branch',
      'bt.dockClear': 'Clear',
      'bt.dockCompare': 'Open Compare →',
      'bt.dockAnnotate': 'Open Annotate →',
      'bt.dockLaunched': '✓ Annotator Ready',

      'reel.s0': '01 AI Analyze & Explain',
      'reel.s1': '02 Batch Thumbnails',
      'reel.s2': '03 Open Live Compare',
      'reel.s3': '04 Diff & AI Explain',
      'reel.hint': 'Click any step to jump camera',

      'compare.title': 'Pick two branches. Curtain, annotate, or inspect.',
      'compare.lead': 'BranchLens spins up isolated Git worktrees on free local ports automatically. Drag a live curtain, open the floating annotation inspector to dispatch fixes to Codex, or test viewports in one click.',
      'compare.tabCurtain': 'Live curtain compare',
      'compare.tabCurtainNote': 'Drag to align themes',
      'compare.tabAnnotate': 'Red-box inspector',
      'compare.tabAnnotateNote': 'Circle UI & dispatch Codex',
      'compare.tabSide': 'Synced side by side',
      'compare.tabSideNote': 'Lockstep scrolling',
      'compare.tabMatrix': 'Responsive viewports',
      'compare.tabMatrixNote': '1440 / 768 / 375 switcher',
      'compare.openExt': 'Open ↗',

      'explain.title': 'Click any red box. Let AI explain it.',
      'explain.lead': 'Visual shifts are outlined and numbered automatically. Toggle AI Explain, hover to sync both sides, then click to inspect Branch A vs Branch B swatches, weights, and source files.',
      'explain.diffCount': '✦ 10 visual diffs found',
      'explain.aiBtn': '✦ AI Explain · Click box',
      'explain.stop0': '#1 Nav button',
      'explain.stop1': '#3 Hero banner',
      'explain.stop2': '#5 Primary CTA',

      'pillars.p1Title': '100% local, your code stays put',
      'pillars.p1Desc': 'Listens strictly on 127.0.0.1. Configs, snapshots, and logs remain on your disk with no cloud uploads or account.',
      'pillars.p2Title': 'Isolated previews, no port clashes',
      'pillars.p2Desc': 'Creates clean Git worktrees on demand with free ports so you never stash work or kill dev servers.',
      'pillars.p3Title': 'Ready out of the box without AI',
      'pillars.p3Desc': 'Guided 4-step setup works immediately. Branch tree, code diff, chronicle, and live compare work without an API key.',

      'chronicle.title': 'Remember why every UI change happened.',
      'chronicle.lead': 'Keep your original prompts as card titles with concrete edits underneath, paired with a casual daily recap you can hide anytime. Deleted merged branches stay restorable on swimlanes.',
      'chronicle.tab1Title': 'Prompt map & daily recaps',
      'chronicle.tab1Desc': 'Original prompts on top with toggleable plain-language recaps',
      'chronicle.tab2Title': 'Auto red-box page scan',
      'chronicle.tab2Desc': 'Automatically locates visual and copy diffs across branches',
      'chronicle.tab3Title': 'Merged branch swimlanes',
      'chronicle.tab3Desc': 'Deleted merged branches are restored cleanly from Git history',

      'marquee.title': 'Built for the moments AI UI review gets messy',

      'bento.leftTitle': 'Native macOS app or one-line CLI',
      'bento.leftDesc': 'Download the verified macOS .dmg or run npx branch-lens in your terminal. Includes a calm 4-step wizard that even guides zero-commit repos.',
      'bento.rightTitle': 'Native split pane in DeepSeek Harness',
      'bento.rightDesc': 'Install branch-lens-dsh and press Option+Shift+B to slide BranchLens open right beside your chat.',

      'closing.title': 'See clearly before you ship.',
      'closing.subtitle': 'Free, MIT open source, and 100% local on your machine. Pick your workflow and get started in under a minute.',
      'install.tabCli': 'Browser CLI',
      'install.tabMac': 'macOS App',
      'install.tabDsh': 'DeepSeek Harness',
      'closing.cta': 'Download v0.3.0 on GitHub Releases',

      'footer.tagline': 'Built for developers shipping UI with coding agents: inspect every visual change before merging.',
      'footer.colProduct': 'Product',
      'footer.colResources': 'Open Source',
      'footer.releases': 'macOS .dmg Installer',
      'footer.dshPlugin': 'DeepSeek Harness Plugin',
      'footer.installGuide': 'Full Install Guide',
      'footer.issues': 'Issues & Feedback',
      'footer.privacy': 'All source code, screenshots, and logs stay strictly on your device.',
    },
  };

  // Verbatim authentic data matching req-035/02-ai-explain-popover-forest-1440.png!
  const EXPLAIN_DATA = {
    zh: [
      {
        num: '#1',
        kind: '样式调整',
        title: '「发布总览」样式调整',
        summary: '此区域调整了背景、文字颜色、边框颜色、纵向位置。',
        descA: '原版显示「发布总览」按钮，背景为浅蓝 (#e9f0ff)，文字为蓝色 (#1d5cff)。',
        descB: '对比版显示「发布总览」按钮，背景为暖白 (#fdfbf7)，文字为深绿 (#13382a)。',
        swA: [{ c: '#e9f0ff', l: '背景' }, { c: '#1d5cff', l: '文字' }, { c: '#1d5cff', l: '边框' }],
        swB: [{ c: '#fdfbf7', l: '背景' }, { c: '#13382a', l: '文字' }, { c: '#13382a', l: '边框' }],
        bullets: [
          '背景从浅蓝 (#e9f0ff) 调整为暖白 (#fdfbf7)。',
          '文字颜色从蓝色 (#1d5cff) 调整为深绿 (#13382a)。',
        ],
        pager: '1/10',
      },
      {
        num: '#3',
        kind: '主题替换',
        title: '主横幅卡片配色与字重',
        summary: '此区域调整了渐变底色、标题字体风格与放量进度条配色。',
        descA: '原版为高饱和蓝紫渐变 (#1d5cff → #2563eb)，搭配无衬线白字。',
        descB: '对比版改为深森绿编辑风 (#13382a → #1f513e)，标题切换为衬线字重。',
        swA: [{ c: '#1d5cff', l: '渐变起' }, { c: '#ffffff', l: '标题' }],
        swB: [{ c: '#13382a', l: '渐变起' }, { c: '#fdfbf7', l: '标题' }],
        bullets: [
          '卡片主背景从科技蓝调整为深森绿 (#13382a)。',
          '整体阅读氛围由清爽工具台转为编辑杂志风。',
        ],
        pager: '3/10',
      },
      {
        num: '#5',
        kind: '按钮样式',
        title: '「推进全量发布」按钮样式',
        summary: '此区域调整了主行动按钮的底色温度、文字色值与描边对比。',
        descA: '原版使用纯白按钮配科技蓝文字 (#1d5cff)，贴合蓝色主横幅。',
        descB: '对比版切换为暖纸米白底 (#f7f1e6) 配深森绿文字 (#13382a)。',
        swA: [{ c: '#ffffff', l: '底色' }, { c: '#1d5cff', l: '文字' }],
        swB: [{ c: '#f7f1e6', l: '底色' }, { c: '#13382a', l: '文字' }],
        bullets: [
          '按钮文字由 #1d5cff 改为高对比深绿 #13382a。',
          '对应源码：src/components/ReleaseBanner.tsx。',
        ],
        pager: '5/10',
      },
    ],
    en: [
      {
        num: '#1',
        kind: 'Style shift',
        title: '"Release Overview" nav style',
        summary: 'Updated background fill, ink color, border tone, and vertical offset.',
        descA: 'Base shows light blue fill (#e9f0ff) with vivid blue text (#1d5cff).',
        descB: 'Compare switches to warm ivory (#fdfbf7) with deep forest ink (#13382a).',
        swA: [{ c: '#e9f0ff', l: 'Bg' }, { c: '#1d5cff', l: 'Text' }, { c: '#1d5cff', l: 'Border' }],
        swB: [{ c: '#fdfbf7', l: 'Bg' }, { c: '#13382a', l: 'Text' }, { c: '#13382a', l: 'Border' }],
        bullets: [
          'Background moved from glacier tint (#e9f0ff) to warm ivory (#fdfbf7).',
          'Text ink shifted from blue (#1d5cff) to forest green (#13382a).',
        ],
        pager: '1/10',
      },
      {
        num: '#3',
        kind: 'Theme swap',
        title: 'Hero banner surface & serif',
        summary: 'Changed card gradient fill, heading typeface, and progress bar accent.',
        descA: 'Base uses saturated blue gradient (#1d5cff) with sans-serif display type.',
        descB: 'Compare shifts to deep forest editorial green (#13382a) with serif heading.',
        swA: [{ c: '#1d5cff', l: 'Fill' }, { c: '#ffffff', l: 'Title' }],
        swB: [{ c: '#13382a', l: 'Fill' }, { c: '#fdfbf7', l: 'Title' }],
        bullets: [
          'Surface moved from vivid blue (#1d5cff) to deep forest (#13382a).',
          'Visual hierarchy shifts from utility console to editorial print tone.',
        ],
        pager: '3/10',
      },
      {
        num: '#5',
        kind: 'CTA button',
        title: '"Ship to 100%" button tokens',
        summary: 'Adjusted primary CTA background warmth and ink contrast.',
        descA: 'Base pairs pure white button surface with blue ink (#1d5cff).',
        descB: 'Compare uses warm paper cream (#f7f1e6) with deep forest ink (#13382a).',
        swA: [{ c: '#ffffff', l: 'Fill' }, { c: '#1d5cff', l: 'Ink' }],
        swB: [{ c: '#f7f1e6', l: 'Fill' }, { c: '#13382a', l: 'Ink' }],
        bullets: [
          'Button ink moved from #1d5cff to high-contrast #13382a.',
          'Source file: src/components/ReleaseBanner.tsx.',
        ],
        pager: '5/10',
      },
    ],
  };

  const MARQUEE_ITEMS = {
    zh: [
      [
        '一棵分支树摆齐全部 Git 版本，开缩略图一键全抓画面',
        '不用杀端口，两个分支的本地服务自动隔离启动',
        '拉一下卷帘，暗色模式和浅色改版瞬间对齐',
        '打开红框批注检查器，自动带上源码发给 Codex',
        '点中红框让 AI 直接讲色值、字重和对应源码',
        '手机和桌面断点一键切，提前发现窄屏错位',
      ],
      [
        '把当时发给 AI 的原话当标题，三天后依然秒懂',
        '每天上面附一段大白话复盘，嫌碍眼随时一键藏起',
        '合并删掉的老分支也能从 Git 记录里还原回泳道画布',
        '默认进分支树不乱抓图，保持秒开清爽',
        '在 DeepSeek Harness 按 Option+Shift+B 右侧秒出分屏',
        '全在 127.0.0.1 本地跑，不注册账号不传代码',
      ],
    ],
    en: [
      [
        'See every Git branch laid out on one clear tree',
        'Toggle thumbnails on demand to capture every branch at once',
        'Drag a live curtain across two real running localhost apps',
        'Open the floating red-box inspector and dispatch straight to Codex',
        'Click any red box to read A vs B swatches and source files',
        'Switch 1440 / 768 / 375 viewports in one click',
      ],
      [
        'Keep your original prompts as card titles with edits underneath',
        'Read casual plain-language daily recaps, or toggle them off',
        'Restore deleted merged branches directly from Git history',
        'Isolated Git worktrees on free local ports, zero port fights',
        'Slide BranchLens open beside your chat in DeepSeek Harness',
        '100% local on 127.0.0.1, MIT open source, no cloud account',
      ],
    ],
  };

  const INSTALL_DATA = {
    zh: {
      cli: {
        cmd: 'npx branch-lens',
        note: '无需克隆仓库，支持 Node.js 20+ 与 Git，启动后自动打开本机 127.0.0.1:4950。',
      },
      mac: {
        cmd: 'https://github.com/AlgernonStephen/branch-lens/releases',
        note: '下载验签版 BranchLens-0.3.0-arm64.dmg（Apple Silicon），双击拖入应用程序即可。',
      },
      dsh: {
        cmd: 'npm i -g branch-lens-dsh',
        note: '装好插件后在 DeepSeek Harness 按 Option+Shift+B 即可在右侧拉出分屏，与 dsh-synapse 完美共存。',
      },
    },
    en: {
      cli: {
        cmd: 'npx branch-lens',
        note: 'Zero clone required. Needs Node.js 20+ and Git; opens locally on 127.0.0.1:4950.',
      },
      mac: {
        cmd: 'https://github.com/AlgernonStephen/branch-lens/releases',
        note: 'Download verified BranchLens-0.3.0-arm64.dmg for Apple Silicon and drag to Applications.',
      },
      dsh: {
        cmd: 'npm i -g branch-lens-dsh',
        note: 'Press Option+Shift+B inside DeepSeek Harness to open the split pane beside your chat.',
      },
    },
  };

  const CURSOR_SVG = `<span class="demo-ripple"></span><svg width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M5.5 3.5L18.5 12.2L12.1 13.6L9.4 19.6L5.5 3.5Z" fill="#1d1d1f" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round" /></svg>`;
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const state = {
    lang: (() => {
      try {
        const s = localStorage.getItem('branchlens_optic_lang');
        if (s === 'en' || s === 'zh') return s;
      } catch {}
      return 'zh';
    })(),
    activeNav: 'top',
    navLockUntil: 0,
    compareMode: 'curtain',
    explainIdx: 0,
    showcaseTab: 'recap',
    recapVisible: true,
    installTab: 'cli',
  };

  function t(key) {
    return I18N[state.lang][key] ?? I18N.zh[key] ?? key;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('site-toast');
    if (!el) return;
    el.textContent = msg;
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

  // ==================== 1. Persistent Sliding Active Blue Nav Pill ====================
  const header = document.getElementById('site-header');
  const navPill = document.querySelector('.nav-pill');
  const navLinks = [...document.querySelectorAll('.nav-pill a[data-nav-target]')];
  const navIndicator = document.getElementById('nav-active-indicator');
  const trackedSectionIds = ['top', 'compare', 'explain', 'chronicle', 'download'];

  function updateNavIndicator(activeEl) {
    if (!navPill || !navIndicator || !activeEl) return;
    const pillRect = navPill.getBoundingClientRect();
    const linkRect = activeEl.getBoundingClientRect();
    if (!linkRect.width) return;
    navIndicator.style.width = `${Math.round(linkRect.width)}px`;
    navIndicator.style.transform = `translate3d(${Math.round(linkRect.left - pillRect.left)}px, 0, 0)`;
    navIndicator.style.opacity = '1';
  }

  function setActiveNav(id) {
    state.activeNav = id;
    let activeEl = null;
    navLinks.forEach((a) => {
      const match = a.dataset.navTarget === id;
      a.classList.toggle('is-active', match);
      a.setAttribute('aria-current', match ? 'location' : 'false');
      if (match) activeEl = a;
    });
    if (activeEl) updateNavIndicator(activeEl);
  }

  navLinks.forEach((a) => {
    a.addEventListener('click', () => {
      state.navLockUntil = Date.now() + 1200;
      setActiveNav(a.dataset.navTarget);
    });
  });

  function syncNavOnScroll() {
    header?.classList.toggle('is-scrolled', window.scrollY > 20);
    if (Date.now() < state.navLockUntil) return;
    const probeY = window.scrollY + window.innerHeight * 0.34;
    let current = trackedSectionIds[0];
    for (const id of trackedSectionIds) {
      const sec = document.getElementById(id);
      if (sec && sec.offsetTop <= probeY) current = id;
    }
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 48) {
      current = 'download';
    }
    if (current !== state.activeNav) setActiveNav(current);
  }

  window.addEventListener('scroll', syncNavOnScroll, { passive: true });
  window.addEventListener('resize', () => {
    const activeEl = navLinks.find((a) => a.dataset.navTarget === state.activeNav);
    if (activeEl) updateNavIndicator(activeEl);
  }, { passive: true });

  const heroZone = document.getElementById('top');
  if (heroZone) {
    heroZone.addEventListener('pointermove', (e) => {
      const r = heroZone.getBoundingClientRect();
      heroZone.style.setProperty('--light-x', `${((e.clientX - r.left) / r.width) * 100}%`);
      heroZone.style.setProperty('--light-y', `${((e.clientY - r.top) / r.height) * 100}%`);
      heroZone.classList.add('is-hovering');
    });
    heroZone.addEventListener('pointerleave', () => heroZone.classList.remove('is-hovering'));
  }

  // ==================== 2. Flagship Hero: 4-Act Branch Tree Complete Reel ====================
  // Act 1: AI Analyze All Branches -> Act 2: Batch Thumbnails -> Act 3: Pick & Open Live Compare
  // -> Act 4: Clean Auto-Diff Scan + Click Red Box for Instant AI Explanation!
  const camVp = document.getElementById('hero-camera-vp');
  const camRig = document.getElementById('hero-camera-rig');
  const treeStage = document.getElementById('bl-tree-stage');
  const heroTabTree = document.getElementById('hero-tab-tree');
  const heroTabCompare = document.getElementById('hero-tab-compare');
  const blCompareView = document.getElementById('bl-compare-view');
  const heroCmpBadge = document.getElementById('hero-cmp-badge');
  const heroCmpJump = document.getElementById('hero-cmp-jump');
  const heroCmpAiBtn = document.getElementById('hero-cmp-ai-btn');
  const heroDiffTarget2 = document.getElementById('hero-diff-target-2');
  const heroAiPopover = document.getElementById('hero-ai-popover');
  const btAiAllBtn = document.getElementById('bt-ai-all-btn');
  const btLeftTag = document.getElementById('bt-left-tag');
  const btRightTag = document.getElementById('bt-right-tag');
  const btLeftSummary = document.getElementById('bt-left-summary');
  const btRightSummary = document.getElementById('bt-right-summary');
  const btLeftExplain = document.getElementById('bt-left-explain');
  const btRightExplain = document.getElementById('bt-right-explain');
  const btLeftAnalysis = document.getElementById('bt-left-analysis');
  const btRightAnalysis = document.getElementById('bt-right-analysis');
  const btThumbToggle = document.getElementById('bt-thumb-toggle');
  const btStatusText = document.getElementById('bt-status-text');
  const btCardLeft = document.getElementById('bt-card-left');
  const btCardRight = document.getElementById('bt-card-right');
  const btArmLeft = document.getElementById('bt-arm-left');
  const btJunction = document.getElementById('bt-junction');
  const btDockB = document.getElementById('bt-dock-b');
  const btDockCompare = document.getElementById('bt-dock-compare');
  const btDockAnnotate = document.getElementById('bt-dock-annotate');
  const camCursor = document.getElementById('hero-camera-cursor');
  const zoomReadout = document.getElementById('hero-zoom-readout');
  const fixBanner = document.getElementById('hero-fix-banner');
  const reelBtns = [...document.querySelectorAll('[data-reel-step]')];

  let heroTimers = [];
  let heroVisible = true;

  function clearHeroTimers() {
    heroTimers.forEach((id) => clearTimeout(id));
    heroTimers = [];
  }

  function setReelStep(idx) {
    reelBtns.forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.reelStep) === idx)));
  }

  function getRelRect(el, ancestor) {
    if (!el || !ancestor) return { x: 0, y: 0, w: 0, h: 0 };
    let x = 0;
    let y = 0;
    let node = el;
    while (node && node !== ancestor) {
      x += node.offsetLeft;
      y += node.offsetTop;
      node = node.offsetParent;
    }
    return { x, y, w: el.offsetWidth, h: el.offsetHeight };
  }

  function setCamera(scale, focusX, focusY, screenRatioX = 0.5, screenRatioY = 0.5) {
    if (!camVp || !camRig) return;
    const W = camVp.clientWidth || 1112;
    const H = camVp.clientHeight || 468;
    let tx = 0;
    let ty = 0;
    if (scale > 1.01) {
      tx = W * screenRatioX - W / 2 - scale * (focusX - W / 2);
      ty = H * screenRatioY - H / 2 - scale * (focusY - H / 2);
      const maxTx = ((scale - 1) * W) / 2;
      const maxTy = ((scale - 1) * H) / 2;
      tx = Math.max(-maxTx, Math.min(maxTx, tx));
      ty = Math.max(-maxTy, Math.min(maxTy, ty));
    }
    camRig.style.setProperty('--cam-scale', String(scale));
    camRig.style.setProperty('--cam-x', `${Math.round(tx)}px`);
    camRig.style.setProperty('--cam-y', `${Math.round(ty)}px`);
    if (zoomReadout) {
      zoomReadout.textContent = `${scale.toFixed(1)}×`;
      zoomReadout.classList.toggle('is-zoomed', scale > 1.05);
    }
  }

  function moveCursorToEl(el, rx = 0.52, ry = 0.55) {
    if (!camCursor || !el || !camRig) return { x: 520, y: 220 };
    const r = getRelRect(el, camRig);
    const x = r.x + r.w * rx;
    const y = r.y + r.h * ry;
    camCursor.style.setProperty('--mx', `${Math.round(x)}px`);
    camCursor.style.setProperty('--my', `${Math.round(y)}px`);
    camCursor.classList.add('is-visible');
    return { x, y, r };
  }

  function pulseCameraClick() {
    if (!camCursor) return;
    camCursor.classList.add('is-clicking');
    heroTimers.push(setTimeout(() => camCursor.classList.remove('is-clicking'), 240));
  }

  function setHeroViewMode(mode) {
    const isCmp = mode === 'compare';
    camRig?.classList.toggle('is-compare-view', isCmp);
    blCompareView?.setAttribute('aria-hidden', String(!isCmp));
    heroTabTree?.classList.toggle('is-active', !isCmp);
    heroTabCompare?.classList.toggle('is-active', isCmp);
  }

  function resetCompareDiffSpots() {
    blCompareView?.classList.remove('is-scanning');
    blCompareView?.querySelectorAll('[data-hdiff]').forEach((el) => el.classList.remove('is-detected', 'is-focused', 'is-tip-on'));
    heroCmpAiBtn?.classList.remove('is-solid-blue');
    heroAiPopover?.classList.remove('is-open');
    heroAiPopover?.setAttribute('aria-hidden', 'true');
    if (heroCmpBadge) heroCmpBadge.textContent = t('cmp.scanning');
    if (heroCmpJump) heroCmpJump.textContent = t('cmp.jumpIdle');
  }

  function setBranchAnalysisOpen(side, open) {
    const isLeft = side === 'left';
    const card = isLeft ? btCardLeft : btCardRight;
    const btn = isLeft ? btLeftExplain : btRightExplain;
    const panel = isLeft ? btLeftAnalysis : btRightAnalysis;
    card?.classList.toggle('is-analysis-open', open);
    panel?.setAttribute('aria-hidden', String(!open));
    if (btn) {
      btn.classList.toggle('is-open', open);
      btn.textContent = open ? t('bt.collapseBtn') : t('bt.explainBtn');
    }
  }

  function applyRawCommitsInstant() {
    setBranchAnalysisOpen('left', false);
    setBranchAnalysisOpen('right', false);
    btAiAllBtn?.classList.remove('is-on');
    if (btAiAllBtn) btAiAllBtn.textContent = t('bt.aiAll');
    if (btLeftTag) { btLeftTag.className = 'bl-ai-tag is-raw'; btLeftTag.textContent = 'git'; }
    if (btRightTag) { btRightTag.className = 'bl-ai-tag is-raw'; btRightTag.textContent = 'git'; }
    if (btLeftSummary) btLeftSummary.textContent = t('bt.leftRaw');
    if (btRightSummary) btRightSummary.textContent = t('bt.rightRaw');
    btLeftExplain?.classList.add('is-dim');
    btLeftExplain?.classList.remove('is-glow');
    btRightExplain?.classList.add('is-dim');
    btRightExplain?.classList.remove('is-glow');
  }

  function applyAiSummaryLeft() {
    btCardLeft?.classList.remove('is-ai-loading');
    if (btLeftTag) { btLeftTag.className = 'bl-ai-tag'; btLeftTag.textContent = '+ AI'; }
    if (btLeftSummary) btLeftSummary.textContent = t('bt.leftAi');
    btLeftExplain?.classList.remove('is-dim');
    btLeftExplain?.classList.add('is-glow');
  }

  function applyAiSummaryRight() {
    btCardRight?.classList.remove('is-ai-loading');
    if (btRightTag) { btRightTag.className = 'bl-ai-tag'; btRightTag.textContent = '+ AI'; }
    if (btRightSummary) btRightSummary.textContent = t('bt.rightAi');
    btRightExplain?.classList.remove('is-dim');
    btRightExplain?.classList.add('is-glow');
  }

  function applyAiAllReadyInstant() {
    btAiAllBtn?.classList.remove('is-on');
    if (btAiAllBtn) btAiAllBtn.textContent = t('bt.aiAll');
    applyAiSummaryLeft();
    applyAiSummaryRight();
    if (btStatusText) btStatusText.textContent = t('bt.statusAiDone');
  }

  function resetTreeScene() {
    setHeroViewMode('tree');
    resetCompareDiffSpots();
    applyRawCommitsInstant();
    treeStage?.classList.remove('is-thumbs-on');
    btThumbToggle?.classList.remove('is-on');
    if (btThumbToggle) btThumbToggle.textContent = t('bt.thumbsOff');
    if (btStatusText) btStatusText.textContent = t('bt.statusIdle');
    [btCardLeft, btCardRight].forEach((c) => c?.classList.remove('is-ai-loading', 'is-capturing', 'is-thumb-ready', 'is-picked'));
    btArmLeft?.classList.remove('is-accent');
    btJunction?.classList.remove('is-accent');
    if (btDockB) {
      btDockB.className = 'bl-dock-chip is-empty';
      btDockB.textContent = t('bt.dockPickB');
    }
    btDockCompare?.classList.remove('is-primary-ready', 'is-pressed');
    btDockAnnotate?.classList.remove('is-secondary-ready');
    fixBanner?.classList.remove('is-visible');
    setCamera(1.0, 550, 220);
  }

  function applyThumbsReadyInstant() {
    setBranchAnalysisOpen('left', false);
    setBranchAnalysisOpen('right', false);
    applyAiAllReadyInstant();
    treeStage?.classList.add('is-thumbs-on');
    btThumbToggle?.classList.add('is-on');
    if (btThumbToggle) btThumbToggle.textContent = t('bt.thumbsOn');
    if (btStatusText) btStatusText.textContent = t('bt.statusDone');
    [btCardLeft, btCardRight].forEach((c) => { c?.classList.remove('is-capturing'); c?.classList.add('is-thumb-ready'); });
  }

  function applyPickedPairInstant() {
    btCardLeft?.classList.add('is-picked');
    btArmLeft?.classList.add('is-accent');
    btJunction?.classList.add('is-accent');
    if (btDockB) {
      btDockB.className = 'bl-dock-chip is-picked-b';
      btDockB.textContent = 'B · feat/hero-redesign';
    }
    btDockCompare?.classList.add('is-primary-ready');
    btDockAnnotate?.classList.add('is-secondary-ready');
  }

  function runHeroReel(startAtBeat = 0) {
    clearHeroTimers();
    if (!camVp || !treeStage) return;
    resetTreeScene();

    const zh = state.lang === 'zh';
    const isNarrow = (camVp.clientWidth || 1112) < 620;
    const zTight = isNarrow ? 1.16 : 1.44;
    const zMid = isNarrow ? 1.14 : 1.32;

    const markHeroDiff = (id, focus = false, tip = false) => {
      blCompareView?.querySelectorAll(`[data-hdiff="${id}"]`).forEach((el) => {
        el.classList.add('is-detected');
        if (focus) el.classList.add('is-focused');
        if (tip) el.classList.add('is-tip-on');
      });
    };
    const clearHeroFocus = () => {
      blCompareView?.querySelectorAll('.bl-cmp-focus-box').forEach((el) => el.classList.remove('is-focused', 'is-tip-on'));
    };

    if (prefersReducedMotion) {
      setHeroViewMode('compare');
      [1, 2, 3].forEach((n) => markHeroDiff(n, n === 2));
      heroCmpAiBtn?.classList.add('is-solid-blue');
      heroAiPopover?.classList.add('is-open');
      if (heroCmpBadge) heroCmpBadge.textContent = t('cmp.found');
      if (heroCmpJump) heroCmpJump.textContent = zh ? '定位差异 (2/3) ↓' : 'Focus (2/3) ↓';
      setReelStep(3);
      return;
    }

    const schedule = (ms, fn) => heroTimers.push(setTimeout(fn, ms));

    // Act 4: Live In-Window `实时对比` -> Clean Scan (3 exact boxes!) -> Click `✦ AI 讲解 · 点红框` -> Click `#2` -> Popover Opens!
    const runBeat3 = (offsetMs) => {
      schedule(offsetMs, () => {
        setReelStep(3);
        applyThumbsReadyInstant();
        applyPickedPairInstant();
        setHeroViewMode('compare');
        resetCompareDiffSpots();
        setCamera(1.0, 550, 220);
        camCursor?.classList.remove('is-visible');
      });

      // Optical scan beam sweeps across both clean unboxed Aurora Studio pages!
      schedule(offsetMs + 260, () => blCompareView?.classList.add('is-scanning'));
      schedule(offsetMs + 760, () => markHeroDiff(1));
      schedule(offsetMs + 1060, () => markHeroDiff(2));
      schedule(offsetMs + 1360, () => {
        markHeroDiff(3);
        if (heroCmpBadge) heroCmpBadge.textContent = t('cmp.found');
        if (heroCmpJump) heroCmpJump.textContent = zh ? '定位差异 (1/3) ↓' : 'Focus (1/3) ↓';
      });

      // Cursor tracks to `✦ AI 讲解 · 点红框` and arms it (Apple Blue)!
      schedule(offsetMs + 1820, () => {
        const ptAi = moveCursorToEl(heroCmpAiBtn, 0.5, 0.55);
        setCamera(zMid, ptAi.x - 40, ptAi.y + 52, 0.64, 0.24);
      });
      schedule(offsetMs + 2520, () => {
        pulseCameraClick();
        heroCmpAiBtn?.classList.add('is-solid-blue');
      });

      // Cursor glides smoothly onto Red Box #2 (Hero banner) -> Both A & B highlight + crimson tooltip -> CLICK!
      schedule(offsetMs + 3020, () => {
        const ptBox2 = moveCursorToEl(heroDiffTarget2, 0.45, 0.52);
        clearHeroFocus();
        markHeroDiff(2, true, true);
        setCamera(1.0, 550, 220);
        if (heroCmpJump) heroCmpJump.textContent = zh ? '定位差异 (2/3) ↓' : 'Focus (2/3) ↓';
      });
      schedule(offsetMs + 3780, () => {
        pulseCameraClick();
        heroDiffTarget2?.classList.remove('is-tip-on');
        heroAiPopover?.classList.add('is-open');
        heroAiPopover?.setAttribute('aria-hidden', 'false');
        fixBanner?.classList.add('is-visible');
      });

      // Gentle close-up zoom framing the popped-open AI Explain card + #2 Hero banner cleanly!
      schedule(offsetMs + 4380, () => {
        setCamera(isNarrow ? 1.08 : 1.18, 490, 225, 0.48, 0.5);
      });

      // Pull back smoothly to 1.0x, hold cleanly, then seamlessly loop back to Act 1!
      schedule(offsetMs + 6350, () => {
        setCamera(1.0, 550, 220);
        camCursor?.classList.remove('is-visible');
      });
      schedule(offsetMs + 7600, () => {
        if (heroVisible) runHeroReel(0);
      });
    };

    // Act 3: Pick `[3] feat/hero-redesign` (B 对比 + glowing blue fiber spine!) -> Click `开启实时对比 →`!
    const runBeat2 = (offsetMs) => {
      schedule(offsetMs, () => {
        setReelStep(2);
        setHeroViewMode('tree');
        applyThumbsReadyInstant();
        const ptCard = moveCursorToEl(btCardLeft, 0.56, 0.42);
        setCamera(zTight, ptCard.x + 30, ptCard.y, 0.46, 0.52);
      });
      schedule(offsetMs + 860, () => {
        pulseCameraClick();
        applyPickedPairInstant();
      });
      schedule(offsetMs + 1620, () => {
        const ptCmp = moveCursorToEl(btDockCompare, 0.52, 0.55);
        setCamera(zMid, ptCmp.x, ptCmp.y - 26, 0.52, 0.68);
      });
      schedule(offsetMs + 2460, () => {
        pulseCameraClick();
        btDockCompare?.classList.add('is-pressed');
        schedule(170, () => btDockCompare?.classList.remove('is-pressed'));
      });
      runBeat3(offsetMs + 2920);
    };

    // Act 2: Zoom In onto `缩略图：关` -> Click -> Zoom Out as real clean Aurora Studio thumbnails expand!
    const runBeat1 = (offsetMs) => {
      schedule(offsetMs, () => {
        setReelStep(1);
        setHeroViewMode('tree');
        setBranchAnalysisOpen('left', false);
        setBranchAnalysisOpen('right', false);
        applyAiAllReadyInstant();
        const ptToggle = moveCursorToEl(btThumbToggle, 0.55, 0.55);
        setCamera(zTight, ptToggle.x + 60, ptToggle.y + 34, 0.38, 0.28);
      });
      schedule(offsetMs + 840, () => {
        pulseCameraClick();
        btThumbToggle?.classList.add('is-on');
        if (btThumbToggle) btThumbToggle.textContent = t('bt.thumbsOn');
        treeStage.classList.add('is-thumbs-on');
        if (btStatusText) btStatusText.textContent = zh ? '正在抓取缩略图 (1/2)…' : 'Capturing thumbnails (1/2)…';
        btCardLeft?.classList.add('is-capturing');
      });
      schedule(offsetMs + 1540, () => {
        setCamera(1.0, 550, 220);
      });
      schedule(offsetMs + 1960, () => {
        btCardLeft?.classList.remove('is-capturing');
        btCardLeft?.classList.add('is-thumb-ready');
        btCardRight?.classList.add('is-capturing');
        if (btStatusText) btStatusText.textContent = zh ? '正在抓取缩略图 (2/2)…' : 'Capturing thumbnails (2/2)…';
      });
      schedule(offsetMs + 2660, () => {
        btCardRight?.classList.remove('is-capturing');
        btCardRight?.classList.add('is-thumb-ready');
        if (btStatusText) btStatusText.textContent = t('bt.statusDone');
      });
      runBeat2(offsetMs + 3480);
    };

    if (startAtBeat === 1) { runBeat1(80); return; }
    if (startAtBeat === 2) { runBeat2(80); return; }
    if (startAtBeat === 3) { runBeat3(80); return; }

    // Act 1: Raw commits -> Click `✦ AI 分析全部分支` -> AI Summaries Populate -> Click `✦ 解读` to unfold BranchAnalysisPanel!
    setReelStep(0);
    moveCursorToEl(btCardLeft, 0.5, 0.45);

    schedule(420, () => {
      const ptAiAll = moveCursorToEl(btAiAllBtn, 0.52, 0.55);
      setCamera(zTight, ptAiAll.x + 16, ptAiAll.y + 42, 0.48, 0.28);
    });

    schedule(1180, () => {
      pulseCameraClick();
      btAiAllBtn?.classList.add('is-on');
      if (btAiAllBtn) btAiAllBtn.textContent = zh ? '↻ AI 分析中 (1/2)…' : '↻ Analyzing (1/2)…';
      if (btStatusText) btStatusText.textContent = zh ? '正在分析全部分支变更…' : 'Analyzing all branches…';
      btCardLeft?.classList.add('is-ai-loading');
    });

    schedule(1820, () => {
      setCamera(1.0, 550, 220);
    });

    schedule(2160, () => {
      applyAiSummaryLeft();
      btCardRight?.classList.add('is-ai-loading');
      if (btAiAllBtn) btAiAllBtn.textContent = zh ? '↻ AI 分析中 (2/2)…' : '↻ Analyzing (2/2)…';
    });

    schedule(2800, () => {
      applyAiSummaryRight();
      btAiAllBtn?.classList.remove('is-on');
      if (btAiAllBtn) btAiAllBtn.textContent = t('bt.aiAll');
      if (btStatusText) btStatusText.textContent = t('bt.statusAiDone');
    });

    // Cursor glides onto `[3] feat/hero-redesign`'s `✦ 解读` button and zooms gently in
    schedule(3320, () => {
      const ptExp = moveCursorToEl(btLeftExplain, 0.52, 0.55);
      setCamera(zMid, ptExp.x - 100, ptExp.y + 48, 0.46, 0.44);
    });

    // Clicks `✦ 解读` -> Unfolds authentic 1:1 BranchAnalysisPanel inside card & toggles button to `收起`!
    schedule(4100, () => {
      pulseCameraClick();
      setBranchAnalysisOpen('left', true);
      if (btStatusText) btStatusText.textContent = t('bt.statusExplainOpen');
      const cardR = getRelRect(btCardLeft, camRig);
      setCamera(isNarrow ? 1.12 : 1.26, cardR.x + cardR.w * 0.52, cardR.y + 92, 0.46, 0.54);
    });

    // Pull back to 1.0x wide view so the visitor sees the whole tree with the unfolded AI panel cleanly above dock!
    schedule(6550, () => {
      setCamera(1.0, 550, 220);
    });

    // Click `收起` cleanly before transitioning to Act 2 (`02 一键抓缩略图`)
    schedule(7550, () => {
      moveCursorToEl(btLeftExplain, 0.52, 0.55);
    });
    schedule(8050, () => {
      pulseCameraClick();
      setBranchAnalysisOpen('left', false);
      if (btStatusText) btStatusText.textContent = t('bt.statusAiDone');
    });

    runBeat1(8580);
  }

  // Interactive manual clicks on `✦ 解读` / `收起` / `直接对比前置版本 →`
  function handleManualBranchExplain(side) {
    clearHeroTimers();
    camCursor?.classList.remove('is-visible');
    setHeroViewMode('tree');
    applyAiAllReadyInstant();
    treeStage?.classList.remove('is-thumbs-on');
    btThumbToggle?.classList.remove('is-on');
    if (btThumbToggle) btThumbToggle.textContent = t('bt.thumbsOff');
    const card = side === 'left' ? btCardLeft : btCardRight;
    const willOpen = !card?.classList.contains('is-analysis-open');
    setBranchAnalysisOpen('left', side === 'left' ? willOpen : false);
    setBranchAnalysisOpen('right', side === 'right' ? willOpen : false);
    if (btStatusText) btStatusText.textContent = willOpen ? t('bt.statusExplainOpen') : t('bt.statusAiDone');
    setReelStep(0);
    setCamera(1.0, 550, 220);
  }

  btLeftExplain?.addEventListener('click', (e) => { e.stopPropagation(); handleManualBranchExplain('left'); });
  btRightExplain?.addEventListener('click', (e) => { e.stopPropagation(); handleManualBranchExplain('right'); });
  document.querySelectorAll('[data-bt-collapse]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      clearHeroTimers();
      setBranchAnalysisOpen(btn.dataset.btCollapse, false);
      if (btStatusText) btStatusText.textContent = t('bt.statusAiDone');
    });
  });
  document.querySelectorAll('[data-bt-jump-compare]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      runHeroReel(3);
    });
  });

  reelBtns.forEach((btn) => btn.addEventListener('click', () => runHeroReel(Number(btn.dataset.reelStep))));

  if (camVp && 'IntersectionObserver' in window) {
    new IntersectionObserver((es) => {
      heroVisible = es[0]?.isIntersecting ?? true;
      if (heroVisible) runHeroReel(0);
      else clearHeroTimers();
    }, { threshold: 0.15 }).observe(camVp);
  }

  // ==================== 3. Section 1: 1:1 Authentic Compare & Annotate Modes ====================
  const COMPARE_MODES = [
    { id: 'curtain', dur: 6000 },
    { id: 'annotate', dur: 6400 },
    { id: 'side', dur: 5400 },
    { id: 'matrix', dur: 5600 },
  ];
  const compareSection = document.getElementById('compare');
  const compareModeList = document.querySelector('.mode-list');
  let compareStepTimers = [];
  let compareAdvanceTimer = null;
  let compareRafId = null;
  let compareVisible = false;
  let compareHovered = false;

  function clearCompareTimers() {
    compareStepTimers.forEach((id) => clearTimeout(id));
    compareStepTimers = [];
    clearTimeout(compareAdvanceTimer);
    if (compareRafId) { cancelAnimationFrame(compareRafId); compareRafId = null; }
  }

  function moveStageCursor(container, cursor, targetEl, rx = 0.55, ry = 0.55) {
    if (!container || !cursor || !targetEl) return;
    const cRect = container.getBoundingClientRect();
    const tRect = targetEl.getBoundingClientRect();
    cursor.style.setProperty('--cx', `${Math.round(tRect.left - cRect.left + tRect.width * rx)}px`);
    cursor.style.setProperty('--cy', `${Math.round(tRect.top - cRect.top + tRect.height * ry)}px`);
    cursor.classList.add('is-visible');
  }

  function clickStageCursor(cursor, fn, timers) {
    if (!cursor) { fn(); return; }
    cursor.classList.add('is-clicking');
    fn();
    timers.push(setTimeout(() => cursor.classList.remove('is-clicking'), 240));
  }

  const easeInOutCubic = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

  function renderCompareStage() {
    clearCompareTimers();
    const host = document.getElementById('compare-stage');
    if (!host) return;
    const zh = state.lang === 'zh';
    const meta = COMPARE_MODES.find((m) => m.id === state.compareMode) || COMPARE_MODES[0];

    if (state.compareMode === 'curtain') {
      host.innerHTML = `
        <div class="stage-swap bl-frame">
          <div class="bl-subbar">
            <div class="bl-subbar-group">
              <span>← ${zh ? '分支树' : 'Tree'}</span>
              <span class="bl-pill-sm">A main</span>
              <span>⇄</span>
              <span class="bl-pill-sm">B feat/midnight-console</span>
            </div>
            <div class="bl-view-tabs">
              <span>${zh ? '并排' : 'Split'}</span>
              <span class="is-on">${zh ? '卷帘' : 'Curtain'}</span>
              <span>${zh ? '差异' : 'Diff'}</span>
              <span>${zh ? '叠图' : 'Onion'}</span>
            </div>
          </div>
          <div class="real-curtain-vp" id="real-curtain-vp">
            <div class="real-curtain-layer">
              <img src="./assets/real/pane-main.jpg" alt="Real BranchLens main preview" />
            </div>
            <div class="real-curtain-layer real-curtain-b">
              <img src="./assets/real/pane-midnight.jpg" alt="Real BranchLens feat/midnight-console preview" />
            </div>
            <div class="real-curtain-divider" aria-hidden="true">
              <div class="real-curtain-knob">↔</div>
            </div>
            <span class="real-curtain-tag left">A · main</span>
            <span class="real-curtain-tag right">B · feat/midnight-console</span>
          </div>
        </div>
      `;
      const vp = document.getElementById('real-curtain-vp');
      let dragging = false;
      let manual = false;
      const setCut = (pct) => vp?.style.setProperty('--cut', `${Math.max(12, Math.min(88, pct))}%`);
      const onMoveX = (x) => {
        if (!vp) return;
        const r = vp.getBoundingClientRect();
        setCut(((x - r.left) / r.width) * 100);
      };
      vp?.addEventListener('pointerdown', (e) => { dragging = true; manual = true; vp.setPointerCapture(e.pointerId); onMoveX(e.clientX); });
      vp?.addEventListener('pointermove', (e) => { if (dragging) onMoveX(e.clientX); });
      vp?.addEventListener('pointerup', () => { dragging = false; });
      vp?.addEventListener('pointercancel', () => { dragging = false; });

      if (!prefersReducedMotion) {
        let startTs = 0;
        const kfs = [
          { dur: 0.6, from: 52, to: 52 },
          { dur: 1.5, from: 52, to: 78 },
          { dur: 0.7, from: 78, to: 78 },
          { dur: 1.7, from: 78, to: 22 },
          { dur: 1.3, from: 22, to: 52 },
        ];
        const total = kfs.reduce((a, k) => a + k.dur, 0);
        const tick = (ts) => {
          if (state.compareMode !== 'curtain') return;
          if (!manual && !compareHovered) {
            if (!startTs) startTs = ts;
            let s = ((ts - startTs) / 1000) % total;
            for (const kf of kfs) {
              if (s <= kf.dur) { setCut(kf.from + (kf.to - kf.from) * easeInOutCubic(s / kf.dur)); break; }
              s -= kf.dur;
            }
          }
          compareRafId = requestAnimationFrame(tick);
        };
        compareRafId = requestAnimationFrame(tick);
      }
      scheduleNextCompare(meta.dur);
      return;
    }

    if (state.compareMode === 'annotate') {
      host.innerHTML = `
        <div class="stage-swap bl-frame" id="real-annotate-frame">
          <div class="stage-cursor" id="compare-cursor" aria-hidden="true">${CURSOR_SVG}</div>
          <div class="bl-subbar">
            <div class="bl-subbar-group">
              <span>← ${zh ? '分支树' : 'Tree'}</span>
              <span class="bl-pill-sm">main → feat/hero-redesign</span>
              <span class="bl-pill-sm is-blue">${zh ? '运行批注 ↻' : 'Run ↻'}</span>
            </div>
            <div class="bl-view-tabs">
              <span class="is-on">${zh ? '红框新版' : 'Red-Box'}</span>
              <span>${zh ? '原版' : 'Base'}</span>
              <span>${zh ? '卷帘' : 'Curtain'}</span>
              <span>${zh ? '手动拉框' : 'Manual'}</span>
            </div>
          </div>
          <div class="real-annotate-body">
            <img class="real-annotate-bg" src="./assets/real/annotate-aurora.jpg" alt="Real BranchLens red-box annotation canvas" />
            <aside class="real-inspector">
              <div class="insp-head">
                <span>::: ${zh ? '批注检查器' : 'Inspector'}</span>
                <span style="font-weight:400;color:var(--bl-faint);font-size:10.5px;">${zh ? '收起' : 'Hide'}</span>
              </div>
              <div class="insp-meta">${zh ? '变动' : 'Diffs'} <strong>03</strong> · ${zh ? '占比' : 'Area'} <strong>9.5%</strong> · 42 ${zh ? '文件' : 'files'}</div>
              <div class="insp-tabs">
                <span class="is-on">${zh ? '批注索引' : 'Annotations'} 3</span>
                <span>${zh ? '源码改动' : 'Files'} 42</span>
              </div>
              <div class="insp-item" data-insp="1">
                <div class="insp-item-title"><span class="insp-check"></span><span>01 ${zh ? '左上角品牌区升级为 Aurora Studio' : 'Brand header upgraded'}</span></div>
              </div>
              <div class="insp-item is-selected" data-insp="2" id="insp-item-2">
                <div class="insp-item-title"><span class="insp-check">✓</span><span style="color:var(--accent);">02 ${zh ? '右上角主按钮升级为「✦ 一键发布」' : 'Primary CTA upgraded to pill'}</span></div>
                <div class="insp-diff-box">
                  <div><strong>${zh ? '原版' : 'Base'}</strong> ${zh ? '深色静态按钮「创建发布」' : 'Dark static button'}</div>
                  <div><strong style="color:var(--accent);">${zh ? '新版' : 'New'}</strong> ${zh ? '蓝紫渐变胶囊与柔光投影' : 'Blue pill with specular lift'}</div>
                </div>
                <div class="insp-file-link">Dashboard.tsx → ActionBar.tsx →</div>
              </div>
              <div class="insp-item" data-insp="3">
                <div class="insp-item-title"><span class="insp-check"></span><span>03 ${zh ? '中部 Hero 视觉层次与回归看板' : 'Hero hierarchy & metrics'}</span></div>
              </div>
              <button type="button" class="insp-cta" id="insp-send-codex">${zh ? '✦ 交给 Codex（当前 #02）' : '✦ Send to Codex (#02)'}</button>
            </aside>
          </div>
        </div>
      `;
      const frame = document.getElementById('real-annotate-frame');
      const item2 = document.getElementById('insp-item-2');
      const sendBtn = document.getElementById('insp-send-codex');
      const cursor = document.getElementById('compare-cursor');
      sendBtn?.addEventListener('click', () => showToast(zh ? '演示：已派发 #02 给 Codex' : 'Demo: dispatched #02 to Codex'));

      if (!prefersReducedMotion) {
        compareStepTimers.push(setTimeout(() => moveStageCursor(frame, cursor, item2, 0.45, 0.25), 550));
        compareStepTimers.push(setTimeout(() => clickStageCursor(cursor, () => item2?.classList.add('is-selected'), compareStepTimers), 1250));
        compareStepTimers.push(setTimeout(() => moveStageCursor(frame, cursor, sendBtn, 0.52, 0.55), 2450));
        compareStepTimers.push(setTimeout(() => clickStageCursor(cursor, () => {
          sendBtn?.classList.add('is-dispatched');
          if (sendBtn) sendBtn.textContent = zh ? '✓ 已派发 Codex 任务 (#02)' : '✓ Dispatched to Codex (#02)';
        }, compareStepTimers), 3250));
        compareStepTimers.push(setTimeout(() => cursor?.classList.remove('is-visible'), 5000));
      }
      scheduleNextCompare(meta.dur);
      return;
    }

    if (state.compareMode === 'matrix') {
      host.innerHTML = `
        <div class="stage-swap bl-frame" id="real-matrix-frame">
          <div class="stage-cursor" id="compare-cursor" aria-hidden="true">${CURSOR_SVG}</div>
          <div class="bl-subbar">
            <div class="bl-subbar-group">
              <span class="bl-pill-sm">A main</span>
              <span class="bl-pill-sm is-blue">⊞ ${zh ? '响应式矩阵' : 'Responsive Matrix'}</span>
            </div>
            <span class="mono" id="matrix-vp-label" style="color:var(--accent);font-weight:600;">1440px · Desktop</span>
          </div>
          <div class="real-matrix-stage">
            <div class="real-matrix-device" id="real-matrix-device" data-vp="desktop">
              <img src="./assets/real/pane-main.jpg" alt="Real responsive viewport preview" />
            </div>
          </div>
          <div class="bl-vp-bar">
            <span>${zh ? '路由 / · 自适应宽度' : 'Route / · Fluid width'}</span>
            <div class="bl-vp-btns">
              <span>${zh ? '视口' : 'VP'}</span>
              <span class="bl-vp-btn is-active" data-vp-pill="desktop">1440</span>
              <span class="bl-vp-btn" data-vp-pill="tablet">768</span>
              <span class="bl-vp-btn" data-vp-pill="mobile">375</span>
            </div>
          </div>
        </div>
      `;
      const frame = document.getElementById('real-matrix-frame');
      const device = document.getElementById('real-matrix-device');
      const vpLabel = document.getElementById('matrix-vp-label');
      const cursor = document.getElementById('compare-cursor');
      const setVp = (vp, txt) => {
        if (device) device.dataset.vp = vp;
        if (vpLabel) vpLabel.textContent = txt;
        frame?.querySelectorAll('[data-vp-pill]').forEach((p) => p.classList.toggle('is-active', p.dataset.vpPill === vp));
      };
      if (!prefersReducedMotion) {
        const tp = frame?.querySelector('[data-vp-pill="tablet"]');
        const mp = frame?.querySelector('[data-vp-pill="mobile"]');
        const dp = frame?.querySelector('[data-vp-pill="desktop"]');
        compareStepTimers.push(setTimeout(() => moveStageCursor(frame, cursor, tp, 0.5, 0.5), 850));
        compareStepTimers.push(setTimeout(() => clickStageCursor(cursor, () => setVp('tablet', '768px · Tablet'), compareStepTimers), 1500));
        compareStepTimers.push(setTimeout(() => moveStageCursor(frame, cursor, mp, 0.5, 0.5), 2700));
        compareStepTimers.push(setTimeout(() => clickStageCursor(cursor, () => setVp('mobile', zh ? '375px · 手机窄屏' : '375px · Mobile'), compareStepTimers), 3350));
        compareStepTimers.push(setTimeout(() => moveStageCursor(frame, cursor, dp, 0.5, 0.5), 4650));
      }
      scheduleNextCompare(meta.dur);
      return;
    }

    // Mode 3: 1:1 Real Split Side-by-Side Synced Scroll (req-034)
    host.innerHTML = `
      <div class="stage-swap bl-frame">
        <div class="bl-subbar">
          <div class="bl-subbar-group">
            <span class="bl-pill-sm is-red">✦ ${zh ? '发现 12 处页面差异' : '12 diffs found'}</span>
            <span class="bl-pill-sm">${zh ? '定位差异 (1/12) ↓' : 'Focus (1/12) ↓'}</span>
          </div>
          <div class="bl-subbar-group">
            <span class="bl-pill-sm is-blue">${zh ? '同步联动: 开' : 'Sync Scroll: On'}</span>
          </div>
        </div>
        <div class="real-split-grid">
          <div class="bl-pane-card">
            <div class="bl-pane-head"><span>A feat/midnight-console</span><small>${t('compare.openExt')}</small></div>
            <div class="real-scroll-vp">
              <div class="sync-scrollbar" aria-hidden="true"></div>
              <img class="real-scroll-img" src="./assets/real/pane-midnight.jpg" alt="Real midnight branch scroll sync" />
            </div>
          </div>
          <div class="bl-pane-card">
            <div class="bl-pane-head"><span>B main</span><small>${t('compare.openExt')}</small></div>
            <div class="real-scroll-vp">
              <div class="sync-scrollbar" aria-hidden="true"></div>
              <img class="real-scroll-img" src="./assets/real/pane-main.jpg" alt="Real main branch scroll sync" />
            </div>
          </div>
        </div>
      </div>
    `;
    scheduleNextCompare(meta.dur);
  }

  function scheduleNextCompare(durMs) {
    clearTimeout(compareAdvanceTimer);
    if (prefersReducedMotion || !compareVisible || compareHovered) {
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
      selectCompareMode(COMPARE_MODES[(idx + 1) % COMPARE_MODES.length].id);
    }, durMs);
  }

  function selectCompareMode(mode) {
    state.compareMode = mode;
    document.querySelectorAll('[data-compare-mode]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.compareMode === mode)));
    renderCompareStage();
  }

  document.querySelectorAll('[data-compare-mode]').forEach((btn) => {
    btn.addEventListener('click', () => { compareHovered = false; selectCompareMode(btn.dataset.compareMode); });
  });
  const compareStageEl = document.getElementById('compare-stage');
  compareStageEl?.addEventListener('pointerenter', () => { compareHovered = true; clearTimeout(compareAdvanceTimer); compareModeList?.classList.remove('is-autoplaying'); });
  compareStageEl?.addEventListener('pointerleave', () => { compareHovered = false; if (compareVisible) scheduleNextCompare((COMPARE_MODES.find((m) => m.id === state.compareMode) || COMPARE_MODES[0]).dur); });
  if (compareSection && 'IntersectionObserver' in window) {
    new IntersectionObserver((es) => {
      const vis = es[0]?.isIntersecting ?? false;
      if (vis && !compareVisible) { compareVisible = true; renderCompareStage(); }
      else if (!vis) { compareVisible = false; clearCompareTimers(); compareModeList?.classList.remove('is-autoplaying'); }
    }, { threshold: 0.2 }).observe(compareSection);
  }

  // ==================== 4. Section 2: 1:1 Authentic Red-Box AI Explain ====================
  const explainSlider = document.getElementById('explain-slider');
  const explainSection = document.getElementById('explain');
  const explainStage = document.getElementById('explain-stage');
  const explainCursor = document.getElementById('explain-cursor');
  let explainVisible = false;
  let explainPaused = false;
  let explainTimers = [];
  let explainResumeTimer = null;

  function setExplainIndex(idx) {
    state.explainIdx = Math.max(0, Math.min(2, Number(idx)));
    if (explainSlider) {
      explainSlider.value = String(state.explainIdx);
      explainSlider.style.setProperty('--pct', `${(state.explainIdx / 2) * 100}%`);
    }
    document.querySelectorAll('[data-explain-idx]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.explainIdx) === state.explainIdx)));
    document.querySelectorAll('[data-hotspot]').forEach((h) => h.classList.toggle('is-active', Number(h.dataset.hotspot) === state.explainIdx));
    renderExplainPopover();
  }

  function renderExplainPopover() {
    const box = document.getElementById('explain-popover');
    if (!box) return;
    const zh = state.lang === 'zh';
    const item = EXPLAIN_DATA[state.lang][state.explainIdx];
    box.innerHTML = `
      <div class="stage-swap">
        <div class="rep-head">
          <span class="rep-num">${item.num}</span>
          <span class="rep-kind">${item.kind}</span>
          <span class="rep-title">${item.title}</span>
        </div>
        <div class="rep-meta-row">
          <span>A main ↔ B feat/forest-editorial</span>
          <span class="rep-local-pill">${zh ? '本地即时对比' : 'Local live diff'}</span>
        </div>
        <div class="rep-summary-callout">${item.summary}</div>
        <div class="rep-ab-grid">
          <div class="rep-ab-card">
            <div class="rep-ab-label">${zh ? '原版 A' : 'Base A'}</div>
            <p class="rep-ab-text">${item.descA}</p>
            <div class="rep-swatches">${item.swA.map((s) => `<span class="rep-swatch"><span class="rep-dot" style="background:${s.c};"></span>${s.l}</span>`).join('')}</div>
          </div>
          <div class="rep-ab-card is-b">
            <div class="rep-ab-label">${zh ? '对比版 B' : 'Branch B'}</div>
            <p class="rep-ab-text">${item.descB}</p>
            <div class="rep-swatches">${item.swB.map((s) => `<span class="rep-swatch"><span class="rep-dot" style="background:${s.c};"></span>${s.l}</span>`).join('')}</div>
          </div>
        </div>
        <ul class="rep-bullets">
          ${item.bullets.map((b) => `<li>${b}</li>`).join('')}
        </ul>
        <div class="rep-foot">
          <span class="rep-foot-btn">${zh ? '< 上一处' : '< Prev'}</span>
          <span class="mono" style="color:var(--bl-faint);">${item.pager}</span>
          <span class="rep-foot-btn">${zh ? '下一处 >' : 'Next >'}</span>
          <span class="rep-foot-btn is-blue">${zh ? '</> 看代码差异' : '</> Code Diff'}</span>
        </div>
      </div>
    `;
  }

  function clearExplainTimers() { explainTimers.forEach((id) => clearTimeout(id)); explainTimers = []; }
  function hideExplainCursor() { explainCursor?.classList.remove('is-visible', 'is-clicking'); }

  function runExplainStep(nextIdx) {
    clearExplainTimers();
    if (prefersReducedMotion || !explainVisible || explainPaused) { hideExplainCursor(); return; }
    const target = explainStage?.querySelector(`[data-hotspot="${nextIdx}"]`);
    if (target) moveStageCursor(explainStage, explainCursor, target, 0.55, 0.55);
    explainTimers.push(setTimeout(() => {
      if (explainPaused || !explainVisible) return;
      explainCursor?.classList.add('is-clicking');
      setExplainIndex(nextIdx);
    }, 660));
    explainTimers.push(setTimeout(() => explainCursor?.classList.remove('is-clicking'), 840));
    explainTimers.push(setTimeout(() => runExplainStep((nextIdx + 1) % 3), 3600));
  }

  function pauseExplain(ms = 5000) {
    explainPaused = true; clearExplainTimers(); hideExplainCursor(); clearTimeout(explainResumeTimer);
    if (!prefersReducedMotion && ms > 0) {
      explainResumeTimer = setTimeout(() => { explainPaused = false; if (explainVisible) runExplainStep((state.explainIdx + 1) % 3); }, ms);
    }
  }

  explainSlider?.addEventListener('input', () => { pauseExplain(5500); setExplainIndex(explainSlider.value); });
  document.querySelectorAll('[data-explain-idx]').forEach((b) => b.addEventListener('click', () => { pauseExplain(5500); setExplainIndex(b.dataset.explainIdx); }));
  document.querySelectorAll('[data-hotspot]').forEach((h) => {
    h.addEventListener('mouseenter', () => { pauseExplain(0); setExplainIndex(h.dataset.hotspot); });
    h.addEventListener('click', () => { pauseExplain(5500); setExplainIndex(h.dataset.hotspot); });
  });
  explainSection?.addEventListener('pointerenter', () => { explainPaused = true; clearExplainTimers(); hideExplainCursor(); });
  explainSection?.addEventListener('pointerleave', () => { clearTimeout(explainResumeTimer); explainResumeTimer = setTimeout(() => { explainPaused = false; if (explainVisible) runExplainStep((state.explainIdx + 1) % 3); }, 2400); });
  if (explainSection && 'IntersectionObserver' in window) {
    new IntersectionObserver((es) => {
      explainVisible = es[0]?.isIntersecting ?? false;
      if (explainVisible && !explainPaused) runExplainStep((state.explainIdx + 1) % 3);
      else { clearExplainTimers(); hideExplainCursor(); }
    }, { threshold: 0.22 }).observe(explainSection);
  }

  // ==================== 5. Section 3: 1:1 Authentic Chronicle Showcase ====================
  const SHOWCASE_TABS = [
    { id: 'recap', dur: 6000 },
    { id: 'scan', dur: 5800 },
    { id: 'canvas', dur: 5800 },
  ];
  const chronicleSection = document.getElementById('chronicle');
  const showcaseTabsEl = document.querySelector('.showcase-tabs');
  let showcaseStepTimers = [];
  let showcaseAdvanceTimer = null;
  let showcaseVisible = false;
  let showcaseHovered = false;

  function clearShowcaseTimers() {
    showcaseStepTimers.forEach((id) => clearTimeout(id));
    showcaseStepTimers = [];
    clearTimeout(showcaseAdvanceTimer);
  }

  function renderShowcaseStage() {
    clearShowcaseTimers();
    const stage = document.getElementById('showcase-stage');
    if (!stage) return;
    const zh = state.lang === 'zh';
    const meta = SHOWCASE_TABS.find((x) => x.id === state.showcaseTab) || SHOWCASE_TABS[0];

    if (state.showcaseTab === 'scan') {
      stage.innerHTML = `
        <div class="stage-swap bl-frame" id="scan-stage-card">
          <div class="stage-cursor" id="showcase-cursor" aria-hidden="true">${CURSOR_SVG}</div>
          <div class="bl-subbar">
            <div class="bl-subbar-group">
              <span class="bl-pill-sm is-red" id="scan-badge">${zh ? '↻ 正在扫描双边页面差异…' : '↻ Scanning both pages…'}</span>
              <span class="bl-pill-sm is-blue" id="scan-jump-btn">${zh ? '定位差异 ↓' : 'Next diff ↓'}</span>
            </div>
            <span class="mono" style="color:var(--bl-faint);">A main ⇄ B feat/hero-redesign</span>
          </div>
          <div style="position:relative;">
            <div class="scan-beam" aria-hidden="true"></div>
            <div class="real-split-grid" style="height:316px;">
              <div class="bl-pane-card">
                <div class="bl-pane-head"><span>A main</span><small>${t('compare.openExt')}</small></div>
                <div class="bl-cmp-pane-body">
                  <div class="bl-cmp-img-stage">
                    <img src="./assets/real/clean-main.jpg" alt="Clean Aurora Studio Branch A scan" />
                    <div class="bl-cmp-focus-box" data-scan-spot="1" style="top:2.0%;left:88.0%;width:10.8%;height:6.2%;"><span class="bl-cmp-num">1</span></div>
                    <div class="bl-cmp-focus-box" data-scan-spot="2" style="top:10.2%;left:17.0%;width:81.8%;height:16.4%;"><span class="bl-cmp-num">2</span></div>
                    <div class="bl-cmp-focus-box" data-scan-spot="3" style="top:28.0%;left:17.0%;width:81.8%;height:16.0%;"><span class="bl-cmp-num">3</span></div>
                  </div>
                </div>
              </div>
              <div class="bl-pane-card">
                <div class="bl-pane-head"><span>B feat/hero-redesign</span><small>${t('compare.openExt')}</small></div>
                <div class="bl-cmp-pane-body">
                  <div class="bl-cmp-img-stage">
                    <img src="./assets/real/clean-hero.jpg" alt="Clean Aurora Studio Branch B scan" />
                    <div class="bl-cmp-focus-box" data-scan-spot="1" style="top:2.0%;left:88.0%;width:10.8%;height:6.2%;"><span class="bl-cmp-num">1</span></div>
                    <div class="bl-cmp-focus-box" data-scan-spot="2" style="top:10.2%;left:17.0%;width:81.8%;height:16.4%;"><span class="bl-cmp-num">2</span></div>
                    <div class="bl-cmp-focus-box" data-scan-spot="3" style="top:28.0%;left:17.0%;width:81.8%;height:16.0%;"><span class="bl-cmp-num">3</span></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      `;
      const card = document.getElementById('scan-stage-card');
      const badge = document.getElementById('scan-badge');
      const jumpBtn = document.getElementById('scan-jump-btn');
      const cursor = document.getElementById('showcase-cursor');
      const mark = (n, focus = false) => card?.querySelectorAll(`[data-scan-spot="${n}"]`).forEach((el) => { el.classList.add('is-detected'); if (focus) el.classList.add('is-focused'); });
      const clearF = () => card?.querySelectorAll('.bl-cmp-focus-box.is-focused').forEach((el) => el.classList.remove('is-focused'));

      if (prefersReducedMotion) {
        [1, 2, 3].forEach((n) => mark(n, n === 2));
        if (badge) badge.textContent = zh ? '✦ 发现 3 处页面差异' : '✦ Found 3 visual diffs';
      } else {
        showcaseStepTimers.push(setTimeout(() => card?.classList.add('is-scanning'), 180));
        showcaseStepTimers.push(setTimeout(() => mark(1), 950));
        showcaseStepTimers.push(setTimeout(() => mark(2), 1300));
        showcaseStepTimers.push(setTimeout(() => {
          mark(3);
          if (badge) badge.textContent = zh ? '✦ 发现 3 处页面差异' : '✦ Found 3 visual diffs';
          if (jumpBtn) jumpBtn.textContent = zh ? '定位差异 (1/3) ↓' : 'Focus (1/3) ↓';
        }, 1650));
        showcaseStepTimers.push(setTimeout(() => moveStageCursor(card, cursor, jumpBtn, 0.5, 0.6), 2150));
        showcaseStepTimers.push(setTimeout(() => clickStageCursor(cursor, () => { clearF(); mark(2, true); if (jumpBtn) jumpBtn.textContent = zh ? '定位差异 (2/3) ↓' : 'Focus (2/3) ↓'; }, showcaseStepTimers), 2800));
        showcaseStepTimers.push(setTimeout(() => clickStageCursor(cursor, () => { clearF(); mark(3, true); if (jumpBtn) jumpBtn.textContent = zh ? '定位差异 (3/3) ↓' : 'Focus (3/3) ↓'; }, showcaseStepTimers), 4100));
      }
      scheduleNextShowcase(meta.dur);
      return;
    }

    if (state.showcaseTab === 'canvas') {
      stage.innerHTML = `
        <div class="stage-swap bl-frame" id="swimlane-demo">
          <div class="bl-subbar">
            <div class="bl-subbar-group">
              <strong class="mono" style="color:var(--bl-ink);">HORIZON-DEMO · PROJECT CHRONICLE</strong>
              <span class="bl-pill-sm is-blue">${zh ? '按分支' : 'By branch'}</span>
              <span class="bl-pill-sm">${zh ? '泳道' : 'Swimlane'}</span>
            </div>
            <span class="mono" id="swimlane-status" style="color:var(--accent);">${zh ? '回放历史分支…' : 'Replaying branch history…'}</span>
          </div>
          <div class="bl-chron-canvas">
            <div class="swimlane-row">
              <span class="swimlane-rail-pill"><span style="color:var(--accent);">●</span> ${zh ? '主干 · main' : 'Trunk · main'}</span>
              <div class="swim-node" data-swim="0"><strong>#11 ${zh ? '初始化发布台' : 'Init console'}</strong><div class="mono" style="color:var(--bl-faint);margin-top:4px;">1a54109 · 11/27</div></div>
              <div class="swim-node" data-swim="1"><strong>#12 ${zh ? '浅蓝视觉体系' : 'Glacier tokens'}</strong><div class="mono" style="color:var(--bl-faint);margin-top:4px;">d2df862 · 11/28</div></div>
              <div class="swim-node" data-swim="4"><strong>#15 ${zh ? '合入深森绿 v1.0' : 'Merge forest v1.0'}</strong><div class="mono" style="color:var(--ok-green);margin-top:4px;">✓ 5fad278 · 11/29</div></div>
            </div>
            <div class="swimlane-row">
              <span class="swimlane-rail-pill" style="color:var(--accent);">● ${zh ? '迭代轨 01' : 'Lane 01'}</span>
              <div></div>
              <div class="swim-node" data-swim="2"><strong>#13 ${zh ? '还原已删 feat/forest' : 'Restored feat/forest'}</strong><div class="mono" style="color:var(--bl-faint);margin-top:4px;">2c1f771 · --no-ff</div></div>
              <div class="swim-node" data-swim="3"><strong>#14 ${zh ? '精准对比对保留' : 'Diff pair intact'}</strong><div class="mono" style="color:var(--accent);margin-top:4px;">${zh ? '分支已删 · 完整可查' : 'Deleted · restorable'}</div></div>
            </div>
            <div class="bl-chron-legend">
              <div class="bl-legend-pill"><span>─ ${zh ? '主干演进' : 'Trunk'}</span><span>─ ${zh ? '分支分叉' : 'Fork'}</span><span style="color:var(--accent);">--- ${zh ? '合入回流' : 'Merge'}</span></div>
              <div class="bl-legend-pill mono">- 100% + | ${zh ? '适配全部' : 'Fit'}</div>
            </div>
          </div>
        </div>
      `;
      const demo = document.getElementById('swimlane-demo');
      const status = document.getElementById('swimlane-status');
      const nodes = [0, 1, 2, 3, 4].map((i) => demo?.querySelector(`[data-swim="${i}"]`));
      if (prefersReducedMotion) {
        nodes.forEach((n, i) => { n?.classList.add('is-lit'); if (i === 4) n?.classList.add('is-merged'); });
      } else {
        [
          { at: 250, i: 0, msg: zh ? '主干推进 #11' : 'Trunk #11' },
          { at: 1000, i: 1, msg: zh ? '主干推进 #12' : 'Trunk #12' },
          { at: 1850, i: 2, msg: zh ? '还原已删分支 feat/forest' : 'Restored feat/forest' },
          { at: 2700, i: 3, msg: zh ? '保留精确对比对 #14' : 'Diff pair #14 ready' },
          { at: 3600, i: 4, msg: zh ? '✓ 合入回流主干' : '✓ Merged to main', merged: true },
        ].forEach((s) => showcaseStepTimers.push(setTimeout(() => {
          nodes[s.i]?.classList.add('is-lit');
          if (s.merged) nodes[s.i]?.classList.add('is-merged');
          if (status) status.textContent = s.msg;
        }, s.at)));
      }
      scheduleNextShowcase(meta.dur);
      return;
    }

    // Tab 1: 1:1 Authentic Chronicle Day Column + Daily Summary Toggle (matches req-036!)
    stage.innerHTML = `
      <div class="stage-swap bl-frame" id="recap-demo-stage" style="position:relative;">
        <div class="stage-cursor" id="recap-cursor" aria-hidden="true">${CURSOR_SVG}</div>
        <div class="bl-subbar">
          <div class="bl-subbar-group">
            <strong class="mono" style="color:var(--bl-ink);">HORIZON-DEMO · PROJECT CHRONICLE</strong>
            <span class="bl-pill-sm">${zh ? 'Git 拓扑' : 'Git'}</span>
            <span class="bl-pill-sm is-blue">${zh ? '按对话需求' : 'By prompt'}</span>
            <span class="bl-pill-sm">${zh ? '泳道' : 'Swimlane'}</span>
          </div>
          <div class="bl-subbar-group">
            <button type="button" class="bl-pill-sm ${state.recapVisible ? 'is-solid-blue' : ''}" id="demo-recap-toggle" aria-pressed="${state.recapVisible}" style="cursor:pointer;">
              ✦ ${zh ? '阶段总结' : 'Daily Recap'}
            </button>
          </div>
        </div>
        <div class="bl-chron-canvas">
          <div class="bl-chron-day-col">
            <div class="bl-chron-day-head">
              <span><span class="bl-chron-day-num">05</span> 2026-11-29</span>
              <span style="font-weight:400;color:var(--bl-faint);">${zh ? '3 节点' : '3 nodes'}</span>
            </div>
            <div class="bl-daily-recap" id="demo-recap-box" ${state.recapVisible ? '' : 'hidden'}>
              ✦ ${zh
                ? '这一天的活儿主要在页面这边，忙的是「把对比顶栏居中不乱跳」、「点中红框让 AI 自己交代区别」和「把原话需求放到主标题」。'
                : 'Mostly UI polish today: centered the compare toolbar, added click-to-explain red diff boxes, and promoted your original prompts to card titles.'}
            </div>
            <div class="bl-chron-cards">
              <article class="bl-chron-card">
                <div class="bl-chron-card-top"><span>#14 · ${zh ? '对话原话' : 'Prompt'}</span><span class="bl-chron-status"><span class="bl-chron-new">${zh ? '最新' : 'New'}</span><span class="bl-chron-doing">● ${zh ? '进行中' : 'Active'}</span></span></div>
                <div class="bl-chron-title">${zh ? '“把原话放主标题，每天下面给一段人话总结。”' : '"Use my original prompt as card title with a daily recap."'}</div>
                <div class="bl-chron-branch">main · 22c189a · 2 ${zh ? '提交' : 'commits'}</div>
                <div class="bl-chron-sub">${zh ? '改动 · 主副标题分离与可一键隐藏的每日复盘' : 'Edit · Split prompt title & toggleable daily recap'}</div>
                <div class="bl-chron-foot"><span>${zh ? '前端 · 13 文件' : 'UI · 13 files'}</span><span>11/29</span></div>
              </article>
              <article class="bl-chron-card">
                <div class="bl-chron-card-top"><span>#13 · ${zh ? '对话原话' : 'Prompt'}</span><span class="bl-chron-doing">● ${zh ? '已合入' : 'Merged'}</span></div>
                <div class="bl-chron-title">${zh ? '“给红框加个 AI 讲解按钮，点一下说清楚哪儿变了。”' : '"Add an AI Explain button to explain each red diff box."'}</div>
                <div class="bl-chron-branch">feat/ai-explain · 19b785f · 2 ${zh ? '提交' : 'commits'}</div>
                <div class="bl-chron-sub">${zh ? '改动 · 双侧悬停同步与带色块讲解浮窗' : 'Edit · Sync hover & swatch explain popover'}</div>
                <div class="bl-chron-foot"><span>${zh ? '前端 · 9 文件' : 'UI · 9 files'}</span><span>11/29</span></div>
              </article>
              <article class="bl-chron-card">
                <div class="bl-chron-card-top"><span>#12 · ${zh ? '对话原话' : 'Prompt'}</span><span class="bl-chron-doing">● ${zh ? '已合入' : 'Merged'}</span></div>
                <div class="bl-chron-title">${zh ? '“并排对比按钮怎么跑最左边了，不应该在正中间吗？”' : '"Center the compare mode switcher toolbar."'}</div>
                <div class="bl-chron-branch">main · e8ed8bd · 1 ${zh ? '提交' : 'commit'}</div>
                <div class="bl-chron-sub">${zh ? '改动 · 三列网格居中，切叠图零位移' : 'Edit · 3-column toolbar centering, zero shift'}</div>
                <div class="bl-chron-foot"><span>${zh ? '前端 · 4 文件' : 'UI · 4 files'}</span><span>11/29</span></div>
              </article>
            </div>
          </div>
          <div class="bl-chron-legend">
            <div class="bl-legend-pill"><span>─ ${zh ? '主干演进' : 'Trunk'}</span><span>─ ${zh ? '分支分叉' : 'Fork'}</span><span style="color:var(--accent);">--- ${zh ? '合入回流' : 'Merge'}</span></div>
            <div class="bl-legend-pill mono">- 100% + | ${zh ? '适配全部' : 'Fit'} | ${zh ? '定位当前' : 'Current'}</div>
          </div>
        </div>
      </div>
    `;
    const root = document.getElementById('recap-demo-stage');
    const toggle = document.getElementById('demo-recap-toggle');
    const box = document.getElementById('demo-recap-box');
    const cursor = document.getElementById('recap-cursor');
    const applyVis = (v) => {
      state.recapVisible = v;
      if (box) box.hidden = !v;
      if (toggle) {
        toggle.setAttribute('aria-pressed', String(v));
        toggle.classList.toggle('is-solid-blue', v);
      }
    };
    toggle?.addEventListener('click', () => { clearShowcaseTimers(); applyVis(!state.recapVisible); });
    if (!prefersReducedMotion && !showcaseHovered) {
      showcaseStepTimers.push(setTimeout(() => moveStageCursor(root, cursor, toggle, 0.55, 0.58), 1400));
      showcaseStepTimers.push(setTimeout(() => clickStageCursor(cursor, () => applyVis(false), showcaseStepTimers), 2200));
      showcaseStepTimers.push(setTimeout(() => clickStageCursor(cursor, () => applyVis(true), showcaseStepTimers), 3750));
      showcaseStepTimers.push(setTimeout(() => cursor?.classList.remove('is-visible'), 4600));
    }
    scheduleNextShowcase(meta.dur);
  }

  function scheduleNextShowcase(durMs) {
    clearTimeout(showcaseAdvanceTimer);
    if (prefersReducedMotion || !showcaseVisible || showcaseHovered) {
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
      const idx = SHOWCASE_TABS.findIndex((x) => x.id === state.showcaseTab);
      selectShowcaseTab(SHOWCASE_TABS[(idx + 1) % SHOWCASE_TABS.length].id);
    }, durMs);
  }

  function selectShowcaseTab(id) {
    state.showcaseTab = id;
    document.querySelectorAll('[data-showcase]').forEach((el) => el.setAttribute('aria-selected', String(el.dataset.showcase === id)));
    renderShowcaseStage();
  }

  document.querySelectorAll('[data-showcase]').forEach((tab) => tab.addEventListener('click', () => { showcaseHovered = false; selectShowcaseTab(tab.dataset.showcase); }));
  const showcaseStageEl = document.getElementById('showcase-stage');
  showcaseStageEl?.addEventListener('pointerenter', () => { showcaseHovered = true; clearTimeout(showcaseAdvanceTimer); showcaseTabsEl?.classList.remove('is-autoplaying'); });
  showcaseStageEl?.addEventListener('pointerleave', () => { showcaseHovered = false; if (showcaseVisible) scheduleNextShowcase((SHOWCASE_TABS.find((x) => x.id === state.showcaseTab) || SHOWCASE_TABS[0]).dur); });
  if (chronicleSection && 'IntersectionObserver' in window) {
    new IntersectionObserver((es) => {
      const vis = es[0]?.isIntersecting ?? false;
      if (vis && !showcaseVisible) { showcaseVisible = true; renderShowcaseStage(); }
      else if (!vis) { showcaseVisible = false; clearShowcaseTimers(); showcaseTabsEl?.classList.remove('is-autoplaying'); }
    }, { threshold: 0.2 }).observe(chronicleSection);
  }

  // ==================== 6. Marquee, Install, Lang & Reveals ====================
  function renderMarquee() {
    const [r1, r2] = MARQUEE_ITEMS[state.lang];
    const r = (list) => [...list, ...list].map((x) => `<span class="marquee-item">${x}</span>`).join('');
    const row1 = document.getElementById('marquee-row-1');
    const row2 = document.getElementById('marquee-row-2');
    if (row1) row1.innerHTML = r(r1);
    if (row2) row2.innerHTML = r(r2);
  }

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
      document.querySelectorAll('[data-install]').forEach((el) => el.setAttribute('aria-selected', String(el === tab)));
      renderInstallBox();
    });
  });

  document.getElementById('hero-copy-btn')?.addEventListener('click', (e) => copyText(e.currentTarget.dataset.copy || 'npx branch-lens'));
  document.getElementById('install-copy-btn')?.addEventListener('click', () => copyText(INSTALL_DATA[state.lang][state.installTab].cmd));

  function applyLanguage() {
    document.documentElement.lang = state.lang === 'en' ? 'en' : 'zh-CN';
    document.title = t('pageTitle');
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.getAttribute('data-i18n');
      if (k) el.textContent = t(k);
    });
    document.querySelectorAll('.lang-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === state.lang)));
    renderCompareStage();
    renderExplainPopover();
    renderShowcaseStage();
    renderMarquee();
    renderInstallBox();
    requestAnimationFrame(() => {
      setActiveNav(state.activeNav);
      runHeroReel(0);
    });
  }

  document.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.lang = btn.dataset.lang;
      try { localStorage.setItem('branchlens_optic_lang', state.lang); } catch {}
      applyLanguage();
    });
  });

  const reveals = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window && !prefersReducedMotion) {
    const io = new IntersectionObserver((es) => {
      for (const e of es) { if (e.isIntersecting) { e.target.classList.add('is-visible'); io.unobserve(e.target); } }
    }, { threshold: 0.1 });
    reveals.forEach((el) => io.observe(el));
  } else {
    reveals.forEach((el) => el.classList.add('is-visible'));
  }

  /* ==========================================================================
     Temporary Brand Logo Switcher (02 Twin-Lens Overlap vs 03 Swiss Prism Split)
     Supports click toggle, ?logo=02 / ?logo=03 URL param, localStorage & Favicon
     ========================================================================== */
  const LOGO_PREVIEW_KEY = 'branchlens_logo_preview_v1';

  function buildBrandLogoSvg(variant, clipUid) {
    if (variant === '03') {
      return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 64 64" fill="none">' +
        '<path d="M7 57V24L24 7H38V21L21 38V57H7Z" fill="#121722"/>' +
        '<path d="M26 48V38L57 7V31L40 48H26Z" fill="#0071E3"/>' +
        '</svg>'
      );
    }
    const cid = `bl-logo02-${clipUid}`;
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 64 64" fill="none">' +
      `<defs><clipPath id="${cid}"><circle cx="23" cy="37.5" r="18.5"/></clipPath></defs>` +
      '<circle cx="23" cy="37.5" r="18.5" fill="#121722"/>' +
      '<circle cx="41" cy="26.5" r="18.5" fill="#0071E3"/>' +
      `<circle cx="41" cy="26.5" r="18.5" fill="#7EC6FF" clip-path="url(#${cid})"/>` +
      '</svg>'
    );
  }

  function resolveInitialLogoVariant() {
    try {
      const params = new URLSearchParams(window.location.search);
      const q = params.get('logo');
      if (q === '02' || q === '03') return { variant: q, fromQuery: true };
    } catch {}
    try {
      const saved = localStorage.getItem(LOGO_PREVIEW_KEY);
      if (saved === '02' || saved === '03') return { variant: saved, fromQuery: false };
    } catch {}
    return { variant: '02', fromQuery: false };
  }

  function applyBrandLogo(rawVariant, opts = {}) {
    const variant = rawVariant === '03' ? '03' : '02';
    document.documentElement.dataset.logoVariant = variant;

    document.querySelectorAll('.brand-mark[data-brand-logo]').forEach((slot, idx) => {
      const uid = slot.getAttribute('data-brand-logo') || String(idx);
      slot.innerHTML = buildBrandLogoSvg(variant, uid);
    });

    const favSvg = buildBrandLogoSvg(variant, 'fav');
    let favLink = document.getElementById('site-favicon');
    if (!favLink) {
      favLink = document.createElement('link');
      favLink.id = 'site-favicon';
      favLink.rel = 'icon';
      favLink.type = 'image/svg+xml';
      document.head.appendChild(favLink);
    }
    favLink.href = `data:image/svg+xml,${encodeURIComponent(favSvg)}`;

    document.querySelectorAll('.logo-preview-btn[data-logo-variant]').forEach((btn) => {
      const active = btn.dataset.logoVariant === variant;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    if (opts.persist !== false) {
      try { localStorage.setItem(LOGO_PREVIEW_KEY, variant); } catch {}
    }
    if (opts.syncUrl) {
      try {
        const url = new URL(window.location.href);
        if (url.searchParams.has('logo')) {
          url.searchParams.set('logo', variant);
          window.history.replaceState(null, '', url.toString());
        }
      } catch {}
    }
  }

  document.querySelectorAll('.logo-preview-btn[data-logo-variant]').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyBrandLogo(btn.dataset.logoVariant, { persist: true, syncUrl: true });
    });
  });

  const initLogo = resolveInitialLogoVariant();
  applyBrandLogo(initLogo.variant, { persist: initLogo.fromQuery });

  setExplainIndex(0);
  applyLanguage();
  syncNavOnScroll();
  window.addEventListener('load', () => {
    setActiveNav(state.activeNav);
    runHeroReel(0);
  });
  document.fonts?.ready?.then(() => setActiveNav(state.activeNav));
})();
