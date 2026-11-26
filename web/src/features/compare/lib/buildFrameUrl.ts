export function buildFrameUrl(
  previewUrl: string | null,
  route: string,
  reloadNonce: number,
  slot: 'a' | 'b',
): string | null {
  if (!previewUrl) return null;
  const cleanRoute = route.startsWith('/') ? route : `/${route}`;
  const url = new URL(cleanRoute, previewUrl);
  url.searchParams.set('_bl_slot', slot);
  if (reloadNonce > 0) url.searchParams.set('_bl', String(reloadNonce));
  return url.toString();
}
