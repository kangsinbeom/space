import type { Runner, Start, Progress, ToolResult } from './types.js';
export function createFakeRunner() {
  const calls: { input: Start; stopped: boolean; emit(event: Progress): void; use(tool: string, args: Record<string, unknown>, execute?: (args: Record<string, unknown>) => void): Promise<ToolResult> }[] = [];
  const runner: Runner = { start(input, emit) {
    const call = { input, stopped: false, emit, async use(tool: string, args: Record<string, unknown>, execute?: (args: Record<string, unknown>) => void) {
      const inspected = input.inspect!(tool, args);
      const result = inspected.decision.mode === 'ask' ? await input.authorize!(tool, args) : inspected.decision;
      if (result.allowed && !call.stopped) execute?.(inspected.updatedInput ?? args);
      return result;
    } }; calls.push(call);
    return { stop() { call.stopped = true; } };
  } };
  return { runner, calls };
}
