#!/usr/bin/env bash
# [지금감시중] ops/gap-apply.sh — 돌고 있는 러너의 「라운드 경계」에 끼어들어 문서·설정 묶음을 적용·커밋하고 재개한다.
#
# 왜: 러너는 일이 남으면 같은 프로세스가 다음 라운드를 이어 돌아 lock 을 놓지 않는다. lock 이 사라지길 기다리면
#     며칠도 안 온다. 워커가 0 인 유일한 순간 = run-night 이 「라운드 N 완주」 줄을 찍은 직후다.
# 순서: 예약 끔(확인) → 경계(또는 lock 부재) 대기 → 러너 트리 정지(확인) → 엔진 장부 커밋 → 잔여물 전부 stash(확인) →
#       적용 스크립트 실행 → 커밋 → (tools/auto 가 바뀌었으면 런타임 핀 재기록) → 예약을 **원래 상태로** 복구(확인) + 기동.
# 사용: AUTO_RUNNER_DIR=<러너 폴더> bash gap-apply.sh --go <적용스크립트.sh> "<커밋 메시지>" [--wait-min 300] [--add "경로 …"]
#       AUTO_RUNNER_DIR=<러너 폴더> bash gap-apply.sh --go --hold            # 경계에서 세우기만(재개 안 함 · 릴리스 준비용)
#       … --batch-edge = 배치 하나가 끝나고 다음 배치가 막 시작한 순간에 그 배치를 되물려 러너가 라운드를 스스로 마감하게 한다(판단·보상 = batch-edge.mjs).
#         옛 엔진 러너의 첫 틈용 — 새 엔진은 배치 사이에서 스스로 비켜 주므로 필요 없다. 사람 승인 뒤에만 쓴다.
# 한 틈에 여러 건(2026-12-25): 넣은 뒤 예약을 켜기 전에 반영 줄(gap-queue)의 다음 건을 같은 멈춤에서 이어 넣는다 — 도는 `gap-queue.sh run` 이 있을 때만 · 첫 건까지 최대 10건.
#   이어 받은 건이 실패하면 그 건만 되돌리고 멈춘 뒤 재개한다(이 도구의 끝 번호는 첫 건의 결과 · 3 만은 어느 건에서든).
# 취소: <상태 폴더>/gap-apply.cancel 파일을 만든다.
# 분리 실행(기본 · 2026-12-20): 부른 셸은 1회성 예약 작업 `<예약작업>-gap-apply` 에 본체를 넘기고 바로 끝난다 — 본체는 작업 스케줄러가
#   띄우므로 대화 창·그 셸이 닫혀도 같이 죽지 않는다(12-18 사고 근본 원인). 진행은 <상태 폴더>/gap-apply.log 로 본다.
#   PC 가 꺼지면 본체도 죽는다 — 그때는 끔 표식(waiting)을 보고 감시자가 다음 회차에 예약을 되살린다.
#   --foreground = 종전처럼 이 셸에서 직접 돈다(시험·분리 실행 본체 전용 · 대화 창에서 쓰지 않는다).
# 주의: 적용 스크립트는 **사본에서 먼저 검산**하고, 실패 시 비0 으로 끝나게 쓴다.
#       한 라운드가 --wait-min 보다 길면 「적용 생략」으로 끝난다 — 라운드 길이에 맞춰 넉넉히 주거나 다시 건다.
#       같은 러너에 이 도구를 **동시에 둘 띄우지 않는다**(유지보수 잠금 <상태 폴더>/gap-apply.lock 이 막는다).
#       ⚠ 잠금은 이 도구끼리만 통한다 — 같은 경계를 기다리는 **다른 도구·다른 지휘 창**이 있으면 같은 순간에 둘 다 움직인다(실사고).
#         러너에 끼어드는 창은 하나로 정한다.
# 끝나는 방식(전부 로그에 남는다 · 🔴 줄은 사람이 봐야 하는 것):
#   0 = 적용·커밋·재개 / 변경 0 / 취소 / --hold 성공      1 = 시한 초과 · 적용 실패(되돌림 뒤 재개)      2 = 인자·환경 오류
#   3 = 정지·보존·복구를 **확인하지 못함**(러너를 재개하지 않는다 — 작업 트리 상태를 사람이 본다)
set -u
set -o pipefail
[ "${1:-}" = "--go" ] || { echo "인자 --go 없음 — 아무것도 하지 않음(안전장치)"; exit 0; }
shift
# 대기 상한 기본 300분(2026-12-20) — 세 러너 gap-apply.log 실측: 경계 도달 대부분 170분 안 · 최장 266분(lock 없음 512·518분 2건 제외).
#   종전 180분은 넘치는 라운드가 잦아 지휘 창이 600~720분을 손으로 줬고, 그만큼 표식 시한(=대기+60분)도 길어졌다.
HOLD=0; APPLY=""; MSG=""; WAIT_MIN=300; ADD0="_bmad-output tools/auto"; ADD="$ADD0"; FOREGROUND=0; BATCH_EDGE=0
PASS=("$@"); APPLY_IDX=-1   # 분리 실행 본체에 그대로 넘길 인자 · 적용 스크립트 인자의 자리(절대 경로로 바꿀 곳)
k=0
while [ $k -lt ${#PASS[@]} ]; do
  # 스위치로 읽는 것은 커밋 메시지 뒤(또는 --hold 뒤)뿐 — 메시지 자리에 온 같은 글자는 종전대로 메시지다
  if [ "${PASS[$k]}" = "--batch-edge" ] && { [ -n "$MSG" ] || [ "$HOLD" -eq 1 ]; }; then BATCH_EDGE=1; k=$((k + 1)); continue; fi
  case "${PASS[$k]}" in
    --hold) HOLD=1 ;;
    --foreground) FOREGROUND=1 ;;
    --wait-min) k=$((k + 1)); WAIT_MIN="${PASS[$k]:-}" ;;
    --add) k=$((k + 1)); ADD="$ADD ${PASS[$k]:-}" ;;
    *) if [ -z "$APPLY" ]; then APPLY="${PASS[$k]}"; APPLY_IDX=$k; else MSG="${PASS[$k]}"; fi ;;
  esac
  k=$((k + 1))
done
[[ "$WAIT_MIN" =~ ^[1-9][0-9]{0,4}$ ]] || { echo "--wait-min 은 1~99999 의 10진 정수(분, 앞자리 0 없이)여야 합니다: '$WAIT_MIN'"; exit 2; }
if [ "$HOLD" -eq 0 ]; then
  [ -n "$APPLY" ] && [ -n "$MSG" ] || { echo "적용 스크립트와 커밋 메시지가 필요합니다"; exit 2; }
  [ -f "$APPLY" ] || { echo "적용 스크립트 없음: $APPLY"; exit 2; }
fi
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
CANCEL="$STATE/gap-apply.cancel"; MLOCK="$STATE/gap-apply.lock"
say() { echo "$(date '+%F %T') [gap-apply] $*" | tee -a "$GAPLOG"; }
psx() { powershell -NoProfile -NonInteractive -Command "$1" | tr -d '\r'; }

pid_alive() { [ -n "${1:-}" ] && [ "$(psx "if (Get-Process -Id $1 -ErrorAction SilentlyContinue) {'1'} else {'0'}")" = "1" ]; }
# 주인 = pid + 프로세스 시작 시각(2026-12-20 4차 교차 검토) — pid 가 재사용돼도(재부팅·오래 대기) 시작 시각이 달라 남으로 본다.
# 시각·시한으로 주인을 추정하지 않아 절전·최대 절전 복귀 뒤에도 살아 있는 주인을 죽은 것으로 보지 않는다.
proc_start() { psx "\$p = Get-Process -Id $1 -ErrorAction SilentlyContinue; if (\$p) { try { \$p.StartTime.ToUniversalTime().ToString('yyyyMMddHHmmssfff') } catch { '' } } else { 'none' }"; }   # 조회 실패 = 빈 값
owner_alive() {   # $1 = pid · $2 = 기록된 시작 시각(없으면 옛 판 — pid 생존만)
  [ -n "${1:-}" ] || return 1
  [ -n "${2:-}" ] || { pid_alive "$1"; return; }
  local now; now="$(proc_start "$1")"
  [ "$now" != "none" ] && { [ -z "$now" ] || [ "$now" = "$2" ]; }   # 조회 실패(빈 값)는 산 것으로 — 남의 잠금·표식을 오판해 지우지 않게
}
lock_st() { local w; for w in $1; do case "$w" in st=*) echo "${w#st=}"; return ;; esac; done; }
# 유지보수 잠금이 살아 있다 = 줄의 주인(pid + st=시작 시각)이 살아 있다. 막 만들어져 빈 잠금은 10분 안이면 산 것으로 본다.
# st= 가 없는 줄 = 옛 gap-apply 잠금 — 종전 기준(pid 생존 + 12시간 안)으로 본다(교체 직후 옛 본체와 겹치지 않게).
mlock_alive() {
  [ -f "$MLOCK" ] || return 1
  local old st; old="$(cat "$MLOCK" 2>/dev/null)" || return 0   # 읽기 실패는 산 것으로(빈 잠금으로 오판해 회수하지 않게)
  [ -n "$old" ] || { [ -z "$(find "$MLOCK" -mmin +10 2>/dev/null)" ]; return; }
  st="$(lock_st "$old")"
  [ -n "$st" ] && [ "$st" != "?" ] && { owner_alive "${old%% *}" "$st"; return; }   # st=? (시작 시각 미상) 은 옛 줄처럼
  [ -z "$(find "$MLOCK" -mmin +720 2>/dev/null)" ] && pid_alive "${old%% *}"
}
# 죽은 잠금 회수(2026-12-20 교차 검토) — 둘(gap-apply·감시자)이 같은 죽은 잠금을 보고 한쪽이 새로 잡은 잠금을 다른 쪽이 지우지 않게,
# 회수는 <잠금>.reclaim 을 배타 생성한 쪽만 하고 그 안에서 잠금 줄이 처음 본 죽은 줄과 같을 때만 지운다(감시자도 같은 규칙).
reclaim_dead_mlock() {   # $1 = 처음 본 죽은 잠금 줄 → 0 = 지움
  local rc=1 R="$MLOCK.reclaim"
  # 회수 표식은 나이로 지우지 않는다(지우는 사이 다른 쪽이 새로 만든 것을 지우는 경합) — 오래 남으면 감시자가 사람 필요로 올린다.
  # 주인 판정이 정확해(pid + 시작 시각) 「죽은 줄」의 주인이 회수 도중 되살아나 해제·재획득하는 일은 없다 — 줄 비교 후 삭제로 충분하다.
  ( set -o noclobber; echo "$$" > "$R" ) 2>/dev/null || return 1
  local cur; cur="$(cat "$MLOCK" 2>/dev/null)" && [ "$cur" = "$1" ] && rm -f "$MLOCK" && rc=0   # 읽기 실패면 지우지 않는다
  rm -f "$R"; return $rc
}

# ── 분리 실행: 본체를 1회성 예약 작업으로 넘기고 이 셸은 끝난다 ─────────────────────────────
if [ "$FOREGROUND" -eq 0 ]; then
  RUNNER="$(cd "$RUNNER" && pwd)"; STATE="$(cd "$STATE" && pwd)"   # 예약 작업은 System32 에서 시작한다 — 상대 경로를 절대 경로로
  GAPLOG="$STATE/gap-apply.log"; MLOCK="$STATE/gap-apply.lock"; CANCEL="$STATE/gap-apply.cancel"
  DNAME="${GAP_DETACH_TASK:-$TASK-gap-apply}"; LAUNCH="$STATE/gap-apply.launch"
  SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
  # 띄우기 잠금 — 요청 둘이 같은 실행 스크립트·예약 작업을 덮어쓰지 않게(본체가 유지보수 잠금을 잡을 때까지 직렬화)
  if ! ( set -o noclobber; echo "$$ $(date '+%F %T')" > "$LAUNCH" ) 2>/dev/null; then
    if [ -z "$(find "$LAUNCH" -mmin +5 2>/dev/null)" ]; then echo "다른 분리 실행 요청이 띄우는 중입니다($LAUNCH) — 아무것도 하지 않음"; exit 2; fi
    rm -f "$LAUNCH"; ( set -o noclobber; echo "$$ $(date '+%F %T')" > "$LAUNCH" ) 2>/dev/null || { echo "띄우기 잠금을 잡지 못함 — 아무것도 하지 않음"; exit 2; }
  fi
  trap 'rm -f "$LAUNCH"' EXIT
  if mlock_alive; then echo "다른 gap-apply 가 이미 대기 중입니다($MLOCK: $(cat "$MLOCK" 2>/dev/null)) — 아무것도 하지 않음"; exit 2; fi
  if [ "$APPLY_IDX" -ge 0 ]; then case "$APPLY" in /*|[A-Za-z]:*) ;; *) PASS[$APPLY_IDX]="$(pwd)/$APPLY" ;; esac; fi
  REQ="$(date +%s)-$$"; DSH="$STATE/gap-apply-detached-$REQ.sh"   # 요청마다 다른 실행 스크립트 — 늦게 뜬 예약이 다른 요청의 인자를 읽지 않게
  rm -f "$STATE"/gap-apply-detached-*.sh 2>/dev/null   # 지난 요청의 실행 스크립트(띄우기 잠금 안이라 다른 요청 것은 없다)
  {
    echo '#!/usr/bin/env bash'
    printf 'export AUTO_RUNNER_DIR=%q AUTO_BATCH_STATE_DIR=%q AUTO_RUNNER_TASK=%q GAP_REQ_ID=%q PATH=%q\n' "$RUNNER" "$STATE" "$TASK" "$REQ" "$PATH"
    [ -z "${ENGINE_CANONICAL:-}" ] || printf 'export ENGINE_CANONICAL=%q\n' "$(cd "$ENGINE_CANONICAL" && pwd)"
    # 화면 출력은 파일로 — 콘솔 없이(conhost --headless) 뜬 본체가 화면 쓰기(tee)에서 멈춘 실측(12-20 시험)
    printf 'bash %q --go --foreground' "$SELF"; printf ' %q' "${PASS[@]}"; printf ' >> %q 2>&1 < /dev/null\n' "$STATE/gap-apply-detached.out"
    echo 'rc=$?'   # 본체 종료 코드를 먼저 잡는다(date 가 $? 를 덮어 늘 0 으로 찍히던 결함 · 교차 검토)
    printf 'echo "$(date "+%%F %%T") [gap-apply] 분리 실행 본체 끝 req=%s exit=$rc" >> %q\n' "$REQ" "$GAPLOG"
    echo 'exit $rc' 
  } > "$DSH.tmp" && mv -f "$DSH.tmp" "$DSH" || { echo "분리 실행 스크립트를 쓰지 못함: $DSH — 아무것도 하지 않음"; exit 2; }
  BASHW="$(cygpath -w "$(command -v bash)")"
  reg="$(psx "\$ErrorActionPreference = 'Stop'; \$a = New-ScheduledTaskAction -Execute \"\$env:WINDIR\\System32\\conhost.exe\" -Argument '--headless \"$BASHW\" \"$(cygpath -m "$DSH")\"'; \$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew; Register-ScheduledTask -TaskName '$DNAME' -Action \$a -Settings \$s -Force | Out-Null; Start-ScheduledTask -TaskName '$DNAME'; 'REGISTERED'" 2>&1)"
  case "$reg" in *REGISTERED*) ;; *) echo "🔴 분리 실행 예약 작업을 등록·시작하지 못함 — 아무것도 하지 않음: $(echo "$reg" | tail -2 | tr '\n' ' ')"; exit 2 ;; esac
  for i in $(seq 1 45); do   # 본체가 이 요청 번호로 유지보수 잠금을 잡으면 시작된 것이다
    case "$(cat "$MLOCK" 2>/dev/null)" in *"req=$REQ"*)
      now_lock="$(cat "$MLOCK" 2>/dev/null)"; echo "분리 실행 시작 — 예약 작업 '$DNAME' (본체 pid ${now_lock%% *} · 요청 $REQ) · 진행 = $GAPLOG · 취소 = $CANCEL"; exit 0 ;;
    esac
    end="$(grep -a "분리 실행 본체 끝 req=$REQ " "$GAPLOG" 2>/dev/null | tail -1)"
    if [ -n "$end" ]; then rc="${end##*exit=}"; echo "분리 실행 본체가 이미 끝남(exit=$rc) — $GAPLOG 마지막 줄 참고"; tail -3 "$GAPLOG"; exit "${rc:-2}"; fi
    sleep 2
  done
  echo "🔴 분리 실행을 확인하지 못함(90초 안에 본체가 유지보수 잠금을 잡지 않음) — 예약 작업 '$DNAME' 과 $STATE/gap-apply-detached.out 을 볼 것"; exit 2
fi
task_enabled() { psx "(Get-ScheduledTask -TaskName '$TASK' -ErrorAction Stop).Settings.Enabled"; }   # True / False / (실패 시 빈 값)

# ── 예약 끔 표식(2026-12-19 · 12-18 실사고 2건: 경계 대기 중 대화 창 종료·PC 종료로 같이 죽어 trap 이 안 돌고 예약이 꺼진 채 23~24시간) ──
# 끌 때 <상태>/gap-apply.disabled.json 에 winpid·원래 상태·단계(waiting→applying)·시한을 남긴다. 정상 종료면 지운다.
# 주인이 죽은 표식은 ① 다음 gap-apply 가 원래 상태를 이어받고 ② 감시자(watchdog)가 waiting 단계면 예약을 되살리고 그 밖이면 경보한다.
# 사람이 일부러 세울 때는 <상태>/runner-paused 파일을 만든다(감시자가 조용히 둔다).
MARK="$STATE/gap-apply.disabled.json"
MYPID="$(cat /proc/$$/winpid 2>/dev/null || echo $$)"
MYSTART="$(proc_start "$MYPID")"
# 자기 시작 시각을 못 읽으면 잠금·표식에 주인을 정확히 남길 수 없다 — 아무것도 하지 않고 끝낸다(4·5차 교차 검토)
case "$MYSTART" in ''|none) echo "자기 프로세스 시작 시각을 읽지 못함(pid $MYPID) — 아무것도 하지 않음(잠시 뒤 다시)"; exit 2 ;; esac
mark_field() { sed -n "s/.*\"$1\":\"\\{0,1\\}\\([^\",}]*\\).*/\\1/p" "$MARK" 2>/dev/null | head -1; }
# restoring = 경계를 기다리는 것이 아니라 예약을 되살리는 중(2026-12-24) — 단계는 waiting 그대로라 감시자 복구는 종전과 같고, 새로 뜬 러너만 이 칸을 보고 틈을 내주지 않는다.
write_mark() {   # $1 = 단계(waiting / applying / human / hold) · $2 = restoring(선택)
  local dl; dl="$(date -d "+$((WAIT_MIN + 60)) minutes" '+%FT%T%z' 2>/dev/null || true)"
  printf '{"winpid":%s,"start":"%s","orig":"%s","phase":"%s","at":"%s","deadline":"%s"%s}\n' "$MYPID" "$MYSTART" "$ORIG" "$1" "$(date '+%FT%T%z')" "$dl" "${2:+,\"$2\":true}" > "$MARK.tmp" && mv -f "$MARK.tmp" "$MARK"
}

# ── 유지보수 잠금: 같은 러너에 둘이 동시에 끼어들지 않는다 ─────────────────────────────────
# 감시자(watchdog)도 예약을 되살릴 때 같은 잠금을 잡는다 — 둘이 같은 표식·예약을 동시에 만지지 않는다.
LOCKLINE="$MYPID $(date '+%F %T')${GAP_REQ_ID:+ req=$GAP_REQ_ID} st=$MYSTART"   # st = 주인 시작 시각(pid 재사용 구별)
if ! ( set -o noclobber; echo "$LOCKLINE" > "$MLOCK" ) 2>/dev/null; then
  old="$(cat "$MLOCK" 2>/dev/null)"
  if mlock_alive; then
    echo "다른 gap-apply(또는 되살리는 중인 감시자)가 잠금을 쥐고 있습니다($MLOCK: $old) — 아무것도 하지 않음"; exit 2
  fi
  reclaim_dead_mlock "$old" || { echo "죽은 유지보수 잠금을 회수하지 못함(다른 쪽이 회수 중 · $MLOCK.reclaim 이 10분 넘게 남아 있으면 회수하다 죽은 흔적이니 사람이 지울 것) — 아무것도 하지 않음"; exit 2; }
  say "주인이 죽은 유지보수 잠금 정리($old)"
  ( set -o noclobber; echo "$LOCKLINE" > "$MLOCK" ) 2>/dev/null || { echo "유지보수 잠금을 잡지 못함 — 아무것도 하지 않음"; exit 2; }
fi
own_mlock() {   # 자기 잠금인가 — 읽기 오류면 1초 간격으로 3번 더 읽는다(일시 오류를 「잠금 잃음」으로 보지 않게 · 6·7차 교차 검토)
  local cur k
  for k in 0 1 2 3; do
    [ "$k" -eq 0 ] || sleep 1
    cur="$(cat "$MLOCK" 2>/dev/null)" && { [ "$cur" = "$LOCKLINE" ]; return; }
    [ -e "$MLOCK" ] || return 1
  done
  return 1
}
drop_mlock() { own_mlock && rm -f "$MLOCK"; return 0; }   # 자기 잠금일 때만 놓는다(남이 회수 뒤 새로 잡은 잠금을 지우지 않게)

ORIG="$(task_enabled || true)"
case "$ORIG" in True|False) ;; *) drop_mlock; echo "예약작업 '$TASK' 상태를 읽지 못함 — 아무것도 하지 않음"; exit 2 ;; esac
# 앞선 gap-apply 가 경계 대기 중 예약을 끈 채 죽었으면(표식 waiting · 주인 없음) 그때의 원래 상태를 이어받는다 —
# 종전엔 「예약은 원래 꺼져 있었다 — 끈 채로 둔다」로 끝나 꺼짐이 굳었다(BarosBid 12-19 13:11).
mark_owner_gone() {   # 주인이 없다 — 시작 시각이 기록된 표식은 pid + 시작 시각으로, 옛 표식은 pid 생존·시한으로(재부팅 뒤 pid 재사용 대비)
  local st; st="$(mark_field start)"
  if [ -n "$st" ]; then ! owner_alive "$(mark_field winpid)" "$st"; return; fi
  local dl; dl="$(date -d "$(mark_field deadline)" +%s 2>/dev/null || echo 0)"
  ! pid_alive "$(mark_field winpid)" || { [ "$dl" -gt 0 ] && [ "$(date +%s)" -gt "$dl" ]; }
}
if [ "$ORIG" = "False" ] && [ -f "$MARK" ] && [ "$(mark_field phase)" = "waiting" ] && mark_owner_gone; then
  ORIG="$(mark_field orig)"; [ "$ORIG" = "True" ] || ORIG=False
  say "앞선 gap-apply(pid $(mark_field winpid))가 예약을 끈 채 사라졌음 — 원래 상태 $ORIG 를 이어받는다"
fi

# ── 배치 경계 되물림(--batch-edge) — batch-edge.mjs 가 찍은 줄을 로그로 옮긴다. 오류면 비0(되물림만 접고 종전대로 기다린다) ──
[ "$BATCH_EDGE" -eq 0 ] || EDGE=("$(cygpath -ma "$OPS_DIR/batch-edge.mjs")" "$(cygpath -ma "$STATE")" "$(cygpath -ma "$RUNNER")")
EDGE_LEFT=0   # 되물린 배치의 프로세스가 남았는지 모른다 — 러너가 스스로 끝나도 정지 확인을 거친다
edge() {   # $1 = start / tick / refund / alive(남은 것이 있으면 3)
  [ "$BATCH_EDGE" -eq 1 ] || return 0
  local out l rc=0
  out="$(EDGE_DEADLINE="${edge_deadline:-0}" EDGE_LOCKLINE="$LOCKLINE" node "${EDGE[0]}" "$1" "${EDGE[@]:1}" 2>&1)" || rc=$?
  case "$rc" in 0|3) ;; *) out="⚠ 배치 경계 되물림($1) 오류 — ${out:0:300}"; [ ! -f "$STATE/gap-apply.batch-edge.hit.json" ] || EDGE_LEFT=1 ;; esac
  [ -z "$out" ] || while IFS= read -r l; do say "$l"; done <<< "$out"
  case "$out" in *"를 되물림(pid"*) poll=1 ;; esac   # 라운드가 곧 마감된다 — 다음 라운드가 시작하기 전에 경계 줄을 보게 촘촘히
  case "$out" in *"남은 프로세스를 다시 확인한다"*) EDGE_LEFT=1; poll=1 ;; esac
  return $rc
}
edge_safe() {   # 적용 전과 모든 종료 경로에서 환불·재개보다 먼저 확인한다
  [ "$BATCH_EDGE" -eq 1 ] && { [ "$EDGE_LEFT" -eq 1 ] || [ -f "$STATE/gap-apply.batch-edge.hit.json" ]; } || return 0
  edge alive || { SAFE=0; return 1; }
  EDGE_LEFT=0
}
edge_refund() {   # 러너가 멈춰 있고 예약이 꺼져 있고 잠금이 내 것일 때만 원장을 되돌린다(나머지 확인은 batch-edge.mjs) — 아니면 기록을 남겨 다음 요청이 잇는다
  [ "$BATCH_EDGE" -eq 1 ] && [ -f "$STATE/gap-apply.batch-edge.hit.json" ] || return 0
  if [ "$(task_enabled || true)" = "False" ] && own_mlock; then edge refund || true; else say "⚠ 예약 꺼짐·유지보수 잠금을 확인하지 못해 되물린 스토리의 원장 되돌리기를 미룬다"; fi
}

TOUCHED=0       # 예약 끄기를 시도했는지 — 0 이면(표식 쓰기 전 실패) 끝날 때 예약을 건드리지 않는다
RESUME=1        # 끝날 때 예약을 원래 상태로 되돌릴지(기본 예) — --hold 가 성공했을 때만 0
SAFE=1          # 작업 트리·프로세스 상태를 확인했는지 — 0 이면 러너를 재개하지 않는다
if [ "$BATCH_EDGE" -eq 1 ] && [ "$ORIG" != "True" ]; then
  # 앞선 되물림 때문에 꺼 둔 예약이면 미확인 기록을 건너뛰어 적용하지 않는다.
  edge_safe || { write_mark human; drop_mlock; exit 3; }
  BATCH_EDGE=0; say "예약이 원래 꺼져 있었다 — 배치 경계에서 되물리지 않는다(라운드 경계만 기다린다)"
fi
restore_task() {
  local rc=$?
  restore_task_body || rc=3
  drop_mlock   # 잠금은 표식 정리까지 끝난 뒤에 놓는다(먼저 놓으면 새 gap-apply·감시자가 끼어든다)
  exit "$rc"
}
restore_task_body() {
  [ "$TOUCHED" -eq 1 ] || return 0
  if ! own_mlock; then   # 잠금을 잃었다(다른 쪽이 죽은 것으로 보고 회수) — 표식·예약은 이제 그쪽 몫이라 건드리지 않는다
    say "🔴 유지보수 잠금을 잃음($(cat "$MLOCK" 2>/dev/null || echo 없음)) — 예약 '$TASK'·끔 표식을 건드리지 않는다. 예약 상태를 사람이 확인할 것"
    return 1
  fi
  [ "$SAFE" -ne 1 ] || edge_safe
  if [ "$SAFE" -ne 1 ]; then
    [ -f "$MARK" ] && write_mark human   # 감시자가 되살리지 않고 경보만 하게
    say "🔴 상태를 확인하지 못해 러너를 재개하지 않는다 — 예약 '$TASK' 은 꺼진 채다. 러너 폴더의 작업 트리와 남은 프로세스를 사람이 확인한 뒤 Enable/Start-ScheduledTask 할 것"
    return 1
  fi
  edge_refund   # 되물린 뒤 적용까지 못 간 길(취소·시한 초과) — 이미 했거나 되물린 것이 없으면 아무 일도 안 한다
  if [ "$RESUME" -ne 1 ]; then [ -f "$MARK" ] && write_mark hold; return; fi
  if [ "$ORIG" != "True" ]; then rm -f "$MARK"; say "예약은 원래 꺼져 있었다 — 끈 채로 둔다"; return; fi
  # 표식은 예약이 **실제로 켜진 것을 확인한 뒤에만** 지운다(2026-12-20) — 종전엔 먼저 지워서 3회 켜기 실패면
  # 「표식 없는 꺼짐」이 남아 감시자가 되살리지 못하고 경보만 했다. 실패하면 표식을 그대로 둔다(waiting 이면 감시자가 되살린다).
  # 여기 오면 작업 트리는 확인된 상태다(무접촉 · 커밋 끝 · 되돌림 확인) — 켜기 전에 표식을 waiting 으로 돌려 둔다.
  # 켜기가 실패해 이 셸이 끝나면 감시자가 다음 회차에 되살린다(종전: applying 이 남아 경보만).
  local handed=1
  if [ -f "$MARK" ]; then write_mark waiting restoring || write_mark waiting restoring || { handed=0; say "⚠ 표식을 waiting 으로 돌리지 못함(지금 $(mark_field phase)) — 켜기가 실패하면 감시자는 경보만 한다"; }; fi
  local i now
  for i in 1 2 3; do
    psx "Enable-ScheduledTask -TaskName '$TASK' | Out-Null; Start-ScheduledTask -TaskName '$TASK'" >/dev/null 2>&1 || true
    now="$(task_enabled || true)"
    [ "$now" = "True" ] && break
    sleep 5
  done
  if [ "$now" != "True" ]; then
    if [ "$handed" -eq 1 ]; then say "🔴 예약 '$TASK' 을 다시 켜지 못함(3회) — 표식(waiting)을 남겨 둔다(감시자가 되살린다) · 안 되면 사람이 Enable-ScheduledTask"
    else say "🔴 예약 '$TASK' 을 다시 켜지 못함(3회) · 표식도 $(mark_field phase) 그대로 — 감시자는 경보만 한다 · 사람이 Enable-ScheduledTask 할 것"; fi
    return 1
  fi
  rm -f "$MARK"
  say "예약 다시 켬(확인: Enabled=True)"
  sleep 20
  if [ -f "$LOCK" ]; then
    say "재개 확인 — lock 생성됨"
  else
    psx "Start-ScheduledTask -TaskName '$TASK'" >/dev/null 2>&1 || true
    sleep 10
    if [ -f "$LOCK" ]; then say "재기동 1회 — lock 있음"; else say "재기동 1회 — lock 없음(할 일이 없거나 기동 실패 · 일지 확인)"; fi
  fi
}
trap restore_task EXIT

rm -f "$CANCEL"
# 표식을 **먼저** 쓰고 끈다(2026-12-20 교차 검토) — 끈 직후~표식 사이에 PC 가 꺼지면 「표식 없는 꺼짐」이 남아 감시자가 되살리지 못했다.
write_mark waiting || { say "끔 표식을 쓰지 못함 — 예약을 끄지 않는다"; exit 2; }
TOUCHED=1
psx "Disable-ScheduledTask -TaskName '$TASK' | Out-Null" >/dev/null 2>&1 || true
[ "$(task_enabled || true)" = "False" ] || { say "예약을 끄지 못함 — 아무것도 하지 않음"; exit 2; }
say "예약 끔(확인) — 라운드 경계 또는 lock 부재 대기(최대 ${WAIT_MIN}분 · 5초 폴링 · 취소 = $CANCEL)"

count_marks() { tr -d '\000' < "$SLOTS" 2>/dev/null | grep -a -c "$ROUND_DONE_MARK" || true; }
# 경계 줄 뒤에 새 배치 머리줄이 이미 찍혔으면 늦은 것이다 — 그 경계는 버리고 다음 경계를 기다린다.
# 머리줄 = run-night 이 batch.label 을 그대로 찍는 `==== <라벨> ====`(라벨은 「회수 22-7 …」「신규 12-8 …」「FABLE-1: …」 등 자유형 · 2026-12-21 astra 진단 —
# 종전 `AUTO-숫자|B숫자` 만 보다가 실제 머리줄을 못 알아봐 돌고 있는 라운드를 멈출 수 있었다). 슬롯 끝 줄 「==== 야간 배치 종료 — …」는 새 배치가 아니다.
started_after_mark() { tr -d '\000' < "$SLOTS" 2>/dev/null | awk -v m="$ROUND_DONE_MARK" 'index($0,m){seen=1;late=0;next} seen && /^==== / && !/^==== 야간 배치 종료/{late=1} END{print (late?1:0)}'; }
base=$(count_marks); hit=0; poll=5
t0=$SECONDS; note_at=$((SECONDS + 600))   # --batch-edge 는 바퀴 길이가 들쭉날쭉해 경과 시간으로 끝낸다(없으면 종전대로 바퀴 수)
if [ "$BATCH_EDGE" -eq 1 ]; then edge_deadline=$(( $(date +%s%3N || echo 0) + WAIT_MIN * 60000 )); fi
edge start; edge_on=$?
for ((i = 1; BATCH_EDGE || i <= WAIT_MIN * 12; i++)); do
  [ "$BATCH_EDGE" -eq 0 ] || [ $((SECONDS - t0)) -lt $((WAIT_MIN * 60)) ] || break
  if [ -f "$CANCEL" ]; then say "취소 — 아무것도 하지 않음"; exit 0; fi
  if [ ! -f "$LOCK" ]; then hit=1; break; fi
  now=$(count_marks)
  if [ "$now" -gt "$base" ]; then
    if [ "$(started_after_mark)" = "0" ]; then hit=2; break; fi
    say "경계를 놓침(다음 라운드가 이미 시작) — 다음 경계를 기다린다"; base=$now; poll=5
  fi
  [ "$edge_on" -ne 0 ] || edge tick || edge_on=1
  if [ "$BATCH_EDGE" -eq 1 ]; then [ "$SECONDS" -lt "$note_at" ] || { say "대기 $(((SECONDS - t0) / 60))분째"; note_at=$((SECONDS + 600)); }
  elif [ $((i % 120)) -eq 0 ]; then say "대기 $((i / 12))분째"; fi
  sleep $poll
done
if [ "$hit" -eq 0 ]; then say "${WAIT_MIN}분 경과 — 적용 생략(라운드가 더 길다 · 다시 걸 것)"; exit 1; fi
# 러너가 스스로 끝난 경우의 안정 대기는 applying 을 쓰기 **전에** 한다 — 아직 작업 트리 무접촉이라 여기서 죽어도 표식 waiting 이 남아 감시자가 되살린다(2026-12-24).
[ "$hit" -ne 1 ] || { say "lock 없음(러너 종료) — 바로 진행"; sleep 8; }
if [ -f "$CANCEL" ]; then say "취소 — 아무것도 하지 않음"; exit 0; fi   # 안정 대기 사이에 들어온 취소
own_mlock || { say "🔴 유지보수 잠금을 잃음 — 적용하지 않는다"; exit 3; }
write_mark applying || { say "적용 표식을 쓰지 못함 — 적용하지 않는다(러너 트리 무접촉 · 재개)"; exit 1; }
# 여기부터 커밋·되돌림 확인까지 종료 신호(창 닫힘 SIGHUP·SIGTERM·Ctrl+C)를 받으면 작업 트리 상태를 모르므로 재개하지 않는다(교차 검토).
trap 'SAFE=0; say "🔴 적용 구간에서 종료 신호 — 재개하지 않는다"; exit 3' TERM INT HUP   # 여기부터 러너 트리를 건드린다 — 중간에 죽으면 감시자는 되살리지 않고 경보만 한다

cd "$RUNNER" || { say "러너 폴더로 못 들어감: $RUNNER"; exit 2; }
LEDGER="_bmad-output/implementation-artifacts/auto-pipeline-logs"
ledger_commit() {
  # 사람이 미리 스테이징해 둔 것이 장부 커밋에 섞이지 않게 장부 4파일만 경로 지정으로 커밋한다.
  local files=()
  for f in run-summary.log state.json exit-info.json night-last-run.md; do
    # 추적 안 되는 무시 대상(러너 .gitignore `*.log` 의 run-summary.log 등)은 뺀다 — 넣으면 pathspec 불일치로 커밋 전체가 실패해 추적 중인 장부까지 안 남는다.
    local p="$LEDGER/$f"
    if git ls-files --error-unmatch "$p" >/dev/null 2>&1; then files+=("$p")
    elif [ -e "$p" ] && ! git check-ignore -q "$p"; then files+=("$p"); fi
  done
  [ ${#files[@]} -gt 0 ] || { say "엔진 장부 파일 없음"; return; }
  git add -A -- "${files[@]}" 2>>"$GAPLOG"
  if [ -n "$(git diff --cached --name-only -- "${files[@]}")" ]; then
    if git -c core.editor=true commit -q -m "chore(batch): $(date '+%F %H:%M') 경계 정지 시점 엔진 장부 — gap-apply · 정지 순간 라운드는 재개 뒤 새로 편성" -- "${files[@]}" >>"$GAPLOG" 2>&1; then
      say "엔진 장부 커밋 $(git rev-parse --short HEAD)"
    else
      say "엔진 장부 커밋 실패(계속)"
    fi
  else
    say "엔진 장부 변경 없음"
  fi
}
if [ "$hit" -eq 2 ] || [ "$EDGE_LEFT" -eq 1 ]; then
  say "라운드 경계 도달 — 러너 정지"
  psx "Stop-ScheduledTask -TaskName '$TASK'" >/dev/null 2>&1 || true
  sleep 2
  out="$(powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$(cygpath -w "$OPS_DIR/stop-runner-tree.ps1")" -RunnerDir "$(cygpath -w "$RUNNER")" -LockFile "$(cygpath -w "$LOCK")" | tr -d '\r')"
  echo "$out" >> "$GAPLOG"
  left="$(echo "$out" | sed -n 's/^remaining=//p' | tail -1)"
  if [ "${left:-x}" != "0" ]; then SAFE=0; say "🔴 러너 프로세스가 남아 있음(remaining=${left:-알 수 없음}) — lock 을 지우지 않고 멈춘다"; exit 3; fi
  edge_safe || exit 3
  say "러너 프로세스 0 확인"
  sleep 10; ledger_commit; sleep 5; ledger_commit
  if [ -f "$LOCK" ]; then rm -f "$LOCK"; say "lock 제거"; fi
else
  edge_safe || exit 3
  ledger_commit
fi
edge_refund   # 러너가 멈춘 것을 확인한 뒤에만 편성 원장을 되돌린다
if [ "$HOLD" -eq 1 ]; then
  RESUME=0
  say "정지 완료 — 예약은 끈 채로 둔다(재개 = Enable/Start-ScheduledTask '$TASK') · HEAD $(git rev-parse --short HEAD)"
  exit 0
fi

# ── 잔여물 보존: 추적·미추적을 가리지 않고 전부 stash 한다. 보존을 확인하지 못하면 아무것도 적용하지 않는다 ──
STASH=""; LEFT_UNTRACKED=""
if [ -n "$(git status --porcelain)" ]; then
  label="gap-apply 경계 잔여물 $(date '+%F %H:%M:%S')"
  # 보존의 기준 = stash 가 만들어졌고 **추적 파일 변경이 0** 인 것. 잠긴 폴더(다른 프로세스가 쥔 로그 폴더 등)는 stash 에 담긴 뒤
  # 지워지지 않아 미추적으로 남을 수 있다 — 내용은 stash 에 있으므로 보존 실패가 아니다. 남은 미추적은 적어 두고 계속한다.
  before_stash="$(git rev-parse -q --verify 'stash@{0}' 2>/dev/null || true)"
  git stash push -u -m "$label" >>"$GAPLOG" 2>&1 || true
  after_stash="$(git rev-parse -q --verify 'stash@{0}' 2>/dev/null || true)"
  if [ -n "$after_stash" ] && [ "$after_stash" != "$before_stash" ] && [ -z "$(git status --porcelain --untracked-files=no)" ]; then
    STASH="$(git rev-parse --short 'stash@{0}')"
    say "잔여물 보존 — stash $STASH 「$label」(꺼내기: git stash list → git stash pop · 러너가 멈춘 틈에만)"
    LEFT_UNTRACKED="$(git status --porcelain | grep '^?? ' | cut -c4- || true)"
    [ -z "$LEFT_UNTRACKED" ] || say "참고 — 잠겨서 못 치운 미추적 $(echo "$LEFT_UNTRACKED" | wc -l)건(내용은 stash 에 있음): $(echo "$LEFT_UNTRACKED" | head -3 | tr '
' ' ')"
  else
    # 러너를 세운 뒤 보존만 못 한 것이다 — 작업 트리는 건드리지 않았으므로 러너를 다시 돌려도 안전하다(적용만 건너뛴다).
    say "🔴 잔여물 보존 실패 — 적용하지 않는다(작업 트리 무변경 · 러너는 재개한다)"; exit 1
  fi
fi
# 여기부터 작업 트리는 깨끗하다 = 아래에서 생기는 변경은 전부 적용 스크립트가 만든 것이다.
rollback() {   # 0 = 되돌림 확인 · 1 = 확인하지 못함(SAFE=0)
  git reset -q --hard "$before" >>"$GAPLOG" 2>&1
  git clean -q -fd >>"$GAPLOG" 2>&1 || true   # 무시 목록(.gitignore)의 파일은 건드리지 않는다(-x 없음) · 잠긴 폴더는 남을 수 있다
  now_untracked="$(git status --porcelain | grep '^?? ' | cut -c4- || true)"
  extra="$(comm -13 <(echo "${LEFT_UNTRACKED:-}" | sort) <(echo "$now_untracked" | sort) | grep -v '^$' || true)"
  if [ -n "$(git status --porcelain --untracked-files=no)" ] || [ -n "$extra" ] || [ "$(git rev-parse HEAD)" != "$before" ]; then SAFE=0; NOTE="$NOTE · 되돌림을 확인하지 못함"; say "🔴 되돌림을 확인하지 못함"; return 1; fi
  say "되돌림 확인 — HEAD ${before:0:8} · 작업 트리 깨끗함${STASH:+ · 잔여물은 stash $STASH 에 그대로}"
  return 0   # 위 say 의 성패(tee)가 되돌림 판정으로 새지 않게
}
PIN_BAK=""
# 반영 1건 — 첫 건과 이어 받은 건이 같은 절차를 밟는다. 0 = 커밋(SHA) 또는 변경 0(SHA 빈 값) · 1 = 되돌림 확인(NOTE = 까닭) · 3 = 상태를 확인하지 못함(SAFE=0)
apply_one() {   # $1 = 적용 스크립트 · $2… = git commit 의 메시지 인자
  local script="$1" rc changed_now outside after; shift
  before=$(git rev-parse HEAD); SHA=""; NOTE=""
  bash "$script" 2>&1 | tee -a "$GAPLOG"; rc=${PIPESTATUS[0]}
  if [ "$rc" -ne 0 ]; then NOTE="적용 스크립트 실패 exit=$rc"; say "적용 스크립트 실패 exit=$rc — 되돌림"; rollback || return 3; return 1; fi
  changed_now="$(git status --porcelain | grep -v -x -F -f <(echo "${LEFT_UNTRACKED:-}" | sed 's/^/?? /' | grep -v '^?? $' || true) || true)"
  [ -n "$changed_now" ] || { say "변경 0 — 커밋 없음"; return 0; }
  # shellcheck disable=SC2086
  git add -A -- $ADD >>"$GAPLOG" 2>&1
  outside="$(git status --porcelain | grep -v '^[AMDR]  ' | grep -v -x -F -f <(echo "${LEFT_UNTRACKED:-}" | sed 's/^/?? /' | grep -v '^?? $' || true) || true)"
  if [ -n "$outside" ]; then NOTE="커밋 범위($ADD) 밖을 바꿈"; say "적용 스크립트가 커밋 범위($ADD) 밖을 바꿈 — 되돌림: $(echo "$outside" | head -3 | tr '\n' ' ')"; rollback || return 3; return 1; fi
  if git -c core.editor=true commit -q "$@" >>"$GAPLOG" 2>&1; then
    SHA="$(git rev-parse --short HEAD)"; say "커밋 $SHA (이전 ${before:0:8})"
  else
    NOTE="커밋 실패"; say "커밋 실패 — 되돌림"; rollback || return 3; return 1
  fi
  # tools/auto(엔진·설정)가 바뀌었으면 런타임 핀을 새 커밋으로 — 안 하면 다음 슬롯이 「핀 불일치」로 선다.
  if [ -f "$PIN" ] && git show --name-only --format= HEAD | grep -q "^tools/auto/"; then
    after=$(git rev-parse HEAD)
    [ -n "$PIN_BAK" ] || { PIN_BAK="$PIN.bak-$(date +%Y%m%d-%H%M%S)"; cp "$PIN" "$PIN_BAK"; }   # 틈마다 한 번만(원본) — 이름은 초까지(분 단위면 같은 분에 열린 다음 틈이 덮는다)
    if node "$OPS_DIR/cfg.mjs" --pin "$(cygpath -w "$PIN")" "$after"; then say "핀 재기록 → ${after:0:8}"; else SAFE=0; NOTE="핀 재기록 실패"; say "🔴 핀 재기록 실패 — 재개하지 않는다(재개하면 다음 슬롯이 「핀 불일치」로 선다 · 백업 $PIN.bak-* · 사람이 핀을 고친 뒤 Enable-ScheduledTask)"; return 3; fi
  fi
}

# ── 한 틈에 여러 건(2026-12-25 · Baroos 12-25: 줄에 여럿이 있어도 몇 시간에 한 번인 틈마다 1건만 들어갔다) ──
# 줄 도구를 못 부르거나(교체 중인 옛 판 · 줄 잠금) 받을 것이 없으면 말없이 종전대로 재개한다.
queue() { AUTO_BATCH_STATE_DIR="$(cygpath -ma "$STATE")" MSYS2_ARG_CONV_EXCL='*' node "$(cygpath -ma "$OPS_DIR/gap-queue.mjs")" "$@" 2>/dev/null; }
settle() { queue settle --id "$1" --req "$GAP_REQ_ID" --exit "$2" ${SHA:+--commit "$SHA"} ${NOTE:+--note "$NOTE"} >/dev/null; }
apply_chain() {   # 0 = 재개해도 된다 · 3 = 상태를 확인하지 못함(SAFE=0)
  # 엔진 폴더(ENGINE_CANONICAL)는 첫 건의 환경이라 뒤 건에 새지 않게 아예 이어 받지 않는다
  [ -n "${GAP_REQ_ID:-}" ] && [ -z "${ENGINE_CANONICAL:-}" ] || return 0
  local n got rc item   # item = id · 적용 스크립트 · 메시지 파일 · --add
  for n in 2 3 4 5 6 7 8 9 10; do
    [ ! -f "$CANCEL" ] && own_mlock || return 0
    # 앞 건 뒤에 남은 변경이 있으면(커밋 훅 등) 이어 받지 않는다 — 뒤 건의 커밋에 섞이거나 되돌림에 지워진다. 다음 틈의 잔여물 보존이 맡는다
    [ -z "$(git status --porcelain | grep -v -x -F -f <(echo "${LEFT_UNTRACKED:-}" | sed 's/^/?? /' | grep -v '^?? $' || true) || true)" ] || return 0
    got="$(queue claim --req "$GAP_REQ_ID")" && [ -n "$got" ] || return 0
    mapfile -t item < <(printf '%s' "$got" | node -e 'const o = JSON.parse(require("fs").readFileSync(0, "utf8")); console.log([o.id, o.script, o.msgFile, (o.add ?? "").replace(/\s+/g, " ")].join("\n"))' 2>/dev/null)
    [ "${#item[@]}" -eq 4 ] || return 0
    say "이어 받음 id=${item[0]} req=$GAP_REQ_ID — 같은 멈춤에서 넣는다(${n}번째)"   # gap-queue 가 이 줄로 첫 건의 결과와 가른다
    ADD="$ADD0${item[3]:+ ${item[3]}}"; rc=0; n_chain=$((n_chain + 1))
    if [ -f "$CANCEL" ]; then rc=1; SHA=""; NOTE="취소됨"; say "취소 — 이어 받은 건은 적용하지 않음"   # 줄 잠금을 기다리는 사이 들어온 취소
    elif write_mark applying; then apply_one "${item[1]}" -F "${item[2]}" || rc=$?   # 표식을 다시 써 시한을 이 건부터 잰다
    else rc=1; SHA=""; NOTE="적용 표식을 쓰지 못함"; say "적용 표식을 쓰지 못함 — 이어 받은 건은 적용하지 않는다"; fi
    settle "${item[0]}" "$rc" || settle "${item[0]}" "$rc" || { say "🔴 이어 받은 건 ${item[0]} 의 결과를 반영 줄에 적지 못함(${SHA:+커밋 $SHA · }${NOTE:-성공}) — 더 받지 않는다"; [ "$rc" -eq 3 ] || rc=1; }
    [ "$rc" -ne 3 ] || return 3
    [ "$rc" -eq 0 ] || return 0
  done
}
apply_one "$APPLY" -m "$MSG"; rc=$?
[ "$rc" -eq 0 ] || exit "$rc"
committed="$SHA"; n_chain=0
apply_chain || exit 3
[ -n "$committed" ] || [ "$n_chain" -gt 0 ] || exit 0   # 변경 0 으로 끝
trap - TERM INT HUP   # 커밋·핀 재기록까지 끝났다 — 여기부터는 재개해도 안전
say "완료 — 재개"
