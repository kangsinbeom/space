# Mac 앱의 알림, 실행 환경, 동시 실행 실물 시험

이슈 [#13](https://github.com/kangsinbeom/space/issues/13)의 결과. 실제로 돌려 본 것만 적는다.

- 날짜: 2026-12-23
- 도구: macOS 27.3.1(Apple Silicon), Electron 45.8.2(내장 Node 24.24.0), @electron/packager 20.3.1, Agent SDK 0.3.356, Claude Code 2.1.356, codex-cli 0.177.4
- `--asar`로 포장하고 임시(ad-hoc) 서명한 작은 앱을 Finder가 열게 했다. 각 항목은 한두 번 돌렸다.

## 결과

| 확인한 것 | 결과 |
|---|---|
| 임시 서명한 앱의 알림 | 됨. 단, **처음에는 표시 방식이 "없음"이라 화면에 뜨지 않았다.** 사용자가 시스템 설정에서 켠 뒤에는 떴고, 누르니 앱의 `click` 이벤트가 오고 창 내용이 바뀌었다 |
| Finder로 열었을 때의 PATH | `/usr/bin:/bin:/usr/sbin:/sbin`뿐. 이름만으로는 `claude`, `codex`, `node`를 찾지 못함 |
| 로그인 셸(`zsh -ilc`)에서 PATH를 읽어 온 뒤 | `claude`, `codex`, `git`, `node` 모두 찾고 실행됨 |
| 전체 경로만 알고 PATH는 그대로일 때 | `codex`는 실패(`env: node: No such file or directory`). 나머지는 실행됨 |
| 포장한 앱 안의 Agent SDK, `codex app-server` | 됨 |
| 직원 3명 동시 실행(Claude 2, Codex 1) | 셋 다 끝까지 성공. 12~18초 걸리는 짧은 일로 한 번 |
| 그때의 한도 변화 | Codex는 앞뒤 값이 같았다(1% 단위). Claude는 끝날 때 값만 받아 변화를 알 수 없음 |
| 그때의 메모리 | 직원 프로세스 합계 최대 약 880MB(함께 쓰는 메모리를 겹쳐 센 값이라 실제보다 클 수 있음) |
| 앱을 강제로 끝낸 뒤 | Codex 쪽은 4초 안에 모두 스스로 끝남. **Claude 2명과 그들이 돌리던 명령은 계속 살아 있음** |
| 다시 켤 때 정리 | 남은 6개를 모두 끝냄. 앱과 상관없는 미끼 프로세스는 건드리지 않음 |

## 앱을 만들 때 지킬 것

1. 켜질 때 로그인 셸에서 PATH를 읽어 직원에게 넘긴다. 실행 파일의 전체 경로만 저장해서는 `codex`가 돌지 않는다.
2. 띄운 프로세스는 번호, 시작 시각, 명령을 함께 저장하고, 셋이 모두 맞을 때만 정리한다. 번호는 다른 프로그램이 다시 쓸 수 있다.
3. **프로세스 묶음 단위로 끝내면 부족하다.** Claude가 돌리는 명령은 다른 묶음에 있었다. 부모-자식 관계를 따라 자손까지 끝내야 한다. 스펙의 "직원은 프로세스 묶음 단위로 끝낸다"를 고쳐야 한다.
4. Electron의 ES 모듈 최상위에서 `await app.whenReady()`를 쓰면 앱이 오류 없이 멈춘다. `then`으로 잇는다.

5. 알림의 `show` 이벤트를 "사용자가 봤다"로 여기지 않는다. 표시가 꺼져 있어도 `show`가 왔다. 처음 켤 때 알림 설정을 켜도록 안내하고 시험 알림을 보내 본다. 허락 요청은 알림에만 기대지 않고 앱 안에도 계속 보여 준다.

## 확인하지 못한 것

- 처음에 표시가 꺼져 있던 까닭(허락 창을 지나쳤는지, macOS가 묻지 않았는지)
- 긴 작업을 여러 직원이 오래 돌릴 때의 안정성과 한도 소모
- Claude가 먼저 죽고 그 명령만 남은 경우의 정리(부모를 잃어 자손으로 찾을 수 없다)
- 앱을 다시 빌드했을 때 알림 허락을 다시 묻는지

## 다시 해 보는 방법

시험 코드는 [`mac-app-probe/`](mac-app-probe/)에 있고, 앱에 쓰지 않을 버릴 코드다. Claude와 Codex 한도를 조금 쓴다. 저장소 맨 위에서:

```sh
P=docs/research/mac-app-probe
zsh $P/build.sh            # .scratch/mac-app-probe/ 에 앱을 만든다
touch .scratch/mac-app-probe/log.jsonl
zsh $P/run.sh env 40       # 실행 환경
zsh $P/run.sh workers 75   # 직원 3명
zsh $P/crash.sh            # 강제 종료와 정리
zsh $P/run.sh notify 60    # 알림. 뜨면 눌러 본다
```

처음에는 터미널이 Finder를 조작해도 되는지 macOS가 물을 수 있다. 시험 전에 떠 있는 SpaceProbe를 모두 끈다.
