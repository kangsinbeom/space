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
