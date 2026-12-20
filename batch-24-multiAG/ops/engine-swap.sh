#!/usr/bin/env bash
# ops/engine-swap.sh — 러너 엔진 교체의 표준 적용 스크립트(gap-apply 가 러너 폴더에서 부른다):
#   정본 엔진 설치(install.mjs --force) → 정본과 파일 지문 전수 비교(engine-sync-check.mjs --files-only).
# 사용: AUTO_RUNNER_DIR=<러너 폴더> bash gap-apply.sh --go <스킬>/ops/engine-swap.sh "chore(engine): <판> 설치"
#       문서·설정을 같이 바꾸는 묶음이면 그 적용 스크립트 첫 줄에서 `bash <스킬>/ops/engine-swap.sh` 를 부른다.
# 왜(2026-12-20): 교체 스크립트마다 「이번 수리」만 grep 해서 감시자 복구판(watchdog.mjs·runner-rules.mjs)이 세 러너에서 빠졌다.
#   또 틈 안에서 시험을 돌리다 3시간 뒤 실패 → 되돌림이 새 엔진을 통째로 지웠다(BarosOne 12-19 22:55~12-20 02:07 · 그동안 예약 꺼짐).
#   → 시험은 **정본 폴더에서 미리** 돌리고, 틈 안에서는 설치와 지문 확인만 한다(몇 초).
set -euo pipefail
CANON="${ENGINE_CANONICAL:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
[ -f tools/auto/auto.config.json ] || { echo "러너 폴더에서 돌릴 것(tools/auto/auto.config.json 없음)"; exit 1; }
node "$CANON/install.mjs" --force > /dev/null 2>&1 || { echo "엔진 설치 실패($CANON/install.mjs)"; exit 1; }
node "$CANON/ops/engine-sync-check.mjs" --runner "$(pwd)" --canonical "$CANON" --files-only || { echo "설치 뒤에도 정본과 지문이 다름 — 적용하지 않는다"; exit 1; }
echo "엔진 교체 끝 — 정본과 지문 일치"
