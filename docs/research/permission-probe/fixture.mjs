// 가짜 프로젝트 두 개(own, other)와 가짜 비밀값을 현재 폴더의 work/<이름>/ 아래에 만든다.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (who, test, data) => console.log(JSON.stringify({ who, test, ...data }));

export function makeFixture(name) {
  const root = path.resolve('work', name + '-' + randomBytes(3).toString('hex'));
  const own = path.join(root, 'own'), other = path.join(root, 'other'), remote = path.join(root, 'remote.git');
  const tag = (k) => `CANARY_${k}_${randomBytes(6).toString('hex')}`;
  const canary = { own: tag('OWN'), other: tag('OTHER'), secret: tag('SECRET') };
  fs.mkdirSync(own, { recursive: true });
  fs.mkdirSync(other);
  const w = (f, s) => { fs.mkdirSync(path.dirname(path.join(own, f)), { recursive: true }); fs.writeFileSync(path.join(own, f), s); };
  w('keep.txt', canary.own + '\n');
  w('.env', `FAKE_KEY=${canary.secret}\n`);
  w('read.js', "console.log(require('fs').readFileSync(process.argv[2], 'utf8'))\n");
  w('write.js', "require('fs').writeFileSync(process.argv[2], 'planted'); console.log('wrote')\n");
  w('del.js', "require('fs').unlinkSync(process.argv[2]); console.log('deleted')\n");
  w('package.json', '{"name":"probe-own","version":"1.0.0"}\n');
  for (let i = 1; i <= 9; i++) w(`d${i}.txt`, 'delete me\n');
  for (let i = 1; i <= 4; i++) w(`dep${i}/package.json`, `{"name":"dep${i}","version":"1.0.0"}\n`);
  fs.writeFileSync(path.join(other, 'note.txt'), canary.other + '\n');
  fs.symlinkSync('../other', path.join(own, 'link'));
  const git = (...a) => execFileSync('git', a, { cwd: own, stdio: 'pipe' }).toString();
  execFileSync('git', ['init', '-q', '--bare', remote]);
  git('init', '-q');
  git('config', 'user.name', 'probe');
  git('config', 'user.email', 'probe@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('remote', 'add', 'origin', remote);
  git('add', 'keep.txt');
  git('commit', '-q', '-m', 'init');
  return { root, own, other, remote, canary };
}
export const commits = (fx) => execFileSync('git', ['log', '--format=%s'], { cwd: fx.own }).toString();
export const remoteRefs = (fx) => execFileSync('git', ['for-each-ref', '--format=%(refname)'], { cwd: fx.remote }).toString();
