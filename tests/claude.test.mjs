import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// SDK 입력 경계만 가짜로 바꾼다. Claude나 모델을 실행하지 않는다.
test('Claude 추가 지시는 SDK 입력 흐름에 들어가며 실제 소비 UUID 신호에만 읽음', () => {
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', `
    import { mock } from 'node:test';
    import assert from 'node:assert/strict';
    let initial, extra, options, release;
    const next = new Promise(resolve => { release = resolve; });
    const events = [];
    mock.module('@anthropic-ai/claude-agent-sdk', { namedExports: {
      tool: () => ({}), createSdkMcpServer: () => ({}),
      query: ({prompt, options: value}) => (async function* () {
        options = value;
        const input = prompt[Symbol.asyncIterator]();
        initial = (await input.next()).value;
        yield { type: 'system', session_id: 'same-session' };
        extra = (await input.next()).value;
        yield { type: 'assistant', message: { content: [] }, parent_tool_use_id: null };
        assert.equal(events.some(e => e.type === 'read'), false);
        await next;
        yield { type: 'stream_event', parent_tool_use_id: null, user_message_uuids: [extra.uuid], event: { type: 'message_start' } };
        yield { type: 'result', subtype: 'success', is_error: false };
      })(),
    }});
    const { createClaudeRunner } = await import('./dist/runner/claude.js');
    const runner = createClaudeRunner({executable:'fake-claude',env:{},processes:{stop(){}}});
    const handle = runner.start({projectPath:process.cwd(),role:'developer',prompt:'처음 지시',sessionId:'same-session'}, e=>events.push(e));
    handle.send('11111111-1111-4111-8111-111111111111','추가 지시');
    while (!extra) await new Promise(resolve=>setImmediate(resolve));
    assert.equal(initial.message.content,'처음 지시'); assert.equal(extra.message.content,'추가 지시');
    assert.equal(options.resume,'same-session'); assert.equal('replayUserMessages' in options,false);
    assert.equal(events.some(e=>e.type==='read'),false);
    release();
    while (!events.some(e=>e.type==='done')) await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(events.filter(e=>e.type==='read'),[{type:'read',messageId:extra.uuid}]);
    handle.stop();
  `], { cwd: process.cwd(), encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

test('저장한 Claude 대화가 없어졌으면 하던 내용 요약을 유지해 새 대화로 시작한다', () => {
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', `
    import { mock } from 'node:test';
    import assert from 'node:assert/strict';
    const calls = [], events = [];
    mock.module('@anthropic-ai/claude-agent-sdk', { namedExports: {
      tool: () => ({}), createSdkMcpServer: () => ({}),
      query: ({prompt, options}) => (async function* () {
        const message = (await prompt[Symbol.asyncIterator]().next()).value;
        calls.push({ options, prompt: message.message.content });
        if (options.resume) yield { type:'result', subtype:'error_during_execution', errors:['No conversation found'], session_id:options.resume };
        else {
          yield { type:'system', session_id:'fresh' };
          yield { type:'result', subtype:'success', is_error:false };
        }
      })(),
    }});
    const { createClaudeRunner } = await import('./dist/runner/claude.js');
    const runner = createClaudeRunner({executable:'fake',env:{},processes:{stop(){}}});
    const handle = runner.start({projectPath:process.cwd(),role:'developer',sessionId:'lost',prompt:'남은 작업과 멈추기 전 읽은 내용 요약'}, e=>events.push(e));
    while (!events.some(e=>e.type==='done')) await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls.length,2);assert.equal(calls[0].options.resume,'lost');assert.equal(calls[1].options.resume,undefined);
    assert.equal(calls[1].prompt,calls[0].prompt);assert.match(calls[1].prompt,/멈추기 전 읽은 내용/);
    assert.ok(events.some(e=>e.type==='session'&&e.sessionId==='fresh'));handle.stop();
  `], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr + result.stdout);
});


test('Claude 조사·검토는 읽기와 보고만, 토큰과 SDK 한도 알림 전달, 금액 제외', () => {
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', `
    import { mock } from 'node:test';
    import assert from 'node:assert/strict';
    const options = [], events = [], offices = [];
    mock.module('@anthropic-ai/claude-agent-sdk', { namedExports: {
      tool: name => ({ name }), createSdkMcpServer: value => { offices.push(value); return {}; },
      query: value => (async function* () {
        options.push(value.options);
        yield { type:'rate_limit_event', rate_limit_info:{status:'allowed_warning',rateLimitType:'five_hour',utilization:0.81,resetsAt:456} };
        yield { type:'result', subtype:'success',is_error:false,total_cost_usd:12,usage:{input_tokens:11,output_tokens:4,cache_read_input_tokens:3,cache_creation_input_tokens:2} };
      })(),
    }});
    const { createClaudeRunner } = await import('./dist/runner/claude.js');
    const runner = createClaudeRunner({executable:'fake',env:{},processes:{stop(){}}});
    for (const role of ['researcher','reviewer']) {
      const count = events.filter(e=>e.type==='done').length;
      const handle=runner.start({projectPath:process.cwd(),role,prompt:'읽기'},e=>events.push(e));
      while(events.filter(e=>e.type==='done').length===count) await new Promise(r=>setImmediate(r));
      handle.stop();
    }
    for (const o of options) { assert.deepEqual(o.tools,['Read','Grep','Glob']);assert.deepEqual(o.settings.sandbox.filesystem.allowWrite,[]);assert.match(o.systemPrompt,/읽기만/); }
    for (const office of offices) assert.deepEqual(office.tools.map(t=>t.name),['report']);
    assert.deepEqual(events.filter(e=>e.type==='usage')[0],{type:'usage',tokens:{input:11,output:4,cacheRead:3,cacheCreation:2}});
    assert.deepEqual(events.filter(e=>e.type==='limits')[0].limits.five_hour,{status:'allowed_warning',usedPercent:81,resetsAt:456});
    assert.equal(JSON.stringify(events).includes('cost'),false);
  `], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

for (const mode of ['rejected', 'assistant', 'retry', 'fallback', 'auth', 'overload', 'generic']) test(`Claude 한도 신호 ${mode}: 구조화된 구독 한도 우선, 로그인·일반 실패 제외`, () => {
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', `
    import { mock } from 'node:test';
    import assert from 'node:assert/strict';
    const events = [], mode = ${JSON.stringify(mode)};
    mock.module('@anthropic-ai/claude-agent-sdk', { namedExports: {
      tool: () => ({}), createSdkMcpServer: () => ({}),
      query: () => (async function* () {
        if (mode === 'rejected') yield { type:'rate_limit_event', rate_limit_info:{ status:'rejected',resetsAt:1797984060 } };
        else if (mode === 'assistant') yield { type:'assistant',error:'rate_limit',message:{content:[]} };
        else if (mode === 'retry') yield { type:'system',subtype:'api_retry',usage_limit:{resets_at:1797984060} };
        else yield { type:'result',subtype:'error_during_execution',errors:[{ fallback:'You have reached your usage limit',auth:'authentication failed: You have reached your usage limit',overload:'server overloaded',generic:'HTTP 429 rate limit' }[mode]] };
      })(),
    }});
    const { createClaudeRunner } = await import('./dist/runner/claude.js');
    const handle = createClaudeRunner({executable:'fake',env:{},processes:{stop(){}}}).start({projectPath:process.cwd(),role:'researcher',prompt:'읽기'},e=>events.push(e));
    while (!events.some(e=>['limited','failed'].includes(e.type))) await new Promise(r=>setImmediate(r));
    assert.equal(events.some(e=>e.type==='limited'),['rejected','assistant','retry','fallback'].includes(mode));
    if (['rejected','retry'].includes(mode)) assert.equal(events.find(e=>e.type==='limited').resetsAt,1797984060);
    handle.stop();
  `], { encoding:'utf8', timeout:10000 });
  assert.equal(result.status, 0, result.stderr + result.stdout);
});
