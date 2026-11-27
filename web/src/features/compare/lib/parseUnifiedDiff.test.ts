import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from './parseUnifiedDiff';

describe('parseUnifiedDiff', () => {
  it('空字符串返回空数组', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
    expect(parseUnifiedDiff('   \n')).toEqual([]);
  });

  it('解析多 hunk 补丁并正确生成行号与 Split 对齐行', () => {
    const patch = [
      'diff --git a/server/api.ts b/server/api.ts',
      'index 1111111..2222222 100644',
      '--- a/server/api.ts',
      '+++ b/server/api.ts',
      '@@ -10,5 +10,6 @@ export function handler() {',
      ' const a = 1;',
      '-const old1 = true;',
      '-const old2 = false;',
      '+const next1 = true;',
      '+const next2 = true;',
      '+const extra = 42;',
      ' return a;',
      '@@ -30,2 +31,2 @@ export function tail() {',
      '-return 0;',
      '+return 1;',
      '\\ No newline at end of file',
      '',
    ].join('\n');

    const files = parseUnifiedDiff(patch);
    expect(files).toHaveLength(1);
    expect(files[0].oldPath).toBe('server/api.ts');
    expect(files[0].newPath).toBe('server/api.ts');
    expect(files[0].isBinary).toBe(false);
    expect(files[0].hunks).toHaveLength(2);

    const [h1, h2] = files[0].hunks;
    expect(h1.oldStart).toBe(10);
    expect(h1.newStart).toBe(10);
    expect(h1.lines).toHaveLength(7);

    // Split 行：context(1) + 替换块 max(2 del, 3 add) = 3 + context(1) = 5 行
    expect(h1.splitRows).toHaveLength(5);
    expect(h1.splitRows[0].left?.oldLine).toBe(10);
    expect(h1.splitRows[0].right?.newLine).toBe(10);

    expect(h1.splitRows[1].left?.kind).toBe('del');
    expect(h1.splitRows[1].left?.oldLine).toBe(11);
    expect(h1.splitRows[1].right?.kind).toBe('add');
    expect(h1.splitRows[1].right?.newLine).toBe(11);

    expect(h1.splitRows[2].left?.text).toBe('const old2 = false;');
    expect(h1.splitRows[2].right?.text).toBe('const next2 = true;');

    // 第 3 行新增无左侧对应删除，left 应为 null
    expect(h1.splitRows[3].left).toBeNull();
    expect(h1.splitRows[3].right?.newLine).toBe(13);
    expect(h1.splitRows[3].right?.text).toBe('const extra = 42;');

    expect(h1.splitRows[4].left?.oldLine).toBe(13);
    expect(h1.splitRows[4].right?.newLine).toBe(14);

    // 第二个 hunk 含 meta 行
    expect(h2.lines.map((l) => l.kind)).toEqual(['del', 'add', 'meta']);
    expect(h2.splitRows).toHaveLength(2);
    expect(h2.splitRows[1].left?.kind).toBe('meta');
    expect(h2.splitRows[1].right).toBeNull();
  });

  it('识别二进制文件差异', () => {
    const patch = [
      'diff --git a/assets/logo.png b/assets/logo.png',
      'Binary files a/assets/logo.png and b/assets/logo.png differ',
    ].join('\n');

    const files = parseUnifiedDiff(patch);
    expect(files).toHaveLength(1);
    expect(files[0].isBinary).toBe(true);
    expect(files[0].hunks).toHaveLength(0);
  });
});
