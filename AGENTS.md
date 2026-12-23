# space

AI 직원에게 일을 맡기고 진행 상황을 눈으로 확인하는 가상 사무실. Electron + TypeScript(묶는 도구 없음), 직원은 Claude Agent SDK와 `codex app-server`로 붙인다. 스펙은 이슈 #11.

- 공개 저장소다. API 키, 토큰, 개인 정보, 로컬 작업 결과물을 커밋하지 않는다. 필요한 환경 변수는 이름만 `.env.example`에 적는다.

## Agent skills

### Issue tracker

Issues and specs live in this repo's GitHub Issues, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels, unchanged. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
