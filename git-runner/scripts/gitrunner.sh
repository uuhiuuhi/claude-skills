#!/usr/bin/env bash
# 깃러너 — 배포 요청서 1건씩: 최신 main 과 합치기 → 합친 판 검사 → main 푸시 → 운영 DB 덧셈 적용 → 화면 배포 → 실측 → RELEASE-LOG
# (👤 2026-11-11 「깃러너 = 배포·main 전담 · 요청 오면 바로 main 먼저 → 배포 · 운영 DB 덧셈도 예약 작업이 직접」)
# 실행 = 예약 작업 BaroOS-gitrunner(1분마다 · 요청 없으면 바로 끝) 또는 손으로 `bash gitrunner.sh`.
# 요청서 양식 = 같은 폴더 REQUEST-FORM.md · 넣는 곳 = queue/ · 결과 = done/<id>.result.json(성공) · held/<id>.result.json(멈춤 = 깃러너 창 몫)
# 멈추는 경우(아무것도 올리지 않음): 합치기 충돌 · 검사 RED · 👤 업무 확인이 필요한 변경(예약 실행·발송 켜기 · 자료 삭제·변경 · 칸·표 없애기 · 권한 축소 ·
#   새 서버 기능 · 발송 방식 변경 · 새 비밀값 — 요청서 businessImpact 문장으로 묻는다) · 판정기가 읽지 못한 문장 · 운영 실측 불일치 · 운영 DB 로그인 실패.
# 자동(👤 2026-11-29 C안): 덧셈 · 허용 값 목록 넓히기(운영 실측 = 직전 정의) · 발송 함수 이름표 줄 더하기 · 유일 색인(운영 중복 0 실측) · 기존 서버 기능 수정.
# 연습: GR_DRY=1(푸시·DB·배포 끔 — 합치기·검사·판정까지만)
#   판정만 연습(👤 2026-11-29 C안 확인용 · 대기열·held/·STATUS.log 무변경): GR_DRY=1 GR_DRY_REQ=<요청서 파일> [GR_DRY_MAIN=<그때 main>]
#     [GR_DRY_LEDGER_EMPTY=1 = 운영 장부에 아직 없다고 보고 판정] [GR_DRY_FAKE_WIDEN=<운영 읽기 결과 파일> = 목록 넓히기 실측 대신 그 파일]
#     → 검사(③)는 건너뛰고 결과는 dry/<id>.result.json
# E1(총괄 관리자 계획 · 2026-12-20): 잠금 = OS 배타 파일 핸들(gitrunner-lock.ps1) · 단계 기록 running/<id>.phase.json(각 단계 직전 · mode real/pre/dry)
#   · 부작용 진입 표식 running/<id>.side-effect(첫 main 푸시 시도 또는 already 경로의 운영 변경 직전 · 단조) · 잠금 직후 running/ 고아 판정·held E_FETCH 1회 재투입
#   (gitrunner-state.mjs · 연습 GR_DRY=1 기동은 둘 다 끔) · 성공 결과에 배포 커밋 H·기록 커밋 LH 전체 번호 + LH 부모·바꾼 파일
set -uo pipefail
export PATH="/c/nvm4w/nodejs:$PATH"
B=/c/Users/user/.baroos-auto; G=$B/gitrunner; M=/c/Projects/jng-os; W=/c/Projects/jng-os-gitrunner
PROD=eubtqkueostvgmvschfa; DEV=dahsgpporxvdstqayqla; SITE=https://baro.jngsystem.co.kr
SB="/c/Users/user/.baroos-auto/bin/supabase.exe"  # 11-17: npx 임시 폴더가 지워져 멈춤 → 고정 폴더 복사본(3.1.0 · 앱 제어 허용판)
LIB="$G/gitrunner-lib.mjs"; ST="$G/gitrunner-state.mjs"; DRY=${GR_DRY:-0}
DRYREQ=0; [ "$DRY" = 1 ] && [ -n "${GR_DRY_REQ:-}" ] && DRYREQ=1
# 연습 파일만 주고 GR_DRY=1 을 빠뜨리면 실제 배포·고아 복구로 돌 수 있다 — 잠금 전에 멈춘다(sol E1 #2)
[ -n "${GR_DRY_REQ:-}" ] && [ "$DRY" != 1 ] && { echo "GR_DRY_REQ 는 GR_DRY=1 과 함께만 쓴다 — 실제 배포로 돌지 않게 멈춤" >&2; exit 2; }
PRE=0  # 미리 검사 표시(아래 배포 안 하는 시간에만 1) — 바깥 환경값을 물려받지 않는다(sol r1)
SEND_EF="outbox-dispatch marketing-publish"  # 👤 11-12: 발송 담당 서버 기능 — 👤 11-29 C안: 알림 이름표 줄 더하기만이면 자동 · 발송 논리가 바뀌면 👤 업무 확인(절대 제약 1)
mkdir -p "$G/queue" "$G/running" "$G/done" "$G/held" "$G/logs" "$G/dry"
LOG="$G/logs/gitrunner-$(date +%Y%m%d).log"
say() { echo "$(date '+%F %T') [깃러너] $*" | tee -a "$LOG"; }

# ── 잠금(동시에 하나만 · E1 = PLAN 12절 #3) — 보조 프로세스가 lock.file 을 공유 없음으로 쥐고 이 bash 와 그 자식이 모두 끝날 때까지 유지.
#   프로세스가 죽으면 OS 가 핸들을 푼다(넘겨받기 경로 없음) · 못 잡으면 이 회차는 그냥 끝 · 보조만 죽으면 다음 실행이 파일 안 주인 기록을 보고 물러난다
WINPID=$(cat /proc/$$/winpid 2>/dev/null); LKP=""; LKS="$G/lock.st.$$"
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$(cygpath -w "$G/gitrunner-lock.ps1")" -Path "$(cygpath -w "$G/lock.file")" -Owner "${WINPID:-0}" > "$LKS" 2>/dev/null &
LKP=$!; trap 'kill $LKP 2>/dev/null; rm -f "$LKS"' EXIT
for _ in $(seq 1 150); do grep -qE '^(LOCKED|BUSY|OWNER_ALIVE|NO_OWNER|NO_JOB)' "$LKS" 2>/dev/null && break; kill -0 $LKP 2>/dev/null || break; sleep 0.2; done
LKR=$(head -1 "$LKS" 2>/dev/null | tr -d '\r'); rm -f "$LKS"
[ "$LKR" = LOCKED ] || exit 0
# ── 전환기(sol E1 #4 · astra E1 #4): 옛 판은 mkdir lock 폴더로만 잠근다. 새 판은 그 폴더를 만들지도 지우지도 않는다(남의 폴더를 지우는 경합 없음) —
#   있으면 옛 판 실행 중이거나 옛 판이 죽으며 남긴 것이므로 물러난다(죽은 것이면 깃러너 창이 지운다 · 바꿔치기 절차 = 예약 끄기 → 옛 실행 끝·폴더 없음 확인 → 교체 → 켜기)
if [ -d "$G/lock" ]; then say "옛 판 잠금 폴더(lock/ · pid $(cat "$G/lock/pid" 2>/dev/null || echo 없음))가 있어 물러남 — 옛 실행이 끝났는데 남아 있으면 깃러너 창이 지울 것"; exit 0; fi
# ── 잠금 직후 매번(E1 ⓒⓓ): running/ 고아 판정(real·표식 없음·단계 < pushing 만 queue · 나머지 격리/held) → held 의 E_FETCH 1회 재투입
#   연습 기동(GR_DRY=1)은 이 경로 자체를 끈다(N2) · 실패해도 이 단계만 건너뛴다(같은 id 덮어쓰기는 아래 집기 검사가 막음)
if [ "$DRY" != 1 ]; then
  RO=$(node "$ST" recover "$G" "$W" 2>&1) || say "고아 판정 실패 — 이번 회차는 건너뜀: $(echo "$RO" | tail -1)"
  [ -n "$RO" ] && say "고아 판정: $(echo "$RO" | tr '\n' ' ')"
  RO=$(node "$ST" retry "$G" 2>&1) || say "held 재투입 판정 실패 — 이번 회차는 건너뜀: $(echo "$RO" | tail -1)"
  [ -n "$RO" ] && say "held 재투입 판정: $(echo "$RO" | tr '\n' ' ')"
fi

# ── 처리 순서(👤 2026-11-13): 배포 뒤 대화 창이 후속 작업을 기다리는 요청("waitingFollowUp": "<무엇을 기다리나>")을 먼저 · 그 안과 나머지는 이름 순서
qlist() { local q; for q in $(ls "$G/queue"/*.json 2>/dev/null | sort); do [ -n "$(node "$LIB" get "$q" waitingFollowUp 2>/dev/null)" ] && echo "$q"; done
  for q in $(ls "$G/queue"/*.json 2>/dev/null | sort); do [ -n "$(node "$LIB" get "$q" waitingFollowUp 2>/dev/null)" ] || echo "$q"; done; }
REQ=$(qlist | head -1); [ "$DRYREQ" = 1 ] && REQ=$GR_DRY_REQ; [ -n "$REQ" ] || exit 0
# ── 배포 안 하는 시간(👤 2026-11-11 · 끝 18:10→19:00 👤 2026-11-13 · 11:50·18:30 👤 2026-12-02): 평일 08:50~11:50 · 13:00~18:30 — 사람이 요청한 건("humanRequested": true)만 처리 · 나머지는 미리 검사 · 배포 가능 시간엔 묻지 않고 바로 진행
HM=$((10#$(date +%H%M)))
# 토·일·공휴일은 시간 지정 없이 바로 배포(👤 2026-11-14) — 공휴일 = 이 폴더 holidays.txt 의 YYYY-MM-DD 줄(대체공휴일·임시공휴일은 그 파일에 더한다)
FREE_DAY=0; [ "$(date +%u)" -ge 6 ] && FREE_DAY=1
tr -d "\r" < "$G/holidays.txt" 2>/dev/null | grep -qx "$(date +%F)" && FREE_DAY=1
if [ "$DRYREQ" = 0 ] && [ "${QUIET_HOURS:-1}" = 1 ] && [ $FREE_DAY = 0 ] && { { [ $HM -ge 850 ] && [ $HM -lt 1150 ]; } || { [ $HM -ge 1300 ] && [ $HM -lt 1830 ]; }; }; then
  # 사람 요청은 깃러너 창이 「배포 진행합니다」 확인 칩으로 👤 재확인을 받아 "humanConfirmed" 를 적은 것만(👤 2026-11-13 — 말이 엇갈려 원치 않은 배포가 나간 사례)
  REQ=""; for q in $(qlist); do
    [ "$(node "$LIB" get "$q" humanRequested 2>/dev/null)" = true ] && [ -n "$(node "$LIB" get "$q" humanConfirmed 2>/dev/null)" ] && { REQ=$q; break; }
  done
  # 미리 검사(👤 2026-11-11 「미리 검사 넣어줘」): 배포는 안 하고 합치기·판정·검사만 — 지금 main 기준 미리 검사가 안 된 요청 1건
  if [ -z "$REQ" ]; then
    git -C "$W" fetch -q origin 2>>"$LOG"; OMNOW=$(git -C "$W" rev-parse origin/main)
    for q in $(qlist); do
      pc="$G/precheck/$(basename "$q" .json).ok"
      [ -f "$pc" ] && [ "$(cut -d' ' -f1,2 "$pc")" = "$OMNOW $(node "$LIB" get "$q" commit 2>/dev/null)" ] && continue
      REQ=$q; PRE=1; break
    done
  fi
  [ -n "$REQ" ] || exit 0   # 대기열에 그대로 둔다 — 시간이 끝나면 다음 1분 실행이 집어 간다
fi
PRE=${PRE:-0}; mkdir -p "$G/precheck"
ID=$(basename "$REQ" .json); RUN="$G/running/$ID.json"; PH="$G/running/$ID.phase.json"; SE="$G/running/$ID.side-effect"
GMODE=real; [ "$PRE" = 1 ] && GMODE=pre; [ "$DRY" = 1 ] && GMODE=dry   # 요청별 실행 모드(E1 · 미리 검사는 잠금 뒤에 정해지므로 기동이 아니라 요청에 적는다)
# running/ 에 같은 id 의 흔적이 있으면 덮어쓰지 않는다(고아 판정이 못 치운 것 = 깃러너 창 몫)
if [ -e "$RUN" ] || [ -e "$PH" ] || [ -e "$SE" ]; then say "running/ 에 $ID 흔적이 남아 있어 집지 않음 — 깃러너 창 확인"; exit 0; fi
# 실제 배포는 집기 전에 이 id 의 부작용 이력을 본다(astra E1 #1) — 이력 있고 깃러너 창 확인(sideEffectAck) 없으면 집은 뒤 바로 held · 원장이 깨졌으면 아무것도 안 집음
GATE=""
if [ "$GMODE" = real ]; then
  GATE=$(node "$ST" gate "$G" "$ID" "$REQ" 2>&1); grc=$?
  case $grc in 0) GATE="";; 1) ;; *) say "부작용 원장 확인 실패 — $ID 대기열에 그대로 둠: $GATE"; exit 0;; esac
fi
# 단계 기록(claimed)을 이동 「전에」 남긴다 — 기록 실패면 대기열에 그대로 두고 끝
node "$ST" phase "$G" "$ID" "$GMODE" claimed "$REQ" 2>>"$LOG" || { say "단계 기록 실패(claimed) — $ID 대기열에 그대로 둠"; exit 0; }
if [ "$PRE" = 1 ] || [ "$DRYREQ" = 1 ]; then cp "$REQ" "$RUN"; else mv "$REQ" "$RUN"; fi
# 단계 기록(각 단계 「직전」) · 부작용 진입 표식 — 둘 다 쓰기 실패면 그 단계 전에 멈춤
ph() { node "$ST" phase "$G" "$ID" "$GMODE" "$1" 2>>"$LOG" || hold "단계 기록 실패($1) — 그 단계 전에 멈춤" "code=E_PHASE"; }
se() { node "$ST" side-effect "$G" "$ID" "$1" 2>>"$LOG" || hold "부작용 진입 표식 쓰기 실패 — $1 전에 멈춤" "code=E_MARKER"; }
REL="$B/archive/release-$(date +%Y-%m-%d)-gitrunner-$ID"; mkdir -p "$REL"; cp "$RUN" "$REL/request.json"
get() { node "$LIB" get "$RUN" "$1"; }
prod_ro() { timeout 180 env -u SUPABASE_ACCESS_TOKEN "$SB" db query --linked -o json --read-only --project-ref $PROD "$1" 2>&1; }  # 운영 DB 읽기 전용
ledger_have() {  # $@ = 마이그레이션 파일 → 운영 장부에 이미 있는 판 번호(줄마다) · 읽기 실패 = exit 1
  local vers inl qo try
  vers=$(for f in "$@"; do basename "$f" | cut -d_ -f1; done | grep -xE '[0-9]{14}'); [ -n "$vers" ] || return 1; inl=$(echo "$vers" | sed "s/.*/'&'/" | paste -sd,)
  for try in 1 2 3; do
    qo=$(prod_ro "select version from supabase_migrations.schema_migrations where version in ($inl)")
    echo "$qo" | grep -qE '"rows"|^\[\]$|"version"' && break; sleep 10
  done
  echo "$qo" | grep -qE '"rows"|^\[\]$|"version"' || return 1
  echo "$qo" | grep -oE '"version": *"[0-9]{14}"' | grep -oE '[0-9]{14}' | sort -u
  return 0  # 아직 하나도 적용 안 됨 = 빈 목록(정상 · astra r1)
}
finish() {  # $1 = done|held · $2 = 한 줄 · 나머지 = 키=값
  local st=$1 line=$2; shift 2; local dir=$G/$st; [ "$st" = done ] || dir=$G/held; [ "$DRYREQ" = 1 ] && dir=$G/dry
  [ "$PRE" = 1 ] && [ "$DRYREQ" = 0 ] && { rm -f "$REQ" "$G/precheck/$ID.ok"; line="미리 검사 멈춤 — $line"; }   # 미리 검사에서 걸리면 대기열에서 빼서 멈춤 칸으로(요청 창이 고칠 시간)
  # 결과 쓰기·이동이 실패하면 성공/멈춤 줄을 남기지 않고 running/ 에 그대로 둔다 — 다음 회차 고아 판정이 단계·표식으로 다시 정한다(astra E1 medium)
  node "$LIB" result "$RUN" "$RUN.result.json" "$st" "$line" "release=$REL" "mode=$GMODE" "$@" || { say "⚠ $ID 결과 파일 쓰기 실패 — running/ 에 그대로 둠(다음 회차 고아 판정) · 하려던 기록: $st · $line"; exit 1; }
  mv "$RUN.result.json" "$dir/$ID.result.json" || { say "⚠ $ID 결과 파일 이동 실패 — running/ 에 그대로 둠 · 하려던 기록: $st · $line"; exit 1; }
  mv "$RUN" "$dir/$ID.json" || { say "⚠ $ID 요청서 이동 실패 — 결과는 $dir 에 있음 · running/ 확인 필요 · $st · $line"; exit 1; }
  # 단계 기록·부작용 표식도 같은 칸으로(증거 · 옛 표식은 이번 것이 있을 때만 바꾸고 없으면 남긴다 · 이름 끝을 .json 으로 안 해 감시 스크립트가 요청서로 안 셈)
  rm -f "$dir/$ID.retry"; mv -f "$PH" "$dir/$ID.phase" 2>/dev/null; [ -f "$SE" ] && mv -f "$SE" "$dir/$ID.side-effect"
  # 일시 실패(E_FETCH · 실제 배포)만 재투입 후보 힌트 — 다음 회차 retry 가 지문·원장·승인 칸을 전부 다시 검사한다
  case " $* " in *" code=E_FETCH "*) [ "$st" = held ] && [ "$GMODE" = real ] && [ "$DRYREQ" = 0 ] && : > "$G/held/$ID.retry";; esac
  [ "$DRYREQ" = 1 ] || printf '%s · %s · %s · %s\n' "$(date '+%F %T')" "$ID" "$st" "$line" >> "$G/STATUS.log"
  say "$( [ "$st" = done ] && echo ✅ || echo ⏸ ) $ID — $line"; exit 0
}
hold() { finish held "$@"; }
[ -n "$GATE" ] && hold "$GATE" "code=E_SIDE_EFFECT_HISTORY"
say "요청 $ID 시작 ($(get requester))"
V=$(node "$LIB" validate "$RUN") || hold "요청서 칸 문제 — $(echo $V)"
C=$(get commit); BR=$(get branch)

cd "$W" || hold "작업 폴더 $W 없음"
ph fetched
git fetch -q origin 2>>"$LOG" || hold "origin 가져오기 실패" "code=E_FETCH"
git cat-file -e "$C^{commit}" 2>/dev/null || git fetch -q origin "$BR" 2>>"$LOG"
git cat-file -e "$C^{commit}" 2>/dev/null || hold "요청 커밋 ${C:0:9} 을 찾지 못함(본선 저장소에도 origin/$BR 에도 없음)"

tries=0
while :; do
  tries=$((tries+1)); [ $tries -le 3 ] || hold "main 이 계속 움직여 3번 다 푸시 거절됨"
  ph merged   # 푸시 거절 뒤 다시 합치면 단계는 뒤로 간다(N1) — 복구 판단은 단계가 아니라 부작용 표식으로
  git reset -q --hard; git clean -q -fd -e node_modules -e .env.production -e .env.local -e public/manual
  OM=$(git rev-parse origin/main); [ "$DRYREQ" = 1 ] && [ -n "${GR_DRY_MAIN:-}" ] && OM=$(git rev-parse "$GR_DRY_MAIN")
  git checkout -q --detach "$OM" || hold "main 판으로 옮기기 실패"
  # ── ① 최신 main 과 합치기
  if git merge-base --is-ancestor "$C" "$OM"; then MODE=already
  elif git merge-base --is-ancestor "$OM" "$C"; then MODE=ff; git merge -q --ff-only "$C" || hold "앞으로 감기 실패"
  else
    MODE=merge
    if ! git -c core.editor=true merge -q --no-edit -m "merge: $BR → main (깃러너 · $ID)" "$C" >>"$LOG" 2>&1; then
      U=$(git diff --name-only --diff-filter=U | tr '\n' ' ')
      SS=_bmad-output/implementation-artifacts/sprint-status.yaml
      # 상태표 하나만 충돌이면 키 단위로 합친다(요청마다 자기 스토리 줄만 더하므로) — 그 밖 충돌은 멈춤
      if [ "$U" = "$SS " ] && PYTHONIOENCODING=utf-8 python "$B/resolve-sprint-status-keys.py" "$SS" >>"$LOG" 2>&1 \
         && ! grep -qE '^(<<<<<<<|>>>>>>>|=======)' "$SS" && git add "$SS" && git -c core.editor=true commit -q --no-edit >>"$LOG" 2>&1; then
        say "상태표 충돌 키 단위로 합침"
      else
        git merge --abort 2>/dev/null
        hold "최신 main 과 합치기 충돌 — $U" "conflicts=$U"
      fi
    fi
  fi
  H=$(git rev-parse HEAD); say "합치기 $MODE · main ${OM:0:9} → ${H:0:9}"
  CH=$(git diff --name-only "$OM" "$H") || hold "바뀐 파일 목록 읽기 실패"
  [ -n "$CH" ] || [ "$MODE" = already ] || hold "바뀐 파일 0"
  # 11-18: 재시도(main 에 이미 있음)면 OM..H 가 비어 EF 배포를 건너뛰었다 — 요청 기준(base)부터 바뀐 파일을 센다
  if [ "$MODE" = already ]; then
    BS0=$(get base 2>/dev/null); { echo "$BS0" | grep -qxE '[0-9a-f]{40}' && git cat-file -e "$BS0^{commit}" 2>/dev/null && git merge-base --is-ancestor "$BS0" "$C"; } \
      || hold "재시도(main 에 이미 있음)인데 요청 기준(base)이 없거나 요청 커밋의 조상이 아님 — 바뀐 범위를 알 수 없어 멈춤(깃러너 창 확인)"
    CH=$(git diff --name-only "$BS0" "$C") || hold "바뀐 파일 목록 읽기 실패"
  fi
  # ── ② 판정(C안 · 👤 2026-11-29 「추천으로」): 기술 판정은 자동 검사 · 👤 에게는 업무 영향 질문만
  #   ASK  = 👤 업무 질문 주제(요청서 businessImpact 문장을 깃러너 창이 그대로 묻는다 → businessApproved)
  #   TECH = 판정기가 읽지 못한 DB 문장(깃러너 창이 직접 확인 → techChecked · 👤 질문 아님)
  #   옛 칸 efApproved·dbApproved(11-11~11-29)가 적힌 요청은 종전대로 통과한다
  BIZOK=$(get businessApproved 2>/dev/null); [ "$BIZOK" = false ] && BIZOK=""
  EFOLD=$(get efApproved 2>/dev/null); [ "$EFOLD" = false ] && EFOLD=""; EFOK=""
  DBOK=$(get dbApproved 2>/dev/null); [ "$DBOK" = false ] && DBOK=""
  TECHOK=$(get techChecked 2>/dev/null); [ "$TECHOK" = false ] && TECHOK=""
  ASK=""; EFASK=""; TECH=""; TECHEF=""; BS=""; TGDONE=""  # BS0 = 위 재시도 확인에서 정함
  # 확인 기록은 이 요청 내용에 묶는다(sol r1) — 열쇠 = 요청 커밋 + (업무 영향 문장) + 주제 이름. 커밋·문장·주제가 바뀌면 다시 묻는다
  akey() { printf '%s|%s|%s' "$C" "$1" "$(echo "$2" | sed 's/([^)]*)//g')" | sha256sum | cut -c1-12; }
  # 깃러너 창 기술 확인(C · 👤 질문 아님) — 판정기가 읽지 못한 DB 문장 · 서버 기능 비밀값 판독 불가
  tech_gate() {
    [ -n "$TECH" ] || return 0
    local tk; tk=$(akey "" "$TECH")
    if [ -n "$TECHOK" ] && [[ $tk =~ ^[0-9a-f]{12}$ ]] && [ "$(get techCheckedKey 2>/dev/null)" = "$tk" ]; then [ -n "$TGDONE" ] || say "판정기가 읽지 못한 문장 — 깃러너 창 확인 기록으로 진행($TECHOK)"
    elif [ -n "$DBOK" ] && [ -z "$TECHEF" ]; then [ -n "$TGDONE" ] || say "판정기가 읽지 못한 DB 문장 — 옛 승인 칸으로 진행($DBOK)"
    else hold "판정기가 읽지 못한 문장 — 깃러너 창이 직접 확인(👤 질문 아님 · 확인 뒤 techChecked + techCheckedKey=$tk):$TECH 판정 $REL/additive-check.txt" "additive=$ACRC" "techKey=$tk"; fi
    TGDONE=1
  }
  # 비교 기준 — 재시도(main 에 이미 있음)면 main..H 가 비어 새 함수·새 비밀값·이름표 판정이 헛돈다 → 요청 기준(base)..요청 커밋
  EFA=$OM; EFB=$H
  if [ "$MODE" = already ]; then BS0=$(get base 2>/dev/null); git cat-file -e "$BS0^{commit}" 2>/dev/null && { EFA=$BS0; EFB=$C; }; fi
  EF=$(echo "$CH" | grep '^supabase/functions/' | cut -d/ -f3 | sort -u | grep -vx '_shared' | tr '\n' ' ')
  # 공용 _shared(👤 2026-11-30 「통과 조건 만들기」 · 12-01 「통과 조건 넓히기」 · 12-02 「같이 다시 배포되는 기능뿐이면」): 부르는 곳이 이번에 같이 배포되는 서버 기능(새 기능 + 코드가 바뀐 기능)뿐이면
  #   깃러너 창 확인 기록(techChecked·열쇠)으로만 통과 — 이동·삭제, 같이 배포되지 않는 기능이 쓰는 공용 파일, 발송 담당 기능과 함께 바뀐 것은 계속 멈춤(이동은 양쪽 경로를 본다)
  FR=$(git diff --name-only --no-renames "$([ "$MODE" = already ] && echo "$BS0" || echo "$OM")" "$([ "$MODE" = already ] && echo "$C" || echo "$H")" -- supabase/functions) || hold "서버 기능 변경 목록 읽기 실패 — 깃러너 창 확인"
  # 공용 파일로 한 번 판정한 요청의 재시도 — 기준(base)이 첫 판정 때의 main 과 같고, 판정한 판과 배포할 main 판의 서버 기능이 같아야 한다
  SHREC="$G/shared-pass/$ID-$C"
  if [ "$MODE" = already ] && { [ -e "$SHREC" ] || [[ ${FR,,} == *supabase/functions/_shared/* ]]; }; then
    [ "$(cat "$SHREC" 2>/dev/null)" = "$(git rev-parse "$BS0")" ] || hold "재시도인데 공용 파일 첫 판정 기록과 기준(base)이 다름 — 깃러너 창이 직접 처리(기록: $(cat "$SHREC" 2>/dev/null))" "ef=$EF"
    git diff --quiet "$C" "$H" -- supabase/functions supabase/config.toml || hold "재시도인데 공용 파일 요청 뒤 main 의 서버 기능이 또 바뀜 — 깃러너 창이 직접 처리" "ef=$EF"
  fi
  if [[ ${FR,,} == *supabase/functions/_shared/* ]]; then
    # 옛 승인 칸(efApproved)으로는 통과하지 않는다
    EFOLD=""
    XR=$(get crossReview 2>/dev/null); { [ -n "$XR" ] && [ "$XR" != false ]; } || hold "공용 파일 변경인데 교차 검토 기록(crossReview) 없음 — 요청 창이 채워 다시 넣을 것" "ef=$EF"
    SHF=$(node "$LIB" shared-new "$EFA" "$EFB" "$H" $SEND_EF 2>&1) || hold "Edge Function 공용 _shared 바뀜 — 깃러너 창이 직접 처리: $SHF" "ef=$EF"
    TECH="$TECH 공용 파일 $SHF · 그 밖에 부르는 기능 0 ·"; TECHEF=1
    SHN=${SHF#*다시 배포}; [ "$SHN" != "$SHF" ] || SHN=${SHF#*새 기능}; [ "$SHN" != "$SHF" ] || SHN=""
    for f in ${SHN/새 기능/}; do case " $EF " in *" $f "*) ;; *) hold "같이 배포할 서버 기능 목록이 맞지 않음($f) — 깃러너 창 확인" "ef=$EF";; esac; done
    # 공용 파일이 새로 읽는 비밀값도 업무 확인 주제에 넣는다
    ED=$(node "$LIB" env-diff "$EFA" "$EFB" _shared 2>&1) || hold "공용 파일 비밀값 판정 실패 — 깃러너 창 확인" "ef=$EF"
    NS=$(echo "$ED" | grep -v '^?' | tr '\n' ' '); NU=$(echo "$ED" | grep '^?' | cut -c2-)
    [ -z "${NS// /}" ] || EFASK="$EFASK 새 비밀값 쓰기(공용 파일: $NS) ·"
    [ -z "$NU" ] || TECH="$TECH 공용 파일 비밀값 읽기 판독 불가: $NU ·"
    [ "$MODE" = already ] || { mkdir -p "$G/shared-pass" && echo "$OM" > "$SHREC"; } || hold "공용 파일 판정 기록 실패"
  fi
  if [ -n "${EF// /}" ]; then
    grep -qi '_shared' <<< "$EF" && hold "Edge Function 공용 _shared 바뀜 — 깃러너 창이 직접 처리: $EF" "ef=$EF"
    [ "$MODE" = already ] && [ "$EFA" = "$OM" ] && [ -z "$EFOLD" ] && hold "재시도(main 에 이미 있음)인데 요청 기준(base)이 없어 서버 기능 판정 불가 — 깃러너 창 확인: $EF" "ef=$EF"
    if [ -n "$EFOLD" ]; then EFOK=$EFOLD; say "Edge Function 변경 — 옛 승인 칸으로 진행($EFOLD): $EF"
    else
      for f in $EF; do
        git cat-file -e "$EFA:supabase/functions/$f/index.ts" 2>/dev/null || EFASK="$EFASK 새 서버 기능 만들기($f) ·"
        case " $SEND_EF " in *" $f "*)  # A2: 발송 담당 함수 = 이름표 사전 줄 더하기뿐이면 자동 · 발송 논리가 바뀌면 👤
          if LO=$(node "$LIB" label-only "$EFA" "$EFB" "$f" 2>&1); then say "발송 담당 $f — 알림 이름표 줄 더하기만(발송 논리 그대로) · 자동"
          else EFASK="$EFASK 고객·직원에게 나가는 발송 방식 바꾸기($f — $LO) ·"; fi;;
        esac
        ED=$(node "$LIB" env-diff "$EFA" "$EFB" "$f" 2>&1); NS=$(echo "$ED" | grep -v '^?' | tr '\n' ' '); NU=$(echo "$ED" | grep '^?' | cut -c2-)
        [ -z "${NS// /}" ] || EFASK="$EFASK 새 비밀값 쓰기($f: $NS) ·"
        [ -z "$NU" ] || { TECH="$TECH 서버 기능 $f 비밀값 읽기 판독 불가: $NU ·"; TECHEF=1; }
      done
      XR=$(get crossReview 2>/dev/null); { [ -n "$XR" ] && [ "$XR" != false ]; } || hold "Edge Function 변경인데 교차 검토 기록(crossReview) 없음 — 요청 창이 채워 다시 넣을 것: $EF" "ef=$EF"
      EFOK="자동(교차 검토 $XR)"
    fi
  fi
  NEWM=$(git diff --name-only --diff-filter=A "$OM" "$H" -- supabase/migrations/ | grep '\.sql$')
  if [ "$MODE" = already ]; then  # 👤 11-11 13:18 재시도 때 main 이 이미 올라가 있어 DB 적용을 건너뛰고 화면만 나갔다 — 요청 기준(base)부터 다시 센다(운영 장부에 있는 것은 ⑤가 뺀다)
    BS=$BS0  # 위에서 유효성 확인(대체값 없음 · astra r1)
    [ -n "$BS" ] && NEWM=$(git diff --name-only --diff-filter=A "$BS" "$C" -- supabase/migrations/ | grep '\.sql$')
  fi
  BADN=$(for f in $NEWM; do basename "$f" | grep -qE '^[0-9]{14}_[A-Za-z0-9_-]+\.sql$' || echo "$f"; done)
  [ -z "$BADN" ] || hold "마이그레이션 파일 이름이 <14자리>_<영문·숫자·_-> 모양이 아님(운영 조회에 넣지 않는다) — $(echo $BADN)"
  MODM=$(git diff --name-only --diff-filter=MDR "$OM" "$H" -- supabase/migrations/)
  if [ "$MODE" = already ]; then  # 재시도면 main..H 가 비어 기존 파일 수정을 놓친다 — 요청 기준(base)..요청 커밋으로(sol r1)
    [ -n "$BS" ] || hold "재시도(main 에 이미 있음)인데 요청 기준(base)을 찾지 못함 — 깃러너 창 확인"
    MODM=$(git diff --name-only --diff-filter=MDR "$BS" "$C" -- supabase/migrations/)
  fi
  [ -z "$MODM" ] || hold "이미 있던 마이그레이션 파일이 바뀜/지워짐 — 깃러너 창이 직접 처리: $(echo $MODM)"
  ACRC=0; WIDEN_OK=""; UQ=""; UQOK=""
  if [ -n "$NEWM" ]; then
    AJ="$REL/additive-check.json"; rm -f "$AJ"
    # 재시도(already)면 HEAD = main 이라 --since 가 비어 판정이 헛돈다 — 이번 요청의 새 파일을 직접 준다
    if [ "$MODE" = already ]; then AC=$(node tools/ops/additive-check.mjs $NEWM --json "$AJ" 2>&1); ACRC=$?
    else AC=$(node tools/ops/additive-check.mjs --since "$OM" --json "$AJ" 2>&1); ACRC=$?; fi
    echo "$AC" > "$REL/additive-check.txt"
    case $ACRC in 0|2|3) ;; *) hold "덧셈 판정기 실패(exit $ACRC · $REL/additive-check.txt)";; esac
    [ -f "$AJ" ] || hold "덧셈 판정 결과 파일 없음(판정기가 --json 을 모르는 옛 판?) — $REL/additive-check.txt"
    node "$LIB" db-plan "$AJ" > "$REL/db-plan.txt" || hold "판정 분류 실패($REL/db-plan.txt)"
    UQF=$(for f in $NEWM; do node "$LIB" replaced "$f" | grep -q '^unique ' && echo "$f"; done)
    # 운영 장부에 이미 있는 파일은 적용하지 않는다(⑤) — 실측·질문도 하지 않는다
    HAVE0=""
    if [ -s "$REL/db-plan.txt" ] || [ -n "$UQF" ]; then HAVE0=$(ledger_have $NEWM) || hold "운영 DB 장부 읽기 실패(로그인 만료?) — 판정 단계 · 아무것도 올리지 않음"; fi
    [ "$DRYREQ" = 1 ] && [ "${GR_DRY_LEDGER_EMPTY:-0}" = 1 ] && { HAVE0=""; say "연습 — 운영 장부에 아직 없다고 보고 판정"; }
    pending() { ! echo "$HAVE0" | grep -qx "$(basename "$1" | cut -d_ -f1)"; }
    while IFS=$'\t' read -r k a b c; do
      [ -n "$k" ] || continue
      case $k in
        widen)  # A1: 허용 값 목록 넓히기 — 적용 직전 운영 정의(pg_get_constraintdef) = 직전 원문 정의일 때만 자동
          pending "$a" || continue
          WQ=$(node "$LIB" widen-sql "$b" "$c") || hold "허용 값 목록 넓히기 $b.$c — 이름이 단순하지 않아 운영 실측 불가(깃러너 창 확인)"
          if [ "$DRYREQ" = 1 ] && [ -n "${GR_DRY_FAKE_WIDEN:-}" ]; then cp "$GR_DRY_FAKE_WIDEN" "$REL/widen-$c.out"; say "연습 — 운영 실측 대신 $GR_DRY_FAKE_WIDEN"
          else prod_ro "$WQ" > "$REL/widen-$c.out"; fi
          if WM=$(node "$LIB" widen-check "$AJ" "$a" "$b" "$c" "$REL/widen-$c.out"); then say "허용 값 목록 넓히기 $b.$c — 운영 실측 = 직전 정의 · 빠지는 값 0 · 자동"; WIDEN_OK="$WIDEN_OK $b.$c"
          else hold "허용 값 목록 넓히기 $b.$c — 운영 실측이 직전 정의와 다름: $WM(깃러너 창 확인 · $REL/widen-$c.out)"; fi;;
        ask)  pending "$b" && ASK="$ASK $a($b) ·";;
        tech) pending "$a" && TECH="$TECH $a: $b ·";;
      esac
    done < "$REL/db-plan.txt"
    tech_gate  # 판독 불가 문장이 있으면 운영 질의(색인 실측)를 만들기 전에 멈춘다(astra r1)
    # A3: 유일 색인 — 운영 기존 자료 중복 0 을 깃러너가 실측하면 진행(옛 uniqueChecked = 깃러너 창 손 실측 기록도 인정)
    UQ=$(for f in $UQF; do pending "$f" && basename "$f"; done | tr '\n' ' ')
    UQOK=$(get uniqueChecked 2>/dev/null); [ "$UQOK" = false ] && UQOK=""
    if [ -n "${UQ// /}" ] && [ -z "$UQOK" ]; then
      UQP=$(for f in $UQF; do pending "$f" && echo "$f"; done)
      node "$LIB" unique-plan $UQP > "$REL/unique-plan.txt" || hold "유일 색인 — 자동 실측 질의를 만들지 못함(깃러너 창이 실측해 uniqueChecked): $(grep '^bad' "$REL/unique-plan.txt" | cut -f2- | tr '\n' ' ')"
      n=0
      while IFS=$'\t' read -r uf ut uq; do
        [ -n "$uf" ] || continue; n=$((n+1))
        prod_ro "select (to_regclass('$ut') is not null)::int as dup" > "$REL/unique-$n-table.out"
        EX=$(node "$LIB" count-of "$REL/unique-$n-table.out" dup) || hold "유일 색인 — 운영 표 $ut 확인 실패($REL/unique-$n-table.out)"
        if [ "$EX" = 0 ]; then
          tn=${ut#public.}; pat="${ut//./\\.}"; [ "$ut" != "$tn" ] && pat="(public\\.)?$tn"
          grep -qiE "create[[:space:]]+table[[:space:]]+(if[[:space:]]+not[[:space:]]+exists[[:space:]]+)?$pat[[:space:]]*\(" $UQP || hold "유일 색인 — 운영에 표 $ut 가 없고 이번 요청이 만들지도 않음"
          say "유일 색인 $uf — 이번에 새로 만드는 빈 표 $ut · 중복 0"; continue
        fi
        prod_ro "$uq" > "$REL/unique-$n.out"
        ND=$(node "$LIB" count-of "$REL/unique-$n.out" dup) || hold "유일 색인 — 운영 중복 실측 실패($REL/unique-$n.out)"
        [ "$ND" = 0 ] || hold "유일 색인 $uf — 운영 $ut 에 겹치는 자료 ${ND}묶음 · 그대로 만들면 실패한다(요청 창이 자료 정리 계획을 먼저)"
        say "유일 색인 $uf — 운영 $ut 중복 0(실측)"
      done < "$REL/unique-plan.txt"
      UQOK="깃러너 자동 실측(운영 중복 0 · $REL/unique-plan.txt)"
    fi
  fi
  tech_gate
  # 👤 업무 질문 — 요청서의 businessImpact 문장을 그대로 묻는다(없으면 요청 창이 채운다)
  if [ -n "$ASK$EFASK" ]; then
    BI=$(get businessImpact 2>/dev/null); AKEY=$(akey "$BI" "$ASK$EFASK")
    BOK=""; [ -n "$BIZOK" ] && [ -n "$BI" ] && [ "$(get businessApprovedKey 2>/dev/null)" = "$AKEY" ] && BOK=1
    NEED=""
    [ -n "$ASK" ] && [ -z "$BOK" ] && [ -z "$DBOK" ] && NEED=1
    [ -n "$EFASK" ] && [ -z "$BOK" ] && NEED=1
    if [ -n "$NEED" ]; then
      [ -n "$BI" ] || hold "👤 에게 물을 일이 있는데 요청서에 businessImpact(업무 영향 한 줄 — 누가 무엇을 새로 받기 시작하나 · 무엇이 사라지나)가 없음 — 요청 창이 채워 다시 넣을 것 · 주제:$ASK$EFASK" "askTopics=$ASK$EFASK"
      RE=""; [ -n "$BIZOK" ] && RE="(앞서 받은 답은 다른 커밋·문장·주제의 것 — 다시 물을 것) "
      hold "👤 업무 확인 필요 —$ASK$EFASK ${RE}질문: $BI (답을 받으면 businessApproved + businessApprovedKey=$AKEY)" "ask=$BI" "askTopics=$ASK$EFASK" "askKey=$AKEY"
    fi
    if [ -n "$BOK" ]; then say "👤 업무 확인 받음($BIZOK) —$ASK$EFASK"; else say "👤 업무 확인 — 옛 승인 칸으로 진행($DBOK) —$ASK$EFASK"; fi
  fi
  # ── ③ 합친 판 검사(요청 창이 이미 전체 검사를 했으므로 여기선 합친 결과가 깨지지 않았는지만)
  ph checked
  TREE=$(git rev-parse "$H^{tree}"); PC="$G/precheck/$ID.ok"
  if [ "$PRE" != 1 ] && [ -f "$PC" ] && [ "$(cat "$PC")" = "$OM $C $TREE" ]; then
    say "미리 검사 재사용 — main ${OM:0:9} 이후 안 바뀜 · 합친 결과 같음"
  elif [ "$MODE" != already ] && [ "$DRYREQ" = 0 ]; then
    if [ -n "$(git diff --name-only "$OM" "$H" -- package-lock.json)" ]; then npm ci --no-audit --no-fund >>"$LOG" 2>&1 || hold "npm ci 실패"; fi
    timeout 3600 npm run -s typecheck > "$REL/typecheck.log" 2>&1 || hold "타입 검사 RED($REL/typecheck.log)"
    LINT=$(echo "$CH" | grep -E '\.(ts|tsx|js|mjs)$' | while read -r f; do [ -f "$f" ] && echo "$f"; done)
    if [ -n "$LINT" ]; then echo "$LINT" | timeout 900 xargs -n 80 npx eslint > "$REL/eslint.log" 2>&1 || hold "eslint RED($REL/eslint.log)"; fi
    # 정적 시험(DB 접속 없음): 원장·마이그레이션 성질 가드 + 바뀐 시험 중 tests/db 실DB 시험이 아닌 것
    T=$( { echo tests/db/story-ledger-guard.test.ts; echo tests/db/migration-guard.test.ts; echo tests/db/migration-properties-guard.test.ts
           echo "$CH" | grep -E '^tests/.*\.test\.tsx?$' | grep -v -E '^tests/db/' ; echo "$CH" | grep -E '^tests/db/.*-guard\.test\.ts$'; } | sort -u | while read -r t; do [ -f "$t" ] && echo "$t"; done )
    # 👤 11-11 16시: tests/authz 는 개발 서버에 실제 요청을 보내는 권한 시험이라 연결 설정이 있어야 돈다 — 빼지 않고 따로 연결을 붙여 돌린다
    TA=$(echo "$T" | grep '^tests/authz/'); T=$(echo "$T" | grep -v '^tests/authz/')
    rm -f .env.local  # 👤 11-11 13시: 시험은 개발 DB 에 붙지 않는다(공용 개발 DB 를 다른 갈래가 바꾸면 거짓 RED — 실DB 부분은 건너뜀)
    # 11-12: 화면 시험은 src/lib/supabase.ts 를 불러오기만 해도 접속값을 요구한다 — 닿지 않는 가짜 주소를 넣어 불러오기만 통과시킨다(개발 DB 연결 없음 · 실DB 시험은 연결 실패로 RED 쪽)
    rm -rf dist  # 11-12: 앞 배포의 낡은 빌드 결과물을 시험이 읽지 않게(빌드는 배포 단계에서 새로)
    VITE_SUPABASE_URL=http://127.0.0.1:9 VITE_SUPABASE_PUBLISHABLE_KEY=gitrunner-no-db timeout 3600 npx vitest run --fileParallelism=false $T --reporter=dot > "$REL/vitest.log" 2>&1 || hold "시험 RED($REL/vitest.log)"
    if [ -n "$TA" ]; then
      cp "$M/.env.local" .env.local || hold "권한 시험용 개발 연결 설정 복사 실패"
      timeout 1800 npx vitest run --fileParallelism=false $TA --reporter=dot > "$REL/vitest-authz.log" 2>&1; arc=$?; rm -f .env.local
      [ $arc -eq 0 ] || hold "권한 시험 RED($REL/vitest-authz.log)"; T="$T
$TA"
    fi
    say "검사 GREEN — 타입·eslint·시험 $(echo "$T" | wc -l)파일"
  fi
  if [ "$PRE" = 1 ]; then
    echo "$OM $C $TREE" > "$PC"; rm -f "$RUN" "$PH"
    printf '%s · %s · 미리 검사 GREEN · main %s · 합치기 %s · 배포는 시간 되면\n' "$(date '+%F %T')" "$ID" "${OM:0:9}" "$MODE" >> "$G/STATUS.log"
    say "미리 검사 GREEN $ID — 배포 가능 시간에 main 이 그대로면 검사 없이 바로 반영"; exit 0
  fi
  [ "$DRY" = 1 ] && finish held "연습(GR_DRY=1) — 합치기 $MODE ${H:0:9} · 새 DB $(echo $NEWM | wc -w) · 여기서 멈춤"
  # ── ④ main 푸시(먼저) — 거절되면 main 이 움직인 것 → 처음부터 다시
  if [ "$MODE" != already ]; then
    ph pushing; se "main 푸시 시도"   # 첫 시도 직전에 표식(재시도·재합치기 중에도 안 지움 · N1)
    if git push -q origin "$H:refs/heads/main" >>"$LOG" 2>&1; then break; fi
    say "main 푸시 거절(움직임) — 다시 합침($tries)"; git fetch -q origin; continue
  fi
  break
done
# 이미 main 에 있는 배포(already)는 푸시가 없다 — 운영 DB·서버 기능·화면 진입 직전에 같은 표식(R3-1)
[ "$MODE" = already ] && { ph pushing; se "already — 운영 DB·서버 기능·화면 진입"; }
RM=$(git ls-remote origin refs/heads/main | cut -f1); [ "$RM" = "$H" ] || [ "$MODE" = already ] || hold "main 푸시 실측 불일치(${RM:0:9} ≠ ${H:0:9})"
say "main = ${H:0:9}(실측)"

# ── ⑤ 운영 DB 덧셈 적용(새 마이그레이션 중 운영 장부에 없는 것만)
ph db
APPLIED=""
if [ -n "$NEWM" ]; then
  VERS=$(for f in $NEWM; do basename "$f" | cut -d_ -f1; done)
  IN=$(echo "$VERS" | sed "s/.*/'&'/" | paste -sd,)
  for try in 1 2 3; do  # 👤 11-11 13:12 한 번 읽기 실패(일시 연결) — 3번까지 다시
    QO=$(timeout 180 env -u SUPABASE_ACCESS_TOKEN "$SB" db query --linked -o json --read-only --project-ref $PROD "select version from supabase_migrations.schema_migrations where version in ($IN)" 2>&1)
    echo "$QO" | grep -qE '"rows"|^\[\]$|"version"' && break; echo "$QO" > "$REL/ledger-read-fail-$try.txt"
    { env | grep -iE '^(SUPABASE|PG|HOME|USERPROFILE|APPDATA)' | sed 's/=.*TOKEN.*/=(값 숨김)/'; timeout 120 env -u SUPABASE_ACCESS_TOKEN "$SB" db query --linked -o json --read-only --project-ref $PROD --debug "select 1" 2>&1 | tail -40; } > "$REL/ledger-read-debug-$try.txt" 2>&1; sleep 20
  done
  echo "$QO" | grep -q '"rows"\|\[\]\|"version"' || hold "운영 DB 장부 읽기 실패(로그인 만료?) — main 은 올라감 · 화면 배포 전 멈춤: $(echo "$QO" | tail -1 | cut -c1-120)"
  HAVE=$(echo "$QO" | grep -oE '"version": *"[0-9]{14}"' | grep -oE '[0-9]{14}' | sort -u)
  TODO=$(for f in $NEWM; do v=$(basename "$f" | cut -d_ -f1); echo "$HAVE" | grep -qx "$v" || echo "$f"; done)
  if [ -n "$TODO" ]; then
    # ⓙ 교체하는 함수·뷰의 지금 정의를 떠 둔다(되돌릴 재료)
    node "$LIB" replaced $TODO | grep -E '^(function|view) ' | sort -u | while read -r kind name; do
      sch=${name%%.*}; obj=${name#*.}
      if [ "$kind" = function ]; then sql="select pg_get_functiondef(p.oid) as def from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='$sch' and p.proname='$obj'"
      else sql="select pg_get_viewdef('$sch.$obj'::regclass, true) as def where to_regclass('$sch.$obj') is not null"; fi
      timeout 120 env -u SUPABASE_ACCESS_TOKEN "$SB" db query --linked -o json --read-only --project-ref $PROD "$sql" > "$REL/before-$kind-$name.json" 2>&1
    done
    # 11-18: enum 값 추가(alter type … add value)는 같은 트랜잭션에서 그 값을 못 쓴다 — 그 파일들을 먼저 따로 묶어 적용한다
    ENUMF=$(for f in $TODO; do grep -v '^[[:space:]]*--' "$f" | grep -qiE 'alter[[:space:]]+type[^;]*add[[:space:]]+value' && echo "$f"; done)
    RESTF=$(for f in $TODO; do echo "$ENUMF" | grep -qxF "$f" || echo "$f"; done)
    : > "$REL/apply-versions.txt"; NG=0
    for grp in "$ENUMF" "$RESTF"; do [ -n "${grp// /}" ] || continue; NG=$((NG+1))
      node "$LIB" build-apply "$REL/apply-prod-$NG.sql" "$ID-$NG" $grp >> "$REL/apply-versions.txt" || hold "적용 묶음 만들기 실패 — main 은 올라감"
    done
    {
      echo "# 운영 DB 반영 ⓖ~ⓙ — $ID"; echo "- 파일: $(echo $TODO)"; echo "- 덧셈 판정: tools/ops/additive-check.mjs exit $ACRC(additive-check.txt · db-plan.txt)${WIDEN_OK:+ · 허용 값 목록 넓히기 자동(운영 실측 = 직전 정의):$WIDEN_OK}${BIZOK:+ · 👤 업무 확인 $BIZOK}${TECHOK:+ · 깃러너 창 기술 확인 $TECHOK}${DBOK:+ · 옛 승인 칸 $DBOK}"
      echo "- ⓖ $(get db.compat)"; echo "- ⓗ $(get db.access)"; echo "- ⓘ ${UQ:+유일 색인 $UQ — $UQOK}${UQ:-유일 색인 없음} · $(get db.index)"; echo "- ⓙ 교체 전 정의 = before-*.json"
    } > "$REL/CHECKS.md"
    # 11-17: CLI 3.x 는 json 출력·무인 실행에서 확인 없이는 쓰지 않는다 → 여기(② 판정 통과 뒤 — 덧셈·자동 조건·👤 업무 확인)만 --yes
    : > "$REL/apply-prod.out"; arc=0
    for n in $(seq 1 $NG); do  # 묶음마다 따로(앞 묶음이 실패하면 뒤 묶음은 안 돌린다)
      AO=$(timeout 600 env -u SUPABASE_ACCESS_TOKEN "$SB" db query --linked -o json --project-ref $PROD --yes -f "$REL/apply-prod-$n.sql" 2>&1); arc=$?
      echo "## 묶음 $n (exit $arc)" >> "$REL/apply-prod.out"; echo "$AO" >> "$REL/apply-prod.out"; [ $arc -eq 0 ] || break
    done
    QO=$(timeout 180 env -u SUPABASE_ACCESS_TOKEN "$SB" db query --linked -o json --read-only --project-ref $PROD "select version from supabase_migrations.schema_migrations where version in ($IN)" 2>&1)
    NOW=$(echo "$QO" | grep -oE '"version": *"[0-9]{14}"' | grep -oE '[0-9]{14}' | sort -u | grep -c .)
    [ "$NOW" -eq "$(echo "$VERS" | grep -c .)" ] || hold "운영 DB 적용 실패(exit $arc · 장부 $NOW/$(echo "$VERS" | grep -c .)) — main 은 올라감 · 화면 배포 안 함 · $REL/apply-prod.out"
    APPLIED=$(cat "$REL/apply-versions.txt"); say "운영 DB 적용 $APPLIED (장부 실측 $NOW)"
  else say "새 마이그레이션은 운영에 이미 다 있음"; fi
fi

# ── ⑤-2 Edge Function 배포(② 판정 통과 — 자동 조건 · 👤 업무 확인 · 옛 efApproved · 합친 main 판 그대로 · DB 다음 · 화면 전) — 익명 POST 401/403 실측
ph ef
if [ -n "${EF// /}" ] && [ -n "$EFOK" ]; then
  for f in $EF; do
    PC=fail; timeout 600 env -u SUPABASE_ACCESS_TOKEN "$SB" functions deploy "$f" --project-ref $PROD --use-api --yes >> "$REL/ef-deploy.log" 2>&1       && PC=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{}' "https://$PROD.supabase.co/functions/v1/$f")
    echo "$f 익명 POST $PC" >> "$REL/ef-deploy.log"
    case "$PC" in
      401|403) say "EF $f 운영 배포 · 익명 POST $PC(정상 차단)";;
      *) # 👤 11-12: 실패면 직전 main 판(OM)으로 되돌린다 — 새 기능이면 되돌릴 판이 없어 멈춤만
        RB="되돌릴 판 없음(새 서버 기능)"
        if git cat-file -e "$EFA:supabase/functions/$f/index.ts" 2>/dev/null; then
          RW="$REL/ef-prev"; rm -rf "$RW"; git worktree add -f -q --detach "$RW" "$EFA" >> "$REL/ef-deploy.log" 2>&1             && (cd "$RW" && timeout 600 env -u SUPABASE_ACCESS_TOKEN "$SB" functions deploy "$f" --project-ref $PROD --use-api --yes) >> "$REL/ef-deploy.log" 2>&1             && RB="직전 판 ${EFA:0:9} 으로 되돌림" || RB="⚠ 되돌리기도 실패 — 사람 확인 필요"
          case "$RB" in 직전*) P2=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{}' "https://$PROD.supabase.co/functions/v1/$f"); echo "$f 되돌린 뒤 익명 POST $P2" >> "$REL/ef-deploy.log"
            case "$P2" in 401|403) RB="$RB(되돌린 뒤 익명 $P2 정상 차단)";; *) RB="$RB · ⚠ 되돌린 뒤 익명 POST $P2 — 사람 확인 필요";; esac;; esac
          git worktree remove --force "$RW" >/dev/null 2>&1
        fi
        hold "EF $f 배포 실패/익명 POST $PC — $RB · main·DB 는 반영됨 · 화면 배포 안 함($REL/ef-deploy.log)";;
    esac
  done
fi

# ── ⑥ 화면 배포(main 판 그대로)
ph web
cp "$M/.env.production" .env.production || hold "운영 공개값 파일 복사 실패 — main·DB 는 반영됨"
rm -rf public/manual; cp -r "$M/public/manual" public/manual 2>/dev/null || hold "설명서(public/manual) 복사 실패"
node tools/deploy/preflight.mjs production > "$REL/preflight.log" 2>&1 || hold "preflight RED — 배포 안 함($REL/preflight.log)"
rm -rf dist; timeout 900 npx vite build > "$REL/build.log" 2>&1 || hold "vite build 실패 — 배포 안 함"
NDEV=$(grep -l $DEV dist/assets/*.js | wc -l); NPROD=$(grep -l $PROD dist/assets/*.js | wc -l)
[ "$NDEV" -eq 0 ] && [ "$NPROD" -ge 1 ] || hold "번들 호스트 실측 실패(개발 $NDEV · 운영 $NPROD) — 배포 안 함"
[ "$(stat -c %s dist/manual/index.html 2>/dev/null || echo 0)" -gt 100000 ] || hold "빌드에 설명서 없음 — 배포 안 함"
PREV=$(env -u CF_API_TOKEN -u CLOUDFLARE_API_TOKEN npx wrangler deployments list --env production 2>/dev/null | grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | tail -1)
env -u CF_API_TOKEN -u CLOUDFLARE_API_TOKEN npx wrangler deploy --env production > "$REL/deploy.log" 2>&1 || hold "wrangler 배포 실패 — $(tail -2 "$REL/deploy.log" | tr -d '[:cntrl:]' | cut -c1-160)"
VER=$(grep -oE 'Current Version ID: [0-9a-f-]+' "$REL/deploy.log" | awk '{print $4}')
BUNDLE=$(basename "$(ls dist/assets/index-*.js | head -1)")
# ── ⑦ 실측(번들 해시 · 조각 200 · 설명서 크기·장 표식) — RED 면 직전 판으로 되돌림
ph verify
ok=0; for i in 1 2 3 4 5 6; do sleep 10; LIVE=$(curl -s "$SITE/" | grep -oE 'index-[A-Za-z0-9_-]+[.]js' | head -1); [ "$LIVE" = "$BUNDLE" ] && { ok=1; break; }; done
CHUNK=$(ls dist/assets/*.js | grep -v index- | head -1 | xargs basename); CODE=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/assets/$CHUNK")
curl -sL -o "$REL/manual-live.html" "$SITE/manual/"; MSZ=$(stat -c %s "$REL/manual-live.html" 2>/dev/null || echo 0); MID=$(grep -c 'id="attendance"' "$REL/manual-live.html" 2>/dev/null); MID=${MID:-0}; [ "$MID" -ge 1 ] && MID=1 || MID=0
if [ $ok -ne 1 ] || [ "$CODE" != 200 ] || [ "$MSZ" -lt 100000 ] || [ $MID -ne 1 ]; then
  RB="되돌림 안 함(직전 판 모름)"; [ -n "$PREV" ] && env -u CF_API_TOKEN -u CLOUDFLARE_API_TOKEN npx wrangler rollback "$PREV" --env production -y -m "gitrunner $ID 실측 RED" >> "$REL/deploy.log" 2>&1 && RB="직전 ${PREV:0:8} 로 되돌림"
  hold "배포 실측 RED(번들 $LIVE/$BUNDLE · 조각 $CODE · 설명서 ${MSZ}B·표식 $MID) — $RB · main·DB 는 반영됨" "version=$VER"
fi
say "배포 ${VER:0:8} · 번들 $BUNDLE · 조각 200 · 설명서 ${MSZ}B"

# ── ⑧ RELEASE-LOG + 운영 판 태그 → main 푸시(실패해도 배포는 끝난 것 — 결과에 적는다)
ph recorded
TAG="prod/$(date +%Y%m%d-%H%M)-${VER:0:8}"
{
  echo ""
  echo "## $(date '+%Y-%m-%d %H:%M') KST · $BR(${C:0:9}) → main(${H:0:9} · $MODE · 깃러너 자동) · 운영 DB $( [ -n "$APPLIED" ] && echo "$(echo $APPLIED | wc -w)파일" || echo 0) · 배포 \`$VER\`"
  echo "- **무엇**: $(get summary)"
  echo "- **검사**: 요청 창 — $(get checks) · 깃러너 — 합친 판 typecheck·eslint·정적 시험 GREEN · 덧셈 판정 $( [ -n "$NEWM" ] && echo "exit $ACRC${WIDEN_OK:+ · 목록 넓히기 자동$WIDEN_OK}${BIZOK:+ · 👤 업무 확인 $BIZOK}" || echo '대상 없음')"
  [ -n "$APPLIED" ] && echo "- **운영 DB**: $APPLIED · ⓖ~ⓙ = \`$REL/CHECKS.md\`"
  echo "- **실측**: 번들 \`$BUNDLE\` 운영 ref $NPROD·개발 ref 0 · 서빙 일치 · 조각 200 · /manual/ ${MSZ}B(장 표식 있음) · 태그 \`$TAG\`"
  echo "- **되돌리기**: 화면 = \`wrangler rollback ${PREV} --env production\` · $(get rollback)"
  echo "- **실제 화면에서 확인할 항목(👤)**: $(get screens | tr '\n' ' ')"
  echo "- 요청: $(get requester) · 실행자: 깃러너 예약 작업(BaroOS-gitrunner · $ID)"
} >> _bmad-output/implementation-artifacts/RELEASE-LOG.md
# 기록 커밋이 실패하면(astra E1 medium) 기록 푸시를 하지 않는다 — 그대로 밀면 H 를 다시 올려 「기록 푸시 성공」으로 잘못 남는다
LH=""; PUSHED=no; git tag "$TAG" "$H"
if git add _bmad-output/implementation-artifacts/RELEASE-LOG.md && git -c core.editor=true commit -q -m "docs(release-log): $(date '+%m-%d %H:%M') $ID 운영 반영 ${VER:0:8} (깃러너)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" && [ "$(git rev-parse HEAD)" != "$H" ]; then
  LH=$(git rev-parse HEAD)
  for i in 1 2 3; do
    if git push -q origin "$LH:refs/heads/main" >>"$LOG" 2>&1; then PUSHED=yes; break; fi
    git fetch -q origin; git rebase -q origin/main >>"$LOG" 2>&1 || { git rebase --abort; break; }; LH=$(git rev-parse HEAD)
  done
else
  say "⚠ RELEASE-LOG 기록 커밋 실패 — 기록 푸시 안 함(배포는 끝남 · 원격 main = H 여야 정상)"
fi
git push -q origin "refs/tags/$TAG" >>"$LOG" 2>&1
[ -f "$B/downsync-conflict.json" ] && DS="러너 하향 동기 충돌 해소 요청 있음($B/downsync-conflict.json)" || DS=""
# 반영 증거 재료(R3-2·R4-1): 배포 커밋 H · 기록 커밋 LH 전체 번호 · LH 의 부모 · LH 가 바꾼 파일(재시도 중 다른 커밋이 끼면 부모 ≠ H)
LHP=""; LHF=""; [ -n "$LH" ] && { LHP=$(git rev-list --parents -n1 "$LH" 2>/dev/null | cut -s -d' ' -f2-); LHF=$(git diff --name-only --no-renames "$LH^" "$LH" 2>/dev/null | paste -sd,); }  # 부모 = 공백으로 전부(정확히 H 하나여야) · 이름 바꾸기는 양쪽 경로
finish done "main $H · 기록 ${LH:-커밋 실패}(푸시 $PUSHED$( [ -n "$LH" ] && { [ "$LHP" = "$H" ] && echo ' · 부모 = H' || echo " · 부모 ≠ H ${LHP:0:9}"; })) · 배포 ${VER:0:8} · DB $(echo $APPLIED | wc -w)${DS:+ · $DS}" "version=$VER" "main=$H" "tag=$TAG" "bundle=$BUNDLE" "logPushed=$PUSHED" "logHead=$LH" "logParent=$LHP" "logFiles=$LHF"
