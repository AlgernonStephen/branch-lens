import { useEffect, useRef } from 'react';
import {
  isCommitShaRef,
  useCompareStore,
  useRepoStore,
  useUiStore,
  type CodeDiffDisplayMode,
  type CompareSurface,
  type WorkspaceMode,
} from '../stores';
import { storeBridge } from '../stores/shared';
import type { RepoTreeResponse } from '../types';

export interface DeepLinkParams {
  mode?: WorkspaceMode;
  base?: string;
  target?: string;
  surface?: CompareSurface;
  codeDiffMode?: CodeDiffDisplayMode;
  route?: string;
}

const VALID_MODES = new Set<string>(['tree', 'compare', 'annotate', 'chronicle']);
const VALID_SURFACES = new Set<string>(['visual', 'code', 'matrix']);
const VALID_CODE_DIFF_MODES = new Set<string>(['plain', 'code']);

// 与 server/launcher.ts buildBranchLensUrl 保持完全一致的白名单约束
const INVALID_REF_RE = /[\x00-\x20\x7f\\~^:?*\[]|\.\.|@\{/;
const VALID_ROUTE_PREFIX_RE = /^\/(?!\/|%2f|%5c)/i;
const INVALID_ROUTE_CHAR_RE = /[\\\x00-\x1f\x7f]/;

function parseSafeRef(raw: string | null): string | undefined {
  if (!raw || raw.startsWith('-') || INVALID_REF_RE.test(raw)) return undefined;
  return raw;
}

function parseSafeRoute(raw: string | null): string | undefined {
  if (!raw || !VALID_ROUTE_PREFIX_RE.test(raw) || INVALID_ROUTE_CHAR_RE.test(raw)) {
    return undefined;
  }
  return raw;
}

export function parseDeepLinkParams(search: string): DeepLinkParams {
  if (!search) return {};
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search);
  } catch {
    return {};
  }

  const out: DeepLinkParams = {};
  const mode = params.get('mode');
  if (mode && VALID_MODES.has(mode)) out.mode = mode as WorkspaceMode;

  const base = parseSafeRef(params.get('base'));
  if (base) out.base = base;

  const target = parseSafeRef(params.get('target'));
  if (target) out.target = target;

  const surface = params.get('surface');
  if (surface && VALID_SURFACES.has(surface)) out.surface = surface as CompareSurface;

  const codeDiffMode = params.get('codeDiffMode');
  if (codeDiffMode && VALID_CODE_DIFF_MODES.has(codeDiffMode)) {
    out.codeDiffMode = codeDiffMode as CodeDiffDisplayMode;
  }

  const route = parseSafeRoute(params.get('route'));
  if (route) out.route = route;

  return out;
}

export function hasDeepLinkParams(params: DeepLinkParams): boolean {
  return Boolean(
    params.mode ||
      params.base ||
      params.target ||
      params.surface ||
      params.codeDiffMode ||
      params.route,
  );
}

function resolveRepoRef(repo: RepoTreeResponse, candidate: string | undefined): string | null {
  if (!candidate) return null;
  if (repo.branches.some((b) => b.ref === candidate)) return candidate;
  const trunk = repo.trunkCommits?.find((c) => c.sha === candidate || c.shortSha === candidate);
  if (trunk) return trunk.sha;
  // REQ-032: 已删除 --no-ff 合并分支的精确历史提交 SHA 不在 branches/trunkCommits 中，应原样保留
  if (isCommitShaRef(candidate)) return candidate;
  return null;
}

export function applyDeepLink(params: DeepLinkParams, repo: RepoTreeResponse): void {
  if (!hasDeepLinkParams(params)) return;

  const compare = useCompareStore.getState();
  const ui = useUiStore.getState();
  const explicitRoute = params.route;

  if (explicitRoute) {
    compare.setRoute(explicitRoute);
  }
  if (params.codeDiffMode) {
    compare.setCodeDiffMode(params.codeDiffMode);
  }

  const resolvedBase = resolveRepoRef(repo, params.base) ?? repo.baseBranch;
  const resolvedTarget = resolveRepoRef(repo, params.target);

  if (params.mode === 'chronicle') {
    if (params.base) compare.setCompareBaseRef(resolvedBase);
    if (resolvedTarget) compare.setCompareTargetRef(resolvedTarget);
    ui.setMode('chronicle', { userInitiated: true });
    return;
  }

  if (params.mode === 'tree') {
    if (params.base) compare.setCompareBaseRef(resolvedBase);
    if (resolvedTarget) compare.setCompareTargetRef(resolvedTarget);
    ui.setMode('tree', { userInitiated: true });
    return;
  }

  if (params.mode === 'annotate') {
    compare.setCompareBaseRef(resolvedBase);
    if (resolvedTarget) {
      ui.setMode('annotate', { userInitiated: true });
      void storeBridge.enterAnnotate?.(resolvedBase, resolvedTarget, explicitRoute);
    } else {
      ui.setMode('annotate', { userInitiated: true });
    }
    return;
  }

  if (params.mode === 'compare') {
    compare.setCompareBaseRef(resolvedBase);
    if (resolvedTarget) {
      compare.setCompareTargetRef(resolvedTarget);
    }

    if (params.surface === 'code') {
      compare.openBackendDiff(params.codeDiffMode);
      ui.setMode('compare', { userInitiated: true });
      if (resolvedTarget) {
        void compare.resolveTargetsForPair(resolvedBase, resolvedTarget, !explicitRoute);
      }
      return;
    }

    if (params.surface === 'matrix') {
      compare.setCompareSurface('matrix');
      ui.setMode('compare', { userInitiated: true });
      if (resolvedTarget) {
        void compare.resolveTargetsForPair(resolvedBase, resolvedTarget, !explicitRoute);
      }
      return;
    }

    if (resolvedTarget) {
      ui.setMode('compare', { userInitiated: true });
      void compare.enterCompare(
        resolvedBase,
        resolvedTarget,
        Boolean(explicitRoute),
        params.surface === 'visual',
      );
    } else {
      ui.setMode('compare', { userInitiated: true });
    }
    return;
  }

  // 未指定 mode 但显式提供有效 base/target 时温和同步选中状态
  if (params.base) compare.setCompareBaseRef(resolvedBase);
  if (resolvedTarget) compare.setCompareTargetRef(resolvedTarget);
}

/**
 * 首次初始化完成并加载仓库树后，仅执行一次 URL 深链接解析与直达跳转。
 */
export function useDeepLink(): void {
  const booting = useRepoStore((s) => s.booting);
  const repo = useRepoStore((s) => s.repo);
  const appliedRef = useRef(false);

  useEffect(() => {
    if (appliedRef.current || booting || !repo) return;
    appliedRef.current = true;
    const search = typeof window !== 'undefined' ? window.location.search : '';
    const parsed = parseDeepLinkParams(search);
    if (hasDeepLinkParams(parsed)) {
      applyDeepLink(parsed, repo);
    }
  }, [booting, repo]);
}
