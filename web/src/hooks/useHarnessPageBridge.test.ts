// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THEME_STORAGE_KEY, useRepoStore, useUiStore } from '../stores';
import type { AppConfigResponse } from '../types';
import {
  createDefaultSessionSources,
  createDefaultSessionSourceStatuses,
} from '../ui/sessionSourcesMeta';
import { useHarnessPageBridge } from './useDshSwitchStyle';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeConfig(overrides: Partial<AppConfigResponse> = {}): AppConfigResponse {
  return {
    sessionSources: createDefaultSessionSources(),
    sessionSourceStatuses: createDefaultSessionSourceStatuses(),
    activeRepoPath: '/tmp/dsh-theme-sync',
    recentRepos: [],
    repoConfig: {},
    chromePath: null,
    ai: {
      provider: 'none',
      model: '',
      baseUrl: '',
      hasApiKey: false,
      apiKeyMasked: '',
      autoAnalyzeNewBranches: false,
      autoPreloadAi: false,
    },
    host: 'harness-page',
    ...overrides,
  };
}

const BridgeProbe: React.FC = () => {
  useHarnessPageBridge();
  return null;
};

describe('useHarnessPageBridge DSH 宿主主题同步（bl:host-theme）', () => {
  let container: HTMLDivElement;
  let root: Root;
  let originalParentDescriptor: PropertyDescriptor | undefined;
  let parentPostMessage: ReturnType<typeof vi.fn>;

  const attachMockParent = (doc?: Document) => {
    parentPostMessage = vi.fn();
    const fakeParent = {
      postMessage: parentPostMessage,
      ...(doc ? { document: doc } : {}),
    } as unknown as Window;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      get: () => fakeParent,
    });
    return fakeParent;
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    originalParentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent');
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-style');
    document.documentElement.removeAttribute('data-dsh-layout');
    window.history.replaceState({}, '', '/branch-lens/?host=harness-page');

    useUiStore.setState({ theme: 'light', visualStyle: 'glass' });
    useRepoStore.setState({
      booting: true,
      repo: null,
      dshLayoutMode: null,
      config: makeConfig({ host: 'harness-page' }),
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    if (originalParentDescriptor) {
      Object.defineProperty(window, 'parent', originalParentDescriptor);
    }
    window.history.replaceState({}, '', '/');
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-style');
    document.documentElement.removeAttribute('data-dsh-layout');
    useRepoStore.setState({ dshLayoutMode: null });
    vi.restoreAllMocks();
  });

  it('glass 材质下接收同源 bl:host-theme 在 light 与 dark 间实时切换且保留 glass 材质', async () => {
    const fakeParent = attachMockParent();
    useUiStore.setState({ theme: 'light', visualStyle: 'glass' });
    document.documentElement.setAttribute('data-style', 'glass');

    await act(async () => {
      root.render(React.createElement(BridgeProbe));
    });

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: fakeParent,
          data: { source: 'branch-lens-dsh', type: 'bl:host-theme', mode: 'dark' },
        }),
      );
    });

    expect(useUiStore.getState().theme).toBe('dark');
    expect(useUiStore.getState().visualStyle).toBe('glass');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-style')).toBe('glass');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: fakeParent,
          data: { source: 'branch-lens-dsh', type: 'bl:host-theme', mode: 'light' },
        }),
      );
    });

    expect(useUiStore.getState().theme).toBe('light');
    expect(useUiStore.getState().visualStyle).toBe('glass');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('sheet 材质下接收同源 bl:host-theme 切换明暗模式并完整保留 sheet 材质', async () => {
    const fakeParent = attachMockParent();
    useUiStore.setState({ theme: 'light', visualStyle: 'sheet' });
    document.documentElement.setAttribute('data-style', 'sheet');

    await act(async () => {
      root.render(React.createElement(BridgeProbe));
    });

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: fakeParent,
          data: { source: 'branch-lens-dsh', type: 'bl:host-theme', mode: 'dark' },
        }),
      );
    });

    expect(useUiStore.getState().theme).toBe('dark');
    expect(useUiStore.getState().visualStyle).toBe('sheet');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-style')).toBe('sheet');

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: fakeParent,
          data: { source: 'branch-lens-dsh', type: 'bl:host-theme', mode: 'light' },
        }),
      );
    });

    expect(useUiStore.getState().theme).toBe('light');
    expect(useUiStore.getState().visualStyle).toBe('sheet');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.getAttribute('data-style')).toBe('sheet');
  });

  it('挂载时若同源父文档 body 已带 data-ds-dark-theme 则直接初始化为 dark（保留材质且不回发 postMessage）', async () => {
    const hostDoc = document.implementation.createHTMLDocument('dsh-host');
    hostDoc.body.setAttribute('data-ds-dark-theme', '');
    attachMockParent(hostDoc);

    useUiStore.setState({ theme: 'light', visualStyle: 'sheet' });

    await act(async () => {
      root.render(React.createElement(BridgeProbe));
    });

    expect(useUiStore.getState().theme).toBe('dark');
    expect(useUiStore.getState().visualStyle).toBe('sheet');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(parentPostMessage).not.toHaveBeenCalled();
  });

  it('非 harness-page 宿主及跨源、非法来源或非法 mode 的消息全部忽略', async () => {
    const fakeParent = attachMockParent();
    const otherFrame = document.createElement('iframe');
    document.body.appendChild(otherFrame);
    useUiStore.setState({ theme: 'light', visualStyle: 'glass' });

    await act(async () => {
      root.render(React.createElement(BridgeProbe));
    });

    // 1. 跨源消息
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://evil.example.com',
          source: fakeParent,
          data: { source: 'branch-lens-dsh', type: 'bl:host-theme', mode: 'dark' },
        }),
      );
    });
    // 2. 非父窗口 source
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: otherFrame.contentWindow,
          data: { source: 'branch-lens-dsh', type: 'bl:host-theme', mode: 'dark' },
        }),
      );
    });
    // 3. 非法 data.source / data.type / data.mode
    for (const data of [
      { source: 'other-plugin', type: 'bl:host-theme', mode: 'dark' },
      { source: 'branch-lens-dsh', type: 'bl:other', mode: 'dark' },
      { source: 'branch-lens-dsh', type: 'bl:host-theme', mode: 'glass-dark' },
      { source: 'branch-lens-dsh', type: 'bl:host-theme', mode: null },
    ]) {
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            source: fakeParent,
            data,
          }),
        );
      });
    }
    expect(useUiStore.getState().theme).toBe('light');

    // 4. 非 harness-page 宿主完全忽略
    for (const host of ['browser', 'desktop', 'harness-panel'] as const) {
      await act(async () => {
        window.history.replaceState({}, '', `/?host=${host}`);
        useRepoStore.setState({ config: makeConfig({ host }) });
        root.render(React.createElement(BridgeProbe));
      });
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            source: fakeParent,
            data: { source: 'branch-lens-dsh', type: 'bl:host-theme', mode: 'dark' },
          }),
        );
      });
      expect(useUiStore.getState().theme).toBe('light');
    }

    otherFrame.remove();
  });

  it('REQ-055: 首次挂载同步读取同源父窗口 .bl-dsh-overlay[data-layout="split"|"fullscreen"] 写入 dataset.dshLayout 与 store', async () => {
    for (const initialLayout of ['split', 'fullscreen'] as const) {
      document.documentElement.removeAttribute('data-dsh-layout');
      useRepoStore.setState({ dshLayoutMode: null });

      const hostDoc = document.implementation.createHTMLDocument('dsh-host-layout');
      const overlay = hostDoc.createElement('section');
      overlay.className = 'bl-dsh-overlay';
      overlay.setAttribute('data-layout', initialLayout);
      hostDoc.body.appendChild(overlay);
      attachMockParent(hostDoc);

      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);

      await act(async () => {
        root.render(React.createElement(BridgeProbe));
      });

      expect(useRepoStore.getState().dshLayoutMode).toBe(initialLayout);
      expect(document.documentElement.dataset.dshLayout).toBe(initialLayout);
      expect(parentPostMessage).not.toHaveBeenCalled();
    }
  });

  it('REQ-055: 同源父文档不可访问或无合法 data-layout 时保持默认，收到同源 bl:layout-mode 即时切换且拒收跨源消息', async () => {
    // 1. 跨域访问 parent.document 抛异常时静默兜底不报错
    const restrictedParent = {
      postMessage: vi.fn(),
      get document() {
        throw new DOMException('Blocked a frame from accessing a cross-origin frame.', 'SecurityError');
      },
    } as unknown as Window;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      get: () => restrictedParent,
    });

    await act(async () => {
      root.render(React.createElement(BridgeProbe));
    });
    expect(useRepoStore.getState().dshLayoutMode).toBeNull();
    expect(document.documentElement.dataset.dshLayout).toBeUndefined();

    // 2. 收到跨源或非法 bl:layout-mode 全部忽略
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://evil.example.com',
          source: restrictedParent,
          data: { source: 'branch-lens-dsh', type: 'bl:layout-mode', mode: 'fullscreen' },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: restrictedParent,
          data: { source: 'branch-lens-dsh', type: 'bl:layout-mode', mode: 'invalid-mode' },
        }),
      );
    });
    expect(useRepoStore.getState().dshLayoutMode).toBeNull();
    expect(document.documentElement.dataset.dshLayout).toBeUndefined();

    // 3. 收到同源合法 bl:layout-mode 在 fullscreen 与 split 之间即时同步
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: restrictedParent,
          data: { source: 'branch-lens-dsh', type: 'bl:layout-mode', mode: 'fullscreen' },
        }),
      );
    });
    expect(useRepoStore.getState().dshLayoutMode).toBe('fullscreen');
    expect(document.documentElement.dataset.dshLayout).toBe('fullscreen');

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: restrictedParent,
          data: { source: 'branch-lens-dsh', type: 'bl:layout-mode', mode: 'split' },
        }),
      );
    });
    expect(useRepoStore.getState().dshLayoutMode).toBe('split');
    expect(document.documentElement.dataset.dshLayout).toBe('split');
  });
});
