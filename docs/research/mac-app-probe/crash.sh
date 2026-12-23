#!/bin/zsh
# 직원 3명이 긴 명령을 돌리는 중에 앱을 강제로 끝내고, 남은 것을 센 뒤, 다시 켜서 정리되는지 본다.
here=${0:A:h}; dir=${here:h:h:h}/.scratch/mac-app-probe; cd $dir
APP=$dir/out/SpaceProbe-darwin-arm64/SpaceProbe.app/Contents/MacOS/SpaceProbe
rm -rf work; print -r -- '{"mode":"crash"}' > mode.json
osascript -e "tell application \"Finder\" to open POSIX file \"${APP:h:h:h}\"" >/dev/null
for i in {1..30}; do sleep 1; (( $(pgrep -fx 'sleep 240' | wc -l) >= 3 )) && break; done
snap() { ps -axo pid=,ppid=,pgid=,command= | python3 -c '
import sys,json
roots={o["pid"]:o["who"] for o in json.load(open("pids.json")) if o["who"]!="decoy"} if sys.argv[1]=="roots" else {int(k):v for k,v in json.load(open("tree.json")).items()}
rows=[l.split(None,3) for l in sys.stdin]; out=dict(roots)
if sys.argv[1]=="roots":
    for _ in range(8):
        for p,pp,g,c in rows:
            if int(pp) in out: out.setdefault(int(p),out[int(pp)])
    json.dump(out,open("tree.json","w"))
alive=[(p,pp,g,out[int(p)],c[:60]) for p,pp,g,c in rows if int(p) in out]
print(len(alive),"개"); [print("  pid",a[0],"ppid",a[1],"pgid",a[2],a[3],"|",a[4]) for a in alive]' $1; }
echo "[강제 종료 전]"; snap roots
pkill -9 -fx "$APP"; sleep 4
echo "[강제 종료 4초 뒤]"; snap tree
sleep 200 & decoy=$!
python3 -c "
import json; r=json.load(open('pids.json')); r.append({'who':'decoy','pid':$decoy,'ident':'Mon Jan  1 00:00:00 2024 codex app-server'}); json.dump(r,open('pids.json','w'))"
zsh $here/run.sh cleanup 20
echo "[다시 켠 뒤]"; snap tree
ps -p $decoy >/dev/null && echo "미끼: 살아 있음(정상)" || echo "미끼: 죽음(잘못)"
kill $decoy
