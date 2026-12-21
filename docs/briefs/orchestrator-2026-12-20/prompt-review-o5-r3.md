이 지시문이 완전한 절차다. 설치된 스킬·테스트·저장소 스크립트 실행 금지(schtasks 포함). 파일 읽기만 한다(git diff·git log·git show 읽기는 허용). 실패해도 멈추지 말고 끝까지 쓴다. 한국어로 쓴다.
# 과제: 총괄 관리자 O5 3차 좁은 확인(위험 7)
2차 확인 지적 = `docs/briefs/orchestrator-2026-12-20/reviews-o5/review-o5-r2-sol.raw.txt` · `review-o5-r2-astra.raw.txt` 의 **파일 맨 끝** 「열린 high 수」 목록(중간의 1차 검토 원문 인용은 무시).
반영 변경 = `git diff HEAD~1 HEAD -- orchestrator docs/briefs/orchestrator-2026-12-20/DECISIONS.md` (수리 8항목 · 받아들인 위험 = DECISIONS 「O5 결과」).
확인할 것: ① 2차 high 지적별 닫힘/일부/남음(받아들인 위험으로 옮긴 것은 「수용」으로) ② 3차 수리가 새로 만든 결함만. 이미 받아들인 위험을 다시 지적하지 않는다.
출력: 맨 끝에 `열린 high 수 N` 한 줄 뒤 `- [심각도] · 파일:줄 · 문제 · 고칠 방법` 목록. 반 쪽 이내.
