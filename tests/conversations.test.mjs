import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createBrain } from '../dist/brain/index.js';
import { createFakeRunner } from '../dist/runner/fake.js';
import { officeState } from '../src/renderer/office-state.js';
import { waitFor, waitIdle } from './work-helpers.mjs';

async function fixture(t, policy = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'space-conversations-')));
  const path = join(root, 'project'), dataDir = join(root, 'data'); await mkdir(path);
  await writeFile(join(path, 'source.txt'), 'before');
  const fake = createFakeRunner();
  const make = () => createBrain({ dataDir, runner: fake.runner, now: () => '2026-12-23T00:00:00Z' });
  const brain = make(); brain.act({ type: 'addProject', path });
  const projectId = brain.getState().selectedProjectId;
  const act = a => brain.act({ projectId, ...a });
  const project = () => brain.getState().projects[0], reply = () => project().replies.at(-1);
  if (policy) act({ type: 'confirmPolicy', policy: { paid: [], services: [], secrets: [] }, confirmed: { paid: true, services: true, secrets: true } });
  t.after(async () => { act({ type: 'stop' }); await waitIdle(brain, projectId); await rm(root, { recursive: true, force: true }); });
  async function start(employee = 'researcher') {
    const count = fake.calls.length;
    assert.equal(act({ type: 'tellEmployee', employee, text: '직접 맡긴 일' }).ok, true);
    await waitFor(() => fake.calls.length > count); return fake.calls.at(-1);
  }
  async function done(call, summary = '결과') {
    const count = fake.calls.length;
    if (call.input.role === 'tester') await call.use('Bash', { command: 'node --test' });
    call.input.report({ passed: true, summary, problems: [] }); call.emit({ type: 'done' });
    await waitFor(() => fake.calls.length > count); return fake.calls.at(-1);
  }
  async function finish(call) { call.emit({ type: 'done' }); await waitIdle(brain, projectId); }
  return { root, path, dataDir, brain, fake, make, act, project, reply, start, done, finish };
}

test('직원별 하는 일과 대화를 구독으로 보고 추가 지시는 실행 중 대화에 전달됨, 실제 신호에만 읽음', async t => {
  const f = await fixture(t); const states = []; f.brain.subscribe(s => states.push(s));
  const call = await f.start(); call.emit({ type: 'text', text: '지금 조사하는 내용' });
  assert.equal(f.act({ type: 'tellEmployee', employee: 'researcher', text: '추가 확인' }).ok, true);
  assert.equal(f.fake.calls.length, 1); assert.equal(call.messages[0].text, '추가 확인');
  assert.equal(f.reply().tasks[0].messages[0].status, 'delivered');
  call.emit({ type: 'activity', text: '다른 활동' }); call.emit({ type: 'read', messageId: 'unknown' });
  assert.equal(f.reply().tasks[0].messages[0].status, 'delivered');
  call.emit({ type: 'read', messageId: call.messages[0].id });
  assert.equal(f.reply().tasks[0].messages[0].status, 'read');
  const employee = officeState(states.at(-1)).employees.find(e => e.id === 'researcher');
  assert.equal(employee.task, '직접 맡긴 일'); assert.equal(employee.text, '지금 조사하는 내용');
  assert.equal(officeState(states.at(-1)).employees.find(e => e.id === 'developer').text, '');
});

test('중단하고 지시는 같은 직원 대화를 이어 새 차례로 시작하고 지난 차례의 보고·허락·읽음을 무시', async t => {
  const f = await fixture(t); const old = await f.start('developer'); old.emit({ type: 'session', sessionId: 'employee-session' });
  const permission = old.use('Bash', { command: 'git commit -m example' });
  assert.equal(f.act({ type: 'tellEmployee', employee: 'developer', text: '다른 방법으로 수정', interrupt: true }).ok, true);
  assert.equal((await permission).allowed, false); assert.equal(old.stopped, true);
  const next = f.fake.calls.at(-1); assert.equal(next.input.sessionId, 'employee-session');
  assert.match(next.input.prompt, /다른 방법으로 수정/); assert.equal(f.project().permissions[0].answer, 'invalid');
  assert.match(old.input.report({ passed: true, summary: '늦은 보고', problems: [] }), /중단된/);
  assert.equal((await old.use('Write', { file_path: 'source.txt', content: '늦은 수정' })).allowed, false);
  old.emit({ type: 'done' }); old.emit({ type: 'text', text: '늦은 글' });
  old.emit({ type: 'read', messageId: f.reply().tasks[0].messages[0].id });
  assert.equal(f.reply().tasks[0].messages[0].status, 'delivered');
  assert.doesNotMatch(f.reply().tasks[0].text, /늦은 글/);
  const tester = await f.done(next); assert.equal(tester.input.role, 'tester');
  await f.finish(await f.done(tester));
});

test('직원 중단은 중단됨을 보이고 파일을 되돌리지 않음을 알리며 남은 작업과 자동 재수정을 멈춘다', async t => {
  const f = await fixture(t); const call = await f.start('developer');
  await writeFile(join(f.path, 'source.txt'), 'changed');
  assert.equal(f.act({ type: 'stopEmployee', employee: 'developer' }).ok, true);
  await waitFor(() => f.fake.calls.length === 2);
  assert.equal(call.stopped, true); assert.equal(f.reply().tasks[0].status, 'stopped');
  assert.equal(f.project().employees.developer.status, 'stopped');
  assert.equal(f.reply().tasks[1].status, 'stopped');
  assert.match(f.reply().flowNotice, /이미 고친 파일을 되돌리지/);
  assert.equal(await readFile(join(f.path, 'source.txt'), 'utf8'), 'changed');
  await f.finish(f.fake.calls.at(-1)); assert.equal(f.fake.calls.length, 2);
});

test('쉬는 개발 직원 지시는 바로 한 작업과 필수 시험으로 시작하고 파일 차례를 지킨다', async t => {
  const f = await fixture(t); let call = await f.start('developer');
  assert.deepEqual(f.reply().tasks.map(t => t.employee), ['developer', 'tester']);
  assert.equal(f.fake.calls.length, 1);
  assert.equal(f.act({ type: 'tellEmployee', employee: 'reviewer', text: '직접 검토' }).ok, true);
  assert.equal(f.fake.calls.length, 1);
  await f.done(call);
  await waitFor(() => f.fake.calls.some(c => c.input.role === 'tester'));
  const readers = f.fake.calls.slice(1); assert.deepEqual(readers.map(c => c.input.role).sort(), ['reviewer', 'tester']);
  for (const reader of readers) {
    if (reader.input.role === 'tester') await reader.use('Bash', { command: 'node --test' });
    reader.input.report({ passed: true, summary: '읽기 완료', problems: [] }); reader.emit({ type: 'done' });
  }
  await waitFor(() => f.fake.calls.at(-1).input.role === 'leader'); await f.finish(f.fake.calls.at(-1));
});

test('직접 한 지시와 추가 지시 및 결과는 다음 팀장 차례와 다음 대화에도 함께 전달된다', async t => {
  const f = await fixture(t); const call = await f.start();
  f.act({ type: 'tellEmployee', employee: 'researcher', text: '덧붙인 지시' });
  const leader = await f.done(call, '직접 조사한 결과');
  for (const text of ['직접 맡긴 일', '덧붙인 지시', '직접 조사한 결과']) assert.ok(leader.input.prompt.includes(text));
  await f.finish(leader);
  assert.equal(f.act({ type: 'say', text: '이어서 설명해 주세요' }).ok, true);
  assert.match(f.fake.calls.at(-1).input.prompt, /직접 조사한 결과/);
});

test('지난 직원 대화·긴 보고와 전달 상태는 재시작 뒤에도 두뇌 입구에서 읽는다', async t => {
  const f = await fixture(t); const call = await f.start(); const long = '긴 보고 내용\n'.repeat(1000);
  call.emit({ type: 'text', text: long }); f.act({ type: 'tellEmployee', employee: 'researcher', text: '읽음 신호 없는 지시' });
  await f.finish(await f.done(call, long));
  const restored = f.make().getState().projects[0];
  assert.equal(restored.replies[0].tasks[0].text, long); assert.equal(restored.replies[0].tasks[0].report.summary, long);
  assert.equal(restored.replies[0].tasks[0].messages[0].status, 'delivered');
});

test('기록 지우기는 확인 필요·작업 중 거절, 대화·작업·허락·대화 번호·되돌리기 저장 상태까지 삭제하고 다른 프로젝트는 보존', async t => {
  const f = await fixture(t); const other = join(f.root, 'other'); await mkdir(other);
  f.brain.act({ type: 'addProject', path: other }); const otherId = f.brain.getState().selectedProjectId;
  f.brain.act({ type: 'say', projectId: otherId, text: '다른 프로젝트 대화' }); f.fake.calls.at(-1).emit({ type: 'done' });
  const call = await f.start();
  assert.match((await f.act({ type: 'clearHistory', confirmed: true })).reason, /일하는 중/);
  const leader = await f.done(call); leader.emit({ type: 'session', sessionId: 'leader-session' }); await f.finish(leader);
  const snapshot = f.reply().snapshots[0].id;
  assert.match(f.act({ type: 'clearHistory', confirmed: false }).reason, /되돌리기용 저장 상태/);
  assert.equal(f.project().replies.length, 1);
  assert.equal((await f.act({ type: 'clearHistory', confirmed: true })).ok, true);
  assert.deepEqual(f.project().replies, []); assert.deepEqual(f.project().permissions, []); assert.equal(f.project().sessionId, undefined);
  assert.ok(!(await readdir(join(f.dataDir, 'snapshots'))).includes(snapshot));
  assert.equal((await f.act({ type: 'previewRestore', snapshotId: snapshot })).ok, false);
  const stored = f.make().getState(); assert.equal(stored.projects[0].replies.length, 0);
  assert.equal(stored.projects.find(p => p.id === otherId).replies[0].prompt, '다른 프로젝트 대화');
  assert.equal(await readFile(join(f.path, 'source.txt'), 'utf8'), 'before');
});

test('직접 지시도 세 목록 확인 전 시작하지 않고 빈 지시·팀장에게 직원 지시·없는 직원 중단을 거절', async t => {
  const f = await fixture(t, false);
  assert.match(f.act({ type: 'tellEmployee', employee: 'developer', text: '수정' }).reason, /목록/);
  assert.equal(f.fake.calls.length, 0);
  assert.equal(f.act({ type: 'tellEmployee', employee: 'researcher', text: ' ' }).ok, false);
  assert.equal(f.act({ type: 'tellEmployee', employee: 'leader', text: '지시' }).ok, false);
  assert.equal(f.act({ type: 'stopEmployee', employee: 'developer' }).ok, false);
});

test('대화가 열리기 전 중단하고 지시도 대화 번호가 오면 같은 대화로 이어 간다', async t => {
  const f = await fixture(t); const old = await f.start();
  assert.equal(f.act({ type: 'tellEmployee', employee: 'researcher', text: '시작 중 새 지시', interrupt: true }).ok, true);
  assert.equal(f.fake.calls.length, 1);
  old.emit({ type: 'session', sessionId: 'opening-session' });
  assert.equal(old.stopped, true); assert.equal(f.fake.calls.length, 2);
  assert.equal(f.fake.calls[1].input.sessionId, 'opening-session');
  assert.match(f.fake.calls[1].input.prompt, /시작 중 새 지시/);
  await f.finish(await f.done(f.fake.calls[1]));
});
