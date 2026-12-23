import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { Role } from './types.js';
import { lstatSync, realpathSync, statSync } from 'node:fs';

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
export type Facts = { root: string; requested: string; real: string | null; role?: Role; policy?: import('./types.js').Policy };
export type Decision = { allowed: boolean; reason: string; mode?: 'allow' | 'ask' | 'deny' };
const decision = (mode: 'allow' | 'ask' | 'deny', reason: string): Decision => ({ allowed: mode === 'allow', mode, reason });
const matches = (value: string, pattern: string) => new RegExp('^' + pattern.split('*').map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i').test(value);
const listedSecret = (root: string, target: string, secrets: string[]) => secrets.some(p => matches(relative(root, target), p) || target.split(sep).some(part => matches(part, p)) || inside(resolve(root, p), target));
// 앱이 대신 실행하는 푸시의 꼴. 강제 푸시(+)와 가지 삭제(:)는 들어올 수 없다.
export const pushForm = /^git push( --dry-run)? ([A-Za-z0-9_][\w.-]*) ([A-Za-z0-9_][\w./-]*)$/;
// 파일 시스템을 읽지 않는 판정. 실제 경로 확인은 호출자가 먼저 한다.
export function decideTool(tool: string, input: Record<string, unknown>, facts: Facts): Decision {
  if (tool === 'mcp__office__plan' && (facts.role ?? 'leader') === 'leader') return decision('allow', '계획 넘기기');
  if (tool === 'mcp__office__question' && (facts.role ?? 'leader') === 'leader') return decision('allow', '사용자에게 되묻기');
  if (tool === 'mcp__office__report' && ['leader', 'developer', 'tester', 'researcher', 'reviewer'].includes(facts.role ?? 'leader')) return decision('allow', '결과 보고하기');
  if (tool === 'SandboxNetworkAccess' && ['developer', 'tester'].includes(facts.role ?? '')) return decision('ask', `인터넷에 연결합니다: ${String(input.host ?? '알 수 없는 곳')}`);
  if (tool === 'mcp__office__push' && facts.role === 'developer') {
    if (typeof input.command !== 'string' || !pushForm.test(input.command)) return decision('deny', 'git push 원격 가지 꼴만 할 수 있습니다.');
    const result = decideCommand(input, facts);
    return result.mode === 'ask' ? decision('ask', '원격 저장소에 올립니다.') : result;
  }
  if (tool === 'Bash' && ['developer', 'tester'].includes(facts.role ?? '')) return decideCommand(input, facts);
  if (!['Read', 'Grep', 'Glob', ...(facts.role === 'developer' ? ['Edit', 'Write'] : [])].includes(tool)) return { allowed: false, reason: '파일을 읽고 찾는 도구만 쓸 수 있습니다.' };
  if (tool === 'Glob' && (typeof input.pattern !== 'string' || isAbsolute(input.pattern) || input.pattern.includes('..')))
    return { allowed: false, reason: 'Glob은 프로젝트 안의 상대 경로만 쓸 수 있습니다.' };
  if (tool === 'Glob' && typeof input.pattern === 'string' && (secretPath(input.pattern) || listedSecret(facts.root, resolve(facts.requested, input.pattern), facts.policy?.secrets ?? [])))
    return decision('deny', '비밀값 파일은 찾을 수 없습니다.');
  if (!facts.real || !inside(facts.root, facts.real) || !inside(facts.root, facts.requested))
    return { allowed: false, reason: '프로젝트 밖이거나 확인할 수 없는 경로입니다.' };
  if (secretPath(relative(facts.root, facts.requested)) || secretPath(relative(facts.root, facts.real)) || [facts.requested, facts.real].some(p => listedSecret(facts.root, p, facts.policy?.secrets ?? [])))
    return { allowed: false, reason: '비밀값 파일은 읽을 수 없습니다.' };
  // Git 설정과 훅을 고치면 울타리 밖에서 도는 푸시가 다른 프로그램을 부를 수 있다.
  if (['Edit', 'Write'].includes(tool) && [facts.requested, facts.real].some(p => relative(facts.root, p).split(sep).some(part => part.toLowerCase() === '.git'))) return decision('deny', 'Git 내부 파일은 고칠 수 없습니다.');
  return { allowed: true, reason: '프로젝트 파일 읽기' };
}

// 폴더 Grep에서 비밀값을 빼는 rg glob. 이름 목록에서 만들므로 프로젝트가 커도 짧고, 대소문자를 가리지 않는다.
// rg는 심볼릭 링크를 따라가지 않는다. 폴더 검색에서는 .env.example 같은 예시 파일도 함께 빠진다(직접 읽기는 된다).
const anyCase = (name: string) => name.replace(/[a-z]/g, c => `[${c}${c.toUpperCase()}]`);
export const secretExclusion = `!**/{${secretNames.map(anyCase).join(',')}}`;
export function inspectTool(root: string, tool: string, input: Record<string, unknown>, role: Role = 'leader', policy?: import('./types.js').Policy) {
  if (policy) policy = { ...policy, secrets: [...policy.secrets, ...policy.secrets.flatMap(p => {
    try { return [relative(root, realpathSync(resolve(root, p)))]; } catch { return []; }
  })] };
  if (['Bash', 'SandboxNetworkAccess', 'mcp__office__plan', 'mcp__office__question', 'mcp__office__report', 'mcp__office__push'].includes(tool)) {
    const result = decideTool(tool, input, { root, requested: root, real: root, role, policy });
    // 직원이 적은 까닭을 앱의 판정과 함께 보여 준다.
    if (result.mode === 'ask' && typeof input.description === 'string' && input.description.trim()) result.reason = `${input.description.trim()} (${result.reason})`;
    return { decision: result };
  }
  const raw = ['Read', 'Edit', 'Write'].includes(tool) ? input.file_path : input.path ?? root;
  if (typeof raw !== 'string') return { decision: { allowed: false, reason: '파일 경로를 확인할 수 없습니다.' } };
  let requested = resolve(root, raw);
  if (tool === 'Glob' && typeof input.pattern === 'string') {
    const fixed = input.pattern.split(/[*?{\[]/, 1)[0];
    const prefix = fixed === input.pattern ? fixed : fixed.slice(0, fixed.lastIndexOf('/') + 1);
    requested = resolve(requested, prefix || '.');
  }
  let real: string | null = null;
  try {
    let parent = requested;
    while (true) {
      try { lstatSync(parent); break; } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(parent) === parent) throw e;
        parent = dirname(parent);
      }
    }
    real = resolve(realpathSync(parent), relative(parent, requested));
  } catch { /* 확인할 수 없으면 거절 */ }
  const decision = decideTool(tool, input, { root, requested, real, role, policy });
  if (!decision.allowed || tool !== 'Grep' || !real) return { decision };
  try { if (!statSync(real).isDirectory()) return { decision }; }
  catch { return { decision: { allowed: false, reason: '검색할 곳을 확인할 수 없습니다.' } }; }
  // rg는 뒤에 온 glob을 우선하므로 비밀값 제외를 마지막에 둔다.
  const glob = [input.glob, secretExclusion, ...(policy?.secrets ?? []).flatMap(p => {
    const local = relative(real!, resolve(root, p));
    return [`!**/${anyCase(p)}`, `!**/${anyCase(p)}/**`, `!${anyCase(local)}`, `!${anyCase(local)}/**`];
  })].filter(Boolean).join(' ');
  return { decision, updatedInput: { ...input, path: real, glob } };
}

// 셸을 실행하지 않고 검사하며 모르는 문법은 사람에게 묻는다.
function decideCommand(input: Record<string, unknown>, facts: Facts): Decision {
  if (input.dangerouslyDisableSandbox === true) return decision('deny', '샌드박스 밖에서는 실행할 수 없습니다.');
  // 화면 출력을 합치거나 버리는 표기와 끝난 번호($?)는 파일을 바꾸지 않으므로 판정에서 뺀다.
  const command = typeof input.command === 'string' ? input.command.replace(/\s2>(&1|\/dev\/null)(?=\s|$|[;|&)])/g, ' ').replace(/\$\?/g, '0') : input.command;
  if (typeof command !== 'string' || !command.trim()) return decision('ask', '명령을 판정할 수 없습니다.');
  const normalized = command.replace(/\\(.)/g, '$1');
  const plain = normalized.replace(/['"]/g, '').replace(/\s+/g, ' ');
  const words: string[] = normalized.match(/[^\s;&|()'"`]+/g) ?? [];
  const policy = facts.policy;
  // shortcut: <사용자 미확인> 돈·운영 목록은 명령 일부 또는 실행 파일 이름이 맞으면 적용한다.
  if ((policy?.paid ?? []).some(p => plain.includes(p.replace(/\s+/g, ' ')) || words.some(w => basename(w) === p))) return decision('deny', '돈이 오가는 실행은 금지입니다.');
  if (words.some(w => secretPath(w) || listedSecret(facts.root, resolve(facts.root, w), policy?.secrets ?? []))) return decision('deny', '비밀값 파일은 금지입니다.');
  if ((policy?.services ?? []).some(p => plain.includes(p.replace(/\s+/g, ' ')) || words.some(w => basename(w) === p))) return decision('ask', '운영 중인 프로그램을 조작합니다.');
  if (words.some(w => ['rm', 'rmdir', 'unlink', 'shred'].includes(basename(w))) || words.includes('-delete')) return decision('ask', '파일을 삭제합니다.');
  if (words.some(w => basename(w) === 'git') && words.some(w => ['commit', 'push', 'rm', 'clean', 'reset', 'checkout', 'restore'].includes(w))) return decision('ask', 'Git 변경을 실행합니다.');
  if (words.some(w => ['npm', 'pnpm', 'yarn', 'pip', 'pip3', 'brew', 'cargo'].includes(basename(w))) && words.some(w => ['install', 'i', 'ci', 'add', 'uninstall', 'remove'].includes(w))) return decision('ask', '패키지를 변경합니다.');
  if (/[$`<>\\\n{}]/.test(command)) return decision('ask', '치환이나 확장이 있는 명령을 확인해 주세요.');
  const tokens = command.match(/"[^"\n]*"|'[^'\n]*'|&&|\|\||[;|&]|[^\s;|&]+/g) ?? [];
  if (tokens.some(t => (t.startsWith('"') && !t.endsWith('"')) || (t.startsWith("'") && !t.endsWith("'")))) return decision('ask', '명령을 판정할 수 없습니다.');
  const parts: string[][] = [[]];
  for (const token of tokens) {
    if (['&&', '||', ';', '|', '&'].includes(token)) { parts.push([]); continue; }
    parts.at(-1)!.push(token.replace(/^(['"])(.*)\1$/, '$2'));
  }
  for (const part of parts) {
    const [exe, ...originalArgs] = part;
    const args = [...originalArgs];
    const name = basename(exe ?? '');
    if (part.some(arg => /['"]/.test(arg))) return decision('ask', '따옴표가 섞인 명령을 확인해 주세요.');
    if (name === 'git' && args[0] === '-C' && args.length > 2) args.splice(0, 2);
    if (['npm', 'pnpm'].includes(name) && args[0] === '--prefix' && args.length > 2) args.splice(0, 2);
    if (['bash', 'sh', 'zsh'].includes(name) && args[0] === '-c' && args.length === 2) {
      const nested = decideCommand({ command: args[1] }, facts);
      if (!nested.allowed) return nested;
    } else if (['cat', 'ls', 'pwd', 'head', 'tail', 'wc', 'echo', 'grep', 'rg', 'stat', 'file', 'diff', 'cd', 'cut', 'tr', 'mkdir', 'which', 'true'].includes(name)) {
      if (args.some(a => a === '--pre' || a.startsWith('--pre='))) return decision('ask', '다른 프로그램을 부르는 명령입니다.');
    } else if (name === 'find' && !args.some(a => ['-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf'].includes(a))) {
    } else if (name === 'git' && ['status', 'diff', 'log', 'show', 'ls-files'].includes(args[0])) {
      if (args.some(a => a.startsWith('--ext-diff') || a.startsWith('--textconv'))) return decision('ask', '다른 프로그램을 부르는 명령입니다.');
    } else if (['npm', 'pnpm', 'yarn'].includes(name) && (args[0] === 'test' || (args[0] === 'run' && ['test', 'typecheck', 'build'].includes(args[1])))) {
      // shortcut: <사용자 미확인> test, typecheck, build는 시험으로 취급한다.
    } else if (name === 'node' && args[0] === '--test') {
    } else if (name === 'pytest' || (['python', 'python3'].includes(name) && args[0] === '-m' && ['pytest', 'unittest'].includes(args[1]))) {
    } else return decision('ask', '모르는 명령이라 확인이 필요합니다.');
  }
  return decision('allow', '파일 읽기 또는 시험 실행입니다.');
}
