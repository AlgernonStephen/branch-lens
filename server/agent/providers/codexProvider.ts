import { codexConversationSignature, codexHome, discoverCodexConversations, discoverCodexRollouts } from '../codexSessionTurns.js';
import { canonicalFile, containsPath, validConversationCwd } from '../conversationFiles.js';
import { detectDirectory, fileTraceHandle } from './fileSessions.js';
import { SESSION_PROVIDER_METADATA } from './metadata.js';
import type { RepoConversationMatcher, SessionProvider } from './types.js';

export const codexProvider: SessionProvider = {
    id: 'codex', ...SESSION_PROVIDER_METADATA.codex,
    cacheKey: codexHome,
    detectLocalHome: () => detectDirectory(codexHome()),
    chronicleVersion: async () => JSON.stringify(await codexConversationSignature()),
    async readChronicleTurns(matcher) {
        return (await discoverCodexConversations(matcher)).read();
    },
    async discoverTraceSessions(matcher, options) {
        const home = codexHome();
        return (await discoverCodexRollouts(matcher, options?.sessionId)).map(file =>
            fileTraceHandle(home, { source: 'codex', ...file }));
    }
};

export async function discoverTaskCodexTrace(provider: SessionProvider, matcher: RepoConversationMatcher,
    taskWorktree: string, sessionId: string) {
    const handles = await provider.discoverTraceSessions(async cwd => {
        if (await matcher(cwd)) return true;
        // 已清理的 worktree 只授权该任务固定路径下、与任务保存的 ID 一致的 rollout。
        return validConversationCwd(cwd) && containsPath(taskWorktree, cwd) && !await canonicalFile(taskWorktree);
    }, { sessionId });
    return handles.find(handle => handle.sessionId === sessionId);
}
