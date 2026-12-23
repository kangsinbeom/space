import { query } from '@anthropic-ai/claude-agent-sdk';
import { homedir } from 'node:os';
import type { Runner } from './types.js';
import { inspectTool } from './guard.js';
import type { createProcesses } from './processes.js';

export function friendlyFailure(message: string): string {
  if (/not logged in|\/login|authenticat|oauth|invalid api key|\b401\b/i.test(message))
    return 'Claude에 로그인해야 합니다. 터미널에서 claude를 열어 로그인한 뒤 다시 말해 주세요.';
  return `팀장이 답하지 못했습니다: ${message}`;
}
// Claude Code가 오래된 대화를 지우면 이어 갈 수 없다. 그때는 새 대화로 답한다(화면의 기록은 남는다).
const lostSession = (message: string) => /no conversation found/i.test(message);
export function createClaudeRunner({ executable, env, processes }: {
  executable?: string; env: NodeJS.ProcessEnv; processes: ReturnType<typeof createProcesses>;
}): Runner {
  return { start(input, emit) {
    const abortController = new AbortController();
    let child: ReturnType<typeof processes.spawn> | undefined;
    let stopped = false;
    // 글자 조각마다 두뇌가 저장하지 않도록 0.1초씩 모아 보낸다.
    let pending = '', timer: NodeJS.Timeout | undefined, wrote = false;
    const flush = () => { clearTimeout(timer); timer = undefined; if (pending && !stopped) emit({ type: 'text', text: pending }); pending = ''; };
    const write = (text: string) => { wrote = true; pending += text; timer ??= setTimeout(flush, 100); };
    const stop = () => { flush(); stopped = true; if (child) processes.stop(child); abortController.abort(); };
    const run = async (sessionId: string | undefined): Promise<void> => {
      try {
        if (!executable) throw new Error('claude를 찾지 못했습니다. Claude Code를 설치하고 터미널에서 로그인한 뒤 앱을 다시 열어 주세요.');
        let finished = false;
        let streamedBlock = false;
        for await (const message of query({ prompt: input.prompt, options: {
          cwd: input.projectPath, pathToClaudeCodeExecutable: executable, env,
          model: 'claude-opus-5-6', settingSources: [], strictMcpConfig: true, mcpServers: {},
          tools: ['Read', 'Grep', 'Glob'], includePartialMessages: true,
          ...(sessionId ? { resume: sessionId } : {}), abortController,
          systemPrompt: '당신은 이 프로젝트의 팀장입니다. 한국어로 짧고 쉽게 답하세요. 화면이 마크다운을 그리지 못하므로 별표, 백틱, 표 없이 보통 글로 쓰세요. 프로젝트 파일을 읽어 답할 수 있지만 파일을 고칠 수 없습니다. 접근이 막히면 막혔다고 말하세요.',
          settings: {
            autoMemoryEnabled: false,
            sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: false,
              filesystem: { denyRead: [homedir()], allowRead: [input.projectPath] } },
          },
          hooks: { PreToolUse: [{ hooks: [async hook => {
            if (hook.hook_event_name !== 'PreToolUse') return {};
            const result = inspectTool(input.projectPath, hook.tool_name, hook.tool_input as Record<string, unknown>);
            if (result.decision.allowed) {
              const tool = hook.tool_name === 'Read' ? '파일 읽는 중' : '파일 찾는 중';
              const target = (hook.tool_input as Record<string, unknown>).file_path ?? (hook.tool_input as Record<string, unknown>).path ?? '.';
              emit({ type: 'activity', text: `${tool}: ${target}` });
            }
            return { hookSpecificOutput: { hookEventName: 'PreToolUse',
              permissionDecision: result.decision.allowed ? 'allow' : 'deny', permissionDecisionReason: result.decision.reason,
              ...(result.updatedInput ? { updatedInput: result.updatedInput } : {}),
            } };
          }] }] },
          canUseTool: async () => ({ behavior: 'deny', message: '이 앱에서는 추가 도구 사용을 허용하지 않습니다.' }),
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
            else emit({ type: 'failed', reason: friendlyFailure(message.subtype === 'success' ? message.result : message.errors.join('\n')) });
          }
        }
        if (!finished && !stopped) emit({ type: 'failed', reason: '팀장과의 연결이 끊겼습니다. 다시 말해 주세요.' });
      } catch (error) {
        flush();
        const reason = error instanceof Error ? error.message : String(error);
        if (!stopped && sessionId && lostSession(reason)) return await run(undefined);
        if (!stopped) emit({ type: 'failed', reason: friendlyFailure(reason) });
      } finally { if (child) processes.stop(child); }
    };
    void run(input.sessionId);
    return { stop };
  } };
}
