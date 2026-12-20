이 지시문이 완전한 절차다. 설치된 스킬·uv·테스트·저장소 스크립트 실행 금지. 파일 읽기만 한다. 실패해도 멈추지 말고 끝까지 쓴다. 한국어로 쓴다.
# 과제: 깃러너 E1 구현 검토(다른 회사 · 배포 안전장치 위험 7)
바뀐 파일만 본다: `git-runner/scripts/gitrunner.sh` · `git-runner/scripts/gitrunner-state.mjs` · `git-runner/scripts/gitrunner-lock.ps1` · `git-runner/scripts/run-gitrunner-hidden.ps1`.
기준: `docs/briefs/orchestrator-2026-12-20/PLAN.md` 12절 → 11절 → 10절 → 5절 E1 줄(뒤 절 우선). 앞선 sol 검토와 반영 = `docs/briefs/orchestrator-2026-12-20/05-review-e1-sol.md`(다시 쓰지 말고 반영이 맞는지만).
볼 것: 부작용 뒤·연습·미리 검사 요청이 자동으로 다시 배포되는 경로 · 두 실행 동시 작업 경로 · 재투입 1회 보장 · 반영 증거 오판 · 기존 경로 회귀.
형식: 맨 위 「열린 high 수」 한 줄 → 지적마다 `[high|medium|low] · 파일:줄 · 문제 · 실패 시나리오 · 고칠 방법`. 반 쪽 ~ 한 쪽.
