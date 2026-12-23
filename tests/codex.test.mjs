import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createBrain } from '../dist/brain/index.js';
import { createCodexRunner } from '../dist/runner/codex.js';
import { createProcesses } from '../dist/runner/processes.js';
import { createFakeRunner } from '../dist/runner/fake.js';
import { waitFor, waitIdle } from './work-helpers.mjs';

async function fixture(t, mode = '', executable = 'fake') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'space-codex-')));
  const projectPath = join(root, 'project'); await mkdir(projectPath); await writeFile(join(projectPath, 'source.txt'), 'source');
  const dataDir = join(root, 'data'), log = join(root, 'rpc.jsonl');
  const processes = createProcesses(dataDir);
  // 실행 파일도 임시 폴더에만 만들며 실제 연결과 같은 stdio로 붙는다.
  const fakeBin = join(root, 'codex');
  await writeFile(fakeBin, `#!${process.execPath}\nimport ${JSON.stringify(resolve('tests/fixtures/codex-server.mjs'))};\n`, { mode: 0o755 });
  const codex = createCodexRunner({ executable: executable === 'fake' ? fakeBin : executable, env: { ...process.env, SPACE_FAKE_MODE: mode, SPACE_FAKE_LOG: log }, processes });
  const fake = createFakeRunner();
  const runner = { start(input, emit) { return ['researcher', 'reviewer'].includes(input.role) ? codex.start(input, emit) : fake.runner.start(input, emit); } };
  const brain = createBrain({ dataDir, runner, now: () => '2026-12-23T00:00:00Z' });
  brain.act({ type: 'addProject', path: projectPath }); const projectId = brain.getState().selectedProjectId;
  const act = value => brain.act({ projectId, ...value });
  act({ type: 'confirmPolicy', policy: { paid: [], services: [], secrets: ['private.json', 'secrets/'] }, confirmed: { paid: true, services: true, secrets: true } });
  t.after(async () => { act({ type: 'stop' }); await waitIdle(brain, projectId); processes.close(); await rm(root, { recursive: true, force: true }); });
  const state = () => brain.getState().projects[0];
  const reply = () => state().replies.at(-1);
  const messages = async () => { try { return (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse); } catch { return []; } };
  const start = (role = 'researcher') => { act({ type: 'say', text: '조사해 주세요' }); const leader = fake.calls[0]; assert.match(leader.input.plan([{ employee: role, title: '읽기 작업', prompt: '읽고 보고하세요', modifiesCode: false }]), /계획을 받았/); leader.emit({ type: 'done' }); };
  return { act, state, reply, messages, fake, start, projectPath, dataDir, brain, codex };
}

test('#18 연결·요약: stdio 초기화, 전용 프로필·default_permissions·never·user·출력 형식 지정, 기본 모델 유지', async t => {
  const f = await fixture(t); f.start(); await waitFor(() => f.fake.calls.length === 2);
  assert.equal(f.reply().tasks[0].report.summary, '다음 직원에게 넘길 짧은 조사 요약');
  const messages = await f.messages(), args = messages[0].args.join(' ');
  assert.match(args, /default_permissions="space-read"/); assert.match(args, /network=\{enabled=false\}/); assert.match(args, /:minimal/);
  for (const pattern of ['.[eE][nN][vV]', '*.[pP][eE][mM]', '[pP][rR][iI][vV][aA][tT][eE].[jJ][sS][oO][nN]']) assert.ok(args.includes(pattern), pattern);
  assert.ok(args.includes(f.projectPath)); assert.ok(!args.includes(':read-only')); assert.ok(!args.includes('="write"'));
  assert.deepEqual(messages.filter(m => m.method).map(m => m.method), ['initialize', 'initialized', 'account/read', 'thread/start', 'turn/start']);
  const thread = messages.find(m => m.method === 'thread/start').params;
  assert.equal(thread.permissions, 'space-read'); assert.equal(thread.approvalPolicy, 'never'); assert.equal(thread.approvalsReviewer, 'user'); assert.equal(thread.model, undefined); assert.equal(thread.sandbox, undefined);
  assert.deepEqual(messages.find(m => m.method === 'turn/start').params.outputSchema.required, ['passed', 'summary', 'problems', 'learned']);
  assert.match(f.fake.calls.at(-1).input.prompt, /짧은 조사 요약/);
  assert.equal(f.state().memos.researcher, '조사할 때 파일 이름을 먼저 확인한다.');
  assert.match(thread.developerInstructions, /비밀값.*남기지 마세요/);
});
for (const mode of ['profile', 'approval', 'reviewer', 'extends', 'logged-out']) test(`#18 시작 차단: ${mode}이면 모델 호출 없이 실패 보고`, async t => {
  const f = await fixture(t, mode); f.start(); await waitFor(() => f.fake.calls.length === 2);
  assert.equal(f.reply().tasks[0].report.passed, false);
  assert.equal((await f.messages()).some(m => m.method === 'turn/start'), false);
  assert.match(f.reply().tasks[0].report.summary, mode === 'logged-out' ? /Codex에 로그인/ : /설정이 요청과 달라/);
});
for (const mode of ['invalid', 'problems', 'turn-failed', 'disconnect']) test(`#18 결과 검사: ${mode}는 통과로 치지 않는다`, async t => {
  const f = await fixture(t, mode); f.start('reviewer'); await waitFor(() => f.fake.calls.length === 2);
  assert.equal(f.reply().tasks[0].report.passed, false);
});
test('#18 허락: 명령·패치·추가 권한·모르는 요청 모두 거절하고 화면 이력에 남긴다', async t => {
  const f = await fixture(t, 'requests'); f.start();
  await waitFor(() => f.fake.calls.length === 2);
  assert.equal(f.state().permissions.length, 4); assert.ok(f.state().permissions.every(p => p.answer === 'deny' && p.employee === '조사'));
  assert.equal(f.act({ type: 'answerPermission', requestId: f.state().permissions[0].id, allow: true }).ok, false);
  const responses = (await f.messages()).filter(m => m.id >= 100);
  assert.deepEqual(responses.map(m => m.result ?? m.error.code), [{ decision: 'decline' }, { decision: 'decline' }, { permissions: {}, scope: 'turn' }, -32601]);
});
test('#18 중단: 실행 중인 app-server를 정리하고 늦은 이벤트를 받지 않는다', async t => {
  const f = await fixture(t, 'hang'); f.start(); await waitFor(async () => (await f.messages()).some(m => m.method === 'turn/start'));
  f.act({ type: 'stop' });
  assert.equal(f.reply().status, 'stopped'); assert.equal(f.fake.calls.length, 1);
  const pid = (await f.messages())[0].pid;
  await waitFor(() => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; } });
  assert.deepEqual(JSON.parse(await readFile(join(f.dataDir, 'processes.json'), 'utf8')), []);
});
test('#18 설치 안내: codex 실행 파일이 없으면 쉬운 말로 알린다', async t => {
  const f = await fixture(t, '', '/no-such-space-codex'); f.start(); await waitFor(() => f.fake.calls.length === 2);
  assert.match(f.reply().tasks[0].report.summary, /codex를 찾지 못했습니다/);
});

for (const mode of ['steer', 'steer-failed']) test(`추가 지시는 turn/steer로 보내고 수락 응답에만 읽음: ${mode}`, async t => {
  const f = await fixture(t, mode); f.start();
  await waitFor(async () => (await f.messages()).some(m => m.method === 'turn/start'));
  assert.equal(f.act({ type: 'tellEmployee', employee: 'researcher', text: '추가로 확인해 주세요' }).ok, true);
  assert.equal(f.reply().tasks[0].messages[0].status, 'delivered');
  await waitFor(() => f.reply().tasks[0].text.includes('추가 지시 처리 뒤 활동'));
  assert.equal(f.reply().tasks[0].messages[0].status, mode === 'steer' ? 'read' : 'delivered');
  const steer = (await f.messages()).find(m => m.method === 'turn/steer');
  assert.equal(steer.params.threadId, 'fake-thread'); assert.equal(steer.params.expectedTurnId, 'fake-turn');
  assert.equal(steer.params.input[0].text, '추가로 확인해 주세요');
});
test('Codex 시작 중 추가 지시도 차례 번호를 받은 뒤 전달한다', async t => {
  const f = await fixture(t, 'steer'); f.start();
  await waitFor(() => f.reply().tasks[0].status === 'running');
  f.act({ type: 'tellEmployee', employee: 'researcher', text: '시작 중 지시' });
  await waitFor(() => f.reply().tasks[0].messages[0].status === 'read');
  assert.equal((await f.messages()).find(m => m.method === 'turn/steer').params.input[0].text, '시작 중 지시');
});


test('저장한 Codex 대화가 없어졌으면 같은 하던 내용 요약으로 새 대화를 시작한다', async t => {
  const f = await fixture(t, 'missing-thread'), events = [];
  const handle = f.codex.start({ projectPath: f.projectPath, role: 'researcher', sessionId: 'lost-thread', prompt: '하던 조사와 읽은 자료 요약', policy: { paid: [], services: [], secrets: [] } }, event => events.push(event));
  t.after(() => handle.stop());
  await waitFor(() => events.some(e => e.type === 'done' || e.type === 'failed'));
  assert.equal(events.at(-1).type, 'done');
  const messages = await f.messages();
  assert.ok(messages.some(m => m.method === 'thread/resume' && m.params.threadId === 'lost-thread'));
  const fresh = messages.find(m => m.method === 'thread/start'); assert.ok(fresh); assert.equal(fresh.params.threadId, undefined);
  assert.equal(fresh.params.permissions, 'space-read'); assert.equal(fresh.params.approvalPolicy, 'never');
  assert.equal(messages.find(m => m.method === 'turn/start').params.input[0].text, '하던 조사와 읽은 자료 요약');
});


test('사용량과 한도: Codex 누적 증가분만 더하고 캐시·반복 알림·이전 대화를 구분한다', async t => {
  const f = await fixture(t, 'usage'); f.start(); await waitFor(() => f.fake.calls.length === 2);
  assert.deepEqual(f.state().usage.researcher, { input: 17, output: 8, cacheRead: 5, cacheCreation: 3 });
  assert.deepEqual(f.state().limits.codex.primary, { usedPercent: 42, resetsAt: 12345, windowMinutes: 300 });
});

for (const mode of ['limit-structured', 'limit-turn', 'limit-fallback', 'limit-auth', 'limit-rate', 'limit-overload', 'limit-generic']) test(`Codex 한도 신호 ${mode}: 구독 한도만 멈추고 로그인·일반 429·서버 실패는 구분한다`, async t => {
  const f = await fixture(t, mode); const events = [];
  const handle = f.codex.start({ projectPath: f.projectPath, role: 'researcher', prompt: '읽기' }, e => events.push(e));
  await waitFor(() => events.some(e => ['limited', 'failed'].includes(e.type)));
  const limited = events.find(e => e.type === 'limited');
  assert.equal(!!limited, ['limit-structured', 'limit-turn', 'limit-fallback'].includes(mode));
  if (limited) assert.equal(limited.resetsAt, 1797984120);
  handle.stop();
});
