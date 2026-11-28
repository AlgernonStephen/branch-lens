import React, { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { api } from '../../api';
import type { StaleBranchItem } from '../../types';
import { Modal } from '../../ui/Modal';

export interface StaleBranchesModalProps {
  open: boolean;
  onClose: () => void;
  onStartDeleteQueue: (refs: string[]) => void;
}

export const StaleBranchesModal: React.FC<StaleBranchesModalProps> = ({
  open,
  onClose,
  onStartDeleteQueue,
}) => {
  const [items, setItems] = useState<StaleBranchItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSelected({});
    api
      .getStaleBranches()
      .then((res) => {
        if (cancelled) return;
        setItems(res);
        // 默认预选“已合并”分支，方便快速清理
        const initial: Record<string, boolean> = {};
        for (const item of res) {
          if (item.reason === '已合并') initial[item.ref] = true;
        }
        setSelected(initial);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const selectedRefs = items.filter((i) => selected[i.ref]).map((i) => i.ref);
  const allSelected = items.length > 0 && selectedRefs.length === items.length;

  const toggleRef = (ref: string) => {
    setSelected((prev) => ({ ...prev, [ref]: !prev[ref] }));
  };

  const toggleAll = () => {
    if (allSelected) {
      setSelected({});
    } else {
      const next: Record<string, boolean> = {};
      for (const item of items) next[item.ref] = true;
      setSelected(next);
    }
  };

  const handleBatchDelete = () => {
    if (selectedRefs.length === 0) return;
    onClose();
    onStartDeleteQueue(selectedRefs);
  };

  return (
    <Modal
      open={open}
      title="分支清理建议"
      maxWidthClass="max-w-xl"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className="sheet-btn">
            关闭
          </button>
          <button
            type="button"
            disabled={selectedRefs.length === 0}
            onClick={handleBatchDelete}
            className="sheet-btn sheet-btn-accent disabled:opacity-40"
          >
            <Trash2 size={13} />
            <span>清理已选（{selectedRefs.length}）</span>
          </button>
        </>
      }
    >
      <div className="space-y-3 text-xs">
        <p style={{ color: 'var(--muted)' }}>
          识别已合并进主干、长期未更新（≥30 天）或严重落后主干（≥50 提交）的分支。所选分支将依次进入安全删除确认流程，均支持 10 秒撤销。
        </p>

        {loading ? (
          <div className="py-10 flex flex-col items-center gap-3" style={{ color: 'var(--muted)' }}>
            <div className="bl-spinner" />
            <span>正在扫描可清理分支…</span>
          </div>
        ) : error ? (
          <div
            className="p-3 rounded-lg"
            style={{
              background: 'var(--redline-soft, var(--accent-soft))',
              color: 'var(--redline, var(--accent))',
            }}
          >
            扫描失败：{error}
          </div>
        ) : items.length === 0 ? (
          <div
            className="py-10 text-center rounded-xl"
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--hair)',
              color: 'var(--muted)',
            }}
          >
            当前仓库非常整洁，没有发现待清理的过期分支。
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between pb-1" style={{ borderBottom: '1px solid var(--hair)' }}>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleAll}
                  style={{ accentColor: 'var(--accent)' }}
                />
                <span style={{ color: 'var(--muted)' }}>
                  全选（共 {items.length} 个建议清理分支）
                </span>
              </label>
              <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>
                已选 {selectedRefs.length} 个
              </span>
            </div>

            <div className="max-h-72 overflow-y-auto divide-y" style={{ borderColor: 'var(--hair)' }}>
              {items.map((item) => {
                const reasonStyle =
                  item.reason === '已合并'
                    ? { background: 'var(--diff-add-bg)', color: 'var(--diff-add-ink)' }
                    : item.reason === '严重落后主干'
                      ? {
                          background: 'var(--redline-soft, var(--accent-soft))',
                          color: 'var(--redline, var(--accent))',
                        }
                      : { background: 'var(--accent-soft)', color: 'var(--accent)' };
                return (
                  <div
                    key={item.ref}
                    className="py-2.5 flex items-center justify-between gap-3"
                    style={{ borderColor: 'var(--hair)' }}
                  >
                    <label className="flex items-start gap-2.5 min-w-0 flex-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!!selected[item.ref]}
                        onChange={() => toggleRef(item.ref)}
                        className="mt-0.5 shrink-0"
                        style={{ accentColor: 'var(--accent)' }}
                      />
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="mono font-medium truncate">{item.ref}</span>
                          <span
                            className="text-[10.5px] px-1.5 py-0.5 rounded-full shrink-0"
                            style={reasonStyle}
                          >
                            {item.reason}
                          </span>
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--muted)' }}>
                          {item.detail} · 最近提交 {item.lastCommitDate.slice(0, 10)}
                        </div>
                      </div>
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onStartDeleteQueue([item.ref]);
                      }}
                      className="bl-card-action shrink-0 text-[11px]"
                      style={{ color: 'var(--redline, var(--accent))' }}
                    >
                      删除…
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
