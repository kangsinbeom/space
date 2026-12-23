// 구독을 쓰지 않는 화면 시험: node tests/screen/office.mjs
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import electron from 'electron';
const root = mkdtempSync(join(tmpdir(), 'space-office-screen-'));
const shots = resolve('.scratch/issue-22'); mkdirSync(shots, { recursive: true });
writeFileSync(join(root, 'preload.cjs'), `const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('office',{getState:()=>ipcRenderer.invoke('get'),act:a=>ipcRenderer.invoke('act',a),pickFolder:async()=>null,subscribe:fn=>{ipcRenderer.on('state',(_,s)=>fn(s));return()=>{}}});`);
const main = `
import {app,BrowserWindow,ipcMain} from 'electron';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const shots=${JSON.stringify(shots)}, page=${JSON.stringify(resolve('src/renderer/index.html'))};
app.setPath('userData',${JSON.stringify(join(root, 'data'))});
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');app.commandLine.appendSwitch('disable-features','MacWebContentsOcclusion,CalculateNativeWinOcclusion');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const employees=()=>Object.fromEntries(['leader','researcher','developer','tester','reviewer'].map(id=>[id,{status:'idle'}]));
const project=()=>({id:'p',name:'연습 프로젝트',path:'/example/project',policy:{paid:[],services:[],secrets:[]},employees:employees(),permissions:[],replies:[]});
let state={selectedProjectId:'p',projects:[project()]}, actions=[],win;
ipcMain.handle('get',()=>state);
ipcMain.handle('act',(_,a)=>{actions.push(a);if(a.type==='selectProject')state.selectedProjectId=a.projectId;if(a.type==='saveMemo'){const p=state.projects.find(p=>p.id===a.projectId);(p.memos??={})[a.employee]=a.text;}if(a.type==='stop'){const p=state.projects[0];p.replies.at(-1).status='stopped';}win.webContents.send('state',state);return {ok:true}});
const action=async type=>{for(let i=0;i<100;i++){if(actions.at(-1)?.type===type)return;await pause(20)}assert.fail('행동을 받지 못함: '+type)};
const check=async(name,fn)=>{assert.ok(await win.webContents.executeJavaScript('('+fn.toString()+')()'),name);console.log('통과: '+name)};
const set=async(p,hour)=>{state={selectedProjectId:'p',projects:[p]};await win.webContents.executeJavaScript('window.__officeHour='+hour);win.webContents.send('state',state);await pause(250)};
// 최상위에서 whenReady를 기다리면 Electron이 멈춘다.
app.whenReady().then(async()=>{
try{
win=new BrowserWindow({width:1100,height:900,webPreferences:{preload:${JSON.stringify(join(root, 'preload.cjs'))},backgroundThrottling:false,contextIsolation:true,sandbox:true}});
win.webContents.on('preload-error',(_,p,e)=>{throw e});
await win.loadFile(page);
await win.webContents.executeJavaScript(\`const OriginalDate=Date; window.__officeHour=12; window.Date=class extends OriginalDate {constructor(...args){super(...(args.length?args:[2026,11,23,window.__officeHour]))}};0\`);
await set(project(),12);
await win.webContents.executeJavaScript('document.querySelector(\"#employees [data-employee=developer]\").focus();document.activeElement.click()');
await check('쉬는 직원에게 직접 지시할 수 있다',()=>!document.querySelector('#send').disabled&&document.activeElement.dataset.employee==='developer');
await win.webContents.executeJavaScript('document.querySelector("#message").value="직접 수정해 주세요";document.querySelector("#composer").requestSubmit()');await action('tellEmployee');
assert.equal(actions.at(-1).employee,'developer');
await win.webContents.executeJavaScript('document.querySelector(\"#employees [data-employee=leader]\").click()');
await check('팀장을 선택하면 말하기가 열린다',()=>!document.querySelector('#send').disabled);

await check('작업실·라운지·탕비실과 동물 직원 다섯 명, 캔버스 밖 상태',()=>document.querySelectorAll('.office-actor').length===5&&document.querySelectorAll('#employees button').length===5&&document.querySelectorAll('.room-label').length===3);
await check('정수 배율과 낮 조명',()=>{const c=document.querySelector('canvas');return c.getBoundingClientRect().width/c.width===2&&document.querySelector('#office-stage').dataset.light==='day'});
const shot=async name=>writeFileSync(shots+'/'+name,(await win.webContents.capturePage()).toPNG());
await shot('1-모두쉼-낮.png');
const notes=project();notes.memos={leader:'팀장의 기록',developer:'개발할 때 먼저 시험을 확인한다.'};
await set(notes,12);
await win.webContents.executeJavaScript('document.querySelector("#employees [data-employee=developer]").click();document.querySelector("#memo-open").click()');
await check('직원별 업무 메모를 열어 읽고 고칠 수 있다',()=>document.querySelector('#memo').open&&document.querySelector('#memo-title').innerText.includes('토리')&&document.querySelector('#memo-text').value==='개발할 때 먼저 시험을 확인한다.');
await shot('8-직원-업무메모.png');
await win.webContents.executeJavaScript('document.querySelector("#memo-text").value="고친 기록";document.querySelector("#memo-form").requestSubmit()');await action('saveMemo');
assert.equal(actions.at(-1).employee,'developer');assert.equal(actions.at(-1).projectId,'p');assert.equal(actions.at(-1).text,'고친 기록');await pause(50);
await win.webContents.executeJavaScript('document.querySelector("#memo-open").click()');
await check('저장한 업무 메모를 다시 읽는다',()=>document.querySelector('#memo-text').value==='고친 기록');
await win.webContents.executeJavaScript('document.querySelector("#memo-delete").click()');await action('saveMemo');assert.equal(actions.at(-1).text,'');await pause(50);
await win.webContents.executeJavaScript('document.querySelector("#memo-open").click()');
await check('지운 업무 메모는 비어 있다',()=>document.querySelector('#memo-text').value==='');
await win.webContents.executeJavaScript('document.querySelector("#memo-close").click();document.querySelector("#employees [data-employee=leader]").click();document.querySelector("#memo-open").click()');
await check('다른 직원의 업무 메모는 보존한다',()=>document.querySelector('#memo-title').innerText.includes('밤비')&&document.querySelector('#memo-text').value==='팀장의 기록');
await win.webContents.executeJavaScript('document.querySelector("#memo-close").click()');
await set(project(),12);
const working=project();working.employees.leader.status='running';working.employees.developer.status='running';working.employees.tester.status='running';
working.replies=[{id:'r',prompt:'목록 화면을 확인하고 고쳐 줘',text:'계획을 세워 바로 시작했어요.',activity:'작업을 살피는 중',status:'running',tasks:[{id:'d',employee:'developer',title:'목록 화면 수정',model:'기본 모델',status:'running',text:'목록을 수정하고 있어요.'},{id:'t',employee:'tester',title:'입력과 결과 확인',model:'기본 모델',status:'running',text:'실행 결과를 확인하고 있어요.'},{id:'v',employee:'reviewer',title:'바뀐 내용 검토',model:'기본 모델',status:'queued',text:''}]}];
await set(working,12);await pause(6500);
await check('진행 중인 일 목록과 계획을 보존한다',()=>document.querySelectorAll('#tasks li').length===3&&document.querySelector('#conversation').innerText.includes('목록 화면 수정'));
await shot('2-셋이작업중.png');
const queued=structuredClone(working);
queued.replies.push({id:'next',prompt:'다음 확인',text:'',status:'queued'},{id:'paused',prompt:'나중에 이을 수정',text:'',status:'stopped',pausedFiles:['src/menu.js'],remainingTasks:['left'],tasks:[{id:'left',employee:'developer',title:'남은 수정',status:'stopped'}]});
queued.instructionQueue=['next','paused'];queued.queueNotice='답을 기다립니다: 어느 파일인가요?';
await set(queued,12);
await check('작업 중 새 지시 입력과 먼저 하기, 기다리는 순서·취소·남은 파일을 보인다',()=>!document.querySelector('#message').disabled&&!document.querySelector('#first').hidden&&document.querySelector('#instruction-queue').children.length===2&&document.querySelector('#instruction-queue').children[0].innerText.includes('다음 확인')&&document.querySelector('#conversation').innerText.includes('멈춘 지시가 바꾼 파일: src/menu.js')&&document.querySelector('#queue-notice').innerText.includes('어느 파일'));
await shot('7-지시줄-멈춘파일.png');
await win.webContents.executeJavaScript('document.querySelector("#message").value="기다릴 지시";document.querySelector("#composer").requestSubmit()');await action('say');assert.equal(actions.at(-1).text,'기다릴 지시');
await win.webContents.executeJavaScript('document.querySelector("#message").value="급한 지시";document.querySelector("#first").click()');await action('say');await pause(50);assert.equal(actions.at(-1).first,true);
await win.webContents.executeJavaScript('document.querySelector("#instruction-queue li button").click()');await action('firstInstruction');assert.equal(actions.at(-1).replyId,'next');
await win.webContents.executeJavaScript('document.querySelectorAll("#instruction-queue li button")[1].click()');await action('cancelInstruction');assert.equal(actions.at(-1).replyId,'next');
await set(working,12);

await win.webContents.executeJavaScript('document.querySelector(\"#employees [data-employee=developer]\").click()');
await check('직원 선택은 하는 일과 대화와 직접 지시와 중단을 보인다',()=>document.querySelector('#employee-title').innerText.includes('토리')&&document.querySelector('#conversation').innerText.includes('목록을 수정')&&!document.querySelector('#send').disabled&&!document.querySelector('#stop').hidden&&!document.querySelector('#interrupt').hidden);
await check('작업 중 기록 지우기를 막고 중단은 파일을 되돌리지 않음을 알린다',()=>document.querySelector('#clear-open').disabled&&document.querySelector('#conversation').innerText.includes('이미 고친 파일을 되돌리지'));
await win.webContents.executeJavaScript('document.querySelector("#message").value="추가 확인";document.querySelector("#composer").requestSubmit()');await action('tellEmployee');
assert.equal(actions.at(-1).text,'추가 확인');assert.equal(actions.at(-1).interrupt,undefined);
await win.webContents.executeJavaScript('document.querySelector("#message").value="다른 방법";document.querySelector("#interrupt").click()');await action('tellEmployee');await pause(50);
assert.equal(actions.at(-1).interrupt,true);
await win.webContents.executeJavaScript('document.querySelector("#stop").click()');await action('stopEmployee');
working.replies[0].tasks[0].prompt='목록을 고쳐 주세요';
working.replies[0].tasks[0].messages=[{id:'m',text:'추가 지시 내용',status:'delivered'},{id:'n',text:'확인한 지시 내용',status:'read'}];
working.replies[0].tasks[0].report={passed:true,summary:'긴 보고 내용 '.repeat(1000),problems:[]};
await set(working,12);
await check('전달됨과 읽음을 구분해 보인다',()=>document.querySelector('#conversation').innerText.includes('전달됨')&&document.querySelector('#conversation').innerText.includes('읽음'));
await win.webContents.executeJavaScript('document.querySelector("#history-open").click()');
await check('직원별 지난 대화 단추로 긴 보고를 끝까지 읽는다',()=>document.querySelector('#history').open&&document.querySelector('#history-title').innerText.includes('토리')&&document.querySelector('#history-content').innerText.includes('긴 보고 내용 '.repeat(999))&&document.querySelector('#history').scrollHeight>document.querySelector('#history').clientHeight);
await shot('5-직원-지난대화.png');
await win.webContents.executeJavaScript('document.querySelector("#history-close").click()');

const waiting=structuredClone(working);waiting.employees.developer.status='waiting';waiting.replies[0].tasks[0].status='waiting';waiting.permissions=[{id:'q',replyId:'r',employee:'개발',tool:'Bash',input:{description:'저장 전에 변경 내용을 확인해 주세요.'},command:'git commit -m "'+ '목록 화면과 입력 결과를 확인하고 수정 '.repeat(12)+'"',reason:'파일 변경을 저장합니다.',answer:'pending',requestedAt:'오늘 저녁'}];
await set(waiting,20);await pause(2100);
await check('다른 직원 선택 중 허락 요청은 팀장이 기다린다고 알린다',()=>!document.querySelector('#permission-notice').hidden&&document.querySelector('#permission-notice').innerText.includes('밤비'));
await win.webContents.executeJavaScript('document.querySelector(\"#permission-notice\").click(); document.querySelector(\"#conversation\").scrollTop=document.querySelector(\"#conversation\").scrollHeight');
await check('저녁 조명과 긴 명령 허락 카드',()=>document.querySelector('#office-stage').dataset.light==='evening'&&document.querySelector('.permission pre').innerText.length>200&&document.querySelectorAll('.permission button').length===2);
await shot('3-허락기다림-저녁.png');
win.setSize(900,640);await pause(400);
await check('900×640에서도 가로 넘침 없이 맵과 목록과 대화와 중단을 쓴다',()=>{const d=document.documentElement,c=document.querySelector('#conversation'),s=document.querySelector('#stop').getBoundingClientRect();return d.scrollWidth===d.clientWidth&&d.scrollHeight===d.clientHeight&&c.scrollWidth===c.clientWidth&&s.bottom<=innerHeight&&s.right<=innerWidth});
await shot('4-작은창.png');
await win.webContents.executeJavaScript('document.querySelector(\"#policy-panel\").open=true');
await win.webContents.executeJavaScript('const panel=document.querySelector(\"#policy-panel\");panel.scrollTop=panel.scrollHeight;const dialogue=document.querySelector(\".dialogue\");dialogue.scrollTop=dialogue.scrollHeight');
await check('900×640 목록 확인을 열어도 저장·입력·중단 단추에 닿고 글이 겹치거나 화면을 넘지 않는다',()=>{const p=document.querySelector('#policy-panel'),c=document.querySelector('#composer').getBoundingClientRect(),box=document.querySelector('.dialogue').getBoundingClientRect(),d=document.documentElement,save=document.querySelector('#policy-form button').getBoundingClientRect(),control=document.querySelector('#stop').getBoundingClientRect(),bounds=p.getBoundingClientRect();return d.scrollHeight===d.clientHeight&&d.scrollWidth===d.clientWidth&&p.scrollHeight>p.clientHeight&&bounds.bottom<=c.top&&save.top>=bounds.top&&save.bottom<=bounds.bottom&&c.bottom<=box.bottom&&c.bottom<=innerHeight&&control.top>=box.top&&control.bottom<=box.bottom});
await win.webContents.executeJavaScript('document.querySelector(\"#policy-panel\").open=false');
await win.webContents.executeJavaScript('document.querySelector(\".permission button\").click()');await action('answerPermission');
await win.webContents.executeJavaScript('document.querySelector(\"#stop\").click()');await action('stop');console.log('통과: 허락과 중단 행동 연결');
// 가려진 동안에도 구독 알림을 받아 최신 상태를 보관한다.
await win.webContents.executeJavaScript('window.__draws=0;const originalFill=CanvasRenderingContext2D.prototype.fillRect;CanvasRenderingContext2D.prototype.fillRect=function(...args){window.__draws++;return originalFill.apply(this,args)};Object.defineProperty(document,\"hidden\",{configurable:true,get:()=>true});document.dispatchEvent(new Event(\"visibilitychange\"))');
const latest=project();latest.employees.developer.status='done';await set(latest,12);
await check('창이 가려지면 그리기만 쉬고 상태 수집을 계속한다',()=>window.__draws===0&&document.querySelector('#employees [data-employee=developer]').innerText.includes('완료'));
await win.webContents.executeJavaScript('Object.defineProperty(document,\"hidden\",{configurable:true,get:()=>false});document.dispatchEvent(new Event(\"visibilitychange\"))');await pause(150);
await check('다시 보이면 최신 상태를 그린다',()=>window.__draws>0&&document.querySelector('.office-actor[data-employee=developer]').getAttribute('aria-label').includes('완료'));
await win.webContents.debugger.attach('1.3');
await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
await set(project(),12);
await check('움직임 줄이기면 라운지로 바로 옮긴다',()=>{const a=document.querySelector('.office-actor[data-employee=developer]');return a.style.left==='384px'&&a.style.top==='74px'});
const moving=project();moving.employees.developer.status='running';await set(moving,12);
await check('움직임 줄이기면 걷지 않고 책상으로 바로 옮긴다',()=>{const a=document.querySelector('.office-actor[data-employee=developer]');return a.style.left==='60px'&&a.style.top==='175px'});
win.webContents.debugger.detach();
const history=project();history.replies=structuredClone(working.replies);history.replies[0].status='done';history.replies[0].tasks[0].status='done';
await set(history,12);
const actionCount=actions.length;
await win.webContents.executeJavaScript('document.querySelector("#clear-open").click()');
await check('지우기 확인에 모든 직원 기록과 되돌리기 저장 상태 삭제를 알린다',()=>document.querySelector('#clear-confirm').open&&document.querySelector('#clear-confirm').innerText.includes('되돌리기용 저장 상태'));
assert.equal(actions.length,actionCount);
await shot('6-기록지우기-확인.png');
await win.webContents.executeJavaScript('document.querySelector("#clear-cancel").click()');assert.equal(actions.length,actionCount);
await win.webContents.executeJavaScript('document.querySelector("#clear-open").click();document.querySelector("#clear-confirmed").click()');await action('clearHistory');assert.equal(actions.at(-1).confirmed,true);
const restored=project();restored.replies=[{id:'saved',prompt:'수정해 줘',text:'완료했어요.',status:'done',snapshots:[{id:'s'}]}];
restored.restorePreview={token:'restore',files:[{path:'src/menu.js',action:'restore',conflict:false}],excluded:[]};
await set(restored,12);
await check('되돌리기와 되돌릴 파일 확인을 보존한다',()=>document.querySelector('#conversation').innerText.includes('작업 전으로 되돌리기')&&document.querySelector('#conversation').innerText.includes('src/menu.js'));
await win.webContents.executeJavaScript('[...document.querySelectorAll(\"#conversation button\")].find(b=>b.textContent===\"작업 전으로 되돌리기\").click()');await action('previewRestore');
await win.webContents.executeJavaScript('[...document.querySelectorAll(\"#conversation button\")].find(b=>b.textContent===\"확인하고 되돌리기\").click()');await action('confirmRestore');
await win.webContents.executeJavaScript('document.querySelector(\"#policy-panel\").open=true;document.querySelector(\"#policy-form\").requestSubmit()');await pause(50);await action('confirmPolicy');console.log('통과: 목록 확인과 되돌리기 행동 연결');
state.projects.push({...project(),id:'other',name:'다른 연습'});win.webContents.send('state',state);await pause(100);
await win.webContents.executeJavaScript('document.querySelectorAll(\"#projects button\")[1].click()');await pause(50);await action('selectProject');console.log('통과: 프로젝트 고르기 보존');

win.setSize(1100,900);await win.loadFile(${JSON.stringify(resolve('.scratch/issue-19/시안.html'))});await pause(250);await shot('0-선택시안.png');
console.log('직원 대화·기록 지우기를 포함한 화면 캡처와 시안 저장 완료');
app.exit(0);
}catch(e){console.error(e);app.exit(1)}
});
`;
writeFileSync(join(root, 'main.mjs'), main);
try {
  const syntax = spawnSync(process.execPath, ['--check', join(root, 'main.mjs')], { stdio: 'inherit' });
  if (syntax.status !== 0) throw new Error('화면 시험 코드 문법 오류');
  if (process.argv.includes('--check')) console.log('화면 시험과 생성한 Electron 코드 문법 확인 완료');
  else {
    const child = spawn(electron, [join(root, 'main.mjs')], { stdio: 'inherit' });
    const result = await new Promise((resolve, reject) => { child.on('exit', (code, signal) => resolve({ code, signal })); child.on('error', reject); });
    if (result.code !== 0) { console.error('Electron 화면 시험 종료:', result); process.exitCode = 1; }
  }
} finally { rmSync(root, { recursive: true, force: true }); }
