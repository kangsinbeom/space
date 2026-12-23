#!/bin/zsh
# 저장소의 .scratch/mac-app-probe/ 에 임시 서명한 시험 앱을 만든다.
set -e
src=${0:A:h}
dir=${src:h:h:h}/.scratch/mac-app-probe
mkdir -p $dir/app && cd $dir/app
cp $src/main.mjs .
print -r -- "{\"dir\":\"$dir\"}" > probe.json
print -r -- '{"name":"space-probe","productName":"SpaceProbe","version":"0.0.1","type":"module","main":"main.mjs"}' > package.json
npm i --no-audit --no-fund --omit=optional @anthropic-ai/claude-agent-sdk@0.3.356 zod
npm i --no-audit --no-fund -D electron@45.8.2 @electron/packager@20.3.1
npx electron-packager . SpaceProbe --platform=darwin --arch=arm64 --asar --overwrite --out=$dir/out --app-bundle-id=dev.space.probe
codesign --force --deep --sign - $dir/out/SpaceProbe-darwin-arm64/SpaceProbe.app
codesign -dv $dir/out/SpaceProbe-darwin-arm64/SpaceProbe.app 2>&1 | grep -E 'Identifier|Signature'
