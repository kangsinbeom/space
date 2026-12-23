import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join, relative, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWrite } from '../storage.js';
import type { Runner, Running, Progress } from '../runner/types.js';

export type Reply = {
  id: string; prompt: string; text: string; activity: string;
  status: 'running' | 'done' | 'failed' | 'stopped'; reason?: string; createdAt: string;
};
export type Project = { id: string; name: string; path: string; sessionId?: string; replies: Reply[] };
export type State = { projects: Project[]; selectedProjectId?: string };
export type Action =
  | { type: 'addProject'; path: string }
  | { type: 'selectProject'; projectId: string }
  | { type: 'say'; projectId: string; text: string }
  | { type: 'stop'; projectId: string };
export type Result = { ok: true } | { ok: false; reason: string };

export function createBrain({ dataDir, runner, now }: { dataDir: string; runner: Runner; now: () => string }) {
  const file = join(dataDir, 'office.json');
  let state: State = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { projects: [] };
  const listeners = new Set<(state: State) => void>();
  const running = new Map<string, Running>();
  const save = () => atomicWrite(file, state);
  const getState = (): State => structuredClone(state);
  const publish = () => { save(); for (const fn of listeners) fn(getState()); };
  for (const p of state.projects) for (const r of p.replies) if (r.status === 'running') {
    r.status = 'stopped'; r.activity = ''; r.reason = '앱이 닫혀 답변이 중단되었습니다.';
  }
  save();

  function update(p: Project, r: Reply, event: Progress) {
    if (r.status !== 'running') return;
    if (event.type === 'text') r.text += event.text;
    if (event.type === 'activity') r.activity = event.text;
    if (event.type === 'session') p.sessionId = event.sessionId;
    if (event.type === 'done' || event.type === 'failed') {
      r.status = event.type === 'done' ? 'done' : 'failed';
      r.activity = '';
      if (event.type === 'failed') r.reason = event.reason;
      running.delete(p.id);
    }
    publish();
  }
  function act(action: Action): Result {
    if (action.type === 'addProject') {
      let folder: string;
      try {
        folder = realpathSync(action.path);
        if (!statSync(folder).isDirectory()) return { ok: false, reason: '폴더를 골라 주세요.' };
      } catch { return { ok: false, reason: '폴더를 찾거나 열 수 없습니다. 경로를 확인해 주세요.' }; }
      if (state.projects.some(p => p.path === folder)) return { ok: false, reason: '이미 추가한 폴더입니다.' };
      // shortcut: <사용자 미확인> 저장 폴더가 프로젝트 안이면 프로젝트 추가를 거절한다.
      const dataRelative = relative(folder, realpathSync(dataDir));
      if (!dataRelative || (dataRelative !== '..' && !dataRelative.startsWith('../') && !isAbsolute(dataRelative)))
        return { ok: false, reason: '앱의 저장 폴더를 포함한 폴더는 프로젝트로 추가할 수 없습니다.' };
      const p: Project = { id: randomUUID(), name: basename(folder), path: folder, replies: [] };
      state.projects.push(p); state.selectedProjectId = p.id; publish(); return { ok: true };
    }
    const p = state.projects.find(p => p.id === action.projectId);
    if (!p) return { ok: false, reason: '프로젝트를 먼저 골라 주세요.' };
    if (action.type === 'selectProject') { state.selectedProjectId = p.id; publish(); return { ok: true }; }
    const active = p.replies.find(r => r.status === 'running');
    if (action.type === 'stop') {
      if (!active) return { ok: false, reason: '진행 중인 답변이 없습니다.' };
      active.status = 'stopped'; active.activity = ''; publish();
      const handle = running.get(p.id); running.delete(p.id); handle?.stop(); return { ok: true };
    }
    if (active) return { ok: false, reason: '팀장이 답하고 있습니다. 끝날 때까지 기다리거나 중단해 주세요.' };
    if (!action.text.trim()) return { ok: false, reason: '보낼 말을 적어 주세요.' };
    const r: Reply = { id: randomUUID(), prompt: action.text.trim(), text: '', activity: '답변 준비 중', status: 'running', createdAt: now() };
    p.replies.push(r); publish();
    try {
      const handle = runner.start({ projectPath: p.path, prompt: r.prompt, sessionId: p.sessionId }, event => update(p, r, event));
      if (r.status === 'running') running.set(p.id, handle);
    } catch (e) { update(p, r, { type: 'failed', reason: e instanceof Error ? e.message : '팀장을 시작하지 못했습니다.' }); }
    return { ok: true };
  }
  return { act, getState, subscribe(fn: (state: State) => void) { listeners.add(fn); return () => { listeners.delete(fn); }; } };
}
