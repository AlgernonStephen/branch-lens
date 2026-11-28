// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../../api';
import { useRepoStore, useUiStore } from '../../stores';
import { ToastStack } from '../../ui/ToastStack';
import { BranchDeleteModal } from './BranchDeleteModal';
import { StaleBranchesModal } from './StaleBranchesModal';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('BranchDeleteModal、StaleBranchesModal 与撤销 Toast 流程', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useUiStore.setState({ toasts: [], globalError: null });
    vi.spyOn(useRepoStore.getState(), 'loadRepoTree').mockResolvedValue();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    useUiStore.setState({ toasts: [] });
  });

  it('已合并分支删除：展示影响清单、勾选删除远程、10 秒撤销 Toast 与远程恢复命令一键复制', async () => {
    vi.spyOn(api, 'getDeletePlan').mockResolvedValue({
      ref: 'feat/merged',
      sha: 'abcdef1234567890',
      isMerged: true,
      hasRemote: true,
      remoteRef: 'origin/feat/merged',
      worktrees: ['/tmp/wt/slot1'],
      cacheDirs: ['/tmp/cache/c1', '/tmp/cache/c2'],
      runningInstance: true,
      warnings: ['将停止运行中的预览实例'],
    });
    const deleteSpy = vi.spyOn(api, 'deleteBranch').mockResolvedValue({
      ref: 'feat/merged',
      sha: 'abcdef1234567890',
      deleted: ['预览实例:feat/merged', 'worktree:slot1', '远程分支:origin/feat/merged', '本地分支:feat/merged'],
      undoToken: 'tok-merged-1',
    });
    const undoSpy = vi.spyOn(api, 'undoBranchDelete').mockResolvedValue({
      ref: 'feat/merged',
      sha: 'abcdef1234567890',
      restored: true,
      remoteRef: 'origin/feat/merged',
      remoteSha: '9999888877776666',
      suggestedPushCommand: 'git push origin 9999888877776666:refs/heads/feat/merged',
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const onDeleted = vi.fn();
    await act(async () => {
      root.render(
        <>
          <BranchDeleteModal branchRef="feat/merged" onClose={vi.fn()} onDeleted={onDeleted} />
          <ToastStack />
        </>,
      );
    });

    expect(container.textContent).toContain('关联 Worktree：1 个');
    expect(container.textContent).toContain('关联缓存目录：2 项');
    expect(container.textContent).toContain('运行中（将停止）');
    expect(container.textContent).toContain('同时删除远程分支（origin/feat/merged）');

    const remoteCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await act(async () => {
      remoteCheckbox.click();
    });

    const confirmBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '确认删除',
    ) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(false);

    await act(async () => {
      confirmBtn.click();
    });

    expect(deleteSpy).toHaveBeenCalledWith({
      ref: 'feat/merged',
      deleteRemote: true,
      force: false,
    });
    expect(onDeleted).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('已删除分支「feat/merged」');

    // 点击 10 秒撤销按钮
    const undoBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('撤销（'),
    ) as HTMLButtonElement;
    expect(undoBtn).toBeDefined();

    await act(async () => {
      undoBtn.click();
    });

    expect(undoSpy).toHaveBeenCalledWith('tok-merged-1');
    expect(container.textContent).toContain('git push origin 9999888877776666:refs/heads/feat/merged');

    // 一键复制远程恢复命令
    const copyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('复制命令'),
    ) as HTMLButtonElement;
    await act(async () => {
      copyBtn.click();
    });
    expect(writeText).toHaveBeenCalledWith('git push origin 9999888877776666:refs/heads/feat/merged');
  });

  it('未合并分支强制删除：必须输入完整分支名才能激活确认按钮（GitHub 风格确认）', async () => {
    vi.spyOn(api, 'getDeletePlan').mockResolvedValue({
      ref: 'feat/unmerged-work',
      sha: '1122334455667788',
      isMerged: false,
      hasRemote: false,
      worktrees: [],
      cacheDirs: [],
      runningInstance: false,
      warnings: ['该分支有 3 个提交尚未合并进 main'],
    });
    const deleteSpy = vi.spyOn(api, 'deleteBranch').mockResolvedValue({
      ref: 'feat/unmerged-work',
      sha: '1122334455667788',
      deleted: ['本地分支:feat/unmerged-work'],
      undoToken: 'tok-unmerged-1',
    });

    await act(async () => {
      root.render(<BranchDeleteModal branchRef="feat/unmerged-work" onClose={vi.fn()} />);
    });

    const forceBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '强制删除分支',
    ) as HTMLButtonElement;
    expect(forceBtn).toBeDefined();
    expect(forceBtn.disabled).toBe(true);

    const input = container.querySelector('input[type="text"]') as HTMLInputElement;
    expect(input).not.toBeNull();

    // 输入错误分支名 → 保持禁用
    await act(async () => {
      setInputValue(input, 'feat/unmerged');
    });
    expect(forceBtn.disabled).toBe(true);

    // 输入完整一致的分支名 → 按钮激活
    await act(async () => {
      setInputValue(input, 'feat/unmerged-work');
    });
    expect(forceBtn.disabled).toBe(false);

    await act(async () => {
      forceBtn.click();
    });
    expect(deleteSpy).toHaveBeenCalledWith({
      ref: 'feat/unmerged-work',
      deleteRemote: false,
      force: true,
    });
  });

  it('部分失败分步展示：显示“已完成 / 失败于 / 原因”，点击“重试”重新发送相同请求', async () => {
    vi.spyOn(api, 'getDeletePlan').mockResolvedValue({
      ref: 'feat/partial',
      sha: 'aaaa1111bbbb2222',
      isMerged: true,
      hasRemote: true,
      remoteRef: 'origin/feat/partial',
      worktrees: ['/tmp/wt/p1'],
      cacheDirs: ['/tmp/cache/p1'],
      runningInstance: false,
      warnings: [],
    });
    const deleteSpy = vi
      .spyOn(api, 'deleteBranch')
      .mockRejectedValueOnce(
        new ApiError('删除远程分支失败：远端已推进', 500, {
          completed: ['worktree:p1', '缓存:p1'],
          failedStep: 'delete-remote-branch',
          reason: '远端引用已推进（lease 冲突）',
        }),
      )
      .mockResolvedValueOnce({
        ref: 'feat/partial',
        sha: 'aaaa1111bbbb2222',
        deleted: ['远程分支:origin/feat/partial', '本地分支:feat/partial'],
        undoToken: 'tok-retry-ok',
      });

    const onDeleted = vi.fn();
    await act(async () => {
      root.render(<BranchDeleteModal branchRef="feat/partial" onClose={vi.fn()} onDeleted={onDeleted} />);
    });

    const remoteCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await act(async () => {
      remoteCheckbox.click();
    });

    const confirmBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '确认删除',
    ) as HTMLButtonElement;
    await act(async () => {
      confirmBtn.click();
    });

    // 验证分步部分失败展示
    expect(container.textContent).toContain('已完成：');
    expect(container.textContent).toContain('worktree:p1、缓存:p1');
    expect(container.textContent).toContain('失败于：');
    expect(container.textContent).toContain('删除远程分支');
    expect(container.textContent).toContain('原因：');
    expect(container.textContent).toContain('远端引用已推进（lease 冲突）');
    expect(onDeleted).not.toHaveBeenCalled();

    // 点击重试按钮 → 重新发送完全相同的请求
    const retryBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '重试',
    ) as HTMLButtonElement;
    expect(retryBtn).toBeDefined();
    await act(async () => {
      retryBtn.click();
    });

    expect(deleteSpy).toHaveBeenCalledTimes(2);
    expect(deleteSpy).toHaveBeenNthCalledWith(1, {
      ref: 'feat/partial',
      deleteRemote: true,
      force: false,
    });
    expect(deleteSpy).toHaveBeenNthCalledWith(2, {
      ref: 'feat/partial',
      deleteRemote: true,
      force: false,
    });
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it('StaleBranchesModal 支持多选后批量走相同删除流程', async () => {
    vi.spyOn(api, 'getStaleBranches').mockResolvedValue([
      {
        ref: 'stale/merged',
        reason: '已合并',
        detail: '已合并进 main',
        lastCommitDate: '2026-01-10T00:00:00Z',
      },
      {
        ref: 'stale/old',
        reason: '长期未更新',
        detail: '已 45 天无新提交',
        lastCommitDate: '2025-12-01T00:00:00Z',
      },
    ]);
    const onStartDeleteQueue = vi.fn();
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <StaleBranchesModal open onClose={onClose} onStartDeleteQueue={onStartDeleteQueue} />,
      );
    });

    // 默认预选“已合并”，再勾选“长期未更新”
    const checkboxes = Array.from(container.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    // checkboxes[0] 为全选，[1] 为 stale/merged（已预选），[2] 为 stale/old
    expect(checkboxes[1].checked).toBe(true);
    expect(checkboxes[2].checked).toBe(false);

    await act(async () => {
      checkboxes[2].click();
    });

    const batchBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('清理已选（2）'),
    ) as HTMLButtonElement;
    expect(batchBtn).toBeDefined();
    await act(async () => {
      batchBtn.click();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onStartDeleteQueue).toHaveBeenCalledWith(['stale/merged', 'stale/old']);
  });
});
