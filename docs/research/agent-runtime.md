# 앱에서 Claude Code와 Codex를 실행하고 진행 상태를 받는 방법

- 조사일: 2026-12-23. 이슈 [#2](https://github.com/kangsinbeom/space/issues/2)의 답이다.
- 대조한 버전: Claude Code 2.1.356, Codex CLI 0.177.4
- 1차 출처만 사용(공식 문서, 공식 저장소 소스, 약관, 설치된 도움말). 조사 Codex · 확인 Claude
- 표시: ✅ 출처를 열어 확인 · 🧪 짧게 실행해 확인 · ⚠️ 출처의 말이 애매하거나 서로 다름 · ❓ 확인하지 못함 · 💡 출처에서 끌어낸 설계 판단(실행해 보지 않음)
- 갱신일이 적히지 않은 문서가 대부분이다. 날짜가 있는 것만 본문에 적었다.

## 요약

1. **붙이는 방법**: Claude Code는 Agent SDK(스트리밍 입력), Codex는 `codex app-server`(stdio)가 맞다. 둘 다 진행 상태, 대화 이어 가기, 도중 지시, 중단, 허락 요청을 지원한다.
2. **`codex exec`와 Codex TypeScript SDK로는 허락 버튼을 만들 수 없다.** 승인 요청이 오면 바로 거절한다.
3. **허락은 기본값에 맡기면 샌다.** Claude의 `acceptEdits`는 작업 폴더 안의 `rm`을 묻지 않고 실행한다. Codex의 `workspace-write`도 폴더 안 삭제를 대체로 묻지 않는다. "먼저 물어봄" 목록은 앱이 직접 걸어야 한다.
4. **구독 로그인**: 두 회사 모두 본인이 자기 컴퓨터에서 쓰는 길은 있다. 다만 "직접 만든 개인용 앱"을 콕 집어 허용한 문장은 없어 애매한 부분이 남는다. 앱에 자체 로그인 화면을 만들거나 남에게 배포하면 조건이 달라진다.
5. **직원 5명이 한 구독 한도를 나눠 쓴다.** 직원마다 한도가 따로 생기지 않는다.

## 쉬운 말 풀이

- **세션 / thread**: 직원 한 명과의 대화 한 줄기. Claude는 세션, Codex는 thread라고 부른다.
- **turn**: 지시 하나를 받고 답을 마칠 때까지의 한 차례
- **콜백**: 도구를 쓰기 직전에 앱의 함수를 불러 "해도 되나?"를 묻는 것
- **훅**: 정해진 순간마다 자동으로 불리는 검사 함수
- **샌드박스**: 명령이 건드릴 수 있는 파일과 네트워크를 운영체제가 막아 주는 울타리
- **stdio**: 앱과 프로그램이 표준 입출력으로 한 줄씩 주고받는 방식

## 1. 실행 방법과 실시간 진행 상태

### Claude Code

- ✅ 공식 방법은 `claude -p`와 Agent SDK(TypeScript, Python)다. SDK는 `claude` 프로그램을 자식으로 띄워 stdio로 대화한다. "the SDK spawns a separate `claude` CLI process and talks to it over stdio" ([Hosting](https://code.claude.com/docs/en/agent-sdk/hosting))
- ✅ TypeScript SDK에는 플랫폼별 Claude Code 실행 파일이 들어 있어 보통 따로 설치하지 않아도 된다. 따라서 SDK와 터미널의 버전이 다를 수 있다. ([TypeScript](https://code.claude.com/docs/en/agent-sdk/typescript))
- ✅ `claude -p`의 실시간 형식은 `--output-format stream-json`이다. `--input-format stream-json`으로 입력도 계속 넣을 수 있다. (설치된 도움말)

| 화면에 보일 것 | 받는 메시지 |
| --- | --- |
| 시작 | `system` / `init` (`session_id` 포함) |
| 글 | `assistant`. 글자 단위는 `includePartialMessages`를 켜면 `stream_event` |
| 도구 사용 | `assistant` 안의 `tool_use`. 결과는 `user` 안의 `tool_result` |
| 완료 | `result` / `success` (비용, 사용량, 거부된 도구 목록 포함) |
| 오류 | `result` / `error_during_execution`, `error_max_turns`, `error_max_budget_usd`, `error_max_structured_output_retries` |
| 한도 상태 | `rate_limit_event` |

✅ 종류와 `result` 값은 [TypeScript 문서](https://code.claude.com/docs/en/agent-sdk/typescript)에서, 🧪 `init`, `tool_use`, `tool_result`, `rate_limit_event`, `result`가 실제로 나오는 것은 짧은 실행에서 확인했다.

### Codex

| 방법 | 용도 | 이 앱에 |
| --- | --- | --- |
| `codex app-server` | "Use it when you want a deep integration inside your own product: authentication, conversation history, approvals, and streamed agent events." ([App Server](https://learn.chatgpt.com/docs/app-server)) | 맞음 |
| Codex SDK (TypeScript) | 자동화와 CI. 내부에서 `codex exec`를 실행한다. ([소스](https://github.com/openai/codex/blob/main/sdk/typescript/src/exec.ts)) | 허락 버튼 불가 |
| Codex SDK (Python) | app-server를 조종한다. ([SDK](https://learn.chatgpt.com/docs/codex-sdk)) | 가능하나 Python 필요 |
| `codex exec --json` | 비대화 실행. JSONL 이벤트 출력 | 허락 버튼 불가 |
| `codex mcp-server` | ✅ 제거됨. "have been removed. Use the Codex app server" ([SDK](https://learn.chatgpt.com/docs/codex-sdk)) | 쓰지 않음 |

- ✅ app-server는 JSON-RPC를 stdio로 한 줄씩 주고받는다. WebSocket은 "experimental and unsupported"이므로 stdio를 쓴다.
- ⚠️ 안정성 표시가 서로 다르다. 문서는 자체 앱 통합용으로 안내하고 안정 API와 실험 API를 나누지만, 설치된 `codex --help`는 app-server 전체를 `[experimental]`로 표시한다.
- ✅ `codex app-server generate-json-schema`가 설치된 버전에 맞는 형식을 만들어 준다. 아래 메서드 이름은 이것으로 대조했다.

| 화면에 보일 것 | 받는 알림 |
| --- | --- |
| 시작 / 끝 | `turn/started`, `turn/completed` (`completed`, `interrupted`, `failed`) |
| 글 | `item/agentMessage/delta` |
| 도구 사용 | `item/started`, `item/completed`의 `commandExecution`, `fileChange` 등. 출력은 `item/commandExecution/outputDelta` |
| 허락 대기 | `thread/status/changed`의 `activeFlags: ["waitingOnApproval"]` |
| 오류 | `turn/completed`의 `failed`와 `error.message` |
| 한도 상태 | `account/rateLimits/updated` |

✅ "Use `item/*` notifications as the source of truth for turn items."

## 2. 동시 실행, 이어 가기, 추가 지시, 중단

| | Claude Code | Codex app-server |
| --- | --- | --- |
| 동시 실행 | ✅ 세션마다 프로세스 하나. "Running N concurrent sessions takes N subprocesses" ([Hosting](https://code.claude.com/docs/en/agent-sdk/hosting)) | ✅ 서버 하나가 여러 thread를 관리하고 알림마다 `threadId`가 붙는다 |
| 이어 가기 | ✅ `resume`에 세션 ID. `continue`는 그 폴더의 최근 세션을 고르므로 직원이 여럿이면 쓰지 않는다 ([Sessions](https://code.claude.com/docs/en/agent-sdk/sessions)) | ✅ `thread/resume`에 thread ID |
| 갈라내기 | ✅ `forkSession`. 대화만 복사하고 파일은 복사하지 않는다 | ✅ `thread/fork` |
| 도중 지시 | ✅🧪 스트리밍 입력으로 보낸다. "A message you send during tool calls reaches Claude after those tool calls finish." ([Streaming input](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode)) | ✅ `turn/steer`. 진행 중인 turn이 없거나 `expectedTurnId`가 다르면 실패한다 |
| 중단 | ✅ `interrupt()`. 세션은 유지되고 `error_during_execution`으로 끝난다. 스트리밍 입력에서만 된다 | ✅ `turn/interrupt`. `interrupted`로 끝난다 |

- 🧪 실행한 확인: Claude에게 명령 두 개를 시키고 첫 명령 도중 "두 번째는 건너뛰라"고 보냈다. 첫 명령이 끝난 뒤 반영됐고, 두 번째 명령은 실행되지 않았다. 긴 명령 도중의 지시는 명령이 끝나야 읽힌다는 뜻이다. 급하면 중단하고 다시 지시한다.
- ✅ 같은 Claude 세션을 두 곳에서 동시에 이어 가면 "both write to one transcript"이고 나중에 일부 메시지가 빠질 수 있다. ([Sessions](https://code.claude.com/docs/en/sessions))
- ❓ 동시에 몇 개까지 되는지 적은 공식 숫자는 두 쪽 모두 찾지 못했다. 직원 5명을 동시에 돌리는 시험도 하지 않았다.
- ❓ 중단이 이미 고친 파일을 되돌린다는 근거는 없다. 되돌리지 않는다고 보고 설계한다.

## 3. 특정 행동 전에 허락받거나 차단하기

### Claude Code

✅ 판정 순서 ([Permissions](https://code.claude.com/docs/en/agent-sdk/permissions)): 훅 → 금지 규칙(deny) → 물어보기 규칙(ask) → 권한 모드 → 허용 규칙(allow) → `canUseTool` 콜백

- ✅ `canUseTool`이 앱의 허락 창이다. "A tool call that needs approval or an answer waits until your callback returns." ([User input](https://code.claude.com/docs/en/agent-sdk/user-input)) ❓ 이 대기의 시간 제한 숫자는 찾지 못했다.
- ✅ 앞 단계에서 허용되면 `canUseTool`은 불리지 않는다. 물어보기 규칙에 걸린 일은 `bypassPermissions`에서도 콜백으로 온다.
- ✅ **`acceptEdits` 모드는 작업 폴더 안의 `rm`, `rmdir`, `mv`, `cp`, `sed`를 묻지 않고 실행한다.** 파일 삭제를 물어보려면 ask 규칙이나 훅이 필요하다.
- ✅ Bash 규칙은 글자를 맞춰 보는 방식이라 "isn't a security boundary"다. `Bash(rm *)`는 `/bin/rm`이나 `bash -c 'rm …'`을, `Bash(git push *)`는 `git -C . push`를 놓친다. ([Permissions](https://code.claude.com/docs/en/permissions))
- ✅ 모든 도구 사용을 보려면 `PreToolUse` 훅을 쓴다. SDK 콜백 훅은 기본 600초이고 시간이 넘으면 **차단**한다. 설정 파일에 적는 명령 훅은 시간이 넘어도 **통과**한다(`onFailure: "block"`으로 바꿀 수 있음). ([SDK hooks](https://code.claude.com/docs/en/agent-sdk/hooks), [Hooks](https://code.claude.com/docs/en/hooks))
- ✅ 사용자가 오래 자리를 비우면 훅에서 `defer`를 돌려주고 프로세스를 끝낸 뒤 나중에 이어 갈 수 있다.
- ✅ 비밀 파일: `Read` 금지 규칙은 Claude의 파일 도구에 적용된다. 셸 명령까지 막으려면 샌드박스의 읽기 차단을 함께 쓴다. 샌드박스는 기본으로 꺼져 있고, 문서는 이것도 "isn't a security boundary"라고 적는다. ([Sandboxing](https://code.claude.com/docs/en/sandboxing))

### Codex

- ✅ 승인 요청은 `item/commandExecution/requestApproval`과 `item/fileChange/requestApproval`로 앱에 온다. 답은 `accept`, `acceptForSession`, `decline`, `cancel`이고, 명령에는 규칙을 고치는 답도 있다. ([App Server](https://learn.chatgpt.com/docs/app-server))
- ✅ **`approvalsReviewer: "user"`를 명시해야 한다.** 설치된 스키마는 "Eligible OpenAI sessions default to `auto_review`"라고 적는다. `auto_review`면 사용자 대신 다른 에이전트가 승인한다.
- ✅ `exec`는 승인을 받지 못한다. "immediately rejects approval requests it receives" ([소스, 0.177.4](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/exec/src/approval_warning.rs))
- ✅ `on-request`는 샌드박스 안에서 되는 일은 묻지 않는다. "commands allowed by the sandbox can run without approval" ([Approvals](https://learn.chatgpt.com/docs/agent-approvals-security))
- ✅ `workspace-write`에서 `.git`은 읽기 전용이고 네트워크는 기본으로 꺼져 있다. 그래서 커밋, 푸시, 대부분의 패키지 설치는 샌드박스에 걸린다. 이것이 승인 요청으로 바뀔지는 모델이 요청하느냐에 달려 있으므로 규칙도 함께 건다.
- ✅ 규칙 파일의 `prefix_rule`은 `prompt`(묻기)와 `forbidden`(차단)을 지원한다. 문서는 규칙을 "experimental"로 표시하고 샌드박스 밖 명령용으로 설명한다. ⚠️ 0.177.4 소스에서는 `prompt` 규칙에 걸리면 샌드박스 안의 명령도 승인 대상이 된다. 실행해 보지는 않았다. ([Rules](https://learn.chatgpt.com/docs/agent-configuration/rules), [소스](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/exec_policy.rs))
- ✅ 소스에서 따로 위험하다고 보는 삭제는 강제 옵션이 붙은 `rm`(`rm -f` 등)이다. ([소스](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/shell-command/src/command_safety/is_dangerous_command.rs)) 그냥 `rm`이나 패치를 통한 삭제는 폴더 안이면 묻지 않을 수 있다.
- ✅ 훅은 `deny`로 차단할 수 있지만 `ask`는 지원하지 않는다. 훅이 오류나 시간 초과로 실패하면 도구가 실행될 수 있고, 사용자가 신뢰한 훅만 실행된다. 문서는 "a useful guardrail, not a complete enforcement boundary"라고 적는다. ([Hooks](https://learn.chatgpt.com/docs/hooks))
- ✅ 비밀 파일은 권한 프로필의 `"**/*.env" = "deny"`로 읽기까지 막을 수 있다. 베타이고 예전 `sandbox_mode` 설정과 함께 쓸 수 없다. ([Permissions](https://learn.chatgpt.com/docs/permissions))

### 이 앱에 옮기면 💡

| 행동 | Claude 직원 | Codex 직원 |
| --- | --- | --- |
| 파일 수정 | `acceptEdits` 또는 콜백에서 자동 허용 | `workspace-write` |
| 읽기만 하는 직원 | `tools`에서 편집 도구를 빼고 Bash는 콜백에서 판정 | `read-only` |
| 커밋, 푸시, 설치 | ask 규칙 + `PreToolUse` 콜백 훅 | `prompt` 규칙 + 샌드박스 |
| 파일 삭제 | ask 규칙 + `PreToolUse` 콜백 훅 | 확실한 기본 수단이 없음. `read-only`로 두고 모든 수정 요청을 앱이 받아 삭제가 아닌 것만 자동 승인하는 방법을 시험해야 함 |
| 비밀 파일 | `Read` 금지 규칙 + 샌드박스 읽기 차단 | 권한 프로필 `deny` |

스크립트 안에서 일어나는 삭제(예: Python 코드)는 두 쪽 모두 명령 글자만 보고는 알 수 없다. "삭제는 반드시 묻는다"는 약속은 도구가 직접 하는 삭제까지로 잡는 것이 정직하다.

## 4. 구독 로그인, 약관, 한도와 비용

법률 판단이 아니라 공식 문구를 옮긴 것이다.

### Claude (Pro, Max 등)

- ✅ 구독으로 SDK를 쓰는 것을 전제한 문구가 있다.
  - "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK." ([Legal](https://code.claude.com/docs/en/legal-and-compliance))
  - "when you're signed in with your Claude plan, the Claude Agent SDK and `claude -p` still draw from your subscription limits." (2026-10-07 고지, [도움말](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan), 페이지 날짜 2026-10-30)
  - "We've paused the previously-announced changes to Claude Agent SDK usage." (2026-06-15 고지, 같은 글) 멈춘 것이므로 다시 바뀔 수 있다.
- ✅ 제한하는 문구도 있다.
  - "Developers building products or services … including those using the Agent SDK, should use API key authentication" (Legal)
  - "Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users." (Legal)
  - "developers may not collect, store, or intermediate Claude.ai credentials or session tokens" (Legal)
- ✅ 예외를 밝힌 문구: "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription" (Legal)
- ✅ [소비자 약관](https://www.anthropic.com/legal/consumer-terms)(2025-10-08 시행)은 API 키를 쓰거나 "당사가 이를 명시적으로 허용하는 경우를 제외하고" 봇이나 스크립트를 통한 자동 접속을 금지한다.
- ⚠️ **판단**: 만든 사람과 쓰는 사람이 같고, 고치지 않은 Claude Code에 Anthropic의 원래 방식으로 로그인한다면 문구와 어긋나는 곳을 찾지 못했다. 그러나 "혼자 쓰는 자작 앱"을 직접 허용한 문장도 없다. 개발자에게 API 키를 권하는 문장이 개인 앱에도 걸리는지는 애매하다.
- ✅ 한도: Pro와 Max는 5시간 한도와 주간 한도가 있고 Claude와 Claude Code가 함께 쓴다. ([도움말](https://support.claude.com/en/articles/11145838-using-claude-code-with-your-pro-or-max-plan))
- ✅ 한도를 넘으면 멈춘다. 사용 크레딧을 켜 두면 표준 API 요금으로 이어진다. ([도움말](https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans))
- ✅ API 키로 쓰면 구독과 별도로 과금된다. Max는 매달 $100, Ultra는 $200의 API 크레딧을 신청해 받을 수 있고 Pro는 대상이 아니다. ([도움말](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans))

### Codex (ChatGPT 플랜)

- ✅ "Sign in with ChatGPT for subscription access" ([Auth](https://learn.chatgpt.com/docs/auth))
- ✅ app-server 문서: "If you've built a local or open-source application using Codex app-server authentication, you can continue using it, though we recommend migrating to Sign in with ChatGPT" / "App-server authentication has never been permitted for commercial or hosted services." ([App Server](https://learn.chatgpt.com/docs/app-server#auth-endpoints))
- ⚠️ **판단**: 로컬 앱은 허용 쪽이다. 다만 "이미 만들었다면 계속 써도 된다"는 표현이라 새로 만드는 앱에는 애매하다. OpenAI가 권하는 새 길은 [Sign in with ChatGPT의 플랜 사용](https://developers.openai.com/siwc/token-sharing-open-source)이다. "open-source and locally hosted apps"용이고 app-server와 이어 쓰는 방법도 있지만, 미리보기라 [도구와 기능 제한](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)이 있다.
- ✅ 프로그램으로 돌리는 CLI 작업에는 API 키를 권한다. "API keys are still the recommended default for automation." (Auth)
- ✅ [이용약관](https://openai.com/policies/row-terms-of-use/)(2026-01-01 시행)은 "Automatically or programmatically extract data or Output"과 한도 우회, 계정 공유를 금지한다. ⚠️ 공식 app-server 사용이 첫 조항과 어떻게 맞물리는지 설명한 문구는 찾지 못했다.
- ✅ 한도: Plus는 5시간과 주간, Pro는 주간만 있다. ChatGPT와 Codex가 함께 쓴다. ([도움말](https://help.openai.com/en/articles/20001625-understanding-chatgpt-and-codex-shared-usage-limits))
- ✅ 한도를 넘으면 가진 크레딧을 자동으로 쓸 수 있다. "A saved instruction can't add an approval step before Codex uses credits." ([요금표](https://help.openai.com/en/articles/12642688-chatgpt-rate-card-for-plus-pro-and-business))

## 설계를 바꿀 만한 제약

1. Codex 직원은 `app-server`로 붙인다. 허락이 필요 없는 읽기 전용 직원만 `exec`로도 된다.
2. 허락 목록을 앱 한곳에 두고 두 도구의 요청을 같은 "허락 대기" 형태로 바꾸는 층이 필요하다.
3. "파일은 개발만 고친다"와 "삭제는 먼저 묻는다"를 지키기에는 Claude 쪽 수단이 더 분명하다. 개발 직원을 Codex로 하면 삭제 확인을 먼저 시험해야 한다.
4. 테스트 직원은 프로그램을 실행하므로 읽기 전용 샌드박스로는 막히는 시험이 있을 수 있다. 쓰기를 허용하면 원본도 고칠 수 있게 된다.
5. 직원별 세션 ID를 앱이 저장하고, 같은 세션을 두 곳에서 동시에 열지 않게 한다.
6. 진행 중 지시는 바로 반영되지 않을 수 있다. 화면에 "전달됨"과 "읽음"을 나누거나 "중단하고 지시"를 따로 둔다.
7. 앱에 Claude나 ChatGPT의 토큰을 저장하지 않는다. 로그인은 각 도구의 원래 방식에 맡긴다.
8. 한도 상태를 화면에 보이고, 원하지 않는 초과 비용은 각 서비스 설정에서 미리 막는다.

## 확인하지 못한 것

- ❓ 직원 5명을 동시에 돌렸을 때의 안정성과 한도 소모 속도
- ❓ Codex의 승인 요청 왕복, `prompt` 규칙, 권한 프로필의 실제 동작(문서, 스키마, 소스만 확인)
- ❓ Claude `canUseTool`과 샌드박스 읽기 차단의 실제 동작(문서만 확인)
- ❓ 두 회사가 개인 자작 앱의 구독 사용을 어떻게 보는지에 대한 직접 답변
