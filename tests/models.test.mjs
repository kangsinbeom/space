import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrain } from '../dist/brain/index.js';
import { createFakeRunner } from '../dist/runner/fake.js';
import { models } from '../dist/models.js';
import { floorStatus } from '../src/renderer/office-state.js';
import { waitFor, waitIdle } from './work-helpers.mjs';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'space-models-'))), path = join(root, 'project'), dataDir = join(root, 'data');
  mkdirSync(path); writeFileSync(join(path, 'source.txt'), '내용');
  const fake = createFakeRunner(), make = () => createBrain({ dataDir, runner: fake.runner, now: () => '2026-12-23T00:00:00Z' });
  const brain = make(); brain.act({ type: 'addProject', path }); const projectId = brain.getState().selectedProjectId;
  const act = a => brain.act({ projectId, ...a }), state = () => brain.getState().projects[0], reply = () => state().replies.at(-1);
  act({ type: 'confirmPolicy', policy: { paid: [], services: [], secrets: [] }, confirmed: { paid: true, services: true, secrets: true } });
  t.after(async () => { act({ type: 'stop' }); await waitIdle(brain, projectId); rmSync(root, { recursive: true, force: true }); });
  return { fake, brain, act, state, reply, make, dataDir, path };
}
const planned = (employee, difficulty) => ({ employee, difficulty, title: employee, prompt: '맡은 일', modifiesCode: employee === 'developer' });
const done = (call, passed = true) => { call.input.report?.({ passed, summary: passed ? '완료' : '문제 발견', problems: passed ? [] : ['수정 필요'] }); call.emit({ type: 'done' }); };
async function plan(f, values) {
  f.act({ type: 'say', text: '계획해 주세요' }); const leader = f.fake.calls.at(-1);
  assert.match(leader.input.plan(values), /계획을 받았/); leader.emit({ type: 'done' });
  await waitFor(() => f.fake.calls.at(-1) !== leader);
  return f.fake.calls.at(-1);
}

test('합격 1: 팀장·개발 좋은 모델, 테스트 가벼운 모델, 조사·검토 Codex 기본 모델', async t => {
  const f = fixture(t);
  f.act({ type: 'say', text: '기본값 확인' }); assert.equal(f.fake.calls[0].input.model, models.good); assert.equal(f.fake.calls[0].input.engine, 'claude'); done(f.fake.calls[0]); await waitIdle(f.brain, f.state().id);
  const call = await plan(f, ['developer', 'tester', 'researcher', 'reviewer'].map(role => planned(role)));
  assert.deepEqual(f.reply().tasks.map(t => [t.model, t.engine]), [[models.good, 'claude'], [models.light, 'claude'], [models.default, 'codex'], [models.default, 'codex']]);
  assert.equal(call.input.model, models.good);
});

test('합격 2: 쉬운 개발·보통 테스트와 Claude 조사·검토의 난이도를 모델로 바꾸고 계획·구독에 표시, 팀장은 유지', async t => {
  const f = fixture(t), states = []; f.brain.subscribe(s => states.push(s));
  for (const employee of ['researcher', 'reviewer']) assert.equal(f.act({ type: 'setEmployee', employee, engine: 'claude' }).ok, true);
  const call = await plan(f, [planned('developer', 'easy'), planned('tester', 'normal'), planned('researcher', 'easy'), planned('reviewer', 'normal')]);
  assert.deepEqual(f.reply().tasks.map(t => t.model), [models.light, models.good, models.light, models.good]);
  assert.equal(call.input.model, models.light); assert.equal(f.fake.calls[0].input.model, models.good);
  assert.ok(states.some(s => s.projects[0].replies.at(-1)?.tasks?.[0].difficulty === 'easy'));
});

test('합격 2: 잘못된 난이도는 계획 입구에서 거절한다', t => {
  const f = fixture(t); f.act({ type: 'say', text: '계획' });
  assert.doesNotMatch(f.fake.calls[0].input.plan([planned('developer', 'hard')]), /계획을 받았/);
  assert.equal(f.reply().tasks, undefined);
});

for (const override of [false, true]) test(`합격 3·4: 가벼운 개발 실패를 재수정할 때 좋은 모델로 상향, 직원 기본값 우선 ${override}`, async t => {
  const f = fixture(t);
  if (override) f.act({ type: 'setEmployee', employee: 'developer', engine: 'claude', model: 'light' });
  const dev = await plan(f, [planned('developer', 'easy')]); done(dev);
  await waitFor(() => f.fake.calls.at(-1).input.role === 'tester'); const tester = f.fake.calls.at(-1);
  await tester.use('Bash', { command: 'node --test' }); done(tester, false);
  await waitFor(() => f.fake.calls.at(-1).input.role === 'developer');
  assert.equal(f.fake.calls.at(-1).input.model, override ? models.light : models.good);
  assert.equal(f.reply().tasks.find(t => t.title === '다시 시험').model, models.good);
});

test('합격 4: 직원별 기본 모델·실행 도구 저장과 재실행, 직접 지시에도 우선하고 다른 직원·대화 보존', async t => {
  const f = fixture(t);
  assert.equal(f.act({ type: 'setEmployee', employee: 'researcher', engine: 'claude', model: 'light' }).ok, true);
  assert.equal(f.act({ type: 'setEmployee', employee: 'tester', engine: 'claude', model: 'good' }).ok, true);
  const call = await plan(f, [planned('researcher', 'normal')]); assert.equal(call.input.model, models.light); assert.equal(call.input.engine, 'claude');
  for (const tool of ['Write', 'Edit', 'Bash', 'mcp__office__plan', 'mcp__office__question']) assert.equal((await call.use(tool, { file_path: 'source.txt', command: 'node --test' })).allowed, false);
  assert.equal((await call.use('Read', { file_path: 'source.txt' })).allowed, true);
  assert.equal((await call.use('mcp__office__report', {})).allowed, true);
  done(call); await waitFor(() => f.fake.calls.at(-1).input.role === 'leader'); done(f.fake.calls.at(-1)); await waitIdle(f.brain, f.state().id);
  const saved = f.make().getState().projects[0]; assert.deepEqual(saved.employeeSettings, f.state().employeeSettings); assert.equal(saved.replies.length, 1);
  assert.equal(saved.employeeSettings.developer, undefined);
  f.act({ type: 'tellEmployee', employee: 'researcher', text: '직접 조사' }); await waitFor(() => f.fake.calls.at(-1).input.role === 'researcher'); assert.equal(f.fake.calls.at(-1).input.model, models.light);
});

test('합격 5: 개발·테스트 Codex와 팀장 도구 변경을 두뇌에서도 거절하고 까닭을 보인다', t => {
  const f = fixture(t);
  for (const employee of ['developer', 'tester']) {
    const result = f.act({ type: 'setEmployee', employee, engine: 'codex' }); assert.equal(result.ok, false); assert.match(result.reason, /묻지 않고 파일을 삭제.*시험 실행까지 매번/);
  }
  assert.match(f.act({ type: 'setEmployee', employee: 'leader', engine: 'codex' }).reason, /팀장은 Claude/);
  assert.equal(f.state().employeeSettings, undefined); assert.equal(f.fake.calls.length, 0);
});

test('합격 5: 저장 파일에 금지된 Codex 작업이 있어도 실행 전에 두뇌가 차단한다', async t => {
  const f = fixture(t);
  const state = f.brain.getState(), p = state.projects[0];
  p.replies.push({ id: 'old', prompt: '이전 작업', text: '', status: 'running', phase: 'work', tasks: [{ ...planned('developer', 'easy'), id: 'task', engine: 'codex', model: 'default', status: 'running', text: '' }] });
  writeFileSync(join(f.dataDir, 'office.json'), JSON.stringify(state));
  const restored = f.make(); restored.act({ type: 'answerRecovery', projectId: p.id, replyId: 'old', resume: true });
  await waitFor(() => restored.getState().projects[0].replies[0].tasks[0].report);
  assert.equal(f.fake.calls.some(c => c.input.role === 'developer'), false);
  assert.match(restored.getState().projects[0].replies[0].tasks[0].report.summary, /삭제/);
  restored.act({ type: 'stop', projectId: p.id }); await waitIdle(restored, p.id);
});

test('합격 6: 실행기 토큰을 직원·프로젝트별 합산해 저장하고 한도는 받은 알림만, 늦은 이벤트 무시', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '사용량' }); const leader = f.fake.calls[0];
  const tokens = { input: 10, output: 3, cacheRead: 4, cacheCreation: 2 };
  assert.equal(f.state().limits, undefined);
  leader.emit({ type: 'usage', tokens }); leader.emit({ type: 'usage', tokens });
  leader.emit({ type: 'limits', limits: { five_hour: { status: 'allowed_warning', usedPercent: 80, resetsAt: 123 } } });
  done(leader); await waitIdle(f.brain, f.state().id);
  leader.emit({ type: 'usage', tokens }); assert.deepEqual(f.state().usage.leader, { input: 20, output: 6, cacheRead: 8, cacheCreation: 4 });
  const call = await plan(f, [planned('researcher', 'normal')]); call.emit({ type: 'usage', tokens });
  call.emit({ type: 'limits', limits: { primary: { usedPercent: 40, windowMinutes: 300 } } });
  assert.deepEqual(f.state().usage.researcher, tokens); assert.equal(f.state().limits.codex.primary.usedPercent, 40); assert.equal(f.state().limits.claude.five_hour.status, 'allowed_warning');
  done(call); await waitFor(() => f.fake.calls.at(-1).input.role === 'leader'); done(f.fake.calls.at(-1)); await waitIdle(f.brain, f.state().id);
  assert.deepEqual(f.make().getState().projects[0].usage, f.state().usage);
  const other = join(f.path, 'other'); mkdirSync(other); f.brain.act({ type: 'addProject', path: other }); assert.equal(f.brain.getState().projects[1].usage, undefined);
});

test('함께 수정: 이어하기·되묻기·한도 답을 기다리는 층은 색·기호·답 기다림을 표시하고 답 뒤 해제', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '질문' }); const leader = f.fake.calls[0]; leader.input.question('어느 쪽인가요?'); done(leader); await waitIdle(f.brain, f.state().id);
  assert.deepEqual(floorStatus(f.state()), { symbol: '?', label: '답 기다림', color: '#805300' });
  f.act({ type: 'say', text: '답' }); assert.equal(floorStatus(f.state()).label, '일하는 중');
  for (const project of [{ replies: [{ status: 'stopped', recovery: true }] }, { replies: [], queueNotice: '한도가 풀리면 계속할까요?' }]) assert.equal(floorStatus(project).symbol, '?');
});


for (const earlier of [false, true]) test(`합격 3: 가벼운 개발이 실행 중 실패해도 좋은 모델로 다시 고친다, 앞선 개발 ${earlier}`, async t => {
  const f = fixture(t); let call = await plan(f, [...(earlier ? [planned('developer', 'normal')] : []), planned('developer', 'easy')]);
  if (earlier) { const previous = call; done(previous); await waitFor(() => f.fake.calls.at(-1) !== previous); call = f.fake.calls.at(-1); }
  call.emit({ type: 'failed', reason: '수정 실패' });
  await waitFor(() => f.fake.calls.at(-1) !== call);
  assert.equal(f.fake.calls.at(-1).input.role, 'developer'); assert.equal(f.fake.calls.at(-1).input.model, models.good);
  assert.equal(f.reply().tasks[earlier ? 2 : 1].title, '다시 하기 1');
});

test('합격 2·4: 팀장 기본값은 사용자가 바꿀 수 있고 계획 난이도로는 바뀌지 않는다', async t => {
  const f = fixture(t); assert.equal(f.act({ type: 'setEmployee', employee: 'leader', engine: 'claude', model: 'light' }).ok, true);
  await plan(f, [planned('developer', 'normal')]); assert.equal(f.fake.calls[0].input.model, models.light); assert.equal(f.reply().tasks[0].model, models.good);
});
