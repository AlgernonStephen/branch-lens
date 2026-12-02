import React, { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, Crosshair, FileCode2, Sparkles, Trash2, X } from 'lucide-react';
import { useRepoStore, useTaskStore, useUiStore } from '../../stores';
import {
  getAgentMeta,
  getEffectiveDefaultAgent,
  getInitialComposerAgent,
  resolveAgentStatuses,
} from '../../ui/taskAgentsMeta';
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
  const agentStatus = useTaskStore((s) => s.agentStatus);
  const agentConfig = useRepoStore((s) => s.config?.agent);
  const targetAgentMeta = getAgentMeta(
    getInitialComposerAgent(
      resolveAgentStatuses(agentStatus, agentConfig),
      getEffectiveDefaultAgent(agentStatus, agentConfig),
      agentStatus !== null,
    ),
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    if (expandedId && !items.some((item) => item.id === expandedId)) {
      setExpandedId(null);
    }
  }, [expandedId, items]);

  if (!picking && items.length === 0) return null;

  const anyVerifying = items.some((item) => item.sourceVerifying);
  const expandedEntry = expandedId ? items.find((item) => item.id === expandedId) ?? null : null;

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
      {/* 点选模式引导横幅（紧凑单行） */}
      {picking && (
        <div
          className="bl-picker-banner px-4 py-1 flex items-center justify-between gap-2 flex-wrap text-[11.5px]"
          role="status"
          aria-live="polite"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="bl-picker-dot" aria-hidden="true" />
            <Crosshair size={12} style={{ color: 'var(--accent)' }} className="shrink-0" />
            <span className="font-semibold shrink-0" style={{ color: 'var(--ink)' }}>
              点选模式已开启
            </span>
            <span className="truncate" style={{ color: 'var(--muted)' }}>
              点击预览元素即可加入下方标签条（支持多选，Esc 退出）
            </span>
          </div>
          <button
            type="button"
            onClick={onStopPicking}
            className="bl-card-action inline-flex items-center gap-1 shrink-0"
          >
            <X size={11} />
            <span>退出点选 (Esc)</span>
          </button>
        </div>
      )}

      {/* 单行紧凑标签条：释放预览可视区高度，点击胶囊按需展开选择器与样式详情 */}
      {items.length > 0 && (
        <div className="bl-picker-tray px-4 py-1.5 space-y-1.5" data-testid="picked-elements-tray">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="caps text-[10.5px]">已点选</span>
              <span
                className="mono text-[10.5px] font-semibold px-1.5 py-0.5 rounded-full"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                {items.length}
              </span>
            </div>

            <div className="bl-picker-strip flex-1">
              {items.map((entry, idx) => {
                const { element } = entry;
                const sourceLoc = element.source ? formatPickedSourceLocation(element.source) : null;
                const isCopied = copiedId === entry.id;
                const isExpanded = expandedId === entry.id;

                return (
                  <article
                    key={entry.id}
                    className="bl-picker-card shrink-0 text-[11px]"
                    data-expanded={isExpanded ? 'true' : undefined}
                  >
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                      className="inline-flex items-center gap-1 min-w-0 hover:opacity-85"
                      title={`点击${isExpanded ? '收起' : '展开'}样式与选择器详情（${entry.slot === 'a' ? 'A 原版' : 'B 对比'} · ${element.domPath || element.selector}）`}
                    >
                      {isExpanded ? (
                        <ChevronDown size={11} className="shrink-0 opacity-70" />
                      ) : (
                        <ChevronRight size={11} className="shrink-0 opacity-70" />
                      )}
                      <span
                        className="mono text-[10px] font-semibold"
                        style={{ color: 'var(--accent)' }}
                      >
                        #{idx + 1}
                      </span>
                      <span className="mono font-semibold" style={{ color: 'var(--ink)' }}>
                        &lt;{element.tag}&gt;
                      </span>
                      <span
                        className="mono truncate max-w-[130px]"
                        style={{ color: 'var(--muted)' }}
                      >
                        {element.source?.component
                          ? `${element.source.component} · ${element.selector}`
                          : element.selector}
                      </span>
                    </button>

                    {entry.sourceVerifying ? (
                      <span className="text-[10.5px] shrink-0" style={{ color: 'var(--muted)' }}>
                        校验中…
                      </span>
                    ) : sourceLoc ? (
                      <button
                        type="button"
                        onClick={() => void handleCopySource(entry.id, sourceLoc)}
                        className="bl-picker-source-btn mono text-[10.5px] inline-flex items-center gap-1 max-w-[180px]"
                        title={`点击复制源码位置：${sourceLoc}`}
                      >
                        <FileCode2 size={10} className="shrink-0" />
                        <span className="truncate">{sourceLoc}</span>
                        {isCopied ? (
                          <Check size={10} className="shrink-0" />
                        ) : (
                          <Copy size={10} className="shrink-0 opacity-70" />
                        )}
                      </button>
                    ) : (
                      <span
                        className="text-[10.5px] truncate max-w-[120px]"
                        style={{ color: 'var(--faint)' }}
                        title="未能定位源码，将以选择器描述"
                      >
                        未能定位源码，将以选择器描述
                      </span>
                    )}

                    {items.length > 1 && (
                      <button
                        type="button"
                        onClick={() => onSendToCodex([entry])}
                        disabled={Boolean(entry.sourceVerifying)}
                        className="text-[10.5px] shrink-0 hover:underline underline-offset-2 disabled:opacity-45 disabled:no-underline"
                        style={{ color: 'var(--accent)' }}
                        title={
                          entry.sourceVerifying
                            ? '正在校验该元素源码路径，请稍候'
                            : '仅携带这一项元素打开任务派发弹窗'
                        }
                      >
                        {entry.sourceVerifying ? '校验中…' : '单独派发'}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onRemoveItem(entry.id)}
                      aria-label={`移除点选元素 #${idx + 1}`}
                      title="移除此元素"
                      className="p-0.5 rounded-full opacity-60 hover:opacity-100 transition-opacity shrink-0"
                      style={{ color: 'var(--muted)' }}
                    >
                      <X size={11} />
                    </button>
                  </article>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onClearAll}
                className="sheet-btn text-[11.5px]"
                style={{ height: 26, padding: '0 9px' }}
                title="清空所有已点选元素"
              >
                <Trash2 size={11} />
                <span>清空</span>
              </button>
              <button
                type="button"
                onClick={() => onSendToCodex(items)}
                disabled={anyVerifying}
                className="sheet-btn sheet-btn-primary text-[11.5px] disabled:opacity-45"
                style={{ height: 26, padding: '0 10px' }}
                title={
                  anyVerifying
                    ? '正在完成服务端源码路径校验，请稍候'
                    : `携带全部已点选元素打开任务派发弹窗（默认 ${targetAgentMeta.label}，可在弹窗切换任意已安装 Agent 或多 Agent 赛马）`
                }
              >
                <Sparkles size={11} />
                <span>{anyVerifying ? '校验中…' : `交给 ${targetAgentMeta.shortLabel}`}</span>
              </button>
            </div>
          </div>

          {/* 按需展开的样式与选择器详情面板 */}
          {expandedEntry && (
            <div
              data-testid="picked-element-detail"
              className="bl-picker-detail-drawer px-3 py-2 flex items-center justify-between gap-3 flex-wrap text-[11px]"
            >
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <span
                  className="mono text-[10px] px-1.5 py-0.5 rounded shrink-0"
                  style={{
                    background: 'var(--surface)',
                    color: 'var(--muted)',
                    border: '1px solid var(--hair)',
                  }}
                >
                  {expandedEntry.slot === 'a' ? 'A 原版' : 'B 对比'} · {expandedEntry.ref}
                </span>
                <span
                  className="mono truncate max-w-[360px]"
                  style={{ color: 'var(--ink)' }}
                  title={expandedEntry.element.domPath || expandedEntry.element.selector}
                >
                  {expandedEntry.element.domPath || expandedEntry.element.selector}
                </span>
                {expandedEntry.element.text && (
                  <span
                    className="truncate max-w-[200px]"
                    style={{ color: 'var(--muted)' }}
                    title={expandedEntry.element.text}
                  >
                    “{expandedEntry.element.text}”
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1 flex-wrap min-w-0">
                {Object.entries(expandedEntry.element.styles || {})
                  .slice(0, 6)
                  .map(([prop, val]) => (
                    <span
                      key={prop}
                      className="bl-picker-style-chip mono"
                      title={`${prop}: ${val}`}
                    >
                      {prop}: {val}
                    </span>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
