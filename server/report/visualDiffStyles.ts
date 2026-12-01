export const visualDiffStyles = `
:root {
  color-scheme: light;
  --bg: #edf1f8; --surface: rgba(255,255,255,.76); --ink: #1d1d1f; --muted: #494950;
  --accent: #0071e3; --redline: #d70015; --logo-trunk: #121722; --logo-branch: #0071E3;
  --rule: rgba(18, 32, 62, .15); --tint: rgba(0, 113, 227, .09); --rim: rgba(255,255,255,.9);
  --glow: #dceafd; --shadow: 0 1px 2px #2639600b, 0 16px 40px -24px #26396055;
  --good: #167043; --warn: #8b4c02; --back: #6d66bf; --minor: #69798f;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #08090d; --surface: rgba(30,34,44,.78); --ink: #f5f5f7; --muted: #c8c8d4;
  --accent: #2997ff; --redline: #ff453a; --logo-trunk: #F5F7FA; --logo-branch: #1A8CFF;
  --rule: rgba(255,255,255,.16); --tint: rgba(41,151,255,.16); --rim: rgba(255,255,255,.12);
  --glow: #15253c; --shadow: 0 16px 40px -24px #000d;
  --good: #79d8aa; --warn: #ffc47d; --back: #a59af6; --minor: #a4b1c5;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html { scroll-behavior: smooth; }
body {
  margin: 0; color: var(--ink); font: 15px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
  background: radial-gradient(ellipse 68rem 31rem at 76% 0, var(--glow), transparent), var(--bg);
}
h1, h2, h3, p, figure { margin: 0; }
h1 { font-size: clamp(1.8rem, 4.6vw, 3.35rem); line-height: 1.13; letter-spacing: -.045em; }
h2, h3 { font-size: 1.22rem; line-height: 1.3; letter-spacing: -.015em; }
ul { margin: .65rem 0 0; padding-inline-start: 1.35rem; }
p + p { margin-top: .6rem; }
a { color: var(--accent); text-underline-offset: .18em; }
button, input, textarea { font: inherit; color: inherit; }
button, input[type="checkbox"], input[type="range"], summary { cursor: pointer; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
button, .input {
  padding: .34rem .72rem; background: var(--surface); border: 1px solid var(--rule); border-radius: .7rem;
}
button { transition: background-color 160ms, border-color 160ms; }
button:hover, button[aria-selected="true"], button[aria-pressed="true"] { background: var(--tint); border-color: var(--accent); }
button[aria-selected="true"], button[aria-pressed="true"] { font-weight: 640; }
code, .git, .metric { font-family: ui-monospace, "SFMono-Regular", Consolas, monospace; }
small, .small, .badge, figcaption, nav, footer { font-size: .87rem; }
small, .muted, figcaption, footer { color: var(--muted); }
main, .header-inner, footer { width: min(1344px, calc(100% - 64px)); margin-inline: auto; }
main { display: grid; gap: 28px; padding-block: 32px 38px; }
.masthead { border-bottom: 1px solid var(--rule); background: var(--surface); }
.header-inner { display: flex; align-items: center; gap: 20px; min-height: 68px; }
.brand { display: flex; align-items: center; gap: 9px; font-weight: 710; white-space: nowrap; }
.brand svg, footer svg { width: 34px; height: 34px; flex: none; }
nav { display: flex; gap: clamp(.6rem, 2vw, 1.9rem); margin-inline-start: auto; }
nav a { color: var(--muted); text-decoration: none; white-space: nowrap; }
nav a:hover { color: var(--accent); }
.hero { display: grid; gap: 15px; }
.repo { font-size: 1.22rem; font-weight: 650; }
.branch-pair { display: flex; flex-wrap: wrap; align-items: center; gap: .35rem .8rem; color: var(--muted); }
.branch-pair strong { color: var(--ink); }
.meta, .tags, .controls, .filters, .crop-pair, .footer-inner {
  display: flex; flex-wrap: wrap; align-items: center; gap: .45rem .65rem;
}
.meta time { color: var(--muted); }
.badge { display: inline-block; border-radius: 999px; background: var(--tint); padding: .1rem .58rem; }
.notice { padding: .65rem 1rem; border: 1px solid var(--rule); border-inline-start: 3px solid var(--accent); border-radius: .65rem; }
.glass {
  background: var(--surface); border: 1px solid var(--rim); border-radius: 1.15rem;
  box-shadow: var(--shadow), 0 0 0 1px var(--rule);
}
.pad { padding: clamp(16px, 2vw, 26px); }
.kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
.kpi { padding: 16px 20px; }
.kpi h2 { font-size: .87rem; font-weight: 620; color: var(--muted); }
.metric { display: block; font-family: inherit; font-weight: 680;
  font-size: clamp(1.25rem, 2.5vw, 2.1rem); line-height: 1.25; margin-block: .3rem; letter-spacing: -.045em; }
.bar { display: flex; min-width: 3.2rem; height: 5px; border-radius: 100px; background: var(--rule); overflow: hidden; }
.bar i { background: var(--accent); }
.bar .back { background: var(--back); }
.bar .minor { background: var(--minor); }
.add { color: var(--good); }
.del { color: var(--redline); }
.bar .add { background: var(--good); }
.bar .del { background: var(--redline); }
.headline, .section-head { display: flex; align-items: center; flex-wrap: wrap; gap: .45rem 1rem; justify-content: space-between; margin-bottom: .85rem; }
.overview-cols { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 24px; }
.highlights { list-style: none; padding: 0; }
.highlights li { padding-block: .55rem; border-bottom: 1px solid var(--rule); }
.highlights li:last-child { border: 0; }
.highlights p, .spot-content p { max-width: 70ch; }
.controls + .controls, .controls + .filters, .filters + .controls { margin-top: .6rem; }
.controls-spaced { justify-content: space-between; }
[role="tablist"] button { border-radius: .55rem; }
.filters button, .jump-list button { border-radius: 100px; }
.stage-window { margin-top: 1rem; max-height: min(78vh, 900px); overflow: auto; border-radius: .65rem; }
.shot-pair, .side-by-side, .crop-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
figcaption { margin-bottom: .3rem; font-weight: 630; }
.shot { position: relative; isolation: isolate; overflow: hidden; background: #e6ebf2; }
.shot img, .shot-layer { position: absolute; inset: 0; width: 100%; height: 100%; }
.shot img { display: block; }
.shot-layer { pointer-events: none; }
.shot-layer button { pointer-events: auto; }
.curtain, .heat { margin-inline: auto; background: #151921; }
.curtain-labels { justify-content: space-between; margin-bottom: .3rem; }
.curtain-b { clip-path: inset(0 0 0 var(--split, 50%)); }
.curtain-a { clip-path: inset(0 calc(100% - var(--split, 50%)) 0 0); }
.curtain-bar {
  position: absolute; inset: 0 auto 0 var(--split, 50%); z-index: 4; width: 24px; transform: translateX(-50%);
  border: 0; padding: 0; background: linear-gradient(90deg, transparent 45%, #fff 45% 55%, transparent 55%);
  cursor: ew-resize; touch-action: none;
}
.curtain-bar::after {
  content: '↔'; display: grid; place-items: center; position: sticky; top: 44px; margin-inline: auto; width: 22px; height: 32px;
  background: #fff; border-radius: 7px; color: #121722; box-shadow: 0 1px 5px #0008;
}
.range-label { display: flex; align-items: center; gap: 10px; }
.range-label input { width: clamp(100px, 31vw, 320px); accent-color: var(--accent); }
.heat img:first-child { filter: brightness(.57); }
.heat.is-mask img:first-child { visibility: hidden; }
.heat .jpeg-mask { mix-blend-mode: screen; }
.mark {
  position: absolute; padding: 0; min-width: 2px; min-height: 2px; border: 2px solid var(--redline); border-radius: 3px;
  background: transparent; color: #fff; box-shadow: 0 0 0 1px #ffffff85; text-align: left;
}
.mark span {
  position: absolute; inset: -2px auto auto -2px; padding-inline: .28rem; border-radius: 2px;
  font-size: .82rem; line-height: 1.45; white-space: nowrap; background: #b9001c; color: #fff;
}
.mark:hover, .mark.is-hovered, .mark.is-selected { z-index: 2; border-color: #ff3853; background: #ff38532b; box-shadow: 0 0 0 2px #fff; }
.stage.hide-marks .mark { visibility: hidden; }
.spot-list { display: grid; gap: 14px; margin-top: 14px; }
.spot { scroll-margin-top: 16px; }
.spot.pulse { animation: pulse .75s ease-out; }
@keyframes pulse { 0%, 35% { box-shadow: 0 0 0 4px var(--accent); } }
.spot h3 { display: inline; }
.spot-id { color: var(--accent); }
.spot-actions { padding-top: 14px; margin-top: 14px; border-top: 1px solid var(--rule); }
.spot-actions .input { flex: 1 1 10rem; min-width: 0; resize: vertical; }
.spot-actions [data-status="approved"][aria-pressed="true"] { color: var(--good); }
.spot-actions [data-status="question"][aria-pressed="true"] { color: var(--warn); }
.crop-pair, .side-by-side, .spot-content, .changes { margin-top: 14px; }
.crop-pair canvas { display: block; width: 100%; height: clamp(112px, 20vw, 220px); background: var(--bg); border-radius: .55rem; }
.side-by-side > div { background: var(--tint); padding: .65rem .8rem; border-radius: .65rem; }
.source { background: var(--bg); border-radius: .35rem; padding: .1rem .4rem; }
.swatch { width: .92rem; height: .92rem; display: inline-block; vertical-align: -.16rem; border: 1px solid var(--minor); border-radius: .22rem; }
.filter-empty, .feedback { margin-top: .75rem; }
#feedback-text { width: 100%; resize: vertical; margin-top: .6rem; }
.primary { background: var(--accent); border-color: var(--accent); color: #08090d; font-weight: 670; }
:root[data-theme="light"] .primary { background: #0064c9; color: #fff; }
.primary:hover { background: var(--surface); color: var(--ink); }
.file-table { margin-top: .8rem; }
table { border-collapse: collapse; width: 100%; text-align: left; }
th, td { padding: .55rem .6rem; border-bottom: 1px solid var(--rule); vertical-align: top; }
th { white-space: nowrap; color: var(--muted); }
td:last-child { min-width: 6.6rem; }
td details { margin-top: .2rem; }
td summary { color: var(--accent); }
.file-delta { white-space: nowrap; margin-bottom: .35rem; }
.risk-note { margin-top: 18px; padding-inline-start: 14px; border-inline-start: 3px solid var(--warn); }
.risk-note h3 + div { margin-top: .5rem; }
.risk-note div + div { margin-top: .6rem; }
footer { border-top: 1px solid var(--rule); padding-block: 14px 24px; }
footer svg { width: 23px; height: 23px; }
@media (max-width: 860px) {
  main, .header-inner, footer { width: calc(100% - 30px); }
  main { gap: 20px; padding-block: 23px; }
  .header-inner { flex-wrap: wrap; gap: .45rem; padding-block: .6rem; }
  nav { order: 3; width: 100%; justify-content: space-between; }
  #theme-toggle { margin-inline-start: auto; }
  .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .kpi { padding: 12px; }
  .overview-cols { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .stage-window { max-height: 67vh; }
}
@media (max-width: 480px) {
  .shot-pair, .side-by-side, .crop-pair { gap: 6px; }
  th, td { padding-inline: .24rem; }
  td:last-child { min-width: 5.4rem; }
}
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  *, *::before, *::after { animation-duration: .01ms !important; transition-duration: .01ms !important; }
}
`;
