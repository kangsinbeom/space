import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const development = prompt => [{ employee: 'developer', title: '개발 작업', prompt, modifiesCode: true }];
export async function waitFor(check) {
  const deadline = performance.now() + 30000;
  while (performance.now() < deadline) { if (await check()) return; await new Promise(resolve => setImmediate(resolve)); }
  assert.fail('작업 상태 변경을 기다림');
}
// 기존 허락·되돌리기 시험도 계획 → 개발 → 테스트 → 팀장 보고 경로로 실행한다.
export function startDevelopment(brain, fake, leader, prompt) {
  const answer = leader.input.plan(development(prompt));
  if (!answer.startsWith('계획을 받았습니다.')) return Promise.resolve(answer);
  const firstIndex = fake.calls.length;
  const project = () => brain.getState().projects.find(p => p.path === leader.input.projectPath);
  const reply = project().replies.at(-1);
  leader.emit({ type: 'done' });
  return (async () => {
    await waitFor(() => project().replies.at(-1).status !== 'running' || fake.calls.slice(firstIndex).some(c => c.input.role === 'tester' || c.input.role === 'leader'));
    const test = fake.calls.slice(firstIndex).find(c => c.input.role === 'tester');
    if (test) {
      await test.use('Bash', { command: 'node --test' });
      test.input.report({ passed: true, summary: '시험 완료', problems: [] }); test.emit({ type: 'done' });
    }
    await waitFor(() => project().replies.at(-1).status !== 'running' || fake.calls.slice(firstIndex).some(c => c.input.role === 'leader'));
    const current = project().replies.find(r => r.id === reply.id);
    if (current.status === 'stopped') await waitIdle(brain, project().id);
    return current.status === 'stopped' ? '사용자가 중단했습니다.' : current.tasks.map(t => t.report?.summary ?? '').join('\n') + (current.flowNotice ?? '');
  })();
}
export function finishDevelopment(call, summary = '개발 완료') {
  call.input.report({ passed: true, summary, problems: [] }); call.emit({ type: 'done' });
}
export async function waitSaved(dataDir, project) {
  await waitFor(async () => {
    for (const r of project().replies) for (const saved of r.snapshots ?? []) {
      try {
        const record = JSON.parse(await readFile(join(dataDir, 'snapshots', saved.id, 'snapshot.json'), 'utf8'));
        if (!record.after) return false;
      } catch (e) { if (!['ENOENT', 'ENOTDIR'].includes(e.code)) throw e; }
    }
    return true;
  });
}

export async function waitIdle(brain, projectId) {
  await waitFor(() => brain.act({ type: 'say', projectId, text: '' }).reason === '보낼 말을 적어 주세요.');
}
