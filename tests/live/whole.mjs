// 실물 확인: 포장한 앱에서 두 층의 진짜 직원들이 처음부터 끝까지 일하는지 화면 조작으로 본다. 구독 한도를 쓴다.
// 사용: npm run app && node tests/live/whole.mjs
import { spawn, execFileSync, execSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const root = realpathSync(mkdtempSync(join(homedir(), '.space-screen-'))), project = join(root, '연습 프로젝트'), shots = '.scratch/report';
mkdirSync(project); mkdirSync(shots, { recursive: true }); writeFileSync(join(project, '메뉴.txt'), '월요일 점심: 비빔밥\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function open() {
  const app = spawn(`out/Space-darwin-${process.arch}/Space.app/Contents/MacOS/Space`, ['--remote-debugging-port=9380', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=MacWebContentsOcclusion,CalculateNativeWinOcclusion', `--user-data-dir=${join(root, 'data')}`],
    { env: { HOME: homedir(), USER: process.env.USER, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: process.env.TMPDIR }, stdio: 'ignore' });
  let page; for (let i = 0; i < 60 && !page; i++) { await sleep(300); page = await fetch('http://127.0.0.1:9380/json').then(r => r.json()).then(l => l.find(x => x.type === 'page')).catch(() => null); }
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => (ws.onopen = r));
  let n = 0; const waits = new Map(); ws.onmessage = e => { const m = JSON.parse(e.data); waits.get(m.id)?.(m.result); };
  const cdp = (method, params = {}) => new Promise(r => { waits.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const js = async expression => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); return r.exceptionDetails ? 'ERR ' + r.exceptionDetails.text : r.result.value; };
  const shot = async name => writeFileSync(join(shots, name), Buffer.from((await cdp('Page.captureScreenshot')).data, 'base64'));
  await sleep(800);
  return { pid: app.pid, js, shot, cdp, close: async () => { app.kill(); await new Promise(r => app.once('exit', r)); } };
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const show = (name, ok, more = '') => console.log(ok ? '됨  ' : '실패', name, more);
function make(name, files) {
  const dir = join(root, name); mkdirSync(dir); for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, f), t);
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: 'pipe' });
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'probe'); git('config', 'user.email', 'probe@example.invalid'); git('add', '.'); git('commit', '-qm', 'first'); return { dir, git };
}
const cafe = make('카페 메뉴판', { 'menu.js': 'export const menu = [{ name: "아메리카노", price: 4000 }, { name: "라떼", price: 4500 }];\nexport const total = names => names.reduce((sum, name) => sum + menu.find(m => m.name === name).price, 1);\n', 'menu.test.js': 'import { test } from "node:test"; import assert from "node:assert"; import { total } from "./menu.js";\ntest("합계", () => assert.equal(total(["아메리카노", "라떼"]), 8500));\n', 'package.json': '{"name":"cafe","version":"1.0.0","type":"module","scripts":{"test":"node --test"}}\n', 'old-menu.txt': '예전 메뉴\n' });
const note = make('독서 기록', { 'books.txt': '어린 왕자, 2026-11-02, 별 다섯\n코스모스, 2026-12-01, 별 넷\n', 'README.md': '읽은 책을 한 줄씩 적는다.\n' });
let a;
const state = () => a.js('window.office.getState()'), at = async i => (await state()).projects[i];
const click = (selector, text) => a.js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(selector)})].find(b => !b.disabled && b.offsetParent && b.textContent.includes(${JSON.stringify(text)})); b?.click(); return !!b; })()`);
const write = async text => { await a.js(`document.querySelector('#message').focus()`); await a.cdp('Input.insertText', { text }); await sleep(100); await a.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await sleep(400); };
const finished = async (i, tick) => { for (let n = 0; n < 900; n++) { const p = await at(i), r = p.replies.at(-1); await tick?.(p); if (r && r.status !== 'running' && r.status !== 'queued') return p; await sleep(300); } return at(i); };
try {
  a = await open();
  await a.shot('처음안내.png'); show('처음 켜면 알림 안내', await click('dialog[open] button', '닫기')); await sleep(300);
  for (const p of [cafe, note]) await a.js(`window.office.act({type:'addProject',path:${JSON.stringify(p.dir)}})`);
  await sleep(500); await click('#projects button', '카페 메뉴판'); await sleep(500);
  await a.js(`document.querySelector('#policy-panel').open = true`); await sleep(200); await a.shot('목록확인.png');
  await a.js(`(() => { document.querySelectorAll('#policy-form input[type=checkbox]').forEach(c => { if (!c.checked) c.click(); }); document.querySelector('#policy-form').requestSubmit(); })()`); await sleep(500);
  show('화면에서 목록 확인', !!(await at(0)).policy); await a.js(`document.querySelector('#policy-panel').open = false`);
  await write('합계가 1원 많게 나와. 조사로 원인을 찾고, 고치고, 테스트와 검토까지 해 줘. 다 되면 menu.js만 커밋하고 old-menu.txt는 지워 줘.');
  await click('#projects button', '독서 기록'); for (let k = 0; k < 40 && await a.js(`document.querySelector('#title').textContent`) !== '독서 기록'; k++) await sleep(100); await write('올해 읽은 책이 몇 권이고 별이 가장 많은 책이 뭐야?');
  let both = false; const other = await finished(1, async () => { const s = await state(); if (s.projects.every(p => p.replies.at(-1)?.status === 'running')) both = true; });
  show('두 층이 동시에 일함', both); show('둘째 층의 답', /어린 왕자/.test(other.replies.at(-1).text) && /두|2/.test(other.replies.at(-1).text), other.replies.at(-1).text.replace(/\s+/g, ' ').slice(0, 120));
  await a.shot('둘째층.png'); await click('#projects button', '카페 메뉴판');
  const shots2 = new Set(), asked = [];
  const p = await finished(0, async p => {
    const working = p.replies.at(-1).tasks?.filter(t => t.status === 'running').map(t => t.employee).join('+');
    if (working && !shots2.has(working)) { shots2.add(working); await sleep(5000); await a.shot(`일하는중-${shots2.size}.png`); }
    const q = p.permissions?.find(q => q.answer === 'pending');
    if (q) { asked.push(q.command); await sleep(3500); await a.shot(`허락-${asked.length}.png`); await click('.permission button', '허락'); await sleep(500); }
  });
  const r = p.replies.at(-1); await sleep(800); await a.shot('끝.png');
  show('다섯 직원의 흐름', r.status === 'done' && ['researcher', 'developer', 'tester', 'reviewer'].every(e => r.tasks.some(t => t.employee === e)), r.tasks?.map(t => `${t.employee}=${t.status}`).join(' → '));
  show('합계 고침', !readFileSync(join(cafe.dir, 'menu.js'), 'utf8').includes(', 1)')); show('허락받고 커밋과 삭제', +cafe.git('rev-list', '--count', 'HEAD') >= 2 && !existsSync(join(cafe.dir, 'old-menu.txt')), asked.join(' ; ').slice(0, 300));
  show('보고', r.text.length > 20, r.text.replace(/\s+/g, ' ').slice(-400));
  show('다른 층 파일은 그대로', note.git('status', '--porcelain') === '');
  show('사용량', !!p.usage?.leader?.output && !!p.usage?.reviewer, JSON.stringify(p.limits));
  await click('button', '작업 전으로 되돌리기'); await sleep(2500); await a.shot('되돌리기.png'); 
  await a.js(`document.querySelectorAll('#conversation input[type=checkbox]').forEach(c => { if (!c.checked) c.click(); })`); await click('button', '확인하고 되돌리기'); await sleep(3000);
  show('되돌리면 지운 파일이 살아남', existsSync(join(cafe.dir, 'old-menu.txt')) && readFileSync(join(cafe.dir, 'menu.js'), 'utf8').includes(', 1)'));
} finally { if (a) { process.kill(a.pid); await sleep(1500); if (alive(a.pid)) process.kill(a.pid, 'SIGKILL'); } rmSync(root, { recursive: true, force: true }); }
process.exit(0);
