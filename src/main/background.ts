import { app, Menu, nativeImage, Notification, powerMonitor, powerSaveBlocker, shell, Tray, dialog } from 'electron';
import type { State } from '../brain/index.js';
import type { createBrain } from '../brain/index.js';

export function createBackground(brain: ReturnType<typeof createBrain>, showWindow: () => void, hideWindow: () => void, closeProcesses: () => void) {
  let quitting = false, confirming = false, blocker: number | undefined;
  const activeNotifications = new Set<Notification>();
  // 투명한 바탕에 검은 사무실 창을 그린다. 밝고 어두운 메뉴 막대는 Mac이 맞춘다.
  const pixels = Buffer.alloc(18 * 18 * 4);
  for (let y = 3; y < 16; y++) for (let x = 3; x < 15; x++) {
    if (x === 3 || x === 14 || y === 3 || y === 15 || (x >= 6 && x <= 7 && y >= 6 && y <= 8) || (x >= 10 && x <= 11 && y >= 6 && y <= 8) || (x >= 8 && x <= 10 && y >= 11)) pixels[(y * 18 + x) * 4 + 3] = 255;
  }
  const icon = nativeImage.createFromBitmap(pixels, { width: 18, height: 18 });
  icon.setTemplateImage(true);
  const tray = new Tray(icon);
  const hide = () => { brain.act({ type: 'viewConversation' }); hideWindow(); };
  const testNotification = () => {
    showNotification('시험 알림입니다. 이 알림이 보이지 않으면 Mac 알림 설정을 확인해 주세요.', showWindow);
  };
  function showNotification(body: string, click: () => void) {
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title: 'Space', body });
    activeNotifications.add(notification);
    notification.on('click', click);
    notification.on('close', () => activeNotifications.delete(notification));
    notification.on('failed', () => activeNotifications.delete(notification));
    notification.show();
  }
  async function quit() {
    if (quitting || confirming) return;
    if (brain.getState().background?.unfinished) {
      confirming = true;
      try {
        const answer = await dialog.showMessageBox({ type: 'warning', message: '진행 중이거나 기다리는 일이 있습니다.', detail: '완전히 끝내면 일을 중단합니다. 이미 고친 파일은 남습니다.', buttons: ['계속 일하기', '완전히 끝내기'], defaultId: 0, cancelId: 0 });
        if (answer.response !== 1 || quitting) return;
      } finally { confirming = false; }
    }
    quitting = true; app.quit();
  }
  function update(state: State) {
    const { working = 0, waiting = 0 } = state.background ?? {};
    if (working && blocker === undefined) blocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!working && blocker !== undefined) { powerSaveBlocker.stop(blocker); blocker = undefined; }
    const status = working ? `${working}명 일하는 중${waiting ? ` · 허락 ${waiting}건 기다림` : ''}` : waiting ? `허락 ${waiting}건 기다림` : '쉬는 중';
    tray.setToolTip(`Space · ${status}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: status, enabled: false }, { label: '창 열기', click: showWindow },
      { type: 'separator' }, { label: '완전히 끝내기', click: () => { void quit(); } },
    ]));
    for (const notice of state.notifications ?? []) showNotification(notice.body, () => {
      brain.act({ type: 'openConversation', projectId: notice.projectId, replyId: notice.replyId }); showWindow();
    });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Space', submenu: [{ role: 'about' }, { type: 'separator' }, { label: '창 숨기기', accelerator: 'Command+Q', click: hide }] },
    { role: 'editMenu' }, { role: 'windowMenu' },
  ]));
  tray.on('double-click', showWindow);
  app.on('activate', showWindow);
  app.on('second-instance', showWindow);
  app.on('window-all-closed', () => {});
  // Mac 종료와 로그아웃은 지연시키지 않고 정리만 한다.
  powerMonitor.on('shutdown', () => { quitting = true; app.quit(); });
  // 터미널이나 시스템이 보낸 종료 신호는 창 숨기기가 아니라 끝내기로 받는다.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { quitting = true; app.quit(); });
  app.on('before-quit', event => {
    if (!quitting) { event.preventDefault(); hide(); return; }
    try {
      for (const p of brain.getState().projects) {
        for (const id of p.instructionQueue ?? []) brain.act({ type: 'cancelInstruction', projectId: p.id, replyId: id });
        brain.act({ type: 'stop', projectId: p.id });
      }
    } finally {
      unsubscribe();
      if (blocker !== undefined) { powerSaveBlocker.stop(blocker); blocker = undefined; }
      for (const notification of activeNotifications) notification.close();
      tray.destroy(); closeProcesses();
    }
  });
  const unsubscribe = brain.subscribe(update);
  update(brain.getState());
  return { get quitting() { return quitting; }, hide, testNotification, openNotificationSettings: () => shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension') };
}
