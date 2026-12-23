export type Progress =
  | { type: 'text'; text: string }
  | { type: 'activity'; text: string }
  | { type: 'session'; sessionId: string }
  | { type: 'done' }
  | { type: 'failed'; reason: string };
export type Policy = { paid: string[]; services: string[]; secrets: string[] };
export type ToolResult = { allowed: boolean; reason: string; mode?: 'allow' | 'ask' | 'deny' };
export type Start = {
  projectPath: string; prompt: string; sessionId?: string; role?: 'leader' | 'developer'; policy?: Policy;
  inspect?(tool: string, input: Record<string, unknown>): { decision: ToolResult; updatedInput?: Record<string, unknown> };
  authorize?(tool: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult>;
  delegate?(prompt: string): Promise<string>;
};
export type Running = { stop(): void };
export type Runner = { start(input: Start, emit: (event: Progress) => void): Running };
