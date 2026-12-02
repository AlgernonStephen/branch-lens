import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useRepoStore } from '../../stores';
import type { AppConfigResponse, LocalSessionSource } from '../../types';
import {
  LOCAL_SESSION_SOURCE_META,
  STORAGE_KIND_LABELS,
  resolveSessionSourceStatuses,
} from '../../ui/sessionSourcesMeta';

interface SessionSourcesCardProps {
  config: AppConfigResponse | null;
}

export const SessionSourcesCard: React.FC<SessionSourcesCardProps> = ({ config }) => {
  const saveSettings = useRepoStore((s) => s.saveSettings);
  const [savingMap, setSavingMap] = useState<Partial<Record<LocalSessionSource, boolean>>>({});
  const [rowErrors, setRowErrors] = useState<Partial<Record<LocalSessionSource, string>>>({});
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, []);

  const statuses = useMemo(() => resolveSessionSourceStatuses(config), [config]);
  const detectedCount = useMemo(() => statuses.filter((s) => s.detected).length, [statuses]);
  const enabledCount = useMemo(() => statuses.filter((s) => s.enabled).length, [statuses]);

  const handleToggle = async (id: LocalSessionSource, nextEnabled: boolean, label: string) => {
    if (savingMap[id]) return;
    setSavingMap((prev) => ({ ...prev, [id]: true }));
    setRowErrors((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    try {
      await saveSettings({ sessionSources: { [id]: nextEnabled } });
      if (!mountedRef.current) return;
      setStatusNotice(
        `已${nextEnabled ? '启用' : '停用'}「${label}」来源，返回开发历程与执行轨迹页自动生效`,
      );
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      noticeTimerRef.current = window.setTimeout(() => {
        noticeTimerRef.current = null;
        if (mountedRef.current) setStatusNotice(null);
      }, 3600);
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setRowErrors((prev) => ({ ...prev, [id]: msg || '保存失败，请稍后重试' }));
    } finally {
      if (mountedRef.current) {
        setSavingMap((prev) => ({ ...prev, [id]: false }));
      }
    }
  };

  return (
    <section
      className="bl-ss-card pb-3.5"
      style={{ borderBottom: '1px solid var(--hair)' }}
      data-testid="settings-session-sources-card"
      aria-label="本地对话记录来源"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
        <div className="caps">本地对话记录来源</div>
        <div className="mono text-[11px]" style={{ color: 'var(--muted)' }}>
          已检测 {detectedCount}/{statuses.length} · 已启用 {enabledCount}/{statuses.length}
        </div>
      </div>

      {/* 合规信任声明（置顶醒目小字横条） */}
      <div
        className="bl-ss-compliance-banner"
        data-testid="session-sources-compliance-banner"
        role="note"
      >
        <ShieldCheck size={13} className="bl-ss-compliance-icon shrink-0" aria-hidden="true" />
        <span>仅本机只读解析日志文件，不读账号凭证 / Token，不联网</span>
      </div>

      <div className="bl-ss-list" role="list">
        {statuses.map((item) => {
          const isSaving = Boolean(savingMap[item.id]);
          const rowError = rowErrors[item.id];
          const colorToken =
            LOCAL_SESSION_SOURCE_META[item.id]?.colorToken ?? 'var(--muted)';
          const kindLabel = STORAGE_KIND_LABELS[item.storageKind] ?? item.storageKind;

          return (
            <div
              key={item.id}
              role="listitem"
              className="bl-ss-row"
              data-testid={`session-source-row-${item.id}`}
              data-detected={item.detected ? 'true' : 'false'}
              data-enabled={item.enabled ? 'true' : 'false'}
            >
              <div className="bl-ss-row-main">
                <div className="bl-ss-row-title-line">
                  <span
                    className="bl-ss-dot"
                    style={{ background: colorToken }}
                    aria-hidden="true"
                  />
                  <span className="bl-ss-label">{item.label}</span>
                  <span className="bl-ss-kind mono">{kindLabel}</span>
                  <span
                    className="bl-ss-detect-badge"
                    data-testid={`session-source-status-${item.id}`}
                    data-detected={item.detected ? 'true' : 'false'}
                  >
                    {item.detected ? '已检测到' : '未安装'}
                  </span>
                </div>

                <div className="bl-ss-desc">{item.description}</div>

                {item.detected && item.detectedPath && (
                  <div
                    className="bl-ss-path mono"
                    data-testid={`session-source-path-${item.id}`}
                    title={item.detectedPath}
                  >
                    {item.detectedPath}
                  </div>
                )}

                {rowError && (
                  <div
                    className="bl-ss-error"
                    data-testid={`session-source-error-${item.id}`}
                    role="alert"
                  >
                    {rowError}
                  </div>
                )}
              </div>

              <div className="bl-ss-row-ctrl">
                {isSaving && (
                  <span className="text-[10.5px]" style={{ color: 'var(--faint)' }}>
                    保存中…
                  </span>
                )}
                <button
                  type="button"
                  role="switch"
                  aria-checked={item.enabled}
                  aria-label={`${item.enabled ? '停用' : '启用'} ${item.label} 本地对话记录`}
                  data-testid={`session-source-toggle-${item.id}`}
                  data-checked={item.enabled ? 'true' : 'false'}
                  disabled={isSaving}
                  onClick={() => void handleToggle(item.id, !item.enabled, item.label)}
                  className="bl-ss-switch"
                >
                  <span className="bl-ss-switch-thumb" aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {statusNotice && (
        <div
          className="bl-ss-notice"
          data-testid="session-sources-update-notice"
          role="status"
          aria-live="polite"
        >
          ✓ {statusNotice}
        </div>
      )}
    </section>
  );
};
