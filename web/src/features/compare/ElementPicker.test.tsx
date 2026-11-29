// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { useRepoStore, useTaskStore, useUiStore, VIEWPORT_PRESETS } from '../../stores';
import type { AgentTask, BranchNode, PickedElement, PreviewInstance } from '../../types';
import { TaskComposer } from '../tasks/TaskComposer';
import { CompareStage } from './CompareStage';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeBranch(ref: string, isBase = false): BranchNode {
  return {
    ref,
    label: ref,
    sha: `${ref}-sha`,
    shortSha: ref.slice(0, 7),
    subject: 'commit',
    author: 'dev',
    date: '2026-01-01T00:00:00Z',
    relativeDate: '刚刚',
    isWorkingTree: false,
    isCurrent: isBase,
    isBase,
    parentBranch: isBase ? null : 'main',
    mergeBaseSha: null,
    mergeBaseShortSha: null,
    ahead: isBase ? 0 : 1,
    behind: 0,
    aheadOfParent: isBase ? 0 : 1,
    lane: isBase ? 0 : 1,
    colorIndex: isBase ? 0 : 1,
    changedFilesCount: 0,
    changedFrontendFilesCount: 0,
    changedFiles: [],
    recentCommits: [],
  };
}

function makeInstance(ref: string, previewUrl: string): PreviewInstance {
  return {
    id: ref,
    ref,
    sha: `${ref}-sha`,
    label: ref,
    status: 'ready',
    statusMessage: '就绪',
    upstreamPort: 4410,
    proxyPort: 4411,
    previewUrl,
    worktreePath: null,
    startedAt: 1,
    lastUsedAt: 1,
    logs: [],
  };
}

function makeTask(id: string): AgentTask {
  return {
    id,
    repoHash: '0123456789abcdef',
    kind: 'visual-fix',
    title: '调整元素样式',
    instruction: '修改按钮样式',
    sourceRef: 'feat-ui',
    taskBranch: `bl/task-${id}-fix`,
    taskBranchSha: null,
    worktreePath: null,
    context: { route: '/', viewport: { width: 1280, height: 800 } },
    mode: 'direct',
    agent: 'codex',
    status: 'draft',
    codexPid: null,
    processExitConfirmed: true,
    followUpCount: 0,
    version: 1,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

describe('M3-BF 元素点选定位源码（CompareStage + PickedElementsTray + TaskComposer）', () => {
  let container: HTMLDivElement;
  let root: Root;

  const baseProps = {
    branches: [makeBranch('main', true), makeBranch('feat-ui'), makeBranch('feat-other')],
    instances: {
      main: makeInstance('main', 'http://127.0.0.1:4411'),
      'feat-ui': makeInstance('feat-ui', 'http://127.0.0.1:4412'),
      'feat-other': makeInstance('feat-other', 'http://127.0.0.1:4413'),
    },
    baseRef: 'main',
    targetRef: 'feat-ui',
    route: '/dashboard',
    onRouteChange: vi.fn(),
    compareTargets: [],
    hasSavedSession: false,
    onSessionSaved: vi.fn(),
    onClearSession: vi.fn(),
    viewport: VIEWPORT_PRESETS[0],
    onViewportChange: vi.fn(),
    onBaseChange: vi.fn(),
    onTargetChange: vi.fn(),
    onSwap: vi.fn(),
    onRetryStart: vi.fn(),
    onGoAnnotate: vi.fn(),
    onBackToTree: vi.fn(),
    onOpenLogs: vi.fn(),
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useTaskStore.getState().resetTaskState();
    useUiStore.setState({ toasts: [], taskPanelOpen: false });
    useRepoStore.setState({
      repo: {
        repoPath: '/repo',
        repoName: 'demo',
        repoHash: '0123456789abcdef',
        baseBranch: 'main',
        currentBranch: 'feat-ui',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: baseProps.branches,
        instances: baseProps.instances,
      },
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('开启点选发送 bl:pick:start、服务端校验软链并剥离非法 source、默认 instruction 不拼源码路径且提交携带 pickedElements', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const sanitizeSpy = vi
      .spyOn(api, 'sanitizePickedElements')
      .mockImplementation(async ({ elements }) => ({
        elements: elements.map((el: PickedElement) => {
          // 模拟服务端发现 EscapeLink.tsx 为指向仓库外的软链并剥离 source
          if (el.source?.file === 'src/components/EscapeLink.tsx') {
            const { source: _dropped, ...rest } = el;
            return rest;
          }
          return el;
        }),
      }));
    const createTaskSpy = vi.spyOn(api, 'createTask').mockResolvedValue(makeTask('p001'));

    await act(async () => {
      root.render(
        <>
          <CompareStage {...baseProps} />
          <TaskComposer />
        </>,
      );
    });

    const [iframeA, iframeB] = Array.from(container.querySelectorAll('iframe'));
    const winA = iframeA.contentWindow!;
    const winB = iframeB.contentWindow!;
    const postA = vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
    const postB = vi.spyOn(winB, 'postMessage').mockImplementation(() => {});
    const originA = 'http://127.0.0.1:4411';
    const originB = 'http://127.0.0.1:4412';

    const pickBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('点选元素'),
    )!;
    await act(async () => {
      pickBtn.click();
    });

    expect(postA).toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:pick:start' }, originA);
    expect(postB).toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:pick:start' }, originB);
    expect(container.textContent).toContain('点选模式已开启');

    // 伪造来源 / 错误 origin / slot 不匹配的 bl:pick:selected 全部被 verifyFrameMessage 丢弃
    const rogueIframe = document.createElement('iframe');
    document.body.appendChild(rogueIframe);
    const rogueWin = rogueIframe.contentWindow!;
    try {
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: rogueWin,
            origin: originB,
            data: {
              __bl: true,
              slot: 'b',
              type: 'bl:pick:selected',
              element: {
                selector: '#rogue',
                domPath: 'div#rogue',
                tag: 'div',
                text: '伪造节点',
                rect: { x: 0, y: 0, width: 10, height: 10 },
                styles: {},
              },
            },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winB,
            origin: 'https://evil.example',
            data: {
              __bl: true,
              slot: 'b',
              type: 'bl:pick:selected',
              element: {
                selector: '#evil-origin',
                domPath: 'div#evil-origin',
                tag: 'div',
                text: '恶意来源',
                rect: { x: 0, y: 0, width: 10, height: 10 },
                styles: {},
              },
            },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            source: winB,
            origin: originB,
            data: {
              __bl: true,
              slot: 'a',
              type: 'bl:pick:selected',
              element: {
                selector: '#slot-mismatch',
                domPath: 'div#slot-mismatch',
                tag: 'div',
                text: '槽位伪造',
                rect: { x: 0, y: 0, width: 10, height: 10 },
                styles: {},
              },
            },
          }),
        );
      });
      expect(container.textContent).not.toContain('#rogue');
      expect(container.textContent).not.toContain('#evil-origin');
      expect(container.textContent).not.toContain('#slot-mismatch');
    } finally {
      rogueIframe.remove();
    }

    // 合法来源多选 3 个元素：1) 合法源码 2) 服务端软链校验剥离的源码 3) option 敏感值过滤 + 绝对路径丢弃
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:pick:selected',
            element: {
              selector: 'button.cta-primary',
              domPath: 'main > section.hero > button.cta-primary',
              tag: 'button',
              text: '立即体验',
              rect: { x: 40, y: 120, width: 140, height: 42 },
              styles: {
                display: 'inline-flex',
                padding: '10px 20px',
                color: '#ffffff',
                cursor: 'pointer',
              },
              source: {
                file: 'src/components/HeroBanner.tsx',
                line: 24,
                column: 5,
                component: 'HeroBanner',
              },
            },
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: {
            __bl: true,
            slot: 'a',
            type: 'bl:pick:selected',
            element: {
              selector: '.symlink-card',
              domPath: 'article > h3.symlink-card',
              tag: 'h3',
              text: '软链卡片',
              rect: { x: 20, y: 200, width: 220, height: 28 },
              styles: { 'font-size': '18px', color: '#141311' },
              source: { file: 'src/components/EscapeLink.tsx', line: 9 },
            },
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:pick:selected',
            element: {
              selector: 'option#secret-opt',
              domPath: 'select > option#secret-opt',
              tag: 'option',
              text: 'leaked-option-secret',
              rect: { x: 20, y: 260, width: 240, height: 28 },
              styles: { width: '240px' },
              source: { file: '/etc/passwd', line: 2 },
            },
          },
        }),
      );
      await Promise.resolve();
    });

    expect(sanitizeSpy).toHaveBeenCalledTimes(2);
    expect(sanitizeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        ref: 'feat-ui',
        instanceId: 'feat-ui',
      }),
    );
    expect(sanitizeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        ref: 'main',
        instanceId: 'main',
      }),
    );
    expect(container.textContent).toContain('src/components/HeroBanner.tsx:24:5');
    expect(container.textContent).toContain('未能定位源码，将以选择器描述');
    expect(container.textContent).not.toContain('EscapeLink.tsx');
    expect(container.textContent).not.toContain('etc/passwd');
    expect(container.textContent).not.toContain('leaked-option-secret');
    expect(container.textContent).not.toContain('cursor: pointer');

    // 点击可点击源码位置触发剪贴板复制并展示成功 toast
    const sourceBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('src/components/HeroBanner.tsx:24:5'),
    )!;
    await act(async () => {
      sourceBtn.click();
    });
    expect(writeText).toHaveBeenCalledWith('src/components/HeroBanner.tsx:24:5');
    expect(useUiStore.getState().toasts.some((t) => t.title === '已复制源码位置')).toBe(true);

    // 验证单卡“单独派发”对 A 槽位卡片优先将 sourceRef 设为 main（A 的分支）
    const singleBtns = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === '单独派发',
    );
    expect(singleBtns).toHaveLength(3);
    await act(async () => {
      singleBtns[1].click(); // 第 2 张卡来自 slot A (main)
    });
    expect(useTaskStore.getState().composerDraft?.sourceRef).toBe('main');
    await act(async () => {
      useTaskStore.getState().closeComposer();
    });

    // 点击顶部“交给 Codex”打开 TaskComposer，断言默认 instruction 不含源码文件路径
    const sendBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '交给 Codex',
    )!;
    await act(async () => {
      sendBtn.click();
    });
    const instructionArea = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(instructionArea).toBeTruthy();
    expect(instructionArea.value).not.toContain('src/components/HeroBanner.tsx');
    expect(instructionArea.value).not.toContain('EscapeLink.tsx');
    expect(instructionArea.value).toContain('button.cta-primary');

    const submitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('交给 Codex 执行'),
    )!;
    await act(async () => {
      submitBtn.click();
    });

    expect(createTaskSpy).toHaveBeenCalledTimes(1);
    const req = createTaskSpy.mock.calls[0][0];
    expect(req.sourceRef).toBe('feat-ui');
    expect(req.context?.pickedElements).toHaveLength(3);
    expect(req.context?.pickedElements?.[0].source?.file).toBe('src/components/HeroBanner.tsx');
    expect(req.context?.pickedElements?.[1].source).toBeUndefined();
    expect(req.context?.pickedElements?.[2].source).toBeUndefined();
    expect(req.context?.pickedElements?.[2].text).toBe('');
  });

  it('切换分支仅清理对应槽位卡片、切换路由清空全部卡片，且剪贴板不可用时诚实提示失败', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
    });
    vi.spyOn(api, 'sanitizePickedElements').mockImplementation(async ({ elements }) => ({ elements }));

    await act(async () => {
      root.render(<CompareStage {...baseProps} />);
    });

    const [iframeA, iframeB] = Array.from(container.querySelectorAll('iframe'));
    const winA = iframeA.contentWindow!;
    const winB = iframeB.contentWindow!;
    vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
    vi.spyOn(winB, 'postMessage').mockImplementation(() => {});

    const pickBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('点选元素'),
    )!;
    await act(async () => {
      pickBtn.click();
    });

    // 在 A 与 B 各点选一个元素
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: 'http://127.0.0.1:4411',
          data: {
            __bl: true,
            slot: 'a',
            type: 'bl:pick:selected',
            element: {
              selector: '#from-slot-a',
              domPath: 'div#from-slot-a',
              tag: 'div',
              text: '原版卡片',
              rect: { x: 0, y: 0, width: 100, height: 40 },
              styles: { display: 'block' },
              source: { file: 'src/SlotA.tsx', line: 10 },
            },
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: 'http://127.0.0.1:4412',
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:pick:selected',
            element: {
              selector: '#from-slot-b',
              domPath: 'div#from-slot-b',
              tag: 'div',
              text: '对比卡片',
              rect: { x: 0, y: 0, width: 100, height: 40 },
              styles: { display: 'block' },
              source: { file: 'src/SlotB.tsx', line: 20 },
            },
          },
        }),
      );
      await Promise.resolve();
    });

    expect(container.textContent).toContain('#from-slot-a');
    expect(container.textContent).toContain('#from-slot-b');

    // 剪贴板不可用时点击源码按钮不得伪造“已复制源码位置”
    const srcBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('src/SlotA.tsx:10'),
    )!;
    await act(async () => {
      srcBtn.click();
    });
    expect(useUiStore.getState().toasts.some((t) => t.title === '已复制源码位置')).toBe(false);
    expect(useUiStore.getState().toasts.some((t) => t.title.includes('无法自动复制'))).toBe(true);

    // 切换 B 分支：仅移除 slot B 的卡片，保留 slot A 卡片
    await act(async () => {
      root.render(<CompareStage {...baseProps} targetRef="feat-other" />);
    });
    expect(container.textContent).toContain('#from-slot-a');
    expect(container.textContent).not.toContain('#from-slot-b');

    // 切换路由：清空剩余全部已点选元素
    await act(async () => {
      root.render(<CompareStage {...baseProps} targetRef="feat-other" route="/settings" />);
    });
    expect(container.textContent).not.toContain('#from-slot-a');
    expect(container.querySelectorAll('.bl-picker-card')).toHaveLength(0);
  });

  it('iframe 内部按 Esc 上报 bl:pick:cancelled 时同步退出父窗口点选模式', async () => {
    await act(async () => {
      root.render(<CompareStage {...baseProps} />);
    });

    const [iframeA, iframeB] = Array.from(container.querySelectorAll('iframe'));
    const winA = iframeA.contentWindow!;
    const winB = iframeB.contentWindow!;
    const postA = vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
    const postB = vi.spyOn(winB, 'postMessage').mockImplementation(() => {});
    const originA = 'http://127.0.0.1:4411';
    const originB = 'http://127.0.0.1:4412';

    const pickBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('点选元素'),
    )!;
    await act(async () => {
      pickBtn.click();
    });
    expect(container.textContent).toContain('点选模式已开启');

    postA.mockClear();
    postB.mockClear();

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: 'https://evil.example',
          data: { __bl: true, slot: 'b', type: 'bl:pick:cancelled', reason: 'escape' },
        }),
      );
    });
    expect(container.textContent).toContain('点选模式已开启');

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: { __bl: true, slot: 'b', type: 'bl:pick:cancelled', reason: 'escape' },
        }),
      );
    });
    expect(container.textContent).not.toContain('点选模式已开启');
    expect(postA).toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:pick:stop' }, originA);
    expect(postB).toHaveBeenCalledWith({ __bl_cmd: true, type: 'bl:pick:stop' }, originB);
  });

  it('校验中禁用派发、SPA bl:route 清理对应槽位并携带最新路由，以及 __working__ 槽位分支映射绝不回退对比分支', async () => {
    let resolvePendingSanitize!: (value: { elements: PickedElement[] }) => void;
    const sanitizeSpy = vi.spyOn(api, 'sanitizePickedElements').mockImplementation(({ elements }) => {
      if (elements[0]?.selector === '#slow-el') {
        return new Promise<{ elements: PickedElement[] }>((resolve) => {
          resolvePendingSanitize = resolve;
        });
      }
      return Promise.resolve({ elements });
    });

    const workingBranch: BranchNode = {
      ...makeBranch('__working__'),
      isWorkingTree: true,
      isCurrent: false,
      label: '当前工作区',
    };
    const currentFeature: BranchNode = {
      ...makeBranch('feat-ui'),
      isCurrent: true,
    };
    const mainNonCurrent: BranchNode = {
      ...makeBranch('main', true),
      isCurrent: false,
    };
    const workingProps = {
      ...baseProps,
      branches: [mainNonCurrent, currentFeature, workingBranch],
      instances: {
        main: makeInstance('main', 'http://127.0.0.1:4411'),
        __working__: makeInstance('__working__', 'http://127.0.0.1:4412'),
      },
      baseRef: 'main',
      targetRef: '__working__',
    };
    useRepoStore.setState({
      repo: {
        repoPath: '/repo',
        repoName: 'demo',
        repoHash: '0123456789abcdef',
        baseBranch: 'main',
        currentBranch: 'feat-ui',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: workingProps.branches,
        instances: workingProps.instances,
      },
    });

    await act(async () => {
      root.render(
        <>
          <CompareStage {...workingProps} />
          <TaskComposer />
        </>,
      );
    });

    const [iframeA, iframeB] = Array.from(container.querySelectorAll('iframe'));
    const winA = iframeA.contentWindow!;
    const winB = iframeB.contentWindow!;
    vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
    vi.spyOn(winB, 'postMessage').mockImplementation(() => {});

    const pickBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('点选元素'),
    )!;
    await act(async () => {
      pickBtn.click();
    });

    // 1. 点选 __working__ 槽位元素（源码校验挂起中）：校验期间按钮必须禁用并提示“校验中…”
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: 'http://127.0.0.1:4412',
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:pick:selected',
            element: {
              selector: '#slow-el',
              domPath: 'div#slow-el',
              tag: 'div',
              text: '待校验元素',
              rect: { x: 0, y: 0, width: 100, height: 30 },
              styles: { display: 'block' },
              source: { file: 'src/Working.tsx', line: 15 },
            },
          },
        }),
      );
    });

    // __working__ 实例存在时同样携带 instanceId 绑定实例校验契约
    expect(sanitizeSpy).toHaveBeenCalledWith(
      expect.objectContaining({ ref: '__working__', instanceId: '__working__' }),
    );

    const verifyingBatchBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('校验中…'),
    ) as HTMLButtonElement | undefined;
    expect(verifyingBatchBtn).toBeTruthy();
    expect(verifyingBatchBtn?.disabled).toBe(true);

    // 2. 预览 B 内部发生 SPA 路由跳转（bl:route -> /pricing）：清空 B 槽位旧卡片并使在途校验响应失效
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: 'http://127.0.0.1:4412',
          data: { __bl: true, slot: 'b', type: 'bl:route', route: '/pricing' },
        }),
      );
    });
    expect(container.querySelectorAll('.bl-picker-card')).toHaveLength(0);

    // 即使先前挂起的校验此时返回，也绝不能回填已过期的旧路由卡片
    await act(async () => {
      resolvePendingSanitize({
        elements: [
          {
            selector: '#slow-el',
            domPath: 'div#slow-el',
            tag: 'div',
            text: '待校验元素',
            rect: { x: 0, y: 0, width: 100, height: 30 },
            styles: { display: 'block' },
            source: { file: 'src/Working.tsx', line: 15 },
          },
        ],
      });
      await Promise.resolve();
    });
    expect(container.querySelectorAll('.bl-picker-card')).toHaveLength(0);

    // 3. 在 /pricing 新路由下点选 __working__ 槽位元素并派发：应映射到当前非工作树分支 feat-ui 并携带 /pricing
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: 'http://127.0.0.1:4412',
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:pick:selected',
            element: {
              selector: '#pricing-cta',
              domPath: 'button#pricing-cta',
              tag: 'button',
              text: '订阅方案',
              rect: { x: 0, y: 0, width: 120, height: 36 },
              styles: { display: 'inline-flex' },
              source: { file: 'src/Pricing.tsx', line: 33 },
            },
          },
        }),
      );
      await Promise.resolve();
    });

    const sendBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '交给 Codex',
    ) as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(false);
    await act(async () => {
      sendBtn.click();
    });
    expect(useTaskStore.getState().composerDraft?.sourceRef).toBe('feat-ui');
    expect(useTaskStore.getState().composerDraft?.route).toBe('/pricing');
    expect(useTaskStore.getState().composerDraft?.compareWith).toBe('main');

    // 4. detached HEAD（无任何非工作树 isCurrent 分支）下点选 __working__：绝不回退另一侧对比分支 main，交由 TaskComposer 提示选择
    const detachedBranches: BranchNode[] = [
      mainNonCurrent,
      { ...makeBranch('feat-ui'), isCurrent: false },
      workingBranch,
    ];
    await act(async () => {
      useTaskStore.getState().closeComposer();
      useRepoStore.setState({
        repo: {
          ...useRepoStore.getState().repo!,
          currentBranch: 'HEAD',
          branches: detachedBranches,
        },
      });
    });
    await act(async () => {
      root.render(
        <>
          <CompareStage {...workingProps} branches={detachedBranches} />
          <TaskComposer />
        </>,
      );
    });
    const sendBtnDetached = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '交给 Codex',
    ) as HTMLButtonElement;
    await act(async () => {
      sendBtnDetached.click();
    });
    expect(useTaskStore.getState().composerDraft?.sourceRef).toBe('');
    expect(useTaskStore.getState().composerDraft?.requireExplicitSourceRef).toBe(true);
    const branchSelect = container.querySelector('[role="combobox"][aria-label="基准源分支"]') as HTMLButtonElement;
    expect(branchSelect.getAttribute('data-value')).toBe('');
    expect(branchSelect.textContent).toContain('请选择源分支');
  });

  it('隐藏槽位收到 bl:route 时清理过期卡片并更新路由，且多条目跨路由点选时逐条保留 pickedElements[i].route', async () => {
    vi.spyOn(api, 'sanitizePickedElements').mockImplementation(async ({ elements }) => ({ elements }));
    const createTaskSpy = vi.spyOn(api, 'createTask').mockResolvedValue(makeTask('p002'));

    await act(async () => {
      root.render(
        <>
          <CompareStage {...baseProps} />
          <TaskComposer />
        </>,
      );
    });

    const [iframeA, iframeB] = Array.from(container.querySelectorAll('iframe'));
    const winA = iframeA.contentWindow!;
    const winB = iframeB.contentWindow!;
    vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
    vi.spyOn(winB, 'postMessage').mockImplementation(() => {});
    const originA = 'http://127.0.0.1:4411';
    const originB = 'http://127.0.0.1:4412';

    const pickBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('点选元素'),
    )!;
    await act(async () => {
      pickBtn.click();
    });

    // 1. 先在可见的 A 槽位（初始路由 /dashboard）点选一个元素
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: {
            __bl: true,
            slot: 'a',
            type: 'bl:pick:selected',
            element: {
              selector: '#stale-slot-a',
              domPath: 'div#stale-slot-a',
              tag: 'div',
              text: '旧路由元素',
              rect: { x: 0, y: 0, width: 100, height: 32 },
              styles: { display: 'block' },
            },
          },
        }),
      );
    });
    expect(container.textContent).toContain('#stale-slot-a');

    // 2. 切换到“独览”模式隐藏槽位 A，随后隐藏的槽位 A 内部发生 SPA 路由跳转（/billing）
    const singleModeBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '独览',
    )!;
    await act(async () => {
      singleModeBtn.click();
    });
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: { __bl: true, slot: 'a', type: 'bl:route', route: '/billing' },
        }),
      );
    });
    expect(container.textContent).not.toContain('#stale-slot-a');
    expect(container.querySelectorAll('.bl-picker-card')).toHaveLength(0);

    // 3. 切回“并排”模式，B 槽位跳到 /analytics，随后在 A（/billing）与 B（/analytics）各自点选元素
    const splitModeBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '并排',
    )!;
    await act(async () => {
      splitModeBtn.click();
    });
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: { __bl: true, slot: 'b', type: 'bl:route', route: '/analytics' },
        }),
      );
    });
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: originA,
          data: {
            __bl: true,
            slot: 'a',
            type: 'bl:pick:selected',
            element: {
              selector: '#billing-btn',
              domPath: 'button#billing-btn',
              tag: 'button',
              text: '升级套餐',
              rect: { x: 10, y: 20, width: 120, height: 36 },
              styles: { display: 'inline-flex' },
            },
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: originB,
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:pick:selected',
            element: {
              selector: '#analytics-chart',
              domPath: 'section#analytics-chart',
              tag: 'section',
              text: '趋势图',
              rect: { x: 20, y: 80, width: 320, height: 180 },
              styles: { display: 'grid' },
            },
          },
        }),
      );
    });

    const sendBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '交给 Codex',
    )!;
    await act(async () => {
      sendBtn.click();
    });

    const draft = useTaskStore.getState().composerDraft;
    expect(draft?.pickedElements).toHaveLength(2);
    expect(draft?.pickedElements?.[0].route).toBe('/billing');
    expect(draft?.pickedElements?.[1].route).toBe('/analytics');

    const submitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('交给 Codex 执行'),
    )!;
    await act(async () => {
      submitBtn.click();
    });
    expect(createTaskSpy).toHaveBeenCalledTimes(1);
    expect(createTaskSpy.mock.calls[0][0].context?.pickedElements?.[0].route).toBe('/billing');
    expect(createTaskSpy.mock.calls[0][0].context?.pickedElements?.[1].route).toBe('/analytics');
  });

  it('detached HEAD 下混选包含 __working__ 的多槽位条目时强制显式选择基准分支，且校验携带 __working__ 实例 ID', async () => {
    const sanitizeSpy = vi
      .spyOn(api, 'sanitizePickedElements')
      .mockImplementation(async ({ elements }) => ({ elements }));

    const workingBranch: BranchNode = {
      ...makeBranch('__working__'),
      isWorkingTree: true,
      isCurrent: false,
      label: '当前工作区',
    };
    const detachedBranches: BranchNode[] = [
      { ...makeBranch('main', true), isCurrent: false },
      { ...makeBranch('feat-ui'), isCurrent: false },
      workingBranch,
    ];
    const workingInst: PreviewInstance = {
      ...makeInstance('__working__', 'http://127.0.0.1:4412'),
      id: 'inst-working-42',
    };
    const detachedProps = {
      ...baseProps,
      branches: detachedBranches,
      instances: {
        main: makeInstance('main', 'http://127.0.0.1:4411'),
        __working__: workingInst,
      },
      baseRef: 'main',
      targetRef: '__working__',
    };
    useRepoStore.setState({
      repo: {
        repoPath: '/repo',
        repoName: 'demo',
        repoHash: '0123456789abcdef',
        baseBranch: 'main',
        currentBranch: 'HEAD',
        framework: 'vite',
        packageManager: 'npm',
        detectedDevCommand: 'npm run dev',
        branches: detachedBranches,
        instances: detachedProps.instances,
      },
    });

    await act(async () => {
      root.render(
        <>
          <CompareStage {...detachedProps} />
          <TaskComposer />
        </>,
      );
    });

    const [iframeA, iframeB] = Array.from(container.querySelectorAll('iframe'));
    const winA = iframeA.contentWindow!;
    const winB = iframeB.contentWindow!;
    vi.spyOn(winA, 'postMessage').mockImplementation(() => {});
    vi.spyOn(winB, 'postMessage').mockImplementation(() => {});

    const pickBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('点选元素'),
    )!;
    await act(async () => {
      pickBtn.click();
    });

    // 混选：同时点选 slot A (main) 与 slot B (__working__)
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winA,
          origin: 'http://127.0.0.1:4411',
          data: {
            __bl: true,
            slot: 'a',
            type: 'bl:pick:selected',
            element: {
              selector: '#base-nav',
              domPath: 'nav#base-nav',
              tag: 'nav',
              text: '原版导航',
              rect: { x: 0, y: 0, width: 300, height: 48 },
              styles: { display: 'flex' },
            },
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: 'http://127.0.0.1:4412',
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:pick:selected',
            element: {
              selector: '#working-cta',
              domPath: 'button#working-cta',
              tag: 'button',
              text: '工作区按钮',
              rect: { x: 10, y: 60, width: 140, height: 40 },
              styles: { display: 'inline-flex' },
              source: { file: 'src/WorkingCta.tsx', line: 12 },
            },
          },
        }),
      );
      await Promise.resolve();
    });

    expect(sanitizeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        ref: '__working__',
        instanceId: 'inst-working-42',
      }),
    );

    const sendBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '交给 Codex',
    )!;
    await act(async () => {
      sendBtn.click();
    });

    expect(useTaskStore.getState().composerDraft?.sourceRef).toBe('');
    expect(useTaskStore.getState().composerDraft?.requireExplicitSourceRef).toBe(true);
    const branchSelect = container.querySelector('[role="combobox"][aria-label="基准源分支"]') as HTMLButtonElement;
    expect(branchSelect.getAttribute('data-value')).toBe('');
    expect(branchSelect.textContent).toContain('请选择源分支');
  });

  it('UX Top 1: PickedElementsTray 采用单行紧凑胶囊，点击胶囊才按需展开样式与 DOM 路径详情', async () => {
    vi.spyOn(api, 'sanitizePickedElements').mockImplementation(async ({ elements }) => ({ elements }));

    await act(async () => {
      root.render(<CompareStage {...baseProps} />);
    });

    const [, iframeB] = Array.from(container.querySelectorAll('iframe'));
    const winB = iframeB.contentWindow!;
    vi.spyOn(winB, 'postMessage').mockImplementation(() => {});

    const pickBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('点选元素'),
    )!;
    await act(async () => {
      pickBtn.click();
    });

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: winB,
          origin: 'http://127.0.0.1:4412',
          data: {
            __bl: true,
            slot: 'b',
            type: 'bl:pick:selected',
            element: {
              selector: 'div.hero-card',
              domPath: 'main > section.hero > div.hero-card',
              tag: 'div',
              text: '卡片标题',
              rect: { x: 10, y: 20, width: 300, height: 120 },
              styles: { display: 'flex', padding: '16px' },
              source: { file: 'src/HomePage.tsx', line: 19, component: 'HomePage' },
            },
          },
        }),
      );
      await Promise.resolve();
    });

    // 默认单行紧凑态不展开样式详情
    expect(container.querySelector('[data-testid="picked-element-detail"]')).toBeNull();

    // 点击胶囊展开详情，展示完整 domPath 与样式芯片
    const expandBtn = container.querySelector('.bl-picker-card button[aria-expanded]') as HTMLButtonElement;
    expect(expandBtn.getAttribute('aria-expanded')).toBe('false');
    await act(async () => {
      expandBtn.click();
    });
    expect(expandBtn.getAttribute('aria-expanded')).toBe('true');
    const detail = container.querySelector('[data-testid="picked-element-detail"]');
    expect(detail).not.toBeNull();
    expect(detail?.textContent).toContain('main > section.hero > div.hero-card');
    expect(detail?.textContent).toContain('padding: 16px');
  });
});
