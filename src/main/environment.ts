import { execFileSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export function loginEnvironment(): NodeJS.ProcessEnv {
  const shell = process.env.SHELL || '/bin/zsh';
  const output = execFileSync(shell, ['-ilc', 'printf "\\nSPACE_LOGIN_PATH=%s\\0" "$PATH"'], { encoding: 'utf8', timeout: 15000 });
  const path = output.split('\nSPACE_LOGIN_PATH=').at(-1)?.split('\0')[0];
  if (!path) throw new Error('로그인 셸에서 PATH를 읽지 못했습니다. 터미널 설정을 확인한 뒤 다시 열어 주세요.');
  return { ...process.env, PATH: path };
}
export function findClaude(env: NodeJS.ProcessEnv): string | undefined {
  for (const directory of (env.PATH ?? '').split(':')) {
    if (!isAbsolute(directory)) continue;
    const file = join(directory, 'claude');
    try { accessSync(file, constants.X_OK); if (statSync(file).isFile()) return file; } catch { /* 다음 PATH 항목 */ }
  }
}
