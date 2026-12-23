import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join, relative, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createSnapshots } from './snapshots.js';
import type { Preview, SavedSnapshot } from './snapshots.js';
import { atomicWrite } from '../storage.js';
import { inspectTool } from '../runner/guard.js';
import type { Policy, ToolResult } from '../runner/types.js';
import type { Runner, Running, Progress } from '../runner/types.js';

export type Reply = {
  id: string; prompt: string; text: string; activity: string;
  status: 'running' | 'done' | 'failed' | 'stopped'; reason?: string; createdAt: string;
  snapshots?: SavedSnapshot[]; snapshotExcluded?: string[];
};
export type Permission = { id: string; replyId: string; employee: string; tool: string; input: Record<string, unknown>; command: string; reason: string; requestedAt: string; answeredAt?: string; answer: 'pending' | 'allow' | 'deny' | 'invalid' };
export type Project = { id: string; name: string; path: string; sessionId?: string; replies: Reply[]; policy?: Policy; restorePreview?: Preview; snapshotNotice?: string; permissions?: Permission[]; developer?: { status: 'running' | 'waiting' | 'done' | 'failed'; text: string } };
export type State = { projects: Project[]; selectedProjectId?: string };
export type Action =
  | { type: 'addProject'; path: string }
  | { type: 'selectProject'; projectId: string }
  | { type: 'say'; projectId: string; text: string }
  | { type: 'stop'; projectId: string }
  | { type: 'confirmPolicy'; projectId: string; policy: Policy; confirmed: { paid: boolean; services: boolean; secrets: boolean } }
  | { type: 'previewRestore'; projectId: string; snapshotId: string }
  | { type: 'confirmRestore'; projectId: string; token: string; overwrite: boolean }
  | { type: 'answerPermission'; projectId: string; requestId: string; allow: boolean };
export type Result = { ok: true } | { ok: false; reason: string };

export function createBrain({ dataDir, runner, now }: { dataDir: string; runner: Runner; now: () => string }) {
  const file = join(dataDir, 'office.json');
  let state: State = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { projects: [] };
  const snapshots = createSnapshots(dataDir, now);
  const restoring = new Set<string>();
  const listeners = new Set<(state: State) => void>();
  const waiting = new Map<string, (result: ToolResult) => void>();
  const developers = new Map<string, Running>();
  const running = new Map<string, Running>();
  const save = () => atomicWrite(file, state);
  const getState = (): State => structuredClone(state);
  const publish = () => { save(); for (const fn of listeners) fn(getState()); };
  for (const p of state.projects) for (const r of p.replies) if (r.status === 'running') {
    r.status = 'stopped'; r.activity = ''; r.reason = '앱이 닫혀 답변이 중단되었습니다.';
  }
  for (const p of state.projects) {
    delete p.restorePreview;
    for (const r of p.replies) if (r.snapshots) r.snapshots = r.snapshots.filter(s => Date.parse(now()) - Date.parse(s.createdAt) < 30 * 86400000);
    if (p.developer?.status === 'running' || p.developer?.status === 'waiting') p.developer.status = 'failed';
    for (const request of p.permissions ?? []) if (request.answer === 'pending') { request.answer = 'invalid'; request.answeredAt = now(); }
  }
  save();

  function invalidate(p: Project) {
    for (const request of p.permissions ?? []) if (request.answer === 'pending') {
      request.answer = 'invalid'; request.answeredAt = now();
      const settle = waiting.get(request.id); waiting.delete(request.id);
      settle?.({ allowed: false, reason: '작업이 중단되어 허락 요청이 무효가 되었습니다.' });
    }
  }
  function access(p: Project, r: Reply, role: 'leader' | 'developer', isActive = () => true) {
    const inspect = (tool: string, input: Record<string, unknown>) => r.status === 'running' && isActive()
      ? inspectTool(p.path, tool, input, role, p.policy)
      : { decision: { allowed: false, reason: '끝나거나 중단된 작업입니다.' } };
    return { inspect, authorize: async (tool: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> => {
      if (r.status !== 'running' || signal?.aborted) return { allowed: false, reason: '중단된 작업입니다.' };
      const { decision } = inspect(tool, input);
      if (decision.allowed || decision.mode !== 'ask') return decision;
      const request: Permission = { id: randomUUID(), replyId: r.id, employee: role === 'developer' ? '개발' : '팀장', tool, input: structuredClone(input), command: typeof input.command === 'string' ? input.command : JSON.stringify(input), reason: decision.reason, requestedAt: now(), answer: 'pending' };
      return new Promise(resolve => {
        const finish = (result: ToolResult) => { signal?.removeEventListener('abort', abort); resolve(result); };
        const abort = () => {
          if (request.answer !== 'pending') return;
          request.answer = 'invalid'; request.answeredAt = now(); waiting.delete(request.id);
          if (p.developer) p.developer.status = 'running'; publish();
          finish({ allowed: false, reason: '실행이 중단되어 허락 요청이 무효가 되었습니다.' });
        };
        waiting.set(request.id, finish);
        signal?.addEventListener('abort', abort, { once: true });
        (p.permissions ??= []).push(request);
        if (p.developer) p.developer.status = 'waiting';
        r.activity = '개발이 허락을 기다리는 중'; publish();
      });
    } };
  }
  async function delegate(p: Project, r: Reply, prompt: string): Promise<string> {
    if (r.status !== 'running') return '중단된 작업입니다.';
    if (!p.policy) return '개발을 시작하지 못했습니다. 프로젝트의 세 목록을 먼저 확인해 주세요.';
    if (developers.has(p.id)) return '개발은 이미 작업 중입니다.';
    let cancelled = false, handle: Running | undefined, stopWork: (() => void) | undefined;
    developers.set(p.id, { stop() { cancelled = true; handle?.stop(); stopWork?.(); } });
    delete p.restorePreview; delete p.snapshotNotice;
    p.developer = { status: 'running', text: '' }; r.activity = '작업 전 파일을 저장하는 중'; publish();
    let saved: SavedSnapshot;
    try {
      const result = await snapshots.save(p.path, p.policy.secrets);
      saved = result.saved; (r.snapshots ??= []).push(saved); r.snapshotExcluded = result.excluded;
      publish();
    } catch (e) {
      developers.delete(p.id); p.developer.status = 'failed';
      p.snapshotNotice = `작업 전 파일을 저장하지 못해 개발을 시작하지 않았습니다: ${e instanceof Error ? e.message : String(e)}`;
      r.activity = ''; publish(); return p.snapshotNotice;
    }
    return new Promise(resolve => {
      let finished = false;
      const finish = async (reason?: string) => {
        if (finished) return; finished = true; invalidate(p);
        try { await snapshots.finish(saved.id, p.path); }
        catch (e) { p.snapshotNotice = `작업 뒤 파일 상태를 기록하지 못했습니다. 되돌릴 때 모든 변경을 다시 확인합니다: ${e instanceof Error ? e.message : String(e)}`; }
        developers.delete(p.id);
        p.developer!.status = reason ? 'failed' : 'done'; r.activity = r.status === 'running' ? '팀장이 개발 결과를 확인하는 중' : ''; publish();
        resolve(reason ? `개발 작업 실패: ${reason}\n${p.developer!.text}` : `개발 결과: ${p.developer!.text}`);
      };
      stopWork = () => { void finish('사용자가 중단했습니다.'); };
      if (cancelled || r.status !== 'running') { stopWork(); return; }
      r.activity = '개발이 작업 중'; publish();
      try {
        handle = runner.start({ projectPath: p.path, prompt, role: 'developer', policy: structuredClone(p.policy!), ...access(p, r, 'developer', () => !finished) }, event => {
          if (finished || r.status !== 'running') return;
          if (event.type === 'text') p.developer!.text += event.text;
          if (event.type === 'activity') r.activity = `개발: ${event.text}`;
          if (event.type === 'done') void finish();
          else if (event.type === 'failed') void finish(event.reason);
          else publish();
        });
      } catch (e) { void finish(e instanceof Error ? e.message : '개발을 시작하지 못했습니다.'); }
    });
  }

  async function restore(p: Project, action: Extract<Action, { type: 'previewRestore' | 'confirmRestore' }>): Promise<Result> {
    restoring.add(p.id);
    try {
      if (action.type === 'previewRestore') {
        if (!p.replies.some(r => r.snapshots?.some(s => s.id === action.snapshotId))) return { ok: false, reason: '저장 상태가 없거나 30일이 지나 정리되었습니다.' };
        p.restorePreview = await snapshots.preview(action.snapshotId, p.path, p.policy?.secrets ?? []);
      } else {
        if (p.restorePreview?.token !== action.token) return { ok: false, reason: '파일 목록을 다시 확인해 주세요.' };
        const reply = p.replies.find(r => r.snapshots?.some(s => s.id === p.restorePreview!.snapshotId))!;
        const result = await snapshots.restore(action.token, p.path, p.policy?.secrets ?? [], action.overwrite);
        if (result.preview) p.restorePreview = result.preview;
        else {
          delete p.restorePreview;
          if (result.undo) (reply.snapshots ??= []).push(result.undo);
          p.snapshotNotice = result.skipped?.length ? `쓰지 않은 파일: ${result.skipped.join(', ')}` : '작업 전으로 되돌렸습니다. 되돌린 것을 다시 되돌릴 수도 있습니다.';
        }
      }
      publish(); return { ok: true };
    } catch (e) { return { ok: false, reason: `되돌리기를 준비하거나 마치지 못했습니다: ${e instanceof Error ? e.message : String(e)}` }; }
    finally { restoring.delete(p.id); }
  }

  function update(p: Project, r: Reply, event: Progress) {
    if (r.status !== 'running') return;
    if (event.type === 'text') r.text += event.text;
    if (event.type === 'activity') r.activity = event.text;
    if (event.type === 'session') p.sessionId = event.sessionId;
    if (event.type === 'done' || event.type === 'failed') {
      r.status = event.type === 'done' ? 'done' : 'failed';
      r.activity = '';
      if (event.type === 'failed') r.reason = event.reason;
      running.delete(p.id); invalidate(p); developers.get(p.id)?.stop();
    }
    publish();
  }
  function act(action: Action): Result | Promise<Result> {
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
    if (restoring.has(p.id)) return { ok: false, reason: '파일 상태를 확인하거나 되돌리는 중입니다.' };
    if (action.type === 'previewRestore' || action.type === 'confirmRestore') {
      if (p.replies.some(r => r.status === 'running') || developers.has(p.id)) return { ok: false, reason: '작업을 마치거나 중단한 뒤 되돌려 주세요.' };
      return restore(p, action);
    }
    if (action.type === 'confirmPolicy') {
      if (p.replies.some(r => r.status === 'running') || developers.has(p.id)) return { ok: false, reason: '작업을 마친 뒤 목록을 바꿔 주세요.' };
      if (!['paid', 'services', 'secrets'].every(key => action.confirmed[key as keyof Policy] === true && Array.isArray(action.policy[key as keyof Policy]) && action.policy[key as keyof Policy].every(v => typeof v === 'string' && !!v.trim()))) return { ok: false, reason: '목록이 없더라도 세 항목을 모두 직접 확인해 주세요.' };
      p.policy = structuredClone(action.policy); publish(); return { ok: true };
    }
    if (action.type === 'answerPermission') {
      const request = p.permissions?.find(q => q.id === action.requestId && q.answer === 'pending');
      const settle = request && waiting.get(request.id);
      if (!request || !settle) return { ok: false, reason: '이미 답했거나 무효가 된 허락 요청입니다.' };
      request.answer = action.allow ? 'allow' : 'deny'; request.answeredAt = now(); waiting.delete(request.id);
      if (p.developer) p.developer.status = 'running'; publish();
      settle({ allowed: action.allow, reason: action.allow ? '사용자가 이번 실행을 허락했습니다.' : '사용자가 이번 실행을 거절했습니다.' });
      return { ok: true };
    }
    const active = p.replies.find(r => r.status === 'running');
    if (action.type === 'stop') {
      if (!active) return { ok: false, reason: '진행 중인 답변이 없습니다.' };
      active.status = 'stopped'; active.activity = ''; invalidate(p); developers.get(p.id)?.stop(); publish();
      const handle = running.get(p.id); running.delete(p.id); handle?.stop(); return { ok: true };
    }
    if (active) return { ok: false, reason: '팀장이 답하고 있습니다. 끝날 때까지 기다리거나 중단해 주세요.' };
    if (developers.has(p.id)) return { ok: false, reason: '작업 뒤 파일 상태를 저장하는 중입니다.' };
    delete p.restorePreview;
    if (!action.text.trim()) return { ok: false, reason: '보낼 말을 적어 주세요.' };
    const r: Reply = { id: randomUUID(), prompt: action.text.trim(), text: '', activity: '답변 준비 중', status: 'running', createdAt: now() };
    p.replies.push(r); publish();
    try {
      const handle = runner.start({ projectPath: p.path, prompt: r.prompt, sessionId: p.sessionId, role: 'leader', ...access(p, r, 'leader'), delegate: prompt => delegate(p, r, prompt) }, event => update(p, r, event));
      if (r.status === 'running') running.set(p.id, handle);
    } catch (e) { update(p, r, { type: 'failed', reason: e instanceof Error ? e.message : '팀장을 시작하지 못했습니다.' }); }
    return { ok: true };
  }
  return { act, getState, subscribe(fn: (state: State) => void) { listeners.add(fn); return () => { listeners.delete(fn); }; } };
}
