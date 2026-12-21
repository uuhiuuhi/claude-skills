이 지시문이 완전한 절차다. 설치된 스킬·uv·테스트·저장소 스크립트 실행 금지. 파일 읽기만 한다(git diff·git log 읽기는 허용). 실패해도 멈추지 말고 끝까지 쓴다. 한국어로 쓴다.
# 과제: 총괄 관리자 O3+O4+O6 합친 판 2차 검토 — 보안·권한·외부 발송(위험 7)
1차 지적 = `docs/briefs/orchestrator-2026-12-20/05-review-o3-sol.raw.txt` · `05-review-o3-astra.raw.txt` · `05-review-o4-sol.raw.txt` · `05-review-o4-astra.raw.txt` 각 끝부분 목록.
반영 변경 = O3 `git diff ab2d15b 95e7f88 -- orchestrator` · O4 `git diff d2b4c23 5b71028 -- orchestrator` · 합침·연결 `git diff 95e7f88 HEAD -- orchestrator`(SKILL ① 과 alert-path.md 「창이 부르는 명령」 일치 여부).
기준(뒤 절 우선): `docs/briefs/orchestrator-2026-12-20/PLAN.md` 2절 불변식 9개 · 3절 · 4절 · 5절 O3·O4·O6 · 6절 · 10절 N5·N6·N7·N9·N11 · 12절 N7.
확인할 것: ① 1차 high 가 실제로 닫혔는지(지적별 닫힘/남음) ② 이번 수정이 새로 만든 결함 ③ O3 와 O4 사이 계약 불일치(alerts.log 형식·received 집계·statsToday·ORCH_TEST_DIR·종료 코드·세대 명령) ④ 작업자가 지시와 다르게 정한 것 — 「설정 파일을 못 읽으면 경보 길 이상 사건 1건은 남겨 휴대폰 알림」(alert-lib openContext) 이 불변식 3·8 에 맞는지.
출력: 맨 끝에 `열린 high 수 N` 한 줄 뒤 `- [심각도] · 파일:줄 · 문제 · 고칠 방법` 목록. 한 쪽 반 이내.
