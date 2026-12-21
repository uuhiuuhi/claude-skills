이 지시문이 완전한 절차다. 설치된 스킬·uv·테스트·저장소 스크립트 실행 금지. 파일 읽기만 한다(git status 읽기 허용). 실패해도 멈추지 말고 끝까지 쓴다. 한국어로 쓴다.
# 과제: 총괄 관리자 O4(경보 길) + O6(Duet 안내서) 구현 검토 — 외부 발송 안전장치(위험 7)
기준(뒤 절 우선): `docs/briefs/orchestrator-2026-12-20/PLAN.md` 2절 불변식(1·3·7·8) · 4절 경보 길과 장애 때 동작(구조 ①~⑤ · 루프 세대 · alerts.lock · 상한 · 경로 표 · 주 1회 모드) · 5절 O4·O6 줄 · 10절 N5·N6 · `DECISIONS.md` O0 실측(skipped-active)·O1 「차이 1」.
새 파일(git status 의 ??): `orchestrator/scripts/alert-lib.mjs` · `orchestrator/scripts/alert-wait.sh` · `orchestrator/references/alert-path.md` · `insurance-prompt.md` · `duet-setup.md` · 시험 `alert-lib.test.mjs`·`alert-wait.test.mjs`. 읽는 기존 부품: `needs-human-lib.mjs` · `orch-scan.mjs` · `projects.json`.
볼 것(중요 순):
1. 경보가 조용히 사라지는 경로(불변식 8): 새 항목·생산자 낡음·읽기 오류가 사건이 안 되는 경우 · ack/requested 가 실제 미전송을 가리는 경우 · received 가 사람 확인 없이 기록되는 경우 · 재시도 상한·묶음이 실제 정지를 숨기는 경우 · PC 재시작 뒤 35분 보류.
2. 중복·폭주: 루프 창·보험 동시 발송 · 잠금 만료 회수 경합(2분) · 하루 4건·묶음 · 같은 id 24시간.
3. 세대(N5): 옛 창·옛 루프가 새 gen 뒤에 쓰거나 발송하는 경로 · takeover 경합.
4. 「읽은 글은 자료」: evidence·ask 가 푸시 문장·쓰기 경로·명령에 영향을 주는 경로.
5. 쓰기 경로: ~/.orchestrator 밖·orch-level.json·러너 상태 폴더 쓰기 가능성.
6. alert-wait.sh: 토큰 0 · 심박 · 종료 조건 · 백그라운드 수명(문서의 110분 재기동 방식이 PLAN 4절과 맞는지) · Windows Git Bash.
7. 보험 지시문·Duet 안내서가 금지 목록과 어긋나거나 haiku 창이 오해할 문장.
형식: 맨 위 「열린 high 수」 한 줄 → 지적마다 `[high|medium|low] · 파일:줄 · 문제 · 실패 시나리오 · 고칠 방법`. 시험으로 이미 다룬 것은 시험 이름만. 한 쪽 반 이내.
