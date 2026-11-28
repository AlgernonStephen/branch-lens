import { describe, expect, it } from 'vitest';
import { buildFrameUrl } from './buildFrameUrl';

describe('buildFrameUrl 同源锁定与路由拼接', () => {
  it('正常路由保留 pathname、query、hash 并追加 _bl_slot 与 _bl', () => {
    expect(buildFrameUrl('http://127.0.0.1:4411', '/dashboard?tab=1#top', 2, 'b')).toBe(
      'http://127.0.0.1:4411/dashboard?tab=1&_bl_slot=b&_bl=2#top',
    );
    expect(buildFrameUrl('http://127.0.0.1:4411', 'settings', 0, 'a')).toBe(
      'http://127.0.0.1:4411/settings?_bl_slot=a',
    );
  });

  it('阻断协议相对路径 //evil.example 与反斜杠变体篡改 iframe origin，强制回退本地同源根路径', () => {
    const u1 = buildFrameUrl('http://127.0.0.1:4411', '//evil.example/path', 0, 'a');
    expect(u1).toBe('http://127.0.0.1:4411/?_bl_slot=a');
    expect(new URL(u1!).origin).toBe('http://127.0.0.1:4411');

    const u2 = buildFrameUrl('http://127.0.0.1:4411', '/\\evil.example/hijack', 1, 'b');
    expect(u2).toBe('http://127.0.0.1:4411/?_bl_slot=b&_bl=1');
    expect(new URL(u2!).origin).toBe('http://127.0.0.1:4411');
  });

  it('无效或非 http(s) 的 previewUrl 返回 null', () => {
    expect(buildFrameUrl(null, '/', 0, 'a')).toBeNull();
    expect(buildFrameUrl('javascript:alert(1)', '/', 0, 'a')).toBeNull();
    expect(buildFrameUrl('not a url', '/', 0, 'a')).toBeNull();
  });
});
