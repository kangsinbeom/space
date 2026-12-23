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
