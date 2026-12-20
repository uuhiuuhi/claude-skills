이 지시문이 완전한 절차다. 설치된 스킬·uv·테스트 실행 금지. 파일 읽기만 한다. 실패해도 멈추지 말고 끝까지 쓴다. 한국어로 쓴다.

# 과제: 「총괄 관리자」 계획 검토 2회차 — 고친 부분과 그 영향만

읽을 것: `docs/briefs/orchestrator-2026-12-20/04-review-r1.md`(1회차 지적 + 맨 끝 「반영표」) · `PLAN.md`(r1 반영판 · 검토 대상) · 필요하면 `PLAN-draft.md` · DECISIONS.md(✅ 는 사람이 확정 — 뒤집지 말 것).
대조 코드: 1회차와 같음(git-runner/scripts/gitrunner.sh · gitrunner-lib.mjs · batch-24-multiAG/engine/run-night.mjs · epic-retro.mjs · plan-queue.mjs · runner-feed/ · last-check/SKILL.md · daily-brief/SKILL.md).

할 일:
1. 반영표 35줄마다: 그 지적이 PLAN.md 에서 실제로 닫혔는가 — 「닫힘 / 일부 / 안 닫힘」 + 한 줄 이유.
2. **수리가 만든 새 결함**만 새로 지적(예: 전용 대기열 `queue-orch/`·단계 기록 `orch-level.json`·루프 세대 owner·주 1회 모드 보험 직접 확인·E1 단계 기록·E3 꼬리말 멱등 설계가 코드·운영과 모순되거나 새 우회 구멍을 여는지). 취향·새 요구는 「선택」.
지적 형식: [high|medium|low] · ID · 문제 · 근거(파일:줄) · 고칠 방법. 5범주는 [5범주].
맨 위에 판정 한 줄(채택 / 수정 후 채택 / 다시 세우기)과 「열린 high 수」. 실행한 것·안 한 것을 밝혀라. 짧게(A4 3쪽 이내).
