#!/usr/bin/env bash
# alert-wait.sh — 총괄 경보 대기 루프 (O4 · 토큰 0 · LLM 을 부르지 않는다)
#
# 사용: bash alert-wait.sh <세션id> <gen>        ← 창이 백그라운드로 띄운다(orchestrator/references/alert-path.md)
#   1분마다 `alert-lib.mjs tick` 한 번 = 세대(gen) 확인 → 심박(loop.json heartbeatAt) → needs-human 검사(projects.json 의 세 상태 폴더).
#   · 새 사건이 생기면 사건 파일을 쓰고 **한 줄 찍고 끝난다**(끝나는 것이 창을 깨우는 신호 · 끝나면 심박도 멈춘다).
#   · 내 세대가 아니면(새 창이 인계) 다음 1분 안에 아무것도 쓰지 않고 스스로 끝난다(N5).
#   · 최대 수명(기본 26시간) 뒤 끝난다. 주 1회 모드 여부는 mode.json 을 읽기만 해서 줄에 적는다(없으면 매일 모드).
#   · 주 1회 모드에서는 **세대 전체**(인계 뒤 26시간)의 수명이 끝나면 이 루프도, 다시 켠 루프도 바로 끝난다(final=1 — 재기동 없음).
#
# 총괄 폴더 = ~/.orchestrator 고정(환경변수로 못 바꾼다).
# 환경변수: ALERT_WAIT_INTERVAL_SEC(기본 60) · ALERT_WAIT_MAX_MIN(기본 1560 = 26시간) · ALERT_WAIT_NODE(기본 node)
#           · 시험용: ALERT_WAIT_MAX_SEC(있으면 MAX_MIN 대신) · ORCH_TEST_DIR(임시 폴더 아래 시험 폴더 안의 .orchestrator) + ALERT_WAIT_CONFIG(projects.json 경로 — ORCH_TEST_DIR 일 때만 받는다)
# 끝줄(창이 읽는 신호 — 사건 id·숫자만, 읽은 글 없음):
#   ALERT-WAKE reason=events …      새 사건 → 창: 발송 덩어리 → ack → 루프 다시 켜기          (종료 코드 0)
#   ALERT-WAKE reason=loop-error …  검사 3번 연속 실패·기동 실패(rc=6 = 설정 실패·기록 손상 저하) → 창: status 확인 뒤 루프 다시 켜기 (종료 코드 1)
#   ALERT-WAIT-EXPIRED …            최대 수명 → 아직 내 세대면 다시 켜기                        (종료 코드 0)
#   ALERT-WAIT-EXPIRED … final=1    주 1회 모드 세대 수명 끝 → 다시 켜지 않는다                 (종료 코드 0)
#   ALERT-WAIT-RETIRED …            내 세대 아님 → 아무것도 하지 않는다(다시 켜지도, 보내지도 않는다) (종료 코드 3)
#   ALERT-WAIT-DUPLICATE …          같은 세대 루프가 이미 돎 → 아무것도 하지 않는다               (종료 코드 4)
#   ALERT-WAIT-LOCKED …             다른 쓰기가 잠금(loop.lock)을 쥐고 있어 10초 안에 못 켬 — 루프는 안 떴다 → 1분 뒤 다시 켠다 (종료 코드 8)
set -u

OWNER="${1:-}"; GEN="${2:-}"
if [ -z "$OWNER" ] || [ -z "$GEN" ]; then echo "ALERT-WAIT-USAGE bash alert-wait.sh <세션id> <gen>"; exit 2; fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB="$HERE/alert-lib.mjs"
if command -v cygpath >/dev/null 2>&1; then LIB="$(cygpath -w "$LIB")"; fi   # Git Bash → node 가 읽는 Windows 경로
NODE="${ALERT_WAIT_NODE:-node}"
INTERVAL="${ALERT_WAIT_INTERVAL_SEC:-60}"
MAX_MIN="${ALERT_WAIT_MAX_MIN:-1560}"
MAX_SEC="${ALERT_WAIT_MAX_SEC:-$((MAX_MIN * 60))}"

lib() {
  if [ -n "${ALERT_WAIT_CONFIG:-}" ]; then "$NODE" "$LIB" "$@" --owner "$OWNER" --gen "$GEN" --config "$ALERT_WAIT_CONFIG"
  else "$NODE" "$LIB" "$@" --owner "$OWNER" --gen "$GEN"; fi
}
field() { printf '%s' "$1" | sed -n "s/.*\"$2\":\"\\([A-Za-z0-9-]*\\)\".*/\\1/p"; }

out="$(lib loop-start 2>&1)"; rc=$?
case "$rc" in
  0) ;;
  3) echo "ALERT-WAIT-RETIRED gen=$GEN stage=start — 내 세대가 아님(새 창이 인계) · 아무것도 하지 않고 끝"; exit 3 ;;
  4) echo "ALERT-WAIT-DUPLICATE gen=$GEN — 같은 세대 루프가 이미 돎 · 끝"; exit 4 ;;
  8) echo "ALERT-WAIT-LOCKED gen=$GEN stage=start — 잠금(loop.lock)을 10초 안에 못 잡음(다른 쓰기 진행 중) · 루프는 켜지지 않았다 · 1분 뒤 다시 켠다"; exit 8 ;;
  7) echo "ALERT-WAIT-EXPIRED gen=$GEN mode=weekly final=1 — 주 1회 모드 세대 수명 끝 · 다시 켜지 않는다(보험이 직접 확인)"; exit 0 ;;
  *) echo "ALERT-WAKE reason=loop-error stage=start rc=$rc"; exit 1 ;;
esac
TOKEN="$(field "$out" token)"
MODE="$(field "$out" mode)"
if [ -z "$TOKEN" ]; then echo "ALERT-WAKE reason=loop-error stage=start rc=0 token=없음"; exit 1; fi

START="$(date +%s)"; FAILS=0
while :; do
  out="$(lib tick --token "$TOKEN" 2>&1)"; rc=$?
  case "$rc" in
    0) FAILS=0 ;;
    10) echo "ALERT-WAKE reason=events gen=$GEN $(printf '%s' "$out" | sed -n 's/.*\("newEvents":\[[^]]*\]\).*/\1/p')"; exit 0 ;;
    3) echo "ALERT-WAIT-RETIRED gen=$GEN — 내 세대가 아님(새 창이 인계) · 아무것도 하지 않고 끝"; exit 3 ;;
    7) echo "ALERT-WAIT-EXPIRED gen=$GEN mode=weekly final=1 — 주 1회 모드 세대 수명 끝 · 다시 켜지 않는다(보험이 직접 확인)"; exit 0 ;;
    *) FAILS=$((FAILS + 1))
       if [ "$FAILS" -ge 3 ]; then lib loop-stop --token "$TOKEN" >/dev/null 2>&1; echo "ALERT-WAKE reason=loop-error gen=$GEN rc=$rc fails=$FAILS"; exit 1; fi ;;
  esac
  if [ $(( $(date +%s) - START )) -ge "$MAX_SEC" ]; then
    lib loop-stop --token "$TOKEN" >/dev/null 2>&1
    if [ "$MODE" = "direct" ]; then echo "ALERT-WAIT-EXPIRED gen=$GEN mode=weekly — 주 1회 모드(보험이 직접 확인 중) · 세대 수명 안이면 다시 켠다(끝났으면 다음 기동이 final=1 로 바로 끝난다)"
    else echo "ALERT-WAIT-EXPIRED gen=$GEN mode=daily — 최대 수명 도달 · 다음 창이 아직 인계하지 않음(아직 내 세대면 다시 켠다)"; fi
    exit 0
  fi
  sleep "$INTERVAL"
done
