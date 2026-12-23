import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, symlinkSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrain } from '../dist/brain/index.js';
import { createFakeRunner } from '../dist/runner/fake.js';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'space-brain-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  const a = join(root, 'a'); const b = join(root, 'b');
  mkdirSync(a); mkdirSync(b); writeFileSync(join(a, 'note.txt'), 'project file');
  const fake = createFakeRunner();
  const make = runner => createBrain({ dataDir, runner, now: () => '2026-12-23T00:00:00.000Z' });
  const brain = make(fake.runner);
  const add = path => { assert.deepEqual(brain.act({ type: 'addProject', path }), { ok: true }); return brain.getState().selectedProjectId; };
  const say = (projectId, text = '파일을 설명해 줘') => brain.act({ type: 'say', projectId, text });
  const reply = id => brain.getState().projects.find(p => p.id === id).replies.at(-1);
  return { root, dataDir, a, b, fake, make, brain, add, say, reply };
}
test('말하기 → 진행 → 끝, 알림과 반환 상태는 두뇌 상태를 바꾸지 못함', t => {
  const f = fixture(t); const id = f.add(f.a); const changes = [];
  const unsubscribe = f.brain.subscribe(s => changes.push(s));
  assert.equal(f.say(id).ok, true);
  assert.equal(f.reply(id).status, 'running');
  f.fake.calls[0].emit({ type: 'activity', text: '파일 읽는 중: note.txt' });
  f.fake.calls[0].emit({ type: 'text', text: '파일은 ' });
  f.fake.calls[0].emit({ type: 'text', text: '메모입니다.' });
  assert.equal(f.reply(id).activity, '파일 읽는 중: note.txt');
  assert.equal(f.reply(id).text, '파일은 메모입니다.');
  f.fake.calls[0].emit({ type: 'done' });
  assert.equal(f.reply(id).status, 'done'); assert.equal(f.reply(id).activity, '');
  const copy = f.brain.getState(); copy.projects.length = 0;
  assert.equal(f.brain.getState().projects.length, 1);
  unsubscribe(); const count = changes.length;
  f.say(id); assert.equal(changes.length, count);
});
test('실패 표시와 실행기를 시작하지 못한 까닭', t => {
  const f = fixture(t); const id = f.add(f.a); f.say(id);
  f.fake.calls[0].emit({ type: 'failed', reason: '로그인이 필요합니다.' });
  assert.equal(f.reply(id).status, 'failed'); assert.equal(f.reply(id).reason, '로그인이 필요합니다.');
  const broken = f.make({ start() { throw new Error('실행 파일 없음'); } });
  broken.act({ type: 'say', projectId: id, text: '다시' });
  assert.equal(broken.getState().projects[0].replies.at(-1).reason, '실행 파일 없음');
});
test('중단하고 늦은 진행·끝 알림은 무시하며 다시 말할 수 있음', t => {
  const f = fixture(t); const id = f.add(f.a); f.say(id);
  f.fake.calls[0].emit({ type: 'text', text: '여기까지' });
  assert.equal(f.brain.act({ type: 'stop', projectId: id }).ok, true);
  assert.equal(f.fake.calls[0].stopped, true);
  for (const e of [{ type: 'text', text: '늦은 글' }, { type: 'done' }, { type: 'failed', reason: '늦은 실패' }]) f.fake.calls[0].emit(e);
  assert.equal(f.reply(id).status, 'stopped'); assert.equal(f.reply(id).text, '여기까지');
  assert.equal(f.say(id).ok, true); assert.equal(f.fake.calls.length, 2);
});
test('같은 팀장의 진행 중 새 지시는 기다리고 다른 프로젝트는 동시에 진행', t => {
  const f = fixture(t); const a = f.add(f.a); const b = f.add(f.b);
  f.say(a); const result = f.say(a, '겹치는 요청');
  assert.equal(result.ok, true);
  assert.equal(f.brain.getState().projects[0].replies.length, 2);
  assert.deepEqual(f.brain.getState().projects[0].instructionQueue, [f.reply(a).id]);
  assert.equal(f.fake.calls.length, 1);
  assert.equal(f.say(b).ok, true); assert.equal(f.fake.calls.length, 2);
  f.fake.calls[1].emit({ type: 'text', text: 'B' }); f.fake.calls[1].emit({ type: 'done' });
  assert.equal(f.brain.getState().projects[0].replies[0].status, 'running'); assert.equal(f.reply(a).status, 'queued'); assert.equal(f.reply(b).text, 'B');
  assert.equal(f.brain.act({ type: 'selectProject', projectId: a }).ok, true);
  assert.equal(f.brain.getState().selectedProjectId, a);
});
test('재시작 후 프로젝트·대화·Claude 대화 번호는 복구하고 다음 작업은 새 대화로 시작', t => {
  const f = fixture(t); const id = f.add(f.a); f.say(id);
  f.fake.calls[0].emit({ type: 'session', sessionId: 'conversation-1' });
  f.fake.calls[0].emit({ type: 'text', text: '기억할 답' }); f.fake.calls[0].emit({ type: 'done' });
  const before = f.brain.getState(); const fake = createFakeRunner(); const reboot = f.make(fake.runner);
  assert.deepEqual(reboot.getState(), before);
  reboot.act({ type: 'say', projectId: id, text: '이어서' });
  const { projectPath, prompt, sessionId, role } = fake.calls[0].input;
  assert.equal(projectPath, f.a); assert.match(prompt, /^이어서\n/); assert.equal(sessionId, undefined); assert.equal(role, 'leader');
  assert.equal(reboot.getState().projects[0].replies[0].sessionId, 'conversation-1');
});
test('죽을 때 진행 중이던 답은 중단됨으로 저장하고 글과 대화 번호를 유지', t => {
  const f = fixture(t); const id = f.add(f.a); f.say(id);
  f.fake.calls[0].emit({ type: 'text', text: '일부 답' });
  f.fake.calls[0].emit({ type: 'session', sessionId: 'unfinished' });
  const fake = createFakeRunner(); const reboot = f.make(fake.runner);
  const p = reboot.getState().projects[0];
  assert.equal(p.replies[0].status, 'stopped'); assert.equal(p.replies[0].text, '일부 답');
  assert.equal(JSON.parse(readFileSync(join(f.dataDir, 'office.json'), 'utf8')).projects[0].replies[0].status, 'stopped');
  assert.equal(reboot.act({ type: 'say', projectId: id, text: '계속' }).ok, false);
  assert.equal(fake.calls.length, 0);
  reboot.act({ type: 'answerRecovery', projectId: id, replyId: p.replies[0].id, resume: true });
  assert.equal(fake.calls[0].input.sessionId, 'unfinished');
  assert.equal(p.replies[0].sessionId, 'unfinished');
});
test('없는 폴더·파일·실제 경로가 같은 바로 가기·저장 폴더 포함 프로젝트 거절', t => {
  const f = fixture(t); const id = f.add(f.a); const link = join(f.root, 'alias'); symlinkSync(f.a, link);
  for (const path of [join(f.root, 'missing'), join(f.a, 'note.txt'), f.a, link, f.root]) {
    const result = f.brain.act({ type: 'addProject', path }); assert.equal(result.ok, false); assert.ok(result.reason);
  }
  assert.equal(f.brain.getState().projects.length, 1);
  assert.equal(f.brain.act({ type: 'selectProject', projectId: 'missing' }).ok, false);
  assert.equal(f.say(id, '  ').ok, false);
});
test('프로젝트 폴더에 파일을 만들거나 바꾸지 않음, 임시 저장 파일을 남기지 않음', t => {
  const f = fixture(t); const id = f.add(f.a); f.say(id);
  f.fake.calls[0].emit({ type: 'text', text: '답' }); f.fake.calls[0].emit({ type: 'done' });
  f.make(createFakeRunner().runner);
  assert.deepEqual(readdirSync(f.a), ['note.txt']); assert.deepEqual(readdirSync(f.b), []);
  assert.equal(readFileSync(join(f.a, 'note.txt'), 'utf8'), 'project file');
  assert.deepEqual(readdirSync(f.dataDir), ['office.json']);
});
