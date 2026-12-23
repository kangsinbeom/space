import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink, readlink, lstat, chmod, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createBrain } from '../dist/brain/index.js';
import { startDevelopment, finishDevelopment, waitSaved, waitIdle } from './work-helpers.mjs';
import { createFakeRunner } from '../dist/runner/fake.js';

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'space-snapshots-')));
  const project = join(root, 'project'), dataDir = join(root, 'data'), outside = join(root, 'outside');
  await mkdir(project); await mkdir(outside);
  let date = '2026-12-23T00:00:00.000Z';
  let brain, fake;
  const boot = () => {
    fake = createFakeRunner();
    brain = createBrain({ dataDir, runner: fake.runner, now: () => date });
    return brain;
  };
  boot(); brain.act({ type: 'addProject', path: project });
  const id = brain.getState().selectedProjectId;
  const act = action => brain.act({ projectId: id, ...action });
  const state = () => brain.getState().projects[0];
  const confirm = secrets => act({ type: 'confirmPolicy', policy: { paid: [], services: [], secrets }, confirmed: { paid: true, services: true, secrets: true } });
  confirm([]);
  let pending;
  t.after(async () => { act({ type: 'stop' }); if (pending) await pending; await waitIdle(brain, id); await waitSaved(dataDir, state); await rm(root, { recursive: true, force: true }); });
  async function begin() {
    assert.equal(act({ type: 'say', text: '고쳐 줘' }).ok, true);
    const leader = fake.calls.at(-1);
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    const start = fake.runner.start;
    fake.runner.start = (input, emit) => { const handle = start(input, emit); if (input.role === 'developer') started(fake.calls.at(-1)); return handle; };
    pending = startDevelopment(brain, fake, leader, '파일 수정');
    const developer = await ready;
    fake.runner.start = start;
    return { leader, developer, result: pending };
  }
  async function end(work) {
    finishDevelopment(work.developer); await work.result; fake.calls.at(-1).emit({ type: 'done' }); await waitIdle(brain, id); await waitSaved(dataDir, state);
    return state().replies.at(-1).snapshots.at(-1).id;
  }
  async function preview(snapshotId) {
    assert.equal((await act({ type: 'previewRestore', snapshotId })).ok, true);
    return state().restorePreview;
  }
  const restore = (preview, overwrite = false) => act({ type: 'confirmRestore', token: preview.token, overwrite });
  return { root, project, dataDir, outside, get brain() { return brain; }, act, state, confirm, begin, end, preview, restore, boot, clock(value) { date = value; }, get fake() { return fake; } };
}
const content = path => readFile(path, 'utf8');
const absent = async path => assert.rejects(lstat(path), { code: 'ENOENT' });

test('합격1·8: 개발 시작 전에 앱 폴더에 실제 파일 저장 완료, 저장 실패 때 개발 차단과 까닭 알림', async t => {
  const f = await fixture(t);
  await writeFile(join(f.project, 'note'), 'before');
  const work = await f.begin();
  const saved = f.state().replies.at(-1).snapshots[0];
  assert.equal(await content(join(f.dataDir, 'snapshots', saved.id, 'files/note')), 'before');
  assert.deepEqual(await readdir(f.project), ['note']);
  await f.end(work);
  await rm(join(f.dataDir, 'snapshots'), { recursive: true });
  await writeFile(join(f.dataDir, 'snapshots'), '저장 실패용 일반 파일');
  f.act({ type: 'say', text: '다시' });
  const count = f.fake.calls.length;
  assert.match(await startDevelopment(f.brain, f.fake, f.fake.calls.at(-1), '수정'), /저장하지 못해 개발을 시작하지 않았/);
  assert.equal(f.fake.calls.length, count + 1); assert.equal(f.state().employees.developer.status, 'failed');
  f.fake.calls.at(-1).emit({ type: 'done' }); await waitIdle(f.brain, f.state().id); await waitSaved(f.dataDir, f.state);
  assert.match(f.state().snapshotNotice, /저장하지 못/);
});

test('합격2·3·7·8: 미커밋·미추적 파일과 스크립트 삭제 복구, 작업 중 생성 파일 삭제, git 기록·staging 보존', async t => {
  const f = await fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: f.project, encoding: 'utf8' });
  git('init', '-q');
  await writeFile(join(f.project, 'tracked'), 'committed'); git('add', 'tracked');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial');
  await writeFile(join(f.project, 'tracked'), 'staged'); git('add', 'tracked');
  await writeFile(join(f.project, 'tracked'), 'working');
  await writeFile(join(f.project, 'untracked'), 'not added');
  await writeFile(join(f.project, 'deleted-by-script'), 'restore me');
  const head = git('rev-parse', 'HEAD'), index = await readFile(join(f.project, '.git/index'));
  const work = await f.begin();
  await writeFile(join(f.project, 'tracked'), 'developer'); await rm(join(f.project, 'untracked'));
  execFileSync(process.execPath, ['-e', "require('node:fs').unlinkSync('deleted-by-script')"], { cwd: f.project });
  await mkdir(join(f.project, 'new-folder')); await writeFile(join(f.project, 'new-folder/new'), 'created');
  const id = await f.end(work), before = await f.preview(id);
  assert.ok(before.files.some(f => f.path === 'deleted-by-script' && f.action === 'restore'));
  assert.ok(before.files.some(f => f.path === 'new-folder/new' && f.action === 'remove'));
  assert.ok(before.files.every(f => !f.conflict));
  assert.equal(await content(join(f.project, 'tracked')), 'developer');
  assert.equal((await f.restore(before)).ok, true);
  assert.equal(await content(join(f.project, 'tracked')), 'working');
  assert.equal(await content(join(f.project, 'untracked')), 'not added');
  assert.equal(await content(join(f.project, 'deleted-by-script')), 'restore me');
  await absent(join(f.project, 'new-folder'));
  assert.equal(git('rev-parse', 'HEAD'), head); assert.deepEqual(await readFile(join(f.project, '.git/index')), index);
  assert.match(git('diff', '--cached'), /staged/);
});

test('합격4: 내용 해시로 같은 길이의 사용자 수정과 새 파일 변경·삭제를 따로 표시하고 확인 전 보존', async t => {
  const f = await fixture(t);
  await writeFile(join(f.project, 'edited'), 'before'); await writeFile(join(f.project, 'gone'), 'before');
  const work = await f.begin();
  await writeFile(join(f.project, 'edited'), 'aaaa'); await writeFile(join(f.project, 'new'), 'aaaa'); await writeFile(join(f.project, 'gone'), 'aaaa');
  const id = await f.end(work);
  await writeFile(join(f.project, 'edited'), 'bbbb'); await writeFile(join(f.project, 'new'), 'bbbb'); await rm(join(f.project, 'gone'));
  let preview = await f.preview(id);
  assert.deepEqual(preview.files.filter(f => f.conflict).map(f => f.path), ['edited', 'gone', 'new']);
  assert.equal((await f.restore(preview)).ok, true);
  assert.equal(await content(join(f.project, 'edited')), 'bbbb'); assert.equal(await content(join(f.project, 'new')), 'bbbb'); await absent(join(f.project, 'gone'));
  preview = f.state().restorePreview; assert.match(preview.notice, /확인/);
  assert.equal((await f.restore(preview, true)).ok, true);
  assert.equal(await content(join(f.project, 'edited')), 'before'); assert.equal(await content(join(f.project, 'gone')), 'before'); await absent(join(f.project, 'new'));
});

test('합격4: 미리 보기 뒤 바뀌면 새 목록을 보여 주고 낡은 확인은 실행하지 않음', async t => {
  const f = await fixture(t); await writeFile(join(f.project, 'note'), 'before');
  const work = await f.begin(); await writeFile(join(f.project, 'note'), 'work'); const id = await f.end(work);
  const preview = await f.preview(id);
  await writeFile(join(f.project, 'note'), 'user');
  assert.equal((await f.restore(preview, true)).ok, true); assert.equal(await content(join(f.project, 'note')), 'user');
  const next = f.state().restorePreview;
  assert.notEqual(next.token, preview.token); assert.match(next.notice, /미리 보기 뒤/); assert.equal(next.files[0].conflict, true);
  assert.equal((await f.restore(preview, true)).ok, false);
  assert.equal((await f.restore(next, true)).ok, true); assert.equal(await content(join(f.project, 'note')), 'before');
});

test('합격5: 기본·프로젝트 비밀값과 의존 폴더 제외 알림, 저장·복구에서 보존, 예시 파일 복구', async t => {
  const f = await fixture(t);
  f.confirm(['private/config', 'custom*', 'private-link']);
  await mkdir(join(f.project, 'private')); await mkdir(join(f.project, 'node_modules')); await mkdir(join(f.project, '.venv'));
  const excluded = ['.env', '.ENV.local', 'private/config', 'custom.secret', 'node_modules/lib', '.venv/lib', 'original-secret'];
  for (const name of excluded) await writeFile(join(f.project, name), 'PRIVATE_MARKER');
  await symlink('original-secret', join(f.project, 'private-link'));
  await writeFile(join(f.project, '.env.example'), 'before');
  const work = await f.begin();
  const saved = f.state().replies.at(-1).snapshots[0];
  for (const name of excluded) await absent(join(f.dataDir, 'snapshots', saved.id, 'files', name));
  assert.ok(f.state().replies.at(-1).snapshotExcluded.includes('private/config'));
  for (const name of excluded) await writeFile(join(f.project, name), 'keep');
  await writeFile(join(f.project, '.env.example'), 'work');
  const id = await f.end(work), preview = await f.preview(id);
  assert.ok(preview.excluded.includes('.env')); assert.ok(preview.excluded.includes('node_modules'));
  assert.deepEqual(preview.files.map(f => f.path), ['.env.example']);
  await f.restore(preview);
  for (const name of excluded) assert.equal(await content(join(f.project, name)), 'keep');
  assert.equal(await content(join(f.project, '.env.example')), 'before');
});

test('합격5: 저장 뒤 새로 지정한 비밀값과 새 폴더 안 제외 파일도 되돌릴 때 건드리지 않음', async t => {
  const f = await fixture(t); await writeFile(join(f.project, 'later-secret'), 'before');
  const work = await f.begin();
  await writeFile(join(f.project, 'later-secret'), 'keep');
  await mkdir(join(f.project, 'new')); await writeFile(join(f.project, 'new/.env'), 'keep'); await writeFile(join(f.project, 'new/public'), 'remove');
  const id = await f.end(work); f.confirm(['later-secret']);
  const preview = await f.preview(id);
  assert.ok(preview.files.find(f => f.path === 'new').blocked);
  await f.restore(preview);
  assert.equal(await content(join(f.project, 'later-secret')), 'keep'); assert.equal(await content(join(f.project, 'new/.env')), 'keep'); await absent(join(f.project, 'new/public'));
});

test('링크 자체와 실행 권한 복구, 바깥 링크의 대상은 읽거나 바꾸지 않음', async t => {
  const f = await fixture(t); await writeFile(join(f.outside, 'file'), 'outside');
  await symlink(f.outside, join(f.project, 'link')); await symlink('missing', join(f.project, 'broken'));
  await writeFile(join(f.project, 'run'), 'before'); await chmod(join(f.project, 'run'), 0o755);
  const work = await f.begin();
  const saved = f.state().replies[0].snapshots[0];
  assert.equal((await lstat(join(f.dataDir, 'snapshots', saved.id, 'files/link'))).isSymbolicLink(), true);
  await rm(join(f.project, 'link')); await symlink('other', join(f.project, 'link'));
  await rm(join(f.project, 'broken')); await chmod(join(f.project, 'run'), 0o644);
  const id = await f.end(work); await f.restore(await f.preview(id));
  assert.equal(await readlink(join(f.project, 'link')), f.outside); assert.equal(await readlink(join(f.project, 'broken')), 'missing');
  assert.equal((await lstat(join(f.project, 'run'))).mode & 0o777, 0o755); assert.equal(await content(join(f.outside, 'file')), 'outside');
});

test('중간 폴더가 바깥 링크로 바뀌면 파일을 쓰지 않고 목록에 까닭 표시', async t => {
  const f = await fixture(t); await mkdir(join(f.project, 'folder')); await writeFile(join(f.project, 'folder/file'), 'before');
  await writeFile(join(f.outside, 'file'), 'outside');
  const work = await f.begin(); await writeFile(join(f.project, 'folder/file'), 'work'); const id = await f.end(work);
  await rm(join(f.project, 'folder'), { recursive: true }); await symlink(f.outside, join(f.project, 'folder'));
  const preview = await f.preview(id);
  assert.match(preview.files.find(f => f.path === 'folder/file').blocked, /중간 폴더/);
  await f.restore(preview, true);
  assert.equal(await content(join(f.outside, 'file')), 'outside'); assert.equal((await lstat(join(f.project, 'folder'))).isSymbolicLink(), true);
  assert.match(f.state().snapshotNotice, /folder\/file/);
});

test('작업 중 되돌리기 차단, 확인 전 다른 작업을 시작하면 기존 목록 무효', async t => {
  const f = await fixture(t); await writeFile(join(f.project, 'note'), 'before');
  const work = await f.begin(); const saved = f.state().replies.at(-1).snapshots[0];
  assert.equal((await f.act({ type: 'previewRestore', snapshotId: saved.id })).ok, false);
  await writeFile(join(f.project, 'note'), 'work'); const id = await f.end(work), preview = await f.preview(id);
  const nextWork = await f.begin();
  assert.equal((await f.restore(preview, true)).ok, false); assert.equal(await content(join(f.project, 'note')), 'work');
  await f.end(nextWork);
  assert.equal((await f.restore(preview, true)).ok, false);
});

test('되돌리기 직전 상태를 저장해 사용자 수정·새 파일까지 다시 되돌리며 재시작 뒤에도 사용', async t => {
  const f = await fixture(t); await writeFile(join(f.project, 'note'), 'before');
  const work = await f.begin(); await writeFile(join(f.project, 'note'), 'work'); const id = await f.end(work);
  await writeFile(join(f.project, 'note'), 'user'); await writeFile(join(f.project, 'user-file'), 'new');
  await f.restore(await f.preview(id), true);
  const undo = f.state().replies[0].snapshots.at(-1); assert.equal(undo.undo, true);
  f.boot();
  await f.restore(await f.preview(undo.id));
  assert.equal(await content(join(f.project, 'note')), 'user'); assert.equal(await content(join(f.project, 'user-file')), 'new');
});

test('합격6: 앱 전용 폴더의 30일 지난 상태만 정리, 지난 목록 차단과 기존 대화 보존', async t => {
  const f = await fixture(t); await writeFile(join(f.project, 'note'), 'before');
  const work = await f.begin(); const old = await f.end(work);
  f.clock('2027-01-21T00:00:00.000Z');
  const next = await f.begin(); await writeFile(join(f.project, 'note'), 'new'); const fresh = await f.end(next);
  f.clock('2027-01-22T00:00:00.000Z'); f.boot();
  await f.preview(fresh); // 정리가 끝난 뒤 상태와 실제 폴더를 본다.
  await absent(join(f.dataDir, 'snapshots', old)); assert.ok(await lstat(join(f.dataDir, 'snapshots', fresh)));
  assert.equal(f.state().replies.length, 2); assert.deepEqual(f.state().replies[0].snapshots, []);
  assert.equal((await f.act({ type: 'previewRestore', snapshotId: old })).ok, false);
});

test('비동기 저장 도중 중단하면 개발을 시작하지 않음', async t => {
  const f = await fixture(t); await writeFile(join(f.project, 'note'), 'before');
  f.act({ type: 'say', text: '수정' });
  const result = startDevelopment(f.brain, f.fake, f.fake.calls[0], '수정');
  assert.equal(f.fake.calls.length, 1); assert.equal(f.act({ type: 'stop' }).ok, true);
  assert.match(await result, /중단/); assert.equal(f.fake.calls.length, 1); assert.equal(await content(join(f.project, 'note')), 'before');
});

test('5,000개 실제 파일 저장 시간과 저장 중 두뇌 응답 확인', async t => {
  const f = await fixture(t); const body = 'a'.repeat(1024);
  for (let folder = 0; folder < 50; folder++) {
    const path = join(f.project, `folder-${folder}`); await mkdir(path);
    await Promise.all(Array.from({ length: 100 }, (_, file) => writeFile(join(path, `file-${file}.txt`), body)));
  }
  let beats = 0; const timer = setInterval(() => { f.state(); beats++; }, 10);
  const start = performance.now();
  const work = await f.begin();
  const elapsed = performance.now() - start; clearInterval(timer);
  assert.ok(beats > 0, '저장 중에도 화면의 상태를 읽을 수 있음');
  t.diagnostic(`5,000 files × 1 KiB: ${elapsed.toFixed(1)} ms; 응답 ${beats}회`);
  await f.end(work);
});

test('파일과 폴더가 서로 바뀐 작업도 원래 구조와 빈 폴더로 복구', async t => {
  const f = await fixture(t);
  await mkdir(join(f.project, 'folder')); await mkdir(join(f.project, 'folder/empty'));
  await writeFile(join(f.project, 'folder/file'), 'before'); await writeFile(join(f.project, 'file'), 'before');
  const work = await f.begin();
  await rm(join(f.project, 'folder'), { recursive: true }); await writeFile(join(f.project, 'folder'), 'work');
  await rm(join(f.project, 'file')); await mkdir(join(f.project, 'file')); await writeFile(join(f.project, 'file/new'), 'work');
  const id = await f.end(work), preview = await f.preview(id);
  assert.ok(preview.files.every(f => !f.blocked));
  await f.restore(preview);
  assert.equal(await content(join(f.project, 'folder/file')), 'before'); assert.deepEqual(await readdir(join(f.project, 'folder/empty')), []);
  assert.equal(await content(join(f.project, 'file')), 'before');
});

test('앱이 저장 도중 꺼져 기록 없이 남은 폴더는 다시 켤 때 정리하고 온전한 저장은 남긴다', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'space-snapshots-'))); t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project'), home = join(root, 'data', 'snapshots'); await mkdir(project); await writeFile(join(project, 'a.txt'), 'a');
  const { createSnapshots } = await import('../dist/brain/snapshots.js'); const now = () => '2026-12-23T00:00:00.000Z';
  const { saved } = await createSnapshots(join(root, 'data'), now).save(project, []);
  await mkdir(join(home, 'half', 'files'), { recursive: true });
  await createSnapshots(join(root, 'data'), now).preview(saved.id, project, []);
  assert.deepEqual(await readdir(home), [saved.id]);
});
