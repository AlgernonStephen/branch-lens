#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);

if (argv.includes('--version')) {
    console.log(process.env.FAKE_CODEX_VERSION || 'codex-cli 0.165.0-fake');
    process.exit(0);
}

let worktreeDir = process.cwd();
let outputPath = '';
let schemaPath = '';
let model = '';
let sandbox = '';
const images = [];
let prompt = '';

for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === 'exec' || token === '--json')
        continue;
    if (token === '-C') {
        worktreeDir = argv[++i] || worktreeDir;
    }
    else if (token === '-o') {
        outputPath = argv[++i] || '';
    }
    else if (token === '--output-schema') {
        schemaPath = argv[++i] || '';
    }
    else if (token === '-m') {
        model = argv[++i] || '';
    }
    else if (token === '-s') {
        sandbox = argv[++i] || '';
    }
    else if (token === '-i') {
        images.push(argv[++i] || '');
    }
    else {
        prompt = token;
    }
}

const logFile = process.env.FAKE_CODEX_LOG_FILE;
if (logFile) {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(
        logFile,
        JSON.stringify({
            pid: process.pid,
            argv,
            worktreeDir,
            outputPath,
            schemaPath,
            model,
            sandbox,
            images,
            prompt
        }) + '\n'
    );
}

const concurrencyLog = process.env.FAKE_CODEX_CONCURRENCY_LOG;
if (concurrencyLog) {
    fs.appendFileSync(concurrencyLog, `start:${process.pid}:${Date.now()}\n`);
}

if (process.env.FAKE_CODEX_IGNORE_SIGINT === '1') {
    process.on('SIGINT', () => {});
}

const pidFile = process.env.FAKE_CODEX_PID_FILE;
if (pidFile) {
    fs.writeFileSync(pidFile, String(process.pid));
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function main() {
    const jsonlFile = process.env.FAKE_CODEX_JSONL_FILE;
    const lineDelay = Number(process.env.FAKE_CODEX_LINE_DELAY_MS || '0');
    if (jsonlFile && fs.existsSync(jsonlFile)) {
        const lines = fs.readFileSync(jsonlFile, 'utf8').split(/\r?\n/).filter(Boolean);
        for (const line of lines) {
            process.stdout.write(`${line}\n`);
            if (lineDelay > 0)
                await sleep(lineDelay);
        }
    }

    const waitGateFile = process.env.FAKE_CODEX_WAIT_FILE;
    if (waitGateFile) {
        const maxWait = Date.now() + 15000;
        while (!fs.existsSync(waitGateFile) && Date.now() < maxWait) {
            await sleep(25);
        }
    }

    const holdMs = Number(process.env.FAKE_CODEX_HOLD_MS || '0');
    if (holdMs > 0) {
        await sleep(holdMs);
    }

    const editRel = process.env.FAKE_CODEX_EDIT_FILE;
    if (editRel) {
        const dest = path.join(worktreeDir, editRel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, process.env.FAKE_CODEX_EDIT_CONTENT || '// modified by fake-codex\n');
    }

    const resultJson = process.env.FAKE_CODEX_RESULT_JSON;
    if (outputPath && resultJson) {
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, resultJson);
    }

    if (concurrencyLog) {
        fs.appendFileSync(concurrencyLog, `end:${process.pid}:${Date.now()}\n`);
    }

    const exitCode = Number(process.env.FAKE_CODEX_EXIT_CODE || '0');
    process.exit(exitCode);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
