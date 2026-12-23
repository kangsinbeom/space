import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from '../storage.js';

type Identity = { pid: number; identity: string };
function identity(pid: number): string | undefined {
  try { return execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart=,command='], { encoding: 'utf8' }).trim() || undefined; }
  catch { return undefined; }
}
function descendants(root: number): number[] {
  const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map(row => row.trim().split(/\s+/).map(Number));
  const found = [root];
  for (const parent of found) for (const [pid, ppid] of rows) if (ppid === parent && !found.includes(pid)) found.push(pid);
  return found;
}
export function createProcesses(dataDir: string) {
  const file = join(dataDir, 'processes.json');
  const old: Identity[] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  function kill(records: Identity[]) {
    for (const record of [...records].reverse()) {
      if (identity(record.pid) !== record.identity) continue;
      for (const pid of descendants(record.pid).reverse()) {
        try { process.kill(pid, 'SIGKILL'); } catch { /* 이미 끝난 프로세스 */ }
      }
    }
  }
  kill(old);
  const groups = new Map<ChildProcessWithoutNullStreams, Map<number, Identity>>();
  const save = () => atomicWrite(file, [...groups.values()].flatMap(group => [...group.values()]));
  save();
  function collect() {
    for (const [child, group] of groups) {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
      for (const pid of descendants(child.pid)) {
        const value = identity(pid);
        if (value) group.set(pid, { pid, identity: value });
      }
    }
    save();
  }
  // shortcut: <사용자 미확인> 비정상 종료 후 정리를 위해 자손 식별 정보를 1초마다 저장한다.
  const timer = setInterval(collect, 1000); timer.unref();
  function stop(child: ChildProcessWithoutNullStreams) {
    collect();
    kill([...(groups.get(child)?.values() ?? [])]);
    groups.delete(child); save();
  }
  return {
    spawn(command: string, args: string[], options: { cwd?: string; env: NodeJS.ProcessEnv }) {
      const child = spawn(command, args, { ...options, stdio: 'pipe', detached: true });
      const group = new Map<number, Identity>();
      if (child.pid) { const value = identity(child.pid); if (value) group.set(child.pid, { pid: child.pid, identity: value }); }
      groups.set(child, group); save();
      child.once('error', () => stop(child));
      child.once('exit', () => stop(child));
      return child;
    },
    stop,
    close() { clearInterval(timer); for (const child of [...groups.keys()]) stop(child); },
  };
}
