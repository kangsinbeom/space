import type { Runner, Start, Progress } from './types.js';
export function createFakeRunner() {
  const calls: { input: Start; stopped: boolean; emit(event: Progress): void }[] = [];
  const runner: Runner = { start(input, emit) {
    const call = { input, stopped: false, emit }; calls.push(call);
    return { stop() { call.stopped = true; } };
  } };
  return { runner, calls };
}
