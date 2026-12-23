export type Progress =
  | { type: 'text'; text: string }
  | { type: 'activity'; text: string }
  | { type: 'session'; sessionId: string }
  | { type: 'done' }
  | { type: 'failed'; reason: string };
export type Start = { projectPath: string; prompt: string; sessionId?: string };
export type Running = { stop(): void };
export type Runner = { start(input: Start, emit: (event: Progress) => void): Running };
