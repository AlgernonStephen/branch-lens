// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Modal } from './Modal';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Modal (BL-QA-20 Escape 事件消费)', () => {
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

  it('按 Escape 时调用 preventDefault() 消费事件并仅关闭自身，已 defaultPrevented 的事件不重复触发关闭', async () => {
    const onClose = vi.fn();
    await act(async () => {
      root.render(
        <Modal open title="测试弹窗" onClose={onClose}>
          <div>内容</div>
        </Modal>,
      );
    });

    const dialog = container.querySelector('[role="dialog"][aria-modal="true"]');
    expect(dialog).not.toBeNull();

    // 已被上游（如 LiquidSelect）preventDefault 的 Escape 不应触发关闭
    const prePrevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    prePrevented.preventDefault();
    await act(async () => {
      window.dispatchEvent(prePrevented);
    });
    expect(onClose).not.toHaveBeenCalled();

    // 正常 Escape：调用 preventDefault() 并触发 onClose
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(async () => {
      window.dispatchEvent(esc);
    });
    expect(esc.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
