#!/bin/zsh
# 사용: run.sh <mode> <기다릴 초> : Finder로 앱을 열고, 앱이 끝나거나 시간이 되면 이번 결과만 출력
cd ${0:A:h:h:h:h}/.scratch/mac-app-probe
APP=$PWD/out/SpaceProbe-darwin-arm64/SpaceProbe.app
print -r -- "{\"mode\":\"$1\"}" > mode.json
n=$(wc -l < log.jsonl 2>/dev/null || echo 0)
osascript -e "tell application \"Finder\" to open POSIX file \"$APP\"" >/dev/null
for i in {1..$2}; do sleep 1; (( i > 3 )) && ! pgrep -f "$APP/Contents/MacOS" >/dev/null && break; done
tail -n +$((n+1)) log.jsonl
