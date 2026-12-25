#!/usr/bin/env bash
# [대기] ops/gap-queue.sh — 반영 줄: 러너 틈에 넣을 여러 반영을 한 줄로 세워 gap-apply.sh 를 순서대로 부른다(본체 = gap-queue.mjs).
# 사용: AUTO_RUNNER_DIR=<러너 폴더> bash gap-queue.sh add --id <id> --script <적용스크립트.sh> --msg "<커밋 메시지>" [--add "<경로 …>"] [--wait-min 1440] [--engine-canonical <폴더>] [--batch-edge]
#       … gap-queue.sh list | remove --id <id> | retry --id <id>
#       … gap-queue.sh run [--max-min 2880]      # 백그라운드 칸에 띄우는 유일한 반영 줄 — 전부 끝나거나 사람이 볼 일이 생기면 끝난다
#       run 이 도는 동안 줄에 있는 건은 한 틈에 이어 들어간다(2026-12-25 · 최대 10건 · --engine-canonical 을 준 건은 자기 틈에서 따로). claim·settle 은 gap-apply.sh 본체 전용이다.
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
AUTO_RUNNER_DIR="$(cygpath -ma "$RUNNER")"; AUTO_BATCH_STATE_DIR="$(cygpath -ma "$STATE")"; AUTO_RUNNER_TASK="$TASK"
export AUTO_RUNNER_DIR AUTO_BATCH_STATE_DIR AUTO_RUNNER_TASK
args=(); prev=""
for a in "$@"; do
  case "$prev" in --script|--engine-canonical) [ -z "$a" ] || a="$(cygpath -ma "$a")" ;; esac
  args+=("$a"); prev="$a"
done
# 인자 자동 변환을 끈다 — 「/」 로 시작하는 커밋 메시지·경로 목록을 Git Bash 가 윈도우 경로로 바꾸지 않게(경로 두 개는 위에서 바꿨다)
MAIN="$(cygpath -ma "$OPS_DIR/gap-queue.mjs")"
export MSYS2_ARG_CONV_EXCL='*'
exec node "$MAIN" ${args[@]+"${args[@]}"}
