import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrain } from '../dist/brain/index.js';
import { createFakeRunner } from '../dist/runner/fake.js';
import { waitFor } from './work-helpers.mjs';

function fixture(t, synchronous = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'space-limits-'))), dataDir = join(root, 'data');
  let fake, brain, time = '2026-12-23T00:00:00Z';
  const reboot = () => {
    fake = createFakeRunner();
    const runner = { start(input, emit) { const handle = fake.runner.start(input, emit); if (synchronous && input.engine === 'codex') emit({ type: 'limited' }); return handle; } };
    brain = createBrain({ dataDir, runner, now: () => time });
  };
  reboot();
  const add = name => { const path = join(root, name); mkdirSync(path); brain.act({ type: 'addProject', path }); const id = brain.getState().selectedProjectId; brain.act({ type: 'confirmPolicy', projectId: id, policy: { paid: [], services: [], secrets: [] }, confirmed: { paid: true, services: true, secrets: true } }); return id; };
  const id = add('project');
  const act = a => brain.act({ projectId: id, ...a });
  const project = () => brain.getState().projects.find(p => p.id === id);
  const start = async (roles = ['researcher', 'reviewer']) => { act({ type: 'say', text: '자료 확인' }); const leader = fake.calls.at(-1); leader.input.plan(roles.map(employee => ({ employee, title: employee, prompt: '자료 읽기', modifiesCode: employee === 'developer' }))); leader.emit({ type: 'done' }); await waitFor(() => fake.calls.length >= roles.length + 1); };
  t.after(async () => { for (const p of brain.getState().projects) brain.act({ type: 'stop', projectId: p.id }); await new Promise(r => setTimeout(r, 150)); rmSync(root, { recursive: true, force: true }); });
  return { act, project, start, add, reboot, root, dataDir, get fake() { return fake; }, get brain() { return brain; }, setTime(value) { time = value; } };
}
const finish = call => { call.input.report?.({ passed: true, summary: '확인 완료', problems: [] }); call.emit({ type: 'done' }); };

test('Codex 한도는 해당 작업만 멈추고 대화에서 Claude로 대신·기다리기를 묻고 답 전 전환하지 않는다', async t => {
  const f = fixture(t); const events = []; f.brain.subscribe(s => events.push(...s.notifications)); await f.start();
  f.fake.calls[1].emit({ type: 'limited', resetsAt: 1797984060 });
  const task = f.project().replies[0].tasks[0];
  assert.equal(task.status, 'stopped'); assert.equal(task.limited.resetsAt, 1797984060);
  assert.equal(f.fake.calls[1].stopped, true); assert.equal(f.fake.calls[2].stopped, false);
  assert.equal(f.fake.calls.length, 3); assert.ok(events.some(n => n.kind === 'blocked'));
  assert.equal(f.act({ type: 'tellEmployee', employee: 'researcher', text: '계속', interrupt: true }).ok, false);
  finish(f.fake.calls[2]); await new Promise(r => setImmediate(r)); assert.equal(f.fake.calls.length, 3);
  assert.equal(f.project().replies[0].repairs ?? 0, 0);
});

for (const employee of ['researcher', 'reviewer']) test(`Claude로 대신한 ${employee}는 읽기만 하고 Codex 대화를 넘기지 않는다`, async t => {
  const f = fixture(t); await f.start([employee]); const call = f.fake.calls[1];
  call.emit({ type: 'session', sessionId: 'codex-session' }); call.emit({ type: 'text', text: '이미 읽은 자료' }); call.emit({ type: 'limited' });
  const r = f.project().replies[0], task = r.tasks[0];
  assert.equal(f.act({ type: 'answerLimit', replyId: r.id, taskId: task.id, useClaude: true }).ok, true);
  const substitute = f.fake.calls[2]; assert.equal(substitute.input.engine, 'claude'); assert.equal(substitute.input.sessionId, undefined); assert.match(substitute.input.prompt, /이미 읽은 자료/);
  assert.equal((await substitute.use('Write', { file_path: 'source.txt', content: '수정' })).allowed, false);
  assert.equal((await substitute.use('Bash', { command: 'touch source.txt' })).allowed, false);
  assert.equal((await substitute.use('Read', { file_path: 'source.txt' })).allowed, true);
  call.emit({ type: 'failed', reason: '늦게 온 실패' }); assert.equal(f.project().replies[0].tasks[0].status, 'running');
  finish(substitute); await waitFor(() => f.fake.calls.length === 4); assert.equal(f.project().replies[0].repairs ?? 0, 0);
});

test('Codex 기다리기는 다시 고치기에 세지 않고 풀리는 시각 뒤에도 이어 하기 전 재시작하지 않는다', async t => {
  const f = fixture(t); await f.start(['researcher']); f.fake.calls[1].emit({ type: 'limited', resetsAt: 1797984060 });
  const r = f.project().replies[0]; f.act({ type: 'answerLimit', replyId: r.id, taskId: r.tasks[0].id, useClaude: false });
  await waitFor(() => f.project().replies[0].status === 'stopped');
  assert.equal(f.act({ type: 'answerRecovery', replyId: r.id, resume: true }).ok, false);
  f.setTime('2026-12-23T00:02:00Z'); f.act({ type: 'checkRuns' }); assert.equal(f.fake.calls.length, 2);
  await waitFor(() => f.act({ type: 'answerRecovery', replyId: r.id, resume: true }).ok); await waitFor(() => f.fake.calls.length === 3);
  assert.equal(f.fake.calls[2].input.engine, 'codex'); assert.equal(f.project().replies[0].repairs ?? 0, 0);
});

test('Claude 한도는 앱이 직접 모든 프로젝트 Claude 일을 멈추고 Codex는 계속하며 시각 뒤 묻기만 한다', async t => {
  const f = fixture(t); await f.start(['researcher']);
  const second = f.add('second'); f.brain.act({ type: 'say', projectId: second, text: '계획 세우기' });
  const third = f.add('third'); f.brain.act({ type: 'say', projectId: third, text: '다른 계획' });
  const events = []; f.brain.subscribe(s => events.push(...s.notifications));
  f.fake.calls[2].emit({ type: 'limited', resetsAt: 1797984060 });
  assert.equal(f.fake.calls[2].stopped, true); assert.equal(f.fake.calls[3].stopped, true); assert.equal(f.fake.calls[1].stopped, false);
  for (const p of f.brain.getState().projects.filter(p => p.id !== f.project().id)) { assert.equal(p.replies[0].status, 'stopped'); assert.match(p.replies[0].reason, /Claude 한도/); }
  assert.ok(events.some(n => n.kind === 'blocked')); assert.equal(f.fake.calls.length, 4);
  assert.equal(f.brain.act({ type: 'say', projectId: second, text: '다시' }).ok, false);
  f.setTime('2026-12-23T00:02:00Z'); f.act({ type: 'checkRuns' });
  assert.equal(f.fake.calls.length, 4); const p = f.brain.getState().projects.find(p => p.id === second); assert.match(p.replies[0].reason, /이어서 할까요/);
  assert.equal(f.brain.act({ type: 'answerRecovery', projectId: second, replyId: p.replies[0].id, resume: true }).ok, true); assert.equal(f.fake.calls.length, 5);
});

test('Claude 한도는 허락 대기와 줄 선 실행도 멈추고 옛 허락을 무효로 둔다', async t => {
  const f = fixture(t); await f.start(['developer']);
  const pending = f.fake.calls[1].use('Bash', { command: 'git commit -m change' });
  const second = f.add('second'); f.brain.act({ type: 'say', projectId: second, text: '확인' });
  f.fake.calls[2].emit({ type: 'limited' });
  assert.equal((await pending).allowed, false); assert.equal(f.project().permissions[0].answer, 'invalid');
  assert.equal(f.fake.calls[1].stopped, true); assert.equal(f.project().replies[0].repairs ?? 0, 0);
});

test('동기 한도 사건과 저장 뒤 재시작도 사용자 선택 전 실행하지 않는다', async t => {
  const f = fixture(t, true); await f.start(['researcher']); assert.ok(f.project().replies[0].tasks[0].limited);
  f.reboot(); const r = f.project().replies[0]; assert.equal(f.fake.calls.length, 0);
  assert.equal(f.act({ type: 'answerRecovery', replyId: r.id, resume: true }).ok, false);
  assert.equal(f.act({ type: 'answerLimit', replyId: r.id, taskId: r.tasks[0].id, useClaude: true }).ok, true);
  await waitFor(() => f.fake.calls.length === 1); assert.equal(f.fake.calls[0].input.engine, 'claude');
});

test('일반 실패와 로그인 실패는 가짜 실행기에서도 한도나 자동 대체로 바꾸지 않는다', async t => {
  const f = fixture(t); await f.start(['researcher']); f.fake.calls[1].emit({ type: 'failed', reason: '로그인이 필요합니다' });
  await waitFor(() => f.fake.calls.length === 3); assert.equal(f.project().replies[0].tasks[0].limited, undefined); assert.equal(f.brain.getState().claudeLimit, undefined);
});


test('시각을 모르는 Claude 한도는 사용자가 이어 하기를 눌렀을 때만 다시 시도한다', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '확인' }); f.fake.calls[0].emit({ type: 'limited' });
  const r = f.project().replies[0]; assert.equal(r.limit.resetsAt, undefined);
  f.act({ type: 'checkRuns' }); assert.equal(f.fake.calls.length, 1);
  assert.equal(f.act({ type: 'answerRecovery', replyId: r.id, resume: true }).ok, true); assert.equal(f.fake.calls.length, 2);
});

test('같은 작업이 다시 한도에 닿으면 새 알림을 보내고 다시 켠 옛 한도는 중복 알림을 보내지 않는다', async t => {
  const f = fixture(t), events = []; f.brain.subscribe(s => events.push(...s.notifications)); await f.start(['researcher']);
  f.fake.calls[1].emit({ type: 'limited' }); const r = f.project().replies[0];
  f.act({ type: 'answerLimit', replyId: r.id, taskId: r.tasks[0].id, useClaude: true });
  f.fake.calls[2].emit({ type: 'limited' }); assert.equal(events.filter(n => n.kind === 'blocked').length, 2);
  await waitFor(() => f.project().replies[0].status === 'stopped');
  f.reboot(); const after = []; f.brain.subscribe(s => after.push(...s.notifications)); f.act({ type: 'checkRuns' }); assert.equal(after.length, 0);
});

test('다시 켠 뒤 여러 Codex 한도 중 기다리기를 고른 작업은 다른 작업을 Claude로 대신해도 재시작하지 않는다', async t => {
  const f = fixture(t); await f.start(); f.fake.calls[1].emit({ type: 'limited' }); f.fake.calls[2].emit({ type: 'limited' }); f.reboot();
  const r = f.project().replies[0];
  f.act({ type: 'answerLimit', replyId: r.id, taskId: r.tasks[0].id, useClaude: false });
  f.act({ type: 'answerLimit', replyId: r.id, taskId: r.tasks[1].id, useClaude: true });
  assert.equal(f.fake.calls.length, 0); assert.equal(f.project().replies[0].recovery, true);
  assert.equal(f.act({ type: 'answerRecovery', replyId: r.id, resume: true }).ok, true); await waitFor(() => f.fake.calls.length === 2);
});

test('Claude 한도는 인원 제한으로 줄 선 다른 프로젝트도 실행하지 않고 멈춘다', async t => {
  const f = fixture(t); f.act({ type: 'setEmployeeLimit', limit: 1 }); f.act({ type: 'say', text: '첫 작업' });
  const second = f.add('second'); f.brain.act({ type: 'say', projectId: second, text: '줄 선 작업' }); assert.equal(f.fake.calls.length, 1);
  f.fake.calls[0].emit({ type: 'limited', resetsAt: 1797984060 });
  const p = f.brain.getState().projects.find(p => p.id === second); assert.equal(p.replies[0].status, 'stopped'); assert.equal(p.replies[0].recovery, true); assert.equal(f.fake.calls.length, 1);
});


test('개발 뒤 검토가 한도로 멈춰도 문제 고치기 두 번의 기회를 쓰지 않는다', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '고치고 검토' });
  f.fake.calls[0].input.plan([{ employee:'developer',title:'수정',prompt:'수정',modifiesCode:true },{ employee:'reviewer',title:'검토',prompt:'검토',modifiesCode:false }]);
  finish(f.fake.calls[0]); await waitFor(()=>f.fake.calls.length===2); finish(f.fake.calls[1]); await waitFor(()=>f.fake.calls.length===4);
  const review=f.fake.calls[2], tester=f.fake.calls[3]; review.emit({type:'limited'});
  await tester.use('Bash',{command:'node --test'}); finish(tester); await new Promise(r=>setImmediate(r));
  const r=f.project().replies[0]; assert.equal(r.repairs??0,0); assert.equal(r.tasks.length,3);
  f.act({type:'answerLimit',replyId:r.id,taskId:r.tasks[1].id,useClaude:true}); finish(f.fake.calls[4]);
  await waitFor(()=>f.fake.calls.length===6); assert.equal(f.project().replies[0].repairs??0,0); assert.equal(f.project().replies[0].tasks.length,3);
});


test('시각 없는 Claude 한도에서 하지 않기를 골라도 새 지시로 명시하여 다시 시도할 수 있다', async t => {
  const f=fixture(t); f.act({type:'say',text:'첫 지시'}); f.act({type:'say',text:'기다린 지시'});
  f.fake.calls[0].emit({type:'limited'}); const r=f.project().replies[0];
  f.act({type:'answerRecovery',replyId:r.id,resume:false});
  // 줄 서 있던 지시는 자동 재시도하지 않는다.
  assert.equal(f.fake.calls.length,1); await waitFor(()=>f.project().replies[1].recovery);
  f.act({type:'answerRecovery',replyId:f.project().replies[1].id,resume:false});
  f.act({type:'checkRuns'}); assert.equal(f.fake.calls.length,1);
  assert.equal(f.act({type:'say',text:'이제 새로 확인'}).ok,true); assert.equal(f.fake.calls.length,2);
});

test('추가 사용량으로 이어지거나 서버가 잠깐 붐빈 것은 한도로 보지 않는다', async () => {
  const { limitBlocks, busyServer, limitFailure } = await import('../dist/runner/limits.js');
  assert.equal(limitBlocks({ status: 'rejected' }), true); assert.equal(limitBlocks({ status: 'rejected', overageStatus: 'rejected' }), true);
  for (const info of [{ status: 'allowed_warning' }, { status: 'rejected', overageStatus: 'allowed' }, { status: 'rejected', isUsingOverage: true }, { status: 'rejected', overageInUse: true }]) assert.equal(limitBlocks(info), false);
  const busy = 'Server is temporarily limiting requests (not your usage limit)';
  assert.equal(busyServer(busy), true); assert.equal(limitFailure(busy), undefined); assert.deepEqual(limitFailure("You've hit your usage limit"), { type: 'limited' });
});
