import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideTool, isSecret, inspectTool, secretExclusion } from '../dist/runner/guard.js';

test('순수 판정: 프로젝트 밖·경로 접두사·바로 가기·다른 도구·Glob 절대 경로와 ..', () => {
  const root = '/project';
  const check = (tool, input, requested = '/project/a.ts', real = requested) => decideTool(tool, input, { root, requested, real }).allowed;
  assert.equal(check('Read', {}), true);
  assert.equal(check('Read', {}, '/other/a.ts'), false);
  assert.equal(check('Read', {}, '/project-other/a.ts'), false);
  assert.equal(check('Read', {}, '/project/link/a.ts', '/other/a.ts'), false);
  assert.equal(check('Read', {}, '/project/a.ts', null), false);
  for (const tool of ['Bash', 'Edit', 'Write', 'Agent', 'mcp__anything']) assert.equal(check(tool, {}), false);
  for (const pattern of ['/etc/*', '../*', 'src/../*', '**/..hidden']) assert.equal(check('Glob', { pattern }), false);
  assert.equal(check('Glob', { pattern: '**/*.ts' }), true);
});
test('모든 비밀값 이름은 대소문자와 상관없이 막고 예시 파일은 허용', () => {
  const secrets = ['.env', '.ENV.local', 'private.pem', 'x.KEY', 'x.p12', 'x.PFX', 'id_rsa', 'id_rsa.pub', 'ID_ED25519_work', 'credentials.JSON', '.NPMRC', '.netrc'];
  for (const name of secrets) {
    assert.equal(isSecret(name), true, name);
    assert.equal(decideTool('Read', {}, { root: '/p', requested: `/p/${name}`, real: `/p/${name}` }).allowed, false, name);
  }
  for (const name of ['.env.example', '.ENV.SAMPLE', '.env.template', 'index.ts', 'key.txt']) {
    assert.equal(isSecret(name), false, name);
    assert.equal(decideTool('Read', {}, { root: '/p', requested: `/p/${name}`, real: `/p/${name}` }).allowed, true, name);
  }
  assert.equal(decideTool('Read', {}, { root: '/p', requested: '/p/plain', real: '/p/.env' }).allowed, false);
  assert.equal(decideTool('Read', {}, { root: '/p', requested: '/p/.env/child', real: '/p/.env/child' }).allowed, false);
});
test('실제 바로 가기 차단과 폴더 Grep의 비밀값 제외', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'space-guard-'))); t.after(() => rmSync(root, { recursive: true, force: true }));
  const own = join(root, 'own'); const other = join(root, 'other'); mkdirSync(own); mkdirSync(other);
  mkdirSync(join(own, 'nested'));
  for (const name of ['.ENV.local', '.env.example', 'normal.ts', 'nested/token.KEY']) writeFileSync(join(own, name), 'fake');
  writeFileSync(join(other, 'outside'), 'outside');
  symlinkSync(other, join(own, 'link')); symlinkSync(join(own, '.ENV.local'), join(own, 'alias'));
  assert.equal(inspectTool(own, 'Read', { file_path: 'link/outside' }).decision.allowed, false);
  assert.equal(inspectTool(own, 'Read', { file_path: 'alias' }).decision.allowed, false);
  assert.equal(inspectTool(own, 'Read', { file_path: '.env.example' }).decision.allowed, true);
  assert.equal(inspectTool(own, 'Grep', { path: own, pattern: 'fake' }).decision.allowed, true);
  // 비밀값 제외가 마지막에 와야 사용자의 조건을 이긴다. 큰 프로젝트에서도 길이가 늘지 않는다.
  const glob = inspectTool(own, 'Grep', { path: own, pattern: 'fake', glob: '*.ts' }).updatedInput.glob;
  assert.equal(glob, `*.ts ${secretExclusion}`);
  assert.equal(inspectTool(own, 'Grep', { path: own, pattern: 'fake' }).updatedInput.glob, secretExclusion);
  assert.equal(inspectTool(own, 'Grep', { path: join(own, '.ENV.local'), pattern: 'fake' }).decision.allowed, false);
});

test('앱이 만든 도구는 맡은 직원만 묻지 않고 쓴다', () => {
  const allowed = (tool, role) => inspectTool('/tmp', `mcp__office__${tool}`, {}, role).decision.allowed;
  for (const tool of ['plan', 'question']) { assert.equal(allowed(tool, 'leader'), true); assert.equal(allowed(tool, 'developer'), false); }
  for (const role of ['leader', 'developer', 'tester']) assert.equal(allowed('report', role), true);
  for (const role of ['researcher', 'reviewer']) assert.equal(allowed('report', role), false);
});
