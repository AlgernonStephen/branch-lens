export function buildFrameUrl(
  previewUrl: string | null,
  route: string,
  reloadNonce: number,
  slot: 'a' | 'b',
): string | null {
  if (!previewUrl) return null;
  let base: URL;
  try {
    base = new URL(previewUrl);
  } catch {
    return null;
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    return null;
  }

  const trimmed = (route || '/').trim();
  const rawRoute = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;

  let url: URL;
  try {
    // 禁止协议相对路径（如 //evil.example 或 /\evil.example）篡改 iframe 同源，不匹配即回退根路径
    const candidate = new URL(rawRoute, base.origin);
    url = candidate.origin === base.origin ? candidate : new URL('/', base.origin);
  } catch {
    url = new URL('/', base.origin);
  }

  url.searchParams.set('_bl_slot', slot);
  if (reloadNonce > 0) url.searchParams.set('_bl', String(reloadNonce));
  return url.toString();
}
