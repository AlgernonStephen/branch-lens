import React, { useEffect, useState } from 'react';
import { Modal } from './Modal';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: string;
  warnings?: string[];
  checkboxLabel?: string;
  checkboxChecked?: boolean;
  onCheckboxChange?: (checked: boolean) => void;
  /** 若提供，用户必须输入完全一致的文本才能激活确认按钮（如未合并分支强制删除） */
  confirmKeyword?: string;
  confirmKeywordPlaceholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
  children?: React.ReactNode;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  description,
  warnings,
  checkboxLabel,
  checkboxChecked = false,
  onCheckboxChange,
  confirmKeyword,
  confirmKeywordPlaceholder,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  loading = false,
  onConfirm,
  onClose,
  children,
}) => {
  const [typedKeyword, setTypedKeyword] = useState('');

  useEffect(() => {
    if (!open) setTypedKeyword('');
  }, [open]);

  const keywordSatisfied = !confirmKeyword || typedKeyword.trim() === confirmKeyword;
  const confirmDisabled = loading || !keywordSatisfied;

  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={loading} className="sheet-btn">
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={confirmDisabled}
            onClick={() => void onConfirm()}
            className={`sheet-btn ${danger ? 'sheet-btn-accent' : 'sheet-btn-primary'} disabled:opacity-40`}
          >
            {loading ? '处理中…' : confirmLabel}
          </button>
        </>
      }
    >
      <div className="space-y-3 text-xs">
        {description && (
          <p className="leading-relaxed" style={{ color: 'var(--muted)' }}>
            {description}
          </p>
        )}

        {children}

        {warnings && warnings.length > 0 && (
          <div
            className="p-3 space-y-1 rounded-lg"
            style={{
              background: 'var(--redline-soft, var(--accent-soft))',
              color: 'var(--redline, var(--accent))',
            }}
          >
            {warnings.map((w, idx) => (
              <div key={idx}>⚠ {w}</div>
            ))}
          </div>
        )}

        {checkboxLabel && onCheckboxChange && (
          <label className="flex items-center gap-2 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={checkboxChecked}
              onChange={(e) => onCheckboxChange(e.target.checked)}
              style={{ accentColor: 'var(--accent)' }}
            />
            <span>{checkboxLabel}</span>
          </label>
        )}

        {confirmKeyword && (
          <div className="pt-1 space-y-1.5">
            <label className="block" style={{ color: 'var(--muted)' }}>
              请输入 <span className="mono font-semibold" style={{ color: 'var(--ink)' }}>{confirmKeyword}</span> 以确认操作：
            </label>
            <input
              type="text"
              value={typedKeyword}
              onChange={(e) => setTypedKeyword(e.target.value)}
              placeholder={confirmKeywordPlaceholder || confirmKeyword}
              className="sheet-input w-full h-8 text-xs mono"
            />
          </div>
        )}
      </div>
    </Modal>
  );
};
