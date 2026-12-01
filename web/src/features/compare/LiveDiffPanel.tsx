import React from 'react';
import { KeyRound, ShieldCheck, Sparkles } from 'lucide-react';
import type { CompareTarget, DiscoveredPageRoute } from '../../types';
import { RouteBar } from '../shell/RouteBar';
import { RouteCatalogPopover } from './RouteCatalogPopover';
import type { LiveDiffSpot } from './lib/computeLiveDiffs';

interface LiveDiffPanelProps {
  route: string;
  onRouteChange: (route: string) => void;
  compareTargets: CompareTarget[];
  allRoutes?: DiscoveredPageRoute[];
  routeParams?: Record<string, string>;
  onSaveRouteParams?: (patch: Record<string, string>) => Promise<void> | void;
  mockAuthEnabled?: boolean;
  mockAuthBusy?: boolean;
  onToggleMockAuth?: () => void;
  canAutoLogin?: boolean;
  autoLoginBusy?: boolean;
  onAutoLogin?: () => void;
  liveDiffs: LiveDiffSpot[];
  activeDiffIdx: number;
  baseUrl: string | null;
  targetUrl: string | null;
  spotlightEnabled: boolean;
  aiExplainMode?: boolean;
  syncEnabled: boolean;
  hasSavedSession: boolean;
  isOnLoginScreen: boolean;
  onFocusDiffSpot: (nextIndex: number) => void;
  onToggleSpotlight: () => void;
  onToggleAiExplain?: () => void;
  onTriggerRescan: () => void;
  onToggleSync: () => void;
  onClearSession: () => void;
}

export const LiveDiffPanel: React.FC<LiveDiffPanelProps> = ({
  route,
  onRouteChange,
  compareTargets,
  allRoutes = [],
  routeParams,
  onSaveRouteParams,
  mockAuthEnabled = false,
  mockAuthBusy = false,
  onToggleMockAuth,
  canAutoLogin = false,
  autoLoginBusy = false,
  onAutoLogin,
  liveDiffs,
  activeDiffIdx,
  baseUrl,
  targetUrl,
  spotlightEnabled,
  aiExplainMode = false,
  syncEnabled,
  hasSavedSession,
  isOnLoginScreen,
  onFocusDiffSpot,
  onToggleSpotlight,
  onToggleAiExplain,
  onTriggerRescan,
  onToggleSync,
  onClearSession,
}) => {
  return (
    <div className="bl-live-diff-bar px-4 py-1.5 shrink-0 flex items-center justify-between gap-x-3 gap-y-1.5 flex-wrap text-xs z-20">
      {/* 左：手动路由输入 + 自动检测的改动页面直达胶囊 + 全仓页面目录 */}
      <div
        data-testid="live-diff-routes-group"
        className="bl-live-diff-routes flex items-center gap-2.5 flex-wrap min-w-0 max-w-full"
      >
        <RouteBar route={route} onRouteApply={onRouteChange} />

        {(compareTargets.length > 0 || allRoutes.length > 0) && (
          <span
            className="h-4 w-px shrink-0"
            style={{ background: 'var(--hair-strong)' }}
            aria-hidden="true"
          />
        )}

        {compareTargets.length > 0 && <span className="caps shrink-0">改动直达</span>}
        {compareTargets.slice(0, 5).map((t) => {
          const active = route === t.route;
          return (
            <button
              key={t.route}
              type="button"
              onClick={() => onRouteChange(t.route)}
              title={`${t.route} · ${t.reason}`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full transition-colors text-[12px]"
              style={{
                background: active ? 'var(--accent-soft)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--ink)',
                border: `1px solid ${active ? 'var(--accent)' : 'var(--hair-strong)'}`,
                fontWeight: active ? 600 : 480,
              }}
            >
              <span>{t.label}</span>
              <span className="mono text-[10.5px] opacity-70">{t.route}</span>
              {t.noLogin && /\/design-review\//i.test(t.route) && (
                <span
                  className="text-[10px] px-1 rounded"
                  style={{ background: 'var(--accent)', color: '#fff' }}
                >
                  免登录
                </span>
              )}
            </button>
          );
        })}
        <RouteCatalogPopover
          route={route}
          allRoutes={allRoutes}
          routeParams={routeParams}
          onSelectRoute={onRouteChange}
          onSaveRouteParams={onSaveRouteParams}
        />
      </div>

      {/* 右（单行居右 / 折行铺满整行：左差异与 AI 讲解，右同步与免登状态） */}
      <div
        data-testid="live-diff-controls-group"
        className="bl-live-diff-controls flex items-center justify-between gap-x-3 gap-y-1.5 min-w-0 max-w-full flex-wrap"
      >
        {baseUrl && targetUrl && (
          <div
            data-testid="live-diff-nav-group"
            className="bl-live-diff-nav-group flex items-center gap-1.5 flex-wrap min-w-0"
          >
            {liveDiffs.length > 0 ? (
              <>
                <span
                  className="mono font-semibold text-[11.5px] px-2 py-0.5 rounded-full whitespace-nowrap"
                  style={{
                    background: 'var(--redline-soft, var(--accent-soft))',
                    color: 'var(--redline, var(--accent))',
                  }}
                  title={liveDiffs[activeDiffIdx]?.label}
                >
                  ✦ 发现 {liveDiffs.length} 处页面差异
                </span>
                <button
                  type="button"
                  onClick={() => onFocusDiffSpot(activeDiffIdx - 1)}
                  className="bl-card-action mono"
                  title="跳到上一处差异"
                >
                  ↑
                </button>
                <button
                  type="button"
                  onClick={() => onFocusDiffSpot(activeDiffIdx + 1)}
                  className="bl-card-action font-medium whitespace-nowrap"
                  style={{ color: 'var(--redline, var(--accent))' }}
                  title={liveDiffs[activeDiffIdx]?.label || '定位到下一处差异'}
                >
                  定位差异 ({activeDiffIdx + 1}/{liveDiffs.length}) ↓
                </button>
                {onToggleAiExplain && (
                  <button
                    type="button"
                    onClick={onToggleAiExplain}
                    data-testid="live-diff-ai-explain-btn"
                    aria-pressed={aiExplainMode}
                    data-active={aiExplainMode ? 'true' : undefined}
                    className="bl-ai-explain-toggle"
                    title={
                      aiExplainMode
                        ? 'AI 讲解已开启：点击预览页中的任意红框查看差异解读（再次点击退出）'
                        : '开启红框 AI 讲解模式：直接点击页面上的差异红框查看详细解读'
                    }
                  >
                    <Sparkles size={11.5} className="shrink-0" />
                    <span>{aiExplainMode ? 'AI 讲解 · 点红框' : 'AI 讲解'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onToggleSpotlight}
                  className="hover:underline underline-offset-4 whitespace-nowrap"
                  style={{ color: 'var(--muted)' }}
                >
                  {spotlightEnabled ? '高亮:开' : '高亮:关'}
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onTriggerRescan}
                className="hover:underline underline-offset-4 whitespace-nowrap"
                style={{ color: 'var(--muted)' }}
                title="重新扫描当前双端页面找出差异元素"
              >
                ↻ 扫描页面差异
              </button>
            )}
          </div>
        )}

        <div
          data-testid="live-diff-status-group"
          className="bl-live-diff-status-group flex items-center gap-2.5 flex-wrap ml-auto"
        >
          <button
            type="button"
            onClick={onToggleSync}
            className="hover:underline underline-offset-4 whitespace-nowrap"
            style={{
              color: syncEnabled ? 'var(--accent)' : 'var(--muted)',
              fontWeight: syncEnabled ? 600 : 450,
            }}
            title="开启后，在一侧滚动或切换页面将自动同步到另一侧"
          >
            同步联动：{syncEnabled ? '开' : '关'}
          </button>

          {(onToggleMockAuth || mockAuthEnabled) && (
            <button
              type="button"
              onClick={onToggleMockAuth}
              disabled={mockAuthBusy || !onToggleMockAuth}
              aria-pressed={mockAuthEnabled}
              data-active={mockAuthEnabled ? 'true' : undefined}
              className="bl-mock-auth-btn disabled:opacity-50 whitespace-nowrap"
              title={
                mockAuthEnabled
                  ? 'Mock 免登模式已开启（点击关闭并立即刷新预览）'
                  : '开启 Mock 免登模式（无需重启预览实例）'
              }
            >
              <ShieldCheck size={12} />
              <span>{mockAuthEnabled ? 'Mock 免登模式' : 'Mock 免登'}</span>
            </button>
          )}

          {hasSavedSession ? (
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap" style={{ color: '#15803d' }}>
              <span>✓ 已同步登录态</span>
              <button
                type="button"
                onClick={onClearSession}
                className="hover:underline underline-offset-4"
                style={{ color: 'var(--faint)' }}
              >
                清除
              </button>
            </span>
          ) : (
            <>
              {canAutoLogin && onAutoLogin && (
                <button
                  type="button"
                  onClick={onAutoLogin}
                  disabled={autoLoginBusy}
                  className="bl-card-action inline-flex items-center gap-1 font-medium disabled:opacity-50 whitespace-nowrap"
                  style={{ color: 'var(--accent)' }}
                  title="调用项目配置的测试账号接口自动登录并同步会话"
                >
                  <KeyRound size={11} />
                  <span>{autoLoginBusy ? '登录中…' : '一键测试登录'}</span>
                </button>
              )}
              {isOnLoginScreen && (
                <span className="whitespace-nowrap" style={{ color: 'var(--muted)' }}>
                  一侧登录后另一侧自动同步免登
                </span>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
