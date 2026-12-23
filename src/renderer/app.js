const api = window.office;
const projects = document.querySelector('#projects');
const conversation = document.querySelector('#conversation');
const message = document.querySelector('#message');
const error = document.querySelector('#error');
const send = document.querySelector('#send');
const stop = document.querySelector('#stop');
let state;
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
  const previous = state?.selectedProjectId;
  if (previous !== next.selectedProjectId) {
    if (previous) drafts.set(previous, message.value);
    message.value = drafts.get(next.selectedProjectId) ?? '';
  }
  state = next;
  projects.replaceChildren();
  for (const p of state.projects) {
    const button = element('button', p.name + (p.replies.some(r => r.status === 'running') ? ' · 답변 중' : ''));
    button.title = p.path;
    button.setAttribute('aria-current', String(p.id === state.selectedProjectId));
    button.addEventListener('click', () => act({ type: 'selectProject', projectId: p.id }));
    projects.append(button);
  }
  const project = state.projects.find(p => p.id === state.selectedProjectId);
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
  if (!project?.replies.length) conversation.append(element('p', project ? '폴더의 파일에 대해 팀장에게 물어보세요.' : '왼쪽에서 폴더를 골라 프로젝트를 추가하세요.', 'empty'));
  for (const r of project?.replies ?? []) {
    const user = element('article', '', 'user');
    user.append(element('strong', '나'), element('p', r.prompt));
    const reply = element('article', '', 'reply');
    reply.append(element('strong', '팀장'), element('p', r.text));
    for (const [index, task] of (r.tasks ?? []).entries()) {
      const names = { leader: '팀장', researcher: '조사', developer: '개발', tester: '테스트', reviewer: '검토' };
      const statuses = { idle: '대기', running: '작업 중', queued: '차례 기다림', waiting: '허락 기다림', done: '완료', failed: '실패' };
      reply.append(element('p', `${index + 1}. ${task.title} · ${names[task.employee]} · ${task.model} · ${statuses[task.status]}`));
      if (task.report) reply.append(element('p', `${task.report.passed ? '통과' : '실패'} · ${task.report.summary}${task.report.problems.length ? '\n' + task.report.problems.join('\n') : ''}`));
    }
    if (r.flowNotice) reply.append(element('p', r.flowNotice));
    const status = { running: r.activity || '답변 중', done: '끝남', failed: '실패', stopped: '중단됨' }[r.status];
    reply.append(element('small', r.reason ? `${status} · ${r.reason}` : status));
    for (const saved of r.snapshots ?? []) {
      if (r.status === 'running') continue;
      const button = element('button', saved.undo ? '되돌린 것을 다시 되돌리기' : '작업 전으로 되돌리기');
      button.disabled = project.replies.some(r => r.status === 'running') || Object.values(project.employees ?? {}).some(employee => ['running', 'waiting'].includes(employee.status));
      button.addEventListener('click', () => act({ type: 'previewRestore', projectId: project.id, snapshotId: saved.id }));
      reply.append(button);
    }
    if (r.snapshots?.length) reply.append(element('p', `저장·복구 제외: .git, 비밀값 파일, node_modules, .venv${r.snapshotExcluded?.length ? '\n' + r.snapshotExcluded.join(', ') : ''}. 제외한 파일은 되돌릴 수 없습니다.`));
    conversation.append(user, reply);
  }
  for (const request of project?.permissions ?? []) {
    const card = element('article', '', 'permission');
    card.append(element('strong', `${request.employee} · ${request.tool} 허락 요청`), element('p', request.reason), element('pre', request.command), element('small', `요청: ${request.requestedAt}`));
    if (typeof request.input.description === 'string') card.append(element('p', request.input.description));
    if (request.answer === 'pending') {
      for (const [label, allow] of [['허락', true], ['거절', false]]) {
        const button = element('button', label);
        button.addEventListener('click', () => act({ type: 'answerPermission', projectId: project.id, requestId: request.id, allow }));
        card.append(button);
      }
    } else card.append(element('p', `${{ allow: '허락함', deny: '거절함', invalid: '무효 · 실행하지 않음' }[request.answer]} · ${request.answeredAt}`));
    conversation.append(card);
  }
  if (project?.snapshotNotice) conversation.append(element('p', project.snapshotNotice));
  if (project?.restorePreview) {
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
  for (const [role, employee] of Object.entries(project?.employees ?? {})) {
    conversation.append(element('p', `${{ leader: '팀장', researcher: '조사', developer: '개발', tester: '테스트', reviewer: '검토' }[role]} · ${{ idle: '대기', running: '작업 중', queued: '차례 기다림', waiting: '허락 기다림', done: '완료', failed: '실패' }[employee.status]}`));
  }
  const running = !!project?.replies.some(r => r.status === 'running');
  message.disabled = !project || running; send.disabled = !project || running;
  stop.hidden = !running; send.hidden = running;
  if (atBottom || previous !== state.selectedProjectId) conversation.scrollTop = conversation.scrollHeight;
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
  if (sending || composing || send.disabled) return;
  const projectId = state.selectedProjectId;
  sending = true;
  const accepted = await act({ type: 'say', projectId, text: message.value });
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
stop.addEventListener('click', () => act({ type: 'stop', projectId: state.selectedProjectId }));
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
