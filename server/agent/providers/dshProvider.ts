import { discoverDshConversations, dshConversationSignature, dshHome } from '../dshSessions.js';
import { detectDirectory, fileTraceHandle } from './fileSessions.js';
import { SESSION_PROVIDER_METADATA } from './metadata.js';
import type { SessionProvider } from './types.js';

export const dshProvider: SessionProvider = {
    id: 'dsh', ...SESSION_PROVIDER_METADATA.dsh,
    cacheKey: dshHome,
    detectLocalHome: () => detectDirectory(dshHome()),
    chronicleVersion: async () => JSON.stringify(await dshConversationSignature()),
    async readChronicleTurns(matcher, options) {
        return (await discoverDshConversations(matcher, { activeSessionId: options?.activeDshSessionId })).read();
    },
    async discoverTraceSessions(matcher, options) {
        const home = dshHome();
        const { sessions } = await discoverDshConversations(matcher, {
            sessionId: options?.sessionId, activeSessionId: options?.activeDshSessionId, trace: true
        });
        return sessions.map(({ info, header }) => fileTraceHandle(home, { source: 'dsh', info, session: header }));
    }
};
