import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createBrain } from '../brain/index.js';
import type { Action } from '../brain/index.js';
import { createEmployeeRunner } from '../runner/index.js';
import { createProcesses } from '../runner/processes.js';
import { loginEnvironment, findClaude, findCodex } from './environment.js';

let brain: ReturnType<typeof createBrain>;
let processes: ReturnType<typeof createProcesses> | undefined;
let window: BrowserWindow | undefined;
const page = fileURLToPath(new URL('../../src/renderer/index.html', import.meta.url));
const pageUrl = new URL('../../src/renderer/index.html', import.meta.url).href;
function isAction(value: unknown): value is Action {
  if (!value || typeof value !== 'object') return false;
  const a = value as Record<string, unknown>;
  if (a.type === 'addProject') return typeof a.path === 'string';
  if (a.type === 'setEmployeeLimit') return typeof a.limit === 'number';
  if (typeof a.projectId !== 'string') return false;
  if (a.type === 'renameEmployee') return ['leader', 'researcher', 'developer', 'tester', 'reviewer'].includes(String(a.employee)) && typeof a.name === 'string';
  if (a.type === 'removeProject') return true;
  if (a.type === 'cancelInstruction' || a.type === 'firstInstruction') return typeof a.replyId === 'string';
  if (a.type === 'clearHistory') return typeof a.confirmed === 'boolean';
  if (a.type === 'stopEmployee' || a.type === 'tellEmployee') return ['researcher', 'developer', 'tester', 'reviewer'].includes(String(a.employee)) && (a.type === 'stopEmployee' || (typeof a.text === 'string' && (a.interrupt === undefined || typeof a.interrupt === 'boolean')));
  if (a.type === 'previewRestore') return typeof a.snapshotId === 'string';
  if (a.type === 'confirmRestore') return typeof a.token === 'string' && typeof a.overwrite === 'boolean';
  if (a.type === 'answerPermission') return typeof a.requestId === 'string' && typeof a.allow === 'boolean';
  if (a.type === 'confirmPolicy') {
    const policy = a.policy as Record<string, unknown> | undefined;
    const confirmed = a.confirmed as Record<string, unknown> | undefined;
    return !!policy && !!confirmed && ['paid', 'services', 'secrets'].every(k => Array.isArray(policy[k]) && (policy[k] as unknown[]).every(v => typeof v === 'string') && typeof confirmed[k] === 'boolean');
  }
  return a.type === 'selectProject' || a.type === 'stop' || (a.type === 'say' && typeof a.text === 'string' && (a.first === undefined || typeof a.first === 'boolean'));
}
function openWindow() {
  window = new BrowserWindow({ title: 'Space', width: 1100, height: 900, minWidth: 660, minHeight: 480,
    webPreferences: { preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.on('closed', () => { window = undefined; });
  void window.loadFile(page);
}
// shortcut: <사용자 미확인> 저장 파일과 직원 프로세스의 충돌을 막기 위해 앱은 하나만 연다.
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { window?.show(); window?.focus(); });
  app.whenReady().then(() => {
    const dataDir = app.getPath('userData');
    processes = createProcesses(dataDir);
    let env: NodeJS.ProcessEnv = process.env;
    let environmentError: string | undefined;
    try { env = loginEnvironment(); } catch (e) { environmentError = e instanceof Error ? e.message : '실행 환경을 읽지 못했습니다.'; }
    const runner = environmentError
      ? { start() { throw new Error(environmentError); } }
      : createEmployeeRunner({ claude: findClaude(env), codex: findCodex(env), env, processes });
    brain = createBrain({ dataDir, runner, now: () => new Date().toISOString() });
    brain.subscribe(state => { for (const win of BrowserWindow.getAllWindows()) win.webContents.send('office:state', state); });
    for (const channel of ['act', 'getState', 'pickFolder']) ipcMain.handle(`office:${channel}`, async (event, action: unknown) => {
      if (event.sender !== window?.webContents || event.senderFrame?.url !== pageUrl) throw new Error('허용하지 않은 화면입니다.');
      if (channel === 'getState') return brain.getState();
      if (channel === 'pickFolder') {
        const result = await dialog.showOpenDialog(window!, { properties: ['openDirectory'] });
        return result.canceled ? null : result.filePaths[0] ?? null;
      }
      if (!isAction(action)) return { ok: false, reason: '알 수 없는 요청입니다.' };
      try { return await brain.act(action); }
      catch { return { ok: false, reason: '대화를 저장하지 못했습니다. 앱 저장 폴더의 공간과 권한을 확인해 주세요.' }; }
    });
    openWindow();
    app.on('activate', () => { if (!window) openWindow(); });
  }).catch(error => { dialog.showErrorBox('Space를 열지 못했습니다', String(error)); app.quit(); });
  app.on('before-quit', () => {
    try {
      if (brain) for (const p of brain.getState().projects) if (p.replies.some(r => r.status === 'running')) brain.act({ type: 'stop', projectId: p.id });
    } finally { processes?.close(); }
  });
  app.on('window-all-closed', () => app.quit());
}
