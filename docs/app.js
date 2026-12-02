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
  // REQ-047: 反馈直传网关单点配置（默认启用正式匿名 Worker，支持 window.__BRANCHLENS_FEEDBACK_ENDPOINT__ 覆写）
  const FEEDBACK_ENDPOINT =
    'https://branchlens-feedback-worker.branchlens-relay.workers.dev/api/feedback';
  function getFeedbackEndpoint() {
    if (typeof window !== 'undefined' && typeof window.__BRANCHLENS_FEEDBACK_ENDPOINT__ === 'string') {
      return window.__BRANCHLENS_FEEDBACK_ENDPOINT__.trim();
    }
    return FEEDBACK_ENDPOINT.trim();
  }

  const I18N = {
    zh: {
      pageTitle: '枝镜 BranchLens · 可视化分支树与多 Agent 本地实时评审',
      'brand.name': '枝镜',
      'brand.sub': 'BRANCHLENS',
      'nav.tree': '分支树',
      'nav.compare': '对比与批注',
      'nav.explain': 'AI 讲解',
      'nav.chronicle': '开发历程',
      'nav.install': '免费安装',
      'nav.feedback': '反馈',
      'nav.download': '下载',
      'common.copy': '复制',
      'common.copied': '已复制到剪贴板',

      'hero.title': '一棵分支树，看清每个版本。',
      'hero.subtitle': '分支开多了，早忘了哪个改了啥、长啥样。枝镜把所有版本摊成一棵树：改了哪点一下让 AI 讲成大白话，挑两版拉到一块儿当场比，哪里不一样直接圈给你看。',
      'hero.cta': '免费下载与安装',
      'hero.ctaGithub': 'GitHub 开源仓库 ↗',
      'hero.meta': '约 12 MB 原生超轻壳（解压 ~29 MB）· 复用本机 Chrome 内核 · 或终端直接跑',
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
      'chrome.agentsChip': 'Codex · 5 Agent',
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
      'bt.leftMeta': '9167062 · 1 天前',
      'bt.rightMeta': '3288018 · 1 天前 · 2 后端',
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

      'compare.title': '两版放一块儿，拉卷帘圈红框。',
      'compare.lead': '枝镜会自动把两个分支分别跑在各自端口上，互不打架。拉一下卷帘对齐改版，看着别扭的地方直接圈红框派给任意已安装的官方 Agent CLI 返工或跨 Agent 同题赛马，顺手也能一键切桌面和手机屏。',
      'compare.tabCurtain': '实时卷帘对比',
      'compare.tabCurtainNote': '左右拖动瞬间对齐',
      'compare.tabAnnotate': '红框批注检查器',
      'compare.tabAnnotateNote': '圈框带源码派发多 Agent',
      'compare.tabSide': '左右并排同步',
      'compare.tabSideNote': '双栏联动滚动',
      'compare.tabMatrix': '响应式视口切换',
      'compare.tabMatrixNote': '1440 / 768 / 375 一键验',
      'compare.openExt': '独立打开 ↗',

      'explain.title': '点中红框，让 AI 自己交代。',
      'explain.lead': '两边不一样的地方会自动圈上红框并编好号。点中任意一处，左右同步亮起，底下直接展开原版 A 和对比版 B 的色值、字重和对应源码；默认推荐独立 DeepSeek（deepseek-flash）原生多模态，同时支持 4 大协议自定义 API、主流中转站与 Ollama 本地免密。',
      'explain.diffCount': '✦ 发现 3 处页面差异',
      'explain.aiBtn': '✦ AI 讲解 · 点红框',
      'explain.stop0': '#1 右上按钮',
      'explain.stop1': '#2 主横幅',
      'explain.stop2': '#3 指标卡',

      'agents.eyebrow': 'v0.6.3 · MULTI-AGENT DISPATCH & RACE',
      'agents.title': '五大官方编程助手，一键派单或跨 Agent 同题赛马。',
      'agents.lead': '把红框批注或点选元素直接派发给本机任意已安装的官方 CLI，或在隔离 git worktree 中同时拉起多路跨 Agent 赛马（如 Codex vs OpenCode vs Claude Code）并排验收。全程严格仅调用官方 CLI、零凭证读取、shell: false 安全执行。',
      'agents.codexDesc': '完整支持结构化方案、图片附件、MCP 注入、推理强度与历史对话分叉/续接。',
      'agents.agyDesc': '官方无头流式 JSON 会话，支持模型切换、推理强度调节与终端原会话无缝续接。',
      'agents.geminiDesc': '原生流式 JSON 输出，支持只读方案沙箱与显式授权后的工作区自动编辑及续接。',
      'agents.opencodeDesc': '开源多模型引擎，原生支持截图文件附件、推理强度、MCP 协作与跨 Agent 赛马。',
      'agents.claudeDesc': '支持结构化 Schema、会话续接与分叉；建议配置官方 ANTHROPIC_API_KEY 按量计费调用。',
      'agents.trust1': '100% 仅调用官方已安装 CLI · shell: false 零命令注入',
      'agents.trust2': '绝不读取 OAuth / Keychain 凭证 · 零反代 · 日志密钥自动脱敏',
      'agents.trust3': '独立 bl/task-* Worktree 沙箱 · 非 Codex 需显式授权写入',

      'pillars.p1Title': '全部跑在自己电脑上',
      'pillars.p1Desc': '服务只绑在 127.0.0.1，只读聚合 9 大主流 AI 工具本地日志并合规调用 5 大官方编程助手 CLI：零凭证读取、零反代、零原生二进制膨胀。',
      'pillars.p2Title': '两版同时跑，不用折腾端口',
      'pillars.p2Desc': '自动用独立 worktree 与空闲端口拉起对比分支或跨 Agent 赛马方案，不用手敲 stash，也不用停掉手头正在跑的服务。',
      'pillars.p3Title': '不配 AI 也能直接上手',
      'pillars.p3Desc': '自带 4 步轻向导，一分钟就能打开项目。AI 解读默认推荐 DeepSeek（deepseek-flash），也支持 4 大协议自定义 API、中转站与 Ollama 本地免密；不配任何模型或 CLI，分支树、代码对比和双栏预览照样全都能用。',

      'chronicle.title': '过三天回头看，依然记得当初为啥改。',
      'chronicle.lead': '统一只读聚合 Codex、DeepSeek Harness、Claude Code、Antigravity、Gemini CLI、Cursor、T3 Code、OpenCode、Orca 9 大主流 AI 编程工具的本地对话与执行轨迹：原话留作卡片标题、每天配一段大白话复盘，100% 本地只读日志、不读凭证 Token、不联网、零原生二进制膨胀。',
      'chronicle.tab1Title': '原话地图与每日复盘',
      'chronicle.tab1Desc': '聚合 9 大 AI 编程工具本地对话原话成卡片，支持动态来源筛选与随时隐藏的每日复盘',
      'chronicle.tab2Title': '执行轨迹与多 Agent 返工',
      'chronicle.tab2Desc': '三轨时间条统一查看 9 工具会话思考与工具调用，派发多 Agent 改完还会自动验收',
      'chronicle.tab3Title': '历史合入泳道演进',
      'chronicle.tab3Desc': '合完早删掉的老分支也能从 Git 记录里还原，来龙去脉一眼理清',

      'marquee.title': '每次用 AI 改完前端，验收终于不再抓狂',

      'bento.leftTitle': '约 12 MB 原生轻壳，或浏览器直接跑',
      'bento.leftDesc': '约 12 MB 原生超轻壳（解压 ~29 MB，告别 300 MB 臃肿客户端），支持应用内一键远程更新。直接复用本机 Chrome（或 Edge / Brave / Arc）内核与 Node.js 20+，首次启动自动检测环境；习惯终端也可一行 npx branch-lens。',
      'bento.rightTitle': 'DeepSeek Harness 右侧直接分屏',
      'bento.rightDesc': '装上 branch-lens-dsh 插件后按 Option+Shift+B，枝镜会从对话框右边滑出来，边聊边看分支树、圈红框验页面。',

      'closing.title': '合并之前，亲眼看清。',
      'closing.subtitle': 'MIT 开源免费，全部跑在你自己电脑上，选个顺手的方式马上就能用。',
      'install.tabCli': '命令行 CLI',
      'install.tabMac': 'macOS 桌面端',
      'install.tabDsh': 'DeepSeek Harness',
      'closing.cta': '前往 GitHub Releases 下载 v0.6.3',

      'footer.tagline': '写给拿 AI 写前端的开发者：在合并代码之前，亲眼看清每一处视觉变化。',
      'footer.colProduct': '功能',
      'footer.colResources': '开源与获取',
      'footer.releases': 'macOS 原生轻壳 (.dmg)',
      'footer.dshPlugin': 'DeepSeek Harness 插件',
      'footer.installGuide': '完整安装指引',
      'footer.issues': '反馈与提建议',
      'footer.privacy': '所有源码、截图与对话记录仅保留在你的本地设备。',

      'fb.title': '提交反馈',
      'fb.browseIssues': '查看 Issues ↗',
      'fb.closeLabel': '关闭反馈弹窗',
      'fb.kindLabel': '反馈类型',
      'fb.kindBug': 'Bug 反馈',
      'fb.kindFeature': '功能建议',
      'fb.kindUx': '体验优化',
      'fb.titleLabel': '标题',
      'fb.descLabel': '问题描述 / 建议详情',
      'fb.phTitleBug': '一句话概括遇到的问题（例如：安装或使用时的报错现象）',
      'fb.phTitleFeature': '一句话概括希望新增的功能',
      'fb.phTitleUx': '一句话概括可以做得更顺手的体验',
      'fb.phDescBug': '请描述遇到的问题、预期行为及复现步骤…',
      'fb.phDescFeature': '请描述你的使用场景与期望效果…',
      'fb.phDescUx': '请描述觉得别扭的地方以及你期待的改进…',
      'fb.includeEnv': '附带脱敏运行环境信息（有助于快速定位问题）',
      'fb.privacyNote': '绝不收集个人身份、账号或任何本地代码数据',
      'fb.previewShow': '预览附带内容 ▾',
      'fb.previewHide': '收起附带内容 ▴',
      'fb.footerNote': '将在 GitHub 公开仓库预填 Issue，提交前可自由编辑',
      'fb.footerNoteDirect': '将通过反馈网关直接创建公开 GitHub Issue',
      'fb.manualGithub': '手动去 GitHub 提交',
      'fb.copyMd': '复制 Markdown',
      'fb.submitGithub': '前往 GitHub 提交 Issue →',
      'fb.submitDirect': '直接提交反馈 →',
      'fb.submitting': '正在上传附件并提交…',
      'fb.copiedToast': '已复制反馈 Markdown，可直接粘贴至 GitHub Issue',
      'fb.emptyHint': '请先填写标题或详细描述，方便快速定位问题。',
      'fb.attLabel': '截图与日志附件（可选）',
      'fb.dropTitle': '点击选择、拖拽文件，或直接 ⌘+V / Ctrl+V 粘贴截图',
      'fb.dropTitleActive': '松开鼠标即可添加附件',
      'fb.dropSub': 'PNG / JPG / WebP / GIF（≤ 4 MB，超 1.8 MB 自动压缩）· .txt / .log / .md / .json（≤ 100 KB）',
      'fb.publicPrivacy': '截图与附件将公开展示在 GitHub Issue 中，提交前请确认已遮挡隐私信息。',
      'fb.badgeCompressed': '已压缩',
      'fb.badgeSanitized': '已自动脱敏',
      'fb.copyImage': '复制图片',
      'fb.copiedImage': '已复制图片',
      'fb.removeAtt': '移除附件',
      'fb.pasteAdded': '已从剪贴板添加截图：',
      'fb.errMaxCount': '最多支持 4 个附件，请先移除已有附件后再添加。',
      'fb.errMaxCountTrimmed': '最多支持 4 个附件，超出的文件已忽略。',
      'fb.errSvg': '不支持 SVG 文件，请上传 PNG / JPEG / WebP / GIF 图片或文本日志。',
      'fb.errUnsupported': '不支持该文件类型，仅支持 PNG / JPEG / WebP / GIF 图片与 .txt / .log / .md / .json 日志。',
      'fb.errTextSize': '文本日志超过 100 KB 上限。',
      'fb.errImageSize': '图片超过 4 MB 上限，请裁剪或压缩后重试。',
      'fb.errTotalSize': '附件总大小不能超过 10 MB 上限。',
      'fb.errReadText': '无法读取文本日志文件，请确认文件未损坏。',
      'fb.copyImageUnsupported': '当前浏览器暂不支持复制图片，请直接将图片拖入 GitHub 编辑器。',
      'fb.copyImageFailed': '复制图片失败，请检查剪贴板权限或直接拖入 GitHub 编辑器。',
      'fb.fallbackSingleOk': '已为你复制截图，进入 GitHub 页面后按 ⌘+V（或 Ctrl+V）即可直接贴图。',
      'fb.fallbackSingleFail': '已打开 GitHub 页面。当前环境暂不支持自动复制图片，请将截图拖入 GitHub 编辑器或点击卡片上的「复制图片」。',
      'fb.fallbackMulti': '已附带多张截图，请点击上方卡片的「复制图片」逐张粘贴到 GitHub Issue 中。',
      'fb.gwFallbackGithub': '改用 GitHub 手动提交',
      'fb.gwNetworkErr': '网络连接失败，无法到达反馈网关。已保留你的输入与附件，请重试或改用 GitHub 手动提交。',
      'fb.gwRateLimited': '提交过于频繁，已触发限流保护。你的内容与附件已保留，可稍后再试或改用 GitHub 手动提交。',
      'fb.gwServerErr': '反馈服务暂时不可用，已保留你的输入与附件，请稍后重试或改用 GitHub 手动提交。',
      'fb.gwGenericErr': '提交失败，已保留你的输入与附件，可改用 GitHub 手动提交。',
      'fb.successTitle': '反馈已收到，感谢支持！',
      'fb.successDescNoImg': '已为你创建公开 GitHub Issue，点击下方卡片可随时查看处理进度。',
      'fb.successDescWithImg': '已为你创建公开 GitHub Issue，并同步上传 {n} 张截图。',
      'fb.submitAnother': '再提一条',
      'fb.closeBtn': '关闭',
      'fb.envSourceLabel': '来源',
      'fb.envSourceValue': '枝镜官网 (Official Site)',
      'fb.envVersionLabel': '版本',
      'fb.envLangLabel': '语言',
      'fb.envPlatformLabel': '平台',
      'fb.envViewportLabel': '视口',
      'fb.mdKindHeading': '反馈类型',
      'fb.mdDescHeading': '问题描述',
      'fb.mdLogsHeading': '附带脱敏日志',
      'fb.mdLogSanitizedSuffix': '（已自动脱敏）',
      'fb.mdEnvHeading': '脱敏运行环境',
      'fb.mdEmptyDesc': '（请补充具体现象、预期效果或复现步骤）',
      'fb.truncateNotice': '> ⚠️ 反馈内容较长，链接中已自动截断。请在弹窗中点击「复制 Markdown」后直接粘贴完整内容。',
    },

    en: {
      pageTitle: 'BranchLens · Visual Branch Tree & Multi-Agent Local Review',
      'brand.name': 'BranchLens',
      'brand.sub': '',
      'nav.tree': 'Branch Tree',
      'nav.compare': 'Compare',
      'nav.explain': 'AI Explain',
      'nav.chronicle': 'Chronicle',
      'nav.install': 'Install',
      'nav.feedback': 'Feedback',
      'nav.download': 'Download',
      'common.copy': 'Copy',
      'common.copied': 'Copied to clipboard',

      'hero.title': 'One branch tree. Every UI at a glance.',
      'hero.subtitle': 'Juggling too many branches to remember what changed? BranchLens lays every version out on one clear tree — let AI explain changes in plain words, pull any two side by side, and spot every difference at a glance.',
      'hero.cta': 'Download & Install',
      'hero.ctaGithub': 'GitHub Repo ↗',
      'hero.meta': '~12 MB native light shell (~29 MB unpacked) · Uses local Chrome · or launch via CLI',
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
      'chrome.agentsChip': 'Codex · 5 Agents',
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
      'bt.leftMeta': '9167062 · 1d ago',
      'bt.rightMeta': '3288018 · 1d ago · 2 backend',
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

      'compare.title': 'Pick two branches. Curtain, circle, or inspect.',
      'compare.lead': 'BranchLens boots each branch on its own free local port without touching your working copy. Drag a curtain to check alignment, circle bugs straight to any installed official coding CLI or a cross-agent race, or flip desktop and phone viewports.',
      'compare.tabCurtain': 'Live curtain compare',
      'compare.tabCurtainNote': 'Drag to align themes',
      'compare.tabAnnotate': 'Red-box inspector',
      'compare.tabAnnotateNote': 'Circle UI & dispatch Agents',
      'compare.tabSide': 'Synced side by side',
      'compare.tabSideNote': 'Lockstep scrolling',
      'compare.tabMatrix': 'Responsive viewports',
      'compare.tabMatrixNote': '1440 / 768 / 375 switcher',
      'compare.openExt': 'Open ↗',

      'explain.title': 'Click any red box. Let AI explain it.',
      'explain.lead': 'Every visual shift is outlined and numbered automatically. Click any box to inspect Base A vs Branch B tokens and source files right underneath — defaulting to DeepSeek (deepseek-flash) native multimodal, plus universal Custom APIs across 4 protocols, gateways, and keyless local Ollama.',
      'explain.diffCount': '✦ 3 visual diffs found',
      'explain.aiBtn': '✦ AI Explain · Click box',
      'explain.stop0': '#1 Primary CTA',
      'explain.stop1': '#2 Hero banner',
      'explain.stop2': '#3 KPI cards',

      'agents.eyebrow': 'v0.6.3 · MULTI-AGENT DISPATCH & RACE',
      'agents.title': 'Five official coding CLIs. Dispatch one, or race them head-to-head.',
      'agents.lead': 'Dispatch red-box annotations or picked DOM elements straight to any installed official CLI, or run a cross-agent race in isolated git worktrees (e.g. Codex vs OpenCode vs Claude Code) and compare results side by side. Strictly official CLIs, zero credential reading, and shell: false execution.',
      'agents.codexDesc': 'Full structured plans, image attachments, MCP injection, reasoning effort, and session fork/resume.',
      'agents.agyDesc': 'Official headless JSON stream with model override, reasoning effort, and terminal session resume.',
      'agents.geminiDesc': 'Streaming JSON events with read-only plan mode, explicit workspace auto-edit, and session resume.',
      'agents.opencodeDesc': 'Open-source multi-model CLI with native file attachments, reasoning effort, MCP, and cross-agent race.',
      'agents.claudeDesc': 'Structured JSON schema, resume, and session fork; recommends official ANTHROPIC_API_KEY pay-as-you-go billing.',
      'agents.trust1': '100% official installed CLIs only · shell: false zero command injection',
      'agents.trust2': 'Never reads OAuth or Keychain tokens · zero proxy · automatic log secret redaction',
      'agents.trust3': 'Isolated bl/task-* git worktree sandboxes · explicit write consent for non-Codex CLIs',

      'pillars.p1Title': 'Runs strictly on your machine',
      'pillars.p1Desc': 'Binds strictly to 127.0.0.1. Read-only log parsing across 9 AI coding tools plus compliant dispatch across 5 official CLIs — never reads auth tokens, zero proxy, zero native binary bloat.',
      'pillars.p2Title': 'Both branches live, zero port fights',
      'pillars.p2Desc': 'Spins up isolated git worktrees on free local ports automatically for live comparisons or cross-agent races so you never stash work or kill your dev server.',
      'pillars.p3Title': 'Works great even without AI',
      'pillars.p3Desc': 'Guided 4-step setup gets you running in a minute. Recommended DeepSeek (deepseek-flash) plus universal 4-protocol Custom APIs, relays, and keyless Ollama — or skip AI entirely and still use Branch Tree, code diff, and live compare.',

      'chronicle.title': 'Remember why every UI change happened.',
      'chronicle.lead': 'Unifies local conversation history and execution traces across 9 AI coding tools — Codex, DeepSeek Harness, Claude Code, Antigravity, Gemini CLI, Cursor, T3 Code, OpenCode, and Orca. 100% local read-only logs, never reads auth tokens, offline, zero native binary bloat.',
      'chronicle.tab1Title': 'Prompt map & daily recaps',
      'chronicle.tab1Desc': 'Aggregate prompts from 9 AI coding tools with dynamic source filters & toggleable daily recaps',
      'chronicle.tab2Title': 'Execution trace & Agent loop',
      'chronicle.tab2Desc': '3-lane waterfall across 9 AI tools for thinking, tool calls, and auto visual verify',
      'chronicle.tab3Title': 'Merged branch swimlanes',
      'chronicle.tab3Desc': 'Deleted merged branches stay cleanly restorable from Git history',

      'marquee.title': 'Built for the moments AI UI review gets messy',

      'bento.leftTitle': '~12 MB native macOS shell, or browser CLI',
      'bento.leftDesc': '~12 MB native light shell (~29 MB unpacked, 90% smaller than Electron) with built-in remote auto-update. Runs directly on your local Chrome (or Edge / Brave / Arc) engine and Node.js 20+ — auto-checked on first launch, or run npx branch-lens in one line.',
      'bento.rightTitle': 'Native split pane in DeepSeek Harness',
      'bento.rightDesc': 'Install branch-lens-dsh and press Option+Shift+B to slide BranchLens open right beside your chat.',

      'closing.title': 'See clearly before you ship.',
      'closing.subtitle': 'Free, MIT open source, and 100% local on your machine. Pick your setup and start right away.',
      'install.tabCli': 'Browser CLI',
      'install.tabMac': 'macOS App',
      'install.tabDsh': 'DeepSeek Harness',
      'closing.cta': 'Download v0.6.3 on GitHub Releases',

      'footer.tagline': 'Built for developers shipping UI with coding agents: inspect every visual change before merging.',
      'footer.colProduct': 'Product',
      'footer.colResources': 'Open Source',
      'footer.releases': 'macOS Native Light Shell (.dmg)',
      'footer.dshPlugin': 'DeepSeek Harness Plugin',
      'footer.installGuide': 'Full Install Guide',
      'footer.issues': 'Issues & Feedback',
      'footer.privacy': 'All source code, screenshots, and logs stay strictly on your device.',

      'fb.title': 'Send Feedback',
      'fb.browseIssues': 'View Issues ↗',
      'fb.closeLabel': 'Close feedback dialog',
      'fb.kindLabel': 'Category',
      'fb.kindBug': 'Bug Report',
      'fb.kindFeature': 'Feature',
      'fb.kindUx': 'UX Polish',
      'fb.titleLabel': 'Title',
      'fb.descLabel': 'Details & Steps',
      'fb.phTitleBug': 'Short summary of the bug you ran into',
      'fb.phTitleFeature': 'Short summary of the feature you would like',
      'fb.phTitleUx': 'Short summary of what felt rough or unclear',
      'fb.phDescBug': 'Describe what happened, what you expected, and how to reproduce it…',
      'fb.phDescFeature': 'Describe your workflow and how this feature would help…',
      'fb.phDescUx': 'Describe the interaction or visual detail you would like improved…',
      'fb.includeEnv': 'Include sanitized environment summary (helps triage faster)',
      'fb.privacyNote': 'Never collects personal identity, accounts, or local code data',
      'fb.previewShow': 'Preview attached info ▾',
      'fb.previewHide': 'Hide attached info ▴',
      'fb.footerNote': 'Opens a pre-filled public GitHub Issue you can review before posting',
      'fb.footerNoteDirect': 'Submits directly to a public GitHub Issue via the feedback gateway',
      'fb.manualGithub': 'Submit on GitHub manually',
      'fb.copyMd': 'Copy Markdown',
      'fb.submitGithub': 'Continue on GitHub →',
      'fb.submitDirect': 'Submit Feedback →',
      'fb.submitting': 'Uploading & submitting…',
      'fb.copiedToast': 'Feedback Markdown copied to clipboard',
      'fb.emptyHint': 'Please enter a short title or description before submitting.',
      'fb.attLabel': 'Screenshots & Log Attachments (Optional)',
      'fb.dropTitle': 'Click, drop files here, or paste screenshots with ⌘+V / Ctrl+V',
      'fb.dropTitleActive': 'Release to attach files',
      'fb.dropSub': 'PNG / JPG / WebP / GIF (≤ 4 MB, auto-compressed > 1.8 MB) · .txt / .log / .md / .json (≤ 100 KB)',
      'fb.publicPrivacy': 'Screenshots and attachments will be publicly visible in the GitHub Issue. Please redact any sensitive info first.',
      'fb.badgeCompressed': 'Compressed',
      'fb.badgeSanitized': 'Sanitized',
      'fb.copyImage': 'Copy Image',
      'fb.copiedImage': 'Copied',
      'fb.removeAtt': 'Remove attachment',
      'fb.pasteAdded': 'Screenshot pasted from clipboard: ',
      'fb.errMaxCount': 'Up to 4 attachments allowed. Please remove an existing one first.',
      'fb.errMaxCountTrimmed': 'Up to 4 attachments allowed. Extra files were skipped.',
      'fb.errSvg': 'SVG files are not supported. Please attach PNG, JPEG, WebP, GIF, or text logs.',
      'fb.errUnsupported': 'Unsupported file type. Only PNG/JPEG/WebP/GIF images and .txt/.log/.md/.json logs are allowed.',
      'fb.errTextSize': 'Text log exceeds the 100 KB limit.',
      'fb.errImageSize': 'Image exceeds the 4 MB limit. Please crop or compress it first.',
      'fb.errTotalSize': 'Total attachment size cannot exceed 10 MB.',
      'fb.errReadText': 'Could not read text log file. Please check that it is valid.',
      'fb.copyImageUnsupported': 'Image clipboard copy is not supported here — drag the image into GitHub instead.',
      'fb.copyImageFailed': 'Failed to copy image. Check clipboard permission or drag it into GitHub.',
      'fb.fallbackSingleOk': 'Screenshot copied! Press ⌘+V (or Ctrl+V) inside the GitHub Issue editor to paste it.',
      'fb.fallbackSingleFail': 'Opened GitHub Issue. Auto-copy is unavailable here — drag the screenshot in or use "Copy Image".',
      'fb.fallbackMulti': 'Multiple screenshots attached — click "Copy Image" on each card to paste them into GitHub.',
      'fb.gwFallbackGithub': 'Submit on GitHub instead',
      'fb.gwNetworkErr': 'Network error reaching the feedback gateway. Your draft and attachments are preserved — retry or submit on GitHub.',
      'fb.gwRateLimited': 'Rate limit reached. Your draft and attachments are preserved — please retry shortly or submit on GitHub.',
      'fb.gwServerErr': 'Feedback service is temporarily unavailable. Your draft and attachments are preserved — retry or submit on GitHub.',
      'fb.gwGenericErr': 'Submission failed. Your draft and attachments are preserved — you can submit on GitHub instead.',
      'fb.successTitle': 'Feedback received — thank you!',
      'fb.successDescNoImg': 'A public GitHub Issue has been created. Click the card below to track updates.',
      'fb.successDescWithImg': 'A public GitHub Issue has been created with {n} screenshot(s) attached.',
      'fb.submitAnother': 'Submit Another',
      'fb.closeBtn': 'Close',
      'fb.envSourceLabel': 'Source',
      'fb.envSourceValue': 'BranchLens Official Site (Official Site)',
      'fb.envVersionLabel': 'Version',
      'fb.envLangLabel': 'Language',
      'fb.envPlatformLabel': 'Platform',
      'fb.envViewportLabel': 'Viewport',
      'fb.mdKindHeading': 'Category',
      'fb.mdDescHeading': 'Description',
      'fb.mdLogsHeading': 'Attached Sanitized Logs',
      'fb.mdLogSanitizedSuffix': ' (sanitized)',
      'fb.mdEnvHeading': 'Sanitized Environment',
      'fb.mdEmptyDesc': '(Please share details, expected behavior, or steps to reproduce)',
      'fb.truncateNotice': '> ⚠️ Content was truncated to fit URL limits. Use "Copy Markdown" in the modal to paste the full text.',
    },
  };

  // Clean 3-box synchronized data matching clean-main.jpg vs clean-hero.jpg
  const EXPLAIN_DATA = {
    zh: [
      {
        num: '#1',
        kind: '按钮升级',
        title: '右上主行动按钮改胶囊蓝态',
        summary: '从深色方角按钮升级为高对比科技蓝胶囊「+ 一键发布 v2.4」，入口更突出。',
        descA: '原版是黑底圆角矩形「创建发布」（#1d1d1f），与次按钮拉不开层次。',
        descB: '新版换用科技蓝胶囊（#0071e3）配微光投影，带版本号直达发布。',
        swA: [{ c: '#1d1d1f', l: '底色' }, { c: '#ffffff', l: '文字' }],
        swB: [{ c: '#0071e3', l: '底色' }, { c: '#ffffff', l: '文字' }],
        bullets: [
          '圆角从 8px 调整为 999px 胶囊态，对比度提升 42%。',
          '对应源码：src/components/ActionBar.tsx · L42–61。',
        ],
        pager: '1 / 3',
      },
      {
        num: '#2',
        kind: '视觉升级',
        title: 'Hero 发布总览横幅配色与层级',
        summary: '主横幅由灰白静态卡升格为蓝青渐变高亮卡，核心通过率 98.4% 第一眼就抓住视线。',
        descA: '原版使用纯白边框卡（#ffffff）配深黑标题，通过率显示 94.1%。',
        descB: '新版改为科技蓝渐变（#1d63ed → #02a4f5）配纯白字重，通过率 98.4%。',
        swA: [{ c: '#ffffff', l: '底色' }, { c: '#1d1d1f', l: '标题' }],
        swB: [{ c: '#1d63ed', l: '渐变起' }, { c: '#02a4f5', l: '渐变止' }],
        bullets: [
          '主横幅视觉重心提亮，新增「视觉回归已启用」状态标。',
          '对应源码：src/pages/Dashboard.tsx · L88–124。',
        ],
        pager: '2 / 3',
      },
      {
        num: '#3',
        kind: '数据与标签',
        title: '核心 KPI 指标卡数字与增速胶囊',
        summary: '三张指标卡同步刷新数据并强化绿色增速标，平均评审耗时从 11.8 min 降到 6.2 min。',
        descA: '原版显示 11,420 周活、94.1% 通过率、11.8 min 评审耗时（灰标持平）。',
        descB: '新版更新为 12,840（+14.8%）、98.4%（+4.3% 自动化覆盖）、6.2 min（提速 47%）。',
        swA: [{ c: '#eef2f6', l: '标签底' }, { c: '#475569', l: '标签字' }],
        swB: [{ c: '#dcfce7', l: '增速底' }, { c: '#15803d', l: '增速字' }],
        bullets: [
          '增速徽标统一使用浅绿语义色，正负变化一眼可辨。',
          '对应源码：src/components/MetricCards.tsx · L19–53。',
        ],
        pager: '3 / 3',
      },
    ],
    en: [
      {
        num: '#1',
        kind: 'CTA upgrade',
        title: 'Top-right primary CTA pill button',
        summary: 'Upgraded from a dark rectangular button to a vivid blue pill "+ Release v2.4" for clear visual priority.',
        descA: 'Base uses a dark charcoal rectangle (#1d1d1f) that blends with the secondary button.',
        descB: 'Branch uses an Apple-blue pill (#0071e3) with subtle lift and version tag.',
        swA: [{ c: '#1d1d1f', l: 'Fill' }, { c: '#ffffff', l: 'Ink' }],
        swB: [{ c: '#0071e3', l: 'Fill' }, { c: '#ffffff', l: 'Ink' }],
        bullets: [
          'Radius changed from 8px to 999px pill with +42% contrast.',
          'Source: src/components/ActionBar.tsx · L42–61.',
        ],
        pager: '1 / 3',
      },
      {
        num: '#2',
        kind: 'Visual lift',
        title: 'Hero status banner gradient & contrast',
        summary: 'Promoted the static neutral status card into a high-contrast blue-cyan banner highlighting 98.4% pass rate.',
        descA: 'Base renders a flat white bordered card (#ffffff) with 94.1% pass rate.',
        descB: 'Branch renders a blue-cyan gradient (#1d63ed → #02a4f5) with crisp white type and 98.4%.',
        swA: [{ c: '#ffffff', l: 'Fill' }, { c: '#1d1d1f', l: 'Title' }],
        swB: [{ c: '#1d63ed', l: 'Start' }, { c: '#02a4f5', l: 'End' }],
        bullets: [
          'Added "Visual Regression Active" badge and tightened copy hierarchy.',
          'Source: src/pages/Dashboard.tsx · L88–124.',
        ],
        pager: '2 / 3',
      },
      {
        num: '#3',
        kind: 'Metrics',
        title: 'KPI cards & positive delta pills',
        summary: 'Refreshed metrics with semantic green delta badges; review time dropped from 11.8 min to 6.2 min.',
        descA: 'Base shows 11,420 active workspaces, 94.1% pass rate, and flat 11.8 min review time.',
        descB: 'Branch updates to 12,840 (+14.8%), 98.4% (+4.3% auto), and 6.2 min (47% faster).',
        swA: [{ c: '#eef2f6', l: 'Badge' }, { c: '#475569', l: 'Ink' }],
        swB: [{ c: '#dcfce7', l: 'Badge' }, { c: '#15803d', l: 'Ink' }],
        bullets: [
          'Delta badges unified to semantic green tokens for instant scanning.',
          'Source: src/components/MetricCards.tsx · L19–53.',
        ],
        pager: '3 / 3',
      },
    ],
  };

  const TRACE_STEPS = {
    zh: [
      {
        lane: 'input',
        laneLabel: '输入',
        title: '#1 接收红框批注 #02',
        sub: '附上截图标注、DOM 路径与 ActionBar.tsx',
        dur: '0.2s',
        left: 0,
        width: 8,
        status: '已就绪',
        meta: ['输入 · 1.4k tokens', '来源 · 红框批注 #02'],
        note: '枝镜自动把圈中的红框坐标、对应 React 组件路径与对比截图打包给所选官方编程助手 CLI，无需手贴上下文。',
        code: 'Target: src/components/ActionBar.tsx\nPrompt: 把右上角「创建发布」升级成科技蓝胶囊主按钮，并同步刷新 Hero 视觉层级',
      },
      {
        lane: 'model',
        laneLabel: '模型',
        title: '#2 思考改法与定位样式',
        sub: '分析主按钮对比度与 Dashboard Hero 变量',
        dur: '4.1s',
        left: 9,
        width: 28,
        status: '思考完成',
        meta: ['模型 · TTFT 420ms', '生成 · 6.2k tokens · 94 t/s'],
        note: '先读取现有主题 token 与 Hero 组件布局，确认只动按钮与横幅层级，避免牵连下方表格间距。',
        code: 'Thinking:\n1. 复用现有 --accent (#0071e3) 胶囊样式，避免硬编码杂色\n2. 保持 1440px 与 375px 双端按钮高度一致、不换行',
      },
      {
        lane: 'tool',
        laneLabel: '工具',
        title: '#3 edit_file · 修改组件与样式',
        sub: '更新 ActionBar.tsx 与 Dashboard.tsx（+34 / -12）',
        dur: '3.6s',
        left: 38,
        width: 24,
        status: 'exit 0',
        meta: ['工具 · edit_file', '改动 · 2 文件 (+34 / -12)'],
        note: '直接落在隔离分支 worktree 上修改，不污染主干；紧接着跑 typecheck 与单测。',
        code: '- <button className="btn-dark">创建发布</button>\n+ <button className="btn-pill-blue">+ 一键发布 v2.4</button>\n✓ tsc --noEmit (0 errors) · vitest 28/28 passed',
      },
      {
        lane: 'tool',
        laneLabel: '工具',
        title: '#4 visual_verify · 自动视觉复拍验收',
        sub: '无头 Chrome 复拍并比对目标红框与整页回归',
        dur: '6.9s',
        left: 63,
        width: 37,
        status: '✓ 验收通过',
        meta: ['工具 · visual_verify', '视觉回归 · 0 处意外偏移'],
        note: '编程助手改完自动触发枝镜真机复拍：目标红框 #02 命中预期改版，其余区域 0 偏移，直接交付审阅。',
        code: '✓ Box #02 matched: primary CTA pill & blue Hero active\n✓ Layout shift outside target: 0.00% (1440px & 375px)\n✓ Ready for human merge review',
      },
    ],
    en: [
      {
        lane: 'input',
        laneLabel: 'Input',
        title: '#1 Receive red-box annotation #02',
        sub: 'Bundled crop, DOM path & ActionBar.tsx context',
        dur: '0.2s',
        left: 0,
        width: 8,
        status: 'Ready',
        meta: ['Input · 1.4k tokens', 'Source · Red-box #02'],
        note: 'BranchLens automatically packs the circled coordinates, component file path, and crop for your selected official coding CLI.',
        code: 'Target: src/components/ActionBar.tsx\nPrompt: Upgrade top-right CTA to blue pill and lift Hero card hierarchy',
      },
      {
        lane: 'model',
        laneLabel: 'Model',
        title: '#2 Plan edit & inspect tokens',
        sub: 'Review button contrast and Hero variables',
        dur: '4.1s',
        left: 9,
        width: 28,
        status: 'Planned',
        meta: ['Model · TTFT 420ms', 'Output · 6.2k tokens · 94 t/s'],
        note: 'Reads existing theme tokens first to keep 1440px and 375px heights crisp without touching table layout.',
        code: 'Thinking:\n1. Reuse --accent (#0071e3) pill token, zero ad-hoc hexes\n2. Keep button height single-line on both desktop and mobile',
      },
      {
        lane: 'tool',
        laneLabel: 'Tool',
        title: '#3 edit_file · Apply UI update',
        sub: 'Updated ActionBar.tsx & Dashboard.tsx (+34 / -12)',
        dur: '3.6s',
        left: 38,
        width: 24,
        status: 'exit 0',
        meta: ['Tool · edit_file', 'Diff · 2 files (+34 / -12)'],
        note: 'Edits strictly inside the isolated branch worktree without touching main, then runs typecheck and unit tests.',
        code: '- <button className="btn-dark">Create Release</button>\n+ <button className="btn-pill-blue">+ Release v2.4</button>\n✓ tsc --noEmit (0 errors) · vitest 28/28 passed',
      },
      {
        lane: 'tool',
        laneLabel: 'Tool',
        title: '#4 visual_verify · Auto visual regression',
        sub: 'Headless Chrome re-capture & regression diff check',
        dur: '6.9s',
        left: 63,
        width: 37,
        status: '✓ Verified',
        meta: ['Tool · visual_verify', 'Regressions · 0 unexpected shifts'],
        note: 'Re-captures the live app after editing: box #02 matches expectations with 0% layout drift elsewhere.',
        code: '✓ Box #02 matched: primary CTA pill & blue Hero active\n✓ Layout shift outside target: 0.00% (1440px & 375px)\n✓ Ready for human merge review',
      },
    ],
  };

  const MARQUEE_ITEMS = {
    zh: [
      [
        '一棵分支树摆齐全部 Git 版本，开缩略图一键全抓画面',
        '不用杀端口，两个分支的本地服务自动隔离启动',
        '拉一下卷帘，暗色模式和浅色改版瞬间对齐',
        '打开红框批注检查器，自动带上源码派给 5 大官方 Agent CLI 或跨 Agent 赛马',
        '点中红框让 AI 直接讲色值、字重和对应源码',
        '手机和桌面断点一键切，提前发现窄屏错位',
      ],
      [
        '把当时发给 AI 的原话当标题，三天后依然秒懂',
        '每天上面附一段大白话复盘，嫌碍眼随时一键藏起',
        '合并删掉的老分支也能从 Git 记录里还原回泳道画布',
        '默认进分支树不乱抓图，保持秒开清爽',
        '在 DeepSeek Harness 按 Option+Shift+B 右侧秒出分屏',
        '100% 本地只读聚合 9 大 AI 编程工具对话与轨迹，不读凭证 Token 不联网',
      ],
    ],
    en: [
      [
        'See every Git branch laid out on one clear tree',
        'Toggle thumbnails on demand to capture every branch at once',
        'Drag a live curtain across two real running localhost apps',
        'Open the floating red-box inspector and dispatch across 5 official CLIs or cross-agent race',
        'Click any red box to read A vs B swatches and source files',
        'Switch 1440 / 768 / 375 viewports in one click',
      ],
      [
        'Keep your original prompts as card titles with edits underneath',
        'Read casual plain-language daily recaps, or toggle them off',
        'Restore deleted merged branches directly from Git history',
        'Isolated Git worktrees on free local ports, zero port fights',
        'Slide BranchLens open beside your chat in DeepSeek Harness',
        '100% local read-only logs across 9 AI coding tools, zero tokens read, offline',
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
        note: '约 12 MB 原生超轻壳（解压 ~29 MB，告别 300 MB 臃肿客户端），支持应用内一键远程更新。下载 BranchLens-0.6.3-arm64.dmg（Apple Silicon）双击拖入应用程序即可，直接复用本机 Chrome（或 Edge / Brave / Arc）内核与 Node.js 20+，首次启动自动检测环境。',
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
        note: '~12 MB native light shell (~29 MB unpacked, 90% smaller than Electron) with built-in remote auto-update. Download BranchLens-0.6.3-arm64.dmg for Apple Silicon and drag to Applications — runs directly on your local Chrome (or Edge / Brave / Arc) engine and Node.js 20+, auto-checked on first launch.',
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
    traceIdx: 3,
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
      state.navLockUntil = Date.now() + 900;
      setActiveNav(a.dataset.navTarget);
    });
  });

  // Unlock click-lock immediately if user starts manual scrolling
  ['wheel', 'touchstart'].forEach((ev) => {
    window.addEventListener(ev, () => { state.navLockUntil = 0; }, { passive: true });
  });

  let navSettleTimer = null;
  let navRafPending = false;

  function syncNavOnScroll(force = false) {
    header?.classList.toggle('is-scrolled', window.scrollY > 20);
    if (!force && Date.now() < state.navLockUntil) return;

    const doc = document.documentElement;
    const atBottom = window.innerHeight + window.scrollY >= doc.scrollHeight - 28;
    let current = trackedSectionIds[0];

    if (atBottom) {
      current = 'download';
    } else {
      const probeY = window.innerHeight * 0.34;
      for (const id of trackedSectionIds) {
        const sec = document.getElementById(id);
        if (sec && sec.getBoundingClientRect().top <= probeY) current = id;
      }
    }

    if (current !== state.activeNav) {
      setActiveNav(current);
    } else if (force) {
      const activeEl = navLinks.find((a) => a.dataset.navTarget === state.activeNav);
      if (activeEl) updateNavIndicator(activeEl);
    }
  }

  window.addEventListener('scroll', () => {
    if (!navRafPending) {
      navRafPending = true;
      requestAnimationFrame(() => {
        navRafPending = false;
        syncNavOnScroll(false);
      });
    }
    clearTimeout(navSettleTimer);
    navSettleTimer = setTimeout(() => syncNavOnScroll(true), 120);
  }, { passive: true });
  window.addEventListener('scrollend', () => syncNavOnScroll(true), { passive: true });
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
          </div>
          <div class="real-curtain-foot">
            <span class="real-curtain-tag left">A · main</span>
            <span class="real-curtain-tip">${zh ? '← 左右拖动卷帘对齐 →' : '← Drag curtain to align →'}</span>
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
            <div class="real-annotate-canvas">
              <img class="real-annotate-bg" src="./assets/real/annotate-aurora.jpg" alt="Real BranchLens red-box annotation canvas" />
            </div>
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
              <button type="button" class="insp-cta" id="insp-send-codex">${zh ? '✦ 派发给 Agent（当前 #02）' : '✦ Dispatch to Agent (#02)'}</button>
            </aside>
          </div>
        </div>
      `;
      const frame = document.getElementById('real-annotate-frame');
      const item2 = document.getElementById('insp-item-2');
      const sendBtn = document.getElementById('insp-send-codex');
      const cursor = document.getElementById('compare-cursor');
      sendBtn?.addEventListener('click', () => showToast(zh ? '演示：已派发 #02 给所选 Agent' : 'Demo: dispatched #02 to selected Agent'));

      if (!prefersReducedMotion) {
        compareStepTimers.push(setTimeout(() => moveStageCursor(frame, cursor, item2, 0.45, 0.25), 550));
        compareStepTimers.push(setTimeout(() => clickStageCursor(cursor, () => item2?.classList.add('is-selected'), compareStepTimers), 1250));
        compareStepTimers.push(setTimeout(() => moveStageCursor(frame, cursor, sendBtn, 0.52, 0.55), 2450));
        compareStepTimers.push(setTimeout(() => clickStageCursor(cursor, () => {
          sendBtn?.classList.add('is-dispatched');
          if (sendBtn) sendBtn.textContent = zh ? '✓ 已派发 Agent 任务 (#02)' : '✓ Dispatched to Agent (#02)';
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
      <div class="stage-swap rep-dock-grid">
        <div class="rep-dock-left">
          <div class="rep-head">
            <span class="rep-num">${item.num}</span>
            <span class="rep-kind">${item.kind}</span>
            <span class="rep-title">${item.title}</span>
          </div>
          <div class="rep-meta-row">
            <span>A main ↔ B feat/hero-redesign</span>
            <span class="rep-local-pill">${zh ? '本地即时对比' : 'Local live diff'}</span>
          </div>
          <div class="rep-summary-callout">${item.summary}</div>
          <ul class="rep-bullets">
            ${item.bullets.map((b) => `<li>${b}</li>`).join('')}
          </ul>
        </div>
        <div class="rep-dock-right">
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
          <div class="rep-foot">
            <button type="button" class="rep-foot-btn" data-explain-step="-1">${zh ? '< 上一处' : '< Prev'}</button>
            <span class="mono" style="color:var(--bl-faint);">${item.pager}</span>
            <button type="button" class="rep-foot-btn" data-explain-step="1">${zh ? '下一处 >' : 'Next >'}</button>
            <span class="rep-foot-btn is-blue">${zh ? '</> 看源码差异' : '</> Code Diff'}</span>
          </div>
        </div>
      </div>
    `;
    box.querySelectorAll('[data-explain-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pauseExplain(5500);
        const delta = Number(btn.dataset.explainStep);
        setExplainIndex((state.explainIdx + delta + 3) % 3);
      });
    });
  }

  function clearExplainTimers() { explainTimers.forEach((id) => clearTimeout(id)); explainTimers = []; }
  function hideExplainCursor() { explainCursor?.classList.remove('is-visible', 'is-clicking'); }

  function runExplainStep(nextIdx) {
    clearExplainTimers();
    if (prefersReducedMotion || !explainVisible || explainPaused) { hideExplainCursor(); return; }
    const target = explainStage?.querySelector(`[data-hotspot-primary="${nextIdx}"]`);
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

  // ==================== 5. Section 3: 1:1 Authentic Chronicle & Execution Trace ====================
  const SHOWCASE_TABS = [
    { id: 'recap', dur: 6000 },
    { id: 'trace', dur: 6600 },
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

    if (state.showcaseTab === 'trace') {
      const steps = TRACE_STEPS[state.lang];
      const lanes = [
        { id: 'input', label: zh ? '输入' : 'Input' },
        { id: 'model', label: zh ? '模型' : 'Model' },
        { id: 'tool', label: zh ? '工具' : 'Tool' },
      ];
      stage.innerHTML = `
        <div class="stage-swap bl-frame" id="trace-stage-card">
          <div class="bl-subbar">
            <div class="bl-subbar-group">
              <strong class="mono" style="color:var(--bl-ink);">TASK #42 · AGENT TRACE</strong>
              <span class="bl-pill-sm is-blue">${zh ? '时长' : 'Timeline'}</span>
              <span class="bl-pill-sm">${zh ? '轮次' : 'Turns'}</span>
              <span class="bl-pill-sm">${zh ? '调用' : 'Calls'}</span>
            </div>
            <span class="mono" style="color:var(--ok-green);font-weight:600;">${zh ? '4 步 · 14.8s · 自动视觉验收通过' : '4 steps · 14.8s · Visual verify passed'}</span>
          </div>
          <div class="bl-trace-wrap">
            <div class="bl-trace-waterfall" aria-label="Execution trace waterfall">
              ${lanes.map((lane) => `
                <div class="bl-trace-lane">
                  <span class="bl-trace-lane-label">${lane.label}</span>
                  <div class="bl-trace-track">
                    ${steps.map((s, idx) => s.lane === lane.id
                      ? `<button type="button" class="bl-trace-seg is-${s.lane} ${idx === state.traceIdx ? 'is-active' : ''}" data-trace-idx="${idx}" style="left:${s.left}%;width:${s.width}%;" title="${s.title} (${s.dur})"></button>`
                      : '').join('')}
                  </div>
                </div>
              `).join('')}
            </div>
            <div class="bl-trace-body">
              <div class="bl-trace-steps" role="listbox" aria-label="Trace steps">
                ${steps.map((s, idx) => `
                  <button type="button" class="bl-trace-step ${idx === state.traceIdx ? 'is-active' : ''}" data-trace-idx="${idx}">
                    <div class="bl-trace-step-main">
                      <span class="bl-trace-dot is-${s.lane}"></span>
                      <div style="min-width:0;">
                        <div class="bl-trace-step-title">${s.title}</div>
                        <div class="bl-trace-step-sub">${s.sub}</div>
                      </div>
                    </div>
                    <span class="bl-trace-dur">${s.dur}</span>
                  </button>
                `).join('')}
              </div>
              <div class="bl-trace-inspector" id="trace-inspector-pane"></div>
            </div>
          </div>
        </div>
      `;

      const renderTraceDetail = (idx) => {
        state.traceIdx = idx;
        const s = steps[idx] || steps[0];
        stage.querySelectorAll('[data-trace-idx]').forEach((el) => {
          el.classList.toggle('is-active', Number(el.dataset.traceIdx) === idx);
        });
        const insp = document.getElementById('trace-inspector-pane');
        if (!insp) return;
        insp.innerHTML = `
          <div class="bl-trace-insp-head">
            <strong style="font-size:12.5px;color:var(--bl-ink);">${s.title}</strong>
            <div class="bl-trace-insp-tabs">
              <span class="is-on">${zh ? '概述' : 'Overview'}</span>
              <span>${zh ? '预览' : 'Preview'}</span>
              <span>${zh ? '原始内容' : 'Raw'}</span>
            </div>
          </div>
          <div class="bl-trace-kpis">
            <span class="bl-trace-kpi is-ok">${s.status}</span>
            <span class="bl-trace-kpi">${s.dur}</span>
            ${s.meta.map((m) => `<span class="bl-trace-kpi">${m}</span>`).join('')}
          </div>
          <p class="bl-trace-note">${s.note}</p>
          <pre class="bl-trace-code">${s.code}</pre>
        `;
      };

      stage.querySelectorAll('[data-trace-idx]').forEach((el) => {
        el.addEventListener('click', () => {
          clearShowcaseTimers();
          renderTraceDetail(Number(el.dataset.traceIdx));
        });
      });

      if (prefersReducedMotion) {
        renderTraceDetail(3);
      } else {
        renderTraceDetail(0);
        [1, 2, 3].forEach((stepIdx, i) => {
          showcaseStepTimers.push(setTimeout(() => renderTraceDetail(stepIdx), 1350 * (i + 1)));
        });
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
                <div class="bl-chron-card-top"><span>#14 · ✦ Antigravity</span><span class="bl-chron-status"><span class="bl-chron-new">${zh ? '最新' : 'New'}</span><span class="bl-chron-doing">● ${zh ? '进行中' : 'Active'}</span></span></div>
                <div class="bl-chron-title">${zh ? '“把原话放主标题，每天下面给一段人话总结。”' : '"Use my original prompt as card title with a daily recap."'}</div>
                <div class="bl-chron-branch">main · 22c189a · 2 ${zh ? '提交' : 'commits'}</div>
                <div class="bl-chron-sub">${zh ? '改动 · 主副标题分离与可一键隐藏的每日复盘' : 'Edit · Split prompt title & toggleable daily recap'}</div>
                <div class="bl-chron-foot"><span>${zh ? '前端 · 13 文件' : 'UI · 13 files'}</span><span>11/29</span></div>
              </article>
              <article class="bl-chron-card">
                <div class="bl-chron-card-top"><span>#13 · ✦ Claude Code</span><span class="bl-chron-doing">● ${zh ? '已合入' : 'Merged'}</span></div>
                <div class="bl-chron-title">${zh ? '“给红框加个 AI 讲解按钮，点一下说清楚哪儿变了。”' : '"Add an AI Explain button to explain each red diff box."'}</div>
                <div class="bl-chron-branch">feat/ai-explain · 19b785f · 2 ${zh ? '提交' : 'commits'}</div>
                <div class="bl-chron-sub">${zh ? '改动 · 双侧悬停同步与带色块讲解浮窗' : 'Edit · Sync hover & swatch explain popover'}</div>
                <div class="bl-chron-foot"><span>${zh ? '前端 · 9 文件' : 'UI · 9 files'}</span><span>11/29</span></div>
              </article>
              <article class="bl-chron-card">
                <div class="bl-chron-card-top"><span>#12 · ✦ Codex</span><span class="bl-chron-doing">● ${zh ? '已合入' : 'Merged'}</span></div>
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

  // ==================== 7. Bilingual Feedback Modal with Attachments & Gateway (REQ-047) ====================
  const FB_ISSUES_NEW_URL = 'https://github.com/AlgernonStephen/branch-lens/issues/new';
  const FB_MAX_URL_LENGTH = 6000;
  const FB_VERSION = 'v0.6.3';
  const FB_MAX_ATTACHMENTS = 4;
  const FB_COMPRESS_THRESHOLD = Math.round(1.8 * 1024 * 1024);
  const FB_MAX_IMAGE_BYTES = 4 * 1024 * 1024;
  const FB_MAX_TEXT_BYTES = 100 * 1024;
  const FB_MAX_TOTAL_BYTES = 10 * 1024 * 1024;
  const FB_MAX_COMPRESS_WIDTH = 1920;
  const FB_ALLOWED_IMG_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
  const FB_ALLOWED_IMG_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
  const FB_ALLOWED_TXT_EXTS = new Set(['.txt', '.log', '.md', '.json']);
  const FB_MIME_TO_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
  const FB_EXT_TO_MIME = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
    '.txt': 'text/plain', '.log': 'text/plain', '.md': 'text/markdown', '.json': 'application/json',
  };
  const FB_KIND_CONFIG = {
    bug: { labels: ['bug', 'triage'], category: 'bug', prefixZh: '[Bug] ', prefixEn: '[Bug] ', labelKey: 'fb.kindBug', phTitleKey: 'fb.phTitleBug', phDescKey: 'fb.phDescBug' },
    feature: { labels: ['enhancement', 'triage'], category: 'feature', prefixZh: '[建议] ', prefixEn: '[Feature] ', labelKey: 'fb.kindFeature', phTitleKey: 'fb.phTitleFeature', phDescKey: 'fb.phDescFeature' },
    ux: { labels: ['enhancement', 'triage'], category: 'polish', prefixZh: '[体验] ', prefixEn: '[UX] ', labelKey: 'fb.kindUx', phTitleKey: 'fb.phTitleUx', phDescKey: 'fb.phDescUx' },
  };

  let fbAttSeq = 0;
  let fbPasteTimer = null;
  let fbImgCopyTimer = null;
  let fbDragDepth = 0;
  const fbState = {
    open: false,
    kind: 'bug',
    previewOpen: false,
    submitting: false,
    dragOver: false,
    attachments: [],
    copiedImageId: null,
    attErrorKey: null,
    attErrorFile: '',
    pasteNames: '',
    fallbackHintKey: null,
    gatewayErrorKey: null,
    gatewayErrorCustom: '',
    submitted: null,
  };

  const fbModal = document.getElementById('feedback-modal');
  const fbDialog = fbModal?.querySelector('.fb-modal');
  const fbCloseBtn = document.getElementById('fb-close-btn');
  const fbFormView = document.getElementById('fb-form-view');
  const fbSuccessView = document.getElementById('fb-success-view');
  const fbHoneypotInput = document.getElementById('fb-honeypot-input');
  const fbKindBtns = [...document.querySelectorAll('[data-fb-kind]')];
  const fbPrefixHint = document.getElementById('fb-prefix-hint');
  const fbTitleInput = document.getElementById('fb-title-input');
  const fbDescInput = document.getElementById('fb-desc-input');
  const fbFileInput = document.getElementById('fb-file-input');
  const fbDropzone = document.getElementById('fb-dropzone');
  const fbDropzoneTitle = document.getElementById('fb-dropzone-title');
  const fbAttCounter = document.getElementById('fb-att-counter');
  const fbPasteStatus = document.getElementById('fb-paste-status');
  const fbAttError = document.getElementById('fb-att-error');
  const fbAttList = document.getElementById('fb-att-list');
  const fbIncludeEnv = document.getElementById('fb-include-env');
  const fbEnvToggle = document.getElementById('fb-env-toggle');
  const fbEnvPreview = document.getElementById('fb-env-preview');
  const fbError = document.getElementById('fb-error');
  const fbFallbackHint = document.getElementById('fb-fallback-hint');
  const fbGatewayError = document.getElementById('fb-gateway-error');
  const fbGatewayErrorText = document.getElementById('fb-gateway-error-text');
  const fbGatewayFallbackGithub = document.getElementById('fb-gateway-fallback-github');
  const fbGatewayFallbackCopy = document.getElementById('fb-gateway-fallback-copy');
  const fbFooterNote = document.getElementById('fb-footer-note');
  const fbManualGithubBtn = document.getElementById('fb-manual-github-btn');
  const fbCopyBtn = document.getElementById('fb-copy-btn');
  const fbSubmitBtn = document.getElementById('fb-submit-btn');
  const fbSuccessDesc = document.getElementById('fb-success-desc');
  const fbSuccessIssueLink = document.getElementById('fb-success-issue-link');
  const fbSuccessIssueNum = document.getElementById('fb-success-issue-num');
  const fbSuccessIssueUrl = document.getElementById('fb-success-issue-url');
  const fbSubmitAnotherBtn = document.getElementById('fb-submit-another-btn');
  const fbSuccessCloseBtn = document.getElementById('fb-success-close-btn');

  function fbGetExt(name) {
    const lower = String(name || '').trim().toLowerCase();
    const dot = lower.lastIndexOf('.');
    return dot > 0 && dot < lower.length - 1 ? lower.slice(dot) : '';
  }

  function fbFormatSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    const kb = bytes / 1024;
    if (kb < 1024) return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1).replace(/\.0$/, '')} KB`;
    return `${(kb / 1024).toFixed(2).replace(/\.?0+$/, '')} MB`;
  }

  function fbSanitizeLogText(raw) {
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

  function fbReadFileText(file) {
    if (typeof file.text === 'function') return file.text();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => reject(reader.error || new Error('read failed'));
      reader.readAsText(file);
    });
  }

  function fbCreateCanvas2D(w, h) {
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

  function fbCanvasToBlob(canvas, type, quality) {
    return new Promise((resolve) => {
      try {
        canvas.toBlob((b) => resolve(b || null), type, quality);
      } catch {
        resolve(null);
      }
    });
  }

  async function fbLoadDrawableImage(file) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bm = await createImageBitmap(file);
        return {
          width: bm.width,
          height: bm.height,
          draw: (ctx, w, h) => ctx.drawImage(bm, 0, 0, w, h),
          cleanup: () => { if (typeof bm.close === 'function') bm.close(); },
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
        cleanup: () => { try { URL.revokeObjectURL(objUrl); } catch {} },
      };
    } catch {
      try { URL.revokeObjectURL(objUrl); } catch {}
      return null;
    }
  }

  async function fbCompressImageIfNeeded(file) {
    const mime = (file.type || '').toLowerCase();
    const ext = fbGetExt(file.name);
    if (file.size <= FB_COMPRESS_THRESHOLD || mime === 'image/gif' || ext === '.gif') {
      return { file, compressed: false };
    }
    if (!fbCreateCanvas2D(1, 1)) return { file, compressed: false };
    const drawable = await fbLoadDrawableImage(file);
    if (!drawable || drawable.width <= 0 || drawable.height <= 0) return { file, compressed: false };
    try {
      const scale = drawable.width > FB_MAX_COMPRESS_WIDTH ? FB_MAX_COMPRESS_WIDTH / drawable.width : 1;
      const w = Math.max(1, Math.round(drawable.width * scale));
      const h = Math.max(1, Math.round(drawable.height * scale));
      const surface = fbCreateCanvas2D(w, h);
      if (!surface) return { file, compressed: false };
      drawable.draw(surface.ctx, w, h);

      let blob = await fbCanvasToBlob(surface.canvas, 'image/webp', 0.84);
      let outMime = 'image/webp';
      let outExt = 'webp';
      if (!blob || blob.type !== 'image/webp' || blob.size >= file.size) {
        const jpeg = await fbCanvasToBlob(surface.canvas, 'image/jpeg', 0.84);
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
        compressed: true,
      };
    } catch {
      return { file, compressed: false };
    } finally {
      drawable.cleanup();
    }
  }

  async function fbCopyImageToClipboard(file) {
    if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem === 'undefined') {
      return { ok: false, key: 'fb.copyImageUnsupported' };
    }
    try {
      const mime = (file.type || 'image/png').toLowerCase();
      if (mime === 'image/png') {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': file })]);
        return { ok: true };
      }
      if (fbCreateCanvas2D(1, 1)) {
        const drawable = await fbLoadDrawableImage(file);
        if (drawable && drawable.width > 0 && drawable.height > 0) {
          try {
            const surface = fbCreateCanvas2D(drawable.width, drawable.height);
            if (surface) {
              drawable.draw(surface.ctx, drawable.width, drawable.height);
              const pngBlob = await fbCanvasToBlob(surface.canvas, 'image/png');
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
      return { ok: false, key: 'fb.copyImageFailed' };
    }
  }

  function fbClassifyFile(file) {
    const name = file.name || 'unnamed';
    const ext = fbGetExt(name);
    const mime = (file.type || '').toLowerCase().trim();
    if (mime === 'image/svg+xml' || ext === '.svg') return { ok: false, errorKey: 'fb.errSvg', name };
    if (FB_ALLOWED_IMG_MIMES.has(mime)) {
      if (ext && !FB_ALLOWED_IMG_EXTS.has(ext)) return { ok: false, errorKey: 'fb.errUnsupported', name };
      return { ok: true, kind: 'image', mime };
    }
    if (!mime && FB_ALLOWED_IMG_EXTS.has(ext)) {
      return { ok: true, kind: 'image', mime: FB_EXT_TO_MIME[ext] || 'image/png' };
    }
    if (FB_ALLOWED_TXT_EXTS.has(ext)) {
      if (mime && (mime.startsWith('image/') || mime.startsWith('video/') || mime.startsWith('audio/') || mime.includes('msdownload'))) {
        return { ok: false, errorKey: 'fb.errUnsupported', name };
      }
      return { ok: true, kind: 'text', mime: mime || FB_EXT_TO_MIME[ext] || 'text/plain' };
    }
    return { ok: false, errorKey: 'fb.errUnsupported', name };
  }

  function fbRevokeItem(item) {
    if (item && item.previewUrl && typeof URL.revokeObjectURL === 'function') {
      try { URL.revokeObjectURL(item.previewUrl); } catch {}
    }
  }

  function fbClearAttachments() {
    fbState.attachments.forEach(fbRevokeItem);
    fbState.attachments = [];
    fbState.copiedImageId = null;
    fbState.attErrorKey = null;
    fbState.attErrorFile = '';
    fbState.pasteNames = '';
  }

  function fbResetForm() {
    fbClearAttachments();
    if (fbTitleInput) fbTitleInput.value = '';
    if (fbDescInput) fbDescInput.value = '';
    if (fbHoneypotInput) fbHoneypotInput.value = '';
    if (fbError) fbError.hidden = true;
    fbState.fallbackHintKey = null;
    fbState.gatewayErrorKey = null;
    fbState.gatewayErrorCustom = '';
    fbState.submitted = null;
    fbState.submitting = false;
    syncFeedbackModalUI();
  }

  function fbNextScreenshotName(mime, usedSet) {
    const ext = FB_MIME_TO_EXT[mime] || 'png';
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

  async function fbAddIncomingFiles(fileList, opts) {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    fbState.attErrorKey = null;
    fbState.attErrorFile = '';
    fbState.gatewayErrorKey = null;
    fbState.gatewayErrorCustom = '';

    let totalBytes = fbState.attachments.reduce((s, a) => s + a.size, 0);
    if (fbState.attachments.length >= FB_MAX_ATTACHMENTS) {
      fbState.attErrorKey = 'fb.errMaxCount';
      fbState.attErrorFile = '';
      syncFeedbackModalUI();
      return;
    }

    const added = [];
    let firstErr = null;
    for (const rawFile of incoming) {
      if (fbState.attachments.length + added.length >= FB_MAX_ATTACHMENTS) {
        if (!firstErr) firstErr = { key: 'fb.errMaxCountTrimmed', file: '' };
        break;
      }
      const cls = fbClassifyFile(rawFile);
      if (!cls.ok) {
        if (!firstErr) firstErr = { key: cls.errorKey, file: cls.name };
        continue;
      }
      if (cls.kind === 'text') {
        if (rawFile.size > FB_MAX_TEXT_BYTES) {
          if (!firstErr) firstErr = { key: 'fb.errTextSize', file: rawFile.name };
          continue;
        }
        let rawText = '';
        try {
          rawText = await fbReadFileText(rawFile);
        } catch {
          if (!firstErr) firstErr = { key: 'fb.errReadText', file: rawFile.name };
          continue;
        }
        const sanitizedContent = fbSanitizeLogText(rawText);
        const sanitizedFile = new File([sanitizedContent], rawFile.name, {
          type: cls.mime,
          lastModified: rawFile.lastModified || Date.now(),
        });
        if (totalBytes + sanitizedFile.size > FB_MAX_TOTAL_BYTES) {
          if (!firstErr) firstErr = { key: 'fb.errTotalSize', file: rawFile.name };
          continue;
        }
        fbAttSeq += 1;
        added.push({
          id: `site-att-${fbAttSeq}`,
          kind: 'text',
          file: sanitizedFile,
          name: sanitizedFile.name,
          size: sanitizedFile.size,
          compressed: false,
          sanitizedContent,
        });
        totalBytes += sanitizedFile.size;
      } else {
        const { file: finalFile, compressed } = await fbCompressImageIfNeeded(rawFile);
        if (finalFile.size > FB_MAX_IMAGE_BYTES) {
          if (!firstErr) firstErr = { key: 'fb.errImageSize', file: rawFile.name };
          continue;
        }
        if (totalBytes + finalFile.size > FB_MAX_TOTAL_BYTES) {
          if (!firstErr) firstErr = { key: 'fb.errTotalSize', file: finalFile.name };
          continue;
        }
        fbAttSeq += 1;
        let previewUrl = '';
        try {
          if (typeof URL.createObjectURL === 'function') previewUrl = URL.createObjectURL(finalFile);
        } catch {}
        added.push({
          id: `site-att-${fbAttSeq}`,
          kind: 'image',
          file: finalFile,
          name: finalFile.name,
          size: finalFile.size,
          compressed,
          previewUrl,
        });
        totalBytes += finalFile.size;
      }
    }

    if (added.length) {
      fbState.attachments.push(...added);
      if (opts && opts.fromPaste) {
        fbState.pasteNames = added.map((a) => a.name).join(', ');
        clearTimeout(fbPasteTimer);
        fbPasteTimer = setTimeout(() => {
          fbState.pasteNames = '';
          syncFeedbackModalUI();
        }, 2600);
      }
    }
    if (firstErr) {
      fbState.attErrorKey = firstErr.key;
      fbState.attErrorFile = firstErr.file;
    }
    syncFeedbackModalUI();
  }

  function detectSanitizedPlatformSummary() {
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

  function formatSiteEnvLines() {
    const langCode = state.lang === 'en' ? 'en' : 'zh-CN';
    const viewport = `${Math.round(window.innerWidth || 0)}x${Math.round(window.innerHeight || 0)}`;
    return [
      `- ${t('fb.envSourceLabel')}: ${t('fb.envSourceValue')}`,
      `- ${t('fb.envVersionLabel')}: ${FB_VERSION}`,
      `- ${t('fb.envLangLabel')}: ${langCode}`,
      `- ${t('fb.envPlatformLabel')}: ${detectSanitizedPlatformSummary()}`,
      `- ${t('fb.envViewportLabel')}: ${viewport}`,
    ].join('\n');
  }

  function buildSiteFeedbackTitle() {
    const cfg = FB_KIND_CONFIG[fbState.kind] || FB_KIND_CONFIG.bug;
    const prefix = state.lang === 'en' ? cfg.prefixEn : cfg.prefixZh;
    const raw = (fbTitleInput?.value || '').replace(/\s+/g, ' ').trim();
    if (!raw) return `${prefix}${t(cfg.labelKey)}`;
    const full = raw.toLowerCase().startsWith(prefix.trim().toLowerCase()) ? raw : `${prefix}${raw}`;
    return full.length > 180 ? `${full.slice(0, 179)}…` : full;
  }

  function fbFormatTextAttachmentsMd() {
    const logs = fbState.attachments.filter((a) => a.kind === 'text' && typeof a.sanitizedContent === 'string');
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
      return `<details>\n<summary>📎 ${safeName}${t('fb.mdLogSanitizedSuffix')}</summary>\n\n${fence}${lang}\n${content}\n${fence}\n\n</details>`;
    });
    return `## ${t('fb.mdLogsHeading')}\n\n${blocks.join('\n\n')}`;
  }

  function buildSiteFeedbackMarkdown(options) {
    const cfg = FB_KIND_CONFIG[fbState.kind] || FB_KIND_CONFIG.bug;
    const desc = (fbDescInput?.value || '').trim();
    const includeEnv = fbIncludeEnv ? fbIncludeEnv.checked : true;
    const parts = [
      `## ${t('fb.mdKindHeading')}\n${t(cfg.labelKey)}`,
      `## ${t('fb.mdDescHeading')}\n${desc || t('fb.mdEmptyDesc')}`,
    ];
    if (!options || options.includeLogs !== false) {
      const logsMd = fbFormatTextAttachmentsMd();
      if (logsMd) parts.push(logsMd);
    }
    if (includeEnv) {
      parts.push(`## ${t('fb.mdEnvHeading')}\n${formatSiteEnvLines()}`);
    }
    return parts.join('\n\n');
  }

  function composeSiteIssueUrl(labels, title, body) {
    const params = new URLSearchParams();
    params.set('labels', labels.join(','));
    params.set('title', title);
    params.set('body', body);
    return `${FB_ISSUES_NEW_URL}?${params.toString()}`;
  }

  function buildSiteIssueUrl() {
    const cfg = FB_KIND_CONFIG[fbState.kind] || FB_KIND_CONFIG.bug;
    const title = buildSiteFeedbackTitle();
    const body = buildSiteFeedbackMarkdown({ includeLogs: true });
    const direct = composeSiteIssueUrl(cfg.labels, title, body);
    if (direct.length <= FB_MAX_URL_LENGTH) return direct;

    const notice = t('fb.truncateNotice');
    if (fbState.attachments.some((a) => a.kind === 'text')) {
      const withoutLogs = buildSiteFeedbackMarkdown({ includeLogs: false });
      const candidateWithoutLogs = composeSiteIssueUrl(cfg.labels, title, `${withoutLogs}\n\n${notice}`);
      if (candidateWithoutLogs.length <= FB_MAX_URL_LENGTH) return candidateWithoutLogs;
    }

    const includeEnv = fbIncludeEnv ? fbIncludeEnv.checked : true;
    const desc = (fbDescInput?.value || '').trim();
    const prefix = `## ${t('fb.mdKindHeading')}\n${t(cfg.labelKey)}\n\n## ${t('fb.mdDescHeading')}\n`;
    const suffix = includeEnv
      ? `\n\n${notice}\n\n## ${t('fb.mdEnvHeading')}\n${formatSiteEnvLines()}`
      : `\n\n${notice}`;

    let lo = 0;
    let hi = desc.length;
    let best = composeSiteIssueUrl(cfg.labels, title, `${prefix}${suffix}`);
    if (best.length > FB_MAX_URL_LENGTH) {
      return composeSiteIssueUrl(cfg.labels, title, notice);
    }
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const cut = desc.slice(0, mid).trimEnd();
      const candidate = composeSiteIssueUrl(cfg.labels, title, cut ? `${prefix}${cut}…${suffix}` : `${prefix}${suffix}`);
      if (candidate.length <= FB_MAX_URL_LENGTH) {
        best = candidate;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  }

  function renderSiteAttachments() {
    if (!fbAttList) return;
    if (fbAttCounter) fbAttCounter.textContent = `${fbState.attachments.length} / ${FB_MAX_ATTACHMENTS}`;
    if (fbDropzone) {
      fbDropzone.classList.toggle('is-dragover', fbState.dragOver);
      fbDropzone.classList.toggle('is-full', fbState.attachments.length >= FB_MAX_ATTACHMENTS);
    }
    if (fbDropzoneTitle) {
      fbDropzoneTitle.textContent = t(fbState.dragOver ? 'fb.dropTitleActive' : 'fb.dropTitle');
    }
    if (fbFileInput) {
      fbFileInput.disabled = fbState.submitting || fbState.attachments.length >= FB_MAX_ATTACHMENTS;
    }

    fbAttList.innerHTML = '';
    if (!fbState.attachments.length) {
      fbAttList.hidden = true;
      return;
    }

    fbAttList.hidden = false;
    fbState.attachments.forEach((item) => {
      const card = document.createElement('div');
      card.className = `fb-att-card ${item.kind === 'image' ? 'is-image' : 'is-text'}`;

      if (item.kind === 'image') {
        const thumbWrap = document.createElement('div');
        thumbWrap.className = 'fb-att-thumb-wrap';
        if (item.previewUrl) {
          const img = document.createElement('img');
          img.src = item.previewUrl;
          img.alt = item.name;
          img.className = 'fb-att-thumb';
          thumbWrap.appendChild(img);
        }
        card.appendChild(thumbWrap);
      } else {
        const iconBox = document.createElement('div');
        iconBox.className = 'fb-att-file-icon';
        iconBox.setAttribute('aria-hidden', 'true');
        iconBox.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>';
        card.appendChild(iconBox);
      }

      const meta = document.createElement('div');
      meta.className = 'fb-att-meta';

      const nameEl = document.createElement('div');
      nameEl.className = 'fb-att-name';
      nameEl.title = item.name;
      nameEl.textContent = item.name;
      meta.appendChild(nameEl);

      const subEl = document.createElement('div');
      subEl.className = 'fb-att-sub';
      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'mono';
      sizeSpan.textContent = fbFormatSize(item.size);
      subEl.appendChild(sizeSpan);

      if (item.kind === 'image' && item.compressed) {
        const badge = document.createElement('span');
        badge.className = 'fb-att-badge is-accent';
        badge.textContent = t('fb.badgeCompressed');
        subEl.appendChild(badge);
      } else if (item.kind === 'text') {
        const badge = document.createElement('span');
        badge.className = 'fb-att-badge is-ok';
        badge.textContent = t('fb.badgeSanitized');
        subEl.appendChild(badge);
      }
      meta.appendChild(subEl);

      if (item.kind === 'image') {
        const copyImgBtn = document.createElement('button');
        copyImgBtn.type = 'button';
        copyImgBtn.className = 'fb-copy-img-btn';
        copyImgBtn.disabled = fbState.submitting;
        copyImgBtn.textContent = t(fbState.copiedImageId === item.id ? 'fb.copiedImage' : 'fb.copyImage');
        copyImgBtn.addEventListener('click', async () => {
          const res = await fbCopyImageToClipboard(item.file);
          if (!res.ok) {
            fbState.fallbackHintKey = res.key || 'fb.copyImageFailed';
            syncFeedbackModalUI();
            return;
          }
          fbState.copiedImageId = item.id;
          syncFeedbackModalUI();
          clearTimeout(fbImgCopyTimer);
          fbImgCopyTimer = setTimeout(() => {
            fbState.copiedImageId = null;
            syncFeedbackModalUI();
          }, 1800);
        });
        meta.appendChild(copyImgBtn);
      }

      card.appendChild(meta);

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'fb-att-remove';
      rmBtn.disabled = fbState.submitting;
      rmBtn.setAttribute('aria-label', `${t('fb.removeAtt')} ${item.name}`);
      rmBtn.textContent = '×';
      rmBtn.addEventListener('click', () => {
        fbRevokeItem(item);
        fbState.attachments = fbState.attachments.filter((a) => a.id !== item.id);
        fbState.attErrorKey = null;
        fbState.attErrorFile = '';
        syncFeedbackModalUI();
      });
      card.appendChild(rmBtn);

      fbAttList.appendChild(card);
    });
  }

  function syncFeedbackModalUI() {
    const cfg = FB_KIND_CONFIG[fbState.kind] || FB_KIND_CONFIG.bug;
    const hasEndpoint = Boolean(getFeedbackEndpoint());

    if (fbFormView) fbFormView.hidden = Boolean(fbState.submitted);
    if (fbSuccessView) fbSuccessView.hidden = !fbState.submitted;

    if (fbState.submitted) {
      if (fbSuccessDesc) {
        fbSuccessDesc.textContent = fbState.submitted.uploadedImagesCount > 0
          ? t('fb.successDescWithImg').replace('{n}', String(fbState.submitted.uploadedImagesCount))
          : t('fb.successDescNoImg');
      }
      if (fbSuccessIssueLink) fbSuccessIssueLink.href = fbState.submitted.issueUrl;
      if (fbSuccessIssueNum) fbSuccessIssueNum.textContent = `Issue #${fbState.submitted.issueNumber}`;
      if (fbSuccessIssueUrl) fbSuccessIssueUrl.textContent = fbState.submitted.issueUrl;
      return;
    }

    fbKindBtns.forEach((btn) => {
      btn.setAttribute('aria-checked', String(btn.dataset.fbKind === fbState.kind));
      btn.disabled = fbState.submitting;
    });
    if (fbPrefixHint) fbPrefixHint.textContent = (state.lang === 'en' ? cfg.prefixEn : cfg.prefixZh).trim();
    if (fbTitleInput) {
      fbTitleInput.placeholder = t(cfg.phTitleKey);
      fbTitleInput.disabled = fbState.submitting;
    }
    if (fbDescInput) {
      fbDescInput.placeholder = t(cfg.phDescKey);
      fbDescInput.disabled = fbState.submitting;
    }
    if (fbIncludeEnv) fbIncludeEnv.disabled = fbState.submitting;
    if (fbCloseBtn) {
      fbCloseBtn.setAttribute('aria-label', t('fb.closeLabel'));
      fbCloseBtn.disabled = fbState.submitting;
    }
    if (fbEnvToggle) {
      fbEnvToggle.setAttribute('aria-expanded', String(fbState.previewOpen));
      fbEnvToggle.textContent = t(fbState.previewOpen ? 'fb.previewHide' : 'fb.previewShow');
    }
    if (fbEnvPreview) {
      fbEnvPreview.hidden = !fbState.previewOpen;
      fbEnvPreview.textContent = formatSiteEnvLines();
    }
    if (fbError && !fbError.hidden) {
      fbError.textContent = t('fb.emptyHint');
    }
    if (fbPasteStatus) {
      if (fbState.pasteNames) {
        fbPasteStatus.hidden = false;
        fbPasteStatus.textContent = `✓ ${t('fb.pasteAdded')}${fbState.pasteNames}`;
      } else {
        fbPasteStatus.hidden = true;
      }
    }
    if (fbAttError) {
      if (fbState.attErrorKey) {
        fbAttError.hidden = false;
        const msg = t(fbState.attErrorKey);
        fbAttError.textContent = fbState.attErrorFile ? `${fbState.attErrorFile}: ${msg}` : msg;
      } else {
        fbAttError.hidden = true;
      }
    }
    if (fbFallbackHint) {
      if (fbState.fallbackHintKey) {
        fbFallbackHint.hidden = false;
        fbFallbackHint.textContent = t(fbState.fallbackHintKey);
      } else {
        fbFallbackHint.hidden = true;
      }
    }
    if (fbGatewayError && fbGatewayErrorText) {
      if (fbState.gatewayErrorCustom || fbState.gatewayErrorKey) {
        fbGatewayError.hidden = false;
        fbGatewayErrorText.textContent = fbState.gatewayErrorCustom || t(fbState.gatewayErrorKey);
      } else {
        fbGatewayError.hidden = true;
      }
    }
    if (fbFooterNote) {
      fbFooterNote.textContent = t(hasEndpoint ? 'fb.footerNoteDirect' : 'fb.footerNote');
    }
    if (fbManualGithubBtn) {
      fbManualGithubBtn.hidden = !hasEndpoint;
      fbManualGithubBtn.disabled = fbState.submitting;
      fbManualGithubBtn.textContent = t('fb.manualGithub');
    }
    if (fbCopyBtn) fbCopyBtn.disabled = fbState.submitting;
    if (fbSubmitBtn) {
      fbSubmitBtn.disabled = fbState.submitting;
      if (fbState.submitting) {
        fbSubmitBtn.textContent = t('fb.submitting');
      } else {
        fbSubmitBtn.textContent = t(hasEndpoint ? 'fb.submitDirect' : 'fb.submitGithub');
      }
    }

    renderSiteAttachments();
  }

  function openFeedbackModal() {
    if (!fbModal) return;
    fbState.open = true;
    fbModal.hidden = false;
    if (fbError) fbError.hidden = true;
    syncFeedbackModalUI();
    requestAnimationFrame(() => fbTitleInput?.focus());
  }

  function closeFeedbackModal() {
    if (!fbModal || !fbState.open || fbState.submitting) return;
    if (fbState.submitted) fbResetForm();
    fbState.open = false;
    fbModal.hidden = true;
  }

  function handleSiteGitHubFallback() {
    const hasTitle = Boolean(fbTitleInput?.value.trim());
    const hasDesc = Boolean(fbDescInput?.value.trim());
    if (!hasTitle && !hasDesc) {
      if (fbError) {
        fbError.textContent = t('fb.emptyHint');
        fbError.hidden = false;
      }
      fbTitleInput?.focus();
      return;
    }
    if (fbError) fbError.hidden = true;
    const url = buildSiteIssueUrl();
    window.open(url, '_blank', 'noopener,noreferrer');

    const imgs = fbState.attachments.filter((a) => a.kind === 'image');
    if (imgs.length === 1) {
      fbCopyImageToClipboard(imgs[0].file).then((res) => {
        fbState.fallbackHintKey = res.ok ? 'fb.fallbackSingleOk' : 'fb.fallbackSingleFail';
        syncFeedbackModalUI();
      });
    } else if (imgs.length > 1) {
      fbState.fallbackHintKey = 'fb.fallbackMulti';
      syncFeedbackModalUI();
    } else {
      fbState.fallbackHintKey = null;
      syncFeedbackModalUI();
    }
  }

  async function handleSiteDirectSubmit(endpoint) {
    if (fbState.submitting) return;
    const rawTitle = (fbTitleInput?.value || '').replace(/\s+/g, ' ').trim();
    const rawDesc = (fbDescInput?.value || '').trim();
    if (!rawTitle && !rawDesc) {
      if (fbError) {
        fbError.textContent = t('fb.emptyHint');
        fbError.hidden = false;
      }
      fbTitleInput?.focus();
      return;
    }
    if (fbError) fbError.hidden = true;
    fbState.gatewayErrorKey = null;
    fbState.gatewayErrorCustom = '';
    fbState.fallbackHintKey = null;
    fbState.submitting = true;
    syncFeedbackModalUI();

    const cfg = FB_KIND_CONFIG[fbState.kind] || FB_KIND_CONFIG.bug;
    let derivedTitle = rawTitle;
    if (!derivedTitle && rawDesc) {
      const firstLine = rawDesc.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).find(Boolean) || rawDesc;
      derivedTitle = firstLine.slice(0, 48).trimEnd();
    }
    const finalTitle = derivedTitle.slice(0, 160);
    const finalBody = (rawDesc || derivedTitle).slice(0, 6000);

    const formData = new FormData();
    formData.append('category', cfg.category);
    formData.append('title', finalTitle);
    formData.append('body', finalBody);
    if (fbIncludeEnv ? fbIncludeEnv.checked : true) {
      formData.append('environment', formatSiteEnvLines().slice(0, 1500));
    }
    formData.append('website', fbHoneypotInput ? fbHoneypotInput.value : '');
    fbState.attachments.slice(0, FB_MAX_ATTACHMENTS).forEach((item) => {
      formData.append('attachments', item.file, item.name);
    });

    try {
      const res = await fetch(endpoint, { method: 'POST', body: formData });
      let data = null;
      try { data = await res.json(); } catch {}
      if ((res.ok || res.status === 200 || res.status === 201) && data && data.ok === true && typeof data.issueNumber === 'number' && typeof data.issueUrl === 'string' && /^https:\/\//i.test(data.issueUrl)) {
        fbState.submitting = false;
        fbState.submitted = {
          issueNumber: data.issueNumber,
          issueUrl: data.issueUrl,
          uploadedImagesCount: typeof data.uploadedImagesCount === 'number' ? data.uploadedImagesCount : 0,
        };
        syncFeedbackModalUI();
        return;
      }
      const serverErr = data && typeof data.error === 'string' ? data.error.trim() : '';
      fbState.submitting = false;
      if (serverErr) {
        fbState.gatewayErrorCustom = serverErr;
        fbState.gatewayErrorKey = null;
      } else if (res.status === 429 || (data && data.code === 'RATE_LIMITED')) {
        fbState.gatewayErrorKey = 'fb.gwRateLimited';
      } else if (res.status >= 500) {
        fbState.gatewayErrorKey = 'fb.gwServerErr';
      } else {
        fbState.gatewayErrorKey = 'fb.gwGenericErr';
      }
      syncFeedbackModalUI();
    } catch {
      fbState.submitting = false;
      fbState.gatewayErrorKey = 'fb.gwNetworkErr';
      fbState.gatewayErrorCustom = '';
      syncFeedbackModalUI();
    }
  }

  document.querySelectorAll('[data-feedback-trigger]').forEach((trigger) => {
    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      openFeedbackModal();
    });
  });

  fbCloseBtn?.addEventListener('click', closeFeedbackModal);
  fbSuccessCloseBtn?.addEventListener('click', closeFeedbackModal);
  fbSubmitAnotherBtn?.addEventListener('click', () => {
    fbResetForm();
    requestAnimationFrame(() => fbTitleInput?.focus());
  });
  fbModal?.addEventListener('click', (e) => {
    if (e.target === fbModal) closeFeedbackModal();
  });
  fbDialog?.addEventListener('dragover', (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault();
  });
  fbDialog?.addEventListener('drop', (e) => {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) e.preventDefault();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && fbState.open) {
      e.preventDefault();
      closeFeedbackModal();
    }
  });
  window.addEventListener('resize', () => {
    if (fbState.open) syncFeedbackModalUI();
  }, { passive: true });

  window.addEventListener('paste', (e) => {
    if (!fbState.open || fbState.submitted || fbState.submitting) return;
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
    const used = new Set(fbState.attachments.map((a) => a.name.toLowerCase()));
    const renamed = rawImgs.map((f) => {
      const mime = (f.type || 'image/png').toLowerCase();
      if (mime === 'image/svg+xml') return f;
      return new File([f], fbNextScreenshotName(mime, used), { type: mime, lastModified: f.lastModified || Date.now() });
    });
    void fbAddIncomingFiles(renamed, { fromPaste: true });
  });

  fbDropzone?.addEventListener('click', () => {
    if (!fbState.submitting && fbState.attachments.length < FB_MAX_ATTACHMENTS) {
      fbFileInput?.click();
    }
  });
  fbDropzone?.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !fbState.submitting && fbState.attachments.length < FB_MAX_ATTACHMENTS) {
      e.preventDefault();
      fbFileInput?.click();
    }
  });
  fbDropzone?.addEventListener('dragenter', (e) => {
    e.preventDefault();
    e.stopPropagation();
    fbDragDepth += 1;
    fbState.dragOver = true;
    syncFeedbackModalUI();
  });
  fbDropzone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!fbState.dragOver) {
      fbState.dragOver = true;
      syncFeedbackModalUI();
    }
  });
  fbDropzone?.addEventListener('dragleave', (e) => {
    e.preventDefault();
    e.stopPropagation();
    fbDragDepth = Math.max(0, fbDragDepth - 1);
    if (fbDragDepth === 0) {
      fbState.dragOver = false;
      syncFeedbackModalUI();
    }
  });
  fbDropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    fbDragDepth = 0;
    fbState.dragOver = false;
    syncFeedbackModalUI();
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      void fbAddIncomingFiles(e.dataTransfer.files);
    }
  });

  fbFileInput?.addEventListener('change', (e) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length) void fbAddIncomingFiles(files);
  });

  fbKindBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (fbState.submitting) return;
      fbState.kind = btn.dataset.fbKind || 'bug';
      syncFeedbackModalUI();
    });
  });

  fbEnvToggle?.addEventListener('click', () => {
    fbState.previewOpen = !fbState.previewOpen;
    syncFeedbackModalUI();
  });

  [fbTitleInput, fbDescInput].forEach((input) => {
    input?.addEventListener('input', () => {
      if (fbError && !fbError.hidden) fbError.hidden = true;
      if (fbState.gatewayErrorKey || fbState.gatewayErrorCustom) {
        fbState.gatewayErrorKey = null;
        fbState.gatewayErrorCustom = '';
        syncFeedbackModalUI();
      }
    });
  });

  async function copySiteMarkdown() {
    const md = buildSiteFeedbackMarkdown({ includeLogs: true });
    try {
      await navigator.clipboard.writeText(md);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = md;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    showToast(t('fb.copiedToast'));
  }

  fbCopyBtn?.addEventListener('click', copySiteMarkdown);
  fbGatewayFallbackCopy?.addEventListener('click', copySiteMarkdown);
  fbManualGithubBtn?.addEventListener('click', handleSiteGitHubFallback);
  fbGatewayFallbackGithub?.addEventListener('click', handleSiteGitHubFallback);

  fbSubmitBtn?.addEventListener('click', () => {
    const endpoint = getFeedbackEndpoint();
    if (endpoint) {
      void handleSiteDirectSubmit(endpoint);
    } else {
      handleSiteGitHubFallback();
    }
  });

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
    syncFeedbackModalUI();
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

  setExplainIndex(0);
  applyLanguage();
  syncNavOnScroll();
  window.addEventListener('load', () => {
    setActiveNav(state.activeNav);
    runHeroReel(0);
  });
  document.fonts?.ready?.then(() => setActiveNav(state.activeNav));
})();
