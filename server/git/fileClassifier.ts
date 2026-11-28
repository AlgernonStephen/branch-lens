import type { ChangedFileStat, CompareTargetsResponse, FileCategory } from '../types.js';

const visualExtension = /\.(?:tsx|jsx|vue|svelte|css|scss|sass|less|html|svg)$/i;

// 规则按优先级匹配，目录语义优先于通用的前端扩展名。
const rules: [FileCategory, RegExp[]][] = [
    ['test', [/\.(?:test|spec)\.[^/]+$/i, /(?:^|\/)(?:__tests__|tests?|e2e)\//i]],
    ['backend', [
        /^(?:server|backend|api|prisma|drizzle|migrations|supabase|scripts|cli|cmd|internal|services|workers|functions)\//i,
        /(?:^|\/)app\/api\/(?:.*\/)?route\.[^/]+$/i, /(?:^|\/)pages\/api\//i,
        /(?:^|\/)(?:server|backend)\//i, /(?:^|\/)tsup\.config\.[^/]+$/i,
        /\.(?:py|go|rs|java|kt|kts|rb|php|cs|cpp|cc|c|h|hpp|sql|prisma|graphql|gql|proto|sh|zsh|bash)$/i
    ]],
    ['config', [
        /(?:^|\/)(?:Dockerfile|docker-compose|\.env|bun\.lock)[^/]*$/i, /(?:^|\/)\.github\//i,
        /\.config\.[^/]+$/i, /\.(?:toml|ya?ml|ini|md|mdx|txt|json|lock)$/i
    ]],
    ['frontend', [
        visualExtension,
        /^(?:web|client|frontend)\/.*\.(?:ts|js|mjs)$/i,
        /^(?:(?:web|client|frontend|ui|renderer|apps\/[^/]+|packages\/[^/]+)\/)?(?:src|app|pages|components|hooks|stores|views|styles|public|assets)\/.*\.(?:ts|js|mjs)$/i
    ]]
];

function normalizePath(filePath: string) {
    return filePath.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
}

export function classifyFile(filePath: string): FileCategory {
    const normalized = normalizePath(filePath);
    return rules.find(([, patterns]) => patterns.some(pattern => pattern.test(normalized)))?.[0] ?? 'other';
}

export function isFrontendFile(filePath: string): boolean {
    return classifyFile(filePath) === 'frontend';
}

export function isVisualFrontendFile(filePath: string): boolean {
    const normalized = normalizePath(filePath);
    if (classifyFile(normalized) !== 'frontend') return false;
    if (visualExtension.test(normalized)) return true;
    return !/\.d\.ts$/i.test(normalized)
        && !/(?:^|\/)(?:types?|interfaces?|constants?|schemas?)\.[^/]+$/i.test(normalized)
        && !/(?:^|\/)(?:types|api|services|sdk|stores|utils|helpers|schemas|constants)\//i.test(normalized)
        && !/(?:^|\/)src\/client\//i.test(normalized);
}

export function summarizeFileChanges(files: Array<Pick<ChangedFileStat, 'category' | 'isFrontend'> & { path?: string }>): NonNullable<CompareTargetsResponse['changeSummary']> {
    const totalFiles = files.length;
    const frontend = files.filter(f => f.category === 'frontend' || f.isFrontend);
    const frontendFiles = frontend.length;
    const visualFrontendFiles = frontend.filter(f => !f.path || isVisualFrontendFile(f.path)).length;
    const backendFiles = files.filter(f => f.category === 'backend').length;
    const configOrTestFiles = files.filter(f => f.category === 'config' || f.category === 'test' || f.category === 'other').length;
    const codeOnly = totalFiles > 0 && (frontendFiles === 0 || (visualFrontendFiles === 0 && backendFiles > 0));
    const mode = codeOnly ? 'code' : visualFrontendFiles > 0 && backendFiles > 0 ? 'mixed' : 'visual';
    return { totalFiles, frontendFiles, visualFrontendFiles, backendFiles, configOrTestFiles, mode };
}
