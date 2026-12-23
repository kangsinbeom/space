import { isAbsolute, relative, resolve, sep } from 'node:path';
import { realpathSync, statSync } from 'node:fs';

// 비밀값 이름은 이 목록에서만 정한다. 예시 파일 예외도 여기서 적용한다.
export const secretNames = ['.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', 'id_rsa*', 'id_ed25519*', 'credentials.json', '.npmrc', '.netrc'];
const examples = ['.env.example', '.env.sample', '.env.template'];
export function isSecret(name: string): boolean {
  name = name.toLowerCase();
  if (examples.includes(name)) return false;
  return secretNames.some(pattern => new RegExp('^' + pattern.split('*').map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(name));
}
const inside = (root: string, target: string) => {
  const rel = relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};
const secretPath = (path: string) => path.split(sep).some(isSecret);
export type Facts = { root: string; requested: string; real: string | null };
export type Decision = { allowed: boolean; reason: string };
// 파일 시스템을 읽지 않는 판정. 실제 경로 확인은 호출자가 먼저 한다.
export function decideTool(tool: string, input: Record<string, unknown>, facts: Facts): Decision {
  if (!['Read', 'Grep', 'Glob'].includes(tool)) return { allowed: false, reason: '파일을 읽고 찾는 도구만 쓸 수 있습니다.' };
  if (tool === 'Glob' && (typeof input.pattern !== 'string' || isAbsolute(input.pattern) || input.pattern.includes('..')))
    return { allowed: false, reason: 'Glob은 프로젝트 안의 상대 경로만 쓸 수 있습니다.' };
  if (!facts.real || !inside(facts.root, facts.real) || !inside(facts.root, facts.requested))
    return { allowed: false, reason: '프로젝트 밖이거나 확인할 수 없는 경로입니다.' };
  if (secretPath(relative(facts.root, facts.requested)) || secretPath(relative(facts.root, facts.real)))
    return { allowed: false, reason: '비밀값 파일은 읽을 수 없습니다.' };
  return { allowed: true, reason: '프로젝트 파일 읽기' };
}

// 폴더 Grep에서 비밀값을 빼는 rg glob. 이름 목록에서 만들므로 프로젝트가 커도 짧고, 대소문자를 가리지 않는다.
// rg는 심볼릭 링크를 따라가지 않는다. 폴더 검색에서는 .env.example 같은 예시 파일도 함께 빠진다(직접 읽기는 된다).
const anyCase = (name: string) => name.replace(/[a-z]/g, c => `[${c}${c.toUpperCase()}]`);
export const secretExclusion = `!**/{${secretNames.map(anyCase).join(',')}}`;
export function inspectTool(root: string, tool: string, input: Record<string, unknown>) {
  const raw = input.file_path ?? input.path ?? root;
  if (typeof raw !== 'string') return { decision: { allowed: false, reason: '파일 경로를 확인할 수 없습니다.' } };
  const requested = resolve(root, raw);
  let real: string | null = null;
  try { real = realpathSync(requested); } catch { /* 확인할 수 없으면 거절 */ }
  const decision = decideTool(tool, input, { root, requested, real });
  if (!decision.allowed || tool !== 'Grep' || !real) return { decision };
  try { if (!statSync(real).isDirectory()) return { decision }; }
  catch { return { decision: { allowed: false, reason: '검색할 곳을 확인할 수 없습니다.' } }; }
  // rg는 뒤에 온 glob을 우선하므로 비밀값 제외를 마지막에 둔다.
  const glob = [input.glob, secretExclusion].filter(Boolean).join(' ');
  return { decision, updatedInput: { ...input, path: real, glob } };
}
