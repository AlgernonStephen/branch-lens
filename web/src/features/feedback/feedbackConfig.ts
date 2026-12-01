/// <reference types="vite/client" />

/**
 * REQ-047 反馈直传网关配置（默认留空，走 GitHub Issue 优雅降级模式）。
 * 后端 Cloudflare Worker 部署后只需在此单点填入完整 POST 地址（如 https://branchlens-feedback.<subdomain>.workers.dev/api/feedback）。
 */
export const DEFAULT_FEEDBACK_ENDPOINT = '';

export function getFeedbackEndpoint(): string {
  const fromEnv =
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.VITE_FEEDBACK_ENDPOINT === 'string'
      ? import.meta.env.VITE_FEEDBACK_ENDPOINT.trim()
      : '';
  if (fromEnv) {
    return fromEnv;
  }

  const fromWindow =
    typeof window !== 'undefined' &&
    typeof (window as unknown as { __BRANCHLENS_FEEDBACK_ENDPOINT__?: string })
      .__BRANCHLENS_FEEDBACK_ENDPOINT__ === 'string'
      ? (
          (window as unknown as { __BRANCHLENS_FEEDBACK_ENDPOINT__?: string })
            .__BRANCHLENS_FEEDBACK_ENDPOINT__ ?? ''
        ).trim()
      : '';
  if (fromWindow) {
    return fromWindow;
  }

  return DEFAULT_FEEDBACK_ENDPOINT.trim();
}
