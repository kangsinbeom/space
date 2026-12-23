import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Role } from '../runner/types.js';

// shortcut: <사용자 미확인> 업무 메모는 직원마다 이 글자 수까지 보관한다.
const memoLimit = 2000;

export function createMemos(dataDir: string) {
  const file = (projectId: string, role: Role) => join(dataDir, 'memos', projectId, `${role}.txt`);
  const read = (projectId: string, role: Role) => {
    const path = file(projectId, role);
    return existsSync(path) ? readFileSync(path, 'utf8') : '';
  };
  function write(projectId: string, role: Role, text: string) {
    let privateKey = false;
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => {
      if (/-----BEGIN .*PRIVATE KEY-----/.test(line)) { privateKey = true; return false; }
      if (/-----END .*PRIVATE KEY-----/.test(line)) { privateKey = false; return false; }
      return !privateKey && !!line && !/(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]+|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|Bearer\s+\S+|[\w-]*(?:key|token|secret|password)[\w-]*\s*[=:]\s*\S+)/i.test(line)
        && !/(?:^|\s)(?:export\s+)?[A-Z][A-Z0-9_]{2,}=\S|:\/\/[^\s/:@]+:[^\s/@]+@/.test(line);
    });
    const kept = [...new Set(lines.reverse())].reverse();
    while (Array.from(kept.join('\n')).length > memoLimit) kept.shift();
    const value = kept.join('\n'), path = file(projectId, role);
    mkdirSync(join(dataDir, 'memos', projectId), { recursive: true, mode: 0o700 });
    writeFileSync(`${path}.tmp`, value, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
    return value;
  }
  return { read, write };
}
