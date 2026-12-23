import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrain } from '../dist/brain/index.js';
import { createFakeRunner } from '../dist/runner/fake.js';
import { waitFor, waitIdle } from './work-helpers.mjs';

function fixture(t, count = 3) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'space-floors-'))), dataDir = join(root, 'data');
  const fake = createFakeRunner();
  const make = () => createBrain({ dataDir, runner: fake.runner, now: () => '2026-12-23T00:00:00.000Z' });
  const brain = make(), ids = [], paths = [];
  const act = (index, action) => brain.act({ projectId: ids[index], ...action });
  const project = index => brain.getState().projects.find(p => p.id === ids[index]);
  for (let i = 0; i < count; i++) {
    const path = join(root, `floor-${i}`); mkdirSync(path); paths.push(path);
    writeFileSync(join(path, 'source.txt'), `floor-${i}`);
    brain.act({ type: 'addProject', path }); ids.push(brain.getState().selectedProjectId);
    act(i, { type: 'confirmPolicy', policy: { paid: [], services: [], secrets: [] }, confirmed: { paid: true, services: true, secrets: true } });
  }
  t.after(async () => {
    for (let i = 0; i < count; i++) {
      for (const replyId of project(i)?.instructionQueue ?? []) act(i, { type: 'cancelInstruction', replyId });
      act(i, { type: 'stop' });
    }
    for (let i = 0; i < count; i++) if (project(i)) await waitIdle(brain, ids[i]);
    rmSync(root, { recursive: true, force: true });
  });
  return { root, dataDir, fake, brain, make, act, project, ids, paths };
}
const say = (f, i) => f.act(i, { type: 'say', text: `지시 ${i}` });
const finish = call => { call.input.report?.({ passed: true, summary: '확인 완료', problems: [], learned: '' }); call.emit({ type: 'done' }); };

test('층 추가: 각 프로젝트에 기본 이름의 직원 다섯 명을 만들고 엘리베이터 선택을 저장한다', t => {
  const f = fixture(t);
  for (let i = 0; i < 3; i++) {
    assert.equal(Object.keys(f.project(i).employees).length, 5);
    assert.deepEqual(Object.values(f.project(i).employeeNames), ['밤비', '부엉', '토리', '깡총', '나비']);
  }
  assert.equal(f.act(0, { type: 'selectProject' }).ok, true);
  assert.equal(f.make().getState().selectedProjectId, f.ids[0]);
});

test('팀별 이름 변경: 빈 이름과 12자 초과를 거절하고 다른 팀·대화와 분리해 저장한다', t => {
  const f = fixture(t);
  for (const name of ['', '  ', '가'.repeat(13)]) assert.equal(f.act(0, { type: 'renameEmployee', employee: 'leader', name }).ok, false);
  assert.equal(f.act(0, { type: 'renameEmployee', employee: 'leader', name: '새'.repeat(12) }).ok, true);
  f.act(0, { type: 'saveMemo', employee: 'leader', text: '첫 팀의 메모' }); say(f, 0);
  f.fake.calls[0].emit({ type: 'text', text: '첫 팀의 대화' }); finish(f.fake.calls[0]);
  const restored = f.make().getState();
  assert.equal(restored.projects[0].employeeNames.leader, '새'.repeat(12));
  assert.equal(restored.projects[1].employeeNames.leader, '밤비');
  assert.equal(restored.projects[1].memos.leader, '');
  assert.equal(restored.projects[1].replies.length, 0);
  assert.match(restored.projects[0].replies[0].text, /첫 팀의 대화/);
});

test('전체 기본 3명: 팀장도 세며 여러 팀을 먼저 온 순서로 실행하고 차례를 상태로 알린다', t => {
  const f = fixture(t, 6);
  assert.equal(f.brain.getState().employeeLimit, 3);
  for (let i = 0; i < 6; i++) say(f, i);
  assert.equal(f.fake.calls.length, 3);
  assert.equal(f.project(3).employees.leader.status, 'queued');
  for (let i = 0; i < 6; i++) {
    assert.equal(f.fake.calls[i].input.projectPath, f.paths[i]);
    finish(f.fake.calls[i]);
  }
  assert.ok(f.brain.getState().projects.every(p => p.replies[0].status === 'done'));
});

test('설정 1~5명: 잘못된 수를 거절하고 증가는 대기 순서대로, 감소는 다음 시작부터 적용한다', t => {
  const f = fixture(t, 6);
  for (const limit of [0, 6, 2.5, NaN]) assert.equal(f.brain.act({ type: 'setEmployeeLimit', limit }).ok, false);
  f.brain.act({ type: 'setEmployeeLimit', limit: 1 });
  for (let i = 0; i < 6; i++) say(f, i);
  assert.equal(f.fake.calls.length, 1);
  f.brain.act({ type: 'setEmployeeLimit', limit: 5 }); assert.equal(f.fake.calls.length, 5);
  f.brain.act({ type: 'setEmployeeLimit', limit: 1 });
  for (let i = 0; i < 4; i++) { finish(f.fake.calls[i]); assert.equal(f.fake.calls.length, 5); }
  finish(f.fake.calls[4]); assert.equal(f.fake.calls[5].input.projectPath, f.paths[5]);
  assert.equal(f.make().getState().employeeLimit, 1);
});

test('허락 대기는 인원에서 빼고 파일 차례는 보유: 답 전달·새 직원이 FIFO로 이어져 서로 멈추지 않는다', async t => {
  const f = fixture(t); f.brain.act({ type: 'setEmployeeLimit', limit: 1 }); say(f, 0);
  const leader = f.fake.calls[0];
  leader.input.plan([{ employee: 'developer', title: '개발', prompt: '파일 수정', modifiesCode: true }]); finish(leader);
  await waitFor(() => f.fake.calls.length === 2);
  const developer = f.fake.calls[1];
  const permission = developer.use('Bash', { command: 'git commit -m test' });
  assert.equal(f.project(0).employees.developer.status, 'waiting');
  f.act(0, { type: 'say', text: '같은 폴더의 다음 수정' }); say(f, 1);
  assert.equal(f.fake.calls.length, 3); assert.equal(f.fake.calls[2].input.projectPath, f.paths[1]);
  let delivered = false; permission.then(() => { delivered = true; });
  f.act(0, { type: 'answerPermission', requestId: f.project(0).permissions[0].id, allow: true });
  await new Promise(resolve => setImmediate(resolve));
  say(f, 2);
  assert.equal(f.project(0).employees.developer.status, 'queued'); assert.equal(delivered, false);
  assert.equal(f.project(0).replies[0].tasks[1].status, 'queued');
  assert.equal(f.project(0).instructionQueue.length, 1);
  finish(f.fake.calls[2]); assert.equal((await permission).allowed, true);
  assert.equal(f.project(0).employees.developer.status, 'running');
  assert.equal(f.fake.calls.length, 3);
  finish(developer); await waitFor(() => f.fake.calls.length === 4);
  assert.equal(f.fake.calls[3].input.projectPath, f.paths[2]); finish(f.fake.calls[3]);
  await waitFor(() => f.fake.calls.length === 5);
  const tester = f.fake.calls[4]; assert.equal(tester.input.role, 'tester');
  await tester.use('Bash', { command: 'node --test' }); finish(tester);
  await waitFor(() => f.fake.calls.length === 6); finish(f.fake.calls[5]);
  await waitFor(() => f.fake.calls.length === 7); finish(f.fake.calls[6]);
  await waitIdle(f.brain, f.ids[0]);
  assert.ok(f.project(0).replies.every(r => r.status === 'done'));
});

for (const allow of [true, false]) test(`허락 답 ${allow}: 차례를 기다리다 중단하면 실행하지 않고 자리를 다음 팀에 준다`, async t => {
  const f = fixture(t); f.brain.act({ type: 'setEmployeeLimit', limit: 1 });
  f.act(0, { type: 'tellEmployee', employee: 'developer', text: '수정' });
  await waitFor(() => f.fake.calls.length === 1);
  const pending = f.fake.calls[0].use('Bash', { command: 'git commit -m test' });
  say(f, 1);
  f.act(0, { type: 'answerPermission', requestId: f.project(0).permissions[0].id, allow });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.project(0).employees.developer.status, 'queued');
  f.act(0, { type: 'stop' }); assert.equal((await pending).allowed, false);
  say(f, 2); finish(f.fake.calls[1]);
  assert.equal(f.fake.calls[2].input.projectPath, f.paths[2]);
});

test('차례 기다리는 직원을 중단하면 실행하지 않으며 실행기 시작 실패도 다음 팀을 막지 않는다', t => {
  const f = fixture(t); f.brain.act({ type: 'setEmployeeLimit', limit: 1 });
  say(f, 0); say(f, 1); say(f, 2); f.act(1, { type: 'stop' }); finish(f.fake.calls[0]);
  assert.equal(f.fake.calls.length, 2); assert.equal(f.fake.calls[1].input.projectPath, f.paths[2]);
  finish(f.fake.calls[1]);
  const runner = { start() { throw new Error('시작 실패'); } };
  const b = createBrain({ dataDir: join(f.root, 'failure-data'), runner, now: () => '2026-12-23T00:00:00.000Z' });
  for (const path of f.paths) { b.act({ type: 'addProject', path }); b.act({ type: 'say', projectId: b.getState().selectedProjectId, text: '확인' }); }
  assert.ok(b.getState().projects.every(p => p.replies[0].status === 'failed'));
});

test('팀 분리: 작업 폴더·추가 지시·메모·허락·기록이 섞이지 않고 다른 팀 파일 접근을 막는다', async t => {
  const f = fixture(t);
  for (let i = 0; i < 2; i++) {
    f.act(i, { type: 'saveMemo', employee: 'researcher', text: `팀 ${i} 메모` });
    f.act(i, { type: 'tellEmployee', employee: 'researcher', text: `팀 ${i} 조사` });
  }
  await waitFor(() => f.fake.calls.length === 2);
  const [first, second] = f.fake.calls;
  const a = f.paths.indexOf(first.input.projectPath), b = f.paths.indexOf(second.input.projectPath);
  assert.notEqual(a, b); assert.match(first.input.prompt, new RegExp(`팀 ${a} 메모`));
  assert.doesNotMatch(first.input.prompt, new RegExp(`팀 ${b} 메모`));
  assert.equal((await first.use('Read', { file_path: join(f.paths[b], 'source.txt') })).allowed, false);
  f.act(a, { type: 'tellEmployee', employee: 'researcher', text: '첫 직원에게만' });
  assert.equal(first.messages.length, 1); assert.equal(second.messages.length, 0);
  finish(first); finish(second);
  await waitFor(() => f.fake.calls.length === 4); finish(f.fake.calls[2]); finish(f.fake.calls[3]);
  await waitIdle(f.brain, f.ids[a]);
  assert.notEqual(f.project(a).replies[0].snapshots[0].id, f.project(b).replies[0].snapshots[0].id);
});

test('프로젝트 빼기: 실행·허락·차례 대기 중에는 거절하고 쉬는 층만 빼며 폴더·다른 팀 대화는 보존한다', async t => {
  const f = fixture(t); f.brain.act({ type: 'setEmployeeLimit', limit: 1 });
  f.act(0, { type: 'tellEmployee', employee: 'developer', text: '수정' });
  await waitFor(() => f.fake.calls.length === 1); say(f, 1);
  assert.equal(f.act(0, { type: 'removeProject' }).ok, false);
  assert.equal(f.act(1, { type: 'removeProject' }).ok, false);
  const pending = f.fake.calls[0].use('Bash', { command: 'git commit -m test' });
  assert.equal(f.act(0, { type: 'removeProject' }).ok, false);
  f.act(0, { type: 'stop' }); await pending; await waitIdle(f.brain, f.ids[0]);
  f.act(0, { type: 'selectProject' }); assert.equal(f.act(0, { type: 'removeProject' }).ok, true);
  assert.equal(readFileSync(join(f.paths[0], 'source.txt'), 'utf8'), 'floor-0');
  assert.equal(f.brain.getState().selectedProjectId, f.ids[1]);
  assert.equal(f.project(1).replies[0].prompt, '지시 1');
});

test('이전 office.json: 대화와 팀을 잃지 않고 기본 인원과 이름을 채운다', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'space-old-floors-'))); t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'office.json'), JSON.stringify({ projects: [{ id: 'old', name: '기존 층', path: join(root, 'project'), replies: [{ id: 'r', prompt: '이전 지시', text: '이전 대화', status: 'done', createdAt: '2026-12-23' }] }], selectedProjectId: 'old' }));
  const b = createBrain({ dataDir: root, runner: createFakeRunner().runner, now: () => '2026-12-23T00:00:00.000Z' });
  assert.equal(b.getState().employeeLimit, 3); assert.equal(b.getState().projects[0].employeeNames.leader, '밤비');
  assert.equal(b.getState().projects[0].replies[0].text, '이전 대화');
});

test('허락 답을 먼저 받으면 같은 순간 들어온 새 직원보다 먼저 자리를 얻는다', async t => {
  const f = fixture(t); f.brain.act({ type: 'setEmployeeLimit', limit: 1 });
  f.act(0, { type: 'tellEmployee', employee: 'developer', text: '수정' });
  await waitFor(() => f.fake.calls.length === 1);
  const pending = f.fake.calls[0].use('Bash', { command: 'git commit -m test' });
  f.act(0, { type: 'answerPermission', requestId: f.project(0).permissions[0].id, allow: false });
  say(f, 1);
  assert.equal(f.project(0).employees.developer.status, 'running');
  assert.equal(f.project(1).employees.leader.status, 'queued');
  assert.equal((await pending).allowed, false);
  assert.equal(f.fake.calls.length, 1);
});

test('한 직원의 여러 허락 답은 자리 하나로 함께 전달하여 서로 기다리다 멈추지 않는다', async t => {
  const f = fixture(t); f.brain.act({ type: 'setEmployeeLimit', limit: 1 });
  f.act(0, { type: 'tellEmployee', employee: 'developer', text: '수정' });
  await waitFor(() => f.fake.calls.length === 1);
  const developer = f.fake.calls[0];
  const pending = [developer.use('Bash', { command: 'git commit -m test' }), developer.use('Bash', { command: 'rm source.txt' })];
  say(f, 1);
  for (const request of f.project(0).permissions) f.act(0, { type: 'answerPermission', requestId: request.id, allow: false });
  finish(f.fake.calls[1]);
  assert.deepEqual((await Promise.all(pending)).map(r => r.allowed), [false, false]);
  assert.equal(f.project(0).employees.developer.status, 'running');
  say(f, 2); assert.equal(f.fake.calls.length, 2);
  finish(developer); await waitFor(() => f.fake.calls.length === 3);
  assert.equal(f.fake.calls[2].input.projectPath, f.paths[2]);
});

test('한 팀의 읽기 직원들도 전체 인원 제한과 차례를 지키며 다른 팀과 동시에 일한다', async t => {
  const f = fixture(t); f.brain.act({ type: 'setEmployeeLimit', limit: 1 }); say(f, 0);
  f.fake.calls[0].input.plan(['researcher', 'reviewer'].map(employee => ({ employee, title: employee, prompt: '확인', modifiesCode: false })));
  finish(f.fake.calls[0]);
  await waitFor(() => f.fake.calls.length === 2);
  assert.equal(f.fake.calls[1].input.role, 'researcher');
  assert.equal(f.project(0).employees.reviewer.status, 'queued');
  say(f, 1); finish(f.fake.calls[1]);
  assert.equal(f.fake.calls[2].input.role, 'reviewer');
  f.brain.act({ type: 'setEmployeeLimit', limit: 2 });
  assert.equal(f.fake.calls[3].input.projectPath, f.paths[1]);
  assert.equal(f.project(0).employees.reviewer.status, 'running');
  assert.equal(f.project(1).employees.leader.status, 'running');
  finish(f.fake.calls[2]); finish(f.fake.calls[3]);
  await waitFor(() => f.fake.calls.length === 5); finish(f.fake.calls[4]);
  await waitIdle(f.brain, f.ids[0]); assert.equal(f.project(0).replies[0].status, 'done');
});

test('같은 직원이 이미 자리를 되찾았으면 다음 허락 답은 그 자리에서 전달한다', async t => {
  const f = fixture(t); f.brain.act({ type: 'setEmployeeLimit', limit: 1 });
  f.act(0, { type: 'tellEmployee', employee: 'developer', text: '수정' });
  await waitFor(() => f.fake.calls.length === 1);
  const pending = [f.fake.calls[0].use('Bash', { command: 'git commit -m test' }), f.fake.calls[0].use('Bash', { command: 'rm source.txt' })];
  for (const request of f.project(0).permissions) f.act(0, { type: 'answerPermission', requestId: request.id, allow: false });
  assert.deepEqual((await Promise.all(pending)).map(r => r.allowed), [false, false]);
  assert.equal(f.project(0).employees.developer.status, 'running');
  say(f, 1); assert.equal(f.fake.calls.length, 1);
});
