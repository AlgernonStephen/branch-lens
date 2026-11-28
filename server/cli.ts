import { CodexAdapter } from './agent/adapters/codex.js';
import { runReportSubmitCli } from './cli/reportCommand.js';
import { chronicleUsage, runChronicleSubmitCli } from './cli/chronicleCommand.js';
import { buildDoctorReport } from './core/doctor.js';
import { connectOrStart, type StartOptions } from './launcher.js';
import { startMcpStdioServer } from './mcp/stdio.js';
import { ConfigStore } from './store/configStore.js';
import { BRANCH_LENS_HOSTS, type BranchLensHost } from './types.js';
import { APP_VERSION } from './version.js';

const help = `BranchLens（枝镜） ${APP_VERSION}

用法：branch-lens [仓库路径] [--port <端口>] [--no-open] [--host <宿主>]
  仓库路径     默认尝试使用当前 Git 仓库。
  --repo      也可通过此选项指定仓库路径。
  --port      默认 4950。启动新服务时，若端口被占用则顺延。
  --no-open   只启动或连接服务，手动打开访问地址。
  --host      browser（默认）、desktop 或 harness-panel。
  -v, --version   显示版本号。
  -h, --help      显示帮助。

子命令
  doctor                检查 Node.js、Git、包管理器、Chrome、Codex、AI 与仓库。
  mcp                   通过标准输入输出启动 MCP 服务。
  report submit --help  查看分支说明提交用法。
  ${chronicleUsage}`;

function usageError(message: string): never {
    throw new Error(`${message} 请运行 branch-lens --help 查看用法。`);
}

function parseStartOptions(args: string[]): StartOptions {
    const options: StartOptions = { open: true };
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--no-open') options.open = false;
        else if (arg === '--port' || arg.startsWith('--port=')) {
            const port = Number(arg === '--port' ? args[++i] : arg.slice('--port='.length));
            if (!Number.isInteger(port) || port < 1 || port > 65535) usageError('--port 需要 1 至 65535 之间的整数。');
            options.port = port;
        }
        else if (arg === '--host' || arg.startsWith('--host=')) {
            const host = (arg === '--host' ? args[++i] : arg.slice('--host='.length)) as BranchLensHost;
            if (!BRANCH_LENS_HOSTS.includes(host)) usageError('--host 仅支持 browser、desktop 或 harness-panel。');
            options.host = host;
        }
        else if (arg === '--repo') {
            if (options.repo !== undefined) usageError('请只指定一个仓库路径。');
            if (!args[i + 1] || args[i + 1].startsWith('-')) usageError('--repo 需要仓库路径。');
            options.repo = args[++i];
        }
        else if (arg.startsWith('-')) usageError(`未知参数 ${arg}。`);
        else {
            if (options.repo !== undefined) usageError('请只指定一个仓库路径。');
            options.repo = arg;
        }
    }
    return options;
}

async function main(args: string[]) {
    if (args[0] === '--version' || args[0] === '-v') {
        console.log(APP_VERSION);
    }
    else if (args[0] === '--help' || args[0] === '-h') {
        console.log(help);
    }
    else if (args[0] === 'doctor') {
        if (args.length > 1) usageError(`未知参数 ${args[1]}。`);
        const report = await buildDoctorReport({
            cwd: process.cwd(),
            store: new ConfigStore(),
            codexAdapter: new CodexAdapter()
        });
        console.log(`枝镜环境自检 ${report.version}`);
        const labels = { node: 'Node.js', git: 'Git', packageManager: '包管理器', chrome: 'Chrome', codex: 'Codex', ai: 'AI', repo: 'Git 仓库' };
        const statuses = { ok: '正常', warn: '提示', missing: '缺失' };
        for (const { id, status, detail, fixCommand, docsUrl } of report.checks) {
            console.log(`[${statuses[status]}] ${labels[id]} · ${detail}`);
            if (fixCommand) console.log(`  修复命令 ${fixCommand}`);
            if (docsUrl) console.log(`  参考文档 ${docsUrl}`);
        }
        if (report.checks.some(check => check.status === 'missing')) process.exitCode = 1;
    }
    else if (args[0] === 'report' && args[1] === 'submit') {
        await runReportSubmitCli(args.slice(2));
    }
    else if (args[0] === 'chronicle' && args[1] === 'submit') {
        await runChronicleSubmitCli(args.slice(2));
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
