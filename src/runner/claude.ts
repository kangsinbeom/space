import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import type { Runner } from './types.js';
import { inspectTool, pushForm, secretNames } from './guard.js';
import type { createProcesses } from './processes.js';

export function friendlyFailure(message: string, who = '팀장'): string {
  if (/not logged in|\/login|authenticat|oauth|invalid api key|\b401\b/i.test(message))
    return 'Claude에 로그인해야 합니다. 터미널에서 claude를 열어 로그인한 뒤 다시 말해 주세요.';
  return `${who}이 일을 마치지 못했습니다: ${message}`;
}
// Claude Code가 오래된 대화를 지우면 이어 갈 수 없다. 그때는 새 대화로 답한다(화면의 기록은 남는다).
const lostSession = (message: string) => /no conversation found/i.test(message);
export function createClaudeRunner({ executable, env, processes }: {
  executable?: string; env: NodeJS.ProcessEnv; processes: ReturnType<typeof createProcesses>;
}): Runner {
  return { start(input, emit) {
    const developer = input.role === 'developer';
    const inspect = input.inspect ?? ((tool: string, args: Record<string, unknown>) => inspectTool(input.projectPath, tool, args, input.role, input.policy));
    const reply = (text: string) => ({ content: [{ type: 'text' as const, text }] });
    const office = createSdkMcpServer({ name: 'office', version: '1', tools: [developer
      ? tool('push', '허락을 받아 원격 저장소에 올립니다. command는 "git push 원격 가지" 꼴입니다.', { command: z.string(), description: z.string() }, async ({ command }) => {
        if (stopped || !pushForm.test(command)) return reply('올리지 않았습니다.');
        // 로그인 정보는 울타리 안에서 읽을 수 없으므로 허락받은 이 한 가지 꼴만 앱이 실행한다. 저장소의 훅은 부르지 않는다.
        return new Promise(resolve => execFile('git', ['-c', 'core.hooksPath=/dev/null', ...command.split(' ').slice(1)], { cwd: input.projectPath, env: { ...env, GIT_TERMINAL_PROMPT: '0' }, timeout: 120_000, signal: abortController.signal },
          (error, stdout, stderr) => resolve(reply(`${error ? '실패' : '성공'}\n${stdout}${stderr}`))));
      })
      : tool('develop', '파일을 고치거나 명령을 실행할 일을 개발 직원 한 명에게 맡기고 결과를 받습니다.', { prompt: z.string() }, async ({ prompt }) => reply(await input.delegate?.(prompt) ?? '개발을 부를 수 없습니다.'))] });
    const abortController = new AbortController();
    let child: ReturnType<typeof processes.spawn> | undefined;
    let stopped = false;
    // 사용자가 허락해 지금 도는 명령. 끝나면 지우며, 도는 동안의 인터넷 연결은 다시 묻지 않는다.
    const permitted = new Set<string>();
    // 글자 조각마다 두뇌가 저장하지 않도록 0.1초씩 모아 보낸다.
    let pending = '', timer: NodeJS.Timeout | undefined, wrote = false;
    const flush = () => { clearTimeout(timer); timer = undefined; if (pending && !stopped) emit({ type: 'text', text: pending }); pending = ''; };
    const write = (text: string) => { wrote = true; pending += text; timer ??= setTimeout(flush, 100); };
    const stop = () => { flush(); stopped = true; if (child) processes.stop(child); abortController.abort(); };
    const run = async (sessionId: string | undefined): Promise<void> => {
      try {
        if (!executable) throw new Error('claude를 찾지 못했습니다. Claude Code를 설치하고 터미널에서 로그인한 뒤 앱을 다시 열어 주세요.');
        // 파일을 훑지 않고 이름 규칙으로 닫는다. 샌드박스는 실제 경로로 판정하므로 바로 가기도 막힌다.
        const secrets = [...secretNames, ...(input.policy?.secrets ?? [])].flatMap(p => [join(input.projectPath, p), join(input.projectPath, '**', p)]);
        let finished = false;
        let streamedBlock = false;
        for await (const message of query({ prompt: (async function* () { yield { type: 'user' as const, message: { role: 'user' as const, content: input.prompt }, parent_tool_use_id: null }; })(), options: {
          cwd: input.projectPath, pathToClaudeCodeExecutable: executable, env,
          model: 'claude-opus-5-6', settingSources: [], strictMcpConfig: true, mcpServers: { office },
          tools: developer ? ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'] : ['Read', 'Grep', 'Glob'], permissionMode: 'default', includePartialMessages: true,
          ...(sessionId ? { resume: sessionId } : {}), abortController,
          systemPrompt: developer ? '당신은 개발 직원입니다. 맡은 프로젝트 파일을 고치고 시험한 결과를 한국어로 짧게 보고하세요. 명령은 한 번에 하나씩 단순하게 실행하고, 명령 설명(description)에는 왜 필요한지 쉬운 한국어로 적으세요. 원격 저장소에 올릴 때는 Bash 대신 mcp__office__push 도구를 쓰세요. 도구가 거절되면 우회하지 말고 까닭을 보고하세요.' : '당신은 이 프로젝트의 팀장입니다. 한국어로 짧고 쉽게 답하세요. 화면이 마크다운을 그리지 못하므로 별표, 백틱, 표 없이 보통 글로 쓰세요. 프로젝트 파일을 읽어 답할 수 있지만 파일을 고칠 수 없습니다. 파일 수정, 시험, 커밋, 설치, 삭제처럼 고치거나 명령을 실행할 일은 모두 mcp__office__develop 도구로 개발에게 맡기세요. 조심할 일은 앱이 사용자에게 직접 허락을 물으니 미리 묻지 말고 맡기세요. 개발 결과를 받은 뒤 사용자에게 보고하세요. 접근이 막히면 막혔다고 말하세요.',
          settings: {
            autoMemoryEnabled: false,
            permissions: { deny: secrets.map(p => `Read(/${p})`) },
            sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: false,
              filesystem: { denyRead: [homedir(), ...secrets],
                allowRead: [input.projectPath, dirname(dirname(process.execPath)), join(homedir(), '.gitconfig'), join(homedir(), '.npm')],
                denyWrite: ['config', 'hooks'].map(p => join(input.projectPath, '.git', p)),
                allowWrite: developer ? [join(homedir(), '.npm')] : [] } },
          },
          hooks: { PreToolUse: [{ hooks: [async hook => {
            if (hook.hook_event_name !== 'PreToolUse') return {};
            const result = inspect(hook.tool_name, hook.tool_input as Record<string, unknown>);
            if (result.decision.allowed) {
              const tool = ({ Read: '파일 읽는 중', Grep: '파일 찾는 중', Glob: '파일 찾는 중', Edit: '파일 고치는 중', Write: '파일 쓰는 중', Bash: '명령 실행 중', mcp__office__develop: '개발에게 맡기는 중', mcp__office__push: '원격 저장소에 올리는 중' } as Record<string, string>)[hook.tool_name] ?? '작업 중';
              const target = (hook.tool_input as Record<string, unknown>).command ?? (hook.tool_input as Record<string, unknown>).file_path ?? (hook.tool_input as Record<string, unknown>).path ?? '.';
              emit({ type: 'activity', text: `${tool}: ${target}` });
            }
            return { hookSpecificOutput: { hookEventName: 'PreToolUse',
              permissionDecision: result.decision.mode ?? (result.decision.allowed ? 'allow' : 'deny'), permissionDecisionReason: result.decision.reason,
              ...(result.updatedInput ? { updatedInput: result.updatedInput } : {}),
            } };
          }] }],
            ...Object.fromEntries((['PostToolUse', 'PostToolUseFailure'] as const).map(event => [event, [{ hooks: [async (_hook: unknown, id?: string) => { if (id) permitted.delete(id); return {}; }] }]])) },
          canUseTool: async (name, args, { signal, toolUseID }) => {
            if (name === 'SandboxNetworkAccess' && permitted.size) return { behavior: 'allow', updatedInput: args };
            const result = await input.authorize?.(name, args, signal) ?? { allowed: false, reason: '허락을 확인할 수 없습니다.' };
            if (result.allowed && name === 'Bash') permitted.add(toolUseID);
            return result.allowed ? { behavior: 'allow', updatedInput: inspect(name, args).updatedInput ?? args } : { behavior: 'deny', message: result.reason };
          },
          spawnClaudeCodeProcess: options => {
            child = processes.spawn(options.command, options.args, { cwd: options.cwd, env: options.env });
            if (stopped) processes.stop(child);
            return child;
          },
        } })) {
          if (stopped) break;
          if ('session_id' in message && message.session_id) emit({ type: 'session', sessionId: message.session_id });
          if (message.type === 'stream_event') {
            if (message.event.type === 'message_start') streamedBlock = false;
            // 파일을 읽기 전과 뒤의 말이 붙지 않게 띄운다.
            if (message.event.type === 'content_block_start' && message.event.content_block.type === 'text' && wrote) write('\n\n');
            if (message.event.type === 'content_block_delta' && message.event.delta.type === 'text_delta') {
              streamedBlock = true; write(message.event.delta.text);
            }
          }
          if (message.type === 'assistant' && !streamedBlock) {
            for (const block of message.message.content) if (block.type === 'text') write(block.text);
          }
          if (message.type === 'result') {
            finished = true; flush();
            if (message.subtype === 'success' && !message.is_error) emit({ type: 'done' });
            else if (sessionId && lostSession(message.subtype === 'success' ? message.result : message.errors.join('\n'))) return await run(undefined);
            else emit({ type: 'failed', reason: friendlyFailure(message.subtype === 'success' ? message.result : message.errors.join('\n'), developer ? '개발' : '팀장') });
          }
        }
        if (!finished && !stopped) emit({ type: 'failed', reason: `${developer ? '개발' : '팀장'}과의 연결이 끊겼습니다. 다시 말해 주세요.` });
      } catch (error) {
        flush();
        const reason = error instanceof Error ? error.message : String(error);
        if (!stopped && sessionId && lostSession(reason)) return await run(undefined);
        if (!stopped) emit({ type: 'failed', reason: friendlyFailure(reason, developer ? '개발' : '팀장') });
      } finally { if (child) processes.stop(child); }
    };
    void run(input.sessionId);
    return { stop };
  } };
}
