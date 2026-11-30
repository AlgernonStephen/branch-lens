// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { useRepoStore, useTaskStore } from '../../stores';
import type { AnnotatedRegion } from '../../types';
import { TaskComposer } from './TaskComposer';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function makeRegion(id: number, title: string, description = '检查按钮间距'): AnnotatedRegion {
  return {
    id,
    box: { x: 10, y: 10, width: 100, height: 40 },
    normBox: { x: 0.01, y: 0.01, width: 0.1, height: 0.05 },
    diffPixels: 120,
    diffRatio: 0.02,
    category: '样式调整',
    title,
    description,
    relatedFiles: ['src/App.tsx'],
    domHints: ['button.primary'],
  };
}

describe('TaskComposer (BL-QA-27 空批注标题兜底 & BL-QA-28 报错输入自动消除)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'getCodexSessions').mockResolvedValue({
      available: true,
      codexHome: '/tmp/.codex',
      repoPath: '/tmp/demo',
      matchedProjects: [],
      allProjects: [],
      sessions: [],
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useRepoStore.setState({
      repo: {
        repoPath: '/tmp/demo',
        repoHash: 'hash-demo',
        repoName: 'demo',
        baseBranch: 'main',
        currentBranch: 'main',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: [
          {
            ref: 'main',
            label: 'main',
            sha: '1111111aaaaaaa',
            shortSha: '1111111',
            subject: 'init',
            author: 'dev',
            date: '2026-11-28T00:00:00.000Z',
            relativeDate: '刚刚',
            isWorkingTree: false,
            isCurrent: true,
            isBase: true,
            parentBranch: null,
            mergeBaseSha: null,
            mergeBaseShortSha: null,
            ahead: 0,
            behind: 0,
            aheadOfParent: 0,
            lane: 0,
            colorIndex: 0,
            changedFilesCount: 0,
            changedFrontendFilesCount: 0,
            changedFiles: [],
            recentCommits: [],
          },
        ],
        instances: {},
      },
      config: null,
    });
    useTaskStore.getState().resetTaskState();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('BL-QA-27: 批注标题为空或仅空白时回退为「未命名批注 #id」，消除残缺的【区域 N · 】', async () => {
    useTaskStore.getState().openComposer({
      sourceRef: 'main',
      route: '/checkout',
      viewport: { width: 1280, height: 800 },
      regions: [makeRegion(4, '   ', '调整支付按钮高度')],
    });

    await act(async () => {
      root.render(<TaskComposer />);
      await Promise.resolve();
    });

    // 胶囊展示回退标题
    expect(container.textContent).toContain('#4 未命名批注 #4');

    // 默认指令中无残缺的「【区域 4 · 】」
    const textarea = container.querySelector('#bl-task-instruction') as HTMLTextAreaElement;
    expect(textarea.value).toContain('【区域 4 · 未命名批注 #4】');
    expect(textarea.value).not.toContain('【区域 4 · 】');

    // 单个无标题批注时，默认任务标题同样使用回退标题
    const titleInput = container.querySelector(
      'input[placeholder="用于生成 bl/task-* 分支名"]',
    ) as HTMLInputElement;
    expect(titleInput.value).toBe('未命名批注 #4');
  });

  it('BL-QA-28: 触发「请填写任务指令」报错后，输入非空内容立即清除该错误提示', async () => {
    useTaskStore.getState().openComposer({
      sourceRef: 'main',
      regions: [],
    });

    await act(async () => {
      root.render(<TaskComposer />);
      await Promise.resolve();
    });

    const form = container.querySelector('#bl-task-composer-form') as HTMLFormElement;
    const textarea = container.querySelector('#bl-task-instruction') as HTMLTextAreaElement;

    // 空指令提交触发报错
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    const alertEl = container.querySelector('[role="alert"]');
    expect(alertEl?.textContent).toBe('请填写任务指令');

    // 仅输入空白字符不清除错误
    await act(async () => {
      setTextareaValue(textarea, '   ');
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('请填写任务指令');

    // 输入非空内容立即自动清除错误，无需再次提交
    await act(async () => {
      setTextareaValue(textarea, '修复顶栏对齐问题');
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});
