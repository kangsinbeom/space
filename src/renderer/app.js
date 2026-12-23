import { createOffice } from './office.js';
import { statuses, staff, floorStatus } from './office-state.js';
import { models, defaultEngine, codexBlocked } from '../../dist/models.js';
const time = value => Number.isNaN(Date.parse(value)) ? value : new Date(value).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
// 화면을 다시 그려도 펼쳐 둔 것은 펼친 채로 둔다.
const unfolded = new Set();
function folded(key, title, children) {
  const box = element('details', '', 'folded'); box.open = unfolded.has(key); box.append(element('summary', title), ...children);
  box.addEventListener('toggle', () => box.open ? unfolded.add(key) : unfolded.delete(key)); return box;
}
function permissionCard(request, project) {
  const card = element('article', '', 'permission');
  // 앱과 직원이 붙인 "프로젝트 폴더로 이동"은 늘 같으므로 뺀다. 나머지 명령은 그대로 보인다.
  let command = request.command;
  for (let n = 0; n < 2; n++) for (const q of ['"', "'", '']) { const prefix = `cd ${q}${project.path}${q} && `; if (command.startsWith(prefix)) command = command.slice(prefix.length); }
  const tools = { Bash: '명령 실행', SandboxNetworkAccess: '인터넷 연결', mcp__office__push: '원격 저장소에 올리기' };
  card.append(element('strong', `${request.employee} · ${tools[request.tool] ?? request.tool} 허락 요청`), element('p', request.reason), element('pre', command));
  card.append(element('small', request.answer === 'pending' ? `요청 ${time(request.requestedAt)}` : `${{ allow: '허락함', deny: '거절함', invalid: '무효 · 실행하지 않음' }[request.answer]} · ${time(request.answeredAt)}`));
  return card;
}
const modelName = model => ({ [models.default]: 'Codex 기본 모델', [models.good]: '좋은 모델', [models.light]: '가벼운 모델' })[model] ?? model;
const api = window.office;
const projects = document.querySelector('#projects');
const conversation = document.querySelector('#conversation');
const message = document.querySelector('#message');
const error = document.querySelector('#error');
const send = document.querySelector('#send');
const stop = document.querySelector('#stop');
let state;
let selectedEmployee = 'leader';
let historyProject;
let historyEmployee;
let clearProject;
let memoProject;
let memoEmployee;
let renameProject, renameEmployee, removeProject;
let travelling = false;
let notificationTarget, notificationGuideOpened = false;
function reportConversation() {
  const visible = document.hasFocus() && !document.hidden && !document.querySelector('dialog[open]');
  void api.act({ type: 'viewConversation', projectId: visible ? state?.selectedProjectId : undefined, employee: visible ? selectedEmployee : undefined });
}
window.addEventListener('focus', reportConversation);
window.addEventListener('blur', reportConversation);
document.addEventListener('visibilitychange', reportConversation);
new MutationObserver(reportConversation).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
const staffName = (role, project) => project?.employeeNames?.[role] ?? staff.find(e => e.id === role).name;
async function travel(projectId) {
  if (travelling || projectId === state.selectedProjectId) return;
  // 층이 바뀌는 동안 쓴 말이 이전 층의 팀장에게 가지 않게 입력을 잠근다.
  travelling = true; document.querySelector('#message').readOnly = true;
  const stage = document.querySelector('#office-stage');
  stage.classList.add('doors-closed');
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) await new Promise(resolve => setTimeout(resolve, 180));
  try { await act({ type: 'selectProject', projectId }); }
  finally { stage.classList.remove('doors-closed'); travelling = false; document.querySelector('#message').readOnly = false; }
}
const office = createOffice(document.querySelector('#office-stage'), selectEmployee);
function selectEmployee(id) { selectedEmployee = id; if (state) render(state); }

let composing = false;
let policyProject;
// shortcut: <사용자 미확인> 프로젝트별 보내기 전 초안은 앱을 켠 동안만 보관한다.
const drafts = new Map();
function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}
function render(next) {
  const target = next.notificationTarget?.id !== notificationTarget ? next.notificationTarget : undefined;
  if (target) {
    notificationTarget = target.id; selectedEmployee = 'leader';
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  }
  const previous = state?.selectedProjectId;
  if (previous !== next.selectedProjectId) {
    if (previous) drafts.set(previous, message.value);
    message.value = drafts.get(next.selectedProjectId) ?? '';
  }
  state = next;
  projects.replaceChildren();
  for (const p of state.projects) {
    const status = floorStatus(p);
    const button = element('button', `${state.projects.indexOf(p) + 1}층 · ${p.name}\n${status.symbol} ${status.label}`);
    button.style.setProperty('--floor-color', status.color);
    button.title = p.path;
    button.setAttribute('aria-current', String(p.id === state.selectedProjectId));
    button.addEventListener('click', () => travel(p.id));
    projects.append(button);
  }
  const project = state.projects.find(p => p.id === state.selectedProjectId);
  renderUsage(project);
  const view = office.update(state, selectedEmployee);
  const employee = view.employees.find(e => e.id === selectedEmployee);
  document.querySelector('#employee-title').textContent = `${employee.name} · ${employee.role}`;
  conversation.setAttribute('aria-label', `${employee.name}의 하는 일과 대화`);
  const roster = document.querySelector('#employees');
  for (const e of view.employees) {
    let button = roster.querySelector(`[data-employee="${e.id}"]`);
    if (!button) { button = element('button'); button.type = 'button'; button.dataset.employee = e.id; button.addEventListener('click', () => selectEmployee(e.id)); roster.append(button); }
    button.textContent = `${e.name} · ${e.symbol} ${e.label}`; button.style.setProperty('--state-color', e.color); button.setAttribute('aria-pressed', String(e.id === selectedEmployee));
  }
  const notice = document.querySelector('#permission-notice');
  notice.hidden = selectedEmployee === 'leader' || !view.pending.length;
  notice.textContent = `${staffName('leader', project)}가 허락 ${view.pending.length}건을 기다립니다. 팀장에게 가기`;
  const tasks = document.querySelector('#tasks'); tasks.replaceChildren();
  for (const task of (project?.replies.find(r => r.status === 'running') ?? project?.replies.findLast(r => r.tasks))?.tasks ?? []) {
    const e = staff.find(e => e.id === task.employee), st = statuses[task.status];
    tasks.append(element('li', `${staffName(e.id, project)} · ${task.title} · ${modelName(task.model)} · ${st.symbol} ${st.label}`));
  }
  if (!tasks.children.length) tasks.append(element('li', `아직 맡긴 일이 없습니다. ${staffName('leader', project)}에게 말해 보세요.`));

  const queue = document.querySelector('#instruction-queue'); queue.replaceChildren();
  document.querySelector('#queue-title').hidden = !project?.instructionQueue?.length;
  document.querySelector('#queue-notice').textContent = project?.queueNotice ?? '';
  for (const id of project?.instructionQueue ?? []) {
    const r = project.replies.find(r => r.id === id);
    const row = element('li', `${r.prompt}${r.status === 'stopped' ? ' · 나중에 이어감' : ''}`);
    for (const [label, type] of [['먼저 하기', 'firstInstruction'], ['취소', 'cancelInstruction']]) {
      const button = element('button', label); button.type = 'button';
      button.addEventListener('click', () => act({ type, projectId: project.id, replyId: id })); row.append(button);
    }
    queue.append(row);
  }

  document.querySelector('#title').textContent = project?.name ?? '프로젝트를 추가해 주세요';
  const panel = document.querySelector('#policy-panel');
  panel.hidden = !project;
  if (project && policyProject !== project.id) {
    policyProject = project.id; panel.open = !project.policy;
    const form = document.querySelector('#policy-form');
    for (const key of ['paid', 'services', 'secrets']) {
      form.elements[key].value = (project.policy?.[key] ?? []).join('\n');
      form.elements[`${key}-confirmed`].checked = !!project.policy;
    }
  }
  document.querySelector('#policy-status').textContent = project?.policy ? '저장됨' : '개발은 목록 확인 뒤 시작됩니다.';
  const atBottom = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 70;
  conversation.replaceChildren();
  if (!project?.replies.length) conversation.append(element('p', project ? '폴더의 파일에 대해 팀장에게 물어보세요.' : '위에서 폴더를 골라 프로젝트를 추가하세요.', 'empty'));
  for (const r of selectedEmployee === 'leader' ? project?.replies ?? [] : []) {
    const user = element('article', '', 'user');
    user.append(element('strong', r.direct ? `나 → ${staffName(r.direct, project)}` : '나'), element('p', r.prompt));
    const reply = element('article', '', 'reply');
    reply.dataset.replyId = r.id;
    reply.append(element('strong', '팀장'));
    // 일하는 동안에는 팀장의 말 다음에 계획을, 끝난 뒤에는 보고가 맨 아래에서 바로 보이게 한다.
    if (r.status === 'running' && r.text) reply.append(element('p', r.text));
    for (const [index, task] of (r.tasks ?? []).entries()) {
      const names = { leader: '팀장', researcher: '조사', developer: '개발', tester: '테스트', reviewer: '검토' };
      const statuses = { idle: '대기', running: '작업 중', queued: '차례 기다림', waiting: '허락 기다림', done: '완료', failed: '실패', stopped: '중단됨' };
      reply.append(element('p', `${index + 1}. ${task.title} · ${names[task.employee]} · ${task.difficulty === 'easy' ? '쉬움' : task.difficulty === 'normal' ? '보통' : '기본'} · ${modelName(task.model)} · ${statuses[task.status]}`, 'plan-line'));
    }
    const reports = (r.tasks ?? []).filter(task => task.report);
    if (reports.length) reply.append(folded(`${r.id}:reports`, `직원별 결과 ${reports.length}건`, reports.map(task => element('p', `${staffName(task.employee, project)} · ${task.report.passed ? '통과' : '실패'} · ${task.report.summary}${task.report.problems.length ? '\n' + task.report.problems.join('\n') : ''}`))));
    const answered = (project.permissions ?? []).filter(q => q.replyId === r.id && q.answer !== 'pending');
    if (answered.length) reply.append(folded(`${r.id}:permissions`, `허락 기록 ${answered.length}건`, answered.map(q => permissionCard(q, project))));
    if (r.status !== 'running' && r.text) reply.append(element('p', r.text));
    if (r.pausedFiles?.length) reply.append(element('p', `멈춘 지시가 바꾼 파일: ${r.pausedFiles.join(', ')}`));
    if (r.remainingTasks?.length) reply.append(element('p', `이어 갈 작업: ${r.tasks.filter(t => r.remainingTasks.includes(t.id)).map(t => t.title).join(', ')}`));
    if (r.flowNotice) reply.append(element('p', r.flowNotice));
    for (const task of r.tasks ?? []) if (task.limited) {
      reply.append(element('p', `Codex 한도가 찼습니다.${task.limited.resetsAt !== undefined ? ` 풀리는 시각: ${new Date(task.limited.resetsAt * 1000).toLocaleString('ko-KR')}` : ''} Claude로 대신할까요, 기다릴까요?`));
      if (!task.limited.waiting) for (const [label, useClaude] of [['Claude로 대신', true], ['기다리기', false]]) {
        const button = element('button', label);
        button.disabled = useClaude && !!state.claudeLimit && !state.claudeLimit.ready;
        button.addEventListener('click', () => act({ type: 'answerLimit', projectId: project.id, replyId: r.id, taskId: task.id, useClaude }));
        reply.append(button);
      }
    }
    if (r.limit) reply.append(element('p', `앱 알림 · Claude 한도가 차 모든 프로젝트의 Claude 일을 멈췄습니다.${r.limit.resetsAt !== undefined ? ` 풀리는 시각: ${new Date(r.limit.resetsAt * 1000).toLocaleString('ko-KR')}` : ''}`));
    if (r.recovery) {
      const waitingLimit = r.limit?.resetsAt !== undefined && !r.limit.ready && !state.claudeLimit?.ready;
      reply.append(element('p', waitingLimit ? '멈춤 · 한도가 풀리기를 기다립니다.' : '멈춤 · 이어서 할까요?'));
      for (const [label, resume] of [['이어서 하기', true], ['하지 않기', false]]) {
        const button = element('button', label);
        button.disabled = r.status === 'running' || (resume && (waitingLimit || r.tasks?.some(t => t.limited && !t.limited.waiting)));
        button.addEventListener('click', () => act({ type: 'answerRecovery', projectId: project.id, replyId: r.id, resume }));
        reply.append(button);
      }
    }
    const status = { queued: '차례 기다림', running: r.activity || '답변 중', done: '끝남', failed: '실패', stopped: '중단됨' }[r.status];
    reply.append(element('small', r.reason ? `${status} · ${r.reason}` : status));
    for (const saved of r.snapshots ?? []) {
      if (r.status === 'running') continue;
      const button = element('button', saved.undo ? '되돌린 것을 다시 되돌리기' : '작업 전으로 되돌리기');
      button.disabled = project.replies.some(r => r.status === 'running') || Object.values(project.employees ?? {}).some(employee => ['running', 'waiting'].includes(employee.status));
      button.addEventListener('click', () => act({ type: 'previewRestore', projectId: project.id, snapshotId: saved.id }));
      reply.append(button);
    }
    if (r.snapshots?.length && r.status !== 'running') reply.append(element('small', '비밀값 파일, node_modules, .venv, 이미 한 커밋은 되돌릴 수 없습니다.'));
    conversation.append(user, reply);
  }
  for (const request of selectedEmployee === 'leader' ? (project?.permissions ?? []).filter(q => q.answer === 'pending') : []) {
    const card = permissionCard(request, project);
    if (request.answer === 'pending') {
      for (const [label, allow] of [['허락', true], ['거절', false]]) {
        const button = element('button', label);
        button.addEventListener('click', () => act({ type: 'answerPermission', projectId: project.id, requestId: request.id, allow }));
        card.append(button);
      }
    }
    conversation.append(card);
  }
  if (selectedEmployee === 'leader' && project?.snapshotNotice) conversation.append(element('p', project.snapshotNotice));
  if (selectedEmployee === 'leader' && project?.restorePreview) {
    const preview = project.restorePreview;
    const card = element('article', '', 'permission');
    card.append(element('strong', '되돌리면 바뀔 파일'));
    if (preview.notice) card.append(element('p', preview.notice));
    for (const conflict of [false, true]) {
      const files = preview.files.filter(f => f.conflict === conflict);
      if (!files.length) continue;
      card.append(element('p', conflict ? '작업 뒤 고친 파일 · 덮어쓰기 확인 필요' : '작업에서 바뀐 파일'));
      const list = element('ul');
      for (const file of files) list.append(element('li', `${file.path} · ${file.action === 'remove' ? '삭제' : '복구'}${file.blocked ? ' · ' + file.blocked : ''}`));
      card.append(list);
    }
    if (!preview.files.length) card.append(element('p', '바뀔 파일이 없습니다.'));
    card.append(element('p', `저장·복구 제외: .git, 비밀값 파일, node_modules, .venv${preview.excluded.length ? '\n' + preview.excluded.join(', ') : ''}. 제외한 파일은 되돌릴 수 없습니다.`));
    const conflicts = preview.files.filter(f => f.conflict && !f.blocked);
    const label = element('label', '');
    const checkbox = element('input'); checkbox.type = 'checkbox';
    label.append(checkbox, document.createTextNode('작업 뒤 고친 파일도 덮어쓰거나 삭제합니다.'));
    if (conflicts.length) card.append(label);
    const confirm = element('button', '확인하고 되돌리기');
    const busy = project.replies.some(r => r.status === 'running') || Object.values(project.employees ?? {}).some(employee => ['running', 'waiting'].includes(employee.status));
    confirm.disabled = busy || !preview.files.some(f => !f.blocked) || !!conflicts.length;
    checkbox.addEventListener('change', () => { confirm.disabled = busy || !checkbox.checked; });
    confirm.addEventListener('click', () => { confirm.disabled = true; act({ type: 'confirmRestore', projectId: project.id, token: preview.token, overwrite: checkbox.checked }).then(ok => { if (!ok) confirm.disabled = busy || (!!conflicts.length && !checkbox.checked); }); });
    card.append(confirm); conversation.append(card);
  }
  if (selectedEmployee !== 'leader') {
    conversation.replaceChildren(element('p', `${employee.symbol} ${employee.label} · ${employee.task}`));
    if (employee.text) conversation.append(element('p', employee.text, 'employee-text'));
    if (employee.report) conversation.append(element('p', `${employee.report.passed ? '통과' : '실패'} · ${employee.report.summary}\n${employee.report.problems.join('\n')}`, 'employee-text'));
    const task = project?.replies.flatMap(r => r.tasks ?? []).findLast(t => t.employee === selectedEmployee);
    if (task) appendMessages(conversation, task);
    if (task && ['running', 'waiting', 'stopped'].includes(task.status)) conversation.append(element('p', '중단은 이미 고친 파일을 되돌리지 않습니다.'));
    const notice = project?.replies.findLast(r => r.tasks?.some(t => t.id === task?.id))?.flowNotice;
    if (notice) conversation.append(element('p', notice));
  }
  const running = !!project?.replies.some(r => r.status === 'running');
  const employeeRunning = ['queued', 'running', 'waiting'].includes(employee.status);
  message.disabled = !project; send.disabled = message.disabled;
  message.placeholder = `${employee.name}에게 말해 보세요`;
  stop.hidden = selectedEmployee === 'leader' ? !running : !employeeRunning;
  send.hidden = false; send.textContent = selectedEmployee === 'leader' && running ? '줄 세우기' : '보내기';
  document.querySelector('#first').hidden = selectedEmployee !== 'leader' || !running;
  document.querySelector('#interrupt').hidden = selectedEmployee === 'leader' || !employeeRunning;
  document.querySelector('#model-open').disabled = !project;
  document.querySelector('#rename-open').disabled = !project;
  document.querySelector('#remove-project').disabled = !project || running || !!project?.instructionQueue?.length;
  document.querySelector('#memo-open').disabled = !project;
  document.querySelector('#history-open').disabled = !project;
  document.querySelector('#clear-open').disabled = !project || running;
  renderHistory();
  if (atBottom || previous !== state.selectedProjectId) conversation.scrollTop = conversation.scrollHeight;
  if (target) [...conversation.querySelectorAll('[data-reply-id]')].find(node => node.dataset.replyId === target.replyId)?.scrollIntoView({ block: 'center' });
  if (!state.notificationGuideSeen && !notificationGuideOpened) {
    notificationGuideOpened = true;
    document.querySelector('#employee-limit').value = String(state.employeeLimit ?? 3);
    document.querySelector('#settings').showModal();
    void api.act({ type: 'acknowledgeNotifications' });
  }
  reportConversation();
}
async function act(action) {
  error.textContent = '';
  try {
    const result = await api.act(action);
    if (!result.ok) error.textContent = result.reason;
    return result.ok;
  } catch { error.textContent = '앱과 연결하지 못했습니다. 다시 시도해 주세요.'; return false; }
}
document.querySelector('#add').addEventListener('click', async () => {
  try { const path = await api.pickFolder(); if (path) await act({ type: 'addProject', path }); }
  catch { error.textContent = '폴더를 열지 못했습니다. 다시 골라 주세요.'; }
});
let sending = false;
document.querySelector('#composer').addEventListener('submit', async event => {
  event.preventDefault();
  if (sending || composing || travelling || send.disabled) return;
  const projectId = state.selectedProjectId;
  sending = true;
  const accepted = await act(selectedEmployee === 'leader' ? { type: 'say', projectId, text: message.value } : { type: 'tellEmployee', projectId, employee: selectedEmployee, text: message.value });
  sending = false;
  if (accepted) {
    drafts.delete(projectId);
    if (state.selectedProjectId === projectId) message.value = '';
  }
});
message.addEventListener('compositionstart', () => { composing = true; });
message.addEventListener('compositionend', () => { composing = false; });
message.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !composing && event.keyCode !== 229) {
    event.preventDefault(); document.querySelector('#composer').requestSubmit();
  }
});
stop.addEventListener('click', () => act(selectedEmployee === 'leader' ? { type: 'stop', projectId: state.selectedProjectId } : { type: 'stopEmployee', projectId: state.selectedProjectId, employee: selectedEmployee }));
document.querySelector('#interrupt').addEventListener('click', async () => {
  if (sending || composing) return;
  sending = true;
  if (await act({ type: 'tellEmployee', projectId: state.selectedProjectId, employee: selectedEmployee, text: message.value, interrupt: true })) message.value = '';
  sending = false;
});
document.querySelector('#first').addEventListener('click', async () => {
  if (sending || composing) return;
  sending = true;
  if (await act({ type: 'say', projectId: state.selectedProjectId, text: message.value, first: true })) message.value = '';
  sending = false;
});
function appendMessages(container, task) {
  container.append(element('p', task.prompt ?? task.title, 'user'));
  for (const m of task.messages ?? []) container.append(element('p', `나 · ${m.status === 'read' ? '읽음' : '전달됨'}\n${m.text}`, 'employee-text'));
}
function renderHistory() {
  const dialog = document.querySelector('#history');
  if (!dialog.open) return;
  const project = state.projects.find(p => p.id === historyProject);
  const content = document.querySelector('#history-content');
  const scroll = content.parentElement.scrollTop;
  content.replaceChildren();
  for (const reply of project?.replies ?? []) {
    if (historyEmployee === 'leader') {
      const card = element('article', '', 'reply');
      card.append(element('strong', reply.direct ? `나 → ${staffName(reply.direct, project)}` : '나'), element('p', reply.prompt), element('p', reply.text), element('p', reply.reason ?? ''));
      content.append(card);
    } else for (const task of reply.tasks ?? []) {
      if (task.employee !== historyEmployee) continue;
      const card = element('article', '', 'reply');
      card.append(element('strong', `${task.title} · ${statuses[task.status].label}`));
      appendMessages(card, task);
      card.append(element('p', task.text));
      if (task.report) card.append(element('p', `${task.report.passed ? '통과' : '실패'} · ${task.report.summary}\n${task.report.problems.join('\n')}`));
      if (reply.flowNotice) card.append(element('p', reply.flowNotice));
      content.append(card);
    }
  }
  if (!content.children.length) content.append(element('p', '아직 대화가 없습니다.'));
  content.parentElement.scrollTop = scroll;
}
document.querySelector('#memo-open').addEventListener('click', () => {
  memoProject = state.selectedProjectId; memoEmployee = selectedEmployee;
  const project = state.projects.find(p => p.id === memoProject);
  document.querySelector('#memo-title').textContent = `${staffName(memoEmployee, project)} · 업무 메모`;
  document.querySelector('#memo-text').value = project.memos?.[memoEmployee] ?? '';
  document.querySelector('#memo').showModal();
});
document.querySelector('#memo-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (await act({ type: 'saveMemo', projectId: memoProject, employee: memoEmployee, text: document.querySelector('#memo-text').value })) document.querySelector('#memo').close();
});
document.querySelector('#memo-delete').addEventListener('click', async () => {
  if (await act({ type: 'saveMemo', projectId: memoProject, employee: memoEmployee, text: '' })) document.querySelector('#memo').close();
});
document.querySelector('#memo-close').addEventListener('click', () => document.querySelector('#memo').close());
document.querySelector('#history-open').addEventListener('click', () => {
  historyProject = state.selectedProjectId; historyEmployee = selectedEmployee;
  document.querySelector('#history-title').textContent = `${staffName(historyEmployee, state.projects.find(p => p.id === historyProject))} · 지난 대화`;
  document.querySelector('#history').showModal(); renderHistory();
});
document.querySelector('#history-close').addEventListener('click', () => document.querySelector('#history').close());
document.querySelector('#clear-open').addEventListener('click', () => { clearProject = state.selectedProjectId; document.querySelector('#clear-confirm').showModal(); });
document.querySelector('#clear-cancel').addEventListener('click', () => document.querySelector('#clear-confirm').close());
document.querySelector('#clear-confirmed').addEventListener('click', async () => {
  if (await act({ type: 'clearHistory', projectId: clearProject, confirmed: true })) document.querySelector('#clear-confirm').close();
});
document.querySelector('#permission-notice').addEventListener('click', () => selectEmployee('leader'));
api.subscribe(render);
api.getState().then(render).catch(() => { error.textContent = '저장한 대화를 불러오지 못했습니다.'; });

document.querySelector('#policy-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const policy = {}, confirmed = {};
  for (const key of ['paid', 'services', 'secrets']) {
    policy[key] = form.elements[key].value.split('\n').map(s => s.trim()).filter(Boolean);
    confirmed[key] = form.elements[`${key}-confirmed`].checked;
  }
  await act({ type: 'confirmPolicy', projectId: state.selectedProjectId, policy, confirmed });
});

document.querySelector('#settings-open').addEventListener('click', () => {
  document.querySelector('#employee-limit').value = String(state.employeeLimit ?? 3);
  document.querySelector('#settings').showModal();
});
document.querySelector('#settings-close').addEventListener('click', () => document.querySelector('#settings').close());
document.querySelector('#notification-test').addEventListener('click', async () => {
  const status = document.querySelector('#notification-status');
  try { await api.testNotification(); status.textContent = '시험 알림을 요청했습니다. 보이지 않으면 Mac 알림 설정을 확인해 주세요.'; }
  catch { status.textContent = '시험 알림을 요청하지 못했습니다.'; }
});
document.querySelector('#notification-settings').addEventListener('click', async () => {
  try { await api.openNotificationSettings(); }
  catch { document.querySelector('#notification-status').textContent = 'Mac 시스템 설정에서 알림을 열어 주세요.'; }
});
document.querySelector('#settings-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (await act({ type: 'setEmployeeLimit', limit: Number(document.querySelector('#employee-limit').value) })) document.querySelector('#settings').close();
});
document.querySelector('#rename-open').addEventListener('click', () => {
  renameProject = state.selectedProjectId; renameEmployee = selectedEmployee;
  document.querySelector('#employee-name').value = staffName(renameEmployee, state.projects.find(p => p.id === renameProject));
  document.querySelector('#rename-error').textContent = '';
  document.querySelector('#rename').showModal();
});
document.querySelector('#rename-close').addEventListener('click', () => document.querySelector('#rename').close());
document.querySelector('#rename-form').addEventListener('submit', async event => {
  event.preventDefault();
  const name = document.querySelector('#employee-name').value.trim();
  if (!name || [...name].length > 12) { document.querySelector('#rename-error').textContent = '직원 이름은 1~12자로 적어 주세요.'; return; }
  if (await act({ type: 'renameEmployee', projectId: renameProject, employee: renameEmployee, name })) document.querySelector('#rename').close();
});
document.querySelector('#remove-project').addEventListener('click', () => { removeProject = state.selectedProjectId; document.querySelector('#remove-confirm').showModal(); });
document.querySelector('#remove-cancel').addEventListener('click', () => document.querySelector('#remove-confirm').close());
document.querySelector('#remove-confirmed').addEventListener('click', async () => {
  if (await act({ type: 'removeProject', projectId: removeProject })) document.querySelector('#remove-confirm').close();
});

let modelProject, modelEmployee;
function modelFields() {
  const engine = document.querySelector('#employee-engine');
  const blocked = !['researcher', 'reviewer'].includes(modelEmployee);
  engine.querySelector('[value="codex"]').disabled = blocked;
  document.querySelector('#engine-reason').textContent = modelEmployee === 'leader' ? '팀장은 Claude만 씁니다.' : blocked ? codexBlocked : '조사와 검토는 어느 도구로도 읽기만 합니다.';
  document.querySelector('#employee-model').disabled = engine.value === 'codex';
  document.querySelector('#model-description').textContent = engine.value === 'codex' ? 'Codex는 사용자의 기본 모델을 씁니다.' : `좋은 모델: ${models.good} · 가벼운 모델: ${models.light}. 기본값을 고르면 팀장 판단보다 먼저 씁니다.`;
}
document.querySelector('#model-open').addEventListener('click', () => {
  modelProject = state.selectedProjectId; modelEmployee = selectedEmployee;
  const project = state.projects.find(p => p.id === modelProject), setting = project.employeeSettings?.[modelEmployee];
  document.querySelector('#model-title').textContent = `${staffName(modelEmployee, project)} · 모델과 실행 도구`;
  document.querySelector('#employee-engine').value = setting?.engine ?? defaultEngine(modelEmployee);
  document.querySelector('#employee-model').value = setting?.model ?? '';
  modelFields(); document.querySelector('#employee-settings').showModal();
});
document.querySelector('#employee-engine').addEventListener('change', modelFields);
document.querySelector('#model-close').addEventListener('click', () => document.querySelector('#employee-settings').close());
document.querySelector('#model-form').addEventListener('submit', async event => {
  event.preventDefault();
  const engine = document.querySelector('#employee-engine').value, model = document.querySelector('#employee-model').value;
  if (await act({ type: 'setEmployee', projectId: modelProject, employee: modelEmployee, engine, ...(engine === 'claude' && model ? { model } : {}) })) document.querySelector('#employee-settings').close();
});
function renderUsage(project) {
  const container = document.querySelector('#usage'); container.replaceChildren();
  const totals = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
  const count = value => value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(value);
  const format = tokens => tokens.input + tokens.output + tokens.cacheRead + tokens.cacheCreation ? `읽음 ${count(tokens.input + tokens.cacheRead + tokens.cacheCreation)} · 씀 ${count(tokens.output)} 토큰` : '아직 쓰지 않음';
  for (const employee of staff) {
    const tokens = project?.usage?.[employee.id] ?? { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
    for (const key of Object.keys(totals)) totals[key] += tokens[key];
    container.append(element('p', `${staffName(employee.id, project)}: ${format(tokens)}`));
  }
  container.prepend(element('p', `팀 합계: ${format(totals)}`));
  const limitNames = { five_hour: '5시간 한도', seven_day: '주간 한도', seven_day_opus: '주간 한도(좋은 모델)', primary: '짧은 한도', secondary: '긴 한도', 'codex primary': '짧은 한도', 'codex secondary': '긴 한도' };
  const statusNames = { allowed: '사용 가능', allowed_warning: '한도 가까움', rejected: '한도 도달' };
  for (const engine of ['claude', 'codex']) {
    const limits = Object.entries(project?.limits?.[engine] ?? {});
    container.append(element('p', `${engine === 'claude' ? 'Claude' : 'Codex'} 한도: ${limits.length ? limits.map(([key, value]) => `${limitNames[key] ?? key} ${statusNames[value.status] ?? value.status ?? ''}${value.usedPercent !== undefined ? ` 사용 ${value.usedPercent}%` : ''}${value.windowMinutes !== undefined ? ` (${value.windowMinutes >= 1440 ? `${Math.round(value.windowMinutes / 1440)}일` : `${Math.round(value.windowMinutes / 60)}시간`} 기준)` : ''}${value.resetsAt !== undefined ? ` · 갱신 ${new Date(value.resetsAt * 1000).toLocaleString('ko-KR')}` : ''}`).join(' · ') : '알 수 없음'}`));
  }
}
