#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

const argv = process.argv.slice(2);
if (argv[0] === '--version') {
    console.log(process.env.FAKE_CODEX_VERSION || 'codex-cli 0.172.0-fake');
    process.exit(0);
}
if (argv[0] !== 'app-server') throw new Error('测试夹具仅支持 app-server');
for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--stdio') continue;
    if (argv[i] !== '-c' || !argv[++i]?.includes('=')) throw new Error('无效的 app-server 参数');
}

// 每次启动服务取一个脚本步骤，续接失败后新进程会取下一步。
let step = {};
const scriptFile = process.env.FAKE_CODEX_SCRIPT_FILE;
if (scriptFile) {
    const steps = JSON.parse(fs.readFileSync(scriptFile, 'utf8'));
    const counter = `${scriptFile}.idx`;
    const index = fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0;
    fs.writeFileSync(counter, String(index + 1));
    step = steps[index] ?? steps.at(-1) ?? {};
}
const logFile = process.env.FAKE_CODEX_LOG_FILE;
if (logFile) fs.mkdirSync(path.dirname(logFile), { recursive: true });
const concurrencyLog = process.env.FAKE_CODEX_CONCURRENCY_LOG;
if (concurrencyLog) fs.appendFileSync(concurrencyLog, `start:${process.pid}:${Date.now()}\n`);
const ignoreInterrupt = process.env.FAKE_CODEX_IGNORE_SIGINT === '1';
if (ignoreInterrupt) process.on('SIGINT', () => {});
if (process.env.FAKE_CODEX_PID_FILE) fs.writeFileSync(process.env.FAKE_CODEX_PID_FILE, String(process.pid));
if (step.stderr) process.stderr.write(`${step.stderr}\n`);

const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const notify = (method, params) => send({ method, params });
let threadId;
const turnId = step.turnId ?? randomUUID();
let interrupted = false;
const serverRequests = new Map();

async function playTurn(cwd) {
    const eventsFile = step.jsonlFile ?? process.env.FAKE_CODEX_JSONL_FILE;
    const events = step.jsonl ?? (eventsFile ? fs.readFileSync(eventsFile, 'utf8').trim().split(/\r?\n/).filter(Boolean) : []);
    const lineDelay = Number(step.lineDelayMs ?? process.env.FAKE_CODEX_LINE_DELAY_MS ?? 0);
    for (const entry of events) {
        const message = typeof entry === 'string' ? JSON.parse(entry) : entry;
        send({ ...message, params: { threadId, turnId, ...message.params } });
        if (message.id !== undefined) await new Promise(resolve => serverRequests.set(message.id, resolve));
        if (lineDelay) await sleep(lineDelay);
    }

    const waitFile = step.waitFile ?? process.env.FAKE_CODEX_WAIT_FILE;
    const deadline = Date.now() + 15000;
    while (waitFile && !fs.existsSync(waitFile) && Date.now() < deadline && !interrupted) await sleep(25);
    const holdMs = Number(step.holdMs ?? process.env.FAKE_CODEX_HOLD_MS ?? 0);
    if (holdMs) await sleep(holdMs);
    if (interrupted) return;

    const file = step.editFile ?? process.env.FAKE_CODEX_EDIT_FILE;
    const edits = step.edits ?? (file ? [{ file, content: step.editContent ?? process.env.FAKE_CODEX_EDIT_CONTENT }] : []);
    for (const edit of edits) {
        const dest = path.join(cwd, edit.file);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, edit.content ?? '// modified by fake-codex\n');
    }
    if (step.orphanPidFile) {
        const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
        fs.writeFileSync(step.orphanPidFile, String(child.pid));
    }
    const exitCode = Number(step.exitCode ?? process.env.FAKE_CODEX_EXIT_CODE ?? 0);
    if (step.exitBeforeComplete || exitCode !== 0) process.exit(exitCode);

    const result = step.resultJson ?? process.env.FAKE_CODEX_RESULT_JSON;
    if (result !== undefined) {
        const text = typeof result === 'string' ? result : JSON.stringify(result);
        notify('item/completed', { threadId, turnId, item: { id: 'result', type: 'agentMessage', phase: 'final_answer', text } });
    }
    if (concurrencyLog) fs.appendFileSync(concurrencyLog, `end:${process.pid}:${Date.now()}\n`);
    const turn = step.turnError ? { id: turnId, status: 'failed', error: { message: step.turnError } } : { id: turnId, status: 'completed' };
    notify('turn/completed', { threadId, turn });
}

createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', line => {
    const message = JSON.parse(line);
    const { id, method, params } = message;
    if (logFile) fs.appendFileSync(logFile, JSON.stringify({ pid: process.pid, cwd: process.cwd(), argv, ...message }) + '\n');
    switch (method) {
        case 'initialize':
            return send({ id, result: { userAgent: 'fake-codex' } });
        case 'initialized':
            return;
        case 'thread/start':
            threadId = step.threadId ?? randomUUID();
            send({ id, result: { thread: { id: threadId } } });
            return notify('thread/started', { thread: { id: threadId } });
        case 'thread/fork':
            if (step.forkError || process.env.FAKE_CODEX_FORK_FAIL === '1') {
                return send({ id, error: { code: -32602, message: step.forkError || 'cannot fork selected session' } });
            }
            threadId = step.forkThreadId ?? step.threadId ?? randomUUID();
            send({ id, result: { thread: { id: threadId } } });
            return notify('thread/started', { thread: { id: threadId } });
        case 'thread/name/set':
        case 'thread/unsubscribe':
            return send({ id, result: {} });
        case 'thread/resume':
            if (step.resumeError) return send({ id, error: { code: -32602, message: step.resumeError } });
            threadId = params.threadId;
            return send({ id, result: { thread: { id: threadId } } });
        case 'turn/start': {
            const turn = { id: turnId, status: 'inProgress' };
            send({ id, result: { turn } });
            notify('turn/started', { threadId, turn });
            void playTurn(params.cwd).catch(error => { console.error(error); process.exit(1); });
            return;
        }
        case 'turn/interrupt':
            send({ id, result: {} });
            if (!ignoreInterrupt) {
                interrupted = true;
                notify('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted' } });
            }
            return;
        case undefined:
            serverRequests.get(id)?.();
            serverRequests.delete(id);
            return;
        default:
            send({ id, error: { code: -32601, message: `未知请求 ${method}` } });
    }
});
