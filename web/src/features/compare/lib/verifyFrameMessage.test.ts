import { describe, expect, it } from 'vitest';
import {
  extractFrameOrigin,
  parseSpotlightClickMessage,
  parseSpotlightHoverMessage,
  verifyFrameMessage,
  type FrameSlotMap,
} from './verifyFrameMessage';

function makeSlotTarget(win: object | null, previewUrl: string | null) {
  return {
    iframeRef: {
      current: win ? ({ contentWindow: win } as unknown as HTMLIFrameElement) : null,
    },
    previewUrl,
  };
}

function makeMessageEvent(opts: {
  source: unknown;
  origin: string;
  data: unknown;
}): MessageEvent {
  return {
    source: opts.source,
    origin: opts.origin,
    data: opts.data,
  } as unknown as MessageEvent;
}

describe('verifyFrameMessage / extractFrameOrigin', () => {
  const winA = { id: 'win-a' };
  const winB = { id: 'win-b' };
  const otherWin = { id: 'win-evil' };

  const slots: FrameSlotMap = {
    a: makeSlotTarget(winA, 'http://127.0.0.1:4411/dashboard?_bl_slot=a'),
    b: makeSlotTarget(winB, 'http://127.0.0.1:4412/dashboard?_bl_slot=b'),
  };

  it('正常消息：source 与对应 slot 的 iframe.contentWindow 匹配且 origin 匹配时通过校验', () => {
    const evA = makeMessageEvent({
      source: winA,
      origin: 'http://127.0.0.1:4411',
      data: { __bl: true, slot: 'a', type: 'bl:scroll', x: 0, y: 120 },
    });
    const resA = verifyFrameMessage(evA, slots);
    expect(resA).not.toBeNull();
    expect(resA?.slot).toBe('a');
    expect(resA?.origin).toBe('http://127.0.0.1:4411');
    expect(resA?.data.type).toBe('bl:scroll');

    // slot 字段为空字符串时（如子页面内跳转丢失 _bl_slot 参数），仅凭 source + origin 仍能准确归属到 slot b
    const evB = makeMessageEvent({
      source: winB,
      origin: 'http://127.0.0.1:4412',
      data: { __bl: true, slot: '', type: 'bl:route', route: '/settings' },
    });
    const resB = verifyFrameMessage(evB, slots);
    expect(resB).not.toBeNull();
    expect(resB?.slot).toBe('b');
    expect(resB?.origin).toBe('http://127.0.0.1:4412');
  });

  it('伪造来源：其他 window 或 null 作为 source 时即使 data.slot 与 origin 都伪造匹配也直接丢弃', () => {
    const evOther = makeMessageEvent({
      source: otherWin,
      origin: 'http://127.0.0.1:4411',
      data: { __bl: true, slot: 'a', type: 'bl:storage', localStorage: { token: 'hack' } },
    });
    expect(verifyFrameMessage(evOther, slots)).toBeNull();

    const evNull = makeMessageEvent({
      source: null,
      origin: 'http://127.0.0.1:4411',
      data: { __bl: true, slot: 'a', type: 'bl:dom-snapshot', items: [] },
    });
    expect(verifyFrameMessage(evNull, slots)).toBeNull();
  });

  it('source 与声明的 slot 不一致时直接丢弃（不能信任消息内的 slot 字段）', () => {
    // B 侧 iframe 谎称自己是 slot a
    const evBClaimsA = makeMessageEvent({
      source: winB,
      origin: 'http://127.0.0.1:4412',
      data: { __bl: true, slot: 'a', type: 'bl:scroll', x: 0, y: 100 },
    });
    expect(verifyFrameMessage(evBClaimsA, slots)).toBeNull();

    // A 侧 iframe 谎称自己是 slot b
    const evAClaimsB = makeMessageEvent({
      source: winA,
      origin: 'http://127.0.0.1:4411',
      data: { __bl: true, slot: 'b', type: 'bl:dom-snapshot', items: [] },
    });
    expect(verifyFrameMessage(evAClaimsB, slots)).toBeNull();

    // 非法 slot 值
    const evInvalidSlot = makeMessageEvent({
      source: winA,
      origin: 'http://127.0.0.1:4411',
      data: { __bl: true, slot: 'evil', type: 'bl:route', route: '/' },
    });
    expect(verifyFrameMessage(evInvalidSlot, slots)).toBeNull();
  });

  it('origin 不匹配或预览地址无效时直接丢弃', () => {
    // 端口不匹配（如 B 侧端口伪冒 A 侧，或其他本地端口）
    expect(
      verifyFrameMessage(
        makeMessageEvent({
          source: winA,
          origin: 'http://127.0.0.1:4412',
          data: { __bl: true, slot: 'a', type: 'bl:scroll', x: 0, y: 50 },
        }),
        slots,
      ),
    ).toBeNull();

    // 外部域或 null origin
    expect(
      verifyFrameMessage(
        makeMessageEvent({
          source: winA,
          origin: 'https://evil.example',
          data: { __bl: true, slot: 'a', type: 'bl:storage', localStorage: { k: 'v' } },
        }),
        slots,
      ),
    ).toBeNull();

    expect(
      verifyFrameMessage(
        makeMessageEvent({
          source: winA,
          origin: 'null',
          data: { __bl: true, slot: 'a', type: 'bl:scroll', x: 0, y: 50 },
        }),
        slots,
      ),
    ).toBeNull();

    // previewUrl 缺失或非法协议
    expect(extractFrameOrigin(null)).toBeNull();
    expect(extractFrameOrigin('javascript:alert(1)')).toBeNull();
    expect(
      verifyFrameMessage(
        makeMessageEvent({
          source: winA,
          origin: 'http://127.0.0.1:4411',
          data: { __bl: true, slot: 'a', type: 'bl:scroll', x: 0, y: 50 },
        }),
        { a: makeSlotTarget(winA, null) },
      ),
    ).toBeNull();
  });

  it('非 BranchLens 协议消息或双 slot 共享同一 contentWindow 时直接丢弃', () => {
    expect(
      verifyFrameMessage(
        makeMessageEvent({
          source: winA,
          origin: 'http://127.0.0.1:4411',
          data: { type: 'bl:scroll', slot: 'a' },
        }),
        slots,
      ),
    ).toBeNull();

    expect(
      verifyFrameMessage(
        makeMessageEvent({
          source: winA,
          origin: 'http://127.0.0.1:4411',
          data: { __bl: true, slot: 'a', type: 'bl:scroll' },
        }),
        {
          a: makeSlotTarget(winA, 'http://127.0.0.1:4411'),
          b: makeSlotTarget(winA, 'http://127.0.0.1:4412'),
        },
      ),
    ).toBeNull();
  });

  it('M3-BF 新增的 bl:pick:* 消息同样强制执行 source/origin/slot 校验', () => {
    const okPick = verifyFrameMessage(
      makeMessageEvent({
        source: winB,
        origin: 'http://127.0.0.1:4412',
        data: { __bl: true, slot: 'b', type: 'bl:pick:selected', element: { selector: '#cta' } },
      }),
      slots,
    );
    expect(okPick?.slot).toBe('b');
    expect(okPick?.data.type).toBe('bl:pick:selected');

    const badOriginPick = verifyFrameMessage(
      makeMessageEvent({
        source: winB,
        origin: 'https://evil.example',
        data: { __bl: true, slot: 'b', type: 'bl:pick:selected', element: { selector: '#cta' } },
      }),
      slots,
    );
    expect(badOriginPick).toBeNull();

    const mismatchedSlotCancel = verifyFrameMessage(
      makeMessageEvent({
        source: winA,
        origin: 'http://127.0.0.1:4411',
        data: { __bl: true, slot: 'b', type: 'bl:pick:cancelled', reason: 'escape' },
      }),
      slots,
    );
    expect(mismatchedSlotCancel).toBeNull();
  });

  it('REQ-035：bl:spotlight-hover 与 bl:spotlight-click 消息经同源校验且严格校验负载结构', () => {
    const okHover = verifyFrameMessage(
      makeMessageEvent({
        source: winA,
        origin: 'http://127.0.0.1:4411',
        data: { __bl: true, slot: 'a', type: 'bl:spotlight-hover', id: 2 },
      }),
      slots,
    );
    expect(okHover?.slot).toBe('a');
    expect(parseSpotlightHoverMessage(okHover!.data)).toEqual({ id: 2 });

    expect(parseSpotlightHoverMessage({ __bl: true, type: 'bl:spotlight-hover', id: null })).toEqual({
      id: null,
    });
    expect(parseSpotlightHoverMessage({ __bl: true, type: 'bl:spotlight-hover', id: 0 })).toBeNull();
    expect(parseSpotlightHoverMessage({ __bl: true, type: 'bl:spotlight-hover', id: 1.5 })).toBeNull();

    const okClick = verifyFrameMessage(
      makeMessageEvent({
        source: winB,
        origin: 'http://127.0.0.1:4412',
        data: {
          __bl: true,
          slot: 'b',
          type: 'bl:spotlight-click',
          id: 3,
          rect: { left: 40, top: 120, width: 180, height: 42 },
          clientX: 110,
          clientY: 140,
        },
      }),
      slots,
    );
    expect(okClick?.slot).toBe('b');
    expect(parseSpotlightClickMessage(okClick!.data)).toEqual({
      id: 3,
      rect: { left: 40, top: 120, width: 180, height: 42 },
      clientX: 110,
      clientY: 140,
    });

    // 非法 rect / 非正整数 id 一律丢弃
    expect(
      parseSpotlightClickMessage({
        __bl: true,
        type: 'bl:spotlight-click',
        id: 0,
        rect: { left: 0, top: 0, width: 10, height: 10 },
      }),
    ).toBeNull();
    expect(
      parseSpotlightClickMessage({
        __bl: true,
        type: 'bl:spotlight-click',
        id: 1,
        rect: { left: Number.NaN, top: 0, width: 10, height: 10 },
      }),
    ).toBeNull();

    // 伪造 origin 的 bl:spotlight-click 被 verifyFrameMessage 拒绝
    const badOriginClick = verifyFrameMessage(
      makeMessageEvent({
        source: winB,
        origin: 'https://evil.example',
        data: {
          __bl: true,
          slot: 'b',
          type: 'bl:spotlight-click',
          id: 1,
          rect: { left: 10, top: 10, width: 50, height: 20 },
        },
      }),
      slots,
    );
    expect(badOriginClick).toBeNull();
  });
});
