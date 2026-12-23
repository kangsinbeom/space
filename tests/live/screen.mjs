// 실물 확인: 포장한 앱을 Finder처럼 최소 환경으로 열고, 화면에서 말하기·저장·다시 켜기를 본다. 사진은 .scratch/issue-14/ 에 남는다.
// 사용: npm run app && node tests/live/screen.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const root = realpathSync(mkdtempSync(join(homedir(), '.space-screen-'))), project = join(root, '연습 프로젝트'), shots = '.scratch/issue-14';
mkdirSync(project); mkdirSync(shots, { recursive: true }); writeFileSync(join(project, '메뉴.txt'), '월요일 점심: 비빔밥\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function open() {
  const app = spawn(`out/Space-darwin-${process.arch}/Space.app/Contents/MacOS/Space`, ['--remote-debugging-port=9377', `--user-data-dir=${join(root, 'data')}`],
    { env: { HOME: homedir(), USER: process.env.USER, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: process.env.TMPDIR }, stdio: 'ignore' });
  let page; for (let i = 0; i < 60 && !page; i++) { await sleep(300); page = await fetch('http://127.0.0.1:9377/json').then(r => r.json()).then(l => l.find(x => x.type === 'page')).catch(() => null); }
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => (ws.onopen = r));
  let n = 0; const waits = new Map(); ws.onmessage = e => { const m = JSON.parse(e.data); waits.get(m.id)?.(m.result); };
  const cdp = (method, params = {}) => new Promise(r => { waits.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const js = async expression => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); return r.exceptionDetails ? 'ERR ' + r.exceptionDetails.text : r.result.value; };
  const shot = async name => writeFileSync(join(shots, name), Buffer.from((await cdp('Page.captureScreenshot')).data, 'base64'));
  await sleep(800);
  return { js, shot, cdp, close: async () => { app.kill(); await new Promise(r => app.once('exit', r)); } };
}
const text = `document.querySelector('#conversation').innerText`;
try {
  let a = await open();
  await a.shot('1-처음.png');
  console.log('추가', JSON.stringify(await a.js(`window.office.act({type:'addProject',path:${JSON.stringify(project)}})`)));
  await a.js(`document.querySelector('#message').focus()`);
  await a.cdp('Input.insertText', { text: '메뉴.txt를 읽고 월요일 점심이 뭔지 알려 줘' });
  await a.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  const steps = new Set(); let state;
  for (let i = 0; i < 200; i++) {
    state = await a.js(`window.office.getState().then(s => { const r = s.projects[0].replies.at(-1); return r ? { s: r.status, a: r.activity, why: r.reason, small: [...document.querySelectorAll('.reply small')].at(-1)?.textContent, stop: !document.querySelector('#stop').hidden } : null; })`);
    if (state) steps.add(`${state.small}${state.stop ? ' [중단 단추]' : ''}`.replaceAll(root, '…')); if (state && state.s !== 'running') break;
    if (i === 12) await a.shot('2-답하는중.png'); await sleep(200);
  }
  await a.shot('3-답.png'); console.log('보인 상태:', [...steps].join(' → ')); console.log('화면:', (await a.js(text)).replace(/\s+/g, ' ').slice(0, 300));
  await a.close();
  a = await open(); const after = await a.js(text); console.log('다시 켠 뒤 그대로:', after.includes('비빔밥') && after.includes('끝남'));
  await a.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }); await sleep(200); await a.shot('4-다시켬-어두움.png');
  await a.close(); console.log('프로젝트 폴더:', readdirSync(project).join(' '));
} finally { await sleep(800); rmSync(root, { recursive: true, force: true }); }
