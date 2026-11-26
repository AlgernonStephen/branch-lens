import { describe, expect, it } from 'vitest';
import { buildFrameUrl } from './buildFrameUrl';
import { computeLiveDiffs, type DomItem, type DomSnapshot } from './computeLiveDiffs';

function item(overrides: Partial<DomItem> = {}): DomItem {
  return {
    idx: 0,
    tag: 'BUTTON',
    text: '保存',
    x: 100,
    y: 100,
    w: 80,
    h: 32,
    bg: 'rgb(255, 255, 255)',
    color: 'rgb(0, 0, 0)',
    ...overrides,
  };
}

function snap(items: DomItem[]): DomSnapshot {
  return {
    route: '/',
    isLoginLike: false,
    scrollHeight: 900,
    items,
  };
}

describe('computeLiveDiffs', () => {
  it('任一快照为空或无元素时返回空数组', () => {
    expect(computeLiveDiffs(null, snap([item()]))).toEqual([]);
    expect(computeLiveDiffs(snap([item()]), null)).toEqual([]);
    expect(computeLiveDiffs(null, null)).toEqual([]);
    expect(computeLiveDiffs(snap([]), snap([]))).toEqual([]);
  });

  it('识别新增元素（added）', () => {
    const a = snap([item({ idx: 0, text: '标题', y: 40 })]);
    const b = snap([
      item({ idx: 0, text: '标题', y: 40 }),
      item({ idx: 1, text: '导出报告按钮', x: 300, y: 200 }),
    ]);

    const diffs = computeLiveDiffs(a, b);
    expect(diffs).toEqual([
      {
        id: 1,
        kind: 'added',
        label: '新增「导出报告按钮」',
        idxA: undefined,
        idxB: 1,
        y: 200,
      },
    ]);
  });

  it('识别删除元素（removed）', () => {
    const a = snap([
      item({ idx: 0, text: '标题', y: 40 }),
      item({ idx: 2, text: '旧版入口', x: 400, y: 240 }),
    ]);
    const b = snap([item({ idx: 0, text: '标题', y: 40 })]);

    const diffs = computeLiveDiffs(a, b);
    expect(diffs).toEqual([
      {
        id: 1,
        kind: 'removed',
        label: '移除「旧版入口」',
        idxA: 2,
        y: 240,
      },
    ]);
  });

  it('近邻位置的文本变化识别为 changed 且不重复报 removed', () => {
    const a = snap([item({ idx: 3, text: '立即购买', x: 100, y: 120 })]);
    const b = snap([item({ idx: 5, text: '加入购物车', x: 140, y: 135 })]);

    const diffs = computeLiveDiffs(a, b);
    expect(diffs).toEqual([
      {
        id: 1,
        kind: 'changed',
        label: '「立即购买」→「加入购物车」',
        idxA: 3,
        idxB: 5,
        y: 135,
      },
    ]);
  });

  it('相同文本但背景色或字体颜色变化时识别为 style', () => {
    const a = snap([item({ idx: 1, text: '提交', bg: 'rgb(0, 0, 0)' })]);
    const b = snap([item({ idx: 2, text: '提交', bg: 'rgb(37, 99, 235)' })]);

    const diffs = computeLiveDiffs(a, b);
    expect(diffs).toEqual([
      {
        id: 1,
        kind: 'style',
        label: '样式调整「提交」',
        idxA: 1,
        idxB: 2,
        y: 100,
      },
    ]);
  });

  it('空白字符归一化：连续空格、换行、首尾空白视为同一文案，不误报差异', () => {
    const a = snap([item({ idx: 0, tag: 'DIV', text: '  枝镜   BranchLens\n工作台  ' })]);
    const b = snap([item({ idx: 0, tag: 'DIV', text: '枝镜 BranchLens 工作台' })]);

    expect(computeLiveDiffs(a, b)).toEqual([]);
  });

  it('按 y 排序、同类纵向间距 < 22px 去重且最多返回 16 项', () => {
    const bItems: DomItem[] = [];
    // 同一 y 附近两条 added 应去重为 1 条
    bItems.push(item({ idx: 100, text: '顶部A', y: 10 }));
    bItems.push(item({ idx: 101, text: '顶部B', y: 20 }));
    // 再加 20 条间隔 >= 30px 的 added，验证上限为 16
    for (let i = 0; i < 20; i++) {
      bItems.push(item({ idx: i, text: `项目-${i}`, y: 100 + i * 30 }));
    }

    const diffs = computeLiveDiffs(snap([]), snap(bItems));
    expect(diffs).toHaveLength(16);
    expect(diffs[0].label).toBe('新增「顶部A」');
    expect(diffs[1].label).toBe('新增「项目-0」');
    expect(diffs[15].id).toBe(16);
  });
});

describe('buildFrameUrl', () => {
  it('无 previewUrl 时返回 null；有 previewUrl 时规范化路由与查询参数', () => {
    expect(buildFrameUrl(null, '/', 0, 'a')).toBeNull();
    expect(buildFrameUrl('http://127.0.0.1:4411', 'dashboard?tab=1', 0, 'a')).toBe(
      'http://127.0.0.1:4411/dashboard?tab=1&_bl_slot=a',
    );
    expect(buildFrameUrl('http://127.0.0.1:4411', '/settings', 3, 'b')).toBe(
      'http://127.0.0.1:4411/settings?_bl_slot=b&_bl=3',
    );
  });
});
