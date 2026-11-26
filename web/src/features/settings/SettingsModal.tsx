import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRepoStore, useUiStore } from '../../stores';
import { AiSettingsTab, type AiSettingsTabHandle } from './AiSettingsTab';
import { EnvTab } from './EnvTab';
import { RepoSettingsTab, type RepoSettingsTabHandle } from './RepoSettingsTab';

const SETTINGS_TABS = [
  { id: 'ai', label: 'AI 批注模型' },
  { id: 'repo', label: '项目启动参数' },
  { id: 'env', label: '本机环境' },
] as const;

type SettingsTabId = (typeof SETTINGS_TABS)[number]['id'];

export const SettingsModal: React.FC = () => {
  const open = useUiStore((s) => s.settingsOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const config = useRepoStore((s) => s.config);
  const onSave = useRepoStore((s) => s.saveSettings);
  const onCleanWorktrees = useRepoStore((s) => s.cleanWorktrees);
  const onClose = useCallback(() => setSettingsOpen(false), [setSettingsOpen]);

  const [tab, setTab] = useState<SettingsTabId>('ai');
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const aiTabRef = useRef<AiSettingsTabHandle>(null);
  const repoTabRef = useRef<RepoSettingsTabHandle>(null);
  const invalidHandledRef = useRef(false);

  useEffect(() => {
    if (!config || !open) return;
    setSavedNotice(false);
  }, [config, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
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
    try {
      await onSave({
        ai: aiTabRef.current?.getPayload(),
        repoConfig: repoTabRef.current?.getPayload(),
      });
      setSavedNotice(true);
      aiTabRef.current?.resetAfterSave();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-sm"
      style={{ background: 'rgba(15, 20, 30, 0.36)' }}
      onClick={onClose}
    >
      <div
        className="bl-modal w-full max-w-lg flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="bl-modal-head h-13 px-6 flex items-center justify-between">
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
        <div className="px-5 flex gap-6" style={{ borderBottom: '1px solid var(--hair)' }}>
          {SETTINGS_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className="sheet-tab bl-subtab text-[13px] py-2.5"
              aria-selected={tab === item.id}
            >
              {item.label}
            </button>
          ))}
        </div>

        <form
          onInvalidCapture={handleInvalidCapture}
          onSubmit={(e) => void handleSubmit(e)}
          className="p-5 space-y-4"
        >
          {/* 三个 Tab 在弹窗打开期间均保持挂载，切换 Tab 不丢失未保存表单输入 */}
          <AiSettingsTab ref={aiTabRef} open={open} hidden={tab !== 'ai'} config={config} />
          <RepoSettingsTab ref={repoTabRef} open={open} hidden={tab !== 'repo'} config={config} />
          <EnvTab hidden={tab !== 'env'} config={config} onCleanWorktrees={onCleanWorktrees} />

          <div
            className="pt-3 flex items-center justify-between"
            style={{ borderTop: '1px solid var(--hair)' }}
          >
            <div className="text-xs" style={{ color: 'var(--accent)' }}>
              {savedNotice ? '已保存生效' : ''}
            </div>
            <div className="flex items-center gap-3">
              <button type="button" onClick={onClose} className="sheet-btn">
                关闭
              </button>
              {tab !== 'env' && (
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
