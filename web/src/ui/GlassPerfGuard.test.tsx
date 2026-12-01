// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AmbientBackdrop } from './AmbientBackdrop';
import { TiltGlass } from './TiltGlass';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function walkNonTestSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      out.push(...walkNonTestSourceFiles(full));
      continue;
    }
    if (!/\.(css|ts|tsx)$/.test(entry.name)) continue;
    if (/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) continue;
    out.push(full);
  }
  return out;
}

function stripBlockComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '');
}

function checkBackdropValue(value: string): { heavyBlur: string[]; heavySaturate: string[] } {
  const heavyBlur: string[] = [];
  const heavySaturate: string[] = [];

  for (const match of value.matchAll(/blur\(\s*([\d.]+)\s*(px|rem|em)?\s*\)/gi)) {
    const rawNum = Number(match[1]);
    const unit = (match[2] ?? 'px').toLowerCase();
    const px = unit === 'rem' || unit === 'em' ? rawNum * 16 : rawNum;
    if (Number.isFinite(px) && px > 12) {
      heavyBlur.push(match[0]);
    }
  }

  for (const match of value.matchAll(/saturate\(\s*([\d.]+)\s*(%)?\s*\)/gi)) {
    const rawNum = Number(match[1]);
    const percent = match[2] === '%' ? rawNum : rawNum * 100;
    if (Number.isFinite(percent) && percent > 140) {
      heavySaturate.push(match[0]);
    }
  }

  return { heavyBlur, heavySaturate };
}

describe('REQ-048 全端液态玻璃 GPU 合成止血减负与防回归门禁', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('AmbientBackdrop 无论 staticMode 真假，连续触发 window mousemove 均 0 次调用 rAF 且不写 transform', async () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');

    for (const staticMode of [false, true]) {
      await act(async () => {
        root.render(<AmbientBackdrop active staticMode={staticMode} />);
      });

      const backdrop = container.querySelector('.bl-ambient-backdrop') as HTMLElement | null;
      expect(backdrop).not.toBeNull();
      expect(backdrop?.getAttribute('data-static')).toBe('true');

      // 保留四团柔光云团 + 高光丝带 + 点阵底纹结构
      expect(container.querySelectorAll('.bl-orb').length).toBe(4);
      expect(container.querySelector('.bl-light-sheen')).not.toBeNull();
      expect(container.querySelector('.bl-spatial-dots')).not.toBeNull();

      await act(async () => {
        for (let i = 0; i < 20; i += 1) {
          window.dispatchEvent(
            new MouseEvent('mousemove', { clientX: 40 + i * 32, clientY: 60 + i * 18, bubbles: true }),
          );
        }
      });

      expect(rafSpy).toHaveBeenCalledTimes(0);

      for (const el of Array.from(container.querySelectorAll('*')) as HTMLElement[]) {
        expect(el.style.transform).toBe('');
        expect(el.style.willChange).toBe('');
      }
    }

    // active=false 时返回空
    await act(async () => {
      root.render(<AmbientBackdrop active={false} staticMode={false} />);
    });
    expect(container.querySelector('.bl-ambient-backdrop')).toBeNull();
  });

  it('TiltGlass 启用态连续触发 mousemove 时 0 次调用 rAF、不写 --rx/--ry/--gx/--gy 且不渲染追光层', async () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');

    await act(async () => {
      root.render(
        <TiltGlass
          enabled
          maxTilt={4.2}
          className="bl-branch-node"
          data-pick="a"
          data-head="true"
          data-card-ref="feat/demo"
        >
          <span>分支卡片</span>
        </TiltGlass>,
      );
    });

    const surface = container.querySelector('.bl-branch-node') as HTMLDivElement | null;
    expect(surface).not.toBeNull();
    expect(surface?.classList.contains('bl-tilt-surface')).toBe(true);
    expect(surface?.getAttribute('data-pick')).toBe('a');
    expect(surface?.getAttribute('data-head')).toBe('true');
    expect(surface?.getAttribute('data-card-ref')).toBe('feat/demo');
    expect(surface?.hasAttribute('maxTilt')).toBe(false);
    expect(surface?.hasAttribute('maxtilt')).toBe(false);
    expect(container.querySelector('.bl-specular-glare')).toBeNull();

    await act(async () => {
      surface?.dispatchEvent(new MouseEvent('mouseenter', { clientX: 120, clientY: 80, bubbles: true }));
      for (let i = 0; i < 20; i += 1) {
        surface?.dispatchEvent(
          new MouseEvent('mousemove', { clientX: 120 + i * 6, clientY: 80 + i * 4, bubbles: true }),
        );
      }
      surface?.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    });

    expect(rafSpy).toHaveBeenCalledTimes(0);
    expect(surface?.style.getPropertyValue('--rx')).toBe('');
    expect(surface?.style.getPropertyValue('--ry')).toBe('');
    expect(surface?.style.getPropertyValue('--gx')).toBe('');
    expect(surface?.style.getPropertyValue('--gy')).toBe('');
    expect(surface?.getAttribute('data-hovered')).toBeNull();

    // enabled=false（图纸风）退化为普通容器
    await act(async () => {
      root.render(
        <TiltGlass enabled={false} className="bl-branch-node" data-card-ref="main">
          <span>图纸卡片</span>
        </TiltGlass>,
      );
    });
    const sheetCard = container.querySelector('.bl-branch-node');
    expect(sheetCard?.classList.contains('bl-tilt-surface')).toBe(false);
  });

  it('静态性能防回归门禁：web/src 非测试源码 0 处 blur(>12px)、0 处 saturate(>140%) 且 0 处 Tailwind 全屏模糊遮罩类', () => {
    const srcRoot = path.resolve(__dirname, '..');
    const files = walkNonTestSourceFiles(srcRoot);
    expect(files.length).toBeGreaterThan(25);

    const blurViolations: string[] = [];
    const saturateViolations: string[] = [];
    const tailwindBackdropBlurViolations: string[] = [];
    // 动态拼接避免 Tailwind v4 扫描单测源码误生成对应工具类
    const tailwindBackdropBlurRe = new RegExp(`\\bbackdrop-${'blur'}(?:-[a-z0-9[\\].]+)?\\b`);

    for (const file of files) {
      const raw = fs.readFileSync(file, 'utf8');
      const cleaned = stripBlockComments(raw);
      const rel = path.relative(srcRoot, file);

      if (file.endsWith('.css')) {
        for (const decl of cleaned.matchAll(
          /(?:^|[;{\s])(-webkit-backdrop-filter|backdrop-filter)\s*:\s*([^;}]+)/gi,
        )) {
          const val = decl[2].trim();
          const { heavyBlur, heavySaturate } = checkBackdropValue(val);
          if (heavyBlur.length > 0) {
            blurViolations.push(`${rel}: ${decl[1]}: ${val}`);
          }
          if (heavySaturate.length > 0) {
            saturateViolations.push(`${rel}: ${decl[1]}: ${val}`);
          }
        }
      } else {
        // 扫描 TSX/TS 中的内联 backdropFilter / WebkitBackdropFilter 与 Tailwind 模糊遮罩工具类
        const lines = cleaned.split(/\r?\n/);
        lines.forEach((line, idx) => {
          const trimmed = line.trim();
          if (trimmed.startsWith('//')) return;

          if (/backdropFilter|WebkitBackdropFilter|backdrop-filter/i.test(line)) {
            const { heavyBlur, heavySaturate } = checkBackdropValue(line);
            if (heavyBlur.length > 0) {
              blurViolations.push(`${rel}:${idx + 1}: ${trimmed}`);
            }
            if (heavySaturate.length > 0) {
              saturateViolations.push(`${rel}:${idx + 1}: ${trimmed}`);
            }
          }

          if (tailwindBackdropBlurRe.test(line)) {
            tailwindBackdropBlurViolations.push(`${rel}:${idx + 1}: ${trimmed}`);
          }
        });
      }
    }

    expect(blurViolations).toEqual([]);
    expect(saturateViolations).toEqual([]);
    expect(tailwindBackdropBlurViolations).toEqual([]);
  });
});
