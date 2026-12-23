# Mac 앱 제작 도구 비교

- 조사일: 2026-12-23. 이슈 [#3](https://github.com/kangsinbeom/space/issues/3)
- 1차 출처만 사용(공식 문서, 공식 저장소 소스, 명세, Apple 문서). 조사 Codex · 확인 Claude
- 표시: ✅ 출처를 직접 열어 같은 말을 확인함 · 🔧 이 Mac에서 직접 실행해 확인함 · ⚠️ 출처의 말이 조사 결과와 다름 · ❓ 확인하지 못함 · **추론** 출처를 바탕으로 한 판단이며 출처가 직접 한 말은 아님
- 출처 갱신일은 페이지에 적힌 경우만 맨 아래에 모았다. Electron, Tauri 문서 다수는 갱신일이 없다.
- 전제: 혼자 이 Mac(Apple Silicon, macOS 27.3)에서만 쓰고 배포하지 않는다. Node 24와 Xcode Command Line Tools가 있고 Rust와 전체 Xcode는 없다.

## 요약

1. 네 후보 모두 명령줄 프로그램을 여러 개 띄우고 출력을 실시간으로 받을 수 있다. 갈리는 점은 **Node용 SDK를 앱 안에서 바로 쓸 수 있느냐**이다. Electron과 로컬 Node 서버는 바로 되고, Tauri와 Swift는 별도 Node 프로그램을 붙이거나 명령줄 출력을 직접 해석해야 한다.
2. 2D 픽셀 맵에 필요한 기능은 Chromium과 WebKit 양쪽에 다 있다. 그림 기능만으로 탈락하는 후보는 없다.
3. **Electron은 42판부터 Mac 알림에 코드 서명이 필요하다.** 임시(ad-hoc) 서명만으로 알림이 뜨는지는 공식 문서에 없어 직접 시험해야 한다.
4. 새로 깔 것이 가장 많은 쪽은 Tauri(Rust)이다.
5. Finder나 Dock에서 연 앱은 터미널의 PATH를 받지 못한다. 어느 후보든 `claude`, `codex`를 찾는 처리가 필요하다.

| | Electron | Tauri 2 | 로컬 Node 서버 + 브라우저 앱 | Swift + WKWebView |
| --- | --- | --- | --- | --- |
| Node SDK 바로 사용 | 됨 (main 프로세스) | 안 됨. Node 프로그램을 따로 묶어 붙임 (추론) | 됨 (서버) | 안 됨. Node를 따로 실행 (추론) |
| 화면 엔진 | 앱에 든 Chromium | macOS의 WebKit | 고른 브라우저 | macOS의 WebKit |
| 가려졌을 때 화면 멈춤 끄기 | 공식 설정이 가려짐까지 다룸 | 설정은 있으나 가려짐은 보장 문구 없음 | 앱에서 끄는 방법은 조사하지 않음 | Tauri와 같음 |
| Mac 알림 | 서명 필요 | 플러그인 있음. 서명 조건 언급 없음 | 웹 앱 알림 | 직접 작성 |
| 새로 설치할 것 | npm 패키지 | Rust + npm 패키지 | 없음(브라우저 앱으로 추가만) | 없음 |
| 쓰는 언어 | JS/TS | JS/TS + Rust | JS/TS | JS/TS + Swift |

## 쉬운 말 풀이

- **자식 프로세스**: 앱이 뒤에서 실행한 다른 프로그램. 여기서는 Claude Code나 Codex 하나하나.
- **스트리밍**: 끝날 때까지 기다리지 않고 나오는 대로 받는 것.
- **SDK**: 다른 프로그램을 코드에서 쉽게 부르도록 만든 공식 부품.
- **main 프로세스**: Electron에서 창 뒤에 있는 Node 쪽. 파일과 프로그램 실행을 맡는다.
- **사이드카(sidecar)**: 앱에 함께 묶어 옆에서 돌리는 별도 프로그램.
- **WebKit / WKWebView**: Safari의 화면 엔진과, 그것을 앱 창에 넣는 Apple 부품.
- **ad-hoc 서명**: Apple 계정 없이 내 Mac에서 찍는 임시 서명. 누가 만들었는지는 증명하지 못한다.
- **PATH**: 이름만 적은 명령을 찾아볼 폴더 목록.

## 1. 자식 프로세스와 SDK

### 모든 Node 방식에 공통 (Electron, 로컬 서버, Node 사이드카)

- ✅ 자식의 출력을 읽지 않아 파이프가 차면 자식이 멈춰 기다린다. 출력은 항상 계속 읽어야 한다. [Node 24 child_process](https://nodejs.org/docs/latest-v24.x/api/child_process.html)
- ✅ `kill()`은 그 자식에게만 신호를 보낸다. 자식이 띄운 자식은 남을 수 있다(문서의 예는 Linux). [같은 문서](https://nodejs.org/docs/latest-v24.x/api/child_process.html#subprocesskillsignal)
- ✅ `detached: true`로 띄우면 자식이 새 프로세스 그룹의 대표가 된다. macOS에서는 음수 PID로 그룹 전체에 신호를 보낼 수 있다. [Node](https://nodejs.org/docs/latest-v24.x/api/child_process.html#optionsdetached), [Apple kill(2)](https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/kill.2.html)
- ✅ 부모가 끝나도 자식은 계속 살 수 있다. [Node](https://nodejs.org/docs/latest-v24.x/api/child_process.html#optionsdetached) **추론:** 앱이 비정상 종료하면 직원 프로세스가 남을 수 있으니, 실행 목록을 적어 두고 다음에 켤 때 정리해야 한다.

### Electron

- ✅ main 프로세스에서 모든 Node API를 쓸 수 있다. 그래서 `child_process`도 그대로 된다. [Process model](https://www.electronjs.org/docs/latest/tutorial/process-model)
- ✅ 조사일 안정판은 45.8.2(2026-12-18)이며 Node 24.24.0과 Chromium 156이 들어 있다. [릴리스](https://releases.electronjs.org/release/v45.8.2)
- ✅ `utilityProcess`는 Node 작업을 따로 떼어 돌리는 기능이다. stdin은 `ignore`만 되므로 입력을 계속 보내야 하는 명령줄 프로그램에는 `child_process`가 맞다. [utilityProcess](https://www.electronjs.org/docs/latest/api/utility-process)
- ✅ Claude Agent SDK 0.3.356은 Node 18.14 이상, ESM 형식이다. Claude Code 실행 파일을 자식으로 띄우며, 대부분의 설치에 그 실행 파일이 함께 들어 있다. [npm 메타데이터](https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/latest), [Hosting](https://code.claude.com/docs/en/agent-sdk/hosting#runtime-dependencies)
- ✅ Codex SDK는 Node 18 이상, ESM 형식이다. `codex`를 띄워 stdin/stdout으로 JSONL을 주고받고, `runStreamed`로 중간 결과를 받는다. 문서가 환경 변수 설정을 설명하며 Electron 앱을 직접 예로 든다. [README](https://github.com/openai/codex/blob/main/sdk/typescript/README.md)
- ❓ Claude Agent SDK가 Electron을 공식 지원한다는 문구는 찾지 못했다. 안 된다는 문구도 없다.
- ✅ 앱을 ASAR(한 파일로 묶기)로 포장하면 그 안의 실행 파일은 `execFile`로만 실행된다. 포장 밖에 두는 옵션이 있다. [ASAR](https://www.electronjs.org/docs/latest/tutorial/asar-archives#executing-binaries-inside-asar-archive) **추론:** SDK에 든 실행 파일은 포장 밖에 두거나, SDK에 실행 파일 경로를 직접 알려 줘야 한다. Claude SDK에는 [`pathToClaudeCodeExecutable`](https://code.claude.com/docs/en/agent-sdk/typescript) 옵션이 있다.

### Tauri 2

- ✅ shell 플러그인의 `Command.spawn`이 stdout·stderr를 이벤트로 주고 `write`와 `kill`을 제공한다. `processGroup`을 켜면 그룹째 끝낸다(기본은 꺼짐). [JS API](https://v2.tauri.app/reference/javascript/shell/)
- ✅ 실행은 기본으로 막혀 있다. 실행할 프로그램과 인자, 입력 쓰기, 종료를 권한 파일에 하나씩 허용해야 한다. [권한](https://v2.tauri.app/plugin/shell/#permissions)
- ✅ 앱이 정상 종료하면 플러그인이 관리하던 자식을 끝낸다. [소스](https://github.com/tauri-apps/plugins-workspace/blob/v2/plugins/shell/src/lib.rs) **추론:** 앱이 비정상 종료할 때는 보장되지 않는다.
- ✅ Rust에서 직접 실행하고([Tokio](https://docs.rs/tokio/latest/tokio/process/index.html)) `Channel`로 화면에 보내는 길도 있다. 문서가 자식 프로세스 출력을 용도로 든다. [Channels](https://v2.tauri.app/develop/calling-frontend/#channels)
- ✅ 화면 쪽은 브라우저 같은 환경이다. [Process model](https://v2.tauri.app/concept/process-model/#the-webview-process) **추론:** 그래서 자식을 띄우는 Node용 SDK는 화면 코드에서 돌지 않는다.
- ✅ 공식 해법은 Node 프로그램을 실행 파일 하나로 묶어 사이드카로 붙이는 것이다. [Node sidecar](https://v2.tauri.app/learn/sidecar-nodejs/) ❓ 이 방법으로 두 SDK에 딸린 실행 파일까지 함께 묶이는지는 확인하지 못했다.

### 로컬 Node 서버 + 브라우저 앱

- ✅ 서버에서 화면으로는 SSE(끊기면 자동 재연결), 양방향은 WebSocket을 쓴다. [SSE](https://html.spec.whatwg.org/multipage/server-sent-events.html), [WebSocket](https://websockets.spec.whatwg.org/)
- ✅ 서버를 계속 켜 두려면 macOS의 launchd에 등록하고 `KeepAlive`를 쓴다. [Apple](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html)
- **추론:** 창을 닫아도 직원이 계속 일하는 것이 장점이다. 대신 화면과 서버를 따로 켜고 끄며 관리해야 한다.

### Swift + WKWebView (추가 후보)

- ✅ `Process`, `Pipe`, `readabilityHandler`로 실행하고 실시간으로 읽는다. [Process](https://developer.apple.com/documentation/foundation/process), [Pipe](https://developer.apple.com/documentation/foundation/pipe), [readabilityHandler](https://developer.apple.com/documentation/foundation/filehandle/readabilityhandler)
- **추론:** Node SDK를 쓰려면 Node를 자식으로 하나 더 띄우고 둘 사이의 통신을 직접 만들어야 한다.

## 2. 화면 엔진과 픽셀 맵

- ✅ Electron은 Chromium을 앱에 담는다. [소개](https://www.electronjs.org/docs/latest/) Tauri는 macOS의 WebKit을 쓰고, 그 WebKit은 OS 업데이트로 바뀐다. [Webview Versions](https://tauri.app/reference/webview-versions/#macos--ios)
- 🔧 이 Mac의 Safari는 27.3.1이다. 아래 최소 버전을 모두 넘는다.

처음 지원한 버전(✅ [MDN browser-compat-data](https://github.com/mdn/browser-compat-data)):

| 기능 | Chrome | Safari |
| --- | --- | --- |
| Canvas 2D | 1 | 2 |
| `image-rendering: pixelated` (도트를 흐리지 않고 확대) | 41 | 10 |
| WebGL2 | 56 | 15 |
| OffscreenCanvas 2D | 69 | 16.4 |
| OffscreenCanvas WebGL2 | 69 | 17 |
| WebGPU | 144 (113부터 일부) | 26 |

이 표는 Safari 기준이다. **추론:** WKWebView에서도 대체로 같을 것으로 보지만 앱 안에서 따로 시험하지 않았다. 속도도 비교하지 않았다.

창이 가려졌을 때:

- ✅ Electron은 macOS에서 다른 창에 완전히 가려진 창도 숨은 것으로 보고 움직임과 타이머를 늦춘다. `backgroundThrottling: false`면 가려져도 보이는 상태로 유지된다. [BrowserWindow](https://www.electronjs.org/docs/latest/api/browser-window#page-visibility)
- ✅ Tauri의 `backgroundThrottling`(macOS 14 이상)은 Apple의 `inactiveSchedulingPolicy`에 연결된다. Apple은 이것을 **창에 들어 있지 않은** 화면의 규칙으로 설명한다. [Tauri 설정](https://tauri.app/reference/config/#backgroundthrottling), [구현](https://github.com/tauri-apps/wry/blob/dev/src/wkwebview/mod.rs), [Apple](https://developer.apple.com/documentation/webkit/wkpreferences/inactiveschedulingpolicy-swift.property)
- ❓ 다른 창에 가려진 WKWebView가 얼마나 느려지는지는 공식 자료를 찾지 못했다.
- **추론:** 가려진 동안 맵이 멈춰도 되지만 작업 기록은 멈추면 안 된다. 출력 수집은 화면이 아니라 뒤쪽 프로세스에 두고, 화면은 다시 보일 때 최신 상태를 받아 그리면 된다.

## 3. 알림과 서명

### 서명 없이 자기 Mac에서 쓰기

- ✅ Apple Silicon은 실행 파일에 서명을 요구하지만 ad-hoc 서명이면 충분하다. 빌드 도구가 자동으로 붙인다. 이 서명으로는 Gatekeeper를 통과하지 못한다. [Apple](https://developer.apple.com/documentation/macos-release-notes/macos-big-sur-11_0_1-universal-apps-release-notes)
- ✅ Gatekeeper의 개발자·공증 확인은 내려받아 여는 앱을 두고 설명한다. [Apple](https://support.apple.com/guide/security/gatekeeper-and-runtime-protection-sec5599b66df/web)
- 🔧 이 Mac에서 만든 작은 앱을 ad-hoc 서명하니 그대로 실행됐다. 배포용 검사(`spctl`)에서는 거절로 나왔지만 실행은 막히지 않았다. 시험한 것은 Swift로 만든 앱이며 Electron과 Tauri 앱은 만들어 보지 않았다.
- ✅ ad-hoc 서명은 빌드 하나에만 묶인다. 앱을 다시 빌드하면 macOS가 같은 앱인지 몰라 권한을 다시 물을 수 있다. [Apple TN3127](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements#Designated-requirement)
- ✅ 문서, 데스크탑, 다운로드 폴더 등은 앱이 처음 접근할 때 사용자의 허락이 필요하다. [Apple](https://support.apple.com/guide/security/controlling-app-access-to-files-secddd1d86a6/web) **추론:** 대상 프로젝트를 이 폴더들 밖에 두면 다시 묻는 일을 줄일 수 있다.
- ✅ Tauri는 `signingIdentity: "-"`로, electron-builder 26은 `identity: "-"`로 ad-hoc 서명을 한다. [Tauri](https://v2.tauri.app/distribute/sign/macos/#ad-hoc-signing), [electron-builder](https://www.electron.build/v26/docs/mac/)

### 알림

- ✅ **Electron:** 42판부터 새 Apple 알림 방식으로 바뀌어 서명이 필요하다. 서명이 없으면 `failed` 이벤트가 나고 알림이 뜨지 않는다. [Notification](https://www.electronjs.org/docs/latest/api/notification), [변경 내역](https://github.com/electron/electron/blob/main/docs/breaking-changes.md)
- ✅ Electron 문서는 서명이 필요한 다른 기능들을 설명하며 ad-hoc 서명 앱은 "일관되지 않게" 동작할 수 있다고 경고한다. 그 목록에 알림은 없다. [Code signing](https://github.com/electron/electron/blob/main/docs/tutorial/code-signing.md)
- ❓ ad-hoc 서명만으로 Electron 알림이 뜨는지, 개발 중 실행(`electron .`)에서 뜨는지는 공식 문서에 없다. **Electron을 고르면 가장 먼저 시험할 항목이다.**
- ✅ **Tauri:** 알림 플러그인이 있다. "설치된 앱에서만 된다"는 제한은 Windows에만 적혀 있다. 개발 중에는 알림이 터미널 앱 이름으로 나간다. [가이드](https://v2.tauri.app/plugin/notification/), [소스](https://github.com/tauri-apps/plugins-workspace/blob/v2/plugins/notification/src/desktop.rs) ❓ macOS 서명 조건은 문서에 없다.
- ✅ **브라우저 앱:** Safari 웹 앱의 알림은 알림 센터에 뜨고, Chrome도 설치한 앱의 기능으로 알림을 든다. [Apple](https://support.apple.com/en-us/104996), [Chrome](https://support.google.com/chrome/answer/9658361?co=GENIE.Platform%3DDesktop&hl=en) `127.0.0.1`은 안전한 주소로 취급된다. [명세](https://www.w3.org/TR/secure-contexts/#is-origin-trustworthy)
- ✅ **Swift:** 사용자의 알림 허락을 먼저 받아야 한다. [Apple](https://developer.apple.com/documentation/usernotifications/asking-permission-to-use-notifications) ❓ 서명 조건을 직접 적은 Apple 문구는 찾지 못했다.

## 4. 설치물과 실행 환경

### 설치물

- ✅ **Electron:** Node와 npm이 필요하고, 앱은 자기 안의 Node로 돈다. [준비물](https://www.electronjs.org/docs/latest/tutorial/tutorial-prerequisites) 이 Mac에서는 npm 패키지만 받으면 된다.
- ✅ **Tauri:** 데스크톱만 만들면 Command Line Tools로 충분하고 Rust가 필요하다. [준비물](https://v2.tauri.app/start/prerequisites/)
- **로컬 서버:** 지금 있는 Node와 브라우저로 된다. ✅ Safari 웹 앱은 macOS 14 이상이 필요하다. [Apple](https://support.apple.com/en-us/104996)
- 🔧 **Swift:** 이 Mac의 Command Line Tools만으로 WebKit을 쓰는 프로그램을 빌드하고 앱 묶음을 만들어 실행했다. 실제 창과 알림까지는 시험하지 않았다.

### PATH 문제

- ✅ Dock처럼 화면에서 연 앱은 셸 설정(`.zshrc` 등)을 받지 못한다. VS Code는 시작할 때 셸을 잠깐 실행해 환경을 읽어 온다. [VS Code FAQ](https://code.visualstudio.com/docs/supporting/faq#_resolving-shell-environment-fails)
- ✅ Tauri 조직은 같은 문제를 푸는 Rust 부품을 제공한다. [fix-path-env-rs](https://github.com/tauri-apps/fix-path-env-rs)
- 🔧 셸 환경 없이 연 시험 앱의 PATH는 `/usr/bin:/bin:/usr/sbin:/sbin`뿐이었다. Homebrew나 사용자 폴더에 깐 `node`, `claude`, `codex`는 이름만으로 찾지 못한다.
- 🔧 **터미널에서 `open`으로 열면 터미널의 PATH가 앱에 그대로 전달됐다.** 터미널로만 시험하면 이 문제가 숨는다. Finder에서 직접 열어 확인해야 한다.
- **추론:** 실행 파일의 전체 경로를 앱 설정에 저장하는 방법이 가장 단순하다. 명령줄 프로그램이 다시 부르는 `git`, `node` 때문에 PATH도 채워 줘야 한다.

## 의견 (최종 선택은 별도 티켓에서 사용자가 한다)

**Electron을 추천한다.** 이 앱의 핵심은 Claude Code와 Codex를 여러 개 돌리는 것이고, 두 회사의 공식 SDK가 모두 Node용이다. Electron은 그 SDK를 앱 안에서 바로 쓰고, 한 언어로 끝나며, 가려진 창의 동작도 설정으로 정해져 있다.

- 걸리는 점은 알림 서명이다. 만들기 전에 ad-hoc 서명 앱에서 알림이 뜨는지 먼저 시험한다.
- 직원 실행 부분을 화면이나 Electron에 묶지 않은 Node 모듈로 만들면, 나중에 로컬 서버 방식으로 옮기기 쉽다.
- **로컬 Node 서버**는 두 번째 선택이다. 설치가 가장 적고 창을 닫아도 일이 이어지지만, 서버를 따로 관리해야 하고 "앱 하나를 켠다"는 느낌이 약하다.
- **Tauri**는 Rust를 새로 깔고도 Node 프로그램을 따로 붙여야 해서, 배포하지 않는 이 앱에서는 얻는 것이 적다.
- **Swift**는 설치 없이 되지만 두 언어 사이의 연결을 직접 만들어야 한다.

## 확인하지 못한 것

- ad-hoc 서명만으로 Electron 알림이 뜨는지
- Claude Agent SDK의 Electron 공식 지원 여부, 포장한 앱에서의 실제 동작
- Tauri 사이드카에 두 SDK의 실행 파일까지 묶이는지
- 가려진 WKWebView의 정확한 속도 제한
- 후보별 메모리와 속도(재지 않음)

⚠️ 항목은 없었다. electron-builder 문서는 기본 주소가 아직 나오지 않은 27판이라, 설정 이름은 안정판인 26판 문서를 따랐다.

## 출처 갱신일

페이지에 날짜가 있던 것만 적는다(Codex 기록): Tauri shell 2026-12-22, notification 2026-12-21, Webview Versions 2026-12-06, Node sidecar 2026-11-25, Channels 2026-09-09, 준비물 2026-08-20, 서명 2026-05-17, Process model 2025-02-22. Apple Safari 웹 앱 2026-05-27, Gatekeeper 2024-12-19, TN3127 2024-04-02, 폴더 접근 2021-02-18, launchd 2016-09-13. SSE·WebSocket 명세 2026-12-21.
