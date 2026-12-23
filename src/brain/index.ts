import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join, relative, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createSnapshots } from './snapshots.js';
import type { Preview, SavedSnapshot } from './snapshots.js';
import { atomicWrite } from '../storage.js';
import { inspectTool } from '../runner/guard.js';
import { selection, codexBlocked } from '../models.js';
import type { EmployeeSettings, Engine, ModelChoice } from '../models.js';
import type { Tokens, Limits } from '../runner/types.js';
import { employeeNames } from '../runner/types.js';
import { createMemos } from './memos.js';
import { createFlow, idleEmployees } from './flow.js';
import type { Task, Employees } from './flow.js';
import type { Policy, ToolResult, Role } from '../runner/types.js';
import type { Runner, Running } from '../runner/types.js';

export type Reply = {
  id: string; prompt: string; text: string; activity: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'stopped'; reason?: string; createdAt: string;
  sessionId?: string; phase?: 'planning' | 'work' | 'report'; repairs?: number; remainingTasks?: string[]; pausedFiles?: string[]; question?: string;
  recovery?: boolean; resumed?: boolean; tasks?: Task[]; flowNotice?: string; direct?: Role; answerTo?: string;
  limit?: { id?: string; engine: Engine; resetsAt?: number; ready?: boolean };
  snapshots?: SavedSnapshot[]; snapshotExcluded?: string[];
};
export type Permission = { id: string; replyId: string; employee: string; tool: string; input: Record<string, unknown>; command: string; reason: string; requestedAt: string; answeredAt?: string; answer: 'pending' | 'allow' | 'deny' | 'invalid' };
const initialNames: Record<Role, string> = { leader: '밤비', researcher: '부엉', developer: '토리', tester: '깡총', reviewer: '나비' };
export type Project = { employeeSettings?: EmployeeSettings; usage?: Partial<Record<Role, Tokens>>; limits?: Partial<Record<Engine, Limits>>; employeeNames?: Record<Role, string>; id: string; name: string; path: string; sessionId?: string; replies: Reply[]; policy?: Policy; restorePreview?: Preview; snapshotNotice?: string; permissions?: Permission[]; employees?: Employees; instructionQueue?: string[]; queueNotice?: string; memos?: Partial<Record<Role, string>> };
export type OfficeNotification = { id: string; projectId: string; replyId: string; kind: 'permission' | 'review' | 'blocked' | 'done'; title: string; body: string };
export type State = { claudeLimit?: { resetsAt?: number; ready?: boolean }; projects: Project[]; selectedProjectId?: string; employeeLimit: number; notificationGuideSeen?: boolean; notifications?: OfficeNotification[]; background?: { working: number; waiting: number; unfinished: boolean }; notificationTarget?: { id: string; projectId: string; replyId: string } };
export type Action =
  | { type: 'answerLimit'; projectId: string; replyId: string; taskId: string; useClaude: boolean }
  | { type: 'setEmployee'; projectId: string; employee: Role; engine: Engine; model?: ModelChoice }
  | { type: 'checkRuns' }
  | { type: 'answerRecovery'; projectId: string; replyId: string; resume: boolean }
  | { type: 'acknowledgeNotifications' }
  | { type: 'viewConversation'; projectId?: string; employee?: Role }
  | { type: 'openConversation'; projectId: string; replyId: string }
  | { type: 'addProject'; path: string }
  | { type: 'setEmployeeLimit'; limit: number }
  | { type: 'renameEmployee'; projectId: string; employee: Role; name: string }
  | { type: 'removeProject'; projectId: string }
  | { type: 'saveMemo'; projectId: string; employee: Role; text: string }
  | { type: 'selectProject'; projectId: string }
  | { type: 'say'; projectId: string; text: string; first?: boolean }
  | { type: 'cancelInstruction'; projectId: string; replyId: string }
  | { type: 'firstInstruction'; projectId: string; replyId: string }
  | { type: 'stop'; projectId: string }
  | { type: 'tellEmployee'; projectId: string; employee: Role; text: string; interrupt?: boolean }
  | { type: 'stopEmployee'; projectId: string; employee: Role }
  | { type: 'clearHistory'; projectId: string; confirmed: boolean }
  | { type: 'confirmPolicy'; projectId: string; policy: Policy; confirmed: { paid: boolean; services: boolean; secrets: boolean } }
  | { type: 'previewRestore'; projectId: string; snapshotId: string }
  | { type: 'confirmRestore'; projectId: string; token: string; overwrite: boolean }
  | { type: 'answerPermission'; projectId: string; requestId: string; allow: boolean };
export type Result = { ok: true } | { ok: false; reason: string };

export function createBrain({ dataDir, runner, now }: { dataDir: string; runner: Runner; now: () => string }) {
  const file = join(dataDir, 'office.json');
  let state: State = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { projects: [], employeeLimit: 3 };
  state.employeeLimit ??= 3;
  const snapshots = createSnapshots(dataDir, now);
  const memos = createMemos(dataDir);
  const restoring = new Set<string>();
  const listeners = new Set<(state: State) => void>();
  const waiting = new Map<string, (result: ToolResult) => void>();
  const flows = new Map<string, ReturnType<typeof createFlow>>();
  let viewing: { projectId?: string; employee?: Role } = {};
  let notifications: OfficeNotification[] = [];
  const noticed = new Set<string>();
  // 지난 완료 기록은 앱을 다시 켤 때 알리지 않는다.
  for (const p of state.projects) {
    for (const q of p.permissions ?? []) noticed.add(q.id);
    for (const r of p.replies) {
      if (['done', 'failed', 'stopped'].includes(r.status)) noticed.add(r.id);
      if (r.limit) noticed.add(r.limit.id ?? `${r.id}:limited`);
      for (const t of r.tasks ?? []) if (t.limited) noticed.add(t.limited.id ?? `${t.id}:limited`);
    }
  }
  const save = () => {
    const { notifications, background, notificationTarget, ...saved } = state;
    atomicWrite(file, { ...saved, projects: state.projects.map(({ memos, ...project }) => project) });
  };
  const getState = (): State => structuredClone({ ...state, notifications, background: {
    working: occupied.size,
    waiting: state.projects.reduce((n, p) => n + (p.permissions ?? []).filter(q => q.answer === 'pending').length, 0),
    unfinished: flows.size > 0 || state.projects.some(p => p.replies.some(r => ['running', 'queued'].includes(r.status)) || !!p.instructionQueue?.length),
  } });
  const publish = () => {
    notifications = [];
    const notify = (p: Project, id: string, replyId: string, kind: OfficeNotification['kind']) => {
      if (noticed.has(id)) return;
      noticed.add(id);
      if (viewing.projectId === p.id && viewing.employee === 'leader') return;
      const text = { permission: '실행 허락이 필요합니다', review: '확인해 주실 일이 있습니다', blocked: '작업이 막혀 멈췄습니다', done: '작업이 끝났습니다' }[kind];
      notifications.push({ id, projectId: p.id, replyId, kind, title: 'Space', body: text });
    };
    for (const p of state.projects) {
      for (const q of p.permissions ?? []) if (q.answer === 'pending') notify(p, q.id, q.replyId, 'permission');
      for (const r of p.replies) {
        if (r.limit) notify(p, r.limit.id ?? `${r.id}:limited`, r.id, 'blocked');
        for (const t of r.tasks ?? []) if (t.limited) notify(p, t.limited.id ?? `${t.id}:limited`, r.id, 'blocked');
        if (r.status === 'failed' || (r.status === 'done' && r.tasks?.some(t => t.status === 'failed'))) notify(p, r.id, r.id, 'blocked');
        else if (r.status === 'done') notify(p, r.id, r.id, r.question ? 'review' : 'done');
      }
    }
    save(); for (const fn of listeners) fn(getState());
  };
  for (const p of state.projects) for (const r of p.replies) if (r.status === 'running') {
    markRecovery(r);
  }
  for (const p of state.projects) {
    p.employeeNames ??= { ...initialNames };
    delete p.restorePreview;
    for (const r of p.replies) if (r.snapshots) r.snapshots = r.snapshots.filter(s => Date.parse(now()) - Date.parse(s.createdAt) < 30 * 86400000);
    p.memos = Object.fromEntries((Object.keys(employeeNames) as Role[]).map(role => [role, memos.read(p.id, role)]));
    p.employees ??= idleEmployees();
    for (const employee of Object.values(p.employees)) if (['running', 'queued', 'waiting'].includes(employee.status)) employee.status = 'stopped';
    for (const reply of p.replies) for (const task of reply.tasks ?? []) if (reply.recovery && ['running', 'queued', 'waiting'].includes(task.status)) task.status = 'stopped';
    for (const request of p.permissions ?? []) if (request.answer === 'pending') { request.answer = 'invalid'; request.answeredAt = now(); }
  }
  save();

  function markRecovery(r: Reply) {
    r.recovery = true; r.status = 'stopped'; r.activity = '';
    r.reason = r.limit ? 'Claude 한도가 차 모든 프로젝트의 Claude 일을 멈췄습니다.' : '일이 멈췄습니다. 이어서 할까요?';
    r.remainingTasks = r.tasks?.filter(t => ['running', 'queued', 'waiting', 'stopped'].includes(t.status)).map(t => t.id);
    if (r.phase === 'planning' && r.tasks) r.phase = 'work';
  }

  // 실행기 시작과 허락 답 전달만 줄 세운다. 실행기의 실제 정지는 가정하지 않는다.
  const permissionSeats = new Map<string, { pause(): void; resume(run: () => void, cancel: () => void): void }>();
  const occupied = new Set<object>();
  const sessions = new Map<string, object>();
  const runs = new Set<{ engine: Engine; check(): void; limited(resetsAt?: number): void }>();
  const seatQueue: { owner: object; run(): void }[] = [];
  let drainingSeats = false;
  function drainSeats() {
    if (drainingSeats) return;
    drainingSeats = true;
    try {
      while (occupied.size < state.employeeLimit && seatQueue.length) {
        const next = seatQueue.shift()!;
        occupied.add(next.owner); next.run();
      }
    } finally { drainingSeats = false; }
  }
  function limitedRunner(p: Project, r: Reply): Runner {
    return { start(input, emit) {
      const owner = {}, role = input.role!, key = `${p.id}:${role}`;
      const engine = input.engine ?? selection(p.employeeSettings, role).engine;
      let closed = false, handle: Running | undefined, session = input.sessionId;
      const claim = (id: string) => {
        if (sessions.has(id) && sessions.get(id) !== owner) return false;
        if (session && sessions.get(session) === owner) sessions.delete(session);
        session = id; sessions.set(id, owner); return true;
      };
      const run = { engine, limited(resetsAt?: number) {
        if (closed) return;
        stop(); emit({ type: 'limited', ...(resetsAt !== undefined ? { resetsAt } : {}) });
      }, check() {
        if (!closed && handle?.alive && !handle.alive()) { stop(); emit({ type: 'interrupted' }); }
      } };
      runs.add(run);
      const pendingAnswers: { run(): void; cancel(): void }[] = [];
      const messages: [string, string][] = [];
      const status = (value: 'queued' | 'running') => {
        p.employees![role].status = value;
        r.activity = `${employeeNames[role]}이 ${value === 'queued' ? '차례를 기다리는 중' : '작업 중'}`;
        const task = r.tasks?.find(t => t.employee === role && ['queued', 'running', 'waiting'].includes(t.status));
        if (task) task.status = value;
        publish();
      };
      const release = () => { occupied.delete(owner); drainSeats(); };
      const enter = (run: () => void) => {
        if (closed) return;
        seatQueue.push({ owner, run() { if (!closed) { status('running'); run(); } } });
        status('queued');
        drainSeats();
      };
      const stop = () => {
        if (closed) return;
        closed = true; runs.delete(run);
        if (session && sessions.get(session) === owner) sessions.delete(session);
        for (let i = seatQueue.length - 1; i >= 0; i--) if (seatQueue[i].owner === owner) seatQueue.splice(i, 1);
        if (permissionSeats.get(key) === seat) permissionSeats.delete(key);
        for (const answer of pendingAnswers.splice(0)) answer.cancel();
        handle?.stop(); release();
      };
      const resume = (run: () => void, cancel: () => void) => {
        if (closed) { cancel(); return; }
        if (occupied.has(owner)) { status('running'); run(); return; }
        pendingAnswers.push({ run, cancel });
        if (pendingAnswers.length === 1) enter(() => { for (const answer of pendingAnswers.splice(0)) answer.run(); });
      };
      const seat = { pause: release, resume };
      enter(() => {
        if (engine === 'claude' && state.claudeLimit && !state.claudeLimit.ready) { run.limited(state.claudeLimit.resetsAt); return; }
        permissionSeats.set(key, seat);
        try {
          if (session && !claim(session)) { stop(); emit({ type: 'failed', reason: '이 대화는 이미 다른 곳에서 열려 있습니다.' }); return; }
          const chosen = selection(p.employeeSettings, role);
          const engine = input.engine ?? chosen.engine;
          if (engine === 'codex' && !['researcher', 'reviewer'].includes(role)) throw new Error(role === 'leader' ? '팀장은 Claude만 씁니다.' : codexBlocked);
          const started = runner.start({ ...input, engine }, event => {
            if (closed) return;
            if (event.type === 'usage') {
              const usage = (p.usage ??= {})[role] ??= { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
              for (const key of ['input', 'output', 'cacheRead', 'cacheCreation'] as const) if (Number.isFinite(event.tokens[key]) && event.tokens[key] >= 0) usage[key] += event.tokens[key];
            }
            if (event.type === 'limits') (p.limits ??= {})[engine] = { ...p.limits[engine], ...structuredClone(event.limits) };
            if (event.type === 'session' && !claim(event.sessionId)) { stop(); emit({ type: 'failed', reason: '이 대화는 이미 다른 곳에서 열려 있습니다.' }); return; }
            if (event.type === 'limited') {
              if (engine === 'claude') {
                state.claudeLimit = { ...(event.resetsAt !== undefined ? { resetsAt: event.resetsAt } : {}) };
                for (const other of [...runs]) if (other.engine === 'claude') other.limited(event.resetsAt);
              } else { stop(); emit(event); }
              publish(); return;
            }
            if (event.type === 'done' || event.type === 'failed' || event.type === 'interrupted') stop();
            emit(event);
          });
          handle = started;
          if (closed) started.stop();
          else for (const [id, text] of messages) started.send(id, text);
        } catch (e) { stop(); emit({ type: 'failed', reason: e instanceof Error ? e.message : String(e) }); }
      });
      return { stop, send(id, text) { if (closed) return; if (handle) handle.send(id, text); else messages.push([id, text]); } };
    } };
  }

  function invalidate(p: Project, role?: Role) {
    for (const request of p.permissions ?? []) if (request.answer === 'pending' && (!role || request.employee === employeeNames[role])) {
      request.answer = 'invalid'; request.answeredAt = now();
      const settle = waiting.get(request.id); waiting.delete(request.id);
      settle?.({ allowed: false, reason: '작업이 중단되어 허락 요청이 무효가 되었습니다.' });
    }
  }
  function access(p: Project, r: Reply, role: Role, isActive = () => true) {
    const inspect = (tool: string, input: Record<string, unknown>) => r.status === 'running' && isActive()
      ? inspectTool(p.path, tool, input, role, p.policy)
      : { decision: { allowed: false, reason: '끝나거나 중단된 작업입니다.' } };
    return { inspect, denied(tool: string, input: Record<string, unknown>, reason: string) {
      if (r.status !== 'running' || !isActive()) return;
      (p.permissions ??= []).push({ id: randomUUID(), replyId: r.id, employee: employeeNames[role], tool, input: structuredClone(input), command: typeof input.command === 'string' ? input.command : JSON.stringify(input), reason, requestedAt: now(), answeredAt: now(), answer: 'deny' });
      publish();
    }, authorize: async (tool: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> => {
      if (r.status !== 'running' || signal?.aborted) return { allowed: false, reason: '중단된 작업입니다.' };
      const { decision } = inspect(tool, input);
      if (decision.allowed || decision.mode !== 'ask') return decision;
      const request: Permission = { id: randomUUID(), replyId: r.id, employee: employeeNames[role], tool, input: structuredClone(input), command: typeof input.command === 'string' ? input.command : JSON.stringify(input), reason: decision.reason, requestedAt: now(), answer: 'pending' };
      return new Promise(resolve => {
        const seat = permissionSeats.get(`${p.id}:${role}`)!;
        const finish = (result: ToolResult) => {
          const deliver = (value: ToolResult) => { signal?.removeEventListener('abort', abort); resolve(signal?.aborted ? { allowed: false, reason: '실행이 중단되었습니다.' } : value); };
          if (r.status === 'running' && isActive())
            seat.resume(() => deliver(result), () => deliver({ allowed: false, reason: '중단된 작업입니다.' }));
          else deliver(result);
        };
        const abort = () => {
          if (request.answer !== 'pending') return;
          request.answer = 'invalid'; request.answeredAt = now(); waiting.delete(request.id);
          p.employees![role].status = 'queued';
          const task = r.tasks?.find(t => t.employee === role && t.status === 'waiting'); if (task) task.status = 'queued'; publish();
          finish({ allowed: false, reason: '실행이 중단되어 허락 요청이 무효가 되었습니다.' });
        };
        waiting.set(request.id, finish);
        signal?.addEventListener('abort', abort, { once: true });
        (p.permissions ??= []).push(request);
        p.employees![role].status = 'waiting';
        const task = r.tasks?.find(t => t.employee === role && t.status === 'running'); if (task) task.status = 'waiting';
        r.activity = `${employeeNames[role]}이 허락을 기다리는 중`; seat.pause(); publish();
      });
    } };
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

  function saveMemo(p: Project, role: Role, text: string) {
    (p.memos ??= {})[role] = memos.write(p.id, role, text);
    publish();
  }
  function start(p: Project, r: Reply) {
    delete p.restorePreview;
    r.status = 'running'; r.activity = '답변 준비 중';
    const flow = createFlow({ p, r, runner: limitedRunner(p, r), snapshots, remember: (role, text) => saveMemo(p, role, [p.memos?.[role], text].filter(Boolean).join('\n')), access: (role, active) => access(p, r, role, active), publish, invalidate: role => invalidate(p, role), complete: () => {
      flows.delete(p.id);
      if (r.status === 'done' && r.question) p.queueNotice = `답을 기다립니다: ${r.question}`;
      else drain(p);
    } });
    flows.set(p.id, flow); publish(); flow.start();
  }
  function drain(p: Project) {
    if (flows.has(p.id) || p.queueNotice || p.replies.some(r => r.recovery) || restoring.has(p.id)) return;
    const id = p.instructionQueue?.shift();
    if (id) start(p, p.replies.find(r => r.id === id)!);
  }
  function first(p: Project, r: Reply) {
    const queue = p.instructionQueue ??= [];
    p.instructionQueue = queue.filter(id => id !== r.id);
    const active = p.replies.find(reply => reply.status === 'running');
    if (active) {
      active.remainingTasks = active.tasks?.filter(t => ['running', 'waiting', 'queued'].includes(t.status)).map(t => t.id);
      if (active.phase === 'planning' && active.tasks) active.phase = 'work';
      active.status = 'stopped'; active.reason = '먼저 할 지시를 마치면 이어 갑니다. 이미 고친 파일은 남아 있습니다.';
      p.instructionQueue.unshift(active.id);
    }
    p.instructionQueue.unshift(r.id);
    delete p.queueNotice;
    if (active) { invalidate(p); flows.get(p.id)?.stop(); }
    drain(p); publish();
  }

  function act(action: Action): Result | Promise<Result> {
    if (action.type === 'checkRuns') {
      if (state.claudeLimit?.resetsAt !== undefined && Date.parse(now()) >= state.claudeLimit.resetsAt * 1000) {
        state.claudeLimit.ready = true;
        for (const p of state.projects) for (const r of p.replies) if (r.limit) { r.limit.ready = true; r.reason = 'Claude 한도가 풀리는 시각이 지났습니다. 이어서 할까요?'; }
      }
      for (const run of [...runs]) run.check(); publish(); return { ok: true }; }
    if (action.type === 'acknowledgeNotifications') { state.notificationGuideSeen = true; publish(); return { ok: true }; }
    if (action.type === 'viewConversation') {
      viewing = { projectId: action.projectId, employee: action.employee }; return { ok: true };
    }
    if (action.type === 'setEmployeeLimit') {
      if (!Number.isInteger(action.limit) || action.limit < 1 || action.limit > 5) return { ok: false, reason: '동시에 일할 직원은 1~5명으로 골라 주세요.' };
      state.employeeLimit = action.limit; drainSeats(); publish(); return { ok: true };
    }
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
      const p: Project = { id: randomUUID(), name: basename(folder), path: folder, replies: [], employees: idleEmployees(), employeeNames: { ...initialNames }, memos: Object.fromEntries(Object.keys(employeeNames).map(role => [role, ''])) };
      state.projects.push(p); state.selectedProjectId = p.id; publish(); return { ok: true };
    }
    const p = state.projects.find(p => p.id === action.projectId);
    if (!p) return { ok: false, reason: '프로젝트를 먼저 골라 주세요.' };
    if (action.type === 'answerLimit') {
      const r = p.replies.find(r => r.id === action.replyId), t = r?.tasks?.find(t => t.id === action.taskId && t.limited && !t.limited.waiting);
      if (!r || !t) return { ok: false, reason: '이미 답했거나 한도를 기다리는 작업입니다.' };
      if (action.useClaude && state.claudeLimit && !state.claudeLimit.ready) return { ok: false, reason: 'Claude 한도가 풀리기를 기다려 주세요.' };
      if (flows.get(p.id)?.answerLimit(t.id, action.useClaude)) return { ok: true };
      if (flows.has(p.id)) return { ok: false, reason: '멈춘 작업을 정리하는 중입니다.' };
      if (action.useClaude) { delete t.limited; delete t.sessionId; t.engine = 'claude'; t.model = selection({ [t.employee]: { engine: 'claude' } }, t.employee, t.difficulty).model; }
      else t.limited!.waiting = true;
      if (action.useClaude && !r.tasks?.some(t => t.limited)) { delete r.recovery; r.resumed = true; start(p, r); }
      publish(); return { ok: true };
    }
    if (action.type === 'answerRecovery') {
      const r = p.replies.find(r => r.id === action.replyId && r.recovery);
      if (!r || flows.has(p.id)) return { ok: false, reason: '멈춘 작업을 정리하는 중이거나 이미 답했습니다.' };
      if (action.resume && (r.tasks?.some(t => t.limited && (!t.limited.waiting || (t.limited.resetsAt !== undefined && Date.parse(now()) < t.limited.resetsAt * 1000))) || (r.limit && state.claudeLimit?.resetsAt !== undefined && !state.claudeLimit.ready))) return { ok: false, reason: '한도에 대한 답이나 풀리는 시각을 기다립니다.' };
      // shortcut: <사용자 미확인> 풀리는 시각을 모르면 사용자가 이어 하기를 눌렀을 때만 다시 시도한다.
      if (action.resume && r.limit && state.claudeLimit?.resetsAt === undefined) state.claudeLimit = { ready: true };
      if (action.resume) { for (const t of r.tasks ?? []) if (t.limited?.waiting) delete t.limited; delete r.limit; }
      delete r.recovery; delete r.reason;
      if (action.resume) { r.resumed = true; start(p, r); }
      else { delete r.limit; for (const t of r.tasks ?? []) delete t.limited; r.reason = '사용자가 이어 하지 않아 중단되었습니다.'; delete r.remainingTasks; drain(p); publish(); }
      return { ok: true };
    }
    if (action.type === 'setEmployee') {
      if (!Object.hasOwn(employeeNames, action.employee) || !['claude', 'codex'].includes(action.engine) || (action.model !== undefined && !['good', 'light'].includes(action.model))) return { ok: false, reason: '직원, 실행 도구와 모델을 확인해 주세요.' };
      if (action.engine === 'codex' && !['researcher', 'reviewer'].includes(action.employee)) return { ok: false, reason: action.employee === 'leader' ? '팀장은 Claude만 씁니다.' : codexBlocked };
      if (flows.has(p.id)) return { ok: false, reason: '일을 마친 뒤 기본값을 바꿔 주세요.' };
      (p.employeeSettings ??= {})[action.employee] = { engine: action.engine, ...(action.engine === 'claude' && action.model ? { model: action.model } : {}) };
      publish(); return { ok: true };
    }
    if (action.type === 'renameEmployee') {
      const name = action.name.trim();
      if (!Object.hasOwn(employeeNames, action.employee) || !name || [...name].length > 12) return { ok: false, reason: '직원 이름은 1~12자로 적어 주세요.' };
      (p.employeeNames ??= { ...initialNames })[action.employee] = name; publish(); return { ok: true };
    }
    if (action.type === 'saveMemo') {
      if (!Object.hasOwn(employeeNames, action.employee) || typeof action.text !== 'string') return { ok: false, reason: '직원과 메모를 확인해 주세요.' };
      saveMemo(p, action.employee, action.text); return { ok: true };
    }
    if (action.type === 'openConversation') {
      if (!p.replies.some(r => r.id === action.replyId)) return { ok: false, reason: '대화를 찾을 수 없습니다.' };
      state.selectedProjectId = p.id; state.notificationTarget = { id: randomUUID(), projectId: p.id, replyId: action.replyId }; publish(); return { ok: true };
    }
    if (action.type === 'selectProject') { state.selectedProjectId = p.id; delete state.notificationTarget; publish(); return { ok: true }; }
    // shortcut: <사용자 미확인> 시각 없는 한도에서 모든 이어 하기를 거절했다면 새 지시를 명시한 때만 다시 시도한다.
    if (state.claudeLimit && !state.claudeLimit.ready && state.claudeLimit.resetsAt === undefined && (action.type === 'say' || (action.type === 'tellEmployee' && selection(p.employeeSettings, action.employee).engine === 'claude')) && action.text.trim() && !state.projects.some(project => project.replies.some(r => r.limit && r.recovery))) state.claudeLimit.ready = true;
    if (state.claudeLimit && !state.claudeLimit.ready && (action.type === 'say' || (action.type === 'tellEmployee' && selection(p.employeeSettings, action.employee).engine === 'claude'))) return { ok: false, reason: 'Claude 한도가 풀리기를 기다려 주세요.' };
    if (restoring.has(p.id)) return { ok: false, reason: '파일 상태를 확인하거나 되돌리는 중입니다.' };
    if (p.replies.some(r => r.recovery) && ['say', 'tellEmployee', 'firstInstruction', 'clearHistory', 'removeProject', 'previewRestore', 'confirmRestore'].includes(action.type)) return { ok: false, reason: '멈춘 일을 이어서 할지 먼저 답해 주세요.' };
    if (action.type === 'removeProject') {
      if (flows.has(p.id) || p.replies.some(r => r.status === 'running') || p.instructionQueue?.length) return { ok: false, reason: '일을 마치거나 기다리는 지시를 취소한 뒤 빼 주세요.' };
      state.projects = state.projects.filter(project => project.id !== p.id);
      if (state.selectedProjectId === p.id) state.selectedProjectId = state.projects[0]?.id;
      publish(); return { ok: true };
    }
    if (action.type === 'previewRestore' || action.type === 'confirmRestore') {
      if (p.replies.some(r => r.status === 'running') || flows.has(p.id)) return { ok: false, reason: '작업을 마치거나 중단한 뒤 되돌려 주세요.' };
      return restore(p, action);
    }
    if (action.type === 'cancelInstruction' || action.type === 'firstInstruction') {
      const r = p.replies.find(r => r.id === action.replyId);
      if (!r || !p.instructionQueue?.includes(r.id)) return { ok: false, reason: '기다리는 지시가 아닙니다.' };
      if (action.type === 'firstInstruction') first(p, r);
      else { p.instructionQueue = p.instructionQueue.filter(id => id !== r.id); r.status = 'stopped'; r.reason = '기다리던 지시를 취소했습니다.'; publish(); }
      return { ok: true };
    }
    if (action.type === 'confirmPolicy') {
      if (p.replies.some(r => r.status === 'running') || flows.has(p.id)) return { ok: false, reason: '작업을 마친 뒤 목록을 바꿔 주세요.' };
      if (!['paid', 'services', 'secrets'].every(key => action.confirmed[key as keyof Policy] === true && Array.isArray(action.policy[key as keyof Policy]) && action.policy[key as keyof Policy].every(v => typeof v === 'string' && !!v.trim()))) return { ok: false, reason: '목록이 없더라도 세 항목을 모두 직접 확인해 주세요.' };
      p.policy = structuredClone(action.policy); publish(); return { ok: true };
    }
    if (action.type === 'answerPermission') {
      const request = p.permissions?.find(q => q.id === action.requestId && q.answer === 'pending');
      const settle = request && waiting.get(request.id);
      if (!request || !settle) return { ok: false, reason: '이미 답했거나 무효가 된 허락 요청입니다.' };
      request.answer = action.allow ? 'allow' : 'deny'; request.answeredAt = now(); waiting.delete(request.id);
      const role = (Object.keys(employeeNames) as Role[]).find(role => employeeNames[role] === request.employee)!;
      p.employees![role].status = 'queued';
      const task = p.replies.find(r => r.id === request.replyId)?.tasks?.find(t => t.employee === role && t.status === 'waiting'); if (task) task.status = 'queued';
      settle({ allowed: action.allow, reason: action.allow ? '사용자가 이번 실행을 허락했습니다.' : '사용자가 이번 실행을 거절했습니다.' });
      publish();
      return { ok: true };
    }
    const active = p.replies.find(r => r.status === 'running');
    if (action.type === 'clearHistory') {
      if (active || flows.has(p.id)) return { ok: false, reason: '일하는 중에는 기록을 지울 수 없습니다.' };
      if (!action.confirmed) return { ok: false, reason: '대화와 작업 기록, 되돌리기용 저장 상태도 함께 지워집니다. 확인해 주세요.' };
      restoring.add(p.id);
      return (async (): Promise<Result> => {
        try {
          await snapshots.remove(p.replies.flatMap(r => r.snapshots ?? []).map(s => s.id));
          p.replies = []; p.permissions = []; p.employees = idleEmployees(); p.instructionQueue = []; delete p.queueNotice;
          delete p.sessionId; delete p.restorePreview; delete p.snapshotNotice;
          publish(); return { ok: true };
        } finally { restoring.delete(p.id); }
      })();
    }
    if (action.type === 'stopEmployee' || action.type === 'tellEmployee') {
      if (!Object.hasOwn(employeeNames, action.employee) || action.employee === 'leader') return { ok: false, reason: '팀장 외의 직원을 골라 주세요.' };
      if (action.type === 'tellEmployee' && !action.text.trim()) return { ok: false, reason: '보낼 말을 적어 주세요.' };
      const flow = flows.get(p.id);
      if (flow?.direct(action.employee, action.type === 'tellEmployee' ? action.text.trim() : undefined, action.type === 'tellEmployee' && action.interrupt)) return { ok: true };
      if (action.type === 'stopEmployee') return { ok: false, reason: '이 직원은 일하는 중이 아닙니다.' };
      if (active || flow) return { ok: false, reason: '진행 중인 작업을 마친 뒤 이 직원에게 지시해 주세요.' };
      if (!p.policy) return { ok: false, reason: '프로젝트의 세 목록을 먼저 확인해 주세요.' };
    }
    if (action.type === 'stop') {
      if (!active) return { ok: false, reason: '진행 중인 답변이 없습니다.' };
      active.status = 'stopped'; active.activity = ''; active.reason = '중단은 이미 고친 파일을 되돌리지 않습니다.'; invalidate(p); flows.get(p.id)?.stop(); publish(); return { ok: true };
    }
    if (action.type !== 'say' && flows.has(p.id)) return { ok: false, reason: '작업 뒤 파일 상태를 저장하는 중입니다.' };
    delete p.restorePreview;
    if (flows.has(p.id) && !action.text.trim()) return { ok: false, reason: '작업 뒤 파일 상태를 저장하는 중입니다.' };
    if (!action.text.trim()) return { ok: false, reason: '보낼 말을 적어 주세요.' };
    const r: Reply = { id: randomUUID(), prompt: action.text.trim(), text: '', activity: '답변 준비 중', status: 'queued', createdAt: now() };
    if (action.type === 'tellEmployee') {
      r.direct = action.employee;
      r.tasks = [{ id: randomUUID(), employee: action.employee, title: r.prompt, prompt: r.prompt, modifiesCode: action.employee === 'developer', ...selection(p.employeeSettings, action.employee), status: 'queued', text: '', direct: true }];
      if (action.employee === 'developer') r.tasks.push({ id: randomUUID(), employee: 'tester', title: '수정 결과 시험', prompt: '수정 결과를 프로그램으로 직접 실행해 시험하세요.', modifiesCode: false, ...selection(p.employeeSettings, 'tester'), status: 'queued', text: '' });
    }
    if (action.type === 'say' && p.queueNotice) r.answerTo = p.replies.findLast(reply => reply.status === 'done' && reply.question)?.id;
    p.replies.push(r);
    if (action.type === 'say' && action.first) first(p, r);
    else if (active || flows.has(p.id)) { (p.instructionQueue ??= []).push(r.id); publish(); }
    else { delete p.queueNotice; start(p, r); }
    return { ok: true };
  }
  return { act, getState, subscribe(fn: (state: State) => void) { listeners.add(fn); return () => { listeners.delete(fn); }; } };
}
