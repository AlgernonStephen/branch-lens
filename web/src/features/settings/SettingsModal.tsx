import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRepoStore, useUiStore, type SettingsTabId } from '../../stores';
import { AboutTab } from './AboutTab';
import { AgentSettingsTab, type AgentSettingsTabHandle } from './AgentSettingsTab';
import { AiSettingsTab, type AiSettingsTabHandle } from './AiSettingsTab';
import { EnvTab } from './EnvTab';
import { RepoSettingsTab, type RepoSettingsTabHandle } from './RepoSettingsTab';

const SETTINGS_TABS: ReadonlyArray<{ id: SettingsTabId; label: string }> = [
  { id: 'ai', label: 'AI 模型与解读' },
  { id: 'repo', label: '项目启动参数' },
  { id: 'agent', label: 'Agent（Codex）' },
  { id: 'env', label: '本机环境' },
  { id: 'about', label: '关于' },
];

export const SettingsModal: React.FC = () => {
  const open = useUiStore((s) => s.settingsOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const tab = useUiStore((s) => s.settingsTab);
  const setTab = useUiStore((s) => s.setSettingsTab);
  const desktopUpdateAvailable = useUiStore((s) => s.desktopUpdateAvailable);
  const config = useRepoStore((s) => s.config);
  const onSave = useRepoStore((s) => s.saveSettings);
  const onCleanWorktrees = useRepoStore((s) => s.cleanWorktrees);
  const onClose = useCallback(() => setSettingsOpen(false), [setSettingsOpen]);

  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const aiTabRef = useRef<AiSettingsTabHandle>(null);
  const repoTabRef = useRef<RepoSettingsTabHandle>(null);
  const agentTabRef = useRef<AgentSettingsTabHandle>(null);
  const invalidHandledRef = useRef(false);

  useEffect(() => {
    if (!config || !open) return;
    setSavedNotice(false);
    setSaveError(null);
  }, [config, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleInvalidCapture = (e: React.FormEvent<HTMLFormElement>) => {
    if (invalidHandledRef.current) return;
    const target = e.target as HTMLElement | null;
    const tabContainer = target?.closest?.('[data-settings-tab]') as HTMLElement | null;
    const ownerTab = tabContainer?.getAttribute('data-settings-tab') as SettingsTabId | null;
    if (ownerTab && ownerTab !== tab) {
      invalidHandledRef.current = true;
      setTab(ownerTab);
      setTimeout(() => {
        invalidHandledRef.current = false;
        target?.focus();
        if (
          target &&
          'reportValidity' in target &&
          typeof (target as HTMLInputElement).reportValidity === 'function'
        ) {
          (target as HTMLInputElement).reportValidity();
        }
      }, 0);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    setSavedNotice(false);
    try {
      const repoPayload = repoTabRef.current?.getPayload();
      const repoCodexPayload = agentTabRef.current?.getRepoCodexPayload();
      const mergedRepoConfig =
        repoPayload || repoCodexPayload ? { ...repoPayload, ...repoCodexPayload } : undefined;
      await onSave({
        ai: aiTabRef.current?.getPayload(),
        repoConfig: mergedRepoConfig,
        agent: agentTabRef.current?.getPayload(),
      });
      setSavedNotice(true);
      aiTabRef.current?.resetAfterSave();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="bl-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        className="bl-modal w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="bl-modal-head h-13 px-6 shrink-0 flex items-center justify-between">
          <span className="text-sm font-semibold">设置 · SETTINGS</span>
          <button
            type="button"
            onClick={onClose}
            className="mono text-sm px-1 opacity-60 hover:opacity-100"
            aria-label="关闭设置"
          >
            ×
          </button>
        </div>

        {/* Tab */}
        <div
          className="px-5 shrink-0 flex gap-5 overflow-x-auto"
          style={{ borderBottom: '1px solid var(--hair)' }}
        >
          {SETTINGS_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className="sheet-tab bl-subtab text-[13px] py-2.5 inline-flex items-center gap-1.5"
              aria-selected={tab === item.id}
            >
              <span>{item.label}</span>
              {item.id === 'about' && desktopUpdateAvailable && (
                <span
                  className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ background: 'var(--accent)' }}
                  aria-hidden="true"
                />
              )}
            </button>
          ))}
        </div>

        <form
          onInvalidCapture={handleInvalidCapture}
          onSubmit={(e) => void handleSubmit(e)}
          className="flex-1 min-h-0 flex flex-col overflow-hidden"
        >
          <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
            {/* 全部 Tab 在弹窗打开期间保持挂载，切换 Tab 不丢失未保存表单输入 */}
            <AiSettingsTab ref={aiTabRef} open={open} hidden={tab !== 'ai'} config={config} />
            <RepoSettingsTab ref={repoTabRef} open={open} hidden={tab !== 'repo'} config={config} />
            <AgentSettingsTab ref={agentTabRef} open={open} hidden={tab !== 'agent'} config={config} />
            <EnvTab hidden={tab !== 'env'} config={config} onCleanWorktrees={onCleanWorktrees} />
            <AboutTab hidden={tab !== 'about'} config={config} />
          </div>

          <div
            className="shrink-0 px-5 py-3 flex items-center justify-between gap-3"
            style={{ borderTop: '1px solid var(--hair)' }}
          >
            <div
              className="text-xs truncate"
              style={{ color: saveError ? 'var(--redline, #dc2626)' : 'var(--accent)' }}
              role={saveError ? 'alert' : undefined}
            >
              {saveError || (savedNotice ? '已保存生效' : '')}
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <button type="button" onClick={onClose} className="sheet-btn">
                关闭
              </button>
              {tab !== 'env' && tab !== 'about' && (
                <button type="submit" disabled={saving} className="sheet-btn sheet-btn-primary">
                  {saving ? '保存中…' : '保存配置'}
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
