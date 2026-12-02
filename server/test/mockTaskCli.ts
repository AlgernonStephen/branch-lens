import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface MockCliCall {
    args: string[];
    cwd: string;
}

export const mockCliVersion = '1.2.3-mock';

export async function mockTaskCli(dir: string, name: string, program: string) {
    const binary = path.join(dir, name);
    const log = binary + '.jsonl';
    await writeFile(binary, `#!/usr/bin/env node
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--version') {
    console.log(${JSON.stringify(mockCliVersion)});
    process.exit(0);
}
const cwd = process.cwd();
const flag = name => args.indexOf(name) < 0 ? undefined : args[args.indexOf(name) + 1];
const send = event => console.log(JSON.stringify(event));
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, cwd }) + '\\n');
${program}
`, { mode: 0o755 });
    return {
        binary,
        async calls(): Promise<MockCliCall[]> {
            const text = await readFile(log, 'utf8').catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return '';
                throw error;
            });
            return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
        }
    };
}
