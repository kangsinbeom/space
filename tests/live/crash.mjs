// npm run app 뒤 node tests/live/crash.mjs --fake (한도 사용 없음), --real (진짜 Claude 사용).
// 자동 시험에서는 실행하지 않는다. 가짜 직원과 진짜 직원은 따로 실행한다.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
assert.ok(process.argv.includes('--fake') !== process.argv.includes('--real'), '--fake 또는 --real 하나를 고르세요.');
const fake = process.argv.includes('--fake');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'space-crash-'))), dataDir = join(root, 'data'), project = join(root, 'project'), bin = join(root, 'bin');
mkdirSync(project); mkdirSync(bin); writeFileSync(join(project, 'note.txt'), '확인할 자료\n');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check) {
  for (let i = 0; i < 150; i++) { const value = await check(); if (value) return value; await pause(100); }
  assert.fail('확인 시간이 지났습니다.');
}
const session = '11111111-1111-4111-8111-111111111111';
// SDK의 줄 단위 통신에만 답한다. 모델과 네트워크는 부르지 않는다.
writeFileSync(join(bin, 'claude'), `#!${process.execPath}
const {createInterface}=require('node:readline'),{spawn}=require('node:child_process');
let child;
const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.type==='control_request')send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{commands:[],models:[],account:{}}}});
 if(m.type==='user'){
  if(!child)child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});
  send({type:'system',subtype:'init',session_id:${JSON.stringify(session)},tools:[],mcp_servers:[]});
  send({type:'assistant',session_id:${JSON.stringify(session)},parent_tool_use_id:null,message:{role:'assistant',content:[{type:'text',text:'자료를 읽던 중입니다.'}]}});
 }
});setInterval(()=>{},1000);
`, { mode: 0o755 });
// 로그인 셸의 PATH 조회도 가짜 실행 파일만 가리킨다.
const shell = join(bin, 'login-shell');
writeFileSync(shell, `#!${process.execPath}\nprocess.stdout.write('\\nSPACE_LOGIN_PATH='+${JSON.stringify(bin + ':/usr/bin:/bin:/usr/sbin:/sbin')}+'\\0');\n`, { mode: 0o755 });
let current; const sockets = [];
async function open() {
  const child = spawn(resolve(`out/Space-darwin-${process.arch}/Space.app/Contents/MacOS/Space`), ['--remote-debugging-port=9379', `--user-data-dir=${dataDir}`], {
    env: { ...process.env, ...(fake ? { SHELL: shell } : {}) }, stdio: 'inherit',
  });
  current = child;
  const page = await until(() => fetch('http://127.0.0.1:9379/json').then(r => r.json()).then(p => p.find(p => p.type === 'page')).catch(() => undefined));
  const ws = new WebSocket(page.webSocketDebuggerUrl); sockets.push(ws); await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0; const pending = new Map();
  ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id) { pending.get(m.id)?.(m.result); pending.delete(m.id); } };
  const js = async expression => {
    const result = await new Promise(resolve => { pending.set(++id, resolve); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } })); });
    assert.equal(result.exceptionDetails, undefined); return result.result.value;
  };
  await until(() => js('!!window.office'));
  return { child, js, state: () => js('window.office.getState()'), act: action => js(`window.office.act(${JSON.stringify(action)})`) };
}
try {
  let app = await open(); assert.equal((await app.act({ type: 'addProject', path: project })).ok, true);
  const projectId = (await app.state()).projects[0].id;
  await app.act({ type: 'say', projectId, text: fake ? '자료를 읽고 기다려 주세요.' : 'note.txt를 읽고 긴 내용을 천천히 설명해 주세요.' });
  await until(async () => (await app.state()).projects[0].replies[0].sessionId);
  const before = (await app.state()).projects[0].replies[0]; assert.equal(before.status, 'running');
  await pause(1300);
  const workers = JSON.parse(readFileSync(join(dataDir, 'processes.json'), 'utf8')); assert.ok(workers.length >= (fake ? 2 : 1));
  const exited = once(app.child, 'exit'); app.child.kill('SIGKILL'); await exited;
  assert.ok(workers.some(worker => alive(worker.pid)), '강제 종료 뒤 직원이 남아 있어야 합니다.');
  app = await open();
  for (const worker of workers) assert.equal(alive(worker.pid), false, '이전 직원이 남아 있습니다.');
  const r = (await app.state()).projects[0].replies[0];
  assert.equal(r.status, 'stopped'); assert.equal(r.recovery, true); assert.equal(r.sessionId, before.sessionId);
  assert.equal(await app.js('document.querySelector("#conversation").innerText.includes("이어서 할까요?")'), true);
  await pause(500); assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'processes.json'), 'utf8')), []);
  assert.equal((await app.act({ type: 'answerRecovery', projectId, replyId: r.id, resume: !fake })).ok, true);
  if (fake) assert.equal((await app.state()).projects[0].replies[0].status, 'stopped');
  else {
    await until(async () => (await app.state()).projects[0].replies[0].status === 'done');
    assert.equal((await app.state()).projects[0].replies[0].sessionId, before.sessionId);
  }
  console.log(fake ? '한도 없이 강제 종료·직원 정리·다시 묻기·하지 않기 확인 완료' : '진짜 직원으로 저장한 대화 이어 하기 확인 완료');
} finally {
  for (const ws of sockets) ws.close();
  if (current && current.exitCode === null && current.signalCode === null) { const exited = once(current, 'exit'); current.kill('SIGTERM'); await exited; }
  const { createProcesses } = await import('../../dist/runner/processes.js');
  const processes = createProcesses(dataDir); await processes.ready; processes.close();
  rmSync(root, { recursive: true, force: true });
}
