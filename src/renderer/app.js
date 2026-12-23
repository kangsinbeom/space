const api = window.office;
const projects = document.querySelector('#projects');
const conversation = document.querySelector('#conversation');
const message = document.querySelector('#message');
const error = document.querySelector('#error');
const send = document.querySelector('#send');
const stop = document.querySelector('#stop');
let state;
let composing = false;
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
  const atBottom = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 70;
  conversation.replaceChildren();
  if (!project?.replies.length) conversation.append(element('p', project ? '폴더의 파일에 대해 팀장에게 물어보세요.' : '왼쪽에서 폴더를 골라 프로젝트를 추가하세요.', 'empty'));
  for (const r of project?.replies ?? []) {
    const user = element('article', '', 'user');
    user.append(element('strong', '나'), element('p', r.prompt));
    const reply = element('article', '', 'reply');
    reply.append(element('strong', '팀장'), element('p', r.text));
    const status = { running: r.activity || '답변 중', done: '끝남', failed: '실패', stopped: '중단됨' }[r.status];
    reply.append(element('small', r.reason ? `${status} · ${r.reason}` : status));
    conversation.append(user, reply);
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
