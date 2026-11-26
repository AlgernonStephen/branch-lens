// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Modal & ConfirmDialog', () => {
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

  it('需要输入确认关键词时禁用确认按钮，输入匹配后激活并支持 Escape 关闭', async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    const onCheckboxChange = vi.fn();

    await act(async () => {
      root.render(
        <ConfirmDialog
          open
          title="强制删除分支"
          warnings={['该分支有 2 个提交未合并']}
          checkboxLabel="同时删除远程分支"
          checkboxChecked={false}
          onCheckboxChange={onCheckboxChange}
          confirmKeyword="feat/unmerged"
          confirmLabel="确认删除"
          danger
          onConfirm={onConfirm}
          onClose={onClose}
        />,
      );
    });

    const confirmBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '确认删除',
    )!;
    expect(confirmBtn.disabled).toBe(true);
    expect(container.textContent).toContain('该分支有 2 个提交未合并');

    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await act(async () => {
      checkbox.click();
    });
    expect(onCheckboxChange).toHaveBeenCalledWith(true);

    const input = container.querySelector('input[type="text"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(input, 'feat/unmerged');
    });
    expect(confirmBtn.disabled).toBe(false);

    await act(async () => {
      confirmBtn.click();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
