import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, matchesGlob } from 'node:path';
import { createBrain } from '../dist/brain/index.js';
import { startDevelopment, finishDevelopment, development, waitSaved, waitIdle } from './work-helpers.mjs';
import { createFakeRunner } from '../dist/runner/fake.js';

// 파일 검색 도구의 동작만 흉내 낸다. 비밀값 판정은 두뇌가 넘긴 검색 조건을 따른다.
async function waitFor(check) {
  for (let i = 0; i < 10000; i++) { if (check()) return; await new Promise(resolve => setImmediate(resolve)); }
  assert.fail('비동기 저장 뒤 개발 시작을 기다림');
}

function grep(args) {
  const globs = args.glob.split(' '); const results = [];
  const visit = (folder, prefix = '') => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(prefix, entry.name);
      if (entry.isDirectory()) visit(join(folder, entry.name), path);
      else if (entry.isFile() && globs.reduce((allowed, glob) => matchesGlob(path, glob.startsWith('!') ? glob.slice(1) : glob) ? !glob.startsWith('!') : allowed, false)) {
        const text = readFileSync(join(folder, entry.name), 'utf8');
        if (text.includes(args.pattern)) results.push(text);
      }
    }
  };
  visit(args.path); return results.join('\n');
}

async function fixture(t, confirm = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'space-developer-')));
  t.after(async () => { brain.act({ type: 'stop', projectId: id }); await result; await waitIdle(brain, id); await waitSaved(dataDir, () => brain.getState().projects[0]); rmSync(root, { recursive: true, force: true }); });
  const own = join(root, 'project'), other = join(root, 'other'), dataDir = join(root, 'data');
  mkdirSync(own); mkdirSync(other);
  writeFileSync(join(own, 'note.txt'), 'before'); writeFileSync(join(own, '.env'), 'fake');
  writeFileSync(join(own, 'token.txt'), 'fake'); writeFileSync(join(other, 'note.txt'), 'other');
  symlinkSync(other, join(own, 'link')); symlinkSync(join(own, '.env'), join(own, 'alias'));
  const fake = createFakeRunner(); let clock = '2026-12-23T00:00:00.000Z';
  const make = runner => createBrain({ dataDir, runner, now: () => clock });
  const brain = make(fake.runner);
  brain.act({ type: 'addProject', path: own });
  const id = brain.getState().selectedProjectId;
  const act = action => brain.act({ projectId: id, ...action });
  const policy = { paid: ['pay-tool charge'], services: ['service-tool'], secrets: ['token.txt', 'private/config.txt'] };
  const confirmation = { type: 'confirmPolicy', policy, confirmed: { paid: true, services: true, secrets: true } };
  if (confirm) assert.equal(act(confirmation).ok, true);
  act({ type: 'say', text: '파일을 고치고 시험해 줘' });
  const leader = fake.calls[0];
  const result = startDevelopment(brain, fake, leader, 'note.txt를 고쳐 줘');
  if (confirm) await waitFor(() => fake.calls.length === 2);
  const developer = fake.calls[1];
  const project = () => brain.getState().projects[0];
  const requests = () => project().permissions ?? [];
  const answer = (allow, requestId = requests().at(-1).id) => act({ type: 'answerPermission', requestId, allow });
  return { root, own, other, dataDir, fake, make, brain, id, act, confirmation, leader, developer, result, project, requests, answer, advance() { clock = '2036-12-23T00:00:00.000Z'; } };
}

test('합격 1: 팀장은 읽기만 하고 개발 한 명의 수정·읽기·시험 결과를 받아 보고한다', async t => {
  const f = await fixture(t);
  assert.equal(f.leader.input.role, 'leader'); assert.equal(f.developer.input.role, 'developer');
  assert.equal((await f.leader.use('Edit', { file_path: 'note.txt' })).allowed, false);
  assert.equal((await f.leader.use('Bash', { command: 'npm test' })).allowed, false);
  assert.equal((await f.leader.use('mcp__office__plan', { tasks: development('수정') })).allowed, false);
  assert.equal((await f.developer.use('mcp__office__plan', { prompt: '수정' })).allowed, false);
  assert.match(f.leader.input.plan(development('겹친 수정')), /계획을 받을 수 없|끝난 차례/); assert.equal(f.fake.calls.length, 2);
  for (const tool of ['Read', 'Grep', 'Glob']) assert.equal((await f.developer.use(tool, { file_path: 'note.txt', path: 'note.txt', pattern: '*.txt' })).allowed, true);
  assert.equal((await f.developer.use('Edit', { file_path: 'note.txt' }, () => writeFileSync(join(f.own, 'note.txt'), 'after'))).allowed, true);
  assert.equal((await f.developer.use('Write', { file_path: 'new/fresh.txt' }, () => { mkdirSync(join(f.own, 'new')); writeFileSync(join(f.own, 'new/fresh.txt'), 'new'); })).allowed, true);
  for (const command of ['npm test', 'npm run typecheck', 'node --test', 'cat note.txt', 'cat note.txt | wc -l', 'ls && pwd', 'git -C . status', 'npm --prefix . test', "find . -name '*.txt'", 'cat note.txt; echo ok', "bash -c 'cat note.txt'", '/bin/cat note.txt']) assert.equal((await f.developer.use('Bash', { command })).allowed, true, command);
  assert.equal(readFileSync(join(f.own, 'note.txt'), 'utf8'), 'after');
  assert.equal(readFileSync(join(f.own, 'new/fresh.txt'), 'utf8'), 'new'); assert.deepEqual(f.requests(), []);
  f.developer.emit({ type: 'text', text: '수정과 시험 완료' }); finishDevelopment(f.developer, '수정과 시험 완료');
  assert.match(await f.result, /수정과 시험 완료/);
  f.fake.calls.at(-1).emit({ type: 'text', text: '개발이 고쳤고 시험을 통과했습니다.' }); f.fake.calls.at(-1).emit({ type: 'done' });
  await waitSaved(f.dataDir, f.project); await waitIdle(f.brain, f.id);
  assert.equal(f.project().replies[0].status, 'done'); assert.match(f.project().replies[0].text, /시험을 통과/);
});

const asks = [
  'git commit -m change', 'git push', 'rm note.txt', 'npm install ./local-package', 'service-tool start', 'service-tool stop',
  'echo ok && rm note.txt', 'cat note.txt; git push', 'cat note.txt | unknown-tool',
  "bash -c 'git commit -m change'", "bash -c 'git push'", "bash -c 'npm install ./local-package'", "bash -c 'rm note.txt'",
  'git -C . commit -m change', 'git -C . push', '/usr/bin/git commit -m change', '/usr/bin/git push', '/bin/rm note.txt',
  '/usr/local/bin/npm install ./local-package', 'npm --prefix . install ./local-package', 'find . -name note.txt -delete',
  'echo $(rm note.txt)', 'echo `rm note.txt`', 'r\\m note.txt', 'python3 -c "print(1)"', 'node -e "console.log(1)"', 'unknown-tool',
];
for (const command of asks) test(`합격 2·7: 허락 전 실행 안 됨 — ${command}`, async t => {
  const f = await fixture(t); const marker = join(f.own, 'executed');
  const pending = f.developer.use('Bash', { command, description: '맡은 작업에 필요한 실행' }, () => writeFileSync(marker, 'ran'));
  assert.equal(existsSync(marker), false); assert.equal(f.requests().length, 1);
  const request = f.requests()[0];
  assert.equal(request.employee, '개발'); assert.equal(request.tool, 'Bash'); assert.equal(request.command, command);
  assert.ok(request.reason); assert.ok(request.requestedAt); assert.equal(request.input.description, '맡은 작업에 필요한 실행');
  assert.equal(f.project().employees.developer.status, 'waiting');
  assert.equal(f.answer(true).ok, true); assert.equal((await pending).allowed, true); assert.equal(existsSync(marker), true);
});

test('합격 3·4·9: 허락은 한 요청에만 쓰이고 거절은 직원에게 전달되며 이력과 시각이 복구된다', async t => {
  const f = await fixture(t); let executions = 0;
  const one = f.developer.use('Bash', { command: 'git commit -m change' }, () => executions++);
  const first = f.requests()[0].id; f.advance(); f.answer(true); assert.equal((await one).allowed, true); assert.equal(executions, 1);
  const two = f.developer.use('Bash', { command: 'git commit -m change' }, () => executions++);
  assert.equal(f.requests()[1].answer, 'pending'); assert.equal(executions, 1);
  assert.equal(f.answer(true, first).ok, false); f.answer(false);
  assert.match((await two).reason, /거절/); assert.equal(executions, 1);
  const reboot = f.make(createFakeRunner().runner); const history = reboot.getState().projects[0].permissions;
  assert.deepEqual(history.map(q => q.answer), ['allow', 'deny']); assert.equal(history[0].answeredAt, '2036-12-23T00:00:00.000Z');
  assert.equal(history[0].requestedAt, '2026-12-23T00:00:00.000Z');
  assert.equal(reboot.getState().projects[0].policy.secrets[0], 'token.txt');
});

test('합격 5: 열 해가 지나도 답할 때까지 기다린 뒤 허락한다', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const f = await fixture(t); let ran = false, settled = false;
  const pending = f.developer.use('Bash', { command: 'rm note.txt' }, () => { ran = true; }).then(result => { settled = true; return result; });
  t.mock.timers.tick(10 * 366 * 24 * 60 * 60 * 1000); f.advance(); await Promise.resolve();
  assert.equal(settled, false); assert.equal(ran, false); assert.equal(f.requests()[0].answer, 'pending');
  f.answer(true); assert.equal((await pending).allowed, true); assert.equal(ran, true);
});

for (const command of ['pay-tool charge', '/usr/local/bin/pay-tool charge', "bash -c 'pay-tool charge'", 'rm note.txt && pay-tool charge', 'unknown-tool | pay-tool charge', 'echo $(pay-tool charge)', 'pay-tool    charge', "pay-tool 'charge'", 'cat .env', 'cat token.txt', 'cat note.txt; cat .env', 'cat .env && rm note.txt']) test(`합격 6·7: 금지가 섞이면 허락도 받지 않고 차단 — ${command}`, async t => {
  const f = await fixture(t); let ran = false;
  assert.equal((await f.developer.use('Bash', { command }, () => { ran = true; })).allowed, false);
  assert.equal(ran, false); assert.deepEqual(f.requests(), []);
});

test('파일 도구 다섯 가지: 프로젝트 밖·비밀값·바로 가기·새 파일의 실제 상위 폴더 검사', async t => {
  const f = await fixture(t);
  for (const tool of ['Read', 'Grep', 'Glob', 'Edit', 'Write']) {
    for (const path of ['../other/note.txt', '../other/new/file.txt', 'link/note.txt', 'link/new/file.txt', '.env', 'token.txt', 'alias', '.env/new.txt']) {
      const result = await f.developer.use(tool, { file_path: path, path, pattern: '*' }, () => assert.fail('금지된 파일 작업 실행'));
      assert.equal(result.allowed, false, `${tool} ${path}`);
    }
  }
  for (const name of ['.ENV.local', 'private.pem', 'credentials.json']) assert.equal((await f.developer.use('Write', { file_path: name })).allowed, false);
  assert.equal((await f.developer.use('Write', { file_path: '.env.example' })).allowed, true);
  symlinkSync(join(f.other, 'missing'), join(f.own, 'broken'));
  assert.equal((await f.developer.use('Write', { file_path: 'broken/new.txt' })).allowed, false);
  assert.deepEqual(f.requests(), []); assert.equal(readFileSync(join(f.other, 'note.txt'), 'utf8'), 'other');
});

test('샌드박스 밖 실행은 허락으로 풀 수 없음', async t => {
  const f = await fixture(t);
  assert.equal((await f.developer.use('Bash', { command: 'npm test', dangerouslyDisableSandbox: true })).allowed, false);
  assert.deepEqual(f.requests(), []);
});

test('합격 8: 세 목록을 직접 확인하기 전 개발 차단, 읽기 대화는 유지, 없음도 확인 필요', async t => {
  const f = await fixture(t, false);
  assert.equal(f.fake.calls.length, 1); assert.match(await f.result, /세 목록/);
  assert.equal((await f.leader.use('Read', { file_path: 'note.txt' })).allowed, true);
  f.leader.emit({ type: 'done' });
  const policy = { paid: [], services: [], secrets: [] };
  assert.equal(f.act({ type: 'confirmPolicy', policy, confirmed: { paid: true, services: false, secrets: true } }).ok, false);
  assert.equal(f.act({ ...f.confirmation, policy }).ok, true);
  f.act({ type: 'say', text: '개발에게 맡겨 줘' });
  const result = startDevelopment(f.brain, f.fake, f.fake.calls[1], '수정'); await waitFor(() => f.fake.calls.length === 3); assert.equal(f.fake.calls.length, 3);
  assert.equal((await f.fake.calls[2].use('Read', { file_path: '.env' })).allowed, false);
  assert.equal(f.act(f.confirmation).ok, false);
  finishDevelopment(f.fake.calls[2]); await result;
  assert.equal(readdirSync(f.own).includes('office.json'), false);
});

test('합격 9: 재시작한 뒤 기다리던 허락은 무효이며 다시 허락해도 실행하지 않는다', async t => {
  const f = await fixture(t); let ran = false;
  void f.developer.use('Bash', { command: 'rm note.txt' }, () => { ran = true; });
  const id = f.requests()[0].id;
  const fake = createFakeRunner(); const reboot = f.make(fake.runner);
  const project = reboot.getState().projects[0];
  assert.equal(project.permissions[0].answer, 'invalid'); assert.ok(project.permissions[0].answeredAt);
  assert.equal(project.employees.developer.status, 'stopped'); assert.equal(project.replies[0].status, 'stopped');
  assert.equal(project.replies[0].recovery, true);
  assert.equal(reboot.act({ type: 'answerPermission', projectId: f.id, requestId: id, allow: true }).ok, false);
  assert.equal(fake.calls.length, 0); assert.equal(ran, false);
});

test('중단하면 개발도 중단하고 허락 대기를 무효로 돌려주며 늦은 요청은 차단', async t => {
  const f = await fixture(t); let ran = false;
  const pending = f.developer.use('Bash', { command: 'rm note.txt' }, () => { ran = true; });
  f.act({ type: 'stop' });
  assert.equal((await pending).allowed, false); assert.equal(ran, false); assert.equal(f.requests()[0].answer, 'invalid');
  assert.equal(f.developer.stopped, true); assert.equal(f.leader.stopped, true); assert.match(await f.result, /중단/);
  assert.equal((await f.developer.input.authorize('Bash', { command: 'rm note.txt' })).allowed, false);
});

test('기존 office.json의 대화를 잃지 않고 목록 확인을 새로 받는다', async t => {
  const f = await fixture(t, false); f.leader.emit({ type: 'text', text: '기존 답' }); f.leader.emit({ type: 'done' });
  const project = f.project(); delete project.policy; delete project.permissions; delete project.employees;
  writeFileSync(join(f.dataDir, 'office.json'), JSON.stringify({ projects: [project], selectedProjectId: f.id }));
  const fake = createFakeRunner(); const reboot = f.make(fake.runner);
  assert.equal(reboot.getState().projects[0].replies[0].text, '기존 답');
  reboot.act({ type: 'say', projectId: f.id, text: '계속' });
  void startDevelopment(reboot, fake, fake.calls[0], '수정'); assert.equal(fake.calls.length, 1);
});

test('파일 도구가 실제로 쓰는 경로 필드를 검사하고 Glob의 비밀값 이름도 차단', async t => {
  const f = await fixture(t);
  for (const tool of ['Read', 'Edit', 'Write']) assert.equal((await f.developer.use(tool, { file_path: '../other/note.txt', path: 'note.txt' })).allowed, false);
  for (const tool of ['Grep', 'Glob']) assert.equal((await f.developer.use(tool, { file_path: 'note.txt', path: '../other', pattern: '*' })).allowed, false);
  for (const pattern of ['.env', 'token.txt', '**/.env', '../*', 'link/*.txt', 'link/new/*.txt', 'alias']) assert.equal((await f.developer.use('Glob', { pattern })).allowed, false);
});

test('구독 상태에도 허락 요청과 답이 반영되고 복사본 변경은 원본을 바꾸지 못함', async t => {
  const f = await fixture(t); const changes = [];
  f.brain.subscribe(state => changes.push(state));
  const pending = f.developer.use('Bash', { command: 'rm note.txt' });
  assert.equal(changes.at(-1).projects[0].permissions[0].answer, 'pending');
  changes.at(-1).projects[0].permissions[0].answer = 'allow';
  assert.equal(f.requests()[0].answer, 'pending');
  f.answer(false); await pending;
  assert.equal(changes.at(-1).projects[0].permissions[0].answer, 'deny');
});

test('허락 대기 중 실행기가 중단되면 무효로 전달하고 개발 실패를 팀장에게 돌려준다', async t => {
  const f = await fixture(t); const abort = new AbortController();
  const pending = f.developer.input.authorize('Bash', { command: 'git push' }, abort.signal);
  abort.abort(); assert.equal((await pending).allowed, false); assert.equal(f.requests()[0].answer, 'invalid');
  f.developer.emit({ type: 'failed', reason: '샌드박스를 켤 수 없습니다.' });
  assert.match(await f.result, /샌드박스/); assert.equal(f.project().employees.developer.status, 'failed');
  assert.equal((await f.developer.input.authorize('Bash', { command: 'git push' })).allowed, false);
});

test('폴더 Grep의 실제 결과에서 기본·사용자 비밀값과 하위 경로를 제외한다', async t => {
  const f = await fixture(t);
  mkdirSync(join(f.own, 'private'));
  writeFileSync(join(f.own, 'private/config.txt'), 'PRIVATE_MARKER');
  writeFileSync(join(f.own, 'private/public.txt'), 'PUBLIC_MARKER');
  writeFileSync(join(f.own, '.env'), 'PRIVATE_MARKER');
  writeFileSync(join(f.own, 'token.txt'), 'PRIVATE_MARKER');
  for (const path of ['.', 'private']) {
    let output;
    const result = await f.developer.use('Grep', { path, pattern: 'MARKER', glob: '**/*.txt' }, args => {
      output = grep(args);
    });
    assert.equal(result.allowed, true); assert.match(output, /PUBLIC_MARKER/); assert.doesNotMatch(output, /PRIVATE_MARKER/);
  }
});

test('비밀값 목록이 바로 가기를 가리켜도 원래 파일과 폴더 검색에서 차단한다', async t => {
  const f = await fixture(t, false); f.leader.emit({ type: 'done' });
  symlinkSync(join(f.own, 'note.txt'), join(f.own, 'private-link'));
  f.act({ ...f.confirmation, policy: { paid: [], services: [], secrets: ['private-link'] } });
  f.act({ type: 'say', text: '개발에게 맡겨 줘' });
  const result = startDevelopment(f.brain, f.fake, f.fake.calls[1], '수정'); await waitFor(() => f.fake.calls.length === 3); const developer = f.fake.calls[2];
  assert.equal((await developer.use('Read', { file_path: 'note.txt' })).allowed, false);
  let output = '';
  await developer.use('Grep', { pattern: 'before', glob: '**/*' }, args => {
    output = grep(args);
  });
  assert.equal(output, ''); finishDevelopment(developer); await result;
});

for (const command of ['npm test 2>&1 | tail -20', 'npm test; echo "exit=$?"', 'cd src && ls 2>/dev/null', 'python3 -m pytest -q']) test(`평범한 시험 명령은 묻지 않는다: ${command}`, async t => {
  const f = await fixture(t);
  assert.equal((await f.developer.use('Bash', { command })).allowed, true); assert.deepEqual(f.requests(), []);
});
for (const command of ['npm test 2>/dev/null; rm note.txt', 'echo hi 2>note.txt', 'echo hi >/dev/null2', 'echo $HOME']) test(`출력 표기를 빼도 위험한 명령은 묻는다: ${command}`, async t => {
  const f = await fixture(t); const pending = f.developer.use('Bash', { command, description: '정리가 필요함' });
  assert.match(f.requests()[0].reason, /정리가 필요함/); f.answer(false); assert.equal((await pending).allowed, false);
});

test('인터넷 연결은 어디인지 보여 주고 묻는다', async t => {
  const f = await fixture(t); const pending = f.developer.use('SandboxNetworkAccess', { host: 'example.com' });
  assert.match(f.requests()[0].reason, /example\.com/); f.answer(false); assert.equal((await pending).allowed, false);
});

test('푸시 도구는 정해진 꼴만 묻고 나머지는 막으며, Git 설정은 고칠 수 없다', async t => {
  const f = await fixture(t); const push = command => f.developer.use('mcp__office__push', { command });
  for (const command of ['git push --force origin main', 'git push origin +main', 'git push origin :main', 'git push origin main; rm note.txt', 'git push -u origin main', 'git push ext::sh main', 'git push origin main\nrm note.txt'])
    assert.equal((await push(command)).allowed, false, command);
  assert.deepEqual(f.requests(), []);
  const pending = push('git push origin main'); assert.equal(f.requests()[0].command, 'git push origin main');
  f.answer(true); assert.equal((await pending).allowed, true);
  for (const file_path of ['.git/config', '.git/hooks/pre-push', '.GIT/config']) assert.equal((await f.developer.use('Write', { file_path })).allowed, false, file_path);
});
