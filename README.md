# space

프로젝트 폴더를 골라 추가하고, Claude 팀장에게 파일에 대해 물어보는 Mac 앱입니다. 파일 읽기와 검색만 할 수 있습니다.

Node.js 24 이상과 macOS에서 실행합니다. Claude Code를 설치하고 터미널에서 `claude`를 열어 로그인해 두세요. 앱은 로그인 정보를 읽거나 저장하지 않습니다.

```sh
npm start           # TypeScript 컴파일 후 개발 앱 실행
npm test            # 가짜 실행기·임시 폴더로 자동 시험 (실제 Claude 실행 없음)
npm run typecheck   # 타입 검사
npm run app         # out/Space-darwin-<arch>/Space.app 포장 및 임시 서명
```

왼쪽에서 프로젝트를 고르고 오른쪽에서 대화합니다. Enter로 보내고 Shift+Enter로 줄바꿈합니다. 답변 중에는 중단할 수 있으며 다른 프로젝트의 팀장에게도 말할 수 있습니다. 밝고 어두운 모드는 macOS 설정을 따릅니다.

프로젝트·대화·Claude 대화 번호는 Electron의 앱 전용 `userData` 폴더에 임시 파일과 이름 변경으로 저장합니다. SDK가 이어 가기에 쓰는 원본 대화는 Claude Code의 기본 저장 위치에 유지됩니다. 프로젝트 폴더에는 앱 파일을 만들지 않습니다. `out/`, `dist/`, `node_modules/`와 비밀값 파일은 Git에서 제외합니다.

진짜 Claude로 하는 확인은 구독 한도를 쓰므로 따로 돌립니다.

```sh
npx tsc && node tests/live/leader.mjs            # 막기, 이어 가기, 중단
npm run app && node tests/live/screen.mjs        # 포장한 앱의 화면
```
