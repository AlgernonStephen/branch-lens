export const visualDiffScript = String.raw`
(() => {
  const find = (selector, root = document) => root.querySelector(selector);
  const all = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const byId = id => document.getElementById(id);
  const report = JSON.parse(byId('bl-report-data').textContent);
  const spots = new Map(report.spots.map(spot => [String(spot.id), spot]));
  const html = document.documentElement;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const scrollBehavior = () => reducedMotion.matches ? 'instant' : 'smooth';

  function readLocal(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      // 隐私模式与本地文件限制下，当前报告会话仍保留状态。
      return null;
    }
  }

  function saveLocal(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // 不影响当前报告会话的主题切换和审阅。
    }
  }

  const themeToggle = byId('theme-toggle');
  const themeKey = 'branch-lens:visual-report:theme';
  function setTheme(theme) {
    const dark = theme === 'dark';
    html.dataset.theme = dark ? 'dark' : 'light';
    themeToggle.textContent = dark ? '切换浅色' : '切换深色';
    themeToggle.setAttribute('aria-pressed', String(dark));
  }
  setTheme(readLocal(themeKey));
  themeToggle.addEventListener('click', () => {
    setTheme(html.dataset.theme === 'dark' ? 'light' : 'dark');
    saveLocal(themeKey, html.dataset.theme);
  });

  const filters = { kind: '', review: '', file: '' };
  const cards = all('[data-spot-id]');
  const rows = all('[data-file-category]');
  const fileSearch = byId('file-search');
  const storageKey = 'branch-lens:visual-report:review:' +
    JSON.stringify([report.repoName, report.baseSha, report.targetSha, report.route]);
  const reviews = new Map();
  let savedReviews;
  try {
    savedReviews = JSON.parse(readLocal(storageKey));
  } catch {
    savedReviews = null;
  }
  for (const id of spots.keys()) {
    const entry = savedReviews?.[id];
    const status = entry?.status === 'approved' || entry?.status === 'question' ? entry.status : 'pending';
    reviews.set(id, { status, note: typeof entry?.note === 'string' ? entry.note : '' });
  }

  function filterSpots() {
    let visible = 0;
    for (const card of cards) {
      const { kind, spotId } = card.dataset;
      card.hidden = Boolean((filters.kind && kind !== filters.kind) ||
        (filters.review && reviews.get(spotId).status !== filters.review));
      if (!card.hidden) visible++;
    }
    byId('no-spots').hidden = !cards.length || visible > 0;
  }

  function filterFiles() {
    if (!fileSearch) return;
    const term = fileSearch.value.trim().toLowerCase();
    let visible = 0;
    for (const row of rows) {
      row.hidden = Boolean((filters.file && row.dataset.fileCategory !== filters.file) ||
        !find('[data-file-path]', row).textContent.toLowerCase().includes(term));
      if (!row.hidden) visible++;
    }
    byId('no-files').hidden = visible > 0;
  }

  function setFilter(key, value) {
    filters[key] = value;
    for (const button of all('[data-filter="' + key + '"] button')) {
      button.setAttribute('aria-pressed', String(button.dataset.value === value));
    }
    if (key === 'file') filterFiles();
    else filterSpots();
  }

  for (const group of all('[data-filter]')) {
    for (const button of all('button', group)) {
      button.addEventListener('click', () => setFilter(group.dataset.filter, button.dataset.value));
    }
  }
  fileSearch?.addEventListener('input', filterFiles);

  function reviewCounts() {
    let approved = 0, question = 0;
    for (const { status } of reviews.values()) {
      if (status === 'approved') approved++;
      if (status === 'question') question++;
    }
    return { approved, question, pending: reviews.size - approved - question };
  }

  function updateProgress() {
    const { approved, question } = reviewCounts();
    byId('review-progress').textContent = '已审阅 ' + (approved + question) + ' / ' + report.spots.length;
  }

  function saveReviews() {
    saveLocal(storageKey, JSON.stringify(Object.fromEntries(reviews)));
  }

  for (const card of cards) {
    const review = reviews.get(card.dataset.spotId);
    const buttons = all('[data-status]', card);
    const note = find('textarea', card);
    function showStatus() {
      for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.status === review.status));
    }
    for (const button of buttons) {
      button.addEventListener('click', () => {
        const status = button.dataset.status;
        review.status = review.status === status ? 'pending' : status;
        saveReviews();
        showStatus();
        updateProgress();
        filterSpots();
      });
    }
    note.value = review.note;
    note.addEventListener('input', () => {
      review.note = note.value;
      saveReviews();
    });
    showStatus();
  }
  updateProgress();

  function escapeMarkdown(value) {
    return String(value).replace(/[\\\x60*_{}\[\]()<>#!|&~]/g, '\\$&');
  }
  const singleLine = value => escapeMarkdown(value).replace(/\s+/g, ' ');
  function feedbackMarkdown() {
    const { approved, question, pending } = reviewCounts();
    const detail = [];
    for (const [id, review] of reviews) {
      const note = review.note.trim();
      if (review.status !== 'question' && !note) continue;
      const spot = spots.get(id);
      const status = { approved: '已通过', question: '有疑问', pending: '待审阅' }[review.status];
      detail.push('### #' + id + ' ' + singleLine(spot.title) + '（' + status + '）', '',
        '- 差异：' + singleLine(spot.summary));
      if (spot.relatedFiles.length) detail.push('- 关联文件：' + spot.relatedFiles.map(singleLine).join('、'));
      if (note) detail.push('', ...escapeMarkdown(note).split(/\r?\n/).map(line => '> ' + line));
      detail.push('');
    }
    return [
      '# BranchLens 差异审阅反馈', '', '- 仓库：' + singleLine(report.repoName),
      '- 分支：' + singleLine(report.baseRef) + ' (' + singleLine(report.baseSha.slice(0, 7)) + ') ⇄ ' +
        singleLine(report.targetRef) + ' (' + singleLine(report.targetSha.slice(0, 7)) + ')',
      '- 路由：' + singleLine(report.route),
      '- 已通过 ' + approved + ' · 有疑问 ' + question + ' · 待审阅 ' + pending, '',
      ...(detail.length ? detail : ['没有有疑问或带备注的差异点。'])
    ].join('\n');
  }

  const copy = byId('copy-feedback');
  copy?.addEventListener('click', async () => {
    const text = feedbackMarkdown();
    const output = byId('feedback-text');
    const status = byId('copy-status');
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      // file:// 环境可改用下面的选区复制。
    }
    if (!copied) {
      output.value = text;
      output.hidden = false;
      output.focus();
      output.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
    }
    output.hidden = copied;
    if (copied) copy.focus();
    status.hidden = false;
    status.textContent = copied ? '已复制 Markdown 审阅反馈。' : '已选中审阅反馈，请按 Ctrl+C 或 ⌘C 复制。';
  });

  for (const swatch of all('[data-swatch]')) {
    // CSSOM 只解析单个颜色属性，拒绝声明、样式或 URL 注入。
    swatch.style.backgroundColor = swatch.dataset.swatch;
  }

  const stage = find('.stage');
  if (!stage) return;
  for (const image of all('[data-image]', stage)) image.src = report.images[image.dataset.image].dataUri;

  const tabs = all('[role="tab"]', stage);
  function showTab(tab) {
    for (const item of tabs) {
      const active = item === tab;
      item.setAttribute('aria-selected', String(active));
      item.tabIndex = active ? 0 : -1;
      byId(item.getAttribute('aria-controls')).hidden = !active;
    }
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => showTab(tab));
    tab.addEventListener('keydown', event => {
      const move = {
        ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
        Home: 0, End: tabs.length - 1
      }[event.key];
      if (move === undefined) return;
      event.preventDefault();
      showTab(tabs[move]);
      tabs[move].focus();
    });
  });

  const range = byId('curtain-range');
  const curtain = find('.curtain', stage);
  const handle = find('.curtain-bar', curtain);
  const rangeOutput = find('output', stage);
  function updateCurtain() {
    const value = range.value + '%';
    curtain.style.setProperty('--split', value);
    rangeOutput.value = value;
  }
  function slideTo(event) {
    const rect = curtain.getBoundingClientRect();
    range.value = String(Math.round((event.clientX - rect.left) / rect.width * 100));
    updateCurtain();
  }
  range.addEventListener('input', updateCurtain);
  handle.addEventListener('pointerdown', event => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    slideTo(event);
  });
  handle.addEventListener('pointermove', event => {
    if (handle.hasPointerCapture(event.pointerId)) slideTo(event);
  });
  byId('mask-only')?.addEventListener('change', event => {
    find('.heat', stage).classList.toggle('is-mask', event.target.checked);
  });

  const marks = all('[data-mark]', stage);
  const jumps = all('[data-locate]', stage);
  const markToggle = byId('show-marks');
  markToggle?.addEventListener('change', () => stage.classList.toggle('hide-marks', !markToggle.checked));
  function hover(id) {
    for (const mark of marks) {
      mark.classList.toggle('is-hovered', mark.dataset.mark === id);
      mark.toggleAttribute('data-hovered', mark.dataset.mark === id);
    }
  }
  function selectSpot(id) {
    for (const mark of marks) {
      const selected = mark.dataset.mark === id;
      mark.classList.toggle('is-selected', selected);
      mark.setAttribute('aria-pressed', String(selected));
    }
    for (const jump of jumps) jump.setAttribute('aria-pressed', String(jump.dataset.locate === id));
  }
  function jumpToCard(id) {
    selectSpot(id);
    const card = byId('spot-card-' + id);
    if (card.hidden) {
      setFilter('kind', '');
      setFilter('review', '');
    }
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    card.classList.remove('pulse');
    requestAnimationFrame(() => requestAnimationFrame(() => card.classList.add('pulse')));
  }
  function locateMark(id, returnFromCard = false) {
    showTab(byId('tab-pair'));
    markToggle.checked = true;
    stage.classList.remove('hide-marks');
    selectSpot(id);
    const pane = find('#panel-pair .stage-window', stage);
    const mark = marks.find(item => item.dataset.mark === id && pane.contains(item));
    const offset = mark.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
    if (returnFromCard) stage.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    pane.scrollTo({ top: offset - Math.min(100, pane.clientHeight / 4), behavior: scrollBehavior() });
    if (returnFromCard) mark.focus({ preventScroll: true });
  }
  for (const mark of marks) {
    const id = mark.dataset.mark;
    mark.addEventListener('pointerenter', () => hover(id));
    mark.addEventListener('pointerleave', () => hover());
    mark.addEventListener('focus', () => hover(id));
    mark.addEventListener('blur', () => hover());
    mark.addEventListener('click', () => jumpToCard(id));
  }
  for (const jump of jumps) jump.addEventListener('click', () => locateMark(jump.dataset.locate));
  for (const jump of all('[data-return]')) jump.addEventListener('click', () => locateMark(jump.dataset.return, true));

  function drawCrop(canvas, image, box, outline) {
    const w = image.naturalWidth, h = image.naturalHeight;
    const dpr = devicePixelRatio || 1;
    const width = Math.round(canvas.clientWidth * dpr), height = Math.round(canvas.clientHeight * dpr);
    if (!width || !height) return;
    canvas.width = width;
    canvas.height = height;
    const x = box.x * w, y = box.y * h, bw = box.width * w, bh = box.height * h;
    const ratio = width / height;
    const pad = Math.max(18, Math.min(75, Math.max(bw, bh) * .14));
    const cropW = Math.min(w, Math.max(155, bw + pad * 2, (bh + pad * 2) * ratio));
    const cropH = Math.min(h, Math.max(95, bh + pad * 2, cropW / ratio));
    const sx = Math.max(0, Math.min(w - cropW, x + bw / 2 - cropW / 2));
    const sy = Math.max(0, Math.min(h - cropH, y + bh / 2 - cropH / 2));
    const scale = Math.min(width / cropW, height / cropH);
    const dx = (width - cropW * scale) / 2, dy = (height - cropH * scale) / 2;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, sx, sy, cropW, cropH, dx, dy, cropW * scale, cropH * scale);
    if (outline) {
      ctx.strokeStyle = '#ff3853';
      ctx.lineWidth = Math.max(1, 1.5 * dpr);
      ctx.strokeRect(dx + (x - sx) * scale, dy + (y - sy) * scale, bw * scale, bh * scale);
    }
  }

  const activeCrops = new Set();
  const images = { a: byId('imgA'), b: byId('imgB') };
  function paint(canvas) {
    const { normBoxA, normBoxB } = spots.get(canvas.closest('[data-spot-id]').dataset.spotId);
    const side = canvas.dataset.crop;
    const image = images[side];
    const ownBox = side === 'a' ? normBoxA : normBoxB;
    if (image.naturalWidth) drawCrop(canvas, image, ownBox || normBoxA || normBoxB, Boolean(ownBox));
  }
  const resize = new ResizeObserver(entries => {
    for (const { target } of entries) if (activeCrops.has(target)) paint(target);
  });
  const nearby = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) {
        activeCrops.add(target);
        resize.observe(target);
        paint(target);
      } else {
        activeCrops.delete(target);
        resize.unobserve(target);
        target.width = target.height = 1;
      }
    }
  }, { rootMargin: '160px' });
  for (const canvas of all('[data-crop]')) nearby.observe(canvas);
  for (const image of Object.values(images)) image.addEventListener('load', () => activeCrops.forEach(paint));
})();
`;
