export type AiStreamStatusKind = 'thinking' | 'priority' | 'streaming';

/**
 * 识别后端 SSE status 事件的语义阶段：
 * - priority: 红框插队高优解读（如「优先为你解读 #3…」）
 * - thinking: 思考型模型推理阶段（如「AI 正在思考中…」「AI 正在思考中（已思考 120 字）…」）
 * - streaming: 常规连接 / 整理 / 流式吐字阶段
 */
export function classifyStreamStatus(message: string | null | undefined): AiStreamStatusKind {
  const text = (message ?? '').trim();
  if (!text) return 'streaming';
  if (text.includes('优先为你解读')) return 'priority';
  if (text.includes('思考')) return 'thinking';
  return 'streaming';
}
