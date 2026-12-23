import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProcesses } from '../dist/runner/processes.js';

let canInspect = true;
try { execFileSync('/bin/ps', ['-p', String(process.pid), '-o', 'pid='], { stdio: 'pipe' }); }
catch { canInspect = false; }

test('중단과 앱 종료 때 다른 프로세스 묶음의 자손도 종료', { skip: canInspect ? false : '샌드박스가 ps를 차단함' }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'space-process-'));
  const supervisor = createProcesses(root);
  t.after(() => { supervisor.close(); rmSync(root, { recursive: true, force: true }); });
  for (const finish of [child => supervisor.stop(child), () => supervisor.close()]) {
    const source = `
      const {spawn} = require('node:child_process');
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {detached: true, stdio: 'ignore'});
      process.stdout.write(String(child.pid) + '\\n');
      setInterval(() => {}, 1000);
    `;
    const child = supervisor.spawn(process.execPath, ['-e', source], { env: process.env });
    const [data] = await once(child.stdout, 'data'); const descendant = Number(data.toString().trim());
    t.after(() => {
      for (const pid of [descendant, child.pid]) if (pid) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    });
    assert.ok(descendant > 0);
    const exited = once(child, 'exit'); finish(child); await exited;
    let alive = true;
    for (let attempt = 0; attempt < 20 && alive; attempt++) {
      try { process.kill(descendant, 0); await new Promise(resolve => setTimeout(resolve, 25)); }
      catch { alive = false; }
    }
    assert.equal(alive, false, 'detached 자손이 남으면 안 됨');
  }
});

test('재시작은 앱이 띄운 직원과 자손의 종료를 확인한 뒤 준비되고 다른 프로그램과 바뀐 식별 정보는 건드리지 않는다', { skip: canInspect ? false : '샌드박스가 ps를 차단함' }, async t => {
  const { spawn } = await import('node:child_process');
  const { readFileSync, writeFileSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'space-restart-process-'));
  const first = createProcesses(root); await first.ready;
  const stranger = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  t.after(() => { first.close(); stranger.kill('SIGKILL'); rmSync(root, { recursive: true, force: true }); });
  const worker = first.spawn(process.execPath, ['-e', `
    const {spawn} = require('node:child_process');
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {detached:true,stdio:'ignore'});
    process.stdout.write(String(child.pid));setInterval(() => {}, 1000);
  `], { env: process.env });
  const [data] = await once(worker.stdout, 'data'); const descendant = Number(String(data));
  t.after(() => { try { process.kill(descendant, 'SIGKILL'); } catch {} });
  const file = join(root, 'processes.json'), records = JSON.parse(readFileSync(file, 'utf8'));
  records.push({ pid: stranger.pid, identity: '지난번과 시작 시각과 명령이 다릅니다' });
  writeFileSync(file, JSON.stringify(records));
  const second = createProcesses(root); t.after(() => second.close());
  await second.ready;
  for (const pid of [worker.pid, descendant]) {
    // 종료된 자손이 운영체제의 회수만 기다릴 수 있다. 실행 중인 것은 남지 않는다.
    let status = '';
    try { status = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' }).trim(); } catch {}
    assert.ok(!status || status.startsWith('Z'), `직원이 아직 실행 중입니다: ${status}`);
  }
  assert.doesNotThrow(() => process.kill(stranger.pid, 0));
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), []);
});
