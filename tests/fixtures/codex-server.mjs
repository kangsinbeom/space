// 자동 시험 전용. 진짜 Codex나 모델을 부르지 않는다.
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const mode = process.env.SPACE_FAKE_MODE;
const log = value => appendFileSync(process.env.SPACE_FAKE_LOG, JSON.stringify(value) + '\n');
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
log({ args: process.argv.slice(2), pid: process.pid });
createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line); log(m);
  if (m.method === 'initialize') {
    // stdio는 조각나서 도착할 수 있다.
    const s = JSON.stringify({ id: m.id, result: {} }) + '\n';
    process.stdout.write(s.slice(0, 6)); setImmediate(() => process.stdout.write(s.slice(6)));
  } else if (m.method === 'account/read') send({ id: m.id, result: { account: mode === 'logged-out' ? null : { type: 'chatgpt' }, requiresOpenaiAuth: true } });
  else if (['thread/start', 'thread/resume'].includes(m.method)) {
    if (mode === 'missing-thread' && m.method === 'thread/resume') { send({ id: m.id, error: { message: 'thread not found' } }); return; }
    send({ id: m.id, result: { thread: { id: 'fake-thread' }, activePermissionProfile: { id: mode === 'profile' ? ':read-only' : 'space-read', extends: mode === 'extends' ? ':workspace' : null }, approvalPolicy: mode === 'approval' ? 'on-request' : 'never', approvalsReviewer: mode === 'reviewer' ? 'auto_review' : 'user' } });
  } else if (m.method === 'turn/start') {
    send({ id: m.id, result: { turn: { id: 'fake-turn' } } });
    send({ method: 'item/started', params: { item: { type: 'commandExecution', command: 'cat source.txt', status: 'inProgress' } } });
    send({ method: 'item/agentMessage/delta', params: { delta: '조사 중' } });
    if (mode === 'usage') {
      const usage = (inputTokens, cachedInputTokens, outputTokens, cacheWriteInputTokens = 0) => ({ inputTokens, cachedInputTokens, outputTokens, cacheWriteInputTokens });
      const event = (total, last) => send({ method: 'thread/tokenUsage/updated', params: { threadId: 'fake-thread', turnId: 'fake-turn', tokenUsage: { total, last } } });
      event(usage(110, 20, 30, 5), usage(10, 2, 3, 1));
      event(usage(125, 23, 35, 7), usage(15, 3, 5, 2));
      event(usage(125, 23, 35, 7), usage(15, 3, 5, 2));
      send({ method: 'account/rateLimits/updated', params: { rateLimits: { primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 12345 }, secondary: null } } });
    }
    if (mode.startsWith('limit-')) {
      send({ method: 'account/rateLimits/updated', params: { rateLimits: { primary: { usedPercent: 100, resetsAt: 1797984060 }, secondary: { usedPercent: 100, resetsAt: 1797984120 } } } });
      const codexErrorInfo = { 'limit-structured': 'usageLimitExceeded', 'limit-turn': 'usageLimitExceeded', 'limit-auth': 'unauthorized', 'limit-rate': 'rateLimitExceeded', 'limit-overload': 'serverOverloaded' }[mode];
      const message = mode === 'limit-fallback' || mode === 'limit-auth' ? 'You have reached your usage limit' : 'HTTP 429';
      if (mode === 'limit-turn') send({ method: 'turn/completed', params: { turn: { status: 'failed', error: { codexErrorInfo, message } } } });
      else send({ method: 'error', params: { error: { ...(codexErrorInfo ? { codexErrorInfo } : {}), message }, willRetry: mode === 'limit-structured' } });
      return;
    }
    if (mode === 'disconnect') { process.exit(0); }
    if (['hang', 'steer', 'steer-failed'].includes(mode)) return;
    if (mode === 'requests') {
      for (const [i, method] of ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'unknown/request'].entries()) send({ id: 100 + i, method, params: { command: 'touch forbidden', reason: '시험 요청' } });
      return;
    }
    finish();
  } else if (m.method === 'turn/steer') {
    send(mode === 'steer-failed' ? { id: m.id, error: { message: '받아들이지 못함' } } : { id: m.id, result: { turnId: 'fake-turn' } });
    send({ method: 'item/completed', params: { item: { type: 'agentMessage', phase: 'commentary', text: '추가 지시 처리 뒤 활동' } } });
  } else if (m.id === 103) finish();
});
function finish() {
  const report = { passed: true, summary: '다음 직원에게 넘길 짧은 조사 요약', learned: '조사할 때 파일 이름을 먼저 확인한다.', problems: mode === 'problems' ? ['경계값 문제'] : [] };
  send({ method: 'item/completed', params: { item: { type: 'agentMessage', phase: 'commentary', text: '결론 아님' } } });
  send({ method: 'item/completed', params: { item: { type: 'agentMessage', phase: 'final_answer', text: mode === 'invalid' ? '{"passed":true}' : JSON.stringify(report) } } });
  send({ method: 'turn/completed', params: { turn: { status: mode === 'turn-failed' ? 'failed' : 'completed', error: { message: '시험 실패' } } } });
}
