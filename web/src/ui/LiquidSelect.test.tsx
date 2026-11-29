// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BranchNodeCard } from '../features/tree/BranchNodeCard';
import type { BranchNode } from '../types';
import { LiquidSelect, type LiquidSelectOption } from './LiquidSelect';
import { Modal } from './Modal';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_OPTIONS: LiquidSelectOption[] = [
  { value: 'all', label: '全部来源' },
  { value: 'agent', label: '开发 Agent' },
  { value: 'task', label: 'BranchLens 任务' },
  { value: 'ai-git', label: 'AI · Git' },
];

const Harness: React.FC<{ onChangeSpy?: (val: string) => void }> = ({ onChangeSpy }) => {
  const [val, setVal] = useState('all');
  return (
    <LiquidSelect
      value={val}
      defaultValue="all"
      options={SAMPLE_OPTIONS}
      ariaLabel="按来源筛选"
      testId="origin-select"
      onChange={(next) => {
        setVal(next);
        onChangeSpy?.(next);
      }}
    />
  );
};

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function walkNonTestSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkNonTestSourceFiles(fullPath));
    } else if (/\.(tsx?|css)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('LiquidSelect (Apple Liquid Glass 3D anchored dropdown & REQ-030 全站统一门禁)', () => {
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

  it('从触发按钮正下方精确锚定展开（不遮挡按钮本身），支持点选、键盘导览与 Esc / 点外关闭', async () => {
    const onChangeSpy = vi.fn();
    await act(async () => {
      root.render(<Harness onChangeSpy={onChangeSpy} />);
    });

    const trigger = container.querySelector('[data-testid="origin-select"]') as HTMLButtonElement;
    expect(trigger).not.toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('data-filtered')).toBe('false');

    // Mock trigger rect at (320, 108, w=104, h=28) -> menu must anchor cleanly at top = 142 (bottom 136 + 6px gap) & left = 320!
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(makeRect(320, 108, 104, 28));

    await act(async () => {
      trigger.click();
    });

    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const menu = document.body.querySelector('[data-testid="origin-select-menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(Number.parseFloat(menu.style.left)).toBe(320);
    expect(Number.parseFloat(menu.style.top)).toBe(142);
    expect(menu.getAttribute('data-placement')).toBe('bottom');

    // Keyboard navigation: ArrowDown moves active highlight to 'agent', Enter commits & closes
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(onChangeSpy).toHaveBeenCalledWith('agent');
    expect(trigger.textContent).toContain('开发 Agent');
    expect(trigger.getAttribute('data-filtered')).toBe('true');
    expect(document.body.querySelector('[data-testid="origin-select-menu"]')).toBeNull();

    // Reopen then Escape closes without bubbling to window-level drawer close listeners
    const windowEscSpy = vi.fn();
    window.addEventListener('keydown', windowEscSpy);
    await act(async () => {
      trigger.click();
    });
    expect(document.body.querySelector('[data-testid="origin-select-menu"]')).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('[data-testid="origin-select-menu"]')).toBeNull();
    expect(windowEscSpy).not.toHaveBeenCalled();
    window.removeEventListener('keydown', windowEscSpy);

    // Reopen then click outside closes menu
    await act(async () => {
      trigger.click();
    });
    expect(document.body.querySelector('[data-testid="origin-select-menu"]')).not.toBeNull();
    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(document.body.querySelector('[data-testid="origin-select-menu"]')).toBeNull();
  });

  it('REQ-030: 支持 placeholder、disabled 选项跳过、尺寸与全宽变体、底部不足自动上翻及 Modal 内不误关', async () => {
    const onModalClose = vi.fn();
    const onChangeSpy = vi.fn();
    const opts: LiquidSelectOption[] = [
      { value: 'disabled-top', label: '不可选顶部项', disabled: true },
      { value: 'main', label: 'main' },
      { value: 'disabled-mid', label: '不可选中间项', disabled: true },
      { value: 'feat/a', label: 'feat/a' },
      { value: 'disabled-end', label: '不可选底部项', disabled: true },
    ];

    const ModalHarness: React.FC = () => {
      const [val, setVal] = useState('');
      return (
        <Modal open title="测试弹窗" onClose={onModalClose}>
          <LiquidSelect
            value={val}
            placeholder="请选择源分支"
            size="md"
            fullWidth
            maxMenuWidth={280}
            options={opts}
            ariaLabel="测试弹窗下拉"
            testId="modal-select"
            onChange={(next) => {
              setVal(next);
              onChangeSpy(next);
            }}
          />
        </Modal>
      );
    };

    await act(async () => {
      root.render(<ModalHarness />);
    });

    const trigger = container.querySelector('[data-testid="modal-select"]') as HTMLButtonElement;
    expect(trigger.getAttribute('data-placeholder')).toBe('true');
    expect(trigger.getAttribute('data-size')).toBe('md');
    expect(trigger.getAttribute('data-full-width')).toBe('true');
    expect(trigger.textContent).toContain('请选择源分支');

    // 模拟触发器位于视口最底部 (top=830, bottom=862, innerHeight=900) -> 自动向上翻转
    const origH = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(makeRect(620, 830, 220, 32));

    await act(async () => {
      trigger.click();
    });

    const menu = document.body.querySelector('[data-testid="modal-select-menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.getAttribute('data-placement')).toBe('top');
    expect(Number.parseFloat(menu.style.maxWidth)).toBeLessThanOrEqual(280);

    // 禁用项不可点击，首次打开自动高亮第一个可用项 'main'
    const disabledOpt = menu.querySelector('[data-option-value="disabled-mid"]') as HTMLButtonElement;
    expect(disabledOpt.disabled).toBe(true);
    expect(disabledOpt.getAttribute('data-disabled')).toBe('true');
    await act(async () => {
      disabledOpt.click();
    });
    expect(onChangeSpy).not.toHaveBeenCalled();

    // 键盘 ArrowDown 应跳过 disabled-mid 直接到达 feat/a；End 跳过 disabled-end 停留 feat/a；Home 跳过 disabled-top 到达 main
    expect(
      menu.querySelector('[data-option-value="main"]')?.getAttribute('data-active'),
    ).toBe('true');
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(
      menu.querySelector('[data-option-value="feat/a"]')?.getAttribute('data-active'),
    ).toBe('true');
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    expect(
      menu.querySelector('[data-option-value="main"]')?.getAttribute('data-active'),
    ).toBe('true');
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    expect(
      menu.querySelector('[data-option-value="feat/a"]')?.getAttribute('data-active'),
    ).toBe('true');

    // Escape 仅关闭下拉框，绝不关闭外层 Modal
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('[data-testid="modal-select-menu"]')).toBeNull();
    expect(onModalClose).not.toHaveBeenCalled();

    // 重新打开并点选 feat/a，不误触发外层 Modal 关闭
    await act(async () => {
      trigger.click();
    });
    const featOption = document.body.querySelector(
      '[data-testid="modal-select-menu"] [data-option-value="feat/a"]',
    ) as HTMLButtonElement;
    await act(async () => {
      featOption.click();
    });
    expect(onChangeSpy).toHaveBeenCalledWith('feat/a');
    expect(onModalClose).not.toHaveBeenCalled();
    expect(trigger.getAttribute('data-placeholder')).toBeNull();
    expect(trigger.textContent).toContain('feat/a');

    Object.defineProperty(window, 'innerHeight', { configurable: true, value: origH });
  });

  it('REQ-030: BranchNodeCard ⋯ 菜单使用 Portal 固定锚定在触发器正下方 6px，不误触卡片且支持顶部/底部防裁切', async () => {
    const onTogglePick = vi.fn();
    const onDelete = vi.fn();
    const branch: BranchNode = {
      ref: 'feat/demo',
      label: 'feat/demo',
      sha: 'abcdef1234567',
      shortSha: 'abcdef1',
      subject: 'demo',
      author: 'dev',
      date: '2026-11-29T00:00:00Z',
      relativeDate: '刚刚',
      isWorkingTree: false,
      isCurrent: false,
      isBase: false,
      parentBranch: 'main',
      mergeBaseSha: '1111111',
      mergeBaseShortSha: '1111111',
      ahead: 1,
      behind: 0,
      aheadOfParent: 1,
      lane: 1,
      colorIndex: 1,
      changedFilesCount: 2,
      changedFrontendFilesCount: 2,
      changedFiles: [],
      recentCommits: [],
    };

    await act(async () => {
      root.render(
        <BranchNodeCard
          branch={branch}
          baseBranch="main"
          isGlass
          idxNum="01"
          instance={undefined}
          isA={false}
          isB={false}
          showThumbs={false}
          isSnapshotting={false}
          batchSnapshotting={false}
          isAnalyzing={false}
          isExpanded={false}
          aiHasKey={false}
          aiModel="gemini"
          onTogglePick={onTogglePick}
          onToggleExpandAnalysis={vi.fn()}
          onCollapseAnalysis={vi.fn()}
          onQuickCompareWithBase={vi.fn()}
          onComparePair={vi.fn()}
          onOpenFileDiff={vi.fn()}
          onSnapshotSingle={vi.fn()}
          onAnalyzeBranch={vi.fn()}
          onRequestDeleteBranch={onDelete}
        />,
      );
    });

    const moreBtn = container.querySelector(
      'button[aria-label="更多操作：feat/demo"]',
    ) as HTMLButtonElement;
    expect(moreBtn).not.toBeNull();
    // 顶部第一行卡片 (top=84, bottom=106) -> 必须向下展开在 top = 112（不再向上溢出裁切！）
    vi.spyOn(moreBtn, 'getBoundingClientRect').mockReturnValue(makeRect(320, 84, 24, 22));

    await act(async () => {
      moreBtn.click();
    });

    const menu = document.body.querySelector('[data-testid="branch-card-more-menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    expect(menu.getAttribute('data-placement')).toBe('bottom');
    expect(Number.parseFloat(menu.style.top)).toBe(112);

    const deleteItem = menu.querySelector('[role="menuitem"]') as HTMLButtonElement;
    await act(async () => {
      deleteItem.click();
    });
    expect(onDelete).toHaveBeenCalledWith('feat/demo');
    expect(onTogglePick).not.toHaveBeenCalled();
    expect(document.body.querySelector('[data-testid="branch-card-more-menu"]')).toBeNull();
  });

  it('REQ-030 静态防回归门禁：web/src 非测试代码中严禁残留任何原生 <select> 或废弃 .sheet-select', () => {
    const srcRoot = path.resolve(__dirname, '..');
    const files = walkNonTestSourceFiles(srcRoot);
    expect(files.length).toBeGreaterThan(20);

    const rawSelectHits: string[] = [];
    const legacyClassHits: string[] = [];

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const rel = path.relative(srcRoot, file);
      if (/<select\b/.test(content)) {
        rawSelectHits.push(rel);
      }
      if (/\bsheet-select\b/.test(content)) {
        legacyClassHits.push(rel);
      }
    }

    expect(rawSelectHits).toEqual([]);
    expect(legacyClassHits).toEqual([]);
  });
});
