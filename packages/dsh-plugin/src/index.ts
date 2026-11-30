import { resolveBranchLensCliPath } from 'branch-lens/launcher';
import { commandDefinitions, type CommandDefinition } from './commands.js';
import { Config, getLocalDshOrigin, resolveConfig } from './config.js';
import { panelTool, type PanelTool } from './panelTool.js';
import { createRuntime } from './runtime.js';
import { registerWebProxy, type WebServer } from './webProxy.js';

export { Config, resolveConfig } from './config.js';
export { parseCommandInput } from './commands.js';
export { buildBranchLensUrl } from 'branch-lens/launcher';
export type { PanelInput, PanelResult } from './runtime.js';

export const name = 'branch-lens';
// Cordis 4.1 的 inject 只声明必需服务。各项集成通过子插件独立挂载。
export const inject: string[] = [];

type Disposer = () => void | Promise<void>;

interface HostContext {
    get(name: string): unknown;
    inject(names: string[], apply: (ctx: HostContext) => void): unknown;
    effect(setup: () => Disposer | Iterable<Disposer>, label?: string): unknown;
    logger: { warn(message: string): void };
}

export interface McpRegistration {
    transport: 'stdio';
    command: string;
    args: string[];
    env: Record<string, string>;
    toolLoading: 'eager' | 'on-demand';
}

interface McpManager { register(name: string, options: McpRegistration): Disposer }
interface Commands { register(definition: CommandDefinition): Disposer }
interface Tools { register(definition: PanelTool): Disposer }

export async function apply(ctx: HostContext, config: Config) {
    const settings = resolveConfig(config);
    // 每次连接读取 DSH 已绑定的来源，Web 代理另传入请求实际使用的 Host。
    const runtime = createRuntime(settings, () => getLocalDshOrigin(ctx.get('webServer') as WebServer | undefined));
    ctx.inject(['webServer'], owner => {
        const webServer = owner.get('webServer') as WebServer;
        owner.effect(() => registerWebProxy(webServer, runtime, settings.trustedHosts), '注册枝镜同源工作台');
    });
    try {
        await runtime.connect(true);
    } catch (error) {
        ctx.logger.warn(`BranchLens 服务暂不可用：${(error as Error).message}`);
    }

    if (!ctx.get('mcpManager')) ctx.logger.warn('DSH 暂未提供 mcpManager，BranchLens MCP 工具将等候服务就绪。');
    ctx.inject(['mcpManager'], owner => {
        const manager = owner.get('mcpManager') as McpManager;
        owner.effect(() => manager.register('branch-lens', {
            transport: 'stdio',
            command: process.execPath,
            args: [resolveBranchLensCliPath(), 'mcp'],
            env: {
                BRANCH_LENS_HOME: settings.dataHome,
                // DSH 会清洗继承的环境，Electron 的 Node 模式须显式传入。
                ...(process.versions.electron || process.env.ELECTRON_RUN_AS_NODE !== undefined
                    ? { ELECTRON_RUN_AS_NODE: '1' } : {})
            },
            toolLoading: settings.mcpToolLoading
        }), '注册 BranchLens MCP');
    });
    ctx.inject(['commands'], owner => {
        const commands = owner.get('commands') as Commands;
        owner.effect(function* () {
            for (const definition of commandDefinitions(runtime.navigate)) yield commands.register(definition);
        }, '注册 BranchLens 快捷命令');
    });
    ctx.inject(['tools'], owner => {
        const tools = owner.get('tools') as Tools;
        owner.effect(() => tools.register(panelTool(runtime.navigate)), '注册 BranchLens 面板工具');
    });
}
