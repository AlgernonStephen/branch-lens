import type { ChangedFileStat, CompareTargetsResponse, FileCategory } from '../types.js';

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
        /\.(?:tsx|jsx|vue|svelte|css|scss|sass|less|html|svg)$/i,
        /^(?:web|client|frontend)\/.*\.(?:ts|js|mjs)$/i,
        /^(?:(?:web|client|frontend|ui|renderer|apps\/[^/]+|packages\/[^/]+)\/)?(?:src|app|pages|components|hooks|stores|views|styles|public|assets)\/.*\.(?:ts|js|mjs)$/i
    ]]
];

export function classifyFile(filePath: string): FileCategory {
    const normalized = filePath.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
    return rules.find(([, patterns]) => patterns.some(pattern => pattern.test(normalized)))?.[0] ?? 'other';
}

export function isFrontendFile(filePath: string): boolean {
    return classifyFile(filePath) === 'frontend';
}

export function summarizeFileChanges(files: Pick<ChangedFileStat, 'category' | 'isFrontend'>[]): NonNullable<CompareTargetsResponse['changeSummary']> {
    const totalFiles = files.length;
    const frontendFiles = files.filter(f => f.category === 'frontend' || f.isFrontend).length;
    const backendFiles = files.filter(f => f.category === 'backend').length;
    const configOrTestFiles = files.filter(f => f.category === 'config' || f.category === 'test' || f.category === 'other').length;
    const mode = totalFiles > 0 && frontendFiles === 0 ? 'code' : frontendFiles > 0 && backendFiles > 0 ? 'mixed' : 'visual';
    return { totalFiles, frontendFiles, backendFiles, configOrTestFiles, mode };
}
