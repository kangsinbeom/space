import { createClaudeRunner } from './claude.js';
import { createCodexRunner } from './codex.js';
import type { createProcesses } from './processes.js';
import type { Runner } from './types.js';

export function createEmployeeRunner({ claude, codex, env, processes }: {
  claude?: string; codex?: string; env: NodeJS.ProcessEnv; processes: ReturnType<typeof createProcesses>;
}): Runner {
  const writing = createClaudeRunner({ executable: claude, env, processes });
  const reading = createCodexRunner({ executable: codex, env, processes });
  return { start(input, emit) { return (input.role === 'researcher' || input.role === 'reviewer' ? reading : writing).start(input, emit); } };
}
