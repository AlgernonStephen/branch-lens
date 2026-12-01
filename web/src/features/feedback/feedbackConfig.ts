/// <reference types="vite/client" />

/**
 * REQ-047 反馈直传网关单点配置（默认启用免登录匿名 Cloudflare Worker 网关）。
 * 优先级：window.__BRANCHLENS_FEEDBACK_ENDPOINT__（含 '' 显式降级）> VITE_FEEDBACK_ENDPOINT > DEFAULT_FEEDBACK_ENDPOINT。
 */
export const DEFAULT_FEEDBACK_ENDPOINT =
  'https://branchlens-feedback-worker.branchlens-relay.workers.dev/api/feedback';

export function getFeedbackEndpoint(): string {
  if (typeof window !== 'undefined') {
    const windowEndpoint = (
      window as unknown as { __BRANCHLENS_FEEDBACK_ENDPOINT__?: unknown }
    ).__BRANCHLENS_FEEDBACK_ENDPOINT__;
    if (typeof windowEndpoint === 'string') {
      return windowEndpoint.trim();
    }
  }

  const fromEnv =
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.VITE_FEEDBACK_ENDPOINT === 'string'
      ? import.meta.env.VITE_FEEDBACK_ENDPOINT.trim()
      : '';
  if (fromEnv) {
    return fromEnv;
  }

  return DEFAULT_FEEDBACK_ENDPOINT.trim();
}
