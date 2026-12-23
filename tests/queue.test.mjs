import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrain } from '../dist/brain/index.js';
import { createFakeRunner } from '../dist/runner/fake.js';
import { waitFor } from './work-helpers.mjs';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'space-queue-')));
  const path = join(root, 'project'), dataDir = join(root, 'data'); mkdirSync(path);
  writeFileSync(join(path, 'source.txt'), 'before');
  const fake = createFakeRunner();
  const make = runner => createBrain({ dataDir, runner, now: () => '2026-12-23T00:00:00.000Z' });
  const brain = make(fake.runner); brain.act({ type: 'addProject', path });
  const projectId = brain.getState().selectedProjectId;
  const act = a => brain.act({ projectId, ...a });
  const state = () => brain.getState().projects[0];
  act({ type: 'confirmPolicy', policy: { paid: [], services: [], secrets: [] }, confirmed: { paid: true, services: true, secrets: true } });
  t.after(async () => {
    for (const id of state().instructionQueue ?? []) act({ type: 'cancelInstruction', replyId: id });
    act({ type: 'stop' });
    await waitFor(() => act({ type: 'say', text: '' }).reason === '보낼 말을 적어 주세요.');
    rmSync(root, { recursive: true, force: true });
  });
  return { root, path, dataDir, brain, make, fake, act, state, projectId };
}
const instructed = text => `${text}\n\n작업을 마칠 때 report의 learned에 다음 작업에 필요한 배운 점을 짧게 적으세요. 없으면 빈 글을 쓰세요. 비밀값, 개인 키, 토큰, 비밀번호는 남기지 마세요.`;
for (const ending of ['done', 'failed', 'stopped']) test(`지시 줄: 앞 지시가 ${ending}이면 다음 지시를 순서대로 시작한다`, async t => {
  const f = fixture(t), seen = []; f.brain.subscribe(s => seen.push(s.projects[0]));
  f.act({ type: 'say', text: '첫째' }); f.act({ type: 'say', text: '둘째' }); f.act({ type: 'say', text: '셋째' });
  const p = f.state(); assert.deepEqual(p.instructionQueue.map(id => p.replies.find(r => r.id === id).prompt), ['둘째', '셋째']);
  assert.equal(f.fake.calls.length, 1);
  if (ending === 'stopped') f.act({ type: 'stop' }); else f.fake.calls[0].emit({ type: ending, reason: '실패' });
  await waitFor(() => f.fake.calls.length === 2); assert.equal(f.fake.calls[1].input.prompt, instructed('둘째'));
  f.fake.calls[1].emit({ type: 'done' }); assert.equal(f.fake.calls[2].input.prompt, instructed('셋째'));
  assert.ok(seen.some(p => p.instructionQueue?.length === 2));
});
test('기다리는 지시와 순서를 상태에 저장하고 재시작해도 대화와 함께 남긴다', t => {
  const f = fixture(t); f.act({ type: 'say', text: '첫째' }); f.act({ type: 'say', text: '둘째' });
  const next = f.make(createFakeRunner().runner).getState().projects[0];
  assert.deepEqual(next.instructionQueue, f.state().instructionQueue); assert.deepEqual(next.replies.map(r => r.prompt), ['첫째', '둘째']);
  assert.equal(next.replies[0].status, 'stopped'); assert.equal(next.replies[1].status, 'queued');
});
test('기다리는 지시를 취소하면 실행하지 않고 다른 지시 순서를 지킨다', t => {
  const f = fixture(t); for (const text of ['첫째', '취소할 일', '셋째']) f.act({ type: 'say', text });
  const id = f.state().instructionQueue[0]; assert.equal(f.act({ type: 'cancelInstruction', replyId: id }).ok, true);
  assert.equal(f.act({ type: 'cancelInstruction', replyId: id }).ok, false);
  f.fake.calls[0].emit({ type: 'done' }); assert.equal(f.fake.calls[1].input.prompt, instructed('셋째'));
  assert.match(f.state().replies[1].reason, /취소/);
});
test('되묻기로 끝나면 다음 지시를 시작하지 않고 알리며 사용자 답을 먼저 처리한다', t => {
  const f = fixture(t); f.act({ type: 'say', text: '고쳐 줘' }); f.act({ type: 'say', text: '나중 일' });
  f.fake.calls[0].emit({ type: 'session', sessionId: 'question-session' });
  f.fake.calls[0].input.question('어느 파일인가요?'); f.fake.calls[0].emit({ type: 'done' });
  assert.equal(f.fake.calls.length, 1); assert.match(f.state().queueNotice, /어느 파일/);
  f.act({ type: 'say', text: 'source.txt입니다' }); assert.equal(f.fake.calls[1].input.sessionId, undefined);
  assert.equal(f.fake.calls[1].input.prompt, instructed('앞서 받은 지시: 고쳐 줘\n확인할 질문: 어느 파일인가요?\n사용자의 답: source.txt입니다'));
  f.fake.calls[1].emit({ type: 'done' }); assert.equal(f.fake.calls[2].input.prompt, instructed('나중 일'));
});
test('먼저 하기는 팀장 대화를 따로 보존하고 중첩해서 멈춘 지시를 역순으로 잇는다', t => {
  const f = fixture(t); f.act({ type: 'say', text: '원래 일' });
  f.fake.calls[0].emit({ type: 'session', sessionId: 'original' });
  f.act({ type: 'say', text: '급한 일', first: true }); assert.equal(f.fake.calls[0].stopped, true);
  f.fake.calls[1].emit({ type: 'session', sessionId: 'urgent' });
  f.act({ type: 'say', text: '아주 급한 일', first: true });
  f.fake.calls[2].emit({ type: 'session', sessionId: 'most-urgent' }); f.fake.calls[2].emit({ type: 'done' });
  assert.equal(f.fake.calls[3].input.sessionId, 'urgent'); f.fake.calls[3].emit({ type: 'done' });
  assert.equal(f.fake.calls[4].input.sessionId, 'original');
  f.fake.calls[0].emit({ type: 'text', text: '늦은 알림' }); assert.equal(f.state().replies[0].text, '');
});
test('먼저 하기: 남은 작업·대화 번호·수정 파일을 남기고 허락을 무효화한 뒤 이어 갈 때 다시 묻는다', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '원래 수정' });
  const leader = f.fake.calls[0]; leader.emit({ type: 'session', sessionId: 'leader-original' });
  leader.input.plan([{ employee: 'developer', title: '수정', prompt: '수정', modifiesCode: true }]); leader.emit({ type: 'done' });
  await waitFor(() => f.fake.calls.length === 2); const dev = f.fake.calls[1]; dev.emit({ type: 'session', sessionId: 'developer-original' });
  await dev.use('Write', { file_path: 'source.txt', content: 'changed' }, () => writeFileSync(join(f.path, 'source.txt'), 'changed'));
  const permission = dev.use('Bash', { command: 'git commit -m change' }); const id = f.state().permissions[0].id;
  f.act({ type: 'say', text: '먼저 확인', first: true }); assert.equal((await permission).allowed, false);
  await waitFor(() => f.fake.calls.length === 3);
  let r = f.state().replies[0]; assert.equal(r.status, 'stopped'); assert.equal(r.remainingTasks.length, 2); assert.deepEqual(r.pausedFiles, ['source.txt']);
  assert.equal(f.state().permissions[0].answer, 'invalid'); assert.equal(f.act({ type: 'answerPermission', requestId: id, allow: true }).ok, false);
  f.fake.calls[2].emit({ type: 'done' }); await waitFor(() => f.fake.calls.length === 4);
  const resumed = f.fake.calls[3]; assert.equal(resumed.input.sessionId, 'developer-original');
  const again = resumed.use('Bash', { command: 'git commit -m change' });
  assert.equal(f.state().permissions[1].answer, 'pending'); f.act({ type: 'answerPermission', requestId: f.state().permissions[1].id, allow: false }); await again;
  resumed.input.report({ passed: true, summary: '수정 완료', problems: [] }); resumed.emit({ type: 'done' });
  await waitFor(() => f.fake.calls.length === 5); const check = f.fake.calls[4]; assert.equal(check.input.role, 'tester');
  await check.use('Bash', { command: 'node --test' }); check.input.report({ passed: true, summary: '통과', problems: [] }); check.emit({ type: 'done' });
  await waitFor(() => f.fake.calls.length === 6); assert.equal(f.fake.calls[5].input.sessionId, 'leader-original');
});
test('멈춘 지시의 되돌리기는 다른 지시가 고친 파일을 충돌로 보이고 확인 없이 지우지 않는다', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '처음 수정' });
  const lead = f.fake.calls[0]; lead.input.plan([{ employee: 'developer', title: '수정', prompt: '수정', modifiesCode: true }]); lead.emit({ type: 'done' });
  await waitFor(() => f.fake.calls.length === 2); writeFileSync(join(f.path, 'source.txt'), 'first');
  f.act({ type: 'say', text: '다른 수정', first: true }); await waitFor(() => f.fake.calls.length === 3);
  const other = f.fake.calls[2]; other.input.plan([{ employee: 'developer', title: '다른 수정', prompt: '다른 수정', modifiesCode: true }]); other.emit({ type: 'done' });
  await waitFor(() => f.fake.calls.length === 4); writeFileSync(join(f.path, 'source.txt'), 'other');
  f.act({ type: 'stop' });
  await waitFor(() => f.fake.calls.length === 5); f.act({ type: 'stop' });
  await waitFor(() => f.act({ type: 'say', text: '' }).reason === '보낼 말을 적어 주세요.');
  const snapshotId = f.state().replies[0].snapshots[0].id;
  assert.equal((await f.act({ type: 'previewRestore', snapshotId })).ok, true);
  assert.equal(f.state().restorePreview.files.find(f => f.path === 'source.txt').conflict, true);
  await f.act({ type: 'confirmRestore', token: f.state().restorePreview.token, overwrite: false });
  assert.equal(readFileSync(join(f.path, 'source.txt'), 'utf8'), 'other'); assert.match(f.state().restorePreview.notice, /확인/);
});
test('이미 기다리는 지시를 먼저 골라도 취소한 지시는 시작하지 않는다', t => {
  const f = fixture(t); for (const text of ['첫째', '둘째', '셋째']) f.act({ type: 'say', text });
  const [second, third] = f.state().instructionQueue;
  f.act({ type: 'firstInstruction', replyId: third }); assert.equal(f.fake.calls[1].input.prompt, instructed('셋째'));
  f.act({ type: 'cancelInstruction', replyId: second }); f.fake.calls[1].emit({ type: 'done' }); assert.equal(f.fake.calls[2].input.prompt, instructed('첫째'));
});
