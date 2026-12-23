import { limitFailure, resetTime } from './limits.js';
import { createInterface } from 'node:readline';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { realpathSync } from 'node:fs';
import { secretNames } from './guard.js';
import type { Progress, Report, Runner } from './types.js';
import type { createProcesses } from './processes.js';

const profile = 'space-read';
type ThreadResponse = { thread: { id: string }; activePermissionProfile?: { id: string; extends?: string | null }; approvalPolicy: string; approvalsReviewer: string };
export function codexArguments(projectPath: string, secrets: string[] = []) {
  const readable = [dirname(dirname(process.execPath)), '/System/Library/OpenSSL', '/Library/Developer', '/private/var/db/xcode_select_link', '/private/var/select', join(homedir(), '.gitconfig')];
  const denied = new Set<string>();
  for (const name of [...secretNames, ...secrets]) {
    const pattern = name.replace(/[a-z]/gi, c => `[${c.toLowerCase()}${c.toUpperCase()}]`);
    for (const p of [resolve(projectPath, pattern), join(projectPath, '**', pattern)]) { denied.add(p); denied.add(p + '/**'); }
    try { denied.add(realpathSync(resolve(projectPath, name))); } catch { /* 아직 없는 파일도 이름으로 닫는다 */ }
  }
  const entries = new Map(readable.map(p => [p, 'read']));
  entries.set(projectPath, 'read');
  for (const p of denied) entries.set(p, 'deny');
  // 사용자가 자기 Codex에 붙여 둔 앱, 플러그인, 훅, MCP는 직원에게 넘기지 않는다.
  return ['app-server', '--disable', 'apps', '--disable', 'plugins', '--disable', 'hooks', '-c', 'mcp_servers={}', '-c', `permissions.${profile}={filesystem={":minimal"="read",${[...entries].map(([p, mode]) => `${JSON.stringify(p)}=${JSON.stringify(mode)}`).join(',')}},network={enabled=false}}`, '-c', `default_permissions="${profile}"`];
}
const outputSchema = {
  type: 'object', properties: { passed: { type: 'boolean' }, summary: { type: 'string' }, learned: { type: 'string' }, problems: { type: 'array', items: { type: 'string' } } },
  required: ['passed', 'summary', 'problems', 'learned'], additionalProperties: false,
};
const validReport = (v: Report) => v && typeof v.passed === 'boolean' && typeof v.summary === 'string' && !!v.summary.trim() && Array.isArray(v.problems) && v.problems.every(p => typeof p === 'string') && typeof v.learned === 'string' && Object.keys(v).every(k => ['passed', 'summary', 'problems', 'learned'].includes(k));
function failure(message: string) {
  if (/ENOENT/.test(message)) return 'codex를 찾지 못했습니다. Codex를 설치하고 앱을 다시 열어 주세요.';
  if (/not logged in|login|authenticat|oauth|\b401\b/i.test(message)) return 'Codex에 로그인해야 합니다. 터미널에서 codex를 열어 로그인한 뒤 다시 말해 주세요.';
  return `Codex가 일을 마치지 못했습니다: ${message}`;
}
export function createCodexRunner({ executable, env, processes }: {
  executable?: string; env: NodeJS.ProcessEnv; processes: ReturnType<typeof createProcesses>;
}): Runner {
  return { start(input, emit) {
    let stopped = false, id = 0, finalText = '';
    let resetsAt: number | undefined;
    const tokenTotals = new Map<string, { input: number; output: number; cacheRead: number; cacheCreation: number }>();
    let threadId: string | undefined, turnId: string | undefined;
    let child: ReturnType<typeof processes.spawn> | undefined;
    const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
    let startup: NodeJS.Timeout | undefined;
    const messages: { id: string; text: string }[] = [];
    const steer = () => {
      if (stopped || !threadId || !turnId) return;
      for (const message of messages.splice(0)) {
        void call('turn/steer', { threadId, expectedTurnId: turnId, input: [{ type: 'text', text: message.text, text_elements: [] }] })
          .then(() => { if (!stopped) emit({ type: 'read', messageId: message.id }); }, () => { /* 받아들인 신호가 없으면 전달됨으로 둔다. */ });
      }
    };
    const stop = () => {
      if (stopped) return;
      stopped = true; clearTimeout(startup);
      for (const waiter of pending.values()) waiter.reject(new Error('연결이 끝났습니다.'));
      pending.clear();
      if (child) processes.stop(child);
    };
    const end = (event: Progress) => { if (!stopped) { stop(); emit(event.type === 'limited' ? { ...event, ...resetTime(event.resetsAt ?? resetsAt) } : event); } };
    const send = (message: unknown) => { if (!stopped) child!.stdin.write(JSON.stringify(message) + '\n'); };
    const call = <T = unknown>(method: string, params: unknown): Promise<T> => new Promise((resolve, reject) => {
      if (stopped) { reject(new Error('연결이 끝났습니다.')); return; }
      pending.set(++id, { resolve: value => resolve(value as T), reject }); send({ id, method, params });
    });
    const run = async () => {
      try {
        if (!executable) throw new Error('ENOENT');
        if (!['researcher', 'reviewer'].includes(input.role ?? '')) throw new Error('조사와 검토만 Codex에 맡길 수 있습니다.');
        child = processes.spawn(executable, codexArguments(input.projectPath, input.policy?.secrets), { cwd: input.projectPath, env });
        child.stdin.on('error', error => end({ type: 'failed', reason: failure(error.message) }));
        child.once('error', error => end({ type: 'failed', reason: failure(error.message) }));
        child.once('exit', () => end({ type: 'failed', reason: 'Codex와의 연결이 끊겼습니다. 다시 말해 주세요.' }));
        // shortcut: <사용자 미확인> 시작 응답만 15초 기다린다. 작업 시간에는 제한이 없다.
        startup = setTimeout(() => end({ type: 'failed', reason: 'Codex 시작 응답이 없습니다. 설치와 로그인을 확인해 주세요.' }), 15000);
        createInterface({ input: child.stdout }).on('line', line => {
          if (stopped) return;
          try {
            const m = JSON.parse(line);
            if (m.method && m.id !== undefined) {
              const reason = '조사와 검토는 읽기만 하므로 허락 요청을 거절했습니다.';
              input.denied?.(m.method, m.params ?? {}, reason);
              emit({ type: 'activity', text: `${reason} ${m.params?.command ?? m.method}` });
              if (m.method === 'item/permissions/requestApproval') send({ id: m.id, result: { permissions: {}, scope: 'turn' } });
              else if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(m.method)) send({ id: m.id, result: { decision: 'decline' } });
              else send({ id: m.id, error: { code: -32601, message: reason } });
            } else if (m.id !== undefined) {
              const waiter = pending.get(m.id); pending.delete(m.id);
              if (m.error) {
                if (m.error.data?.codexErrorInfo === 'usageLimitExceeded') { end({ type: 'limited', ...resetTime(resetsAt) }); return; }
                if (m.error.data?.codexErrorInfo) { end({ type: 'failed', reason: failure(m.error.message) }); return; }
                waiter?.reject(new Error(m.error.message));
              } else waiter?.resolve(m.result);
            } else if (m.method === 'account/rateLimits/updated') {
              const limits = m.params.rateLimits;
              const times = ['primary', 'secondary'].map(key => limits[key]).filter(value => value?.usedPercent >= 100 && Number.isFinite(value.resetsAt)).map(value => value.resetsAt);
              resetsAt = times.length ? Math.max(...times) : undefined;
              emit({ type: 'limits', limits: Object.fromEntries(['primary', 'secondary'].filter(key => limits[key]).map(key => [limits.limitId ? `${limits.limitId} ${key}` : key, { usedPercent: limits[key].usedPercent, ...(limits[key].resetsAt != null ? { resetsAt: limits[key].resetsAt } : {}), ...(limits[key].windowDurationMins != null ? { windowMinutes: limits[key].windowDurationMins } : {}) }])) });
            } else if (m.method === 'thread/tokenUsage/updated') {
              const { total, last } = m.params.tokenUsage;
              const key = m.params.turnId;
              const tokens = (value: typeof total) => ({ input: value.inputTokens - value.cachedInputTokens - (value.cacheWriteInputTokens ?? 0), output: value.outputTokens, cacheRead: value.cachedInputTokens, cacheCreation: value.cacheWriteInputTokens ?? 0 });
              const current = tokens(total), recent = tokens(last);
              // 이어 온 대화의 지난 사용량은 빼고, 누적 값의 증가분만 더한다.
              const previous = tokenTotals.get(key) ?? { input: current.input - recent.input, output: current.output - recent.output, cacheRead: current.cacheRead - recent.cacheRead, cacheCreation: current.cacheCreation - recent.cacheCreation };
              emit({ type: 'usage', tokens: { input: Math.max(0, current.input - previous.input), output: Math.max(0, current.output - previous.output), cacheRead: Math.max(0, current.cacheRead - previous.cacheRead), cacheCreation: Math.max(0, current.cacheCreation - previous.cacheCreation) } });
              tokenTotals.set(key, current);
            } else if (m.method === 'turn/started') {
              turnId = m.params.turn.id; steer();
            } else if (m.method === 'item/started' || m.method === 'item/completed') {
              const item = m.params.item;
              if (item.type === 'commandExecution') emit({ type: 'activity', text: `명령 ${m.method === 'item/started' ? '실행 중' : '실행 결과'}: ${item.command}${item.status ? ` (${item.status})` : ''}` });
              // 마지막 말은 JSON이라 그대로 보이지 않고 요약만 보인다. 도중의 말은 보인다.
              if (m.method === 'item/completed' && item.type === 'agentMessage') {
                if (!item.phase || item.phase === 'final_answer') finalText = item.text; else emit({ type: 'text', text: `${item.text}\n` });
              }
            } else if (m.method === 'error' && (!m.params.willRetry || m.params.error.codexErrorInfo === 'usageLimitExceeded')) {
              const error = m.params.error;
              end(error.codexErrorInfo === 'usageLimitExceeded' ? { type: 'limited', ...resetTime(resetsAt) } : (!error.codexErrorInfo ? limitFailure(error.message) : undefined) ?? { type: 'failed', reason: failure(error.message) });
            } else if (m.method === 'turn/completed') {
              if (m.params.turn.error?.codexErrorInfo === 'usageLimitExceeded') { end({ type: 'limited', ...resetTime(resetsAt) }); return; }
              if (m.params.turn.status !== 'completed') {
                const error = m.params.turn.error;
                end((!error?.codexErrorInfo ? limitFailure(error?.message ?? '') : undefined) ?? { type: 'failed', reason: failure(error?.message ?? '작업이 중단되었습니다.') }); return;
              }
              let report: Report;
              try { report = JSON.parse(finalText); if (!validReport(report)) throw new Error(); }
              catch { throw new Error('결과의 JSON 형식이 잘못되어 통과로 처리하지 않았습니다.'); }
              if (input.role === 'reviewer' && report.problems.length) report.passed = false;
              input.report?.(report);
              emit({ type: 'text', text: `\n${report.summary}` });
              end({ type: 'done' });
            }
          } catch (error) { end(limitFailure(error instanceof Error ? error.message : String(error)) ?? { type: 'failed', reason: failure(error instanceof Error ? error.message : String(error)) }); }
        });
        // stderr를 비워 두어 서버 출력 때문에 멈추지 않게 한다. 로그인 확인은 account/read로 한다.
        child.stderr.resume();
        await call('initialize', { clientInfo: { name: 'space', version: '0.1.0' }, capabilities: { experimentalApi: true } });
        send({ method: 'initialized' });
        const account = await call<{ account: unknown; requiresOpenaiAuth: boolean }>('account/read', { refreshToken: false });
        if (!account.account && account.requiresOpenaiAuth) throw new Error('not logged in');
        const params = {
          ...(input.sessionId ? { threadId: input.sessionId } : {}), cwd: input.projectPath,
          permissions: profile, approvalPolicy: 'never', approvalsReviewer: 'user',
          ...(input.model && input.model !== 'default' ? { model: input.model } : {}),
          developerInstructions: `${input.role === 'researcher' ? '당신은 조사 직원입니다. 다음 직원에게 넘길 짧은 조사 요약을 summary에 적으세요.' : '당신은 검토 직원입니다. 수정 결과를 읽고 통과 여부와 고쳐야 할 문제 목록을 적으세요.'} 파일을 고치거나 네트워크에 연결하지 마세요. 막힌 일을 우회하지 마세요. 한국어로 보고하세요. learned에는 다음 작업에 필요한 배운 점을 짧게 쓰고 없으면 빈 글을 쓰세요. 비밀값, 개인 키, 토큰, 비밀번호는 남기지 마세요.`,
        };
        let thread: ThreadResponse;
        try { thread = await call<ThreadResponse>(input.sessionId ? 'thread/resume' : 'thread/start', params); }
        catch (error) {
          if (!input.sessionId || !/thread.*(not found|does not exist)|no.*thread/i.test(String(error))) throw error;
          const { threadId: _threadId, ...fresh } = params;
          thread = await call<ThreadResponse>('thread/start', fresh);
        }
        if (thread.activePermissionProfile?.id !== profile || thread.activePermissionProfile.extends != null || thread.approvalPolicy !== 'never' || thread.approvalsReviewer !== 'user') throw new Error('읽기 권한과 승인 설정이 요청과 달라 일을 시작하지 않았습니다.');
        threadId = thread.thread.id;
        emit({ type: 'session', sessionId: threadId });
        clearTimeout(startup);
        const started = await call<{ turn: { id: string } }>('turn/start', { threadId: thread.thread.id, input: [{ type: 'text', text: input.prompt, text_elements: [] }], outputSchema });
        turnId = started.turn.id; steer();
      } catch (error) { end(limitFailure(error instanceof Error ? error.message : String(error)) ?? { type: 'failed', reason: failure(error instanceof Error ? error.message : String(error)) }); }
    };
    void run();
    return { stop, alive: () => !stopped && (!child || processes.alive(child)), send(messageId, text) {
      if (!stopped) { messages.push({ id: messageId, text }); steer(); }
    } };
  } };
}
