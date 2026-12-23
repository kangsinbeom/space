import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrain } from '../dist/brain/index.js';
import { createFakeRunner } from '../dist/runner/fake.js';
import { waitFor, waitIdle } from './work-helpers.mjs';

const app = new EventEmitter(), powerMonitor = new EventEmitter();
let calls;
app.quit = () => { const event = { preventDefault() { this.prevented = true; } }; app.emit('before-quit', event); calls.quit.push(event); };
class Tray extends EventEmitter {
  constructor(icon) { super(); this.icon = icon; calls.tray = this; }
  setContextMenu(menu) { this.menu = menu; }
  setToolTip(text) { this.tooltip = text; }
  destroy() { this.destroyed = true; }
}
class Notification extends EventEmitter {
  static isSupported() { return true; }
  constructor(options) { super(); this.options = options; calls.notifications.push(this); }
  show() { this.emit('show'); }
  close() { this.emit('close'); }
}
globalThis.__spaceElectron = {
  app, powerMonitor, Tray, Notification,
  Menu: { buildFromTemplate: value => value, setApplicationMenu: menu => { calls.menu = menu; } },
  nativeImage: { createFromBitmap(pixels, options) { calls.image = { pixels, options }; return { setTemplateImage: value => { calls.template = value; } }; } },
  powerSaveBlocker: { start(type) { calls.starts.push(type); return calls.starts.length; }, stop(id) { calls.stops.push(id); } },
  shell: { openExternal: async url => { calls.urls.push(url); } },
  dialog: { showMessageBox: async options => { calls.dialogs.push(options); return { response: calls.response }; } },
};
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier !== 'electron') return next(specifier, context);
  return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export const {app,powerMonitor,Tray,Notification,Menu,nativeImage,powerSaveBlocker,shell,dialog}=globalThis.__spaceElectron;') };
} });
const { createBackground } = await import('../dist/main/background.js'); hook.deregister();

function fixture(t) {
  app.removeAllListeners(); powerMonitor.removeAllListeners();
  calls = { quit: [], starts: [], stops: [], notifications: [], urls: [], dialogs: [], response: 0, shown: 0, hidden: 0, closed: 0 };
  const root = mkdtempSync(join(tmpdir(), 'space-desktop-')), path = join(root, 'project'); mkdirSync(path);
  const fake = createFakeRunner(), brain = createBrain({ dataDir: join(root, 'data'), runner: fake.runner, now: () => '2026-12-23T00:00:00Z' });
  brain.act({ type: 'addProject', path }); const projectId = brain.getState().selectedProjectId;
  const act = action => brain.act({ projectId, ...action });
  const background = createBackground(brain, () => { calls.shown++; }, () => { calls.hidden++; }, () => { calls.closed++; });
  t.after(async () => { act({ type: 'stop' }); await waitIdle(brain, projectId); rmSync(root, { recursive: true, force: true }); });
  return { brain, fake, act, background };
}
const quitMenu = () => calls.tray.menu.find(i => i.label === '완전히 끝내기').click();

test('메뉴 막대 그림은 코드로 만든 템플릿이며 상태와 창 열기를 제공하고 Dock·두 번째 실행도 창을 연다', t => {
  fixture(t);
  assert.equal(calls.template, true); assert.deepEqual(calls.image.options, { width: 18, height: 18 });
  assert.ok(calls.image.pixels.some(b => b === 255));
  assert.match(calls.tray.tooltip, /쉬는 중/);
  calls.tray.menu.find(i => i.label === '창 열기').click(); app.emit('activate'); app.emit('second-instance');
  assert.equal(calls.shown, 3);
});

test('창 숨기기와 Cmd+Q, 일반 종료 요청은 일을 중단하지 않고 메뉴 막대에 남는다', t => {
  const f = fixture(t); f.act({ type: 'say', text: '계속할 일' });
  f.background.hide();
  const item = calls.menu[0].submenu.find(i => i.accelerator === 'Command+Q'); item.click();
  app.quit(); app.emit('window-all-closed');
  assert.equal(calls.hidden, 3); assert.equal(calls.quit.length, 1); assert.equal(calls.quit[0].prevented, true);
  assert.equal(f.fake.calls[0].stopped, false); assert.equal(f.background.quitting, false);
  assert.equal(calls.tray.destroyed, undefined); assert.equal(calls.closed, 0);
});

test('일할 때만 prevent-app-suspension을 켜고 완료하면 끄며 알림 show를 표시 성공으로 저장하지 않는다', t => {
  const f = fixture(t); assert.equal(calls.starts.length, 0);
  f.act({ type: 'say', text: '일' }); assert.deepEqual(calls.starts, ['prevent-app-suspension']);
  assert.match(calls.tray.tooltip, /1명 일하는 중/);
  f.fake.calls[0].emit({ type: 'activity', text: '일하는 중' }); assert.equal(calls.starts.length, 1);
  f.fake.calls[0].emit({ type: 'done' }); assert.deepEqual(calls.stops, [1]);
  assert.equal(calls.notifications.length, 1); assert.equal(f.brain.getState().notificationGuideSeen, undefined);
  f.act({ type: 'setEmployeeLimit', limit: 2 }); assert.equal(calls.notifications.length, 1);
});

test('알림을 누르면 해당 대화를 고르고 창을 연다. 시험 알림과 Mac 알림 설정도 연결한다', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '첫 일' }); f.fake.calls[0].emit({ type: 'done' });
  const id = f.brain.getState().projects[0].replies[0].id;
  calls.notifications[0].emit('click'); assert.equal(f.brain.getState().notificationTarget.replyId, id); assert.equal(calls.shown, 1);
  f.background.testNotification(); assert.equal(calls.notifications.length, 2);
  calls.notifications[1].emit('click'); assert.equal(calls.shown, 2);
  await f.background.openNotificationSettings(); assert.deepEqual(calls.urls, ['x-apple.systempreferences:com.apple.Notifications-Settings.extension']);
});

test('메뉴의 완전히 끝내기는 일이 있으면 먼저 묻고 취소하면 계속 일한다', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '계속' }); quitMenu();
  await waitFor(() => calls.dialogs.length === 1);
  assert.equal(calls.dialogs[0].cancelId, 0); assert.equal(calls.quit.length, 0); assert.equal(f.fake.calls[0].stopped, false);
  calls.response = 1; quitMenu(); await waitFor(() => calls.quit.length === 1);
  assert.equal(f.fake.calls[0].stopped, true); assert.equal(f.background.quitting, true);
  assert.equal(calls.closed, 1); assert.equal(calls.tray.destroyed, true); assert.equal(calls.quit[0].prevented, undefined);
});

test('기다리는 지시도 완전 종료 전에 알리고 동의하면 다음 지시를 시작하지 않고 정리한다', async t => {
  const f = fixture(t); f.act({ type: 'say', text: '첫 일' }); f.act({ type: 'say', text: '기다릴 일' });
  calls.response = 1; quitMenu(); await waitFor(() => calls.closed === 1);
  assert.equal(calls.dialogs.length, 1); assert.equal(f.fake.calls.length, 1);
  assert.equal(f.brain.getState().projects[0].instructionQueue.length, 0);
});

test('쉬는 중에는 묻지 않고 완전히 끝내며 Mac 종료·로그아웃 신호도 막거나 묻지 않는다', t => {
  const f = fixture(t); f.act({ type: 'say', text: '진행 중' });
  const event = { preventDefault() { assert.fail('Mac 종료를 막으면 안 된다'); } };
  powerMonitor.emit('shutdown', event);
  assert.equal(calls.dialogs.length, 0); assert.equal(calls.closed, 1); assert.equal(calls.quit[0].prevented, undefined);
  assert.equal(f.background.quitting, true);
});

test('일이 없는 완전 종료는 확인창 없이 끝낸다', t => {
  fixture(t); quitMenu(); assert.equal(calls.dialogs.length, 0); assert.equal(calls.closed, 1);
});
