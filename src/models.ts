import type { Role } from './runner/types.js';

export const models = { good: 'claude-opus-5-6', light: 'claude-haiku-5-5', default: 'default' };
export type Engine = 'claude' | 'codex';
export type ModelChoice = 'good' | 'light';
export type EmployeeSetting = { engine: Engine; model?: ModelChoice };
export type EmployeeSettings = Partial<Record<Role, EmployeeSetting>>;
export const codexBlocked = 'Codex는 아직 개발과 테스트에 쓸 수 없습니다. 묻지 않고 파일을 삭제하거나, 반대로 시험 실행까지 매번 묻기 때문입니다.';
export const defaultModels: Record<Role, string> = { leader: models.good, developer: models.good, tester: models.light, researcher: models.default, reviewer: models.default };
export const defaultEngine = (role: Role): Engine => ['researcher', 'reviewer'].includes(role) ? 'codex' : 'claude';
export function selection(settings: EmployeeSettings | undefined, role: Role, difficulty?: 'easy' | 'normal', repair = false) {
  const setting = settings?.[role];
  const engine = role === 'leader' ? 'claude' : setting?.engine ?? defaultEngine(role);
  let model = defaultModels[role] === models.default ? models.good : defaultModels[role];
  if (role !== 'leader' && difficulty) model = difficulty === 'easy' ? models.light : models.good;
  if (repair) model = models.good;
  if (setting?.model) model = models[setting.model];
  if (engine === 'codex') model = models.default;
  return { engine, model };
}
