import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBridgeScript, normalizeLocalOrigin } from './proxy.js';
import { InstancePool } from './pool.js';

test('normalizeLocalOrigin：仅允许本机回环 origin，拒绝外域与非法地址', () => {
    assert.equal(normalizeLocalOrigin('http://127.0.0.1:4950'), 'http://127.0.0.1:4950');
    assert.equal(normalizeLocalOrigin('http://127.0.0.1:4950/path?x=1'), 'http://127.0.0.1:4950');
    assert.equal(normalizeLocalOrigin('http://localhost:5179'), 'http://localhost:5179');
    assert.equal(normalizeLocalOrigin('http://[::1]:4950'), 'http://[::1]:4950');

    assert.equal(normalizeLocalOrigin('*'), null);
    assert.equal(normalizeLocalOrigin('https://evil.example'), null);
    assert.equal(normalizeLocalOrigin('http://192.168.1.10:4950'), null);
    assert.equal(normalizeLocalOrigin('javascript:alert(1)'), null);
    assert.equal(normalizeLocalOrigin('null'), null);
    assert.equal(normalizeLocalOrigin(''), null);
    assert.equal(normalizeLocalOrigin(undefined), null);
});

test('buildBridgeScript：向父页面 postMessage 必须使用精确主页面 origin，禁止使用通配符 *', () => {
    const script = buildBridgeScript('http://127.0.0.1:4950');
    assert.match(script, /const PARENT_ORIGIN = "http:\/\/127\.0\.0\.1:4950";/);
    assert.match(script, /window\.parent\.postMessage\(\{ __bl: true, slot: SLOT, type, \.\.\.payload \}, PARENT_ORIGIN\)/);
    assert.match(script, /ev\.source !== window\.parent \|\| ev\.origin !== PARENT_ORIGIN/);
    // 绝不包含向 '*' 发送 postMessage
    assert.doesNotMatch(script, /postMessage\([^)]*['"]\*['"]\s*\)/);

    // 非法或外域 origin 必须 fail-closed（PARENT_ORIGIN 为空字符串，不发送消息）
    const rejected = buildBridgeScript('https://evil.example');
    assert.match(rejected, /const PARENT_ORIGIN = "";/);
    assert.doesNotMatch(rejected, /evil\.example/);
    assert.doesNotMatch(rejected, /postMessage\([^)]*['"]\*['"]\s*\)/);
});

test('InstancePool：parentOrigin 仅接受主服务白名单内的本机 origin，阻止预览端口或其他本地端口劫持', () => {
    const pool = new InstancePool();
    pool.configureServerPort(4955, ['http://localhost:5179']);
    assert.equal(pool.getParentOrigin(), 'http://127.0.0.1:4955');

    // 允许同一主服务的 localhost 与显式配置的开发端 origin
    pool.selectParentOrigin('http://localhost:4955');
    assert.equal(pool.getParentOrigin(), 'http://localhost:4955');
    pool.selectParentOrigin('http://localhost:5179');
    assert.equal(pool.getParentOrigin(), 'http://localhost:5179');

    // 拒绝预览端口（如 4411）、任意其他本地端口（3000）及外域
    pool.selectParentOrigin('http://127.0.0.1:4411');
    assert.equal(pool.getParentOrigin(), 'http://localhost:5179');
    pool.selectParentOrigin('http://127.0.0.1:3000');
    assert.equal(pool.getParentOrigin(), 'http://localhost:5179');
    pool.selectParentOrigin('https://evil.example');
    assert.equal(pool.getParentOrigin(), 'http://localhost:5179');
});
