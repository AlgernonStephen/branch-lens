import { describe, expect, it } from 'vitest';
import { TASK_AGENT_IDS, type AgentStatusResponse, type DoctorResponse } from '../types';
import {
  CLAUDE_CODE_COMPLIANCE_NOTICE,
  countInstalledAgents,
  formatResumeCommand,
  formatShortAgentVersion,
  getAgentBadgeLabel,
  getAgentMeta,
  getEffectiveDefaultAgent,
  getInitialComposerAgent,
  getTaskSessionId,
  isSafeAgentDocsUrl,
  isTaskAgentId,
  listInstalledAgents,
  resolveAgentStatuses,
  resolveDoctorAgentStatuses,
} from './taskAgentsMeta';

describe('taskAgentsMeta', () => {
  it('recognizes all 5 official task agents and formats fallback badge labels safely', () => {
    expect(TASK_AGENT_IDS).toEqual([
      'codex',
      'antigravity',
      'gemini-cli',
      'opencode',
      'claude-code',
    ]);
    for (const id of TASK_AGENT_IDS) {
      expect(isTaskAgentId(id)).toBe(true);
      expect(getAgentMeta(id).id).toBe(id);
      expect(getAgentBadgeLabel(id)).toBe(getAgentMeta(id).shortLabel);
    }
    expect(isTaskAgentId('unknown-agent')).toBe(false);
    expect(getAgentBadgeLabel(undefined)).toBe('Agent');
    expect(getAgentBadgeLabel('unknown')).toBe('Agent');
    expect(getAgentMeta('unknown').id).toBe('codex');
  });

  it('generates exact terminal resume commands for all 5 official CLIs', () => {
    expect(formatResumeCommand('codex', 'sess-001')).toBe('codex resume sess-001');
    expect(formatResumeCommand('antigravity', 'conv-002')).toBe('agy --conversation conv-002');
    expect(formatResumeCommand('gemini-cli', 'gem-003')).toBe('gemini --resume gem-003');
    expect(formatResumeCommand('opencode', 'oc-004')).toBe('opencode -s oc-004');
    expect(formatResumeCommand('claude-code', 'cc-005')).toBe('claude --resume cc-005');
  });

  it('prefers agentSessionId and falls back to legacy codexSessionId', () => {
    expect(getTaskSessionId({ agentSessionId: 'ag-1', codexSessionId: 'cx-1' })).toBe('ag-1');
    expect(getTaskSessionId({ codexSessionId: 'cx-2' })).toBe('cx-2');
    expect(getTaskSessionId({ agentSessionId: '   ', codexSessionId: '' })).toBeUndefined();
  });

  it('gracefully synthesizes all 5 agent statuses from legacy codex-only AgentStatusResponse', () => {
    const legacyStatus: AgentStatusResponse = {
      codex: {
        installed: true,
        version: 'codex-cli 0.118.0',
        model: 'gpt-5.4',
        reasoningEffort: 'xhigh',
      },
    };
    const resolved = resolveAgentStatuses(legacyStatus);
    expect(Object.keys(resolved)).toEqual([...TASK_AGENT_IDS]);
    expect(resolved.codex.installed).toBe(true);
    expect(resolved.codex.model).toBe('gpt-5.4');
    expect(resolved.codex.reasoningEffort).toBe('xhigh');
    expect(resolved.opencode.installed).toBe(false);
    expect(resolved['claude-code'].capabilities.complianceNotice).toBe(
      CLAUDE_CODE_COMPLIANCE_NOTICE,
    );
    expect(countInstalledAgents(resolved)).toBe(1);
    expect(listInstalledAgents(resolved).map((s) => s.id)).toEqual(['codex']);
  });

  it('picks initial composer agent prioritizing installed defaultAgent, else first installed', () => {
    const resolved = resolveAgentStatuses({
      defaultAgent: 'claude-code',
      codex: { installed: false, model: 'gpt-5.4' },
      agents: {
        codex: {
          id: 'codex',
          label: 'Codex CLI',
          installed: false,
          docsUrl: 'https://github.com/openai/codex',
          capabilities: getAgentMeta('codex').defaultCapabilities,
        },
        antigravity: {
          id: 'antigravity',
          label: 'Antigravity CLI',
          installed: false,
          docsUrl: 'https://antigravity.google/docs/cli/headless',
          capabilities: getAgentMeta('antigravity').defaultCapabilities,
        },
        'gemini-cli': {
          id: 'gemini-cli',
          label: 'Gemini CLI',
          installed: false,
          docsUrl: 'https://geminicli.com/docs/cli/headless/',
          capabilities: getAgentMeta('gemini-cli').defaultCapabilities,
        },
        opencode: {
          id: 'opencode',
          label: 'OpenCode CLI',
          installed: true,
          version: '1.2.3',
          docsUrl: 'https://opencode.ai/docs/cli/',
          capabilities: getAgentMeta('opencode').defaultCapabilities,
        },
        'claude-code': {
          id: 'claude-code',
          label: 'Claude Code',
          installed: false,
          docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/cli-reference',
          capabilities: getAgentMeta('claude-code').defaultCapabilities,
        },
      },
    });

    expect(getEffectiveDefaultAgent({ defaultAgent: 'claude-code', codex: { installed: false, model: 'gpt-5.4' } })).toBe('claude-code');
    expect(getInitialComposerAgent(resolved, 'claude-code', true)).toBe('opencode');
    expect(getInitialComposerAgent(resolved, 'opencode', true)).toBe('opencode');
    expect(getInitialComposerAgent(resolved, 'claude-code', false)).toBe('claude-code');
  });

  it('resolves doctor agents from full doctor.agents or legacy codex check', () => {
    const legacyDoctor: DoctorResponse = {
      platform: 'darwin',
      checks: [
        {
          id: 'codex',
          status: 'ok',
          detail: 'codex-cli 0.118.0',
        },
      ],
    };
    const resolved = resolveDoctorAgentStatuses(legacyDoctor);
    expect(resolved.codex.installed).toBe(true);
    expect(resolved.codex.version).toBe('codex-cli 0.118.0');
    expect(resolved.opencode.installed).toBe(false);
  });

  it('strips CLI binary prefixes in short version and validates safe docs URLs', () => {
    expect(formatShortAgentVersion('codex-cli 0.118.0')).toBe('0.118.0');
    expect(formatShortAgentVersion('opencode 1.4.2')).toBe('1.4.2');
    expect(formatShortAgentVersion('')).toBe('');

    expect(isSafeAgentDocsUrl('https://opencode.ai/docs/cli/')).toBe(true);
    expect(isSafeAgentDocsUrl('http://localhost:3000/docs')).toBe(false);
    expect(isSafeAgentDocsUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeAgentDocsUrl('')).toBe(false);
  });
});
