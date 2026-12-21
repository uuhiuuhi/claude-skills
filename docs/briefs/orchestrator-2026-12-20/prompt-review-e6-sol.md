이 지시문이 완전한 절차다. 설치된 스킬·uv·테스트·저장소 스크립트 실행 금지. 파일 읽기만 한다(git diff 읽기는 허용). 실패해도 멈추지 말고 끝까지 쓴다. 한국어로 쓴다.
# 과제: E6(BarosOne 회고 막힘 — 편성이 있어도 하루 1회 틈 회고) 구현 검토 · 위험 4
기준: `docs/briefs/orchestrator-2026-12-20/PLAN.md` 5절 E6 줄 · 2절 불변식 1(엔진 코드 예외는 자기 단계만 건너뛰고 편성을 안 멈춤) · `04-review-r1.md` 「[medium] · E6 · 하루 1회와 기존 회고 실행 조건을 합치는 규칙이 없다」.
바뀐 파일(diff = `git diff HEAD`): `batch-24-multiAG/engine/epic-retro.mjs` · `batch-24-multiAG/engine/run-night.mjs`(runRetroStep·라운드 루프) · 시험 `batch-24-multiAG/engine/epic-retro.test.mjs` · `batch-24-multiAG/SKILL.md` · 안내 `docs/briefs/orchestrator-2026-12-20/E6-runner-install.md`.
볼 것(중요 순):
1. 하루 상한이 깨지는 경로(같은 날 여러 라운드 · 유휴/하루1회 두 경로 · 예외·실패·쓰기 실패 · 날짜 경계 · 상태 파일 손상).
2. 설정을 안 켠 프로젝트(Baroos·BarosBid)의 동작 변화 — 특히 새 스킬 확인(retroSkillReady)이 기존에 돌던 회고를 막는 경로(사용자 폴더·HEAD 판정·git 실패).
3. 편성 전에 회고(최대 25분)를 도는 자리의 부작용 — 잠금 심박·자정 갈래 전환·하향 동기 결과·스토리 작업과 겹침·리허설.
4. 예외가 라운드를 멈추는 경로.
형식: 맨 위 「열린 high 수」 한 줄 → 지적마다 `[high|medium|low] · 파일:줄 · 문제 · 실패 시나리오 · 고칠 방법`. 시험으로 이미 다룬 것은 시험 이름만. 한 쪽 이내.
