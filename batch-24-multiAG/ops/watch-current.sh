#!/usr/bin/env bash
# [지금작업중] ops/watch-current.sh — 「지금 도는 스토리」 표시기.
# 배치는 Claude 밖(예약작업)에서 돌아 대화 창에는 안 보인다. 이 표시기를 띄워 제목에 스토리·단계·모델(판)을 적는다.
# 스토리·단계·작동 여부가 **바뀌면 한 줄 찍고 끝난다** → 새 키를 제목에 넣어 다시 띄운다(매분 알림 금지).
# 사용: AUTO_RUNNER_DIR=<러너 폴더> bash watch-current.sh "<시작 키>"   (빈 문자열 = 지금 키만 찍고 끝)
# 시한: WATCH_MAX_MIN 분(기본 28 = Monitor 30분 상한 안 · 백그라운드 셸로 띄우면 WATCH_MAX_MIN=120 — 2026-11-29 「끝날 때 한 번 깨우기」).
# 정지 경고: 일지가 20분 그대로면 ⚠ 정체 의심 · 40분이면 🔴 멈춘 것으로 본다(각 1회).
# 모델 판: MODEL_VERSIONS_JSON(기본 ~/.baroos-auto/model-versions.json · 없으면 이름만)으로 opus → opus 5.5 · codex:gpt-5.6-sol → sol 6.2 (2026-11-29).
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
start="${1:-}"; stall=0; prevmt=""
max="${WATCH_MAX_MIN:-28}"; end=$(( $(date +%s) + max * 60 ))
VJ="${MODEL_VERSIONS_JSON:-$HOME/.baroos-auto/model-versions.json}"
vlabel() { node -e "const m=process.argv[1];let f=m.replace(/^claude:/,'');const c=/^codex:gpt-[0-9.]+-([a-z]+)/.exec(m);if(c)f=c[1];else if(m==='codex')f='astra';let v='';try{v=JSON.parse(require('fs').readFileSync(process.argv[2],'utf8')).models[f]?.version||''}catch{}console.log(v?f+' '+v:m)" "$1" "$VJ" 2>/dev/null || echo "$1"; }
lastm=""; mlabel=""
while :; do
  now=$(date +%H:%M)
  if [ -f "$LOCK" ]; then run="작동중"; else run="쉬는중"; fi
  txt=$(tr -d '\000' < "$SLOTS" 2>/dev/null | tail -n 4000)
  total=$(echo "$txt" | grep -a "실행 대상 배치:" | tail -1 | grep -oE "[0-9]+" | tail -1)
  head=$(echo "$txt" | grep -a -E "^==== (AUTO-[0-9]+|B[0-9]+)" | tail -1)
  cur=$(echo "$head" | grep -a -oE '(AUTO-|B)[0-9]+' | head -1 | grep -oE '[0-9]+')
  kind=$(echo "$head" | grep -a -oE '회수|신규' | head -1)
  st=$(echo "$txt" | grep -a -E "^──────── STORY " | tail -1 | grep -a -oE 'STORY [0-9]+-[0-9]+' | grep -oE '[0-9]+-[0-9]+')
  story="$st (${kind:-?})"
  stage=$(echo "$txt" | grep -a "MODEL-ROUTE" | tail -1 | sed 's/.*stage=//;s/ risk=.*//;s/ model=/·/')
  # 판은 화면 줄에만 붙인다(키에 넣으면 판 기록이 바뀔 때마다 괜히 깨운다)
  model="${stage#*·}"; [ "$model" = "$stage" ] && model=""
  if [ -n "$model" ] && [ "$model" != "$lastm" ]; then lastm="$model"; mlabel=$(vlabel "$model"); fi
  shown="$stage"; [ -n "$model" ] && shown="${stage%%·*}·$mlabel"
  # 살아 있다는 증거 = 배치 일지 + 러너 폴더에서 워커가 방금 고친 파일(구현 단계는 일지가 오래 조용하다)
  wf=$(find "$RUNNER" \( -name node_modules -o -name .git \) -prune -o -type f -newermt "-15 minutes" -printf "%T@\n" 2>/dev/null | sort -n | tail -1)
  lm=$(date -r "$SLOTS" +%s 2>/dev/null || echo 0)
  best=$lm
  if [ -n "$wf" ] && [ "${wf%.*}" -gt "$lm" ]; then best="${wf%.*}"; fi
  mt=$(date -d "@$best" +%H:%M 2>/dev/null)
  rep=$(echo "$txt" | grep -a "^\[${st}-" | grep -a "\[REPAIR\] 수리" | tail -1 | sed 's/.*\[REPAIR\] //;s/ · .*//')
  key="$run|${cur:-?}/${total:-?}|${story:-?}|${stage:-?}|${rep:-}"
  if [ "$key" != "$start" ]; then
    echo "KEY=$key"
    echo "$now | 배치 $run | 슬롯 ${cur:-?}/${total:-?}건 | ${story:-?} | ${shown:-?} ${rep:+· $rep} | 일지 마지막 $mt"
    exit 0
  fi
  if [ "$mt" = "$prevmt" ]; then stall=$((stall + 1)); else stall=0; fi
  prevmt="$mt"
  [ $stall -eq 20 ] && echo "⚠ $now | 일지가 20분째 그대로($mt) — 정체 의심"
  [ $stall -eq 40 ] && echo "🔴 $now | 일지가 40분째 그대로($mt) — 멈춘 것으로 본다 · 사람 확인 필요"
  [ "$(date +%s)" -ge "$end" ] && break
  sleep 60
done
echo "KEY=$start"
echo "$(date +%H:%M) | ${max}분 경과 · 변화 없음 — 다시 띄움"
