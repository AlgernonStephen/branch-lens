import assert from 'node:assert/strict';
import { readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { repoHash, resolveRefToSha } from '../git/tree.js';
import { reportFixture, testEnv } from '../test/reportFixture.js';
import {
    deleteBranchReport, getStoredBranchReport, listResolvedBranchReports, listStoredBranchReports, parseBranchReportMarkdown,
    resolveBranchReport, saveBranchReport
} from './branchReportStore.js';

test('不可变提交的仓库说明复用 ls-tree 结果，工作区和新提交独立读取', async t => {
    const f = await reportFixture(t);
    const name = '.branch-lens/branch-report.md';
    await f.write(name, '# 初始说明\n');
    const sha = await f.commit('添加说明');
    const trace = path.join(f.dir, 'git-trace.jsonl');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);
    assert.equal((await resolveBranchReport(f.repo, 'main', sha))?.headline, '初始说明');
    assert.equal((await resolveBranchReport(f.repo, 'main', sha))?.headline, '初始说明');
    assert.equal((await readFile(trace, 'utf8')).match(/"event":"start"[^\n]*"ls-tree"/g)?.length, 1);
    await f.write(name, '# 当前工作区\n');
    assert.equal((await resolveBranchReport(f.repo, '__working__'))?.headline, '当前工作区');
    await f.write(name, '# 更新说明\n');
    assert.equal((await resolveBranchReport(f.repo, '__working__'))?.headline, '更新说明');
    const next = await f.commit('更新说明');
    assert.equal((await resolveBranchReport(f.repo, 'main', next))?.headline, '更新说明');
    assert.equal((await resolveBranchReport(f.repo, 'main', sha))?.headline, '初始说明');
    assert.equal((await readFile(trace, 'utf8')).match(/"event":"start"[^\n]*"ls-tree"/g)?.length, 2);
});

test('Frontmatter 标量、两种列表和中英文章节，保留包括行尾在内的原文', () => {
    const markdown = [
        '---', 'agent: "开发助手"', 'headline: 分支说明', 'headSha: 1234567', 'baseRef: main', 'baseSha: abcdef0',
        'tags: [体验, "分支管理"]', 'affectedRoutes:', '  - /repo', '  - /settings', '---', '# 文档标题',
        '## Overview', '支持分支说明。', '', '第二段仍是概述。', '## 核心变化', '- **新增说明**：展示开发者原文',
        '## Contract', '- 增加可选来源字段', '## 风险', '- 注意历史缓存', '## Attention', '1. 核对来源名称', ''
    ].join('\r\n');
    const r = parseBranchReportMarkdown(markdown);
    assert.equal(r.markdown, markdown);
    assert.deepEqual([r.headline, r.agentName, r.headSha, r.baseRef, r.baseSha], ['分支说明', '开发助手', '1234567', 'main', 'abcdef0']);
    assert.deepEqual(r.tags, ['体验', '分支管理']);
    assert.deepEqual(r.affectedRoutes, ['/repo', '/settings']);
    assert.match(r.overview, /第二段/);
    assert.equal(r.plainChanges[0].title, '新增说明');
    assert.equal(r.plainChanges[0].whatChanged, '展示开发者原文');
    assert.deepEqual([r.contractChanges, r.risks, r.attentionPoints], [['增加可选来源字段'], ['注意历史缓存'], ['核对来源名称']]);
    assert.equal(parseBranchReportMarkdown('首段业务说明。还有第二句。').headline, '首段业务说明。');
    assert.equal(parseBranchReportMarkdown('# 只有标题').overview, '只有标题');
    assert.equal(parseBranchReportMarkdown('## Changes\n- 新增入口').headline, '新增入口');
});

test('结构化说明的私有原子存储、同名清洗结果隔离、列表和删除', async t => {
    const f = await reportFixture(t);
    const ref = 'feature/report';
    await f.run('branch', ref);
    await f.run('branch', 'feature_report');
    const plain = { title: '保存搜索', category: '功能新增', whatChanged: '支持保存条件', userImpact: '再次查询可直接使用', relatedFiles: ['src/index.ts'] };
    const report = await saveBranchReport(f.repo, {
        ref, baseRef: 'main', source: 'mcp', plainChanges: [plain], attentionPoints: ['验证二次查询']
    });
    assert.equal(report.headSha, f.base);
    assert.equal(report.baseSha, f.base);
    assert.equal(report.headline, plain.title);
    assert.equal(report.overview, plain.title);
    for (const s of ['# 保存搜索', '## 业务变化', plain.userImpact, 'src/index.ts', '验证二次查询']) assert.ok(report.markdown.includes(s));
    const dir = path.join(f.home, 'branch-reports', repoHash(f.repo));
    const [file] = await readdir(dir);
    assert.match(file, /^feature_report_[a-f0-9]{8}\.json$/);
    assert.equal((await stat(path.join(dir, file))).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(path.join(dir, file), 'utf8')), report);
    await saveBranchReport(f.repo, { ref: 'feature_report', headline: '另一份说明' });
    assert.equal((await listStoredBranchReports(f.repo)).length, 2);
    await deleteBranchReport(f.repo, 'feature_report');
    assert.equal(await getStoredBranchReport(f.repo, 'feature_report'), null);
    assert.deepEqual(await listStoredBranchReports(f.repo), [report]);
    assert.equal(await f.run('status', '--porcelain'), '');
    for (const ref of ['', '../main', '/tmp', 'a..b', 'a\n', '-q', 'a\0b', 'a/\x7f']) {
        await assert.rejects(saveBranchReport(f.repo, { ref, headline: '测试' }), { status: 400 });
        await assert.rejects(resolveBranchReport(f.repo, ref), { status: 400 });
        await assert.rejects(deleteBranchReport(f.repo, ref), { status: 400 });
    }
    await assert.rejects(saveBranchReport(f.repo, { ref, markdown: ' ' }), { status: 400 });
    await assert.rejects(saveBranchReport(f.repo, { ref, headline: '错误来源', source: 'unknown' }), { status: 400 });
});

test('git show 读取三个兼容路径，提交分支与工作区互不干扰', async t => {
    const f = await reportFixture(t);
    for (const [ref, file] of [
        ['feature/shared', '.branch-lens/branch-report.md'],
        ['feature/safe', '.branch-lens/reports/feature_safe.md'],
        ['feature/nested', '.branch-lens/reports/feature/nested.md']
    ]) {
        await f.run('switch', '-qc', ref, 'main');
        const markdown = '# 已提交 ' + ref + '\n\n原始段落。  \n\n';
        await f.write(file, markdown);
        const sha = await f.commit(ref);
        await f.run('switch', '-q', 'main');
        await f.write(file, '# 工作区中的同名文件\n');
        const before = await f.run('status', '--porcelain');
        const r = await resolveBranchReport(f.repo, ref);
        assert.equal(r?.markdown, markdown);
        assert.deepEqual([r?.source, r?.headSha, r?.stale, r?.currentHeadSha], ['repo-file', sha, false, sha]);
        assert.equal(await f.run('branch', '--show-current'), 'main');
        assert.equal(await f.run('status', '--porcelain'), before);
        await rm(path.join(f.repo, file));
    }
});

test('报告最后改动提交作为 SHA，双通道先比较鲜度再比较时间', async t => {
    const f = await reportFixture(t);
    await f.write('.branch-lens/branch-report.md', '# 仓库报告\n');
    const first = await f.commit('提交分支说明');
    const save = (headSha: string) => saveBranchReport(f.repo, { ref: 'main', headSha, headline: '本地报告' });
    await save(f.base);
    assert.equal((await resolveBranchReport(f.repo, 'main'))?.source, 'repo-file');
    await f.write('src/index.ts', 'export const count = 2;\n');
    const next = await f.commit('仅更新业务代码');
    await deleteBranchReport(f.repo, 'main');
    const stale = await resolveBranchReport(f.repo, 'main');
    assert.deepEqual([stale?.stale, stale?.headSha, stale?.currentHeadSha], [true, first, next]);
    await save(next.slice(0, 7));
    const fresh = await resolveBranchReport(f.repo, 'main');
    assert.deepEqual([fresh?.stale, fresh?.source], [false, 'cli']);
    assert.deepEqual(await listResolvedBranchReports(f.repo, [{ ref: 'main', sha: next }]), [fresh]);
    const dir = path.join(f.home, 'branch-reports', repoHash(f.repo));
    const [name] = await readdir(dir);
    const file = path.join(dir, name);
    await assert.rejects(save(next.slice(0, 6)), { status: 400, message: /headSha.*十六进制/ });
    // 旧版本已落盘的短 SHA 仍按原来的鲜度规则读取。
    await writeFile(file, JSON.stringify({ ...fresh, headSha: next.slice(0, 6) }));
    assert.equal((await resolveBranchReport(f.repo, 'main'))?.stale, true);
    await f.write('.branch-lens/branch-report.md', '---\nheadSha: ' + next + '\n---\n# 仓库更新版\n');
    await f.commit('更新仓库报告');
    const latest = await resolveRefToSha(f.repo, 'main');
    const local = { ...await save(latest), headSha: latest.slice(0, 6) };
    await writeFile(file, JSON.stringify(local));
    assert.equal((await resolveBranchReport(f.repo, 'main'))?.id, local.id);
    await writeFile(file, JSON.stringify({ ...local, createdAt: '2001-01-01T00:00:00Z' }));
    assert.equal((await resolveBranchReport(f.repo, 'main'))?.source, 'repo-file');
});

test('BL-QA-14 公共存储校验两个 SHA 字段，拦截被合法显式字段覆盖的无效 frontmatter', async t => {
    const f = await reportFixture(t);
    const initial = await saveBranchReport(f.repo, {
        ref: 'main', headline: '合法报告', headSha: f.base.slice(0, 7), baseSha: f.base.toUpperCase()
    });
    assert.deepEqual([initial.headSha, initial.baseSha], [f.base.slice(0, 7), f.base.toUpperCase()]);
    for (const field of ['headSha', 'baseSha']) {
        for (const value of ['not-a-valid-sha!!!', 'abcdef', 'f'.repeat(41), ' ']) {
            await assert.rejects(saveBranchReport(f.repo, { ref: 'main', headline: '无效报告', [field]: value }),
                { status: 400, message: new RegExp(field + '.*十六进制') });
        }
        await assert.rejects(saveBranchReport(f.repo, {
            ref: 'main', [field]: f.base, markdown: `---\n${field}: INVALID_SHA_$$$\n---\n# 无效报告`
        }), { status: 400, message: new RegExp(field + '.*十六进制') });
    }
    assert.deepEqual(await getStoredBranchReport(f.repo, 'main'), initial);
});

test('工作区未跟踪和已修改报告使用工作区指纹，拒绝外部符号链接和工作区 SHA 前缀', async t => {
    const f = await reportFixture(t);
    const file = '.branch-lens/branch-report.md', ref = '__working__';
    await f.write('.gitignore', '.branch-lens/\n');
    await f.write(file, '# 新报告\n');
    const untracked = await resolveBranchReport(f.repo, ref);
    assert.equal(untracked?.stale, false);
    assert.equal(untracked?.headSha, await resolveRefToSha(f.repo, ref));
    await f.run('add', '-f', file);
    await f.commit('加入报告');
    await f.write(file, '# 修订报告\n');
    const modified = await resolveBranchReport(f.repo, ref);
    assert.equal(modified?.stale, false);
    assert.notEqual(modified?.headSha, untracked?.headSha);
    await rm(path.join(f.repo, file));
    const outside = path.join(f.dir, 'private.md');
    await writeFile(outside, '# 外部私有文件\n');
    await symlink(outside, path.join(f.repo, file));
    assert.equal(await resolveBranchReport(f.repo, ref), null);
    const sha = await resolveRefToSha(f.repo, ref);
    await assert.rejects(saveBranchReport(f.repo, { ref, headSha: sha.slice(0, 12), headline: '旧工作区' }),
        { status: 400, message: /headSha.*十六进制/ });
    const report = await saveBranchReport(f.repo, { ref, headline: '工作区' });
    assert.equal(report.headSha, sha);
    const dir = path.join(f.home, 'branch-reports', repoHash(f.repo));
    const [name] = await readdir(dir);
    await writeFile(path.join(dir, name), JSON.stringify({ ...report, headSha: sha.slice(0, 12) }));
    assert.equal((await resolveBranchReport(f.repo, ref))?.stale, true);
});
