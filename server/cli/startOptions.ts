import type { StartOptions } from '../launcher.js';
import { BRANCH_LENS_HOSTS, type BranchLensHost } from '../types.js';

export function usageError(message: string): never {
    throw new Error(`${message} 请运行 branch-lens --help 查看用法。`);
}

export function parseStartOptions(args: string[]): StartOptions {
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
            if (!BRANCH_LENS_HOSTS.includes(host)) usageError(`--host 仅支持 ${BRANCH_LENS_HOSTS.join('、')}。`);
            options.host = host;
        }
        else if (arg === '--repo' || arg.startsWith('--repo=')) {
            if (options.repo !== undefined) usageError('请只指定一个仓库路径。');
            const repo = arg === '--repo' ? args[++i] : arg.slice('--repo='.length);
            if (!repo || (arg === '--repo' && repo.startsWith('-'))) usageError('--repo 需要仓库路径。');
            options.repo = repo;
        }
        else if (arg.startsWith('-')) usageError(`未知参数 ${arg}。`);
        else {
            if (options.repo !== undefined) usageError('请只指定一个仓库路径。');
            options.repo = arg;
        }
    }
    return options;
}
