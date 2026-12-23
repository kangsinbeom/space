import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { officeState, staff, statuses, furniture, walkable, findPath, seatOf } from '../src/renderer/office-state.js';
import { createBrain } from '../dist/brain/index.js';
import { waitFor, waitIdle } from './work-helpers.mjs';
import { createFakeRunner } from '../dist/runner/fake.js';
const state = (employees = {}, permissions = [], replies = []) => ({ selectedProjectId: 'p', projects: [{ id: 'p', employees, permissions, replies }] });
const day = new Date(2026, 11, 23, 12);
test('고정 맵에는 책상 다섯 개와 사슴·부엉이·다람쥐·토끼·고양이가 있다', () => {
  assert.equal(furniture.filter(f => f.kind === 'desk').length, 5);
  assert.deepEqual(staff.map(e => e.animal), ['deer', 'owl', 'squirrel', 'rabbit', 'cat']);
});
test('대기와 차례 기다림은 라운지, 일하는 직원은 책상, 팀장은 쉴 때도 책상', () => {
  const view = officeState(state({ researcher: { status: 'queued' }, developer: { status: 'running' } }), day);
  for (const e of view.employees) assert.deepEqual(e.target, e.id !== 'leader' && ['idle', 'queued'].includes(e.status) ? e.rest : seatOf(e.desk));
});
test('허락을 기다리면 담당 직원과 팀장 모두 표시하고 팀장은 가운데로 나온다', () => {
  const view = officeState(state({ developer: { status: 'waiting' } }, [{ answer: 'pending' }]), day);
  assert.deepEqual(view.employees[0].target, [146, 116]);
  assert.equal(view.employees[0].status, 'waiting'); assert.equal(view.employees[2].status, 'waiting');
  assert.equal(officeState(state({}, [{ answer: 'deny' }]), day).employees[0].status, 'idle');
});
test('모든 상태는 색·기호·글자를 함께 제공한다', () => {
  for (const st of Object.values(statuses)) { assert.match(st.color, /^#[a-f0-9]{6}$/); assert.ok(st.symbol); assert.ok(st.label); }
  assert.equal(new Set(Object.values(statuses).map(s => s.symbol)).size, 7);
});
test('주입한 실제 시각으로 낮과 저녁을 정한다', () => {
  for (const h of [7, 12, 17]) assert.equal(officeState(state(), new Date(2026, 11, 23, h)).light, 'day');
  for (const h of [0, 6, 18, 23]) assert.equal(officeState(state(), new Date(2026, 11, 23, h)).light, 'evening');
});
test('직원의 하는 일과 결과는 선택한 프로젝트에서만 모은다', () => {
  const a = state({}, [], [{ tasks: [{ employee: 'developer', title: '목록 수정', text: '수정했어요', report: { passed: true, summary: '완료', problems: [] } }] }]);
  a.projects.push({ id: 'other', replies: [{ tasks: [{ employee: 'developer', title: '다른 일' }] }] });
  const e = officeState(a, day).employees[2]; assert.equal(e.task, '목록 수정'); assert.equal(e.text, '수정했어요'); assert.equal(e.report.summary, '완료');
  assert.equal(officeState({ projects: [] }, day).employees.length, 5);
});
test('모든 라운지·책상·가운데 길은 벽과 가구를 뚫지 않고 도착한다', () => {
  const targets = staff.flatMap(e => [seatOf(e.desk), ...(e.rest ? [e.rest] : [])]).concat([[146, 116]]);
  for (const from of targets) for (const to of targets) {
    assert.ok(walkable(...from), `출발 ${from}`); assert.ok(walkable(...to), `도착 ${to}`);
    if (from.join() === to.join()) continue;
    const path = findPath(from, to); assert.ok(path.length, `${from} → ${to}`); assert.deepEqual(path.at(-1), to);
    let previous = from; for (const p of path) { assert.ok(walkable(...p)); assert.equal(Math.abs(p[0] - previous[0]) + Math.abs(p[1] - previous[1]), 2); previous = p; }
  }
});
test('진짜 두뇌의 구독 상태로 작업 중·허락 기다림·중단됨을 표시한다', async t => {
  const root = mkdtempSync(join(tmpdir(), 'space-office-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project'); mkdirSync(project);
  const fake = createFakeRunner(), brain = createBrain({ dataDir: join(root, 'data'), runner: fake.runner, now: () => '2026-12-23T03:00:00.000Z' });
  brain.act({ type: 'addProject', path: project }); const projectId = brain.getState().selectedProjectId;
  const views = []; brain.subscribe(s => views.push(officeState(s, day)));
  brain.act({ type: 'say', projectId, text: '파일을 읽어 줘' });
  assert.equal(views.at(-1).employees[0].status, 'running');
  brain.act({ type: 'stop', projectId });
  await waitIdle(brain, projectId);
  brain.act({ type: 'confirmPolicy', projectId, policy: { paid: [], services: [], secrets: [] }, confirmed: { paid: true, services: true, secrets: true } });
  brain.act({ type: 'say', projectId, text: '고쳐 줘' });
  fake.calls.at(-1).input.plan([{ employee: 'developer', title: '개발', prompt: '개발', modifiesCode: true }]);
  fake.calls.at(-1).emit({ type: 'done' });
  await waitFor(() => fake.calls.at(-1).input.role === 'developer');
  const request = fake.calls.at(-1).use('Bash', { command: 'git commit -m test' });
  assert.deepEqual(views.at(-1).employees[0].target, [146, 116]); assert.equal(views.at(-1).pending.length, 1);
  const permission = brain.getState().projects[0].permissions[0];
  brain.act({ type: 'answerPermission', projectId, requestId: permission.id, allow: false }); await request;
  brain.act({ type: 'stop', projectId });
  await waitIdle(brain, projectId);
  assert.equal(views.at(-1).employees[2].label, '중단됨');
  assert.equal(views.at(-1).employees[0].label, '중단됨'); assert.equal(views.at(-1).pending.length, 0);
});
test('중단은 끝낸 작업의 실패 보고를 중단됨으로 덮지 않는다', () => {
  const v = officeState(state({ developer: { status: 'failed' }, tester: { status: 'failed' } }, [], [{ status: 'stopped', tasks: [{ employee: 'developer', status: 'failed', report: { passed: false } }, { employee: 'tester', status: 'failed' }] }]), day);
  assert.equal(v.employees[2].status, 'failed'); assert.equal(v.employees[3].status, 'stopped');
});

test('도중의 실패를 고쳐 끝낸 층은 완료, 마지막까지 실패한 층은 실패로 보인다', async () => {
  const { floorStatus } = await import('../src/renderer/office-state.js');
  const floor = (...tasks) => floorStatus({ replies: [{ id: 'r', status: 'done', tasks: tasks.map(status => ({ status })) }] }).label;
  assert.equal(floor('done', 'failed', 'done', 'done'), '완료'); assert.equal(floor('done', 'failed'), '실패');
});
