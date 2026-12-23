export type Role = 'leader' | 'researcher' | 'developer' | 'tester' | 'reviewer';
export const employeeNames: Record<Role, string> = { leader: '팀장', researcher: '조사', developer: '개발', tester: '테스트', reviewer: '검토' };
export const defaultModels: Record<Role, string> = { leader: 'claude-opus-5-6', developer: 'claude-opus-5-6', tester: 'claude-haiku-5-5', researcher: 'default', reviewer: 'default' };
export type PlannedTask = { employee: Role; title: string; prompt: string; modifiesCode: boolean };
export type Report = { passed: boolean; summary: string; problems: string[]; learned?: string };
export type Progress =
  | { type: 'text'; text: string }
  | { type: 'activity'; text: string }
  | { type: 'session'; sessionId: string }
  | { type: 'read'; messageId: string }
  | { type: 'interrupted' }
  | { type: 'done' }
  | { type: 'failed'; reason: string };
export type Policy = { paid: string[]; services: string[]; secrets: string[] };
export type ToolResult = { allowed: boolean; reason: string; mode?: 'allow' | 'ask' | 'deny' };
export type Start = {
  projectPath: string; prompt: string; sessionId?: string; role?: Role; model?: string; policy?: Policy;
  inspect?(tool: string, input: Record<string, unknown>): { decision: ToolResult; updatedInput?: Record<string, unknown> };
  authorize?(tool: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult>;
  question?(text: string): string;
  plan?(tasks: PlannedTask[]): string;
  report?(report: Report): string;
  denied?(tool: string, input: Record<string, unknown>, reason: string): void;
};
export type Running = { alive?(): boolean; stop(): void; send(messageId: string, text: string): void };
export type Runner = { start(input: Start, emit: (event: Progress) => void): Running };
