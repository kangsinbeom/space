import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrain } from '../dist/brain/index.js';
import { createFakeRunner } from '../dist/runner/fake.js';
import { waitFor, waitIdle } from './work-helpers.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'space-background-'));
  const path = join(root, 'project'), dataDir = join(root, 'data'); mkdirSync(path);
  const fake = createFakeRunner();
  const make = () => createBrain({ dataDir, runner: fake.runner, now: () => '2026-12-23T00:00:00Z' });
  const brain = make(); brain.act({ type: 'addProject', path });
  const projectId = brain.getState().selectedProjectId;
  const act = value => brain.act({ projectId, ...value });
  const notices = [], states = [];
  brain.subscribe(s => { notices.push(...s.notifications); states.push(s); });
  act({ type: 'confirmPolicy', policy: { paid: [], services: [], secrets: [] }, confirmed: { paid: true, services: true, secrets: true } });
  t.after(async () => {
    for (const id of brain.getState().projects[0].instructionQueue ?? []) act({ type: 'cancelInstruction', replyId: id });
    act({ type: 'stop' }); await waitIdle(brain, projectId); rmSync(root, { recursive: true, force: true });
  });
  return { brain, fake, act, notices, states, projectId, root, dataDir, make };
}
async function developer(f) {
  f.act({ type: 'say', text: '수정' });
  f.fake.calls[0].input.plan([{ employee: 'developer', title: '수정', prompt: '수정', modifiesCode: true }]);
  f.fake.calls[0].emit({ type: 'done' });
  await waitFor(() => f.fake.calls.length === 2);
  return f.fake.calls[1];
}

test('창을 숨기고 구독을 끊어도 일이 끝까지 이어지고 작업 완료를 한 번 알린다', t => {
  const f = fixture(t); const unsubscribe = f.brain.subscribe(() => {});
  f.act({ type: 'say', text: '비밀인 지시 내용' }); unsubscribe();
  f.act({ type: 'viewConversation' });
  f.fake.calls[0].emit({ type: 'done' });
  assert.equal(f.brain.getState().projects[0].replies[0].status, 'done');
  f.act({ type: 'setEmployeeLimit', limit: 2 }); f.fake.calls[0].emit({ type: 'done' });
  assert.deepEqual(f.notices.map(n => n.kind), ['done']);
  assert.equal(f.notices[0].body, '작업이 끝났습니다');
  assert.equal(f.brain.getState().background.working, 0);
});

test('허락 필요 알림은 요청마다 한 번, 명령·파일 내용은 넣지 않고 허락만 기다리면 잠들기 방지를 끈다', async t => {
  const f = fixture(t), dev = await developer(f);
  assert.equal(f.brain.getState().background.working, 1);
  const pending = dev.use('Bash', { command: 'git commit -m private-content' });
  const q = f.brain.getState().projects[0].permissions[0];
  assert.deepEqual(f.brain.getState().background, { working: 0, waiting: 1, unfinished: true });
  f.act({ type: 'setEmployeeLimit', limit: 2 });
  assert.deepEqual(f.notices.map(n => n.kind), ['permission']);
  assert.equal(f.notices[0].replyId, q.replyId);
  assert.equal(f.notices[0].body, '실행 허락이 필요합니다');
  assert.ok(!JSON.stringify(f.notices).includes('private-content'));
  assert.equal(q.answer, 'pending');
  f.act({ type: 'answerPermission', requestId: q.id, allow: false }); await pending;
  assert.equal(f.brain.getState().background.working, 1);
  const again = dev.use('Bash', { command: 'git commit -m private-content' });
  const q2 = f.brain.getState().projects[0].permissions[1];
  assert.equal(f.notices.length, 2);
  f.act({ type: 'answerPermission', requestId: q2.id, allow: false }); await again;
});

test('다른 직원이 일하고 있으면 한 직원이 허락을 기다려도 잠들기 방지는 유지한다', async t => {
  const f = fixture(t), dev = await developer(f);
  const path = join(f.root, 'other'); mkdirSync(path); f.brain.act({ type: 'addProject', path });
  const other = f.brain.getState().selectedProjectId;
  f.brain.act({ type: 'say', projectId: other, text: '둘째 팀' });
  const pending = dev.use('Bash', { command: 'git commit -m change' });
  assert.equal(f.brain.getState().background.working, 1);
  f.act({ type: 'stop' }); f.brain.act({ type: 'stop', projectId: other });
  return pending;
});

test('사용자 검토 필요와 막혀서 멈춤은 각각 한 번 알리고 질문·실패의 비밀 내용을 담지 않는다', t => {
  const f = fixture(t); f.act({ type: 'say', text: '확인' });
  f.fake.calls[0].input.question('private-question'); f.fake.calls[0].emit({ type: 'done' });
  f.act({ type: 'setEmployeeLimit', limit: 2 });
  f.act({ type: 'say', text: '다시' }); f.fake.calls[1].emit({ type: 'failed', reason: 'private-failure' });
  f.act({ type: 'setEmployeeLimit', limit: 3 });
  assert.deepEqual(f.notices.map(n => n.kind), ['review', 'blocked']);
  assert.ok(!JSON.stringify(f.notices).includes('private-'));
});

test('직원 실패를 팀장이 보고한 경우 완료 대신 막힘 알림을 보낸다', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '조사' });
  f.fake.calls[0].input.plan([{ employee: 'researcher', title: '조사', prompt: '조사', modifiesCode: false }]);
  f.fake.calls[0].emit({ type: 'done' }); await waitFor(() => f.fake.calls.length === 2);
  f.fake.calls[1].emit({ type: 'failed', reason: '실패' });
  await waitFor(() => f.fake.calls.length === 3); f.fake.calls[2].emit({ type: 'done' });
  await waitFor(() => f.brain.getState().projects[0].replies[0].status === 'done');
  assert.deepEqual(f.notices.map(n => n.kind), ['blocked']);
});

for (const kind of ['permission', 'review', 'blocked', 'done']) test(`그 팀장 대화를 보는 중에는 ${kind} 알림을 생략하고 뒤늦게 반복하지 않는다`, async t => {
  const f = fixture(t); f.act({ type: 'viewConversation', employee: 'leader' });
  if (kind === 'permission') {
    const dev = await developer(f);
    const pending = dev.use('Bash', { command: 'git commit -m change' });
    const q = f.brain.getState().projects[0].permissions[0];
    f.act({ type: 'answerPermission', requestId: q.id, allow: false }); await pending;
  } else {
    f.act({ type: 'say', text: '일' });
    if (kind === 'review') f.fake.calls[0].input.question('확인해 주세요');
    f.fake.calls[0].emit({ type: kind === 'blocked' ? 'failed' : 'done', reason: '막힘' });
  }
  f.brain.act({ type: 'viewConversation' }); f.act({ type: 'setEmployeeLimit', limit: 2 });
  assert.equal(f.notices.length, 0);
});

test('다른 직원 대화나 다른 프로젝트를 보면 알리고, 알림을 누르면 해당 대화를 고른다', t => {
  const f = fixture(t); f.act({ type: 'viewConversation', employee: 'developer' });
  f.act({ type: 'say', text: '첫 일' }); f.fake.calls[0].emit({ type: 'done' });
  f.brain.act({ type: 'viewConversation', projectId: 'other', employee: 'leader' });
  f.act({ type: 'say', text: '둘째 일' }); f.fake.calls[1].emit({ type: 'done' });
  assert.equal(f.notices.length, 2);
  const first = f.notices[0];
  assert.equal(f.act({ type: 'openConversation', replyId: first.replyId }).ok, true);
  assert.equal(f.brain.getState().notificationTarget.replyId, first.replyId);
  const id = f.brain.getState().notificationTarget.id;
  f.act({ type: 'openConversation', replyId: first.replyId });
  assert.notEqual(f.brain.getState().notificationTarget.id, id);
  assert.equal(f.act({ type: 'openConversation', replyId: 'missing' }).ok, false);
});

test('사용자가 중단하거나 지시를 취소한 경우 알리지 않고 재시작 때 지난 완료도 알리지 않는다', t => {
  const f = fixture(t); f.act({ type: 'say', text: '중단할 일' }); f.act({ type: 'stop' });
  f.act({ type: 'say', text: '완료할 일' }); f.fake.calls[1].emit({ type: 'done' });
  f.act({ type: 'acknowledgeNotifications' });
  const restarted = f.make(), notices = []; restarted.subscribe(s => notices.push(...s.notifications));
  restarted.act({ type: 'setEmployeeLimit', limit: 2 });
  assert.equal(notices.length, 0); assert.equal(restarted.getState().notificationGuideSeen, true);
  const saved = JSON.parse(readFileSync(join(f.dataDir, 'office.json'), 'utf8'));
  assert.equal(saved.notifications, undefined); assert.equal(saved.background, undefined);
  assert.equal(saved.projects[0].replies.length, 2);
  assert.deepEqual(f.notices.map(n => n.kind), ['done']);
});
