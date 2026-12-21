이 지시문이 완전한 절차다. 설치된 스킬·uv·테스트·저장소 스크립트 실행 금지. 파일 읽기만 한다(git diff·git log 읽기는 허용). 실패해도 멈추지 말고 끝까지 쓴다. 한국어로 쓴다.
# 과제: E6(편성이 있어도 하루 1회 틈 회고) 2차 검토 — 1차 지적 반영 확인
1차 검토 = `docs/briefs/orchestrator-2026-12-20/05-review-e6-sol.raw.txt` 끝부분 목록. 반영 변경 = `git diff b5bba7f HEAD -- batch-24-multiAG`.
기준: `docs/briefs/orchestrator-2026-12-20/PLAN.md` 5절 E6 · 2절 불변식 1(엔진 코드 예외는 자기 단계만 건너뛰고 편성을 안 멈춤). 기본값(daily.enabled:false)에서 기존 동작이 바뀌면 안 된다.
확인할 것: ① 1차 high 2건이 실제로 닫혔는지 ② 이번 변경이 새로 만든 결함(특히 동기→비동기 전환으로 호출부에서 await 누락·예외 경계·lock 심박 타이머 해제 누락·Windows 프로세스 트리 종료) ③ 미반영 medium 2건(하향 동기 보류 뒤 회고 · 자정 START_DATE 재확인)이 위험 7 이상인지.
출력: 맨 끝에 `열린 high 수 N` 한 줄 뒤 `- [심각도] · 파일:줄 · 문제 · 고칠 방법` 목록. 한 쪽 이내.
