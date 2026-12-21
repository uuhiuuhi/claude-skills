# DECISIONS — 총괄 관리자(오케스트레이터)

크기 = **큼** (새 기능 영역 · 5범주 「외부 발송·배포 안전장치」 낌 · 화면 없음 → 5단계 건너뜀) · 2026-12-20 지휘 창 지시

## ✅ 확정 (누가 · 언제)
| # | 결정 | 누가·언제 |
|---|---|---|
| C1 | 총괄은 일꾼(러너·깃러너·감시자 예약 작업)을 대신하지 않고 위에 얹는다 — 총괄이 죽어도 러너는 돈다 | 👤 · 2026-12-20 (지휘 창 경유) |
| C2 | 세 조각: ① 자동 연결(엔진 스크립트·AI 없음) ② 판단하는 관리자(새 스킬 + 예약으로 깨어나는 창 · 요청서·알림으로만 일함) ③ PC 밖의 눈 | 👤 · 2026-12-20 |
| C3 | 총괄 창은 **매일 1회 새 창으로 자동 생성** · 새 창이 기존 창을 이어받고 기존 창과의 연결을 끊는다(기존 창 보관) · 써 보다 기간 조정 — 사용량이 없으면 **주 1회, 매주 월요일** 새 창 · 세 프로젝트 통틀어 총괄 창 하나 | 👤 · 2026-12-20 |
| C4 | 경보 = **Claude 앱 푸시 한 종류**(「러너가 멈췄고 스스로 못 살아남」 + 선택: 사람 결정이 없어 일감 바닥) · 👤 은 휴대폰 앱에서 세션을 열어 평소 말로 지시 | 👤 · 2026-12-20 |
| C5 | 텔레그램 경보는 복구하지 않는다 | 👤 · 2026-12-20 |
| C6 | 스킬 신설·삭제·수정은 총괄이 **제안까지**(주 1회 제안서) · 실행은 👤 승인 뒤 | 👤 · 2026-12-20 |
| C7 | 권한은 단계로: 읽기 전용(보고·진단·사람 호출) → 손 주기(요청서 넣기·일감 채우기·완료 판정 뒤 last-check 인계) · 운영 DB·외부 발송·결제는 끝까지 사람 승인 | 👤 · 2026-12-20 |
| C9 | Claude Duet 앱은 👤 주계정(A계정 · uuhiuuhi)으로 이미 로그인돼 쓸 수 있다 — 한국 사용 가능 확인됨 | 👤 · 2026-12-20 (지휘 창 전달) |
| C10 | Duet 연결 앱에 **GitHub 있음** · Duet 이 👤 의 Claude 세션들(코딩 세션 포함)을 **보고 있음**. 남은 한계(공식 자료 기준): 로컬 PC 파일·예약 작업 직접 못 봄 · 몇 시간 주기라 급한 경보 부적합 · 세션에 「지시」할 수 있는지는 미확인 → 계획에서 「본다」와 「지시한다」를 나눈다 · 사용량은 같은 계정 한도 | 👤 · 2026-12-20 (지휘 창 전달) |
| C8 | 감시자가 남기는 `<상태>/needs-human.json` 을 총괄이 읽어 푸시한다(파일은 병행 수리 창이 만든다) | 👤 · 2026-12-20 |

## 🔵 추천안으로 진행 (무엇 · 근거 · 되돌리는 법)
| # | 무엇 | 근거 | 되돌리는 법 |
|---|---|---|---|
| D1 | 안쪽 주장의 반대편 검증을 sol 대신 지휘 창 직접 파일 대조 + astra 계획 검토에 합침 | 같은 코드 대조를 두 번 하지 않기(02-verify 「검증 방식 바꿈」) | astra 가 B절 주장 오류를 내면 sol 재검증 1회 |
| D2 | C3 「새 창이 기존 창 연결을 끊고 보관」의 구현 = 예약 창은 곁창이 아니라 끊을 연결이 없음 · 보관은 앱 설정 「N일 활동 없는 창 자동 보관」 · 이어받기는 인수인계 파일 | 무인 창은 detach 불가·자기 보관 거절(research-app §2·§4 실측) — C3 의 뜻(화면에 총괄 창 하나)은 유지 | 👤 이 다른 방식을 원하면 O5 에서 바꿈 |
| D3 | 총괄 = 새 스킬 `orchestrator` 1개 + 예약 2개(매일 보고 · 경보 보험) · 러너일감·daily-brief·dev-status 는 읽기 부품 | 03-party P1 | 스킬 폴더 삭제 · 예약 2개 끔 — 러너 영향 없음(불변식 1) |
| D4 | 경보 길 = 총괄 창의 토큰 0 루프 + 보험 예약(haiku · **O0 실측으로 2시간 확정** · 12-20) | 03-party P2 · 반박 회차 | 보험 간격 변경 · 루프 실패 시 보험 1시간 고정 |
| D5 | 알림 상한 = 같은 id 24시간 1번 · 하루 4건 · 넘으면 묶음 · 일감 바닥은 아침 보고만 | 03-party P3 | 숫자 변경 |
| D6 | 매일→주 1회 전환 = 7일 연속 (말 건 날 ≤1 ∧ 실제 정지 푸시 ≤1 ∧ 결정 대기 0) · 복귀 = 주중 정지 푸시 ≥2 또는 결정 대기 ≥3 · 바뀌는 것은 보고 창뿐(경보 길 따로) · 0단계 14일 뒤부터 판단 | 03-party P6 · C3 「써 보다 조정」의 숫자화 | 숫자 변경 |
| D7 | 권한 승격 = 14일 + 시험 정지 3회 모두 60분 안 + 거짓 경보 주 1회 이하 + 초안 20건 중 19건 검사기 통과 → 👤 한마디 · 사고 1건 = 즉시 0단계 | 03-party P7 · C7 의 숫자화 | 숫자 변경 |
| D8 | 깃러너 앞 절반 GitHub 위임 = 지금 안 함(범위 밖 · 제안서 재검토) | merge queue = Enterprise Cloud · Actions 결제 실패 · 워크플로 0(02-verify 5a · research-inside) | 플랜 확인 뒤 제안서 |
| D9 | 러너→깃러너 요청서 자동 생성 = BarosBid 만 · 2차 · BarosBid 깃러너 예약화 결정 선행 | Baroos 개발선 main 금지(02-verify B4) · BarosOne 이미 자동 | 허용 목록에서 빼기 |

## 👤 대기 (질문 · 추천 · 안 정하면 막히는 곳)
| # | 질문 | 추천 | 안 정하면 |
|---|---|---|---|
| Q1 | K1(정지 → 휴대폰 60분)을 「정상일 때 60분 · 총괄 창이 고장 난 겹친 날은 보험 간격에 따라 최대 약 2시간(1시간 보험)~4시간(3시간 보험)(보험 예약이 잡음)」으로 받아들일까? 엄격히 60분을 지키려면 보험 예약을 30분마다(하루 약 500만 토큰) 돌려야 한다 | **받아들임** — 저하 구간은 보고에 표시하고 보험 간격은 O0 실측 규칙(1~3시간)으로 | O4·O5 의 보험 간격 확정이 막힘 |
| Q2 | 12-20 12:16~12:17 휴대폰에 「[시험] 총괄 설계 — 예약 창 푸시 시험입니다」 알림이 왔나? | 확인만(왔다/안 왔다) | 안 왔으면 경보 경로 재설계 — O0 부터 다시 |
| Q3 | 앱 설정 「N일 활동 없는 창 자동 보관」을 몇 일로 켤까? (모든 창에 적용 · 실행 중·고정한 창은 보관 안 함 · 보관은 되돌릴 수 있음) | **2일** — 매일 총괄 창·보험 창이 쌓이지 않으면서 다른 작업 창은 이틀 여유 | 옛 총괄·보험 창이 사이드바에 계속 쌓임(C3 「기존 창 보관」 미구현) |
| Q4 | BarosBid 깃러너를 대화 창 대신 예약 작업(Baroos 처럼)으로 돌릴까? | **예 — 2차에서**(러너→깃러너 요청서 자동 생성 E5 의 선행) | E5 착수 금지 · BarosBid 반영은 지금처럼 창 손작업 |
| Q5 | 개발 방식 — 이 저장소(claude-skills)에 BMad 를 설치할까, 평소 방식(스킬 정본 커밋 + 다른 회사 검토)으로 할까? | **평소 방식** — 스킬·스크립트 저장소라 BMad 문서 체계 이득이 작음. 작업 단위마다 만들기 → sol/astra 검토 → 커밋 | 개발 시작 불가(중요작업 규칙) |

## 검토 기록·쓴 모델·걸린 시간
- 계획 검토(다른 회사 · astra 6.3): r1 전체(지적 35 · 수정 후 채택) → r2 고친 부분(열린 high 12) → Fable 5.2 판정 1회 → r3(8) → r4(4) → r5(1 = N4 · 신규 0). N4 는 r5 가 제시한 방법(강등도 같은 짧은 잠금)으로 PLAN 12절에 보강하고 **E3 착수 전 astra 확인 필수**로 막음 → 1차 단위 기준 열린 high 0.
- 쓴 모델: 지휘 opus 5.5 · 하위 작업자 opus 5.5(안쪽 조사·검증·파티 4명) · sol 6.2(바깥 조사) · astra 6.3 ×5 · Fable 5.2 ×1 · haiku 5.5(앱 푸시 실측 1회성 예약). Ergo 미사용.
- 걸린 시간: 0~2단계 약 1시간 · 3단계 약 30분 · 4단계(계획+검토 5회) 약 2시간 30분 — 합 약 4시간(12-20).

## O1 needs-human 계약 — 병행 수리 창 회신 (12-20 · 「러너 무정지 바닥 수리」 · 갈래 auto/2026-12-20-nonstop-floor · 회신 시점 미푸시)
- 형식 일치 확인: 감시자가 매 회차 `<상태>/needs-human.json` 을 통째로 다시 씀(임시→이름 바꾸기 · 지우지 않음). 머리 `{ schema:"needs-human/1", producer:"watchdog", version, writtenAt }` + `items[] { id:"<project>:runner-stopped:<since>", project, at, kind:"runner-stopped", since, severity:"high", evidence, ask }`.
- 지금 항목 종류 = `runner-stopped` 하나(예약 꺼짐 + 살아 있는 주체 없음, 또는 되살리기 뒤 켜짐 확인 실패).
- 차이 1: 설정 파일을 못 읽어 감시자가 처음에 끝나면 `writtenAt` 이 안 바뀜 → O3·O4 의 90분 심박(writtenAt 신선도) 규칙이 잡는다 — O4 완료 기준에 이 경우 시험을 넣는다.
- 계약 원문 = `batch-24-multiAG/ops/README.md` 「사람 필요 표시 파일 계약」(그 갈래 푸시 뒤). O1 착수 시 원문과 대조.

## 👤 확인 ② 결과 (12-20 · 박장훈님 「계획 승인, Q1~Q5 모두 추천대로 진행」)
- ✅ 계획(PLAN.md 1~12절) 승인.
- ✅ Q1 = 받아들임(정상 60분 · 총괄 창 고장 겹친 날 최대 약 2~4시간 · 보험 간격은 O0 실측 규칙 1~3시간).
- ⏳ Q2 = 추천이 「확인만」이라 답이 정해지지 않음 → **O0 첫 실측 항목으로 휴대폰 수신을 다시 확인**(안 오면 경보 경로 재설계).
- ✅ Q3 = 자동 보관 2일(앱 설정 · 12-20 이 창에서 적용 완료 「Never → 2 days」).
- ✅ Q4 = BarosBid 깃러너 예약화 — 2차(E5 선행).
- ✅ Q5 = 평소 방식(BMad 설치 안 함 · 단위마다 만들기 → sol/astra 검토 → 커밋).

## O0 실측 결과 (12-20 13:24~13:52 · 상세 = research-app.md §6)
- ✅ **보험 간격 = 2시간 확정**(🔵 → 측정 근거): 보험 1회 ≈ 하이쿠 환산 13.7만 · 주간 1% > 환산 196만(같은 구간 사용량 표시 42% 그대로) → 1시간 간격 하루 ≤ 약 1.7%(규칙 1~2% → 2시간) · 2시간 간격 하루 ≤ 약 0.84%. 되돌리는 법 = 보험 예약 주기 변경.
- ✅ 루프 생존: 예약 창이 켠 토큰 0 루프가 창 차례가 끝난 뒤에도 살아 신호 11초 만에 창을 깨움 → 4절 구조 유지.
- 🔵 **새 상태 `skipped-active`**: 👤 이 PC 를 쓰는 중이면 예약 창 푸시도 앱이 「보내지 않음」 처리(13:31 실측) → `alerts.log` 에 `skipped-active` 로 적고 `unknown` 처럼 취급(received 아님) · 보험이 N6 재시도 · 다음 보고 맨 위에 실음. O4 완료 기준에 이 경우 시험 추가. 되돌리는 법 = 상태 하나 빼기.
- ~~⏳ Q2(휴대폰 수신) = 아직 미확정~~ → 아래 14:03 추가 시험으로 해결 — 12:16 은 요청 성공·도착 미확인 · 13:31 은 미발송. 「2회 연속 미수신」 아님 → 재설계 조건 아님. **👤 자리비움 수신 시험 1회를 O4 착수 전 조건**으로 둔다.
- ✅ auto 권한: 곁창(다른 창이 연 차례)에서 만든 예약은 기본 모드로 저장됨을 확인 → O5 는 👤 직접 입력 차례에서 생성(계획 그대로).
- ⓔ 따라잡기 RC = 꺼짐 1회(12-19) · 정시 실행 3회 = 켜짐 → 4절 「따라잡기 = undeliverable → 다음 보험 재발송」 유지.
- ⓕ Duet 지연 = 측정 불가(👤 휴대폰 앱에서만) → O6 에서 잼.
- ✅ **Q2 = 받음**(12-20 14:03 · 👤 PC 잠금 중 예약 창 푸시 → 휴대폰 수신 · 👤 「받음」) — 경보 경로 유지 · 재설계 불필요.
- ✅ auto 권한(👤 직접 친 차례 생성) = 저장됨 · 실행 창 auto 로 승인 없이 끝까지 감 → O5 방식 실증.
- **다음 단위**: O1·O2·E0·E1·E2 동시 착수 가능 · O4 이후도 휴대폰 조건 충족(계획 순서대로).

## O1 결과 — needs-human 읽기 계약 + 검사기 (12-20 · 갈래 auto/2026-12-20-orch-o1)
- 산출물: `orchestrator/scripts/needs-human-lib.mjs`(LLM 0 · 의존성 0 · 읽기 전용 · `readNeedsHuman(path,{now,prev,project})` · `snapshotNeedsHuman(결과)` — 반환 모양은 파일 머리 주석) · 시험 `needs-human-lib.test.mjs` 25건 녹색(`node --test` · Node 24 실행 · Node 20 실행은 안 함 — 20 이후 문법 미사용).
- **계약 원문 대조**: `origin/auto/2026-12-20-nonstop-floor` 는 원격에 **아직 없음**(12-20 fetch 확인) → 같은 저장소 로컬 갈래의 작업 폴더(`.claude/worktrees/2026-12-20-nonstop-floor-2be613`, 커밋 전 변경)를 읽기만 해서 대조. `batch-24-multiAG/ops/README.md` 「사람 필요 표시 파일 계약」 · `runner-rules.mjs` `needsHumanFile()` · `watchdog.mjs` 쓰기부 = DECISIONS 회신과 **일치**(머리 4칸 · 항목 8칸 · id = project:kind:since · 매 회차 통째 쓰기 · 지우지 않음). 실제 `needsHumanFile()` 출력 3종(경보 · 되살리기 실패 · 정상)을 검사기로 읽어 모두 계약대로 판정(active·active·empty · 위반 0).
- 대조에서 더 본 것: 감시자가 예약 상태를 못 읽는 회차(watchdog.mjs 「판정 보류」)와 리허설(DRY)도 파일을 안 써 `writtenAt` 이 멈춤 → 차이 1 과 같은 길(unchanged → 90분 뒤 stale)로 잡힘 · 계약은 「모르는 kind 도 ask 를 그대로 알림」이라 검사기는 kind 를 제한하지 않음 · severity 는 계약에 `high` 만 있어 검사기는 `low/medium/high/critical` 밖이면 형식 위반(조용히 묻지 않음).
- 판정 규칙(🔵 · 되돌리는 법 = 이 파일 수정): 비교 기준 = **마지막으로 믿을 만했던 관측**(형식 정상 ∧ writtenAt 이 기준보다 새것) · 읽기 오류·시각 역행·같은 시각 다른 항목 회차는 기준을 안 바꿈 · 읽기 오류 회차에서 처음 본 항목은 다음 정상 회차에 다시 「새 항목」(재알림 막기는 O4 상한 몫) · 파일 소실은 이후 회차에도 `vanished` 유지 · 다른 파일의 기준을 넘기면 비교 거부 · `writtenAt` 10분 넘게 미래 = 형식 위반.
- **sol 6.2 교차 검토 1회**: 판정 「수정 후 채택」 · 지적 6건(high 3: 객체 값에서 검사기 예외 · 읽기 오류 회차의 부분 목록이 기준을 덮음 · 시각 역행 연속 시 옛 파일로 해결 판정 / medium 3: 연속 소실 때 vanished 사라짐 · 다른 파일 기준 비교 · 없는 날짜·잘못된 now) → **6건 전부 반영 + 각각 회귀 시험** · 재검토는 안 함(토큰 규칙 · 묶음당 sol 1회). 약 1.6만 토큰. 첫 실행은 codex 가 입력 통로를 기다려 10분 멈춤 → `< /dev/null` 로 재실행(다음 창 참고).

## O2 결과 — 상태 수집 스크립트 `orch-scan.mjs` (12-20 · 갈래 auto/2026-12-20-orch-o2)
- **만든 것**: `orchestrator/projects.json`(세 프로젝트 clone↔state 짝 · 원격 저장소 · 반영 방식 명시 · 환경변수 무시) + `orchestrator/scripts/orch-scan.mjs`(LLM 0 · 파일 쓰기 0 · 결과 JSON 표준 출력 1건 · git 은 log/show/rev-list/rev-parse/ls-remote/merge-base/cat-file/config 만) + `orch-scan.test.mjs`(가짜 상태 폴더 8종 · 시험 17개 전부 통과).
- **수집 항목**: 감시자 판정(같은 회차 진단·판정 짝 · 판정 줄 90분 = 감시자 멈춤) ↔ 현황판(dev-status) 참고 지표 분리 · 날짜별 done 차이 · 종류별 손 넘김(틈 적용 feed/engine/ledger/unblock/other · 러너일감 요청서 · 깃러너 손 기록) · 편성 관측(E0 `human-gates.log.jsonl` 의 `rehearsal:false ∧ validation:ok ∧ keylessErrors===0 ∧ batches 숫자` 줄만 — E0 형식 메모와 대조 · 미래 시각·runId 중복 제외 · 스냅샷은 runId 가 유효 일지에 있을 때만 판정용) · needs-human · 깃러너 대기열 · 러너일감 대기열(일반·orch·rejected·frozen) · 회고 대기(엔진 `epicsDueForRetro`·`retroConfig` 그대로 import) · 반영 상태(운영선/main-merge/깃러너 창) · 경보 경로. 자료 부족은 0 이 아니라 `{unknown:true, why}` 로 내고 `unknowns` 목록에 모은다.
- **실제 1회 실행(12-20 15시대 · 현황판 포함 약 5분 · `--no-devstatus` 약 46초)** — research-inside D 재현:

| 항목 | Baroos | BarosOne | BarosBid | D 와 |
|---|---|---|---|---|
| 날짜별 done 차이 12-13~20 | 2,10,11,11,4,0,2,0 (평균 5.7) | 4,3,1,2,4,2,0,0 (2.3) | 1,0,0,2,4,0,0,0 (1.0) | 일치 |
| 남은 스토리 | 38 (review 6·진행 4·backlog 28) | 37 | ready 60·backlog 9·진행 9·review 4 | 일치 |
| 회고 대기 | 0 | 11 (1,3,4,7,8,9,13,14,15,16,19) | 0 | 일치 |
| 틈 적용 7일 | 20 | 13 | 21 | BarosOne·BarosBid 일치 · Baroos 는 D 32 — 엔진 장부 자동 커밋을 빼고 센 기준 차이(포함 시 36) |
| 러너일감 요청서 7일 | 3 | 6 | 4 | D(12-10 이후) 와 기간 차이 |
| 반영 | 원격 main = 깃러너 기록 커밋(부모 = 배포 c5d449277) · 대기열 0 | 러너 끝이 main 보다 11커밋 앞 · main-merge 마지막 성공 12-18 19:54 이후 실패 23회 | 러너 끝이 main 보다 270커밋 앞 · 깃러너 대기 0 | 일치 |
| 감시자 판정 | ok | ok (현황판은 stale 103분 — 구분 예시) | ok | — |
| needs-human · 편성 관측 · 경보 경로 | 모름(생산자 미설치 · E0 기록 전 · O4 전) | 같음 | 같음 | 예상대로 |

- **sol 6.2 검토 1회**(gpt-6.2-sol · 바뀐 파일 경로만) = 「수정 후 채택」 · 지적 17건(high 7 · medium 9 · low 1) — **전부 반영**: 자식 프로세스 환경 허용 목록 + git 자동 쓰기 끄기(GIT_OPTIONAL_LOCKS=0 · fsmonitor·untrackedCache·gc·maintenance·trace2 끔 · 부분 클론 자동 가져오기 금지) · 짝 검증 필수 칸/origin 정확 대조/`--show-toplevel`/release 경로가 상태 폴더 안 · 비밀 이름·폴더 확장(.netrc·id_*·keys.json·.ssh 등) + 짝 통과 폴더 밖(링크 포함) 읽기 거부 · 현황판 stateDir 대조 · 편성 미래/24시간/그날 마지막 관측/스냅샷 runId · 못 읽는 대기열 = 모름 · 회고 꺼짐·장부 이상·스토리 0 · 일지를 기간 전부 덮을 때까지 읽기 · SHA 40개씩 묶음 · 빈 과거 상태표 = 모름 · 윗경계 · 틈 일지 전부 필수 · 감시자 회차 짝 · BarosBid `running` 조회 · 시험 보강(새 프로세스 + AUTO_* 미리 넣기 · 현황판 성공 단언 · 리허설 스냅샷 · 읽기 뿌리 밖) · `--now`/`--days` 검사(잘못이면 코드 2).
- **남긴 것(잔여)**: 「파일을 실제로 열었는지」 운영체제 추적 시험은 범위 밖(이름·뿌리 검사 + 결과에 미끼 없음으로 대신) · git 자격 증명 도우미 동작은 `credential.interactive=never`·프롬프트 끔까지만 · BarosBid 깃러너엔 `running` 폴더가 아직 없어 「모름」으로 나옴(폴더가 생기면 자동으로 셈).
- **합칠 자리**: needs-human 읽기는 `readNeedsHumanLocal()` 한 함수 뒤(주석 「O1 합칠 때 바꿀 자리」) — O1 의 `needs-human-lib.mjs` 가 들어오면 `readNeedsHuman(path,{now,prev,project})` 호출로 바꾼다. E0 기록 칸 이름(`runId·rehearsal·validation·keylessErrors·picked…`)은 E0 작업 판과 맞춤.
- **운용 메모**: 원격 main 조회(ls-remote)는 동시에 부르면 빈 결과가 나와 한 곳씩 차례로 + 2회 재시도 · 현황판은 프로젝트당 약 1분 반이라 O3/O4 의 경보 판정엔 `--no-devstatus` 권장(현황판 지표는 보고용).

## E0 편성 관측 기록 — 결과 (12-20 · 갈래 `auto/2026-12-20-orch-e0` · 위험 4)
- **바뀐 함수** (`batch-24-multiAG/engine/run-night.mjs`):
  - `writeHumanGates()` — 기록마다 `runId`(편성마다 UUID) · `rehearsal`(`--dry-run`) · `at` · `validation`(`ok`/`fail`/`missing`) · `validationErrors` · `keylessErrors` · `batches`(**실행 대기열 파일을 다시 읽어 센 수** · 꺼진 배치 제외 · `--only` 거르기는 반영 안 함 · 못 읽으면 null)를 쓰고, 같은 객체를 추가 전용 `<상태>/human-gates.log.jsonl` 에 한 줄씩 덧붙인다. 두 기록은 서로 독립(어느 쪽이 실패해도 경고 한 줄 · 편성 계속). 편성 0건 라운드도 `selectQueue()` 가 null 을 돌려주기 **전에** 남는다(종전에도 호출 위치가 반환 앞 — 실제 경로 시험으로 고정).
  - `applyOrchestrator()` 의 `adopt` — **sol 지적(high) 반영**: 지휘 채택본을 따로 만들어 **원자적 교체(`writeFileAtomic` · 잠김 오류 5회 재시도)가 성공한 뒤에만** 메모리 큐에 반영. 종전 결함 = 메모리를 먼저 바꾸고 파일 쓰기에 실패하면 「규칙 큐로 계속」이라 해 놓고 메모리(지휘안)·파일(규칙 큐)이 어긋남 → 빈 지휘안이면 0건 종료 · 쓰기 도중 끊기면 잘린 큐 파일로 실행 불가. 실패 경로만 바뀌고(로그 문구대로 규칙 큐로 계속) 성공 경로·파일 형식(들여쓰기 2칸 + 끝 줄바꿈)은 같다.
- **기록 형식**: 한 줄 = human-gates.json 과 같은 객체(압축 JSON · 실측 약 11KB). 줄 구분을 **앞에** 붙여 씀(앞 회차가 줄 중간에서 끊겨도 조각이 다음 줄과 안 붙음 · 파일 끝에 줄바꿈 없음 · 읽는 쪽은 빈 줄·깨진 줄 건너뜀). 10MB 넘으면 다음 쓰기 직전 `human-gates.log.1.jsonl` 로 한 세대만 넘김(편성 1회 = 1줄이라 보존 기간은 하루 편성 횟수에 따라 다름 · 예: 하루 50회면 약 18일 · 넘기기 실패는 경고 후 그대로 덧붙임).
- **유효 관측** = `rehearsal:false` ∧ `validation:"ok"` ∧ `keylessErrors:0` ∧ `batches` 가 숫자(PLAN 12절 N7 + 대기열을 못 읽은 기록 제외 · sol 지적 medium). 반영 전 기록(새 칸 없음)은 「모름」. 수동 큐(`night-queue.json`) 라운드는 편성기를 안 거쳐 기록 없음(종전과 같음).
- **시험**: 새 `human-gates-log.test.mjs` 13건(정상 · 꺼진 배치 제외 · 리허설 · 편성 0 · 검증 실패 · 기록 쓰기 실패 3종 · 반쪽 큐 · 끊긴 줄 · 크기 넘김 · 넘기기 실패 · 실제 `selectQueue` 경로 3건 = 정상 0건 / **r5 「채택 기록 실패 때 기록 batches = 실행 대기열」** / 채택 성공) + 기존 `downsync-continue.test.mjs` vm 재료 보강. 엔진 시험 전체 = 파일별 실행에서 이번 변경 전에도 실패하던 7파일(autofinish-e2e · autofinish · decisions · diagnose · e2e-parallel · runtime-pin · worktree-refresh — 실물 저장소·환경 의존·시간 초과)만 같은 모양으로 실패, 나머지 녹색.
- **교차 검토**: sol 6.2 1회 — high 1(위 adopt) · medium 4(잘린 큐가 유효 관측으로 남음 · 크기 상한/넘기기 실패 무경고 · 끊긴 줄 뒤 다음 줄 손실 · 시험이 실제 경로를 안 봄) 전부 반영. 이어 👤 지시로 **B계정 fable 5.2(노력 high) 최종 검토 1회** — high 0 · 요구 4개 충족 확인 · medium 1(채택본 쓰기 재시도 없음 → `writeFileAtomic`) · low 4(꺼진 배치 셈 · 시험 가짜 오류에 ENOENT · 안 쓰는 인자 · 보존 기간 설명) 전부 반영. **고속 모드는 안 켜짐**(명령줄에 옵션 없음 · `--settings` 의 `fastMode:true` 를 넘겼으나 결과 정보 `speed:"standard"`).
- **읽는 쪽(O2·O7) 주의(fable 메모 · 결함 아님)**: ⓐ 기록이 안 남는 라운드 = 수동 큐 · 편성기 실패(슬롯 중단) · 하향 동기 충돌 휴면 · `applyOrchestrator` 안 예외 ⓑ guarded 모드에서는 빈 지휘안도 검증을 통과하므로 `batches:0` ∧ `picked>0` 줄이 나올 수 있음 → 「편성 소진」 판정은 PLAN 대로 `picked==0` 으로 볼 것(이번 변경 전부터 있던 동작).
- **겹침**: 병행 수리 갈래 `auto/2026-12-20-nonstop-floor` 는 아직 원격에 없고(12-20 확인), 그 작업 폴더의 미저장 변경도 `run-night.mjs` 를 건드리지 않음 → 겹침 없음.
- **러너 반영 필요 = 러너 창 gap-apply**(이 창은 설치본 안 건드림 · 불변식 9). 반영 전까지 O2·O7 은 새 칸을 못 본다.
- **설치본 반영 순서(👤 12-20 「따로 진행」 · 바닥 수리 창 전달)**: E0 는 바닥 수리(`042bd00` · 12-20 16:26 origin/main·설치본 반영)와 **따로** 넣는다 — 세 러너 모두 `node ~/.claude/skills/batch-24-multiAG/ops/engine-sync-check.mjs --runner <러너 폴더>` 가 0(또는 3)이 된 뒤에만 설치본 갱신·러너 교체 요청. main 반영 땐 `042bd00` 위로 다시 얹는다(E0 는 run-night.mjs·시험만이라 바닥 수리 파일과 안 겹침).

## E1 결과 — 깃러너 단계 기록·감지·보고 (12-20 · 갈래 auto/2026-12-20-orch-e1 · 위험 7 · 노력 high)
- ✅ **만든 것**(정본 = `git-runner/scripts/`): 잠금 = OS 배타 파일 핸들 보조(`gitrunner-lock.ps1` · 주인 bash + 자식 작업 묶음이 끝날 때까지 · 보조만 죽어도 주인 기록으로 배제) · 단계 기록 `running/<id>.phase.json`(mode real/pre/dry · 각 단계 직전) · 부작용 표식 `running/<id>.side-effect` + 원장 `side-effect-ledger.jsonl` · 잠금 직후 고아 판정(queue/quarantine/held) · held `E_FETCH` 1회 재투입(원장 먼저 · `retrying/` 확인 칸 · 연습 기동은 둘 다 끔) · 집기 전 부작용 이력 검사(`E_SIDE_EFFECT_HISTORY` · 손 재시도 = `sideEffectAck`) · 결과·STATUS 에 H·LH 전체 번호·기록 푸시 여부·LH 부모·바꾼 파일 · 반영 증거 판정 `node gitrunner-state.mjs evidence`(match / undetermined / in-progress / unknown).
- 🔵 **추천안으로 정한 것**(되돌리는 법 = 해당 줄 되돌리기): ① 옛 판 `lock/` 폴더는 새 판이 만들지도 지우지도 않고, 있으면 물러남(astra #4 · 바꿔치기 절차로 없앰) ② 잠금 상한 30분 뒤엔 해제가 아니라 남은 자식 전부 종료 후 해제(astra #3) ③ 부작용 이력 있는 id 의 손 재시도는 원장 시각을 그대로 적는 `sideEffectAck` 칸(astra #1 · sol #1 의 「손 재시도는 막지 않음」을 명시 확인으로 바꿈) ④ 결과 파일 쓰기 실패면 성공 줄 없이 running/ 에 남겨 다음 회차 고아 판정에 맡김.
- **검사**: 단위 `gitrunner-state.test.mjs` 21 · 기존 `gitrunner-lib.test.mjs` 18(회귀 없음) · 통합 `gitrunner-e1.itest.mjs`(진짜 gitrunner.sh 를 임시 폴더·가짜 도구·임시 bare origin 으로 · 강제 종료 지점별 · 잠금 상한 시험 포함) 21 — 전부 녹색(astra 반영 뒤 재실행).
- **교차 검토**: sol(gpt-6.2-sol) 1회 high 4·medium 3 → 전부 반영(`05-review-e1-sol.md`) · astra(gpt-6.3-astra) 1회 high 4·medium 2 → 전부 반영(`05-review-e1-astra.md`) · 열린 high 0(E1 창 판단 · astra 재검토는 지시대로 다시 돌리지 않음).
- ⏳ **설치 반영 = 깃러너 창 절차**(이 창 몫 아님): 예약 `BaroOS-gitrunner` 끄기 → 돌던 실행 끝·옛 `lock/` 폴더 없음 확인 → `scripts/*`(시험 파일 제외 · 새 파일 `gitrunner-lock.ps1`·`gitrunner-state.mjs` 포함)와 `references/REQUEST-FORM.md` 를 `~/.baroos-auto/gitrunner/` 에 바꿔치기 → 켜기. 반영 뒤 깃러너 창이 알아 둘 것: 부작용 뒤 멈춘 요청을 다시 넣을 땐 멈춤 줄의 원장 시각을 `sideEffectAck` 로 적어야 진행 · 새 칸(`quarantine/` · `recovered/` · `retried/` · `retrying/`)과 `held/<id>.phase`·`.side-effect`·`.retry` 딸린 파일.

## E2 러너일감 요청서 v2 결과 (12-20 · 갈래 auto/2026-12-20-orch-e2 · 커밋 8dd44f3 → 766d5ce → 1da2a9b)
- **만든 것**: 받는 쪽 검사기 `runner-feed/scripts/request-lib.mjs`(validate · dispose(v1 처분·변환) · plan(등재 계획) · 아무 파일도 안 씀) + 생성기 `feed-scan.mjs` v2 전환(40자리 기준 커밋 판 후보 · 지금 판 사람 게이트 대조 N10 · 회고 조치 재검사 조건 `recheck{doc,epic,actionNo,owner,fingerprint}` · 이미 낸 요청서의 원장 줄 표시) · `REQUEST-FORM.md` v2 전면 · `SKILL.md` v0.2. 시험 61/61(엔진 편성기 `plan()` 을 full/guarded × 선행 in-progress/review/done 으로 실제 실행해 doneGate·dependsOn 확인 포함).
- **실제 대기열 4건 처분(읽기만 · 옮기지 않음)**:

| 파일 | 처분 | 까닭 |
|---|---|---|
| Baroos `queue/20261218-1330-feed.json`(v1 · 스토리 9 · 질문 1) | 보류 → held/ | 기준이 `508ae127…(+working-tree)` — 작업 트리가 섞임. 다시 내면 [0][1][4] 등재 · [2][3][5]~[8] 선행 done 대기 |
| BarosOne `queue/20261219-answers-feed.json`(v1 · 스토리 3 · 답 9) | v1 변환 후 받음 | 짧은 커밋 b73b32d9 → 40자리 확인 · createdAt→파일 시각 · holdUntilDone→doneGate · ⏸ 제거. 지금 상태표 기준 [0] 21-1·22-7 done 대기 · [1][2] 에픽 지정 필요(need-key) |
| BarosOne `queue/20261220-1128-answers-feed.json`(v1 · 스토리 1 · 답 9) | v1 변환 후 받음 | 274e2da1 → 40자리 · 원장 줄 없는 스토리 → 답 a4 근거(answerRef · 러너 창 손 반영) · need-key |
| BarosBid `20261220-1110-feed-answers.json`(답 10 · 작업 중 러너 창이 done/ 으로 옮김) | 보류 | basis 칸 없음(form→schema · requester 없음 · project 소문자) |

- **교차 검토**: sol 6.2 = high 6 · medium 10 · low 1 → 전부 반영(766d5ce). astra 6.3 = high 8 · medium 10 · low 2 → 전부 반영(1da2a9b) · **열린 high 0**.
- 🔵 결정(추천안으로 진행 · 되돌리는 법 = 해당 줄 코드 되돌림):
  - v1 `holdUntilDone` → `doneGate`(보수적 — 「done 뒤」 뜻 유지). 타입이 틀리면 조건을 잃지 않게 보류.
  - 생성기는 출처 스토리를 기준 판에 done 이어도 **늘 doneGate 에 남긴다** — 받는 쪽이 지금 상태표로 정확한 done 을 다시 본다(done-pending·짧은 키 중복·되돌림 대비).
  - 사람 몫 출처 후보는 빼지 않고 `waitsOnHuman` ⚠ 표시(글자 규칙이 넓어 놓치지 않게 · 묶는 창이 정함).
  - `reference` 안쪽은 모양을 강제하지 않고 승인 칸(경로·배열·결합문자 변형 포함)·크기만 검사.
  - 총괄(queue-orch/) 요청은 answers·retro 금지 · 출처는 폴더(대소문자 무시)로만.
  - 멱등 꼬리표 `러너일감 <id>#<순번>:<지문8>`(스토리 칸 전체 + 이어진 답) · 다르면 conflict.
  - `plan` 은 `--project`·`--epics` 필수 · 회고 재검사는 doc·열린 조치·처리 이력 모두 필요.
- **E4·러너 창이 알 것**: 넘김 메모 = 공유 메모 폴더 `E2-request-v2.md`. 러너 창(뒤에 E3)이 할 일 — BarosOne 옛 `queue/done/` → `done/` 이동 · Baroos 1218 요청은 러너일감이 40자리 기준으로 다시 냄 · 등재는 `plan` 출력(상태표 줄 + epics 절)을 그대로 붙인다.

## O3·O4·O6 결과 — 총괄 스킬 · 경보 길 · Duet 안내 (12-21 · 갈래 auto/2026-12-21-orch-o3 · 위험 7 · 노력 high)
- **만든 것**: `orchestrator/` — SKILL.md(매일 흐름 ①~⑤) · scripts `orch-report.mjs`(보고 · 쓰기 0) · `orch-record.mjs`(기록) · `alert-lib.mjs`(경보 길 · 잠금·세대·발송 시도 토큰·보험 회차·ack) · `alert-wait.sh`(창 대기 루프 110분) · references `alert-path.md`(정본) · `insurance-prompt.md`(haiku 2시간 보험) · `duet-setup.md`(O6 · 6시간 세션 감시) · `report-format.md` · `completion-stages.md`. O4 는 갈래 auto/2026-12-21-orch-o4(d2b4c23→5b71028)에서 만들어 274a532 로 합침.
- **시험**: 87 → 130(합침) → 148 → **152/152**(5424705). 실제 세 러너 상태를 읽기 전용으로 수집·보고해 휴대폰 한 화면(15줄) 출력 확인 — 첫 보고에서 BarosOne main 반영 32회 연속 실패 · Baroos needs-human 없음(chain5 전 감시자 미설치)을 잡음.
- **교차 검토**: 1차 sol 6.2+astra 6.3(O3·O4 각각) → 95e7f88·5b71028 · 2차 sol+astra(합친 판 · 열린 high 9·10) → 316ea28 · 3차 sol(열린 high 6·medium 1 · 「시범 보류」) → 5424705 · 4차 sol(열린 high 4) → 7a6cd23(미ack 사건 줄 나이 무관 보존 · 하드링크·심볼릭 기록 복구 거부 · 늘 「인계 가능 후보」) · 5차 sol 좁은 확인 = 4차 3건 중 2건 닫힘·1건 일부 · 열린 high 2 → 아래 받아들인 위험으로 정리하고 검토 종료(지휘 창 판단: 0단계 = 읽기·보고·본인 휴대폰 푸시를 실제로 막지 않고, 검토 5회째에 지적이 드문 경계 조건으로 좁아짐) · 시험 154/154.
- 🔵 지휘 창 결정(되돌리는 법 = 해당 커밋 되돌림):
  - O4 1차 작업자가 넣은 「설정 실패 시 이상 사건 1건 푸시」는 PLAN 4절 범위 밖 → 뺌(설정 실패 = 쓰기·발송 0 · 보고·보험 끝줄로 표시).
  - 경보 기록(alerts.log) 손상 방침 = 「조용히 멈추느니 한 번 더 보내기」: 깨진 줄·8MB 초과면 원본 격리(`alerts.log.quarantine-<시각>`) + 최근 7일 발송·ack·takeover 만 새 기록으로 옮기고 계속 · 복구 뒤 24시간 첫 발송에 「경보 기록 복구됨 — 중복 알림 가능」 1회. 옮기기 실패만 저하(코드 6). (3차 sol: 2차 수리의 「깨진 줄이면 전면 발송 보류」가 경보를 무기한 침묵시킴)
  - 「인계 가능」은 수집 5분 이내일 때만 · 오래면 「후보 — 다시 수집」(보고기는 쓰기 0·자식 프로세스 금지라 직전 재확인 대신).
  - 인계 = 인계 기록 먼저 → 세대 파일 · 쓰는 명령 첫머리에서 대조 복구 · status 는 고치지 않고 `loop.unsynced`.
  - 종료 코드 8 신설(잠금 10초 초과 · 1분 뒤 재기동) · 4 = 중복 기동·발송권 없음.
- **받아들인 위험**: 경로 확인-쓰기 틈 · send-check-실제 푸시 몇 초 틈 · 파일 잠금 재확인-쓰기 틈 · ±5분 라운드 대조(PLAN 11절 R3-3 폐기) · 격리 파일 개수 상한 없음 · 64MB 넘는 기록은 끝부분만 복구 · 복구 실패 시 Duet 침묵(복구 실패 = 파일 쓰기 실패 · 보고·보험 끝줄 표시) · 격리 rename 과 새 기록 놓기 사이 프로세스 사망 시 빈 이력(중복 알림 가능 · 원본은 격리 파일) · 미ack 이력만으로 8MB 초과면 복구 거부 · (5차) 미ack 이력 4~8MB 경계에서 최근 24시간 ack 완료 발송이 빠져 하루 상한이 다시 열릴 수 있음(미ack 수천 건이 쌓여야 생김) · (5차) 「인계 가능 후보」 재수집도 예약 현재 상태는 감시자 진단 값으로만 봄 — last-check 는 👤 에게 묻는 질문이고 last-check 1단계가 완료 증거를 다시 확인하므로 잘못 권해도 실행되지 않음(O5·O7 에서 예약 직접 조회 검토).
- **O5 몫으로 넘김**: 예약 2개 등록(👤 앱 입력) · 백그라운드 루프 2시간 상한 실측 · 주 1회 모드 보험 집계(N9) · 단일 인계 커밋·기록 최댓값 병합·인계 직전 정지 상태 재확인(sol 2차 일부 · 지시 범위 밖).

## E6 결과 — BarosOne 편성 중 하루 1회 틈 회고 (12-21 · main d684e48 · 👤 승인)
- 갈래 auto/2026-12-21-orch-e6: b5bba7f(1차) → fa8d255(1차 반영: 원자 쓰기 · 손상 시 회고만 건너뜀 · spawnWithDeadline · git 기한 120초 · touchLock 심박 · 스킬 확인은 daily 켠 프로젝트만 · 준비 실패는 몫 소모 X) → a94affd(2차: diff 실패 = `diff-failed` · 기록 파일은 ENOENT 만 빈 기록 + 형식 검증). 회고 시험 46/46 · 합친 판 관련 시험 95/95 · 엔진 전체 875건 중 실패 5 모두 main 기준선(851건 · 실패 6)에 있는 것.
- `retro.daily` 기본 꺼짐 → Baroos·BarosBid 회고 시점 불변. 실제 ~/.baroos-auto/epic-retro.json 새 검사 통과.
- 설치: 공용 설치본 12-21 10:46 d684e48(Baroos 러너 창 · 백업 ~/.claude/skills.bak-2026-12-21-d684e48/) · Baroos chain5 동승 · BarosOne 3단계(`E6-runner-install.md`) 회신 대기.
- 후속(범위 밖): Windows 에서 git-guard `localGitFingerprintFor` 기한 미보장(공용 모듈) · 하향 동기 보류 뒤 회고 · 자정 START_DATE 재확인 · 기본값 유휴 회고 시도 계산 변화(medium).

## 12-21 운영 기록 (총괄 창 경유)
- 편성기 선행 파서 수리(plan-dag·plan-queue) → 👤 승인 → main 2c34712 → 세 러너 설치 요청.
- BarosOne main 반영 32회 실패 = PC 부하 시간 초과(코드 결함 아님 · BarosOne 창 진단) → 👤 「BarosOne 검사 재실행 허용」(실패 파일만 1회 재실행 · 재실패면 올리지 않음 · 기록).
- 👤 「멈춤 방지 규칙 넣어」 → 전역 CLAUDE.md G§10 「codex exec 는 항상 < /dev/null」.

## O5 결과 — 설치 · 예약 2개 문안 · 주 1회 모드(mode.json · 보험 집계) · 넘어온 4건 (12-21 · 갈래 auto/2026-12-21-orch-o5 · 위험 7 · **초안 — 지휘 창이 확정**)
- **만든 것**(`orchestrator/`):
  - `scripts/install-orch.mjs` — 스킬 설치 「바꿔치기」. 대상 `~/.claude/skills/orchestrator` 고정 · 기본 미리 보기(쓰기 0) · `--apply`: 미커밋 원본 거부 → 경보 루프 도는 중 거부(`~/.orchestrator/loop.json` 심박 5분 이내 ∧ `loop.run`) → 대상 옆 `.orchestrator.new-<시각>` 에 복사 → 목록·크기·지문 대조 + `.sh` LF + `.mjs` `node --check` + 시험 아닌 `.mjs` 가져오기 확인 → `INSTALLED.json {schema, commit, at, from}` → 옛 판을 스킬 폴더 밖 `~/.claude/skills.bak-<날짜>-orchestrator-<커밋>/orchestrator` 로 이름 바꾸기 → 새 판을 대상 이름으로 · 도중 실패면 되돌림(코드 4) · `--rollback <백업> [--apply]`.
  - `references/schedules.md` — 예약 2개 값 표 · 「총괄 매일 보고」 자족 지시문 · 👤 등록 절차 ①~⑥(직접 붙여 넣을 한 덩어리 · auto 저장 확인 · 「지금 실행」 · 도구 승인 목록 확인 · 첫 3일 · 되돌리는 법) · 보고 주기 바꾸기 · 👤 확인 3건(휴대폰 수신 2 · Duet) · 설치. `insurance-prompt.md` = 확정본(제목의 「초안」 제거 + 5번 집계 단계 + 부를 수 있는 명령·금지 목록 맞춤).
  - `scripts/orch-mode.mjs` — `mode.json {schema:"orch-mode/1", report, alert, changedAt, by}` 보기·바꾸기(👤 터미널 전용 · 경로 고정). `show` · `set weekly`(= `p6Tally` 「전환 조건 충족」일 때만 · 아니면 까닭과 함께 거부) · `set daily`(언제나) · 출력 끝에 앱 예약 주기 안내. 읽는 쪽 `alert-lib readMode` 는 `schema` 가 다르면 매일 모드로 읽게 맞춤.
  - `scripts/orch-tally.mjs` — 주 1회 모드 보험 집계(N9). 보험이 부르는 명령 **1개**(인수 없음) · 원격 조회·현황판·예약 조회를 끄고 수집(네트워크 0) · `orch-record recordTally` 로 그날 기록 파일 하나만(보고 창 칸 보존 · 깨진 파일이면 거부) · 실패면 `line` = 「집계 기록 실패 — <사유>」.
  - `orch-scan.mjs` — 러너 예약 직접 조회(`schtasks /query /tn <이름> /fo csv /v` · 읽기 전용 · 15초 기한) → 프로젝트마다 `schedule.runner {task, enabled, running, status, nextRun, lastRun, lastResult}`. `projects.json` 에 `tasks.runner`·`tasks.watchdog`.
- **시험**: 154 → **185/185**(+31 = 예약 조회 1 · 보고 판정 1 · 기록 병합 1 · 보험 집계 병합 1 · `orch-mode.test.mjs` 11 · `orch-tally.test.mjs` 7 · `install-orch.test.mjs` 9). 전부 임시 폴더(가짜 홈·가짜 저장소) — 진짜 `schtasks`·진짜 `~/.orchestrator`·스킬 폴더·러너 폴더는 시험에서 건드리지 않는다.
- **실제 PC 확인(읽기 전용 · 12-21 13시)**: 설치 미리 보기(대상 없음 = 첫 설치 · 미커밋이라 거부 표시) · `orch-scan --no-devstatus --no-network` 로 세 러너 예약 직접 조회 = **셋 다 「사용 안 함 + 실행 중」**(틈 적용 `waiting` — 틈 적용이 예약을 잠깐 끈 채 도는 회차가 끝나기를 기다리는 중) · 수집 → 보고 한 바퀴 정상 · `orch-mode show`·`orch-tally`(매일 모드라 「건너뜀」 · 쓰기 0) · 설치 자리 모양의 임시 폴더에서 실제 스크립트 전부 문법·가져오기 통과(이웃 `batch-24-multiAG` 가 없으면 2건 실패 = 의도대로).
- **넘어온 4건 결론**:
  - ⓐ 단일 인계 커밋 = **이미 닫힘(코드 변경 없음)** — 인계는 「기록 줄 먼저(`alert-lib.mjs:616`) → 세대 파일(617)」이고 쓰는 명령 첫머리 `prepare`(581)·`syncLoop`(513)가 둘을 맞춘다. 「기록 줄만 쓰고 끊김 → 다음 호출이 복구」 시험이 이미 있다(`alert-lib.test.mjs:1363` ①②).
  - ⓑ 기록 최댓값 병합 = **고침** — 말 건 횟수(누적값)는 큰 쪽 유지, 푸시 수·결정 대기(하루 전체를 다시 센 값)는 준 값이 있으면 최신값으로 덮음 · 안 준 값(모름)은 앞 값 유지(`orch-record.mjs:177`). 시험 `orch-record.test.mjs:367`.
  - ⓒ 인계 직전 정지 상태 재확인 = **이미 반영(근거만)** — 기록은 기록 시각으로 다시 판정(`orch-record.mjs:272`) · 보고는 보고 시각으로 유효기간 재판정(`orch-report.mjs:319`) + 수집 5분 넘으면 「후보 — 다시 수집」(374) + 창은 묻기 직전 재수집(SKILL 3절 ④). 시험 `orch-record.test.mjs:349` · `orch-report.test.mjs:622`·`698`. 여기에 ⓓ 가 「재수집 때 예약을 직접 읽기」를 더했다.
  - ⓓ 재수집 때 예약 직접 조회 = **고침**(5차 sol high) — `orch-scan.mjs:270~340`(조회·판독) · `orch-report.mjs:228~236`(입장 조건 ③ = lock 없음 ∧ 최신 감시자 진단 Disabled ∧ **직접 조회 「사용 안 함」·실행 중 아님** ∧ 틈 적용 대기 없음). 예약이 켜져 있거나 실행 중이면 미충족 · 조회 실패·15초 초과·없는 작업·모르는 낱말·이름 없음은 모름 → 어느 쪽이든 「인계 가능 후보」가 안 나온다. 시험 `orch-scan.test.mjs:425` · `orch-report.test.mjs:780`(가짜 조회 주입 · 쓰기 0 지문 유지).
- 🔵 **작업 창이 정한 것**(되돌리는 법 = 해당 줄 되돌림):
  - 설치 스크립트는 `.mjs`(시험하기 쉬움) · 복사 대상 = git 이 추적하는 파일만 · 「가져오기 확인」 추가(이웃 스킬 `batch-24-multiAG` 가 없으면 설치본이 안 열리는 것을 바꿔치기 전에 잡음) · `--rollback` 도 `--apply` 없이는 미리 보기 · 롤백은 문법 확인까지만(백업 자리에서는 이웃 스킬 경로가 달라 가져오기 확인 불가).
  - 보험 집계는 새 스크립트 `orch-tally.mjs` + `orch-record` 의 좁은 함수(`recordTally`)로 — `orch-record` 의 「자식 프로세스 0·쓰기 한 곳」과 `alert-lib` 의 쓰기 허용 목록을 건드리지 않으려고. 결정 대기 수 = **원격 조회 없이 낸 보고의 👤 차례 총수**(평소 흐름 `--no-devstatus` 와 같은 수 · 현황판·원격이 있어야 나오는 last-check 권유 1건만 빠짐).
  - 보험은 보고 창이 그날 이미 적은 프로젝트 요약·결론은 그대로 두고(보고 창 기록이 없던 날만 `summaryFrom:"insurance"` 로 요약을 새로 씀) 제 칸(`p6` 푸시·결정 대기 · 관측 누적 · `insurance{at,runs,needsHumanActive}`)만 고친다. 주 1회 모드가 아니면 쓰지 않는다.
  - 집계 끝줄에 「매일 복귀 신호(…)」를 붙임(이번 주 실제 정지 푸시 ≥2 · 결정 대기 ≥3 — `p6Tally` 그대로). 푸시는 보내지 않는다.
  - `orch-mode set daily --alert direct`(매일 보고 + 보험 직접 확인) 한 조합을 더 받음 — PLAN 4절 「보고 주기와 경보 운용을 따로」 + alert-path 「알려진 한계 1」(루프 2시간 상한 비용이 크면 쓰는 대안). 빼려면 `--alert` 처리 3줄.
  - `readMode` 를 `schema:"orch-mode/1"` 일 때만 주 1회로 읽게 좁힘(손으로 만든 모양 다른 파일 = 매일 모드).
  - 입장 조건 ③ 에 「틈 적용 대기 없음」을 더함 — 실측에서 틈 적용이 예약을 잠깐 「사용 안 함」으로 두는 것을 확인(도는 회차가 끝나 lock 이 사라진 짧은 틈에 정지로 보일 수 있음). 지시 범위(예약 직접 조회)의 같은 종류 구멍이라 함께 막음.
  - 러너 예약 이름은 러너 설정이 가리키는 이름(`watchdog.runnerTask` 또는 `<project>-auto-slots`)과 같을 때만 조회(다른 프로젝트의 꺼진 예약을 이 러너 것으로 읽지 않게) · 일부러 끈 조회(`--no-schtasks`)는 보고의 「모름」 수에 안 셈.
  - 매일 보고 지시문의 세션 id 는 `get_session self` 를 못 읽으면 `sched-<날짜-시각>` 으로 정해 쓰게 함(인계 주인 id 는 창마다 달라지기만 하면 된다).
- **찾은 예약 작업 이름**(실제 조회로 확인 — 셋 다 있음):

  | 프로젝트 | 러너 예약(`tasks.runner` · 조회함) | 감시자 예약(`tasks.watchdog` · 구분용) | 그 밖(참고 · 설정에 안 넣음) |
  |---|---|---|---|
  | Baroos | `BaroOS-auto-slots` | `BaroOS-watchdog` | `BaroOS-gitrunner`(깃러너) |
  | BarosOne | `baroone-nonstop` | `baroone-watchdog` | — |
  | BarosBid | `barosbid-auto-slots` | `barosbid-watchdog` | `barosbid-gitrunner`(문서에만 — 예약화는 Q4 대기) |

  찾은 길: 작업 창에서 `schtasks /query /fo csv` 를 직접 치는 것은 권한 확인에 막혀, 러너 설정(`auto.config.json` 의 `watchdog.runnerTask`)·상태 폴더의 실행 스크립트·틈 적용 일지에서 이름을 읽고, 완성된 `orch-scan` 의 조회(같은 읽기 전용 명령)로 세 이름이 실제로 있음을 확인했다. 상태 폴더의 `*-nonstop.xml`(Baroos·BarosBid)은 등록 안 된 초안이다.
- **받아들인 위험·남은 것**:
  - 설치 바꿔치기의 두 이름 바꾸기 사이(아주 짧은 틈)에는 대상이 없다 · 그 틈에 프로세스가 죽으면 옛 판은 백업 폴더에 남는다(출력·코드 5 가 위치를 알림).
  - 루프 「도는 중」 판정은 심박 5분 — 루프가 막 죽은 직후 5분은 설치가 거부된다(기다리면 됨) · 매일 보고 창이 루프 없이 스크립트를 돌리는 몇 초 사이의 설치는 막지 않는다(Windows 는 열린 파일이 있으면 이름 바꾸기가 실패 → 되돌림).
  - 예약 조회 출력은 한글·영문 Windows 낱말만 안다(그 밖 언어 = 모름 = 후보 안 나옴 · 안전한 쪽).
  - 주 1회 모드의 평일 `userTurns` 는 모름으로 남는다(보험이 모름) — 주 1회 → 매일 → 다시 주 1회 전환은 매일 모드 기록 7일이 다시 쌓여야 된다.
  - 주 1회 모드의 복귀 신호는 보험 끝줄·월요일 보고에만 보인다(휴대폰 알림 아님 — 실제 정지 푸시 자체는 이미 갔다).
  - 예약 2개 지시문은 실제 예약 창에서 아직 한 번도 돌지 않았다(👤 등록 뒤 「지금 실행」이 첫 실행) · 앱 예약 화면의 「도구 승인 목록」 위치는 화면을 보지 못하고 적었다(못 찾으면 그 창에 물어보는 길을 함께 적음).
- **대기 루프 2시간 상한 실측**: (지휘 창이 채움)
- **👤 몫**: 지휘 창이 main 에 합치고 설치(`install-orch.mjs --apply`)한 뒤 → `references/schedules.md` 「👤 등록 절차」 ①~⑥ + 「👤 확인 3건」.
