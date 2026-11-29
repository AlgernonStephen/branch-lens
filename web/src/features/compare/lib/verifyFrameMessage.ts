import type { RefObject } from 'react';

export type FrameSlot = 'a' | 'b';

export interface FrameSlotTarget {
  iframeRef: RefObject<HTMLIFrameElement | null>;
  previewUrl: string | null | undefined;
}

export interface FrameSlotMap {
  a?: FrameSlotTarget;
  b?: FrameSlotTarget;
}

export interface VerifiedFrameMessage<T extends Record<string, unknown> = Record<string, unknown>> {
  slot: FrameSlot;
  origin: string;
  data: T & { __bl: true; type?: string; slot?: string };
}

export interface SpotlightHoverPayload {
  id: number | null;
}

export interface SpotlightClickRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SpotlightClickPayload {
  id: number;
  rect: SpotlightClickRect;
  clientX: number;
  clientY: number;
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function parseSpotlightHoverMessage(
  data: Record<string, unknown>,
): SpotlightHoverPayload | null {
  if (data.type !== 'bl:spotlight-hover') return null;
  if (data.id === null) return { id: null };
  if (isPositiveInt(data.id)) return { id: data.id };
  return null;
}

export function parseSpotlightClickMessage(
  data: Record<string, unknown>,
): SpotlightClickPayload | null {
  if (data.type !== 'bl:spotlight-click') return null;
  if (!isPositiveInt(data.id)) return null;
  const rect = data.rect;
  if (!rect || typeof rect !== 'object') return null;
  const r = rect as Record<string, unknown>;
  if (
    !isFiniteNum(r.left) ||
    !isFiniteNum(r.top) ||
    !isFiniteNum(r.width) ||
    !isFiniteNum(r.height) ||
    r.width < 0 ||
    r.height < 0
  ) {
    return null;
  }
  if (!isFiniteNum(data.clientX) || !isFiniteNum(data.clientY)) return null;
  return {
    id: data.id,
    rect: { left: r.left, top: r.top, width: r.width, height: r.height },
    clientX: data.clientX,
    clientY: data.clientY,
  };
}

export function extractFrameOrigin(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.origin || parsed.origin === 'null') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * 统一校验来自预览 iframe 的 postMessage：
 * 1. event.source 必须严格匹配已知 slot 的 iframe.contentWindow；
 * 2. 消息内自带的 slot 不可作为可信依据：若携带非空 slot 且与真实 source 对应的 slot 不一致则直接丢弃；
 * 3. event.origin 必须严格等于该 slot 预览地址（previewUrl / proxy）的 origin。
 */
export function verifyFrameMessage(
  ev: MessageEvent,
  slots: FrameSlotMap,
): VerifiedFrameMessage | null {
  const data = ev.data;
  if (!data || typeof data !== 'object' || !(data as Record<string, unknown>).__bl) {
    return null;
  }

  if (ev.source == null) return null;

  const winA = slots.a?.iframeRef.current?.contentWindow ?? null;
  const winB = slots.b?.iframeRef.current?.contentWindow ?? null;

  // 防御性校验：两个 slot 不可能共享同一个 contentWindow
  if (winA !== null && winB !== null && winA === winB) {
    return null;
  }

  let matchedSlot: FrameSlot | null = null;
  let matchedTarget: FrameSlotTarget | null = null;

  if (winA !== null && ev.source === winA) {
    matchedSlot = 'a';
    matchedTarget = slots.a!;
  } else if (winB !== null && ev.source === winB) {
    matchedSlot = 'b';
    matchedTarget = slots.b!;
  } else {
    return null;
  }

  const declaredSlot = (data as Record<string, unknown>).slot;
  if (declaredSlot !== undefined && declaredSlot !== '' && declaredSlot !== matchedSlot) {
    return null;
  }

  const expectedOrigin = extractFrameOrigin(matchedTarget.previewUrl);
  if (!expectedOrigin || ev.origin !== expectedOrigin) {
    return null;
  }

  return {
    slot: matchedSlot,
    origin: expectedOrigin,
    data: data as Record<string, unknown> & { __bl: true; type?: string; slot?: string },
  };
}
