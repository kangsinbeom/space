import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { dirname, join, resolve, relative } from 'node:path';
import { mkdtempSync, rmSync, lstatSync, realpathSync, readdirSync } from 'node:fs';
import { testOutputPaths } from '../brain/snapshots.js';
import { limitFailure, resetTime, limitBlocks, busyServer } from './limits.js';
import { models } from '../models.js';
import { defaultModels, employeeNames } from './types.js';
import { homedir, tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Runner } from './types.js';
import { inspectTool, pushForm, secretNames } from './guard.js';
import type { createProcesses } from './processes.js';

// 프로젝트를 cwd로 주면 기본 쓰기 권한이 생기므로 테스트는 별도 임시 폴더에서 시작한다.
// 결과 폴더가 원본이나 다른 프로젝트를 가리키는 링크라면 쓰기 권한을 열지 않는다.
export function testWritablePaths(root: string) {
  return testOutputPaths.map(path => join(root, path)).filter(path => {
    for (let parent = path; relative(root, parent) !== ''; parent = dirname(parent)) {
      try { if (lstatSync(parent).isSymbolicLink() || realpathSync(parent) !== parent) return false; }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return false; }
    }
    return true;
  });
}

export function testProtectedPaths(root: string) {
  const paths: string[] = [];
  function visit(folder: string) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name), local = relative(root, path);
      if (testOutputPaths.includes(local) && !entry.isSymbolicLink()) continue;
      if (testOutputPaths.some(output => output.startsWith(local + '/')) && entry.isDirectory()) visit(path);
      else paths.push(path);
    }
  }
  visit(root); return paths;
}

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
    const tester = input.role === 'tester';
    const reader = input.role === 'researcher' || input.role === 'reviewer';
    const who = employeeNames[input.role ?? 'leader'];
    const testDirectory = tester ? mkdtempSync(join(tmpdir(), 'space-test-')) : undefined;
    const inspect = (name: string, args: Record<string, unknown>) => {
      const result = (input.inspect ?? ((tool, args) => inspectTool(input.projectPath, tool, args, input.role, input.policy)))(name, args);
      if (!tester || (!result.decision.allowed && result.decision.mode !== 'ask')) return result;
      if (name === 'Bash') return { ...result, updatedInput: { ...args, command: `cd '${input.projectPath.replaceAll("'", "'\\''")}' && ${args.command}` } };
      if (name === 'Read') return { ...result, updatedInput: { ...args, file_path: resolve(input.projectPath, String(args.file_path)) } };
      if (['Grep', 'Glob'].includes(name)) return { ...result, updatedInput: { ...args, ...result.updatedInput, path: resolve(input.projectPath, String(args.path ?? '.')) } };
      return result;
    };
    const reply = (text: string) => ({ content: [{ type: 'text' as const, text }] });
    const office = createSdkMcpServer({ name: 'office', version: '1', tools: [...(developer ? [tool('push', '허락을 받아 원격 저장소에 올립니다. command는 "git push 원격 가지" 꼴입니다.', { command: z.string(), description: z.string() }, async ({ command }) => {
        if (stopped || !pushForm.test(command)) return reply('올리지 않았습니다.');
        // 로그인 정보는 울타리 안에서 읽을 수 없으므로 허락받은 이 한 가지 꼴만 앱이 실행한다. 저장소의 훅은 부르지 않는다.
        return new Promise(resolve => execFile('git', ['-c', 'core.hooksPath=/dev/null', ...command.split(' ').slice(1)], { cwd: input.projectPath, env: { ...env, GIT_TERMINAL_PROMPT: '0' }, timeout: 120_000, signal: abortController.signal },
          (error, stdout, stderr) => resolve(reply(`${error ? '실패' : '성공'}\n${stdout}${stderr}`))));
      })] : []), ...[tool('report', '작업의 통과 여부와 짧은 요약, 문제 목록을 보고합니다.', { passed: z.boolean(), summary: z.string(), problems: z.array(z.string()).describe('이번 작업에서 고쳐야 할 문제만. 없으면 빈 목록'), learned: z.string().describe('다음 작업에 필요한 배운 점. 비밀값을 쓰지 말고 없으면 빈 글') }, async value => reply(input.report?.(value) ?? '보고를 받을 수 없습니다.'))], ...(!developer && !tester && !reader ? [tool('question', '사용자에게 되묻고 답을 기다립니다.', { text: z.string().min(1) }, async ({ text }) => reply(input.question?.(text) ?? '질문을 받을 수 없습니다.')), tool('plan', '작업 목록을 두뇌에 넘깁니다. 도구는 검사 후 바로 돌아오며 이번 차례가 끝나면 직원들이 시작합니다.', { tasks: z.array(z.object({ employee: z.enum(['leader', 'researcher', 'developer', 'tester', 'reviewer']), title: z.string(), prompt: z.string(), modifiesCode: z.boolean(), difficulty: z.enum(['easy', 'normal']).describe('쉬움: 간단한 수정·단순 찾기. 보통: 원인이 어려운 시험·위험한 수정 검토·복잡한 작업') })) }, async ({ tasks }) => reply(input.plan?.(tasks) ?? '계획을 받을 수 없습니다.'))] : [])] });
    const abortController = new AbortController();
    let child: ReturnType<typeof processes.spawn> | undefined;
    let stopped = false;
    // 사용자가 허락해 지금 도는 명령. 끝나면 지우며, 도는 동안의 인터넷 연결은 다시 묻지 않는다.
    const permitted = new Set<string>();
    // 글자 조각마다 두뇌가 저장하지 않도록 0.1초씩 모아 보낸다.
    let pending = '', timer: NodeJS.Timeout | undefined, wrote = false;
    const flush = () => { clearTimeout(timer); timer = undefined; if (pending && !stopped) emit({ type: 'text', text: pending }); pending = ''; };
    const write = (text: string) => { wrote = true; pending += text; timer ??= setTimeout(flush, 100); };
    const inputs: SDKUserMessage[] = [];
    let wake: (() => void) | undefined;
    const sent = new Set<string>();
    const send = (messageId: string, text: string) => {
      if (stopped) return;
      sent.add(messageId);
      inputs.push({ type: 'user', uuid: messageId as `${string}-${string}-${string}-${string}-${string}`, message: { role: 'user', content: text }, parent_tool_use_id: null }); wake?.();
    };
    const stop = () => { wake?.(); flush(); stopped = true; if (child) processes.stop(child); abortController.abort(); };
    const run = async (sessionId: string | undefined): Promise<void> => {
      try {
        if (!executable) throw new Error('claude를 찾지 못했습니다. Claude Code를 설치하고 터미널에서 로그인한 뒤 앱을 다시 열어 주세요.');
        // 파일을 훑지 않고 이름 규칙으로 닫는다. 샌드박스는 실제 경로로 판정하므로 바로 가기도 막힌다.
        const secrets = [...secretNames, ...(input.policy?.secrets ?? [])].flatMap(p => [join(input.projectPath, p), join(input.projectPath, '**', p)]);
        let finished = false;
        let ending: NodeJS.Timeout | undefined;
        let streamedBlock = false;
        for await (const message of query({ prompt: (async function* () {
          yield { type: 'user' as const, message: { role: 'user' as const, content: input.prompt }, parent_tool_use_id: null };
          while (!stopped) {
            if (!inputs.length) await new Promise<void>(resolve => { wake = resolve; });
            wake = undefined;
            while (inputs.length && !stopped) yield inputs.shift()!;
          }
        })(), options: {
          cwd: testDirectory ?? input.projectPath, pathToClaudeCodeExecutable: executable, env,
          model: input.model && input.model !== models.default ? input.model : reader ? models.good : defaultModels[input.role ?? 'leader'], settingSources: [], strictMcpConfig: true, mcpServers: { office },
          tools: developer ? ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'] : tester ? ['Read', 'Grep', 'Glob', 'Bash'] : ['Read', 'Grep', 'Glob'], permissionMode: 'default', includePartialMessages: true,
          ...(sessionId ? { resume: sessionId } : {}), abortController,
          systemPrompt: developer ? '당신은 개발 직원입니다. 맡은 프로젝트 파일을 고치고 mcp__office__report 도구로 통과 여부, 짧은 요약, 문제 목록을 반드시 보고하세요. 명령은 한 번에 하나씩 단순하게 실행하고, 명령 설명(description)에는 왜 필요한지 쉬운 한국어로 적으세요. 원격 저장소에 올릴 때는 Bash 대신 mcp__office__push 도구를 쓰세요. 도구가 거절되면 우회하지 말고 까닭을 보고하세요.' : tester ? `당신은 테스트 직원입니다. 프로젝트는 ${input.projectPath}입니다. Bash는 프로젝트에서 실행됩니다. 프로그램을 직접 실행해 시험하고 mcp__office__report 도구로 통과 여부, 요약, 문제 목록을 반드시 보고하세요. 프로젝트에 이미 있는 시험 명령을 먼저 쓰세요. 이번 작업 때문에 생긴 문제만 problems에 적고, 전부터 있던 상관없는 실패는 summary에만 적으세요. 원본 파일은 어떤 방법으로도 고치지 마세요. 시험 결과물은 ${testOutputPaths.join(', ')} 또는 임시 폴더에만 쓰세요. 명령은 단순하게 실행하고 description에는 왜 필요한지 반드시 쉬운 한국어로 적으세요. Bash는 이미 프로젝트 폴더에서 시작하니 cd를 붙이지 마세요. 거절된 일을 우회하지 마세요.` : reader ? `당신은 ${who} 직원입니다. Read, Grep, Glob으로 읽기만 하세요. 파일 수정과 명령 실행, 네트워크 연결은 금지됩니다. mcp__office__report로 통과 여부, 요약, 문제 목록을 반드시 보고하세요.` : '당신은 이 프로젝트의 팀장입니다. 한국어로 짧고 쉽게 답하세요. 화면이 마크다운을 그리지 못하므로 별표, 백틱, 표 없이 보통 글로 쓰세요. 지시가 모호하면 계획 없이 mcp__office__question 도구로 사용자에게 되묻고 이번 차례를 마치세요. 필요한 직원만 골라 mcp__office__plan 도구로 순서대로 작업 목록(직원, 제목, 시킬 내용, 코드 수정 여부, 난이도 difficulty)을 넘기세요. 난이도는 쉬움(easy: 간단한 수정·단순 찾기), 보통(normal: 원인이 어려운 시험·위험한 검토·복잡한 작업) 중 고르세요. 직원은 researcher(조사), developer(개발), tester(테스트), reviewer(검토)를 쓸 수 있습니다. 조사와 검토는 읽기만 하며, 잇달아 배치하면 동시에 일합니다. 파일을 고치지 않고 읽어서 답할 수 있으면 직접 답하세요. 계획 도구는 바로 돌아옵니다. 계획을 받은 뒤 이번 차례를 끝내면 두뇌가 직원을 부릅니다. 실행 전에 따로 승인을 묻지 마세요. 같은 대화에 직원 결과가 오면 성공과 실패를 정확히 모아 사용자에게 보고하고 새 계획은 세우지 마세요. 접근이 막히면 막혔다고 말하세요.',
          // 차단 규칙과 샌드박스가 첫 순간부터 걸리게 시작 인자로 넘긴다. 설정에는 경로만 있고 비밀값은 없다.
          settingsDelivery: 'argv',
          settings: {
            autoMemoryEnabled: false,
            permissions: { deny: secrets.map(p => `Read(/${p})`) },
            sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: false,
              filesystem: { denyRead: [homedir(), ...secrets],
                allowRead: [input.projectPath, dirname(dirname(process.execPath)), join(homedir(), '.gitconfig'), join(homedir(), '.npm')],
                denyWrite: [...['config', 'hooks'].map(p => join(input.projectPath, '.git', p)), ...(tester ? testProtectedPaths(input.projectPath) : [])],
                allowWrite: developer ? [join(homedir(), '.npm')] : tester ? testWritablePaths(input.projectPath) : [] } },
          },
          hooks: { PreToolUse: [{ hooks: [async hook => {
            if (hook.hook_event_name !== 'PreToolUse') return {};
            const result = inspect(hook.tool_name, hook.tool_input as Record<string, unknown>);
            if (result.decision.allowed) {
              const tool = ({ Read: '파일 읽는 중', Grep: '파일 찾는 중', Glob: '파일 찾는 중', Edit: '파일 고치는 중', Write: '파일 쓰는 중', Bash: '명령 실행 중', mcp__office__plan: '계획을 넘기는 중', mcp__office__report: '결과를 보고하는 중', mcp__office__push: '원격 저장소에 올리는 중' } as Record<string, string>)[hook.tool_name] ?? '작업 중';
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
          clearTimeout(ending);
          if ('session_id' in message && message.session_id) emit({ type: 'session', sessionId: message.session_id });
          if ((message.type === 'assistant' || message.type === 'stream_event' || (message.type === 'result' && message.subtype === 'success' && !message.is_error)) && !('parent_tool_use_id' in message && message.parent_tool_use_id)) {
            const ids = 'user_message_uuids' in message ? message.user_message_uuids : 'user_message_uuid' in message && message.user_message_uuid ? [message.user_message_uuid] : [];
            for (const id of ids ?? []) if (sent.delete(id)) emit({ type: 'read', messageId: id });
          }
          if (message.type === 'stream_event') {
            if (message.event.type === 'message_start') streamedBlock = false;
            // 파일을 읽기 전과 뒤의 말이 붙지 않게 띄운다.
            if (message.event.type === 'content_block_start' && message.event.content_block.type === 'text' && wrote) write('\n\n');
            if (message.event.type === 'content_block_delta' && message.event.delta.type === 'text_delta') {
              streamedBlock = true; write(message.event.delta.text);
            }
          }
          if ((message.type === 'assistant' && message.error === 'rate_limit' && !busyServer(JSON.stringify(message.message.content))) || (message.type === 'system' && message.subtype === 'api_retry' && message.usage_limit)) {
            finished = true; flush(); emit({ type: 'limited', ...(message.type === 'system' ? resetTime(message.usage_limit?.resets_at) : {}) }); stop(); break;
          }
          if (message.type === 'assistant' && !streamedBlock) {
            for (const block of message.message.content) if (block.type === 'text') write(block.text);
          }
          if (message.type === 'rate_limit_event') {
            const info = message.rate_limit_info;
            emit({ type: 'limits', limits: { [info.rateLimitType ?? 'claude']: { status: info.status, ...(info.utilization !== undefined ? { usedPercent: info.utilization * 100 } : {}), ...(info.resetsAt !== undefined ? { resetsAt: info.resetsAt } : {}) } } });
          }
          if (message.type === 'rate_limit_event' && limitBlocks(message.rate_limit_info)) {
            finished = true; flush(); emit({ type: 'limited', ...resetTime(message.rate_limit_info.resetsAt) }); stop(); break;
          }
          if (message.type === 'result') {
            if (message.usage) emit({ type: 'usage', tokens: { input: message.usage.input_tokens, output: message.usage.output_tokens, cacheRead: message.usage.cache_read_input_tokens, cacheCreation: message.usage.cache_creation_input_tokens } });
            finished = true; flush();
            if (message.subtype === 'success' && !message.is_error) {
              // 끝나는 순간 들어온 지시는 다음 차례로 이어진다. 이어지지 않으면 잠시 뒤 끝낸다.
              if (sent.size) ending = setTimeout(() => emit({ type: 'done' }), 10_000); else emit({ type: 'done' });
            }
            else if (sessionId && lostSession(message.subtype === 'success' ? message.result : message.errors.join('\n'))) return await run(undefined);
            else emit(limitFailure(message.subtype === 'success' ? message.result : message.errors.join('\n')) ?? { type: 'failed', reason: friendlyFailure(message.subtype === 'success' ? message.result : message.errors.join('\n'), who) });
          }
        }
        if (!finished && !stopped) emit({ type: 'failed', reason: `${who}과의 연결이 끊겼습니다. 다시 말해 주세요.` });
      } catch (error) {
        flush();
        const reason = error instanceof Error ? error.message : String(error);
        if (!stopped && sessionId && lostSession(reason)) return await run(undefined);
        if (!stopped) emit(limitFailure(reason) ?? { type: 'failed', reason: friendlyFailure(reason, who) });
      } finally { if (child) processes.stop(child); if (testDirectory) rmSync(testDirectory, { recursive: true, force: true }); }
    };
    void run(input.sessionId);
    return { stop, send, alive: () => !stopped && (!child || processes.alive(child)) };
  } };
}
