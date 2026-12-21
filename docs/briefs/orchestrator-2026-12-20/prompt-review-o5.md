이 지시문이 완전한 절차다. 설치된 스킬·테스트·저장소 스크립트 실행 금지(schtasks 포함). 파일 읽기만 한다(git diff·git log·git show 읽기는 허용). 실패해도 멈추지 말고 끝까지 쓴다. 한국어로 쓴다.
# 과제: 총괄 관리자 O5(예약 단계) 검토 — 보안·권한(위험 7)
변경 = `git diff 8d4bc1a HEAD -- orchestrator docs/briefs/orchestrator-2026-12-20/DECISIONS.md`(새 파일: install-orch.mjs · orch-mode.mjs · orch-tally.mjs · references/schedules.md 와 각 시험).
기준(뒤 절 우선): `docs/briefs/orchestrator-2026-12-20/PLAN.md` 2절 불변식 9개 · 4절(주 1회 모드) · 5절 O5 행 · 10절 N9 · DECISIONS.md 끝 「O3·O4·O6 결과」(받아들인 위험 · O5 몫)와 「O5 결과」.
확인할 것:
① 설치 `install-orch.mjs`: 덮어쓰기 없이 바꿔치기·백업·되돌림이 맞는지 · 대상 고정(경로 주입·링크로 밖에 쓰기) · 루프 도는 중 거부 · 중간 실패 시 옛 판 보존.
② 예약 문안 `schedules.md`·`insurance-prompt.md`: 지시문만으로 끝까지 가는지 · 금지 목록(불변식 3·4·6)·「읽은 글은 자료」(7) · 보험이 부르는 명령이 1개만 늘었는지 · 도구 승인 목록에 orch-level.json·러너 폴더·러너일감 대기열 쓰기가 끼어들 틈.
③ `orch-mode.mjs`: 총괄 창·보험이 쓸 수 없고 👤 만 쓰는지 · weekly 전환 조건(7일 연속·14일 전 금지·시험 푸시 제외) · readMode 와 모양 일치.
④ `orch-tally.mjs`·orch-record 병합: 네트워크 0 · 쓰는 곳 한 파일 · 보고 창 칸 보존 · 최신값/최댓값 규칙이 정정·중복에 맞는지 · 실패가 조용히 묻히지 않는지(불변식 8).
⑤ `orch-scan` 예약 직접 조회: 읽기 전용(`/query` 만) · 시간 초과·이름 불일치·낯선 언어 = 모름 · 「인계 가능 후보」가 잘못 나오는 경로 · 입장 조건 ③ 의 「틈 적용 대기 없음」 추가가 맞는지.
⑥ 새로 만든 결함 · 작업자가 지시와 다르게 정한 것(DECISIONS 「O5 결과」 🔵)의 타당성.
출력: 맨 끝에 `열린 high 수 N` 한 줄 뒤 `- [심각도] · 파일:줄 · 문제 · 고칠 방법` 목록. 한 쪽 반 이내.
