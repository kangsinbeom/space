import { createClaudeRunner } from './claude.js';
import { createCodexRunner } from './codex.js';
import type { createProcesses } from './processes.js';
import { codexBlocked, defaultEngine } from '../models.js';
import type { Runner } from './types.js';

export function createEmployeeRunner({ claude, codex, env, processes }: {
  claude?: string; codex?: string; env: NodeJS.ProcessEnv; processes: ReturnType<typeof createProcesses>;
}): Runner {
  const writing = createClaudeRunner({ executable: claude, env, processes });
  const reading = createCodexRunner({ executable: codex, env, processes });
  return { start(input, emit) { const engine = input.engine ?? defaultEngine(input.role ?? 'leader'); if (engine === 'codex' && !['researcher', 'reviewer'].includes(input.role ?? 'leader')) throw new Error(input.role === 'leader' ? '팀장은 Claude만 씁니다.' : codexBlocked); return (engine === 'codex' ? reading : writing).start(input, emit); } };
}
