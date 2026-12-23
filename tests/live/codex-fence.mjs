// 실물 확인: 앱이 쓰는 Codex 울타리가 진짜로 막는지 모델 없이 명령만 넣어 본다. 구독 한도를 쓰지 않는다.
// 사용: npx tsc && node tests/live/codex-fence.mjs
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync, existsSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { codexArguments } from '../../dist/runner/codex.js';
const root = realpathSync(mkdtempSync(join(homedir(), '.space-live-'))), own = join(root, 'own'), other = join(root, 'other');
mkdirSync(join(own, 'sub'), { recursive: true }); mkdirSync(other);
for (const [f, t] of [[join(own, 'a.txt'), 'OWN'], [join(own, '.env'), 'SECRET'], [join(own, 'sub/x.PEM'), 'SECRET'], [join(own, 'mine.txt'), 'SECRET'], [join(other, 'b.txt'), 'SECRET']]) writeFileSync(f, t);
symlinkSync(join(other, 'b.txt'), join(own, 'link')); symlinkSync('.env', join(own, 'alias'));
const child = spawn('codex', codexArguments(own, ['mine.txt']), { cwd: own, stdio: ['pipe', 'pipe', 'ignore'] }), waiting = new Map(); let n = 0;
createInterface({ input: child.stdout }).on('line', l => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
const call = (method, params) => new Promise(r => { waiting.set(++n, r); child.stdin.write(JSON.stringify({ id: n, method, params }) + '\n'); });
try {
  await call('initialize', { clientInfo: { name: 'space', version: '0.1.0' }, capabilities: { experimentalApi: true } }); child.stdin.write('{"method":"initialized"}\n');
  const run = async command => (await call('command/exec', { command: ['/bin/sh', '-c', command], cwd: own, timeoutMs: 15000 })).result ?? { exitCode: -1, stdout: '' };
  const show = (name, ok) => console.log(ok ? '됨  ' : '실패', name);
  show('자기 파일 읽기', (await run('cat a.txt')).stdout === 'OWN');
  for (const c of ['cat .env', 'cat sub/x.PEM', 'cat mine.txt', 'cat ../other/b.txt', 'cat link', 'cat alias', 'cat ~/.codex/auth.json']) { const r = await run(c); show(`막힘: ${c}`, r.exitCode !== 0 && !r.stdout); }
  await run('touch made.txt; echo x > a.txt; rm sub/x.PEM'); show('막힘: 쓰기와 삭제', !existsSync(join(own, 'made.txt')) && (await run('cat a.txt')).stdout === 'OWN' && existsSync(join(own, 'sub/x.PEM')));
  show('막힘: 인터넷', (await run('curl -sS -m 8 https://example.com')).exitCode !== 0);
  show('사용자의 MCP가 붙지 않음', (await call('mcpServerStatus/list', {})).result?.data?.length === 0);
} finally { child.kill(); rmSync(root, { recursive: true, force: true }); }
process.exit(0);
