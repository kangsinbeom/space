// 실물 확인: 포장한 앱에서 창을 닫아도 일이 이어지는지, 잠자기 방지, 알림, 창 다시 열기, 끝내기를 본다. 구독 한도를 조금 쓴다.
// 사용: npm run app && node tests/live/background.mjs
import { spawn, execFileSync, execSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const root = realpathSync(mkdtempSync(join(homedir(), '.space-screen-'))), project = join(root, '연습 프로젝트'), shots = '.scratch/issue-24';
mkdirSync(project); mkdirSync(shots, { recursive: true }); writeFileSync(join(project, '메뉴.txt'), '월요일 점심: 비빔밥\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function open() {
  const app = spawn(`out/Space-darwin-${process.arch}/Space.app/Contents/MacOS/Space`, ['--remote-debugging-port=9378', `--user-data-dir=${join(root, 'data')}`],
    { env: { HOME: homedir(), USER: process.env.USER, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: process.env.TMPDIR }, stdio: 'ignore' });
  let page; for (let i = 0; i < 60 && !page; i++) { await sleep(300); page = await fetch('http://127.0.0.1:9378/json').then(r => r.json()).then(l => l.find(x => x.type === 'page')).catch(() => null); }
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => (ws.onopen = r));
  let n = 0; const waits = new Map(); ws.onmessage = e => { const m = JSON.parse(e.data); waits.get(m.id)?.(m.result); };
  const cdp = (method, params = {}) => new Promise(r => { waits.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const js = async expression => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); return r.exceptionDetails ? 'ERR ' + r.exceptionDetails.text : r.result.value; };
  const shot = async name => writeFileSync(join(shots, name), Buffer.from((await cdp('Page.captureScreenshot')).data, 'base64'));
  await sleep(800);
  return { pid: app.pid, js, shot, cdp, close: async () => { app.kill(); await new Promise(r => app.once('exit', r)); } };
}
const show = (name, ok, more = '') => console.log(ok ? '됨  ' : '실패', name, more);
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const awake = pid => execFileSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' }).split('\n').some(l => l.includes(`pid ${pid}(`) && /NoIdleSleep|PreventUserIdleSystemSleep/.test(l));
let a;
try {
  a = await open(); const started = new Date();
  await a.js(`window.office.act({type:'addProject',path:${JSON.stringify(project)}})`);
  const id = await a.js(`window.office.getState().then(s => s.projects[0].id)`);
  show('쉴 때는 잠자기를 막지 않음', !awake(a.pid));
  show('업무 메모 저장', (await a.js(`window.office.act({type:'saveMemo',projectId:${JSON.stringify(id)},employee:'developer',text:'메모 시험'})`))?.ok === true);
  await a.js(`window.office.act({type:'say',projectId:${JSON.stringify(id)},text:'메뉴.txt를 읽고 월요일 점심이 뭔지 알려 줘'})`);
  await sleep(1500); // 손쉬운 사용 권한이 있으면 진짜 빨간 단추를 누르고, 없으면 화면에서 닫는다.
  const windows = () => execFileSync('osascript', ['-e', `tell application "System Events" to count windows of (first process whose unix id is ${a.pid})`], { encoding: 'utf8', stdio: 'pipe' }).trim();
  let real = true;
  try { execFileSync('osascript', ['-e', `tell application "System Events" to click (first button of window 1 of (first process whose unix id is ${a.pid}) whose subrole is "AXCloseButton")`], { stdio: 'pipe', timeout: 8000 }); }
  catch { real = false; void a.js(`setTimeout(() => window.close(), 0)`); }
  await sleep(700);
  show('창을 닫으면 숨고 앱은 남음', alive(a.pid) && (!real || windows() === '0'), real ? '(빨간 단추)' : '(권한이 없어 화면에서 닫음)');
  show('일하는 동안 잠자기를 막음', awake(a.pid));
  let r; for (let i = 0; i < 200; i++) { r = JSON.parse(readFileSync(join(root, 'data', 'office.json'), 'utf8')).projects[0].replies.at(-1); if (r.status !== 'running') break; await sleep(200); }
  show('창을 닫은 채 일을 끝냄', r.status === 'done' && r.text.includes('비빔밥'), r.text.slice(0, 80));
  await sleep(1500); show('일이 끝나면 잠자기 방지를 풂', !awake(a.pid));
  const log = execSync(`/usr/bin/log show --start '${new Date(started - started.getTimezoneOffset() * 6e4).toISOString().slice(0, 19).replace('T', ' ')}' --style compact --predicate 'process == "usernoted" AND eventMessage CONTAINS "dev.space.office"' 2>/dev/null | wc -l`, { encoding: 'utf8' }).trim();
  show('Mac에 알림이 전달됨', +log > 1, `기록 ${log}줄`);
  spawn(`out/Space-darwin-${process.arch}/Space.app/Contents/MacOS/Space`, [`--user-data-dir=${join(root, 'data')}`], { stdio: 'ignore' }); await sleep(2500);
  const pages = await fetch('http://127.0.0.1:9378/json').then(r => r.json());
  show('앱을 다시 열면 창이 나옴', pages.some(x => x.type === 'page') && alive(a.pid) && (!real || windows() === '1'));
  process.kill(a.pid); await sleep(2500); show('끝내기 신호에 앱이 끝남', !alive(a.pid));
} finally { if (a && alive(a.pid)) process.kill(a.pid, 'SIGKILL'); rmSync(root, { recursive: true, force: true }); }
process.exit(0);
