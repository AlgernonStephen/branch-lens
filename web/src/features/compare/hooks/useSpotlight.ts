import { useCallback, useEffect, useState } from 'react';
import type { LiveDiffSpot } from '../lib/computeLiveDiffs';
import type { FrameSlot } from './useFrameBridge';

export function useSpotlight(
  liveDiffs: LiveDiffSpot[],
  postToFrame: (slot: FrameSlot, payload: Record<string, unknown>) => void,
  paused = false,
) {
  const [spotlightEnabled, setSpotlightEnabled] = useState(true);
  const [activeDiffIdx, setActiveDiffIdx] = useState<number>(0);

  const resetActiveDiff = useCallback(() => {
    setActiveDiffIdx(0);
  }, []);

  const toggleSpotlight = useCallback(() => {
    setSpotlightEnabled((v) => !v);
  }, []);

  // Push highlight boxes to both live iframes whenever liveDiffs / activeDiffIdx / toggle updates
  useEffect(() => {
    if (paused || !spotlightEnabled || liveDiffs.length === 0) {
      postToFrame('a', { type: 'bl:highlight', highlights: [], activeId: null });
      postToFrame('b', { type: 'bl:highlight', highlights: [], activeId: null });
      return;
    }
    const active = liveDiffs[activeDiffIdx] ?? liveDiffs[0];
    const highlightsA = liveDiffs
      .filter((d) => typeof d.idxA === 'number')
      .map((d) => ({ id: d.id, idx: d.idxA }));
    const highlightsB = liveDiffs
      .filter((d) => typeof d.idxB === 'number')
      .map((d) => ({ id: d.id, idx: d.idxB }));
    postToFrame('a', { type: 'bl:highlight', highlights: highlightsA, activeId: active?.id ?? null });
    postToFrame('b', { type: 'bl:highlight', highlights: highlightsB, activeId: active?.id ?? null });
  }, [liveDiffs, activeDiffIdx, spotlightEnabled, postToFrame, paused]);

  const focusDiffSpot = useCallback(
    (nextIndex: number) => {
      if (paused || liveDiffs.length === 0) return;
      const wrapped = ((nextIndex % liveDiffs.length) + liveDiffs.length) % liveDiffs.length;
      setActiveDiffIdx(wrapped);
      const spot = liveDiffs[wrapped];
      const highlightsA = liveDiffs
        .filter((d) => typeof d.idxA === 'number')
        .map((d) => ({ id: d.id, idx: d.idxA }));
      const highlightsB = liveDiffs
        .filter((d) => typeof d.idxB === 'number')
        .map((d) => ({ id: d.id, idx: d.idxB }));
      if (typeof spot.idxA === 'number') {
        postToFrame('a', { type: 'bl:focus', idx: spot.idxA, highlights: highlightsA, activeId: spot.id });
      } else {
        postToFrame('a', { type: 'bl:scroll', x: 0, y: Math.max(0, spot.y - 160) });
      }
      if (typeof spot.idxB === 'number') {
        postToFrame('b', { type: 'bl:focus', idx: spot.idxB, highlights: highlightsB, activeId: spot.id });
      } else {
        postToFrame('b', { type: 'bl:scroll', x: 0, y: Math.max(0, spot.y - 160) });
      }
    },
    [liveDiffs, postToFrame, paused],
  );

  return {
    spotlightEnabled,
    activeDiffIdx,
    toggleSpotlight,
    resetActiveDiff,
    focusDiffSpot,
  };
}
