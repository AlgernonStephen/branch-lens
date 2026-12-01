import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRepoStore, useUiStore } from '../../../stores';
import type { BranchNode, PreviewInstance } from '../../../types';

const EMPTY_LOGS: string[] = [];

// 剥离终端 ANSI 颜色/光标控制序列（CSI / OSC / 单字节 ESC）
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;

export function stripAnsiAndCleanLine(raw: string): string {
  const withoutAnsi = raw.replace(ANSI_ESCAPE_RE, '');
  const segments = withoutAnsi.split('\r');
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const trimmed = segments[i].trim();
    if (trimmed) return trimmed;
  }
  return '';
}

export function extractRecentProgressLogs(rawLogs: readonly string[], maxLines = 3): string[] {
  const cleaned: string[] = [];
  for (const entry of rawLogs) {
    if (!entry) continue;
    for (const part of entry.split('\n')) {
      const line = stripAnsiAndCleanLine(part);
      if (line) cleaned.push(line);
    }
  }
  return cleaned.slice(-maxLines);
}

function formatElapsedTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return `已耗时 ${safe}s`;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `已耗时 ${mins}m ${secs}s`;
}

function resolveBusyStageLabel(status: PreviewInstance['status'] | undefined): string | null {
  if (status === 'installing') return '安装依赖';
  if (status === 'preparing') return '准备工作区';
  if (status === 'starting') return '启动服务';
  return null;
}

function extractErrorLines(inst: PreviewInstance, rawLogs: readonly string[]): string[] {
  const candidates: string[] = [];
  const rawPrimary = (inst.error || inst.statusMessage || '').trim();
  if (rawPrimary) {
    for (const line of rawPrimary.split(/\r?\n/)) {
      const cleaned = stripAnsiAndCleanLine(line);
      if (cleaned) candidates.push(cleaned);
    }
  }
  const trailingLogs = rawLogs
    .map((l) => stripAnsiAndCleanLine(l))
    .filter(Boolean)
    .slice(-6);
  const errorLogs = trailingLogs.filter((l) => /error|err!|fail|exception|enoent|eaddrinuse|cannot|未找到|失败/i.test(l));
  const pool = errorLogs.length > 0 ? errorLogs : trailingLogs;
  for (const line of pool.slice(-3)) {
    if (!candidates.includes(line)) candidates.push(line);
  }
  return candidates.slice(0, 3);
}

export interface FramePlaceholderProps {
  role: string;
  branchRef: string | null;
  inst: PreviewInstance | undefined;
  liveLogs?: string[];
  isTargetSlot?: boolean;
  branches: BranchNode[];
  baseRef: string | null;
  targetRef: string | null;
  onBaseChange: (ref: string) => void;
  onTargetChange: (ref: string) => void;
  onRetryStart: (ref: string) => void;
  onBackToTree: () => void;
  onOpenLogs: () => void;
}

export const FramePlaceholder: React.FC<FramePlaceholderProps> = ({
  role,
  branchRef,
  inst,
  liveLogs,
  isTargetSlot = false,
  branches,
  baseRef,
  targetRef,
  onBaseChange,
  onTargetChange,
  onRetryStart,
  onBackToTree,
  onOpenLogs,
}) => {
  const busy =
    inst?.status === 'preparing' || inst?.status === 'installing' || inst?.status === 'starting';

  const storeLiveLogs = useRepoStore((s) =>
    liveLogs === undefined && branchRef ? s.instanceLogsByRef[branchRef] : undefined,
  );
  const effectiveLiveLogs = liveLogs ?? storeLiveLogs;
  const mergedRawLogs =
    effectiveLiveLogs && effectiveLiveLogs.length > 0
      ? effectiveLiveLogs
      : inst?.logs ?? EMPTY_LOGS;

  const validStartedAt =
    typeof inst?.startedAt === 'number' &&
    Number.isFinite(inst.startedAt) &&
    inst.startedAt > 1_000_000_000_000
      ? inst.startedAt
      : null;
  const fallbackStartRef = useRef<number>(Date.now());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!busy) return;
    const now = Date.now();
    if (validStartedAt === null) {
      fallbackStartRef.current = now;
    }
    setNowMs(now);
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [busy, validStartedAt, branchRef, inst?.id]);

  const recentProgressLogs = useMemo(
    () => (busy ? extractRecentProgressLogs(mergedRawLogs, 3) : EMPTY_LOGS),
    [busy, mergedRawLogs],
  );

  if (!branchRef) {
    const candidates = branches.filter((b) => b.ref !== (isTargetSlot ? baseRef : targetRef));
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center max-w-md mx-auto">
        <div className="text-[20px] font-semibold tracking-tight mb-2">请选择{role}</div>
        <p className="text-[13px] mb-5" style={{ color: 'var(--muted)' }}>
          可直接点选下方分支立即开启对比，或返回分支树全景挑选。
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2 mb-5">
          {candidates.slice(0, 6).map((b) => (
            <button
              key={b.ref}
              type="button"
              onClick={() => (isTargetSlot ? onTargetChange(b.ref) : onBaseChange(b.ref))}
              className="bl-pill-action text-[13px] font-medium"
            >
              {b.label}
            </button>
          ))}
        </div>
        <button type="button" onClick={onBackToTree} className="sheet-link text-[13px]">
          ← 返回分支树挑选
        </button>
      </div>
    );
  }

  if (inst?.status === 'error') {
    const errorLines = extractErrorLines(inst, mergedRawLogs);
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center max-w-md mx-auto">
        <div className="caps mb-2" style={{ color: 'var(--redline, var(--accent))' }}>
          ■ 启动失败
        </div>
        {errorLines.length > 0 ? (
          <div
            data-testid="frame-error-lines"
            className="w-full mb-4 p-2.5 rounded-lg text-left mono text-[11.5px] leading-relaxed space-y-1 break-all"
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--hair-strong)',
              color: 'var(--muted)',
            }}
          >
            {errorLines.map((line, i) => (
              <div key={i} className="line-clamp-2">
                {line}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[13px] mb-4 break-all" style={{ color: 'var(--muted)' }}>
            预览服务未能正常启动，请检查项目启动命令或查看运行日志。
          </p>
        )}
        <div className="flex items-center justify-center flex-wrap gap-3 text-[12.5px]">
          <button
            type="button"
            onClick={() => onRetryStart(branchRef)}
            className="sheet-btn sheet-btn-primary"
          >
            重试启动 →
          </button>
          <button
            type="button"
            onClick={() => useUiStore.getState().setSettingsOpen(true, 'repo')}
            className="sheet-btn"
          >
            配置启动命令 →
          </button>
          <button
            type="button"
            onClick={onOpenLogs}
            className="hover:underline underline-offset-4"
            style={{ color: 'var(--muted)' }}
          >
            查看日志
          </button>
        </div>
      </div>
    );
  }

  const startAnchorMs = validStartedAt ?? fallbackStartRef.current;
  const elapsedSeconds = Math.max(0, Math.floor((nowMs - startAnchorMs) / 1000));
  const stageLabel = resolveBusyStageLabel(inst?.status);

  return (
    <div className="flex-1 flex flex-col items-center justify-center p-6 sm:p-8 text-center min-w-0">
      {busy ? (
        <>
          <div className="bl-spinner mb-3.5" />
          <div
            data-testid="frame-status-message"
            className="text-[14px] font-semibold leading-snug mb-1.5 max-w-md break-words"
            style={{ color: 'var(--ink)' }}
          >
            {inst?.statusMessage || '正在启动预览…'}
          </div>
          <div
            className="flex items-center justify-center gap-2 flex-wrap mb-3 text-[11.5px] mono"
            style={{ color: 'var(--muted)' }}
          >
            {stageLabel && (
              <span className="bl-frame-stage-tag">{stageLabel}</span>
            )}
            <span data-testid="frame-elapsed-time">{formatElapsedTime(elapsedSeconds)}</span>
          </div>
          {recentProgressLogs.length > 0 && (
            <div
              data-testid="frame-progress-logs"
              className="bl-frame-progress-logs w-full max-w-md p-2.5 text-left mono text-[11px] leading-relaxed space-y-1 overflow-hidden"
            >
              {recentProgressLogs.map((line, i) => {
                const isLatest = i === recentProgressLogs.length - 1;
                return (
                  <div
                    key={`${i}-${line}`}
                    data-latest={isLatest ? 'true' : undefined}
                    title={line}
                    className="truncate"
                    style={{
                      color: isLatest ? 'var(--ink)' : 'var(--faint)',
                      fontWeight: isLatest ? 550 : 400,
                    }}
                  >
                    {line}
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="text-[13.5px] mb-3.5" style={{ color: 'var(--muted)' }}>
            分支{' '}
            <span className="mono font-medium" style={{ color: 'var(--ink)' }}>
              {branchRef}
            </span>{' '}
            尚未启动预览服务
          </div>
          <button
            type="button"
            onClick={() => onRetryStart(branchRef)}
            className="sheet-btn sheet-btn-primary"
          >
            启动预览 →
          </button>
        </>
      )}
    </div>
  );
};
