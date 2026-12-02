import { AgentAdapterRegistry } from './agent/adapters/registry.js';
import { reportUsage, runReportSubmitCli } from './cli/reportCommand.js';
import { chronicleUsage, runChronicleSubmitCli } from './cli/chronicleCommand.js';
import { parseStartOptions, usageError } from './cli/startOptions.js';
import { buildDoctorReport } from './core/doctor.js';
import { connectOrStart } from './launcher.js';
import { startMcpStdioServer } from './mcp/stdio.js';
import { ConfigStore } from './store/configStore.js';
import { BRANCH_LENS_HOSTS } from './types.js';
import { APP_VERSION } from './version.js';

const help = `BranchLens（枝镜） ${APP_VERSION}

用法：branch-lens [仓库路径] [--port <端口>] [--no-open] [--host <宿主>]
  仓库路径     默认尝试使用当前 Git 仓库。
  --repo      也可通过 --repo <路径> 或 --repo=<路径> 指定仓库路径。
  --port      默认 4950。启动新服务时，若端口被占用则顺延。
  --no-open   只启动或连接服务，手动打开访问地址。
  --host      ${BRANCH_LENS_HOSTS.join('、')}（默认 ${BRANCH_LENS_HOSTS[0]}）。
  -v, --version   显示版本号。
  -h, --help      显示帮助。

子命令
  doctor                检查 Node.js、Git、包管理器、Chrome、任务 Agent、AI 与仓库。
  mcp                   通过标准输入输出启动 MCP 服务。
  report submit --help  查看分支说明提交用法。
  ${chronicleUsage}`;

async function main(args: string[]) {
    if (args[0] === '--version' || args[0] === '-v') {
        console.log(APP_VERSION);
    }
    else if (args[0] === '--help' || args[0] === '-h') {
        console.log(help);
    }
    else if (args[0] === 'doctor') {
        if (args.length > 1) usageError(`未知参数 ${args[1]}。`);
        const agentRegistry = new AgentAdapterRegistry();
        const report = await buildDoctorReport({
            cwd: process.cwd(),
            store: new ConfigStore(),
            agentRegistry, codexAdapter: agentRegistry.get('codex')
        });
        console.log(`枝镜环境自检 ${report.version}`);
        const labels = { node: 'Node.js', git: 'Git', packageManager: '包管理器', chrome: 'Chrome', codex: 'Codex', ai: 'AI', repo: 'Git 仓库' };
        const statuses = { ok: '正常', warn: '提示', missing: '缺失' };
        for (const { id, status, detail, fixCommand, docsUrl } of report.checks) {
            console.log(`[${statuses[status]}] ${labels[id]} · ${detail}`);
            if (fixCommand) console.log(`  修复命令 ${fixCommand}`);
            if (docsUrl) console.log(`  参考文档 ${docsUrl}`);
        }
        for (const agent of Object.values(report.agents ?? {})) {
            if (agent.id !== 'codex') console.log(`[${agent.installed ? '正常' : '提示'}] ${agent.label} · ${agent.version || '未检测到命令'}`);
        }
        if (report.checks.some(check => check.status === 'missing')) process.exitCode = 1;
    }
    else if (args[0] === 'report' || args[0] === 'chronicle') {
        const isReport = args[0] === 'report';
        const usage = isReport ? reportUsage : chronicleUsage;
        if (args.includes('--help') || args.includes('-h')) console.log(usage);
        else if (args[1] === 'submit') {
            await (isReport ? runReportSubmitCli : runChronicleSubmitCli)(args.slice(2));
        }
        else throw new Error(usage);
    }
    else if (args[0] === 'mcp') {
        if (args.length > 1) usageError(`未知参数 ${args[1]}。`);
        await startMcpStdioServer();
    }
    else {
        const result = await connectOrStart(parseStartOptions(args));
        if (result.reused) {
            console.log(`已连接到运行中的枝镜（PID ${result.health.pid}），访问地址：${result.url}`);
            return;
        }
        console.log(`枝镜已启动，访问地址：${result.url}`);
        let shuttingDown = false;
        async function shutdown(signal: NodeJS.Signals) {
            if (shuttingDown) return;
            shuttingDown = true;
            try {
                await result.stop?.();
                process.exitCode = signal === 'SIGINT' ? 130 : 143;
            }
            catch (error) {
                console.error(`关闭枝镜失败：${(error as Error).message}`);
                process.exitCode = 1;
            }
        }
        process.on('SIGINT', () => void shutdown('SIGINT'));
        process.on('SIGTERM', () => void shutdown('SIGTERM'));
    }
}

try {
    await main(process.argv.slice(2));
}
catch (error) {
    const command = process.argv[2];
    const label = command === 'report' ? '提交分支说明失败' : command === 'chronicle' ? '提交项目历程失败'
        : command === 'doctor' ? '环境自检失败' : command === 'mcp' ? '启动 MCP 服务失败' : '启动枝镜失败';
    console.error(`${label}：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
}
