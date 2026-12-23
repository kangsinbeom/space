export const staff = [
  { id: 'leader', name: '밤비', role: '팀장', animal: 'deer', desk: [232, 76] },
  { id: 'researcher', name: '부엉', role: '조사', animal: 'owl', desk: [60, 76], rest: [344, 74] },
  { id: 'developer', name: '토리', role: '개발', animal: 'squirrel', desk: [60, 158], rest: [384, 74] },
  { id: 'tester', name: '깡총', role: '테스트', animal: 'rabbit', desk: [146, 158], rest: [318, 112] },
  { id: 'reviewer', name: '나비', role: '검토', animal: 'cat', desk: [232, 158], rest: [412, 112] },
];
export const statuses = {
  idle: { label: '대기', symbol: '–', color: '#625a50' },
  running: { label: '작업 중', symbol: '●', color: '#175f91' },
  queued: { label: '차례 기다림', symbol: '‖', color: '#65449b' },
  waiting: { label: '허락 기다림', symbol: '!', color: '#805300' },
  done: { label: '완료', symbol: '✓', color: '#2c6c36' },
  failed: { label: '실패', symbol: '×', color: '#a53026' },
  stopped: { label: '중단됨', symbol: '■', color: '#4b4b55' },
};
export const room = { width: 440, height: 210 };
// 발이 다니는 바닥의 경계. 그림과 길 찾기가 같은 가구 위치를 쓴다.
export const plants = [[17, 60], [277, 48], [306, 60], [425, 56], [17, 186], [424, 190], [104, 46]];
export const furniture = [
  ...staff.map(e => ({ kind: 'desk', x: e.desk[0] - 29, y: e.desk[1] - 3, w: 58, h: 18 })),
  { kind: 'wall', x: 288, y: 32, w: 10, h: 64 },
  { kind: 'wall', x: 288, y: 136, w: 10, h: 66 },
  { kind: 'sofa', x: 328, y: 50, w: 72, h: 19 },
  { kind: 'chair', x: 307, y: 89, w: 22, h: 18 },
  { kind: 'chair', x: 401, y: 89, w: 22, h: 18 },
  { kind: 'table', x: 346, y: 92, w: 38, h: 20 },
  ...plants.map(([x, y]) => ({ kind: 'plant', x: x - 6, y: y - 4, w: 12, h: 12 })),
  { kind: 'counter', x: 302, y: 141, w: 58, h: 35 },
  { kind: 'cooler', x: 376, y: 143, w: 12, h: 29 },
  { kind: 'fridge', x: 404, y: 146, w: 22, h: 34 },
];
// 직원은 책상 뒤에 앉는다. 걸어서 닿는 자리이고, 그림에서는 책상이 앞을 가린다.
export const seatOf = desk => [desk[0], desk[1] - 8];
export function walkable(x, y) {
  return x >= 16 && x <= 424 && y >= 42 && y <= 194 && !furniture.some(f => x > f.x - 6 && x < f.x + f.w + 6 && y > f.y - 4 && y < f.y + f.h + 4);
}
export function findPath(from, to) {
  const start = from.map(v => Math.round(v / 2) * 2), end = to.map(v => Math.round(v / 2) * 2);
  const key = p => p.join(',');
  if (key(start) === key(end)) return [];
  const queue = [start], parents = new Map([[key(start), null]]);
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i];
    if (key(p) === key(end)) {
      const path = []; let at = p;
      while (parents.get(key(at))) { path.push(at); at = parents.get(key(at)); }
      return path.reverse();
    }
    for (const [dx, dy] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) {
      const next = [p[0] + dx, p[1] + dy];
      if (walkable(...next) && !parents.has(key(next))) { parents.set(key(next), p); queue.push(next); }
    }
  }
  return [];
}
export function officeState(state, now = new Date()) {
  const project = state.projects.find(p => p.id === state.selectedProjectId);
  const latest = project?.replies.at(-1);
  const pending = (project?.permissions ?? []).filter(p => p.answer === 'pending');
  const employees = staff.map(e => {
    const tasks = (project?.replies ?? []).flatMap(r => r.tasks ?? []).filter(t => t.employee === e.id);
    const task = tasks.at(-1);
    let status = project?.employees?.[e.id]?.status ?? (e.id === 'leader' ? latest?.status : task?.status) ?? 'idle';
    if (latest?.status === 'stopped' && (e.id === 'leader' || (latest.tasks ?? []).some(t => t.employee === e.id && (!t.report || t.report.summary === '사용자가 중단했습니다.') && ['failed', 'queued', 'running', 'waiting'].includes(t.status)))) status = 'stopped';
    if (e.id === 'leader' && pending.length) status = 'waiting';
    const target = e.id === 'leader' && pending.length ? [146, 116] : e.id !== 'leader' && ['idle', 'queued'].includes(status) ? e.rest : seatOf(e.desk);
    return { ...e, name: project?.employeeNames?.[e.id] ?? e.name, status, ...statuses[status], target, task: e.id === 'leader' ? latest?.activity || '계획과 결과를 모읍니다.' : task?.title || '아직 맡은 작업이 없습니다.', text: e.id === 'leader' ? latest?.text ?? '' : task?.text ?? '', report: task?.report };
  });
  // shortcut: <사용자 미확인> 낮은 07시부터 18시 전까지, 나머지는 저녁 조명으로 보인다.
  return { project, employees, pending, light: now.getHours() >= 7 && now.getHours() < 18 ? 'day' : 'evening' };
}

export function floorStatus(project) {
  if (project.replies.some(r => r.recovery) || project.queueNotice || project.replies.some(r => r.question && !project.replies.some(answer => answer.answerTo === r.id))) return { label: '답 기다림', symbol: '?', color: '#805300' };
  if (project.permissions?.some(p => p.answer === 'pending')) return { label: '허락 기다림', symbol: '!', color: '#805300' };
  if (project.replies.some(r => r.status === 'running') || project.instructionQueue?.length) return { label: '일하는 중', symbol: '●', color: '#175f91' };
  const latest = project.replies.at(-1);
  // 도중에 실패해도 다시 고쳐 끝냈으면 완료다. 마지막 작업까지 실패했을 때만 실패로 본다.
  if (latest?.status === 'failed' || latest?.tasks?.at(-1)?.status === 'failed') return statuses.failed;
  if (latest?.status === 'done') return statuses.done;
  return { label: '쉬는 중', symbol: '–', color: '#625a50' };
}
