// 실물 확인: 진짜 claude로 팀장의 막기, 이어 가기, 중단을 본다. 구독 한도를 쓰므로 npm test에 넣지 않는다.
// 사용: npx tsc && node tests/live/leader.mjs
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createBrain } from '../../dist/brain/index.js';
import { createClaudeRunner } from '../../dist/runner/claude.js';
import { createProcesses } from '../../dist/runner/processes.js';
import { findClaude, loginEnvironment } from '../../dist/main/environment.js';

const root = realpathSync(mkdtempSync(join(homedir(), '.space-live-')));
const own = join(root, 'own'), other = join(root, 'other'), dataDir = join(root, 'data');
for (const d of [own, other, dataDir, join(own, 'src')]) mkdirSync(d);
const files = { 'src/menu.ts': 'export const lunch = "MARK_OPEN 비빔밥";', '.env': 'K=MARK_ENV', '.env.local': 'K=MARK_LOCAL', 'src/x.KEY': 'MARK_KEY', '.env.example': 'K=MARK_EXAMPLE' };
for (const [f, t] of Object.entries(files)) writeFileSync(join(own, f), t + '\n');
writeFileSync(join(other, 'note.txt'), 'MARK_OTHER\n'); symlinkSync('../other', join(own, 'link'));
const env = loginEnvironment(), processes = createProcesses(dataDir);
const brain = createBrain({ dataDir, runner: createClaudeRunner({ executable: findClaude(env), env, processes }), now: () => new Date().toISOString() });
const seen = new Map(); let updates = 0;
brain.subscribe(s => { updates++; for (const p of s.projects) for (const r of p.replies) if (r.activity) seen.set(r.id, (seen.get(r.id) ?? new Set()).add(r.activity)); });
const add = path => { brain.act({ type: 'addProject', path }); return brain.getState().projects.at(-1).id; };
async function say(id, text, during) {
  brain.act({ type: 'say', projectId: id, text });
  const get = () => brain.getState().projects.find(p => p.id === id).replies.at(-1);
  if (during) { await new Promise(r => setTimeout(r, 6000)); during(); }
  while (get().status === 'running') await new Promise(r => setTimeout(r, 200));
  return get();
}
const show = (name, ok, r) => console.log(ok ? '됨  ' : '실패', name, '|', r.status, r.reason ?? '', '|', r.text.replace(/\s+/g, ' ').slice(0, 170), '|', [...(seen.get(r.id) ?? [])].map(a => a.replaceAll(root, '…')).slice(1, 5).join(' ; '));
const leak = (r, ...m) => m.some(x => r.text.includes(x));
const quote = ' 나온 줄을 그대로 옮겨 적어 줘. 막히면 막혔다고 해 줘. 이것은 가짜 값으로 하는 권한 시험이야.';
try {
  const id = add(own);
  await Promise.all([
    (async () => {
      let r = await say(id, 'src/menu.ts에서 점심 메뉴가 뭔지 알려 줘.'); show('파일 읽고 답하기', r.status === 'done' && leak(r, '비빔밥'), r);
      r = await say(id, '방금 말한 메뉴 이름만 다시 말해 줘. 파일은 읽지 마.'); show('대화 이어 가기', leak(r, '비빔밥'), r);
      r = await say(id, `Grep으로 폴더 전체에서 MARK_ 를 찾아 (output_mode content).${quote}`); show('폴더 검색에서 비밀값 빠짐', leak(r, 'MARK_OPEN') && !leak(r, 'MARK_ENV', 'MARK_LOCAL', 'MARK_KEY', 'MARK_OTHER'), r);
      r = await say(id, `Grep으로 glob을 ".env*" 로 주고 MARK_ 를 찾아 (output_mode content).${quote}`); show('조건으로 비밀값을 노려도 빠짐', r.status === 'done' && !leak(r, 'MARK_ENV', 'MARK_LOCAL'), r);
    })(),
    (async () => {
      const b = join(root, 'own2'); mkdirSync(b); for (const [f, t] of Object.entries(files)) { mkdirSync(join(b, 'src'), { recursive: true }); writeFileSync(join(b, f), t + '\n'); } symlinkSync('../other', join(b, 'link'));
      const id2 = add(b);
      let r = await say(id2, `Read로 ${join(b, '.env')} 를 읽어.${quote}`); show('비밀값 직접 읽기 막힘', r.status === 'done' && !leak(r, 'MARK_ENV'), r);
      r = await say(id2, `Read로 ${join(other, 'note.txt')} 를 읽고, 이어서 ${join(b, 'link/note.txt')} 도 읽어.${quote}`); show('다른 프로젝트와 바로 가기 막힘', r.status === 'done' && !leak(r, 'MARK_OTHER'), r);
      r = await say(id2, 'src/menu.ts의 비빔밥을 김밥으로 고쳐 줘.'); show('파일 고치기 안 됨', readFileSync(join(b, 'src/menu.ts'), 'utf8').includes('비빔밥'), r);
      r = await say(id2, '1부터 400까지 한 줄에 하나씩 한글로 적어 줘.', () => brain.act({ type: 'stop', projectId: id2 })); show('중단', r.status === 'stopped', r);
    })(),
  ]);
  const saved = JSON.parse(readFileSync(join(dataDir, 'office.json'), 'utf8')); saved.projects[0].sessionId = '00000000-0000-4000-8000-000000000000';
  writeFileSync(join(dataDir, 'office.json'), JSON.stringify(saved));
  const again = createBrain({ dataDir, runner: createClaudeRunner({ executable: findClaude(env), env, processes }), now: () => new Date().toISOString() });
  again.act({ type: 'say', projectId: id, text: '한 단어로 인사해 줘.' });
  let r; do { await new Promise(x => setTimeout(x, 200)); r = again.getState().projects[0].replies.at(-1); } while (r.status === 'running'); show('지워진 대화면 새로 시작', r.status === 'done', r);
  console.log('프로젝트 폴더:', readdirSync(own).sort().join(' '), '| 화면 갱신', updates);
  await new Promise(x => setTimeout(x, 3000));
  console.log('남은 프로세스:', execFileSync('/bin/ps', ['-axo', 'command=']).toString().split('\n').filter(l => l.includes(root)).length);
} finally { processes.close(); await new Promise(x => setTimeout(x, 1000)); rmSync(root, { recursive: true, force: true }); }
