import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from '../storage.js';

type Identity = { pid: number; identity: string };
function identity(pid: number): string | undefined {
  try { return execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart=,command='], { encoding: 'utf8' }).trim() || undefined; }
  catch (error) {
    const e = error as { status?: number; stderr?: Buffer };
    if (e.status === 1 && !String(e.stderr ?? '').trim()) return undefined;
    throw error;
  }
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
    const found = new Map<number, Identity>();
    for (const record of records) {
      if (identity(record.pid) !== record.identity) continue;
      for (const pid of descendants(record.pid)) {
        const value = identity(pid);
        if (value) found.set(pid, { pid, identity: value });
      }
    }
    const targets = [...found.values()];
    for (const record of targets.reverse()) {
      if (identity(record.pid) !== record.identity) continue;
      try { process.kill(record.pid, 'SIGKILL'); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
    return targets;
  }
  const killed = kill(old);
  let cleaned = old.length === 0;
  const ready = (async () => {
    // shortcut: <사용자 미확인> 남은 직원의 종료 확인은 5초까지 기다린다.
    const deadline = Date.now() + 5000;
    while (killed.some(record => identity(record.pid) === record.identity)) {
      if (Date.now() >= deadline) throw new Error('남은 직원을 끝내지 못했습니다. 앱을 다시 열어 주세요.');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    cleaned = true;
  })();
  const groups = new Map<ChildProcessWithoutNullStreams, Map<number, Identity>>();
  const save = () => { if (cleaned) atomicWrite(file, [...groups.values()].flatMap(group => [...group.values()])); };
  void ready.then(save, () => { /* 기록을 남겨 다음 시작 때 다시 확인한다 */ });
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
    ready,
    alive(child: ChildProcessWithoutNullStreams) {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null || child.stdin.destroyed || child.stdout.destroyed) return false;
      const record = groups.get(child)?.get(child.pid);
      return !!record && identity(child.pid) === record.identity;
    },
    spawn(command: string, args: string[], options: { cwd?: string; env: NodeJS.ProcessEnv }) {
      if (!cleaned) throw new Error('남은 직원을 정리하는 중입니다.');
      const child = spawn(command, args, { ...options, stdio: 'pipe', detached: true });
      const group = new Map<number, Identity>();
      try {
        if (child.pid) { const value = identity(child.pid); if (value) group.set(child.pid, { pid: child.pid, identity: value }); }
      } catch (error) { child.kill('SIGKILL'); throw error; }
      groups.set(child, group); save();
      child.once('error', () => stop(child));
      child.once('exit', () => stop(child));
      return child;
    },
    stop,
    close() { clearInterval(timer); for (const child of [...groups.keys()]) stop(child); },
  };
}
