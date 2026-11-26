#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);

if (argv.includes('--version')) {
    console.log(process.env.FAKE_CODEX_VERSION || 'codex-cli 0.165.0-fake');
    process.exit(0);
}

let isResume = false;
let worktreeDir = process.cwd();
let outputPath = '';
let schemaPath = '';
let model = '';
let sandbox = '';
const configOverrides = [];
const images = [];
const positionals = [];

for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === 'exec' || token === '--json' || token === '--ephemeral')
        continue;
    if (token === 'resume') {
        isResume = true;
        continue;
    }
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
    else if (token === '-c') {
        const kv = argv[++i] || '';
        configOverrides.push(kv);
        const m = kv.match(/^sandbox_mode="?([^"]+)"?$/);
        if (m) {
            sandbox = m[1];
        }
    }
    else if (token === '-i') {
        images.push(argv[++i] || '');
    }
    else {
        positionals.push(token);
    }
}

let resumeSessionId = '';
let prompt = '';
if (isResume) {
    resumeSessionId = positionals[0] || '';
    prompt = positionals.slice(1).join(' ');
}
else {
    prompt = positionals.join(' ');
}

// 可选脚本化多轮回放：按调用序号依次取配置项
let stepCfg = null;
const scriptFile = process.env.FAKE_CODEX_SCRIPT_FILE;
if (scriptFile && fs.existsSync(scriptFile)) {
    const steps = JSON.parse(fs.readFileSync(scriptFile, 'utf8'));
    const counterFile = `${scriptFile}.idx`;
    let idx = 0;
    try {
        idx = Number(fs.readFileSync(counterFile, 'utf8').trim()) || 0;
    }
    catch {
    }
    fs.writeFileSync(counterFile, String(idx + 1));
    stepCfg = Array.isArray(steps) ? (steps[idx] ?? steps[steps.length - 1] ?? null) : null;
}

const logFile = process.env.FAKE_CODEX_LOG_FILE;
if (logFile) {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(
        logFile,
        JSON.stringify({
            pid: process.pid,
            cwd: process.cwd(),
            isResume,
            resumeSessionId,
            argv,
            worktreeDir,
            outputPath,
            schemaPath,
            model,
            sandbox,
            configOverrides,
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
    if (stepCfg?.stderr) {
        process.stderr.write(`${stepCfg.stderr}\n`);
    }

    const jsonlLines = Array.isArray(stepCfg?.jsonl)
        ? stepCfg.jsonl
        : null;
    const jsonlFile = stepCfg?.jsonlFile ?? process.env.FAKE_CODEX_JSONL_FILE;
    const lineDelay = Number(stepCfg?.lineDelayMs ?? process.env.FAKE_CODEX_LINE_DELAY_MS ?? '0');

    if (jsonlLines) {
        for (const item of jsonlLines) {
            const line = typeof item === 'string' ? item : JSON.stringify(item);
            process.stdout.write(`${line}\n`);
            if (lineDelay > 0)
                await sleep(lineDelay);
        }
    }
    else if (jsonlFile && fs.existsSync(jsonlFile)) {
        const lines = fs.readFileSync(jsonlFile, 'utf8').split(/\r?\n/).filter(Boolean);
        for (const line of lines) {
            process.stdout.write(`${line}\n`);
            if (lineDelay > 0)
                await sleep(lineDelay);
        }
    }

    const waitGateFile = stepCfg?.waitFile ?? process.env.FAKE_CODEX_WAIT_FILE;
    if (waitGateFile) {
        const maxWait = Date.now() + 15000;
        while (!fs.existsSync(waitGateFile) && Date.now() < maxWait) {
            await sleep(25);
        }
    }

    const holdMs = Number(stepCfg?.holdMs ?? process.env.FAKE_CODEX_HOLD_MS ?? '0');
    if (holdMs > 0) {
        await sleep(holdMs);
    }

    const edits = Array.isArray(stepCfg?.edits)
        ? stepCfg.edits
        : (stepCfg?.editFile
            ? [{ file: stepCfg.editFile, content: stepCfg.editContent }]
            : (process.env.FAKE_CODEX_EDIT_FILE
                ? [{ file: process.env.FAKE_CODEX_EDIT_FILE, content: process.env.FAKE_CODEX_EDIT_CONTENT }]
                : []));

    for (const edit of edits) {
        const dest = path.join(worktreeDir, edit.file);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, edit.content ?? '// modified by fake-codex\n');
    }

    const resultJson = stepCfg?.resultJson !== undefined
        ? (typeof stepCfg.resultJson === 'string' ? stepCfg.resultJson : JSON.stringify(stepCfg.resultJson))
        : process.env.FAKE_CODEX_RESULT_JSON;

    if (outputPath && resultJson) {
        fs.mkdirSync(path.dirname(outputPath), { recursive: true });
        fs.writeFileSync(outputPath, resultJson);
    }

    if (concurrencyLog) {
        fs.appendFileSync(concurrencyLog, `end:${process.pid}:${Date.now()}\n`);
    }

    const exitCode = Number(stepCfg?.exitCode ?? process.env.FAKE_CODEX_EXIT_CODE ?? '0');
    process.exit(exitCode);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
