import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Sparkles } from 'lucide-react';
import { api } from '../../api';
import { useHost } from '../../hooks/useHost';
import { useRepoStore, useUiStore } from '../../stores';
import type { AiConfigInput, DoctorResponse } from '../../types';
import { BrandMark } from '../../ui/BrandMark';
import { isAiPublicConfigured } from '../settings/presets';
import { formatPlatformLabel } from './DoctorChecklist';
import {
  Step1EnvCheck,
  Step3AiConfig,
  Step4CodexFinish,
  type AiOnboardingDraft,
} from './OnboardingSteps';
import { RepoSelectorSection } from './RepoSelectorSection';
import {
  WIZARD_STEPS,
  isOnboardingCompleted,
  markOnboardingCompleted,
  repoBasename,
  resolveInitialAiDraft,
  type WizardStep,
} from './onboardingStorage';

export const WelcomeDoctorView: React.FC = () => {
  const config = useRepoStore((s) => s.config);
  const repo = useRepoStore((s) => s.repo);
  const selectRepo = useRepoStore((s) => s.selectRepo);
  const saveSettings = useRepoStore((s) => s.saveSettings);

  const initRepoInput = useUiStore((s) => s.initRepoInput);
  const setInitRepoInput = useUiStore((s) => s.setInitRepoInput);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const onboardingOpen = useUiStore((s) => s.onboardingOpen);
  const onboardingRunSeq = useUiStore((s) => s.onboardingRunSeq);
  const setOnboardingOpen = useUiStore((s) => s.setOnboardingOpen);
  const openOnboarding = useUiStore((s) => s.openOnboarding);

  const { isDesktop, isDesktopBridgeAvailable, desktopBridge } = useHost();
  const canPickFolder =
    isDesktop && isDesktopBridgeAvailable && typeof desktopBridge?.pickFolder === 'function';

  const [completed, setCompleted] = useState<boolean>(() => isOnboardingCompleted());
  const [step, setStep] = useState<WizardStep>(1);
  const [maxVisitedStep, setMaxVisitedStep] = useState<WizardStep>(1);
  const [wizardSelectedRepoPath, setWizardSelectedRepoPath] = useState<string | null>(null);
  const [wizardAiSaved, setWizardAiSaved] = useState(false);

  const [aiDraft, setAiDraft] = useState<AiOnboardingDraft>(() => ({
    ...resolveInitialAiDraft(config),
    apiKey: '',
    dirty: false,
  }));

  const [report, setReport] = useState<DoctorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [prewarmAllBranches, setPrewarmAllBranches] = useState(false);

  const mountedRef = useRef(true);
  const lastRunSeqRef = useRef(onboardingRunSeq);

  const loadDoctor = useCallback(async (): Promise<DoctorResponse | null> => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getDoctor();
      if (!mountedRef.current) return null;
      setReport(res);
      return res;
    } catch (err) {
      if (!mountedRef.current) return null;
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadDoctor();
    return () => {
      mountedRef.current = false;
    };
  }, [loadDoctor]);

  // 同步外部 config 异步加载后的初始 AI 预设（仅在用户尚未编辑时生效）
  useEffect(() => {
    if (!config) return;
    setAiDraft((prev) => {
      if (prev.dirty) return prev;
      return {
        ...resolveInitialAiDraft(config),
        apiKey: prev.apiKey,
        dirty: false,
      };
    });
  }, [config]);

  // 当从设置页或快速打开卡主动点击「重新运行新手引导」时，重置回 Step 1
  useEffect(() => {
    if (onboardingRunSeq === lastRunSeqRef.current) return;
    lastRunSeqRef.current = onboardingRunSeq;
    setStep(1);
    setMaxVisitedStep(1);
    setOpenError(null);
    setPrewarmAllBranches(false);
    void loadDoctor();
  }, [onboardingRunSeq, loadDoctor]);

  const goToStep = useCallback((nextStep: WizardStep) => {
    setStep(nextStep);
    setMaxVisitedStep((prev) => (nextStep > prev ? nextStep : prev));
    setOpenError(null);
  }, []);

  const showWizard = onboardingOpen || !completed;

  const handleFinishOrSkip = useCallback(() => {
    markOnboardingCompleted();
    setCompleted(true);
    setOnboardingOpen(false);
  }, [setOnboardingOpen]);

  // Step 2 选仓：锁定向导会话不提前关闭，选完平滑进入 Step 3
  const handleWizardOpenRepo = useCallback(
    async (targetPath: string) => {
      const trimmed = targetPath.trim();
      if (!trimmed || openingPath) return;
      setOpeningPath(trimmed);
      setOpenError(null);
      const prevOnboardingOpen = useUiStore.getState().onboardingOpen;
      useUiStore.getState().setOnboardingOpen(true);
      try {
        if (prewarmAllBranches) {
          await selectRepo(trimmed, { prewarmAllBranches: true });
        } else {
          await selectRepo(trimmed);
        }
        if (!mountedRef.current) return;
        setWizardSelectedRepoPath(trimmed);
        goToStep(3);
      } catch (err) {
        if (!prevOnboardingOpen && !useRepoStore.getState().repo) {
          useUiStore.getState().setOnboardingOpen(false);
        }
        if (mountedRef.current) {
          setOpenError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (mountedRef.current) {
          setOpeningPath(null);
        }
      }
    },
    [goToStep, openingPath, prewarmAllBranches, selectRepo],
  );

  // 回访快速选仓视图：选完直接进入工作台
  const handleQuickOpenRepo = useCallback(
    async (targetPath: string) => {
      const trimmed = targetPath.trim();
      if (!trimmed || openingPath) return;
      setOpeningPath(trimmed);
      setOpenError(null);
      try {
        if (prewarmAllBranches) {
          await selectRepo(trimmed, { prewarmAllBranches: true });
        } else {
          await selectRepo(trimmed);
        }
      } catch (err) {
        if (mountedRef.current) {
          setOpenError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (mountedRef.current) {
          setOpeningPath(null);
        }
      }
    },
    [openingPath, prewarmAllBranches, selectRepo],
  );

  const handlePickFolder = useCallback(
    async (mode: 'wizard' | 'quick') => {
      if (!canPickFolder || openingPath || !desktopBridge) return;
      setOpenError(null);
      try {
        const picked = await desktopBridge.pickFolder();
        if (picked) {
          if (mode === 'wizard') {
            await handleWizardOpenRepo(picked);
          } else {
            await handleQuickOpenRepo(picked);
          }
        }
      } catch (err) {
        if (mountedRef.current) {
          setOpenError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [canPickFolder, desktopBridge, handleQuickOpenRepo, handleWizardOpenRepo, openingPath],
  );

  const handleSaveAi = useCallback(
    async (aiPayload: AiConfigInput) => {
      await saveSettings({ ai: aiPayload });
      if (mountedRef.current) {
        setWizardAiSaved(true);
      }
      void loadDoctor();
    },
    [loadDoctor, saveSettings],
  );

  const handleDraftChange = useCallback((patch: Partial<AiOnboardingDraft>) => {
    setAiDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const effectiveSelectedRepoPath = wizardSelectedRepoPath || repo?.repoPath || null;
  const aiConfigured = Boolean(wizardAiSaved || isAiPublicConfigured(config?.ai));
  const recentRepos = config?.recentRepos.slice(0, 5) ?? [];
  const versionText = report?.version || config?.version;

  /* --------------------------------------------------------------------------
     回访用户无活跃仓库：轻量直达「快速打开仓库」居中单卡
     -------------------------------------------------------------------------- */
  if (!showWizard) {
    return (
      <main
        className="bl-stage-enter bl-onboard-stage flex-1 min-h-0 overflow-y-auto relative z-10"
        data-testid="welcome-quick-open-view"
      >
        <div className="bl-onboard-shell bl-onboard-shell-quick">
          <div className="bl-onboard-card space-y-5">
            <header className="flex items-start justify-between gap-3 flex-wrap">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap text-[11.5px]" style={{ color: 'var(--faint)' }}>
                  <BrandMark size={24} />
                  <span className="font-semibold text-[13px]" style={{ color: 'var(--ink)' }}>
                    枝镜
                  </span>
                  {versionText && <span className="mono">v{versionText}</span>}
                  {report?.platform && <span>{formatPlatformLabel(report.platform)}</span>}
                </div>
                <h1 className="bl-onboard-title">打开本地 Git 仓库</h1>
                <p className="bl-onboard-subtitle">
                  选择仓库即可浏览分支树、代码差异与实时双预览，数据仅保存在本机。
                </p>
              </div>

              <button
                type="button"
                onClick={openOnboarding}
                data-testid="rerun-onboarding-btn"
                className="bl-doctor-mini-btn shrink-0"
              >
                <Sparkles size={12} />
                <span>重新运行新手引导</span>
              </button>
            </header>

            <RepoSelectorSection
              report={report}
              doctorLoading={loading}
              onRecheckDoctor={loadDoctor}
              canPickFolder={canPickFolder}
              onPickFolder={() => void handlePickFolder('quick')}
              initRepoInput={initRepoInput}
              onInitRepoInputChange={setInitRepoInput}
              onOpenRepo={handleQuickOpenRepo}
              openingPath={openingPath}
              openError={openError}
              recentRepos={recentRepos}
              cwdPrimaryLabel="打开当前目录仓库"
              cwdOpeningLabel="正在打开仓库…"
              prewarmAllBranches={prewarmAllBranches}
              onPrewarmAllBranchesChange={setPrewarmAllBranches}
            />

            <footer
              className="pt-3.5 flex items-center gap-4 flex-wrap text-xs"
              style={{ borderTop: '1px solid var(--hair)' }}
            >
              <button
                type="button"
                onClick={() => setSettingsOpen(true, 'ai')}
                className="sheet-link"
              >
                AI 设置
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true, 'agent')}
                className="sheet-link"
              >
                编程助手设置
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true, 'env')}
                className="sheet-link"
              >
                本机环境
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true, 'about')}
                className="sheet-link"
              >
                关于枝镜
              </button>
            </footer>
          </div>
        </div>
      </main>
    );
  }

  /* --------------------------------------------------------------------------
     首次使用 / 重新运行引导：居中单卡片 4 步向导
     -------------------------------------------------------------------------- */
  return (
    <main
      className="bl-stage-enter bl-onboard-stage flex-1 min-h-0 overflow-y-auto relative z-10"
      data-testid="welcome-doctor-view"
    >
      <div className="bl-onboard-shell">
        <div className="bl-onboard-card">
          {/* 卡片顶栏：品牌轻提示 + 跳过引导 */}
          <div className="bl-onboard-top">
            <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
              <BrandMark size={24} />
              <span className="text-[13.5px] font-semibold tracking-tight" style={{ color: 'var(--ink)' }}>
                枝镜 · 快速上手
              </span>
              {versionText && (
                <span className="mono text-[11px]" style={{ color: 'var(--faint)' }}>
                  v{versionText}
                </span>
              )}
              {report?.platform && (
                <span className="text-[11px]" style={{ color: 'var(--faint)' }}>
                  {formatPlatformLabel(report.platform)}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={handleFinishOrSkip}
              data-testid="onboarding-skip-all-btn"
              className="bl-onboard-skip-link shrink-0"
            >
              跳过引导
            </button>
          </div>

          {/* 4 步进度条（已访问/已完成步骤支持点击回看） */}
          <nav aria-label="首次使用引导步骤" className="bl-onboard-stepper">
            <ol className="bl-onboard-stepper-list m-0 p-0 list-none">
              {WIZARD_STEPS.map((item, idx) => {
                const isActive = step === item.step;
                const isVisited = item.step <= maxVisitedStep;
                const isDone = item.step < step;
                const canClick = isVisited && !isActive;

                return (
                  <React.Fragment key={item.step}>
                    <li className="bl-onboard-stepper-item">
                      <button
                        type="button"
                        data-wizard-step={String(item.step)}
                        data-step-state={isActive ? 'active' : isVisited ? 'visited' : 'upcoming'}
                        aria-current={isActive ? 'step' : undefined}
                        disabled={!isVisited}
                        onClick={() => {
                          if (canClick) goToStep(item.step);
                        }}
                        className="bl-onboard-step-btn"
                      >
                        <span className="bl-onboard-step-num mono" aria-hidden="true">
                          {isDone ? <Check size={12} strokeWidth={2.6} /> : item.step}
                        </span>
                        <span className="bl-onboard-step-label">{item.label}</span>
                      </button>
                    </li>
                    {idx < WIZARD_STEPS.length - 1 && (
                      <li
                        aria-hidden="true"
                        className="bl-onboard-step-line"
                        data-filled={item.step < maxVisitedStep ? 'true' : 'false'}
                      />
                    )}
                  </React.Fragment>
                );
              })}
            </ol>
          </nav>

          {/* 步骤内容区 */}
          <div className="bl-onboard-content" key={step}>
            {step === 1 && (
              <Step1EnvCheck
                report={report}
                loading={loading}
                error={error}
                onRefresh={() => void loadDoctor()}
                onNext={() => goToStep(2)}
              />
            )}

            {step === 2 && (
              <section
                data-testid="onboarding-step-2"
                aria-labelledby="bl-step2-heading"
                className="bl-onboard-step-body space-y-4"
              >
                <div className="space-y-1">
                  <h1 id="bl-step2-heading" className="bl-onboard-title">
                    选你的第一个项目
                  </h1>
                  <p className="bl-onboard-subtitle">
                    选一个本地 Git 仓库，所有代码和快照都在本机处理，不会上传到云端。
                  </p>
                </div>

                {effectiveSelectedRepoPath && (
                  <div
                    className="bl-onboard-existing-bar"
                    data-testid="onboarding-selected-repo-banner"
                  >
                    <CheckCircle2
                      size={14}
                      className="shrink-0"
                      style={{ color: 'var(--bl-ok-ink)' }}
                    />
                    <span className="min-w-0 truncate">
                      已选项目：{repoBasename(effectiveSelectedRepoPath)}（
                      <span className="mono text-[11px]">{effectiveSelectedRepoPath}</span>）
                    </span>
                  </div>
                )}

                <RepoSelectorSection
                  report={report}
                  doctorLoading={loading}
                  onRecheckDoctor={loadDoctor}
                  canPickFolder={canPickFolder}
                  onPickFolder={() => void handlePickFolder('wizard')}
                  initRepoInput={initRepoInput}
                  onInitRepoInputChange={setInitRepoInput}
                  onOpenRepo={handleWizardOpenRepo}
                  openingPath={openingPath}
                  openError={openError}
                  recentRepos={recentRepos}
                  cwdPrimaryLabel="选用当前目录并继续"
                  cwdOpeningLabel="正在加载项目…"
                  prewarmAllBranches={prewarmAllBranches}
                  onPrewarmAllBranchesChange={setPrewarmAllBranches}
                />

                <footer className="bl-onboard-footer">
                  <button
                    type="button"
                    onClick={() => goToStep(1)}
                    data-testid="onboarding-prev-btn"
                    className="sheet-btn"
                  >
                    <ArrowLeft size={14} />
                    <span>上一步</span>
                  </button>

                  <div className="flex items-center gap-2.5 flex-wrap justify-end">
                    <button
                      type="button"
                      onClick={() => goToStep(3)}
                      disabled={Boolean(openingPath)}
                      data-testid="onboarding-step2-skip-btn"
                      className="bl-onboard-ghost-btn"
                    >
                      先跳过，稍后再选
                    </button>
                    {effectiveSelectedRepoPath && (
                      <button
                        type="button"
                        onClick={() => goToStep(3)}
                        data-testid="onboarding-step2-continue-btn"
                        className="sheet-btn sheet-btn-primary"
                      >
                        <span>下一步：AI 解读</span>
                        <ArrowRight size={14} />
                      </button>
                    )}
                  </div>
                </footer>
              </section>
            )}

            {step === 3 && (
              <Step3AiConfig
                config={config}
                draft={aiDraft}
                onDraftChange={handleDraftChange}
                onSaveAi={handleSaveAi}
                onPrev={() => goToStep(2)}
                onSkip={() => goToStep(4)}
                onSavedNext={() => goToStep(4)}
              />
            )}

            {step === 4 && (
              <Step4CodexFinish
                report={report}
                config={config}
                doctorLoading={loading}
                onRecheckDoctor={() => void loadDoctor()}
                selectedRepoPath={effectiveSelectedRepoPath}
                aiConfigured={aiConfigured}
                onPrev={() => goToStep(3)}
                onFinish={handleFinishOrSkip}
              />
            )}
          </div>
        </div>
      </div>
    </main>
  );
};
