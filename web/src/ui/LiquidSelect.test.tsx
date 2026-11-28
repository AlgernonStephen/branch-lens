// @vitest-environment jsdom
import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiquidSelect, type LiquidSelectOption } from './LiquidSelect';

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

describe('LiquidSelect (Apple Liquid Glass 3D anchored dropdown)', () => {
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

    // Mock trigger rect at (320, 108, w=104, h=28) -> menu must anchor cleanly at top >= 142 (bottom 136 + 6px gap) & left = 320!
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      left: 320,
      top: 108,
      right: 424,
      bottom: 136,
      width: 104,
      height: 28,
      x: 320,
      y: 108,
      toJSON: () => ({}),
    } as DOMRect);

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
});
