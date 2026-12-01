import { describe, expect, it } from 'vitest';
import {
  hasPartialDiffExplainContent,
  hasPartialSpotlightContent,
  parsePartialDiffExplain,
  parsePartialSpotlightExplain,
} from './partialJsonExplain';

describe('REQ-042 partialJsonExplain 增量 JSON 字段提取器', () => {
  it('parsePartialSpotlightExplain 逐块提取未闭合字符串、中文、转义符与数组项', () => {
    expect(parsePartialSpotlightExplain('')).toEqual({});
    expect(parsePartialSpotlightExplain('```json\n')).toEqual({});

    // 1. 仅到达 title 片段（未闭合引号）
    const step1 = parsePartialSpotlightExplain('{"title":"主标题\\"升级');
    expect(step1).toEqual({ title: '主标题"升级' });
    expect(hasPartialSpotlightContent(step1)).toBe(true);

    // 2. 包含 \n、\uXXXX 与末尾截断的半个转义序列（不能泄露出原始 \u4e）
    const step2 = parsePartialSpotlightExplain(
      '{"title":"主标题","summary":"第一行\\n第二行\\u4e2d\\u6587\\u4e',
    );
    expect(step2).toEqual({
      title: '主标题',
      summary: '第一行\n第二行中文',
    });

    // 3. 到达 differences 未闭合数组项与 before/after
    const step3 = parsePartialSpotlightExplain(
      '```json\n{"title":"按钮配色改版","summary":"主按钮从蓝色切为深林绿","beforeSummary":"原版为蓝色矩形按钮","afterSummary":"对比版为深绿胶囊按钮","differences":["背景色从蓝色改为深绿","圆角从 6px 提升至 999px（胶囊',
    );
    expect(step3).toEqual({
      title: '按钮配色改版',
      summary: '主按钮从蓝色切为深林绿',
      beforeSummary: '原版为蓝色矩形按钮',
      afterSummary: '对比版为深绿胶囊按钮',
      differences: ['背景色从蓝色改为深绿', '圆角从 6px 提升至 999px（胶囊'],
    });

    // 4. 忽略未闭合的 key 与末尾悬空反斜杠
    const step4 = parsePartialSpotlightExplain('{"title":"标题\\');
    expect(step4).toEqual({ title: '标题' });
    const step5 = parsePartialSpotlightExplain('{"title":"标题","imp');
    expect(step5).toEqual({ title: '标题' });
  });

  it('parsePartialDiffExplain 同时支持嵌套 plainSummary 结构、顶层结构、files 与纯文本回退', () => {
    // 1. 真实服务端流式 JSON：先出 overview / contractChanges / risks / files，再出 plainSummary
    const midStream =
      '{"overview":"引入分页查询并优化卡片标题","contractChanges":["GET /api/orders 新增 limit 参数"],"risks":["旧脚本需适配游标"],"files":[{"path":"server/orders.ts","summary":"全量查询改为默认 50 条分页","beforeLogic":"调用 queryAll()","afterLogic":"调用 queryPaged(50)"}],"plainSummary":{"headline":"订单列表现在每次只加载 50 条","highlights":[{"title":"订单分页加载","category":"性能与稳定性","whatChanged":"原来一次查全表，现在每页 50 条","userImpact":"大数据量页面不再卡顿"}],"attentionPoints":["打开订单页测试翻页';

    const parsed = parsePartialDiffExplain(midStream);
    expect(parsed.overview).toBe('引入分页查询并优化卡片标题');
    expect(parsed.contractChanges).toEqual(['GET /api/orders 新增 limit 参数']);
    expect(parsed.risks).toEqual(['旧脚本需适配游标']);
    expect(parsed.files).toEqual([
      {
        path: 'server/orders.ts',
        summary: '全量查询改为默认 50 条分页',
        beforeLogic: '调用 queryAll()',
        afterLogic: '调用 queryPaged(50)',
      },
    ]);
    expect(parsed.headline).toBe('订单列表现在每次只加载 50 条');
    expect(parsed.highlights).toEqual([
      {
        title: '订单分页加载',
        category: '性能与稳定性',
        whatChanged: '原来一次查全表，现在每页 50 条',
        userImpact: '大数据量页面不再卡顿',
      },
    ]);
    expect(parsed.attentionPoints).toEqual(['打开订单页测试翻页']);
    expect(hasPartialDiffExplainContent(parsed)).toBe(true);

    // 2. 兼容顶层 headline / why 字段
    const flatParsed = parsePartialDiffExplain(
      '{"headline":"修复支付回调重试","files":[{"path":"pay.ts","summary":"增加幂等键","why":"防止重复扣款',
    );
    expect(flatParsed.headline).toBe('修复支付回调重试');
    expect(flatParsed.files).toEqual([
      { path: 'pay.ts', summary: '增加幂等键', why: '防止重复扣款' },
    ]);

    // 3. 兼容 Codex 非 JSON 纯文本流
    const plainText = parsePartialDiffExplain('本次提交为订单模块增加了分页保护。');
    expect(plainText).toEqual({ overview: '本次提交为订单模块增加了分页保护。' });
  });
});
