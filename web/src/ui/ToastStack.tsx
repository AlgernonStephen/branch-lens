import React, { useEffect, useState } from 'react';
import { Check, Copy, RotateCcw, X } from 'lucide-react';
import { useUiStore, type ToastItem } from '../stores';

const ToastCard: React.FC<{ item: ToastItem; onDismiss: (id: string) => void }> = ({
  item,
  onDismiss,
}) => {
  const [remainingSec, setRemainingSec] = useState<number | null>(() =>
    item.expiresAt ? Math.max(0, Math.ceil((item.expiresAt - Date.now()) / 1000)) : null,
  );
  const [acting, setActing] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!item.expiresAt) return;
    const tick = () => {
      const leftMs = item.expiresAt! - Date.now();
      if (leftMs <= 0) {
        onDismiss(item.id);
        return;
      }
      setRemainingSec(Math.ceil(leftMs / 1000));
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [item.id, item.expiresAt, onDismiss]);

  const handleAction = async () => {
    if (!item.onAction || acting) return;
    setActing(true);
    try {
      await item.onAction();
      onDismiss(item.id);
    } finally {
      setActing(false);
    }
  };

  const handleCopy = async () => {
    if (!item.copyCommand) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(item.copyCommand);
      } else {
        const ta = document.createElement('textarea');
        ta.value = item.copyCommand;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // 忽略剪贴板受限异常
    }
  };

  const toneColor =
    item.tone === 'error'
      ? 'var(--redline, var(--accent))'
      : item.tone === 'warning'
        ? '#d97706'
        : item.tone === 'success'
          ? 'var(--diff-add-ink)'
          : 'var(--accent)';

  return (
    <div
      role="status"
      aria-live="polite"
      className="bl-toast w-[360px] max-w-[calc(100vw-32px)] p-3.5 text-xs space-y-2"
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 space-y-1">
          <div className="font-semibold flex items-center gap-1.5" style={{ color: 'var(--ink)' }}>
            <span
              className="inline-block w-2 h-2 rounded-full shrink-0"
              style={{ background: toneColor }}
            />
            <span className="break-words">{item.title}</span>
          </div>
          {item.detail && (
            <p className="leading-relaxed break-words" style={{ color: 'var(--muted)' }}>
              {item.detail}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => onDismiss(item.id)}
          aria-label="关闭通知"
          className="opacity-60 hover:opacity-100 p-0.5 shrink-0"
        >
          <X size={14} />
        </button>
      </div>

      {item.copyCommand && (
        <div
          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg"
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--hair-strong)',
          }}
        >
          <code className="mono text-[11px] break-all select-all" style={{ color: 'var(--ink)' }}>
            {item.copyCommand}
          </code>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="bl-card-action shrink-0 inline-flex items-center gap-1 font-medium"
            style={{ color: 'var(--accent)' }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? '已复制' : '复制命令'}</span>
          </button>
        </div>
      )}

      {item.actionLabel && item.onAction && (
        <div className="flex items-center justify-end gap-2 pt-0.5">
          <button
            type="button"
            disabled={acting}
            onClick={() => void handleAction()}
            className="sheet-btn sheet-btn-accent"
            style={{ height: 28, padding: '0 12px', fontSize: 12 }}
          >
            {item.actionLabel.includes('撤销') && <RotateCcw size={12} />}
            <span>
              {acting
                ? item.actionLabel.includes('撤销')
                  ? '撤销中…'
                  : '处理中…'
                : remainingSec !== null
                  ? `${item.actionLabel}（${remainingSec}s）`
                  : item.actionLabel}
            </span>
          </button>
        </div>
      )}
    </div>
  );
};

export const ToastStack: React.FC = () => {
  const toasts = useUiStore((s) => s.toasts);
  const dismissToast = useUiStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed top-20 right-5 z-[60] flex flex-col gap-2.5 pointer-events-none"
      aria-label="系统通知"
    >
      {toasts.map((item) => (
        <div key={item.id} className="pointer-events-auto">
          <ToastCard item={item} onDismiss={dismissToast} />
        </div>
      ))}
    </div>
  );
};
