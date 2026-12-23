import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrain } from '../dist/brain/index.js';
import { createFakeRunner } from '../dist/runner/fake.js';
import { waitFor } from './work-helpers.mjs';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'space-recovery-')));
  const path = join(root, 'project'), dataDir = join(root, 'data'); mkdirSync(path);
  let fake, brain;
  const reboot = () => { fake = createFakeRunner(); brain = createBrain({ dataDir, runner: fake.runner, now: () => '2026-12-23T00:00:00.000Z' }); };
  reboot(); brain.act({ type: 'addProject', path });
  const projectId = brain.getState().selectedProjectId;
  const act = a => brain.act({ projectId, ...a });
  const state = () => brain.getState().projects[0];
  act({ type: 'confirmPolicy', policy: { paid: [], services: [], secrets: [] }, confirmed: { paid: true, services: true, secrets: true } });
  t.after(async () => {
    for (const id of state().instructionQueue ?? []) act({ type: 'cancelInstruction', replyId: id });
    act({ type: 'stop' });
    await waitFor(() => !brain.getState().background.unfinished || !state().replies.some(r => r.status === 'running'));
    // 끝난 작업의 파일 상태 저장도 마칠 때까지 기다린다.
    await new Promise(resolve => setTimeout(resolve, 100));
    rmSync(root, { recursive: true, force: true });
  });
  return { root, dataDir, path, projectId, act, state, reboot, get fake() { return fake; }, get brain() { return brain; } };
}
const plan = (employee, title) => ({ employee, title, prompt: title, modifiesCode: false });
const finish = call => { call.input.report?.({ passed: true, summary: '끝낸 결과', problems: [] }); call.emit({ type: 'done' }); };

test('두뇌를 다시 켜면 멈춤과 이어서 할까요를 저장하고 답하기 전 지시 줄을 막는다', t => {
  const f = fixture(t); f.act({ type: 'say', text: '첫 지시' });
  f.fake.calls[0].emit({ type: 'session', sessionId: 'saved-leader' });
  f.fake.calls[0].emit({ type: 'text', text: '하던 내용' });
  f.act({ type: 'say', text: '기다리는 지시' }); f.reboot();
  const r = f.state().replies[0];
  assert.equal(r.status, 'stopped'); assert.equal(r.recovery, true); assert.match(r.reason, /이어서 할까요/);
  assert.equal(f.fake.calls.length, 0);
  for (const action of [{ type: 'say', text: '새 지시', first: true }, { type: 'firstInstruction', replyId: f.state().replies[1].id }, { type: 'tellEmployee', employee: 'researcher', text: '조사' }]) assert.equal(f.act(action).ok, false);
  f.reboot(); assert.equal(f.state().replies[0].recovery, true);
  assert.equal(f.act({ type: 'answerRecovery', replyId: r.id, resume: true }).ok, true);
  assert.equal(f.fake.calls[0].input.sessionId, 'saved-leader'); assert.match(f.fake.calls[0].input.prompt, /하던 내용/);
  assert.equal(f.act({ type: 'answerRecovery', replyId: r.id, resume: true }).ok, false);
});

test('하지 않으면 중단됨으로 남기고 기다리던 다음 지시만 시작한다', t => {
  const f = fixture(t); f.act({ type: 'say', text: '하지 않을 일' }); f.act({ type: 'say', text: '다음 일' }); f.reboot();
  const id = f.state().replies[0].id; f.act({ type: 'answerRecovery', replyId: id, resume: false });
  assert.equal(f.state().replies[0].status, 'stopped'); assert.match(f.state().replies[0].reason, /이어 하지 않아/);
  assert.equal(f.fake.calls.length, 1); assert.match(f.fake.calls[0].input.prompt, /다음 일/);
});

test('끝난 작업은 반복하지 않고 하던 직원은 저장한 대화 번호와 요약으로 잇는다', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '차례대로 조사' });
  f.fake.calls[0].input.plan([plan('researcher', '끝낼 작업'), plan('researcher', '하던 작업'), plan('reviewer', '남은 작업')]); finish(f.fake.calls[0]);
  await waitFor(() => f.fake.calls.length === 2); finish(f.fake.calls[1]);
  await waitFor(() => f.fake.calls.length === 4);
  f.fake.calls[2].emit({ type: 'session', sessionId: 'saved-worker' }); f.fake.calls[2].emit({ type: 'text', text: '이미 읽은 자료' });
  f.reboot(); const r = f.state().replies[0]; f.act({ type: 'answerRecovery', replyId: r.id, resume: true });
  await waitFor(() => f.fake.calls.length === 2);
  assert.equal(f.state().replies[0].tasks[0].status, 'done');
  assert.equal(f.fake.calls[0].input.sessionId, 'saved-worker'); assert.match(f.fake.calls[0].input.prompt, /이미 읽은 자료/);
  assert.match(f.fake.calls[0].input.prompt, /끝낸 결과/);
  assert.equal(f.fake.calls.some(c => c.input.prompt.startsWith('끝낼 작업')), false);
});

test('멈출 때 기다리던 허락은 무효로 남기고 이어 한 직원은 새 요청으로 다시 묻는다', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '저장' }); f.fake.calls[0].input.plan([{ ...plan('developer', '저장'), modifiesCode: true }]); finish(f.fake.calls[0]);
  await waitFor(() => f.fake.calls.length === 2);
  void f.fake.calls[1].use('Bash', { command: 'git commit -m test' });
  const old = f.state().permissions[0]; assert.equal(old.answer, 'pending');
  f.reboot(); assert.equal(f.state().permissions[0].answer, 'invalid');
  assert.equal(f.act({ type: 'answerPermission', requestId: old.id, allow: true }).ok, false);
  f.act({ type: 'answerRecovery', replyId: f.state().replies[0].id, resume: true }); await waitFor(() => f.fake.calls.length === 1);
  let executed = false; const result = f.fake.calls[0].use('Bash', { command: 'git commit -m test' }, () => { executed = true; });
  const fresh = f.state().permissions.at(-1); assert.notEqual(fresh.id, old.id); assert.equal(fresh.answer, 'pending'); assert.equal(executed, false);
  f.act({ type: 'answerPermission', requestId: fresh.id, allow: false }); assert.equal((await result).allowed, false);
});

test('두뇌는 다른 직원이 같은 대화 번호를 동시에 여는 것을 거절한다', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '동시 조사' }); f.fake.calls[0].input.plan([plan('researcher', '조사'), plan('reviewer', '검토')]); finish(f.fake.calls[0]);
  await waitFor(() => f.fake.calls.length === 3);
  f.fake.calls[1].emit({ type: 'session', sessionId: 'shared' }); f.fake.calls[2].emit({ type: 'session', sessionId: 'shared' });
  assert.equal(f.fake.calls[1].stopped, false); assert.equal(f.fake.calls[2].stopped, true);
  finish(f.fake.calls[1]); await waitFor(() => f.fake.calls.length === 4);
  assert.match(f.fake.calls[3].input.prompt, /이미 다른 곳에서/);
});

test('잠에서 깨면 살아 있는 직원은 두고 죽거나 연결이 끊긴 직원만 멈춘다', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '동시 조사' }); f.fake.calls[0].input.plan([plan('researcher', '조사'), plan('reviewer', '검토')]); finish(f.fake.calls[0]);
  await waitFor(() => f.fake.calls.length === 3);
  f.brain.act({ type: 'checkRuns' }); assert.equal(f.fake.calls[1].stopped, false); assert.equal(f.fake.calls[2].stopped, false);
  f.fake.calls[1].connected = false; f.brain.act({ type: 'checkRuns' });
  assert.equal(f.fake.calls[1].stopped, true); assert.equal(f.fake.calls[2].stopped, false);
  finish(f.fake.calls[2]); await waitFor(() => f.state().replies[0].status === 'stopped');
  assert.equal(f.state().replies[0].recovery, true); assert.equal(f.state().replies[0].tasks[1].status, 'done');
  await waitFor(() => f.act({ type: 'answerRecovery', replyId: f.state().replies[0].id, resume: true }).ok);
  await waitFor(() => f.fake.calls.length === 4);
  assert.equal(f.fake.calls[3].input.role, 'researcher');
});

test('이전 office.json의 대화와 완료 기록을 보존한다', t => {
  const f = fixture(t); const file = join(f.dataDir, 'office.json'), saved = JSON.parse(readFileSync(file, 'utf8'));
  saved.projects[0].replies = [{ id: 'old', prompt: '예전 질문', text: '예전 답', status: 'done' }];
  delete saved.projects[0].employees; delete saved.projects[0].permissions; delete saved.employeeLimit;
  writeFileSync(file, JSON.stringify(saved)); f.reboot();
  assert.equal(f.state().replies[0].text, '예전 답'); assert.equal(f.state().replies[0].recovery, undefined); assert.equal(f.fake.calls.length, 0);
});

test('앱은 이전 직원 정리를 기다린 뒤 두뇌를 열고 powerMonitor resume에서 실행 생존을 확인한다', () => {
  const main = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8');
  assert.ok(main.indexOf('await processes.ready') < main.indexOf('brain = createBrain'));
  assert.match(main, /powerMonitor.on\('resume',.*brain.act\(\{ type: 'checkRuns' \}\)/);
});

test('저장된 두 작업이 같은 대화를 가리켜도 실행기를 두 번 시작하지 않는다', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '동시 조사' });
  const file = join(f.dataDir, 'office.json'), saved = JSON.parse(readFileSync(file, 'utf8'));
  saved.projects[0].replies[0].phase = 'work';
  saved.projects[0].replies[0].tasks = ['researcher', 'reviewer'].map((employee, i) => ({ ...plan(employee, '조사'), id: String(i), sessionId: 'same-saved-conversation', status: 'running', model: 'default', text: '' }));
  writeFileSync(file, JSON.stringify(saved)); f.reboot();
  f.act({ type: 'answerRecovery', replyId: f.state().replies[0].id, resume: true });
  await waitFor(() => f.fake.calls.length === 1 && f.state().replies[0].tasks[1].status === 'failed');
  assert.equal(f.fake.calls[0].input.sessionId, 'same-saved-conversation');
  finish(f.fake.calls[0]); await waitFor(() => f.fake.calls.length === 2);
  assert.equal(f.fake.calls[1].input.role, 'leader'); assert.match(f.fake.calls[1].input.prompt, /이미 다른 곳에서/);
});
