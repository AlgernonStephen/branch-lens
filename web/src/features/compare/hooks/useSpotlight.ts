import { useCallback, useEffect, useRef } from 'react';
import type { LiveDiffSpot } from '../lib/computeLiveDiffs';
import type { FrameSlot } from './useFrameBridge';

interface UseSpotlightOptions {
  liveDiffs: LiveDiffSpot[];
  postToFrame: (slot: FrameSlot, payload: Record<string, unknown>) => void;
  paused?: boolean;
  spotlightEnabled: boolean;
  activeDiffIdx: number;
  onActiveDiffIdxChange: (nextIdx: number) => void;
  interactive?: boolean;
  hoverId?: number | null;
}

export function useSpotlight({
  liveDiffs,
  postToFrame,
  paused = false,
  spotlightEnabled,
  activeDiffIdx,
  onActiveDiffIdxChange,
  interactive = false,
  hoverId,
}: UseSpotlightOptions) {
  const wasInteractiveRef = useRef(false);
  const hoverIdRef = useRef<number | null>(hoverId ?? null);
  if (hoverId !== undefined) {
    hoverIdRef.current = hoverId;
  }

  const pushHighlightPayload = useCallback(
    (nextHoverId: number | null, includeInteractive: boolean) => {
      const interactiveFields = includeInteractive
        ? { interactive, hoverId: interactive ? nextHoverId : null }
        : {};

      if (paused || !spotlightEnabled || liveDiffs.length === 0) {
        postToFrame('a', { type: 'bl:highlight', highlights: [], activeId: null, ...interactiveFields });
        postToFrame('b', { type: 'bl:highlight', highlights: [], activeId: null, ...interactiveFields });
        return;
      }
      const active = liveDiffs[activeDiffIdx] ?? liveDiffs[0];
      const highlightsA = liveDiffs
        .filter((d) => typeof d.idxA === 'number')
        .map((d) => ({ id: d.id, idx: d.idxA }));
      const highlightsB = liveDiffs
        .filter((d) => typeof d.idxB === 'number')
        .map((d) => ({ id: d.id, idx: d.idxB }));
      postToFrame('a', {
        type: 'bl:highlight',
        highlights: highlightsA,
        activeId: active?.id ?? null,
        ...interactiveFields,
      });
      postToFrame('b', {
        type: 'bl:highlight',
        highlights: highlightsB,
        activeId: active?.id ?? null,
        ...interactiveFields,
      });
    },
    [liveDiffs, activeDiffIdx, spotlightEnabled, postToFrame, paused, interactive],
  );

  // Push highlight boxes to both live iframes whenever liveDiffs / activeDiffIdx / toggle / interactive updates
  useEffect(() => {
    const includeInteractive = interactive || wasInteractiveRef.current;
    wasInteractiveRef.current = interactive;
    if (!interactive) {
      hoverIdRef.current = null;
    }
    pushHighlightPayload(hoverIdRef.current, includeInteractive);
  }, [pushHighlightPayload, interactive, hoverId]);

  // 局部化悬停高亮：直接向双侧 iframe 推送最新 hoverId，不触发外层 CompareStage React 重渲染
  const setHoverId = useCallback(
    (nextHoverId: number | null) => {
      hoverIdRef.current = nextHoverId;
      if (!interactive || paused || !spotlightEnabled || liveDiffs.length === 0) return;
      pushHighlightPayload(nextHoverId, true);
    },
    [interactive, paused, spotlightEnabled, liveDiffs.length, pushHighlightPayload],
  );

  const focusDiffSpot = useCallback(
    (nextIndex: number) => {
      if (paused || liveDiffs.length === 0) return;
      const wrapped = ((nextIndex % liveDiffs.length) + liveDiffs.length) % liveDiffs.length;
      onActiveDiffIdxChange(wrapped);
      const spot = liveDiffs[wrapped];
      const highlightsA = liveDiffs
        .filter((d) => typeof d.idxA === 'number')
        .map((d) => ({ id: d.id, idx: d.idxA }));
      const highlightsB = liveDiffs
        .filter((d) => typeof d.idxB === 'number')
        .map((d) => ({ id: d.id, idx: d.idxB }));
      const interactiveFields = interactive ? { interactive: true, hoverId: hoverIdRef.current } : {};
      if (typeof spot.idxA === 'number') {
        postToFrame('a', {
          type: 'bl:focus',
          idx: spot.idxA,
          highlights: highlightsA,
          activeId: spot.id,
          ...interactiveFields,
        });
      } else {
        postToFrame('a', { type: 'bl:scroll', x: 0, y: Math.max(0, spot.y - 160) });
      }
      if (typeof spot.idxB === 'number') {
        postToFrame('b', {
          type: 'bl:focus',
          idx: spot.idxB,
          highlights: highlightsB,
          activeId: spot.id,
          ...interactiveFields,
        });
      } else {
        postToFrame('b', { type: 'bl:scroll', x: 0, y: Math.max(0, spot.y - 160) });
      }
    },
    [liveDiffs, postToFrame, paused, interactive, onActiveDiffIdxChange],
  );

  return { focusDiffSpot, setHoverId };
}
