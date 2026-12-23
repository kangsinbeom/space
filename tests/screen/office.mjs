// 구독을 쓰지 않는 화면 시험: node tests/screen/office.mjs
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import electron from 'electron';
const root = mkdtempSync(join(tmpdir(), 'space-office-screen-'));
const shots = resolve('.scratch/screens'); mkdirSync(shots, { recursive: true });
writeFileSync(join(root, 'preload.cjs'), `const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('office',{getState:()=>ipcRenderer.invoke('get'),act:a=>ipcRenderer.invoke('act',a),pickFolder:async()=>null,testNotification:()=>ipcRenderer.invoke('notification-test'),openNotificationSettings:()=>ipcRenderer.invoke('notification-settings'),subscribe:fn=>{ipcRenderer.on('state',(_,s)=>fn(s));return()=>{}}});`);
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
let state={selectedProjectId:'p',projects:[project()]}, actions=[],win,notificationTests=0,notificationSettings=0,viewing;
ipcMain.handle('notification-test',()=>{notificationTests++});
ipcMain.handle('notification-settings',()=>{notificationSettings++});
ipcMain.handle('get',()=>state);
ipcMain.handle('act',(_,a)=>{if(a.type==='viewConversation'){viewing=a;return {ok:true}}actions.push(a);if(a.type==='acknowledgeNotifications')state.notificationGuideSeen=true;if(a.type==='selectProject')state.selectedProjectId=a.projectId;if(a.type==='setEmployeeLimit')state.employeeLimit=a.limit;if(a.type==='renameEmployee'){const p=state.projects.find(p=>p.id===a.projectId);(p.employeeNames??={})[a.employee]=a.name;}if(a.type==='removeProject'){state.projects=state.projects.filter(p=>p.id!==a.projectId);if(state.selectedProjectId===a.projectId)state.selectedProjectId=state.projects[0]?.id;}if(a.type==='saveMemo'){const p=state.projects.find(p=>p.id===a.projectId);(p.memos??={})[a.employee]=a.text;}if(a.type==='stop'){const p=state.projects[0];p.replies.at(-1).status='stopped';}win.webContents.send('state',state);return {ok:true}});
const action=async type=>{for(let i=0;i<100;i++){if(actions.at(-1)?.type===type)return;await pause(20)}assert.fail('행동을 받지 못함: '+type)};
const check=async(name,fn)=>{assert.ok(await win.webContents.executeJavaScript('('+fn.toString()+')()'),name);console.log('통과: '+name)};
const set=async(p,hour)=>{state={selectedProjectId:'p',projects:[p],notificationGuideSeen:true};await win.webContents.executeJavaScript('window.__officeHour='+hour);win.webContents.send('state',state);await pause(250)};
// 최상위에서 whenReady를 기다리면 Electron이 멈춘다.
app.whenReady().then(async()=>{
try{
win=new BrowserWindow({width:1100,height:900,webPreferences:{preload:${JSON.stringify(join(root, 'preload.cjs'))},backgroundThrottling:false,contextIsolation:true,sandbox:true}});
win.webContents.on('preload-error',(_,p,e)=>{throw e});
await win.loadFile(page);await pause(150);
await check('처음 켤 때 알림 설정 안내와 시험·설정 열기 단추, 창 숨기기 설명을 보인다',()=>document.querySelector('#settings').open&&document.querySelector('#settings').innerText.includes('처음에는 Mac 알림')&&document.querySelector('#settings').innerText.includes('Cmd+Q')&&!!document.querySelector('#notification-test')&&!!document.querySelector('#notification-settings'));
await action('acknowledgeNotifications');
writeFileSync(shots+'/14-첫실행-알림안내.png',(await win.webContents.capturePage()).toPNG());
await win.webContents.executeJavaScript('document.querySelector("#notification-test").click();document.querySelector("#notification-settings").click()');await pause(100);
assert.equal(notificationTests,1);assert.equal(notificationSettings,1);
await check('시험 알림 요청을 성공 표시로 여기지 않고 직접 보도록 안내한다',()=>document.querySelector('#notification-status').innerText.includes('보이지 않으면 Mac 알림 설정'));
await win.webContents.executeJavaScript('document.querySelector("#settings-close").click()');
await win.loadFile(page);await pause(250);
await check('다시 켜면 이미 본 알림 안내를 자동으로 열지 않는다',()=>!document.querySelector('#settings').open);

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
await check('기다리는 지시가 없으면 제목도 숨긴다',()=>document.querySelector('#queue-title').hidden);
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
const working=project();working.employees.leader.status='running';working.employees.developer.status='running';working.employees.tester.status='running';working.employees.reviewer.status='queued';
working.replies=[{id:'r',prompt:'목록 화면을 확인하고 고쳐 줘',text:'계획을 세워 바로 시작했어요.',activity:'작업을 살피는 중',status:'running',tasks:[{id:'d',employee:'developer',title:'목록 화면 수정',model:'기본 모델',status:'running',text:'목록을 수정하고 있어요.'},{id:'t',employee:'tester',title:'입력과 결과 확인',model:'기본 모델',status:'running',text:'실행 결과를 확인하고 있어요.'},{id:'v',employee:'reviewer',title:'바뀐 내용 검토',model:'기본 모델',status:'queued',text:''}]}];
await set(working,12);await pause(6500);
await check('진행 중인 일 목록과 계획을 보존한다',()=>document.querySelectorAll('#tasks li').length===3&&document.querySelector('#conversation').innerText.includes('목록 화면 수정'));
await check('차례를 기다리는 직원은 상태 단추와 목록에 보인다',()=>document.querySelector('#employees [data-employee=reviewer]').innerText.includes('차례 기다림')&&document.querySelector('#tasks').innerText.includes('차례 기다림'));
await shot('2-셋이작업중.png');
const queued=structuredClone(working);
queued.replies.push({id:'next',prompt:'다음 확인',text:'',status:'queued'},{id:'paused',prompt:'나중에 이을 수정',text:'',status:'stopped',pausedFiles:['src/menu.js'],remainingTasks:['left'],tasks:[{id:'left',employee:'developer',title:'남은 수정',status:'stopped'}]});
queued.instructionQueue=['next','paused'];queued.queueNotice='답을 기다립니다: 어느 파일인가요?';
await set(queued,12);
await check('작업 중 새 지시 입력과 먼저 하기, 기다리는 순서·취소·남은 파일을 보인다',()=>!document.querySelector('#message').disabled&&!document.querySelector('#first').hidden&&!document.querySelector('#queue-title').hidden&&document.querySelector('#instruction-queue').children.length===2&&document.querySelector('#instruction-queue').children[0].innerText.includes('다음 확인')&&document.querySelector('#conversation').innerText.includes('멈춘 지시가 바꾼 파일: src/menu.js')&&document.querySelector('#queue-notice').innerText.includes('어느 파일'));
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
{const before=actions.length;await win.webContents.executeJavaScript('(()=>{const b=[...document.querySelectorAll(\"#projects button\")];const m=document.querySelector(\"#message\");m.value=\"잘못 가면 안 되는 말\";b.find(x=>x.getAttribute(\"aria-current\")!==\"true\").click();window.__locked=m.readOnly;document.querySelector(\"#composer\").requestSubmit()})()');await pause(600);
assert.equal(await win.webContents.executeJavaScript('window.__locked&&!document.querySelector(\"#message\").readOnly'),true);assert.deepEqual(actions.slice(before).filter(x=>x.type==='say'),[]);await win.webContents.executeJavaScript('document.querySelector(\"#message\").value=\"\";0');console.log('통과: 층을 옮기는 동안 쓴 말은 어느 층에도 보내지 않는다')}

const floors=[project(),{...project(),id:'work',name:'개발 층',replies:[{status:'running',prompt:'진행'}]},{...project(),id:'ask',name:'허락 층',permissions:[{answer:'pending'}]},{...project(),id:'fail',name:'실패 층',replies:[{status:'failed',prompt:'실패'}]},{...project(),id:'done',name:'완료 층',replies:[{status:'done',prompt:'완료'}]},...Array.from({length:25},(_,i)=>({...project(),id:'extra'+i,name:'추가 층 '+i}))];
state={projects:floors,selectedProjectId:'p',employeeLimit:3};win.webContents.send('state',state);await pause(150);
await check('엘리베이터 각 층에 이름·색·기호·쉬는 중·일하는 중·허락 기다림·실패·완료를 보인다',()=>{const b=[...document.querySelectorAll('#projects button')];return ['– 쉬는 중','● 일하는 중','! 허락 기다림','× 실패','✓ 완료'].every((s,i)=>b[i].innerText.includes(s)&&b[i].innerText.includes('층')&&b[i].style.getPropertyValue('--floor-color'))});
await check('층이 많아도 버튼 자리만 스크롤되고 작은 창을 넘지 않는다',()=>{const n=document.querySelector('#projects'),d=document.documentElement;return n.scrollWidth>n.clientWidth&&n.clientHeight<=66&&d.scrollWidth===d.clientWidth&&d.scrollHeight===d.clientHeight});
await shot('9-엘리베이터-여러층.png');
await win.webContents.executeJavaScript('document.querySelectorAll("#projects button")[1].click()');
await check('층을 고르면 엘리베이터 문이 닫힌다',()=>document.querySelector('#office-stage').classList.contains('doors-closed'));
await shot('10-엘리베이터-닫히는문.png');await action('selectProject');await pause(230);
await check('고른 층을 보이고 문을 다시 연다',()=>document.querySelector('#title').innerText==='개발 층'&&!document.querySelector('#office-stage').classList.contains('doors-closed')&&document.querySelectorAll('#projects button')[1].getAttribute('aria-current')==='true');
await check('일하는 층은 목록에서 뺄 수 없다',()=>document.querySelector('#remove-project').disabled);
await win.webContents.executeJavaScript('document.querySelector("#settings-open").click()');
await check('설정은 기본 3명, 선택 범위는 1~5명이다',()=>document.querySelector('#employee-limit').value==='3'&&[...document.querySelector('#employee-limit').options].map(o=>o.value).join(',')==='1,2,3,4,5');
await win.webContents.executeJavaScript('document.querySelector("#employee-limit").value="5";document.querySelector("#settings-form").requestSubmit()');await action('setEmployeeLimit');assert.equal(actions.at(-1).limit,5);await pause(50);
await win.webContents.executeJavaScript('document.querySelector("#settings-open").click()');
await check('저장한 전체 인원 설정을 다시 보인다',()=>document.querySelector('#employee-limit').value==='5');
await shot('11-전체인원-설정.png');
await win.webContents.executeJavaScript('document.querySelector("#settings-close").click();document.querySelector("#rename-open").click();document.querySelector("#employee-name").value="   ";document.querySelector("#rename-form").requestSubmit()');
await check('빈 이름을 거절한다',()=>document.querySelector('#rename').open&&document.querySelector('#rename-error').innerText.includes('1~12자'));
await win.webContents.executeJavaScript('document.querySelector("#employee-name").value="가".repeat(13);document.querySelector("#rename-form").requestSubmit()');
await check('12자를 넘긴 이름을 거절하고 이유를 보인다',()=>document.querySelector('#rename').open&&document.querySelector('#rename-error').innerText.includes('1~12자'));
await win.webContents.executeJavaScript('document.querySelector("#employee-name").value="새팀장";document.querySelector("#rename-form").requestSubmit()');await action('renameEmployee');await pause(100);
await check('바꾼 이름은 이 층의 직원 단추·대화에 보인다',()=>document.querySelector('#employee-title').innerText.includes('새팀장')&&document.querySelector('#employees').innerText.includes('새팀장')&&document.querySelector('.office-actor[data-employee=leader]').innerText.includes('새팀장'));
await shot('12-팀별-이름.png');
await win.webContents.executeJavaScript('document.querySelectorAll("#projects button")[0].click()');await pause(420);
await check('다른 층의 기본 이름은 그대로다',()=>document.querySelector('#employee-title').innerText.includes('밤비'));
const beforeRemove=actions.length;
await win.webContents.executeJavaScript('document.querySelector("#remove-project").click()');
await check('빼기 전에 프로젝트 폴더 보존을 알린다',()=>document.querySelector('#remove-confirm').open&&document.querySelector('#remove-confirm').innerText.includes('폴더와 파일은 그대로'));
await shot('13-층빼기-확인.png');
await win.webContents.executeJavaScript('document.querySelector("#remove-cancel").click()');assert.equal(actions.length,beforeRemove);
await win.webContents.executeJavaScript('document.querySelector("#remove-project").click();document.querySelector("#remove-confirmed").click()');await action('removeProject');await pause(70);
await check('목록에서 뺀 뒤 남은 층을 보인다',()=>document.querySelector('#title').innerText==='개발 층'&&document.querySelectorAll('#projects button').length===29);

const notified=project();notified.replies=[{id:'old',prompt:'알림으로 열 대화',text:'확인할 결과',status:'done'},{id:'new',prompt:'새 대화',text:'최근 결과',status:'done'}];
await set(notified,12);await win.webContents.executeJavaScript('document.querySelector("#employees [data-employee=developer]").click();document.querySelector("#settings-open").click()');
state.notificationTarget={id:'notification-click',projectId:'p',replyId:'old'};win.webContents.send('state',state);await pause(150);
await check('알림을 누르면 다른 직원과 설정에서 나와 해당 팀장 대화를 연다',()=>!document.querySelector('#settings').open&&document.querySelector('#employee-title').innerText.includes('밤비')&&!!document.querySelector('#conversation [data-reply-id="old"]'));
await shot('15-알림클릭-대화.png');

const interrupted=project();interrupted.replies=[{id:'interrupted',prompt:'멈춘 작업',text:'읽던 내용',status:'stopped',recovery:true,reason:'일이 멈췄습니다. 이어서 할까요?'}];
await set(interrupted,12);
await check('팀장 대화에 멈춤과 이어서 할까요와 두 선택을 보인다',()=>{const c=document.querySelector('#conversation');return c.innerText.includes('멈춤')&&c.innerText.includes('이어서 할까요?')&&['이어서 하기','하지 않기'].every(t=>[...c.querySelectorAll('button')].some(b=>b.textContent===t&&!b.disabled))});
await shot('16-멈춘일-이어하기.png');
await win.webContents.executeJavaScript('[...document.querySelectorAll("#conversation button")].find(b=>b.textContent==="이어서 하기").click()');await action('answerRecovery');assert.equal(actions.at(-1).resume,true);assert.equal(actions.at(-1).replyId,'interrupted');
await win.webContents.executeJavaScript('[...document.querySelectorAll("#conversation button")].find(b=>b.textContent==="하지 않기").click()');await pause(50);await action('answerRecovery');assert.equal(actions.at(-1).resume,false);

const limited=project();limited.replies=[{id:'limit-reply',prompt:'자료 확인',text:'',status:'running',tasks:[{id:'limit-task',employee:'researcher',title:'자료 조사',model:'default',status:'stopped',limited:{resetsAt:1797984060}}]}];
await set(limited,12);
await win.webContents.executeJavaScript('document.querySelector("#employees [data-employee=leader]").click()');
await check('Codex 한도는 대화창에 풀리는 시각과 두 선택을 보인다',()=>{const c=document.querySelector('#conversation');return c.innerText.includes('Codex 한도')&&c.innerText.includes('풀리는 시각')&&['Claude로 대신','기다리기'].every(t=>[...c.querySelectorAll('button')].some(b=>b.textContent===t))});
await shot('20-Codex-한도선택.png');
await win.webContents.executeJavaScript('[...document.querySelectorAll("#conversation button")].find(b=>b.textContent==="Claude로 대신").click()');await action('answerLimit');assert.equal(actions.at(-1).useClaude,true);
await win.webContents.executeJavaScript('[...document.querySelectorAll("#conversation button")].find(b=>b.textContent==="기다리기").click()');await pause(50);await action('answerLimit');assert.equal(actions.at(-1).useClaude,false);
const claudeLimited=project();claudeLimited.replies=[{id:'claude-limit',prompt:'자료 확인',text:'',status:'stopped',recovery:true,limit:{engine:'claude',resetsAt:1797984060},reason:'Claude 한도가 차 모든 프로젝트의 Claude 일을 멈췄습니다.'}];
await set(claudeLimited,12);
await check('Claude 한도는 앱 직접 알림과 시각을 보이고 해제 전 이어 하기를 막는다',()=>{const c=document.querySelector('#conversation');return c.innerText.includes('앱 알림')&&c.innerText.includes('모든 프로젝트')&&c.innerText.includes('풀리는 시각')&&[...c.querySelectorAll('button')].find(b=>b.textContent==='이어서 하기').disabled});
await shot('21-Claude-한도멈춤.png');
claudeLimited.replies[0].limit.ready=true;await set(claudeLimited,12);
await check('Claude 해제 시각 뒤 이어서 할지 묻고 사용자 선택을 기다린다',()=>document.querySelector('#conversation').innerText.includes('이어서 할까요?')&&![...document.querySelectorAll('#conversation button')].find(b=>b.textContent==='이어서 하기').disabled);
await shot('22-Claude-한도이어하기.png');

const usageProject=project();usageProject.usage={developer:{input:100,output:20,cacheRead:30,cacheCreation:5}};usageProject.limits={claude:{five_hour:{status:'allowed_warning',usedPercent:80}}};
await set(usageProject,12);
await win.webContents.executeJavaScript('document.querySelector("#usage").parentElement.open=true;document.querySelector("#employees [data-employee=developer]").click();document.querySelector("#model-open").click()');
await check('개발·테스트 Codex는 고를 수 없고 삭제·시험 실행 제한 까닭과 모델 선택을 보인다',()=>document.querySelector('#employee-engine [value="codex"]').disabled&&document.querySelector('#engine-reason').innerText.includes('삭제')&&document.querySelector('#engine-reason').innerText.includes('시험 실행')&&document.querySelector('#employee-model').options.length===3);
await shot('17-모델과도구-개발차단.png');
await win.webContents.executeJavaScript('document.querySelector("#model-close").click();document.querySelector("#employees [data-employee=tester]").click();document.querySelector("#model-open").click()');
await check('테스트의 Codex도 차단하고 이유를 보인다',()=>document.querySelector('#employee-engine [value="codex"]').disabled&&document.querySelector('#engine-reason').innerText.includes('시험 실행'));
await win.webContents.executeJavaScript('document.querySelector("#model-close").click();document.querySelector("#employees [data-employee=leader]").click();document.querySelector("#model-open").click()');
await check('팀장은 Claude 고정이다',()=>document.querySelector('#employee-engine [value="codex"]').disabled&&document.querySelector('#engine-reason').innerText.includes('팀장은 Claude만'));

await win.webContents.executeJavaScript('document.querySelector("#model-close").click();document.querySelector("#employees [data-employee=researcher]").click();document.querySelector("#model-open").click()');
await check('조사·검토는 Claude와 Codex를 고르고 Codex는 사용자 기본 모델이다',()=>!document.querySelector('#employee-engine [value="codex"]').disabled&&document.querySelector('#employee-model').disabled&&document.querySelector('#model-description').innerText.includes('사용자의 기본 모델'));
await win.webContents.executeJavaScript('document.querySelector("#employee-engine").value="claude";document.querySelector("#employee-engine").dispatchEvent(new Event("change"));document.querySelector("#employee-model").value="light";document.querySelector("#model-form").requestSubmit()');await action('setEmployee');
assert.equal(actions.at(-1).engine,'claude');assert.equal(actions.at(-1).model,'light');assert.equal(actions.at(-1).employee,'researcher');
await check('팀·직원 토큰 합계와 받은 한도, 알 수 없음이 보이고 금액은 없다',()=>{const text=document.querySelector('#usage').innerText;return text.includes('팀 합계: 읽음 135 · 씀 20 토큰')&&text.includes('토리: 읽음 135')&&text.includes('밤비: 아직 쓰지 않음')&&text.includes('5시간 한도')&&text.includes('한도 가까움')&&text.includes('Codex 한도: 알 수 없음')&&!text.includes('$')});
await shot('18-사용량과한도.png');
for(const waiting of [{replies:[{id:'resume',prompt:'멈춤',status:'stopped',recovery:true}]},{replies:[{id:'ask',prompt:'질문',status:'done',question:'어느 쪽?'}]},{replies:[],queueNotice:'한도 답을 기다립니다'}]){
  await set({...project(),...waiting},12);
  await check('이어하기·되묻기·한도 질문은 엘리베이터에서 ? 답 기다림과 색으로 보인다',()=>{const b=document.querySelector('#projects button');return b.innerText.includes('? 답 기다림')&&!!b.style.getPropertyValue('--floor-color')});
}
await shot('19-엘리베이터-답기다림.png');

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
