import type { Progress } from './types.js';

// 구조화된 신호가 없는 옛 실행기의 오류 글만 마지막으로 확인한다.
export function limitFailure(message: string): Extract<Progress, { type: 'limited' }> | undefined {
  if (/not logged in|login|authenticat|oauth|invalid api key|\b401\b/i.test(message) || busyServer(message)) return;
  if (/you(?:'ve| have) (?:hit|reached) your (?:usage|subscription) limit|usage limit (?:has been )?(?:reached|exceeded)|subscription limit (?:reached|exceeded)/i.test(message)) return { type: 'limited' };
}
export const resetTime = (value: unknown): { resetsAt?: number } => typeof value === 'number' && Number.isFinite(value) && value > 0 ? { resetsAt: value } : {};
// 추가 사용량으로 계속 쓸 수 있으면 기본 한도가 차도 멈추지 않는다.
export const limitBlocks = (info: { status: string; overageStatus?: string; isUsingOverage?: boolean; overageInUse?: boolean }): boolean =>
  info.status === 'rejected' && !info.isUsingOverage && !info.overageInUse && !['allowed', 'allowed_warning'].includes(info.overageStatus ?? '');
// 서버가 잠깐 붐벼서 난 오류는 구독 한도가 아니다.
export const busyServer = (text: string): boolean => /not your usage limit|temporarily limiting/i.test(text);
