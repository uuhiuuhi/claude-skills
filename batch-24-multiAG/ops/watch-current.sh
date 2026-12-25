#!/usr/bin/env bash
# [감시] ops/watch-current.sh — 「지금 도는 스토리」 표시기(러너 진행 1줄 · 멈춤 의심도 이것이 맡는다 — 정체 감시를 따로 띄우지 않는다).
# 배치는 Claude 밖(예약작업)에서 돌아 대화 창에는 안 보인다. 이 표시기를 띄워 제목에 스토리·단계·모델(판)을 적는다.
# 스토리·단계·작동 여부가 **바뀌면 한 줄 찍고 끝난다** → 새 키를 제목에 넣어 다시 띄운다(매분 알림 금지).
# 사용: AUTO_RUNNER_DIR=<러너 폴더> bash watch-current.sh "<시작 키>"   (빈 문자열 = 지금 키만 찍고 끝)
# 시한: WATCH_MAX_MIN 분(기본 28 = Monitor 30분 상한 안 · 백그라운드 셸로 띄우면 WATCH_MAX_MIN=120 — 2026-11-29 「끝날 때 한 번 깨우기」).
# 정지 경고(작동중일 때만): 일지와 러너 폴더 파일이 모두 20분 그대로면 ⚠ 정체 의심(1회 · 계속) · 40분 그대로이고 러너 아래 프로그램도 일하지 않으면 🔴 찍고 **끝난다**(창을 깨운다 · 2026-12-24).
#   실제 지난 시간으로 재므로 이미 40분 넘은 채 띄우면 바로 끝난다 — 🔴 뒤에는 원인을 확인하고 나서 다시 띄운다.
# 모델 판: MODEL_VERSIONS_JSON(기본 ~/.baroos-auto/model-versions.json · 없으면 이름만)으로 opus → opus 5.5 · codex:gpt-5.6-sol → sol 6.2 (2026-11-29).
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
start="${1:-}"; best=0; warned=0; again=0
max="${WATCH_MAX_MIN:-28}"; end=$(( $(date +%s) + max * 60 ))
RU="$(cygpath -ua "$RUNNER")"; SU="$(cygpath -ua "$STATE")"   # find 에서 견주려면 두 경로가 같은 꼴이어야 한다
VJ="${MODEL_VERSIONS_JSON:-$HOME/.baroos-auto/model-versions.json}"
vlabel() { node -e "const m=process.argv[1];let f=m.replace(/^claude:/,'');const c=/^codex:gpt-[0-9.]+-([a-z]+)/.exec(m);if(c)f=c[1];else if(m==='codex')f='astra';let v='';try{v=JSON.parse(require('fs').readFileSync(process.argv[2],'utf8')).models[f]?.version||''}catch{}console.log(v?f+' '+v:m)" "$1" "$VJ" 2>/dev/null || echo "$1"; }
# 지금 번호|전체|종류 — 번호 = 마지막 「실행 대상 배치: N건」 줄 뒤의 배치 머리줄(`==== <자유 라벨> ====`) 수.
# 한 라운드가 4000줄보다 길 수 있어 파일 전체를 한 번 훑는다. 「야간 배치 종료」는 슬롯 끝 줄이라 세지 않고,
# 「(병렬 N폭 시도)」 바로 뒤의 같은 라벨은 병렬이 안 돼 순차로 다시 찍힌 같은 배치라 한 번만 센다.
slot_pos() { tr -d '\000\r' < "$SLOTS" 2>/dev/null | LC_ALL=C awk '
  /^(- )?실행 대상 배치: [0-9]+건/ { t=$0; sub(/^(- )?실행 대상 배치: /,"",t); total=t+0; seen=1; n=0; kind=""; retry=""; next }
  /^- (완주: |⏳ 리뷰 대기|\*\*중단)/ { retry="" }
  /^==== .* ====$/ && !/^==== 야간 배치 종료/ {
    lab=$0; par=sub(/ \(병렬 [0-9]+폭 시도\) ====$/," ====",lab)
    if (par || lab != retry) n++
    retry=par ? lab : ""
    kind=match(lab,/회수|신규|마감 재검수/) ? substr(lab,RSTART,RLENGTH) : ""
  }
  END { printf "%s|%s|%s\n", (seen?n:"?"), (seen?total:"?"), (kind==""?"?":kind) }'; }
# 40분이 돼도 바로 멈춤으로 보지 않는다 — 긴 품질 검사(QA)는 40분 넘게 아무 파일도 안 쓴다(2026-12-24 Baroos 실측). 러너 아래 프로그램이
# 15초 동안 CPU 를 0.5초 넘게 썼거나 새로 떴으면 일하는 중. 워커가 Git Bash 로 띄운 시험은 중간 bash 가 먼저 끝나 러너와 끊긴다(2026-12-25 실측) —
# 명령줄에 러너 폴더(병렬 폴더 포함)가 적힌 node·python 도 함께 센다(감시 셸 자신은 bash 라 안 걸린다). 확인하지 못하면 1(= 멈춤으로 알린다 — 조용히 넘기지 않는다).
working() {
  local pid; pid=$(grep -aoE '"pid": *[0-9]+' "$LOCK" 2>/dev/null | grep -oE '[0-9]+' | head -1); [ -n "$pid" ] || return 1
  [ "$(RUNNER_W="$(cygpath -w "${RU%/}")" powershell -NoProfile -NonInteractive -Command "
    function Read-Tree { \$a = Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId,KernelModeTime,UserModeTime,Name,CommandLine; \$h = @{}
      \$r = [regex]::Escape(\$env:RUNNER_W).Replace('\\\\','[\\\\/]') + '(-wt[0-9]+)?([\\\\/\s\x22\x27]|\$)'
      \$o = @(\$a | Where-Object { \$_.Name -match '^(node|python)' -and \$_.CommandLine -match \$r }); foreach (\$x in \$o) { \$h[\$x.ProcessId] = (\$x.KernelModeTime + \$x.UserModeTime) / 1e7 }
      \$q = @($pid) + @(\$o | ForEach-Object { \$_.ProcessId })
      while (\$q) { \$k = @(\$a | Where-Object { \$q -contains \$_.ParentProcessId -and -not \$h.ContainsKey(\$_.ProcessId) }); foreach (\$x in \$k) { \$h[\$x.ProcessId] = (\$x.KernelModeTime + \$x.UserModeTime) / 1e7 }; \$q = @(\$k | ForEach-Object { \$_.ProcessId }) }; \$h }
    \$b = Read-Tree; Start-Sleep 15; \$n = Read-Tree; \$d = 0; foreach (\$i in \$n.Keys) { if (-not \$b.ContainsKey(\$i)) { \$d += 1 } else { \$d += \$n[\$i] - \$b[\$i] } }; if (\$d -gt 0.5) { 'busy' }" 2>/dev/null | tr -d '\r')" = busy ]
}
lastm=""; mlabel=""
while :; do
  now=$(date +%H:%M)
  if [ -f "$LOCK" ]; then run="작동중"; else run="쉬는중"; fi
  txt=$(tr -d '\000' < "$SLOTS" 2>/dev/null | tail -n 4000)
  IFS='|' read -r cur total kind <<< "$(slot_pos)"
  st=$(echo "$txt" | grep -a -E "^──────── STORY " | tail -1 | grep -a -oE 'STORY [0-9]+-[0-9]+' | grep -oE '[0-9]+-[0-9]+')
  story="$st (${kind:-?})"
  stage=$(echo "$txt" | grep -a "MODEL-ROUTE" | tail -1 | sed 's/.*stage=//;s/ risk=.*//;s/ model=/·/')
  # 판은 화면 줄에만 붙인다(키에 넣으면 판 기록이 바뀔 때마다 괜히 깨운다)
  model="${stage#*·}"; [ "$model" = "$stage" ] && model=""
  if [ -n "$model" ] && [ "$model" != "$lastm" ]; then lastm="$model"; mlabel=$(vlabel "$model"); fi
  shown="$stage"; [ -n "$model" ] && shown="${stage%%·*}·$mlabel"
  # 살아 있다는 증거(best) = 배치 일지 + 러너 폴더에서 워커가 방금 고친 파일(구현 단계는 일지가 오래 조용하다).
  # 폴더 훑기는 큰 저장소에서 40초 걸린다(실측) — 5분 안의 증거가 이미 있거나 쉬는중이면 건너뛴다.
  # 병렬 배치의 워커는 옆 폴더 <러너>-wt0·-wt1… 에서 쓴다 — 거기도 본다(2026-12-25 BarosOne 병렬 2 헛경보).
  # 상태 폴더가 러너 폴더 안에 있으면 뺀다 — 감시자·틈 도구의 로그는 러너가 살아 있다는 증거가 아니다.
  lm=$(date -r "$SLOTS" +%s 2>/dev/null || echo 0)
  [ "$lm" -gt "$best" ] && best=$lm
  if [ "$run" = "작동중" ] && [ $(( $(date +%s) - best )) -ge 300 ]; then
    dirs=("$RU"); for d in "${RU%/}"-wt*; do [[ "$d" =~ -wt[0-9]+$ ]] && dirs+=("$d"); done
    wf=$(find "${dirs[@]}" \( -name node_modules -o -name .git -o -ipath "${SU%/}" \) -prune -o -type f -newermt "-45 minutes" -printf "%T@\n" 2>/dev/null | sort -n | tail -1); wf="${wf%.*}"
    [ "${wf:-0}" -gt "$best" ] && best=$wf
  fi
  mt=$(date -d "@$best" +%H:%M 2>/dev/null)
  rep=$(echo "$txt" | grep -a "^\[${st}-" | grep -a "\[REPAIR\] 수리" | tail -1 | sed 's/.*\[REPAIR\] //;s/ · .*//')
  key="$run|${cur:-?}/${total:-?}|${story:-?}|${stage:-?}|${rep:-}"
  if [ "$key" != "$start" ]; then
    echo "KEY=$key"
    echo "$now | 배치 $run | 슬롯 ${cur:-?}/${total:-?}건 | ${story:-?} | ${shown:-?} ${rep:+· $rep} | 일지 마지막 $mt"
    exit 0
  fi
  age=0; [ "$run" = "작동중" ] && [ "$best" -gt 0 ] && age=$(( ($(date +%s) - best) / 60 ))
  if [ $age -ge 40 ]; then
    if working; then best=$(date +%s); warned=0; age=0
    elif [ $again -eq 0 ] || [ ! -f "$LOCK" ] || [ "$(date -r "$SLOTS" +%s 2>/dev/null || echo 0)" != "$lm" ]; then again=1; continue   # 확인하는 사이 끝났거나 다시 움직였을 수 있다 — 잠금·일지·폴더를 처음부터 한 번 더 본다
    else
      echo "KEY=$key"
      echo "🔴 $now | 일지와 러너 폴더 파일이 ${age}분째 그대로($mt) — 멈춘 것으로 본다 · 사람 확인 필요"
      exit 0
    fi
  fi
  again=0
  if [ $age -ge 20 ] && [ $warned -eq 0 ]; then warned=1; echo "⚠ $now | 일지와 러너 폴더 파일이 ${age}분째 그대로($mt) — 정체 의심"; fi
  [ "$(date +%s)" -ge "$end" ] && break
  sleep 60
done
echo "KEY=$start"
echo "$(date +%H:%M) | ${max}분 경과 · 변화 없음 — 다시 띄움"
