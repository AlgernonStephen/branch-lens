import React, { useState } from 'react';
import { Check, Copy, Crosshair, FileCode2, Sparkles, Trash2, X } from 'lucide-react';
import { useUiStore } from '../../stores';
import type { PickedElementEntry } from './hooks/useElementPicker';
import { formatPickedSourceLocation } from './lib/pickedElement';

interface PickedElementsTrayProps {
  picking: boolean;
  items: PickedElementEntry[];
  onStopPicking: () => void;
  onRemoveItem: (id: string) => void;
  onClearAll: () => void;
  onSendToCodex: (entries: PickedElementEntry[]) => void;
}

export const PickedElementsTray: React.FC<PickedElementsTrayProps> = ({
  picking,
  items,
  onStopPicking,
  onRemoveItem,
  onClearAll,
  onSendToCodex,
}) => {
  const pushToast = useUiStore((s) => s.pushToast);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (!picking && items.length === 0) return null;

  const anyVerifying = items.some((item) => item.sourceVerifying);

  const handleCopySource = async (entryId: string, locationText: string) => {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      pushToast({
        tone: 'warning',
        title: '无法自动复制源码位置',
        detail: `当前环境不支持剪贴板写入，请手动复制：${locationText}`,
        copyCommand: locationText,
        durationMs: 4500,
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(locationText);
      setCopiedId(entryId);
      pushToast({
        tone: 'success',
        title: '已复制源码位置',
        detail: locationText,
        durationMs: 2600,
      });
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === entryId ? null : cur));
      }, 1800);
    } catch {
      pushToast({
        tone: 'warning',
        title: '复制源码位置失败',
        detail: `请手动复制：${locationText}`,
        copyCommand: locationText,
        durationMs: 4500,
      });
    }
  };

  return (
    <div className="bl-picker-shell shrink-0 z-10" data-picking={picking ? 'true' : undefined}>
      {/* 点选模式引导横幅 */}
      {picking && (
        <div
          className="bl-picker-banner px-6 py-2 flex items-center justify-between gap-3 flex-wrap text-xs"
          role="status"
          aria-live="polite"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="bl-picker-dot" aria-hidden="true" />
            <Crosshair size={13} style={{ color: 'var(--accent)' }} />
            <span className="font-semibold" style={{ color: 'var(--ink)' }}>
              点选模式已开启
            </span>
            <span style={{ color: 'var(--muted)' }}>
              在预览画面中悬停并点击元素即可加入下方列表（支持多选，按 Esc 或再次点击按钮退出）
            </span>
          </div>
          <button
            type="button"
            onClick={onStopPicking}
            className="bl-card-action inline-flex items-center gap-1"
          >
            <X size={12} />
            <span>退出点选 (Esc)</span>
          </button>
        </div>
      )}

      {/* 点选结果卡片栏 */}
      {items.length > 0 && (
        <div className="bl-picker-tray px-6 py-3 space-y-2.5">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="caps">已点选元素</span>
              <span
                className="mono text-[11px] font-semibold px-2 py-0.5 rounded-full"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                {items.length}
              </span>
              <span className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                {picking ? '继续点击预览可追加多选' : '可点击源码位置复制，或一键带入任务派发'}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClearAll}
                className="sheet-btn text-xs py-1 px-2.5"
                title="清空所有已点选元素"
              >
                <Trash2 size={12} />
                <span>清空</span>
              </button>
              <button
                type="button"
                onClick={() => onSendToCodex(items)}
                disabled={anyVerifying}
                className="sheet-btn sheet-btn-primary text-xs py-1 px-3 disabled:opacity-45"
                title={anyVerifying ? '正在完成服务端源码路径校验，请稍候' : '携带全部已点选元素打开任务派发弹窗'}
              >
                <Sparkles size={12} />
                <span>{anyVerifying ? '校验中…' : '交给 Codex'}</span>
              </button>
            </div>
          </div>

          <div className="bl-picker-grid">
            {items.map((entry, idx) => {
              const { element } = entry;
              const styleEntries = Object.entries(element.styles || {});
              const sourceLoc = element.source ? formatPickedSourceLocation(element.source) : null;
              const isCopied = copiedId === entry.id;

              return (
                <article key={entry.id} className="bl-picker-card">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="mono text-[10.5px] font-semibold px-1.5 py-0.5 rounded"
                        style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                      >
                        #{idx + 1}
                      </span>
                      <span className="mono text-[11.5px] font-semibold" style={{ color: 'var(--ink)' }}>
                        &lt;{element.tag}&gt;
                      </span>
                      <span
                        className="mono text-[10px] px-1.5 py-0.5 rounded"
                        style={{
                          background: 'var(--surface)',
                          color: 'var(--muted)',
                          border: '1px solid var(--hair)',
                        }}
                        title={`来自${entry.slot === 'a' ? '原版 A' : '对比 B'}（${entry.ref}）`}
                      >
                        {entry.slot === 'a' ? 'A 原版' : 'B 对比'}
                      </span>
                      {element.source?.component && (
                        <span
                          className="mono text-[10.5px] truncate"
                          style={{ color: 'var(--muted)' }}
                          title={`组件 ${element.source.component}`}
                        >
                          {element.source.component}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onRemoveItem(entry.id)}
                      aria-label={`移除点选元素 #${idx + 1}`}
                      title="移除此元素"
                      className="p-0.5 rounded opacity-60 hover:opacity-100 transition-opacity shrink-0"
                      style={{ color: 'var(--muted)' }}
                    >
                      <X size={13} />
                    </button>
                  </div>

                  {/* 选择器 */}
                  <div
                    className="mono text-[11.5px] truncate"
                    style={{ color: 'var(--ink)' }}
                    title={element.domPath || element.selector}
                  >
                    {element.selector}
                  </div>

                  {/* 源码定位或降级提示 */}
                  <div className="flex items-center gap-1.5 min-w-0">
                    <FileCode2
                      size={12}
                      className="shrink-0"
                      style={{ color: sourceLoc ? 'var(--accent)' : 'var(--faint)' }}
                    />
                    {entry.sourceVerifying ? (
                      <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
                        正在校验源码路径…
                      </span>
                    ) : sourceLoc ? (
                      <button
                        type="button"
                        onClick={() => void handleCopySource(entry.id, sourceLoc)}
                        className="bl-picker-source-btn mono text-[11px] inline-flex items-center gap-1 min-w-0"
                        title={`点击复制源码位置：${sourceLoc}`}
                      >
                        <span className="truncate">{sourceLoc}</span>
                        {isCopied ? <Check size={11} className="shrink-0" /> : <Copy size={11} className="shrink-0 opacity-70" />}
                      </button>
                    ) : (
                      <span className="text-[11px]" style={{ color: 'var(--muted)' }}>
                        未能定位源码，将以选择器描述
                      </span>
                    )}
                  </div>

                  {/* 元素文本摘要（敏感输入框会被跳过） */}
                  {element.text && (
                    <div
                      className="text-[11px] truncate"
                      style={{ color: 'var(--muted)' }}
                      title={element.text}
                    >
                      “{element.text}”
                    </div>
                  )}

                  {/* 关键样式白名单标签 + 单卡片派发 */}
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <div className="flex items-center gap-1 flex-wrap min-w-0">
                      {styleEntries.slice(0, 4).map(([prop, val]) => (
                        <span
                          key={prop}
                          className="bl-picker-style-chip mono"
                          title={`${prop}: ${val}`}
                        >
                          {prop}: {val}
                        </span>
                      ))}
                      {styleEntries.length > 4 && (
                        <span
                          className="mono text-[10px]"
                          style={{ color: 'var(--faint)' }}
                          title={styleEntries.map(([p, v]) => `${p}: ${v}`).join('; ')}
                        >
                          +{styleEntries.length - 4}
                        </span>
                      )}
                    </div>
                    {items.length > 1 && (
                      <button
                        type="button"
                        onClick={() => onSendToCodex([entry])}
                        disabled={Boolean(entry.sourceVerifying)}
                        className="text-[11px] shrink-0 hover:underline underline-offset-4 disabled:opacity-45 disabled:no-underline"
                        style={{ color: 'var(--accent)' }}
                        title={entry.sourceVerifying ? '正在校验该元素源码路径，请稍候' : '仅携带这一项元素打开任务派发弹窗'}
                      >
                        {entry.sourceVerifying ? '校验中…' : '单独派发'}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
