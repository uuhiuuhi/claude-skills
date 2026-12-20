이 지시문이 완전한 절차다. 설치된 스킬·uv·테스트·저장소 스크립트 실행 금지. 파일 읽기만 한다. 실패해도 멈추지 말고 끝까지 쓴다. 한국어로 쓴다.
# 과제: 깃러너 E1(단계 기록 · 고아 복구 · held 재투입 · 반영 증거 · 잠금) 구현 검토 — 배포 안전장치(위험 7)
기준(뒤 절 우선): `docs/briefs/orchestrator-2026-12-20/PLAN.md` 5절 E1 줄 → 10절 E1(N1·N2·#3·#24) → 11절(R3-1·R3-2·구현 메모 · #3 보조 잠금은 폐기) → 12절(#3 = OS 배타 파일 핸들 · R4-1 · 구현 시험 항목).
바뀐 파일: `git-runner/scripts/gitrunner.sh`(diff = `git diff 692ee26 -- git-runner/`) · `git-runner/scripts/gitrunner-state.mjs`(새) · `git-runner/scripts/gitrunner-lock.ps1`(새) · `git-runner/scripts/run-gitrunner-hidden.ps1` · 시험 `git-runner/scripts/gitrunner-state.test.mjs`·`gitrunner-e1.itest.mjs` · `git-runner/SKILL.md`.
볼 것(이 순서로 중요):
1. 거짓 복구·거짓 재투입: 부작용(main 푸시·운영 DB·서버 기능·화면 배포) 뒤 또는 연습·미리 검사 요청이 queue 로 돌아가 다시 배포되는 경로가 남았나. 표식·단계 기록 쓰기 시점(「직전」)과 실패 처리.
2. 잠금: 두 실행이 동시에 일하는 경로(보조 프로세스만 죽음 · 주인 강제 종료 · 옛 판 lock 폴더와 섞임 · pid 재사용).
3. held 재투입 1회 보장(원장 먼저 · 이동 도중 종료 · 승인 칸 · 지문·결과 대조).
4. 반영 증거(H·LH 전체 번호 · LH 부모 = H · RELEASE-LOG 만 · 판정 불가).
5. 기존 동작 회귀(미리 검사·연습·already·EF·DB 경로, 감시 스크립트가 held/*.json 을 세는 방식).
형식: 맨 위 「열린 high 수」 한 줄 → 지적마다 `[high|medium|low] · 파일:줄 · 문제 · 실패 시나리오 · 고칠 방법`. 시험으로 이미 다룬 것은 시험 이름을 적고 넘어가라. 한 쪽 반 이내.
