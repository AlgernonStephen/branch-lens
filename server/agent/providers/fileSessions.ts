import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { readLocalTrace } from '../../ai/executionTraceLog.js';
import { conversationFileWithin, unavailableConversation } from '../conversationFiles.js';
import type { ProviderTraceHandle } from './types.js';

export async function detectDirectory(home: string) {
    try {
        if ((await stat(home)).isDirectory()) {
            await access(home, constants.R_OK | constants.X_OK);
            return { detected: true, detectedPath: home };
        }
    } catch (error) {
        if (!unavailableConversation(error)) throw error;
    }
    return { detected: false, detectedPath: null };
}

export function fileTraceHandle(home: string, file: Parameters<typeof readLocalTrace>[0]): ProviderTraceHandle {
    const { info, session, source } = file;
    const current = async () => (await conversationFileWithin(home, info.file))?.version === info.version;
    const handle: ProviderTraceHandle = {
        source, sessionId: session.id, cwd: session.cwd,
        version: JSON.stringify([info.file, info.version, session.cwd]),
        async readTrace(detail) {
            if (await current()) return readLocalTrace(file, detail);
        },
        async refresh(matcher) {
            if (await current() && await matcher(session.cwd)) return handle;
        }
    };
    return handle;
}
