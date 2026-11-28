import { homedir } from 'node:os';
import path from 'node:path';
import Schema from '@deepseek-ai/schemastery';
import { parseExtraParentOrigins } from 'branch-lens/launcher';

export const Config = Schema.object({
    port: Schema.number().min(1).max(65535).step(1).default(4950),
    dataHome: Schema.string(),
    autoStart: Schema.boolean().default(true),
    defaultRepo: Schema.string(),
    panelCompact: Schema.boolean().default(true),
    dshUiOrigin: Schema.string().default('http://127.0.0.1:3080'),
    extraOrigins: Schema.array(Schema.string()).default([]),
    trustedHosts: Schema.array(Schema.string()).default([]),
    mcpToolLoading: Schema.union(['eager', 'on-demand'] as const).default('eager')
});

export type Config = ReturnType<typeof Config>;

export function getLocalDshOrigin(webServer?: { getOrigin?(): string }) {
    try {
        const origin = webServer?.getOrigin?.();
        if (origin && parseExtraParentOrigins(origin)[0] === origin) return origin;
    } catch {
        // 跳过尚未绑定的动态端口以及枝镜预览不支持的 DSH 来源。
    }
}

export function resolveConfig(config: Config) {
    const origins = [config.dshUiOrigin, 'http://localhost:3080', ...config.extraOrigins];
    // 每个配置项必须恰好对应一个来源。环境变量的逗号列表由 launcher 合并。
    const extraOrigins = origins.map(origin => {
        if (origin.includes(',')) throw new Error('每项 DSH 嵌入来源只能填写一个本机 HTTP 来源');
        const [parsed] = parseExtraParentOrigins(origin);
        if (!parsed) throw new Error('DSH 嵌入来源不能为空');
        return parsed;
    });
    return {
        ...config,
        dataHome: path.resolve(config.dataHome ?? (process.env.BRANCH_LENS_HOME || path.join(homedir(), '.branch-lens'))),
        defaultRepo: config.defaultRepo ? path.resolve(config.defaultRepo) : undefined,
        extraOrigins: [...new Set(extraOrigins)]
    };
}

export type ResolvedConfig = ReturnType<typeof resolveConfig>;
