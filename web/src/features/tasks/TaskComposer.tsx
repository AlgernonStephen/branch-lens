import React, { useEffect, useMemo, useState } from 'react';
import { Crosshair, Sparkles } from 'lucide-react';
import { useRepoStore, useTaskStore } from '../../stores';
import type { AnnotatedRegion, PickedElement, TaskKind } from '../../types';
import { Modal } from '../../ui/Modal';
import { formatPickedSourceLocation } from '../compare/lib/pickedElement';

const TASK_KIND_OPTIONS: Array<{ id: TaskKind; label: string; hint: string }> = [
  { id: 'visual-fix', label: '视觉修复', hint: '按批注区域精确修改样式、布局或文案' },
  { id: 'code-change', label: '代码改动', hint: '功能调整或组件改造，保证类型检查通过' },
  { id: 'review', label: '只读审查', hint: '仅分析视觉一致性、可访问性与性能，不修改文件' },
  { id: 'cleanup', label: '代码清理', hint: '清理冗余代码（强制先出方案，确认后再修改）' },
];

const TASK_MODE_OPTIONS: Array<{
  id: 'direct' | 'plan-first';
  label: string;
  hint: string;
}> = [
  { id: 'direct', label: '直接执行', hint: '在独立 worktree 中执行修改并生成任务分支' },
  { id: 'plan-first', label: '先出方案', hint: '先只读分析定位并输出方案，经确认后再执行修改' },
];

function buildDefaultInstruction(
  regions: AnnotatedRegion[],
  pickedElements?: PickedElement[],
): string {
  const sections: string[] = [];
  if (regions.length > 0) {
    const lines = regions.map((r, idx) => {
      const parts = [`${idx + 1}. 【区域 ${r.id} · ${r.title}】（${r.category}）${r.description}`];
      if (r.beforeDesc || r.afterDesc) {
        parts.push(`   改前：${r.beforeDesc || '—'} → 改后：${r.afterDesc || '—'}`);
      }
      return parts.join('\n');
    });
    sections.push(`请根据批注定位并修复以下视觉问题：\n${lines.join('\n')}`);
  }
  if (pickedElements && pickedElements.length > 0) {
    // 默认指令不拼接自由文本源码路径，避免未经过 worktree 校验的路径滞留于 instruction；
    // 经服务端净化的源码位置统一由 context.md 的 pickedElements 结构化段落承载。
    const lines = pickedElements.map((el, idx) => {
      const label = el.text ? `「${el.text}」` : '';
      return `${idx + 1}. <${el.tag}>${label} · 选择器 \`${el.selector}\``;
    });
    sections.push(`请定位并修改以下点选元素：\n${lines.join('\n')}`);
  }
  return sections.join('\n\n');
}

export const TaskComposer: React.FC = () => {
  const draft = useTaskStore((s) => s.composerDraft);
  const closeComposer = useTaskStore((s) => s.closeComposer);
  const createTask = useTaskStore((s) => s.createTask);
  const repo = useRepoStore((s) => s.repo);

  const branchOptions = useMemo(
    () => (repo?.branches ?? []).filter((b) => !b.isWorkingTree),
    [repo?.branches],
  );

  const [kind, setKind] = useState<TaskKind>('visual-fix');
  const [mode, setMode] = useState<'direct' | 'plan-first'>('direct');
  const [sourceRef, setSourceRef] = useState('');
  const [title, setTitle] = useState('');
  const [instruction, setInstruction] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!draft) return;
    setKind('visual-fix');
    setMode('direct');
    const safeSource =
      draft.sourceRef && draft.sourceRef !== '__working__'
        ? draft.sourceRef
        : draft.requireExplicitSourceRef
          ? ''
          : repo?.baseBranch || branchOptions[0]?.ref || 'main';
    setSourceRef(safeSource);
    const picked = draft.pickedElements ?? [];
    setTitle(
      draft.defaultTitle ||
        (draft.regions.length === 1
          ? draft.regions[0].title
          : draft.regions.length > 1
            ? `修复 ${draft.regions.length} 处视觉批注`
            : picked.length === 1
              ? `调整 ${picked[0].source?.component || `<${picked[0].tag}>`} 样式`
              : picked.length > 1
                ? `调整 ${picked.length} 处点选元素`
                : ''),
    );
    setInstruction(
      draft.defaultInstruction || buildDefaultInstruction(draft.regions, draft.pickedElements),
    );
    setError(null);
    setSubmitting(false);
  }, [draft, repo?.baseBranch, branchOptions]);

  if (!draft) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!instruction.trim()) {
      setError('请填写任务指令');
      return;
    }
    if (!sourceRef.trim()) {
      setError('请选择源分支');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const pickedElements =
        draft.pickedElements && draft.pickedElements.length > 0 ? draft.pickedElements : undefined;
      await createTask({
        kind,
        title: title.trim() || undefined,
        instruction: instruction.trim(),
        sourceRef: sourceRef.trim(),
        mode,
        annotationCacheKey: draft.annotationCacheKey,
        context: {
          route: draft.route,
          viewport: draft.viewport,
          regions: draft.regions,
          ...(pickedElements ? { pickedElements } : {}),
          compareWith: draft.compareWith && draft.compareWith !== '__working__' ? draft.compareWith : undefined,
        },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open
      title="派发任务给 Codex"
      maxWidthClass="max-w-xl"
      onClose={closeComposer}
      footer={
        <>
          <button type="button" onClick={closeComposer} disabled={submitting} className="sheet-btn">
            取消
          </button>
          <button
            type="submit"
            form="bl-task-composer-form"
            disabled={submitting || !instruction.trim()}
            className="sheet-btn sheet-btn-primary disabled:opacity-40"
          >
            <Sparkles size={13} />
            <span>{submitting ? '派发中…' : '交给 Codex 执行'}</span>
          </button>
        </>
      }
    >
      <form id="bl-task-composer-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-4 text-xs">
        {draft.regions.length > 0 && (
          <div
            className="p-3 rounded-xl space-y-1.5"
            style={{ background: 'var(--surface)', border: '1px solid var(--hair-strong)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="caps">附带视觉批注上下文</span>
              <span className="mono text-[11px]" style={{ color: 'var(--muted)' }}>
                {draft.route || '/'} ·{' '}
                {draft.viewport ? `${draft.viewport.width}×${draft.viewport.height}` : '1280×800'}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {draft.regions.map((r) => (
                <span
                  key={r.id}
                  className="mono text-[11px] px-2 py-0.5 rounded-full"
                  style={{
                    background: 'var(--accent-soft)',
                    color: 'var(--accent)',
                  }}
                >
                  #{r.id} {r.title}
                </span>
              ))}
            </div>
          </div>
        )}

        {draft.pickedElements && draft.pickedElements.length > 0 && (
          <div
            className="p-3 rounded-xl space-y-1.5"
            style={{ background: 'var(--surface)', border: '1px solid var(--hair-strong)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="caps inline-flex items-center gap-1">
                <Crosshair size={11} />
                <span>附带点选元素（{draft.pickedElements.length}）</span>
              </span>
              <span className="mono text-[11px]" style={{ color: 'var(--muted)' }}>
                {draft.route || '/'} ·{' '}
                {draft.viewport ? `${draft.viewport.width}×${draft.viewport.height}` : '1280×800'}
              </span>
            </div>
            <div className="space-y-1">
              {draft.pickedElements.map((el, idx) => (
                <div
                  key={`${el.selector}-${idx}`}
                  className="flex items-center justify-between gap-2 text-[11px] px-2 py-1 rounded-lg"
                  style={{ background: 'var(--bg)', border: '1px solid var(--hair)' }}
                >
                  <span className="mono truncate" style={{ color: 'var(--ink)' }}>
                    #{idx + 1} &lt;{el.tag}&gt; {el.selector}
                  </span>
                  <span
                    className="mono text-[10.5px] shrink-0"
                    style={{ color: el.source ? 'var(--accent)' : 'var(--muted)' }}
                  >
                    {el.source ? formatPickedSourceLocation(el.source) : '未定位源码'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="caps block mb-1">基准源分支</label>
            <select
              value={sourceRef}
              onChange={(e) => setSourceRef(e.target.value)}
              aria-label="基准源分支"
              className="sheet-select w-full h-8 text-xs mono"
            >
              {!sourceRef && (
                <option value="" disabled>
                  请选择源分支
                </option>
              )}
              {sourceRef && !branchOptions.some((b) => b.ref === sourceRef) && (
                <option value={sourceRef}>{sourceRef}</option>
              )}
              {branchOptions.map((b) => (
                <option key={b.ref} value={b.ref}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="caps block mb-1">任务标题（可选）</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="用于生成 bl/task-* 分支名"
              className="sheet-input w-full h-8 text-xs"
            />
          </div>
        </div>

        <div>
          <div className="caps mb-1.5">任务类型</div>
          <div className="grid grid-cols-2 gap-2">
            {TASK_KIND_OPTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setKind(item.id);
                  if (item.id === 'cleanup') setMode('plan-first');
                }}
                className="bl-choice-btn flex items-center justify-between gap-2"
                data-active={kind === item.id ? 'true' : undefined}
                title={item.hint}
              >
                <span>{item.label}</span>
                {item.id === 'cleanup' && (
                  <span className="mono text-[10px] opacity-75">先出方案</span>
                )}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="caps mb-1.5">执行模式</div>
          <div className="grid grid-cols-2 gap-2">
            {TASK_MODE_OPTIONS.map((item) => {
              const disabled = kind === 'cleanup' && item.id === 'direct';
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => setMode(item.id)}
                  className="bl-choice-btn flex items-center justify-between gap-2 disabled:opacity-40"
                  data-active={mode === item.id ? 'true' : undefined}
                  title={disabled ? '代码清理任务强制采用「先出方案」模式' : item.hint}
                >
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <label className="caps block mb-1">任务指令</label>
          <textarea
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            rows={5}
            placeholder="描述需要 Codex 修改的视觉细节或代码改动…"
            className="w-full p-3 text-xs leading-relaxed rounded-xl outline-none resize-y"
            style={{
              background: 'var(--surface)',
              border: '1px solid var(--hair-strong)',
              color: 'var(--ink)',
            }}
          />
        </div>

        {error && (
          <div
            role="alert"
            className="p-3 rounded-lg"
            style={{
              background: 'var(--redline-soft, var(--accent-soft))',
              color: 'var(--redline, var(--accent))',
            }}
          >
            {error}
          </div>
        )}
      </form>
    </Modal>
  );
};
