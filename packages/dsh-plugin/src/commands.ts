import { panelActions, type Navigate, type PanelInput } from './runtime.js';

const commands = {
    'bl-open': 'open',
    'bl-compare': 'compare',
    'bl-diff': 'backend_diff',
    'bl-chronicle': 'chronicle'
} as const;

export function parseCommandInput(rawInput: string): Omit<PanelInput, 'action' | 'repo'> {
    const input = rawInput.trim();
    if (!input) return {};
    if (input.startsWith('/') && !/\s/.test(input)) return { route: input };
    const match = /^(\S+?)\.\.(\S+)(?:\s+(\/\S*))?$/.exec(input);
    if (!match) throw new Error('请输入 base..target、/路由，或 base..target /路由。');
    return { base: match[1], target: match[2], route: match[3] };
}

interface CommandInvocation { rawInput: string; signal: AbortSignal }
interface CommandResult { kind: 'success' | 'error'; text: string }

export function commandDefinitions(navigate: Navigate) {
    return Object.entries(commands).map(([name, action]) => ({
        name,
        description: panelActions[action].label,
        input: { hint: 'base..target /路由（可选）' },
        async handler(invocation: CommandInvocation): Promise<CommandResult> {
            try {
                const { text } = await navigate({ action, ...parseCommandInput(invocation.rawInput) }, invocation.signal);
                return { kind: 'success', text };
            } catch (error) {
                return { kind: 'error', text: `无法打开 BranchLens 面板：${(error as Error).message}` };
            }
        }
    }));
}

export type CommandDefinition = ReturnType<typeof commandDefinitions>[number];
