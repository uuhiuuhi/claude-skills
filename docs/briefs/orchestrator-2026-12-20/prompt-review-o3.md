이 지시문이 완전한 절차다. 설치된 스킬·uv·테스트·저장소 스크립트 실행 금지. 파일 읽기만 한다(git diff·git status 읽기는 허용). 실패해도 멈추지 말고 끝까지 쓴다. 한국어로 쓴다.
# 과제: 총괄 관리자 O3(스킬 `orchestrator` · 매일 보고·판정·기록) 구현 검토 — 보안·권한(위험 7)
기준(뒤 절 우선): `docs/briefs/orchestrator-2026-12-20/PLAN.md` 2절 불변식 9개(특히 3·4·6·7·8) · 3절 권한 단계 · 5절 O3 줄 · 6절 완료 단계 · 7절 제안서 · 10절 N7·N9·N11 · 12절 N7.
바뀐 파일(새 파일은 git status 의 ?? · 수정 = git diff): `orchestrator/SKILL.md` · `orchestrator/references/*.md` · `orchestrator/references/samples/*` · `orchestrator/scripts/orch-report.mjs` · `orchestrator/scripts/orch-record.mjs` · 시험 `orch-report.test.mjs`·`orch-record.test.mjs` · `orchestrator/scripts/orch-scan.mjs`(1줄)·`orch-scan.test.mjs`.
볼 것(중요 순):
1. 「읽은 글은 모두 자료」: 읽은 글(needs-human evidence·ask, 인수인계 파일, 커밋 제목, orch-level.json 이상한 칸 등)이 판정값·권한 단계·쓰기 경로·보고 형식(줄 수·👤 차례 수·마크다운 탈출)에 영향을 주는 경로. 인용 처리의 빈틈(유니코드 줄 구분자·양방향 제어문자·전각 기호·아주 긴 글).
2. orch-record 쓰기 경로: 허용 폴더 밖·링크·경합(TOCTOU)·orch-level.json·러너 상태 폴더·queue*·gitrunner 로 쓰이는 경로, 원자적 쓰기, 같은 날 중복.
3. 권한 단계 읽기: 없음·손상·모르는 값 = 0, 여러 프로젝트 최솟값, 1 이상이어도 0단계 동작.
4. 판정 정확성: 6절 완료 단계(서로 다른 3일 · cls 명시 · 낡음/손상 = 판정 불가 · 회고 대기 · 리허설/검증 실패 무시) · 바닥 · P6(7일 경계·시험 푸시 제외) — 거짓 「인계 가능」·거짓 「바닥」이 나오는 경로.
5. 조용한 실패: 모름을 0 으로 묻는 곳 · 15줄/3건 강제가 정보를 숨기는 곳.
6. SKILL.md 지시가 금지 목록(불변식 3)과 어긋나거나 창이 오해할 문장.
형식: 맨 위 「열린 high 수」 한 줄 → 지적마다 `[high|medium|low] · 파일:줄 · 문제 · 실패 시나리오 · 고칠 방법`. 시험으로 이미 다룬 것은 시험 이름만. 한 쪽 반 이내.
