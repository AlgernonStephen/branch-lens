import type { CompareTarget } from '../../../types';

const LOGIN_ROUTE_RE =
  /^(?:\/(?:auth|admin))?\/(?:login|signin|sign-in)\/?$|^\/auth\/callback\/?$/i;

/**
 * 判断路由（支持普通路径、query 与 hash 路由 `#/login`）是否为登录或鉴权回调页。
 */
export function isLoginRoutePath(route: string | null | undefined): boolean {
  if (!route) return false;
  const trimmed = route.trim();
  if (!trimmed) return false;
  const hashIdx = trimmed.indexOf('#/');
  const rawPath = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : trimmed;
  const pathname = rawPath.split(/[?#]/, 1)[0] || '/';
  return LOGIN_ROUTE_RE.test(pathname);
}

/**
 * 解析登录同步完成后应直达的非登录目标路由。
 */
export function resolveNonLoginTargetRoute(
  currentRoute: string,
  compareTargets: CompareTarget[],
): string {
  if (currentRoute && !isLoginRoutePath(currentRoute)) {
    return currentRoute;
  }
  const firstNonLogin = compareTargets.find((t) => t.route && !isLoginRoutePath(t.route));
  return firstNonLogin?.route || '/';
}
