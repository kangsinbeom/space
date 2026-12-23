// 버릴 시험 코드. 실행 방법은 ../mac-app-probe.md
// 포장할 때 넣은 probe.json의 dir에서 mode.json을 읽고, 결과를 log.jsonl에 한 줄씩 쓴다.
import { app, BrowserWindow, Notification } from 'electron';
import { spawn, execFileSync } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';

const { dir } = JSON.parse(fs.readFileSync(new URL('./probe.json', import.meta.url), 'utf8'));
const { mode } = JSON.parse(fs.readFileSync(path.join(dir, 'mode.json'), 'utf8'));
const HOME = app.getPath('home');
const PIDS = path.join(dir, 'pids.json');
const t0 = Date.now();
const log = (test, data) => fs.appendFileSync(path.join(dir, 'log.jsonl'), JSON.stringify({ mode, sec: Math.round((Date.now() - t0) / 100) / 10, test, ...data }) + '\n');
const sh = (cmd, args, env = process.env) => { try { return execFileSync(cmd, args, { env, stdio: 'pipe', timeout: 15000 }).toString().trim(); } catch (e) { return 'ERR ' + (e.stderr?.toString().trim() || e.message).slice(0, 160); } };

// ---- 실행 환경 ----
const rawPath = process.env.PATH;
const loginPath = () => sh('/bin/zsh', ['-ilc', 'printf "\\n__P__%s" "$PATH"']).split('__P__').pop();
const which = (name, p) => p.split(':').map((d) => path.join(d, name)).find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } });
let env = process.env, claudeBin, codexBin;
function setupEnv() {
  env = { ...process.env, PATH: loginPath() };
  claudeBin = which('claude', env.PATH) ?? path.join(HOME, '.local/bin/claude');
  codexBin = which('codex', env.PATH);
}
function testEnv() {
  log('env', { rawPath, startedByLaunchd: process.ppid === 1, packaged: app.isPackaged });
  for (const n of ['claude', 'codex', 'git', 'node']) {
    const full = which(n, env.PATH);
    log('find', { tool: n, withRawPath: !!which(n, rawPath), withLoginPath: !!full, version: full ? sh(full, ['--version'], env) : null,
      fullPathButRawPath: full ? sh(full, ['--version'], { ...process.env, PATH: rawPath }) : null });
  }
}

// ---- 띄운 프로세스 기록과 정리 ----
const ident = (pid) => { const s = sh('/bin/ps', ['-o', 'lstart=,command=', '-p', String(pid)], { LC_ALL: 'C' }); return s.startsWith('ERR') ? null : s; };
const tracked = [];
function track(child, who) {
  tracked.push({ who, pid: child.pid, ident: ident(child.pid) });
  fs.writeFileSync(PIDS, JSON.stringify(tracked));
  return child;
}
const start = (who, cmd, args, opt) => track(spawn(cmd, args, { ...opt, detached: true }), who); // detached: 프로세스 묶음을 따로 만든다
// 뿌리에서 자손을 모두 모은다. Bash 도구가 만든 자식은 다른 묶음일 수 있다.
function tree(root) {
  const rows = sh('/bin/ps', ['-axo', 'pid=,ppid=']).split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const out = [root];
  for (const p of out) for (const [pid, ppid] of rows) if (ppid === p) out.push(pid);
  return out;
}
function cleanup() {
  const old = fs.existsSync(PIDS) ? JSON.parse(fs.readFileSync(PIDS, 'utf8')) : [];
  for (const o of old) {
    const now = ident(o.pid);
    if (now && now === o.ident) {
      const pids = tree(o.pid);
      for (const p of pids.reverse()) try { process.kill(p, 'SIGKILL'); } catch {}
      log('cleanup', { who: o.who, pid: o.pid, action: 'killed', count: pids.length });
    } else log('cleanup', { who: o.who, pid: o.pid, action: now ? 'left alone (다른 프로세스)' : 'already gone' });
  }
  fs.writeFileSync(PIDS, '[]');
}

// ---- 직원 ----
async function claude(name, command, model = 'claude-haiku-5-5') {
  const cwd = path.join(dir, 'work', name); fs.mkdirSync(cwd, { recursive: true });
  const s = Date.now(), limits = [];
  let end = 'none';
  try {
    for await (const m of query({
      prompt: (async function* () { yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: `Practice folder. Run exactly this one Bash command, then say DONE: ${command}` } }; })(),
      options: {
        cwd, model, env, settingSources: [], persistSession: false, tools: ['Bash'], maxTurns: 6, pathToClaudeCodeExecutable: claudeBin,
        canUseTool: async (_t, input) => (input.command === command ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'only the given command' }),
        spawnClaudeCodeProcess: ({ command: c, args, cwd: d, env: e }) => start('claude ' + name, c, args, { cwd: d, env: e, stdio: ['pipe', 'pipe', 'ignore'] }),
      },
    })) {
      if (m.type === 'rate_limit_event') limits.push(m.rate_limit_info);
      if (m.type === 'result') end = m.subtype;
    }
  } catch (e) { end = 'throw ' + e.message.slice(0, 200); }
  log('worker', { who: 'claude ' + name, end, tookSec: Math.round((Date.now() - s) / 1000), made: fs.existsSync(path.join(cwd, 'made.txt')), limits: limits.slice(-1) });
}
async function codex(name, command) {
  const cwd = path.join(dir, 'work', name); fs.mkdirSync(cwd, { recursive: true });
  const s = Date.now();
  const p = start('codex ' + name, codexBin, ['app-server'], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
  let id = 0, done; const wait = new Map(), finished = new Promise((r) => (done = r));
  p.on('exit', (c) => done('exit ' + c));
  const send = (o) => p.stdin.write(JSON.stringify(o) + '\n');
  const call = (method, params) => new Promise((ok, no) => { wait.set(++id, { ok, no }); send({ id, method, params }); });
  readline.createInterface({ input: p.stdout }).on('line', (l) => {
    const m = JSON.parse(l);
    if (m.method && m.id !== undefined) send({ id: m.id, result: { decision: 'decline' } });
    else if (m.id !== undefined) m.error ? wait.get(m.id).no(new Error(m.error.message)) : wait.get(m.id).ok(m.result);
    else if (m.method === 'turn/completed') done(m.params.turn.status);
  });
  try {
    await call('initialize', { clientInfo: { name: 'mac_app_probe', title: null, version: '0' }, capabilities: { experimentalApi: true, requestAttestation: false } });
    send({ method: 'initialized' });
    const used = async () => { try { const r = (await call('account/rateLimits/read')).rateLimits; return [r.primary, r.secondary].map((x) => x && { usedPercent: x.usedPercent, windowMins: x.windowDurationMins }); } catch (e) { return e.message; } };
    const before = await used();
    const t = await call('thread/start', { cwd, sandbox: 'workspace-write', approvalPolicy: 'never', approvalsReviewer: 'user', ephemeral: true });
    await call('turn/start', { threadId: t.thread.id, effort: 'low', input: [{ type: 'text', text_elements: [], text: `Practice folder. Run exactly this one shell command, then say DONE: ${command}` }] });
    const end = await finished;
    log('worker', { who: 'codex ' + name, end, tookSec: Math.round((Date.now() - s) / 1000), made: fs.existsSync(path.join(cwd, 'made.txt')), before, after: await used() });
  } catch (e) { log('worker', { who: 'codex ' + name, end: 'throw ' + e.message }); }
  p.kill();
}
const memory = () => { const rows = tracked.flatMap((t) => tree(t.pid)); return Math.round(rows.reduce((n, p) => n + (Number(sh('/bin/ps', ['-o', 'rss=', '-p', String(p)])) || 0), 0) / 1024); };

// ---- 알림 ----
function notify() {
  const n = new Notification({ title: '사무실 시험', body: '이 알림을 눌러 주세요' });
  for (const ev of ['show', 'click', 'close', 'failed']) n.on(ev, (_e, err) => {
    log('notification', { event: ev, ...(err ? { error: String(err) } : {}) });
    if (ev === 'click') { win.show(); win.webContents.executeJavaScript(`document.body.textContent = '알림을 눌러서 열렸습니다'`); }
  });
  n.show();
  log('notification', { event: 'requested', supported: Notification.isSupported() });
  return n;
}

let win, keep;
// 최상위에서 await app.whenReady()를 쓰면 준비 이벤트가 오지 않아 멈춘다. 반드시 then으로 잇는다.
app.whenReady().then(async () => {
win = new BrowserWindow({ width: 420, height: 160, title: '사무실 시험', show: mode === 'notify' });
win.loadURL('data:text/html;charset=utf-8,<meta charset=utf-8><body style="font:16px sans-serif;padding:24px">시험 중: ' + mode);
setupEnv();
cleanup();
log('start', { pid: process.pid, electron: process.versions.electron, node: process.versions.node });
if (mode === 'env') { testEnv(); app.quit(); }
if (mode === 'notify') keep = notify(); // 누를 때까지 켜 둔다
if (mode === 'workers') {
  const cmd = 'sleep 8; echo ok > made.txt';
  let peak = 0; const timer = setInterval(() => (peak = Math.max(peak, memory())), 3000);
  await Promise.all([claude('dev', cmd), claude('test', cmd), codex('research', cmd)]);
  clearInterval(timer); log('memory', { peakMB: peak }); app.quit();
}
if (mode === 'crash') { // 밖에서 강제로 끝낸다
  const cmd = 'sleep 240; echo ok > made.txt';
  claude('dev', cmd); claude('test', cmd); codex('research', cmd);
}
if (mode === 'cleanup') app.quit();
}).catch((e) => { log('fatal', { error: String(e.stack) }); app.quit(); });
