이 지시문이 완전한 절차다. 설치된 스킬·uv·테스트 실행 금지. 파일 읽기만 한다. 실패해도 멈추지 말고 끝까지 쓴다. 한국어로 쓴다.

# 과제: 「총괄 관리자(오케스트레이터)」 계획 검토 (1회차)

읽을 것(이 저장소 기준 경로): `docs/briefs/orchestrator-2026-12-20/` 의 PLAN-draft.md(검토 대상) · 00-frame.md · DECISIONS.md(✅ 칸은 사람이 확정한 것 — 뒤집자는 지적은 「선택」으로만) · 03-party.md(결정표) · 02-verify.md · research-app.md · research-inside.md.
대조할 코드: `git-runner/scripts/gitrunner.sh` · `git-runner/scripts/gitrunner-lib.mjs` · `git-runner/references/REQUEST-FORM.md` · `batch-24-multiAG/engine/run-night.mjs`(특히 pushBranchOnce·doDownSync·selectQueue·runRetroStep 주변) · `batch-24-multiAG/engine/epic-retro.mjs` · `batch-24-multiAG/engine/plan-queue.mjs` · `runner-feed/references/REQUEST-FORM.md` · `runner-feed/scripts/feed-scan.mjs` · `dev-status/` · `daily-brief/SKILL.md` · `last-check/SKILL.md`.
(러너 클론·상태 폴더는 이 저장소 밖이라 읽을 수 없으면 research-inside.md 의 기록을 근거로 쓴다고 밝혀라.)

PLAN-draft.md 를 저장소 코드와 대조해 검토하라. 정확성이나 명시된 요구에 영향을 주는 것만 지적하고, 취향은 「선택」으로 따로 적어라.
특히 볼 것:
1. 자동 연결 E1(깃러너 running 고아 복구·일시 실패 held 재투입)·E3(엔진 라운드 루프 러너일감 흡수)가 코드상 그 자리에 끼울 수 있는지, 상태표 동시 쓰기·멱등·되돌리기 구멍.
2. 경보 길(O4: 총괄 창의 토큰 0 루프 + 보험 예약)이 「총괄이 죽어도 경보는 산다」(C1)와 K1 60분을 실제로 만족하는지 — research-app 의 실측(예약 창 Remote Control 켜짐/꺼짐 · 자기 보관 거절 · 기본 권한 멈춤 · 기본 사용량 10.5만 토큰)과 모순 없는지.
3. 권한 단계(3절)와 금지 목록(2절)에 우회 구멍(요청서 승인 칸 · 읽은 글을 지시로 · held 재투입)이 있는지.
4. 「프로젝트 완료」 판정(6절)이 research-inside 의 실제 필드(human-gates.json)와 맞는지.
5. 매일→주 1회 전환 규칙(03-party P6)과 경보 길 분리가 일관된지.
6. 스토리마다 완료 기준이 검증 가능한지, 위험도가 G§6(위험 7+ = 보안·권한/개인정보/데이터 손실·복구/결제·청구/외부 발송·배포 안전장치) 기준과 맞는지.

지적 형식: [high|medium|low] · 작업 단위 ID · 문제 · 근거(파일:줄) · 고칠 방법. 5범주(보안·개인정보·데이터 손실·결제·외부 발송)는 [5범주] 표시.
맨 위에 판정 한 줄(채택 / 수정 후 채택 / 다시 세우기)과 이유. 실행한 것·안 한 것을 밝혀라.
