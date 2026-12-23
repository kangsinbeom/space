import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitSaved, waitIdle } from './work-helpers.mjs';
import { execFileSync } from 'node:child_process';
import { createBrain } from '../dist/brain/index.js';
import { createFakeRunner } from '../dist/runner/fake.js';
import { testWritablePaths, testProtectedPaths } from '../dist/runner/claude.js';

export async function waitFor(check) {
  for (let i = 0; i < 20000; i++) { if (check()) return; await new Promise(resolve => setImmediate(resolve)); }
  assert.fail('두뇌의 다음 상태를 기다림');
}
const dev = (title = '수정') => ({ employee: 'developer', title, prompt: `${title} 내용`, modifiesCode: true });
const tester = { employee: 'tester', title: '시험', prompt: '프로그램을 직접 실행해 시험', modifiesCode: false };
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'space-flow-')));
  const path = join(root, 'project'); await mkdir(path); await writeFile(join(path, 'source.txt'), 'before');
  const fake = createFakeRunner(); const dataDir = join(root, 'data');
  const brain = createBrain({ dataDir, runner: fake.runner, now: () => '2026-12-23T00:00:00.000Z' });
  brain.act({ type: 'addProject', path }); const projectId = brain.getState().selectedProjectId;
  const act = value => brain.act({ projectId, ...value });
  act({ type: 'confirmPolicy', policy: { paid: ['paid-tool'], services: ['service-tool'], secrets: [] }, confirmed: { paid: true, services: true, secrets: true } });
  const state = () => brain.getState().projects[0];
  const reply = () => state().replies.at(-1);
  t.after(async () => { act({ type: 'stop' }); await waitIdle(brain, projectId); await waitSaved(dataDir, state); await rm(root, { recursive: true, force: true }); });
  act({ type: 'say', text: '지시' }); const leader = fake.calls[0]; leader.emit({ type: 'session', sessionId: 'leader-session' });
  async function plan(tasks) { assert.match(leader.input.plan(tasks), /계획을 받았/); assert.equal(fake.calls.length, 1); leader.emit({ type: 'done' }); await waitFor(() => fake.calls.length > 1); return fake.calls[1]; }
  async function done(call, passed = true, problems = []) {
    const count = fake.calls.length;
    if (call.input.role === 'tester') await call.use('Bash', { command: 'node --test' });
    call.input.report({ passed, summary: passed ? '완료' : '문제 발견', problems }); call.emit({ type: 'done' });
    await waitFor(() => fake.calls.length > count || reply().status !== 'running'); return fake.calls.at(-1);
  }
  async function finishReporter(call = fake.calls.at(-1)) { assert.equal(call.input.role, 'leader'); call.emit({ type: 'text', text: '모은 결과 보고' }); call.emit({ type: 'done' }); await waitFor(() => reply().status !== 'running'); }
  return { root, path, fake, brain, act, state, reply, leader, plan, done, finishReporter };
}

test('#17 합격 1·2·7·8: 즉시 계획 접수, 순서·모델·여섯 상태, 필요한 직원만 새 대화로 호출하고 같은 팀장에게 보고', async t => {
  const f = await fixture(t); const states = []; f.brain.subscribe(s => states.push(s));
  const first = await f.plan([dev(), tester]);
  assert.deepEqual(f.reply().tasks.map(t => [t.employee, t.model]), [['developer', 'claude-opus-5-6'], ['tester', 'claude-haiku-5-5']]);
  assert.equal(f.state().employees.developer.status, 'running'); assert.equal(f.state().employees.tester.status, 'queued'); assert.equal(f.state().employees.researcher.status, 'idle');
  const pending = first.use('Bash', { command: 'git commit -m change' });
  assert.equal(f.state().permissions[0].employee, '개발'); assert.equal(f.state().employees.developer.status, 'waiting');
  f.act({ type: 'answerPermission', requestId: f.state().permissions[0].id, allow: false }); assert.equal((await pending).allowed, false);
  const testCall = await f.done(first); const reporter = await f.done(testCall);
  for (const call of [first, testCall]) assert.equal(call.input.sessionId, undefined);
  assert.equal(reporter.input.sessionId, 'leader-session'); assert.match(reporter.input.prompt, /완료/);
  assert.match(f.leader.input.plan([dev()]), /끝난 차례/);
  f.leader.emit({ type: 'done' }); assert.equal(f.reply().status, 'running');
  await f.finishReporter(reporter); assert.equal(f.state().replies.length, 1);
  assert.deepEqual(f.fake.calls.map(c => c.input.role), ['leader', 'developer', 'tester', 'leader']);
  assert.equal(f.state().employees.developer.status, 'done'); assert.ok(states.length);
});

test('#17 합격 1·2: 계획 없이 되묻거나 직접 답하면 직원을 부르지 않는다', async t => {
  const f = await fixture(t); f.leader.emit({ type: 'text', text: '어느 파일을 고칠까요?' }); f.leader.emit({ type: 'done' });
  assert.equal(f.reply().status, 'done'); assert.equal(f.fake.calls.length, 1); assert.equal(f.reply().tasks, undefined);
});

test('#17 합격 3: 마지막 코드 수정 뒤 테스트를 자동 추가하고 앞선 테스트로 대체하지 않는다', async t => {
  const f = await fixture(t); let call = await f.plan([tester, dev(), dev('두 번째 수정')]);
  assert.deepEqual(f.reply().tasks.map(t => t.employee), ['tester', 'developer', 'developer', 'tester']);
  call = await f.done(call); call = await f.done(call); call = await f.done(call); call = await f.done(call); await f.finishReporter(call);
});

test('#17 합격 4: 테스트는 Edit·Write 금지, 직접 프로그램 실행과 임시 결과물은 허용', async t => {
  const f = await fixture(t);
  await writeFile(join(f.path, 'check.test.cjs'), `const { test } = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); test('프로젝트 원본 확인', () => assert.equal(fs.readFileSync('source.txt', 'utf8'), 'before'));`);
  const call = await f.plan([tester]);
  for (const tool of ['Edit', 'Write']) assert.equal((await call.use(tool, { file_path: 'source.txt' })).allowed, false);
  await call.use('Bash', { command: 'node --test --test-reporter=tap check.test.cjs' }, () => {
    const result = execFileSync(process.execPath, ['--test', '--test-reporter=tap', 'check.test.cjs'], { cwd: f.path, encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'NODE_TEST_CONTEXT')) });
    assert.match(result, /# pass 1/);
  });
  for (const path of ['dist', 'coverage', '.pytest_cache', 'node_modules/.cache', 'tmp', '.tmp']) { await mkdir(join(f.path, path), { recursive: true }); await writeFile(join(f.path, path, 'result'), 'output'); }
  await f.done(call); assert.equal(f.reply().tasks[0].report.passed, true); assert.equal(await readFile(join(f.path, 'source.txt'), 'utf8'), 'before'); await f.finishReporter();
});

test('#17 합격 4: Bash가 원본을 수정·삭제·추가하면 전후 저장 상태로 실패와 경로를 보고', async t => {
  const f = await fixture(t); const call = await f.plan([tester]);
  await call.use('Bash', { command: 'node --test' }, () => { execFileSync(process.execPath, ['-e', 'const fs=require("node:fs"); fs.unlinkSync("source.txt"); fs.writeFileSync("new.txt","changed");'], { cwd: f.path }); });
  await f.done(call); const report = f.reply().tasks[0].report;
  assert.equal(report.passed, false); assert.match(report.problems.join(' '), /원본.*new.txt.*source.txt/); assert.match(f.fake.calls.at(-1).input.prompt, /원본/); await f.finishReporter();
});

for (const kind of ['no-report', 'no-execution', 'contradiction']) test(`#17 합격 4·5: ${kind}는 통과로 처리하지 않는다`, async t => {
  const f = await fixture(t); const call = await f.plan([tester]);
  if (kind !== 'no-execution') await call.use('Bash', { command: 'node --test' });
  if (kind !== 'no-report') call.input.report({ passed: true, summary: '통과', problems: kind === 'contradiction' ? ['실제 문제'] : [] });
  call.emit({ type: 'text', text: '모두 통과했습니다.' }); call.emit({ type: 'done' }); await waitFor(() => f.fake.calls.length === 3);
  assert.equal(f.reply().tasks[0].report.passed, false); assert.match(f.reply().flowNotice, /실패/); await f.finishReporter();
});

test('#17 합격 5: 테스트 문제를 개발에 전달하고 두 번 고쳐도 실패하면 남은 작업 중단·선택지 보고', async t => {
  const f = await fixture(t); let call = await f.plan([dev(), tester, dev('남은 작업')]);
  call = await f.done(call); call = await f.done(call, false, ['경계값 오류']);
  assert.equal(call.input.role, 'developer'); assert.match(call.input.prompt, /경계값 오류/);
  call = await f.done(call); call = await f.done(call, false, ['다시 오류']);
  call = await f.done(call); call = await f.done(call, false, ['여전히 오류']);
  assert.equal(call.input.role, 'leader'); assert.match(call.input.prompt, /2번.*선택지/);
  assert.equal(f.fake.calls.filter(c => c.input.role === 'developer').length, 3);
  assert.equal(f.reply().tasks.find(t => t.title === '남은 작업').status, 'failed'); await f.finishReporter(call);
});

test('#17 합격 5: 다시 시험을 통과하면 수정을 반복하지 않고 보고한다', async t => {
  const f = await fixture(t); let call = await f.plan([dev()]); call = await f.done(call); call = await f.done(call, false, ['문제']); call = await f.done(call); call = await f.done(call);
  assert.equal(call.input.role, 'leader'); assert.equal(f.reply().flowNotice, undefined); await f.finishReporter(call);
});

test('#17 합격 6·7: 같은 프로젝트 수정은 한 명, 허락 기다리는 동안 다음 수정은 시작하지 않는다', async t => {
  const f = await fixture(t); const call = await f.plan([dev(), dev('다음')]);
  const pending = call.use('Bash', { command: 'git push' }); assert.equal(f.fake.calls.length, 2);
  assert.equal(f.act({ type: 'say', text: '겹친 지시' }).ok, true);
  assert.equal(f.fake.calls.length, 2);
  assert.deepEqual(f.state().instructionQueue, [f.reply().id]);
  assert.equal(f.act({ type: 'cancelInstruction', replyId: f.reply().id }).ok, true);
  f.act({ type: 'answerPermission', requestId: f.state().permissions[0].id, allow: false }); await pending;
  call.input.report({ passed: true, summary: '완료', problems: [] }); call.emit({ type: 'done' });
  await waitFor(() => f.fake.calls.length === 3);
  const next = f.fake.calls.at(-1); assert.equal(next.input.role, 'developer'); assert.match(next.input.prompt, /다음/);
});

test('#17 중단: 실행 직원·허락 대기·남은 작업을 모두 막고 늦은 보고도 거절한다', async t => {
  const f = await fixture(t); const call = await f.plan([dev(), tester]); const pending = call.use('Bash', { command: 'rm source.txt' });
  f.act({ type: 'stop' }); assert.equal((await pending).allowed, false); assert.equal(call.stopped, true);
  assert.equal(f.state().permissions[0].answer, 'invalid'); assert.equal(f.reply().status, 'stopped');
  assert.ok(f.reply().tasks.every(t => t.status === 'stopped')); assert.match(call.input.report({ passed: true, summary: '늦은 보고', problems: [] }), /중단/);
  call.emit({ type: 'done' }); await new Promise(resolve => setImmediate(resolve)); assert.equal(f.fake.calls.length, 2);
});

test('#17 직원 형식: 잘못된 계획과 중복 계획을 거절한다', async t => {
  const f = await fixture(t);
  for (const value of [[], [null], [{ ...dev(), employee: 'unknown' }], [{ ...tester, modifiesCode: true }], [{ ...dev(), employee: 'leader' }]]) assert.doesNotMatch(f.leader.input.plan(value), /계획을 받았/);
  assert.equal(f.reply().tasks, undefined); assert.match(f.leader.input.plan([tester]), /계획을 받았/); assert.match(f.leader.input.plan([dev()]), /이미 계획/);
});

test('#17 되돌리기: 개발·재수정·시험 전체를 지시 전 상태 하나로 되돌린다', async t => {
  const f = await fixture(t); let call = await f.plan([dev()]); await writeFile(join(f.path, 'source.txt'), 'first');
  call = await f.done(call); call = await f.done(call, false, ['문제']); await writeFile(join(f.path, 'source.txt'), 'repair');
  call = await f.done(call); call = await f.done(call); await f.finishReporter(call);
  assert.equal(f.reply().snapshots.length, 1); const snapshotId = f.reply().snapshots[0].id;
  assert.equal((await f.act({ type: 'previewRestore', snapshotId })).ok, true);
  const preview = f.state().restorePreview; assert.ok(preview.files.every(f => !f.conflict));
  await f.act({ type: 'confirmRestore', token: preview.token, overwrite: false }); assert.equal(await readFile(join(f.path, 'source.txt'), 'utf8'), 'before');
});

test('#17 테스트 쓰기 경로: 결과 폴더만 열고 원본·외부를 가리키는 링크는 제외', async t => {
  const f = await fixture(t); await symlink(f.path, join(f.path, 'dist')); await mkdir(join(f.path, 'node_modules')); await symlink(f.root, join(f.path, 'node_modules/.cache'));
  const paths = testWritablePaths(f.path); assert.ok(!paths.includes(join(f.path, 'dist'))); assert.ok(!paths.includes(join(f.path, 'node_modules/.cache'))); assert.ok(paths.includes(join(f.path, 'coverage'))); assert.ok(!paths.includes(f.path));
});

test('#17 합격 5: 서로 다른 개발 작업에서 나온 문제도 재수정 한도를 지시 하나로 합산한다', async t => {
  const f = await fixture(t); let call = await f.plan([dev(), tester, dev('다음 수정'), tester]);
  call = await f.done(call); call = await f.done(call, false, ['첫 문제']); call = await f.done(call); call = await f.done(call);
  assert.equal(call.input.role, 'developer'); call = await f.done(call); call = await f.done(call, false, ['둘째 문제']); call = await f.done(call); call = await f.done(call, false, ['남은 문제']);
  assert.equal(call.input.role, 'leader'); assert.match(f.reply().flowNotice, /2번/); assert.equal(f.fake.calls.filter(c => c.input.role === 'developer').length, 4); await f.finishReporter(call);
});

test('#17 합격 7: 테스트의 허락도 팀장 대화에 나타나며 비밀값·유료 실행·샌드박스 해제는 허락으로 풀리지 않는다', async t => {
  const f = await fixture(t); const call = await f.plan([tester]);
  for (const args of [{ command: 'cat .env' }, { command: 'paid-tool' }, { command: 'node --test', dangerouslyDisableSandbox: true }]) assert.equal((await call.use('Bash', args)).allowed, false);
  assert.equal((await call.use('mcp__office__plan', { tasks: [dev()] })).allowed, false);
  const pending = call.use('Bash', { command: 'service-tool start', description: '시험을 위해 요청' });
  assert.equal(f.state().permissions.at(-1).employee, '테스트'); assert.equal(f.state().employees.tester.status, 'waiting'); assert.equal(f.reply().tasks[0].status, 'waiting');
  f.act({ type: 'answerPermission', requestId: f.state().permissions.at(-1).id, allow: false }); assert.equal((await pending).allowed, false);
  assert.equal(f.reply().tasks[0].status, 'running'); await f.done(call); await f.finishReporter();
});

test('#17 합격 4: 테스트 원본 보호 목록은 소스·Git·의존 파일을 닫고 시험 결과 폴더만 제외한다', async t => {
  const f = await fixture(t); await mkdir(join(f.path, 'src')); await mkdir(join(f.path, '.git')); await mkdir(join(f.path, 'node_modules/package'), { recursive: true });
  await mkdir(join(f.path, 'node_modules/.cache')); await mkdir(join(f.path, 'dist'));
  const paths = testProtectedPaths(f.path);
  for (const path of ['source.txt', 'src', '.git', 'node_modules/package']) assert.ok(paths.includes(join(f.path, path)), path);
  for (const path of ['dist', 'node_modules', 'node_modules/.cache']) assert.ok(!paths.includes(join(f.path, path)), path);
});

test('#17: 계획에 수정이 없다고 적었어도 개발이 파일을 고치면 테스트를 넣고, 개발의 참고 사항은 실패로 치지 않는다', async t => {
  const f = await fixture(t);
  const developer = await f.plan([{ ...dev(), modifiesCode: false }]);
  assert.equal(f.reply().tasks.length, 1);
  await developer.use('Edit', { file_path: 'source.txt' });
  assert.deepEqual(f.reply().tasks.map(t => t.employee), ['developer', 'tester']);
  const next = await f.done(developer, true, ['참고: 경고가 하나 나옴']);
  assert.equal(next.input.role, 'tester'); assert.equal(f.reply().tasks[0].status, 'done');
  await f.finishReporter(await f.done(next));
});

const researcher = { employee: 'researcher', title: '조사', prompt: '필요한 내용을 찾아 짧게 요약', modifiesCode: false };
const reviewer = { employee: 'reviewer', title: '검토', prompt: '수정 결과 검토', modifiesCode: false };
test('#18 조사 요약: 다음 개발의 지시에 짧은 보고를 전달한다', async t => {
  const f = await fixture(t); const call = await f.plan([researcher, dev()]);
  call.input.report({ passed: true, summary: '설정 파일의 경계값을 확인할 것', problems: [] }); call.emit({ type: 'done' });
  await waitFor(() => f.fake.calls.length === 3);
  assert.equal(f.fake.calls.at(-1).input.role, 'developer'); assert.match(f.fake.calls.at(-1).input.prompt, /설정 파일의 경계값/);
});
test('#18 동시 실행: 잇달아 있는 조사·검토·테스트는 함께 읽고 개발과는 겹치지 않는다', async t => {
  const f = await fixture(t); const seen = []; f.brain.subscribe(s => seen.push(s));
  await f.plan([researcher, reviewer, tester, dev()]); await waitFor(() => f.fake.calls.length === 4);
  assert.deepEqual(f.fake.calls.slice(1).map(c => c.input.role), ['researcher', 'reviewer', 'tester']);
  assert.ok(f.reply().tasks.slice(0, 3).every(t => t.status === 'running'));
  for (const call of f.fake.calls.slice(1)) {
    if (call.input.role === 'tester') await call.use('Bash', { command: 'node --test' });
    call.input.report({ passed: true, summary: '완료', problems: [] }); call.emit({ type: 'done' });
  }
  await waitFor(() => f.fake.calls.length === 5); assert.equal(f.fake.calls.at(-1).input.role, 'developer');
  assert.ok(f.reply().tasks.slice(0, 3).every(t => t.status === 'done'));
  assert.ok(seen.some(s => s.projects[0].employees.researcher.status === 'running' && s.projects[0].employees.reviewer.status === 'running'));
});
test('#18 같은 직원: 조사 두 건은 차례로 실행하고 한 직원에게 일을 겹쳐 맡기지 않는다', async t => {
  const f = await fixture(t); const call = await f.plan([researcher, researcher]); assert.equal(f.fake.calls.length, 2);
  await f.done(call); assert.equal(f.fake.calls.at(-1).input.role, 'researcher');
});
test('#18 중단: 동시에 읽는 직원을 모두 정리하고 늦은 보고를 거절한다', async t => {
  const f = await fixture(t); await f.plan([researcher, reviewer, dev()]); await waitFor(() => f.fake.calls.length === 3);
  const readers = f.fake.calls.slice(1); f.act({ type: 'stop' });
  for (const call of readers) { assert.equal(call.stopped, true); assert.match(call.input.report({ passed: true, summary: '늦은 결과', problems: [] }), /중단/); }
  assert.equal(f.fake.calls.length, 3);
});
async function reportCall(call, passed = true, problems = []) {
  if (call.input.role === 'tester') await call.use('Bash', { command: 'node --test' });
  call.input.report({ passed, summary: passed ? '완료' : '문제 발견', problems }); call.emit({ type: 'done' });
}
async function batchAfter(f, from) {
  await waitFor(() => f.fake.calls.length >= from + 2);
  return f.fake.calls.slice(from, from + 2);
}
test('#18 검토 문제: 통과라고 해도 문제 목록이 있으면 개발에게 돌려보내고 시험·검토를 다시 한다', async t => {
  const f = await fixture(t); const first = await f.plan([dev(), reviewer]);
  await reportCall(first); const readers = await batchAfter(f, 2);
  await reportCall(readers.find(c => c.input.role === 'tester'));
  await reportCall(readers.find(c => c.input.role === 'reviewer'), true, ['검토에서 찾은 문제']);
  await waitFor(() => f.fake.calls.length === 5); const fix = f.fake.calls[4];
  assert.equal(fix.input.role, 'developer'); assert.match(fix.input.prompt, /검토에서 찾은 문제/);
  await reportCall(fix); const checks = await batchAfter(f, 5);
  assert.deepEqual(checks.map(c => c.input.role).sort(), ['reviewer', 'tester']);
  for (const call of checks) await reportCall(call);
  await waitFor(() => f.fake.calls.at(-1).input.role === 'leader'); await f.finishReporter();
});
test('#18 다시 고치기: 테스트와 검토의 문제를 합쳐 지시 하나에서 두 번 뒤 멈춘다', async t => {
  const f = await fixture(t); const first = await f.plan([dev(), tester, reviewer]); await reportCall(first);
  for (let round = 0; round < 3; round++) {
    const from = 2 + round * 3; const readers = await batchAfter(f, from);
    const failing = round === 0 ? 'tester' : 'reviewer';
    for (const call of readers) await reportCall(call, call.input.role !== failing, call.input.role === failing ? [`문제 ${round}`] : []);
    await waitFor(() => f.fake.calls.length > from + 2);
    const next = f.fake.calls[from + 2];
    if (round < 2) { assert.equal(next.input.role, 'developer'); assert.match(next.input.prompt, new RegExp(`문제 ${round}`)); await reportCall(next); }
    else assert.equal(next.input.role, 'leader');
  }
  assert.match(f.reply().flowNotice, /2번/); assert.equal(f.fake.calls.filter(c => c.input.role === 'developer').length, 3); await f.finishReporter();
});

test('직원은 맡은 일과 함께 사용자의 원래 지시를 참고로 받는다', async t => {
  const f = await fixture(t); const developer = await f.plan([dev(), tester]);
  assert.match(developer.input.prompt, /수정 내용[\s\S]*사용자의 원래 지시[\s\S]*지시/);
  await f.finishReporter(await f.done(await f.done(developer)));
});
