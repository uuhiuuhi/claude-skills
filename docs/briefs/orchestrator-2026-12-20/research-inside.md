# research-inside — 총괄 관리자 안쪽 조사 (2026-12-20 · opus 5.5 하위 작업자 · 읽기 전용)

> 기준: claude-skills origin/main 43edf73 · 세 러너 클론 · 세 상태 폴더 · 예약 작업(읽기만). 평가서가 밝힌 것은 「평가서 ③/④」로만 적음. 지휘 창 대조 결과 = `02-verify.md` B절.

## 요약 5줄
1. **세 프로젝트의 main 반영 방식이 모두 다르다.** Baroos = 러너 갈래를 일부러 main 에 안 합침(개발선 · main 보다 4,557커밋 앞섬 · RELEASE-LINES §0 「개발선 → main 은 릴리스 열차로만, 사람 승인」). BarosOne = 예약 `baroone-main-merge` 가 러너 끝을 main 으로(배포 없음 · 12-18 19:54 뒤 23회 연속 검사 실패). BarosBid = 대화 창이 돌리는 깃러너(예약 없음 · 마지막 반영 12-16 · 270커밋 앞섬). → 자동 연결 ①을 세 곳 공통 한 방식으로 만들면 안 된다.
2. **엔진은 러너일감 대기열을 안 읽는다**(편성기는 sprint-status·epics·DECISIONS-INBOX 만). 반영 = 손으로 만든 적용 스크립트 + gap-apply: 7일 Baroos 32 · BarosOne 13 · BarosBid 21 ≈ **하루 9.4건**. 대기열에 안 들어간 요청서 Baroos 1(12-18부터) · BarosOne 2 · BarosBid 1.
3. **회고 자동 실행은 Baroos 에서만 돎**(회고 문서 8). BarosOne 은 회고 대기 에픽 11개 · 한 번도 안 돎(12-14 설치 뒤 편성 0 틈 없음 · 클론에 `bmad-retrospective` 없음). BarosBid 판은 사용법이 다른 새 판.
4. **살아 있음 판정 재료는 세 곳 같은 모양**: `runner.lock`(hb) · `slots.log` 시각 · `watchdog.log` 진단/판정 줄 · `gap-apply.disabled.json` · `human-gates.json` · run-summary 끝줄. `needs-human.json` 은 **아직 어디에도 없다**.
5. **GitHub Actions 는 지금 PC 밖의 눈으로 못 쓴다** — Baroos 워크플로 2개는 최근 60회 성공 0(「결제 실패/지출 한도」로 시작도 못 함) · BarosOne·BarosBid 는 워크플로 0.

## A. 자동 연결 3건
### A1. 러너 done → main 반영 요청
| 항목 | Baroos | BarosOne | BarosBid |
|---|---|---|---|
| 만드는 쪽 | 엔진엔 없음 — 사람 창(지휘·직원요청·견적)이 손으로 | 요청서 없음 — 예약이 러너 끝을 직접 검사 | 러너 지휘 창이 손으로(`~/.barosbid-auto/gitrunner/REQUEST-FORM.md`) |
| 받는 쪽 | 예약 `BaroOS-gitrunner`(**5분마다** · 문서 「1분」은 낡음) → `gitrunner.sh` | `baroone-main-merge` → `~/.baroone-auto/main-merge.sh` | `check-request.sh`·`batch-apply.sh` — 대화 창이 돌림(check-request.sh:5 「예약 작업 없음」) |
| 형식 | `id·requester·branch(auto/)·commit(40)·summary·checks·rollback` + 선택 `base·db{}·ef·crossReview·businessImpact·humanRequested·waitingFollowUp`(gitrunner-lib.mjs:18-28 · REQUEST-FORM.md:15-37) | 없음 | Baroos 형식 + `story·stage(A)·risk·activeObjects·secrets` · crossReview 필수 |
| 대기열 | `~/.baroos-auto/gitrunner/{queue,running,done,held,precheck,dry}`(gitrunner.sh:22) | — | `~/.barosbid-auto/gitrunner/{queue,waiting,done,held}` |
| 지금 손작업 | 12-10~19 완료 56건(하루 약 6) · 러너 지휘 창발은 4건뿐(대부분 운영선 수리) | 0 | 12-10:4 · 12-11:4 · 12-16:1 → 멈춤 |
| 끼울 자리 | `run-night.mjs` `pushBranchOnce()` 1319-1333 · 호출 1734(병렬)·1942(순차) · 매니페스트 `writeBatchManifest` 1336 | 이미 자동(typecheck·lint·test:all · main-merge.sh:32) | 같은 지점 → BarosBid `queue/` |
| 위험 | 개발선 main 자동 반영 = RELEASE-LINES §0 위반 → **자동 생성 대상 아님** | 반영이 쌓임(23회 실패) | 받는 쪽(깃러너)이 대화 창이라 요청서만 자동화해도 반영은 안 됨 |

### A2. 러너일감 요청서 → 러너 대기열 흡수
| 항목 | 내용 |
|---|---|
| 형식 | `schema=runner-feed/request/1 · id · project · requester · basis · stories[{title,ledgerLines,evidence,holdUntilDone,expectedFiles,fiveCat,size}] · candidates · retroActions · humanQuestions · applyBy`(runner-feed REQUEST-FORM.md:8-30). 실제 파일엔 `humanAnswers[]`·`note` 같은 **양식 밖 칸**(BarosOne 20261220-1128) |
| 대기열 | Baroos `~/.baroos-auto/runner-feed/queue`(어댑터는 **Baroos 것만**) · BarosOne `~/.baroone-auto/runner-feed/queue`(처리 뒤 `queue/done/` · 다른 곳은 `done/`) · BarosBid `~/.barosbid-auto/runner-feed/queue` |
| 받는 쪽 | 엔진 없음 — `plan()`(plan-queue.mjs:90)은 sprint-status·epics·DECISIONS-INBOX 만(160-162). 러너 창이 반영 순서 1~5(REQUEST-FORM.md:33-38)를 적용 스크립트로 짜서 `ops/gap-apply.sh --go` |
| 끼울 자리 | `run-night.mjs` 라운드 루프 2199-2208 — `doDownSync()`(2202) 뒤 `selectQueue()`(2207) 앞 · 회고의 「임시 워크트리 → 허용 파일만 → ff」(epic-retro.mjs:6-9) 재사용 |
| 위험 | 상태표·epics 쓰는 주체 추가 · 형식 흔들림(`⏸ 선행 done 뒤` ↔ `⏸선행(…)` · story-ledger.mjs:123-130) · `humanAnswers` 는 자유 문장 → **`stories[]` 등재만 자동, 답 반영은 판단 몫** |

### A3. 에픽 회고 조치 → 일감
형식 불일치 = 평가서 ③(회고 문서 표가 정본 epic-retro.mjs:79 ↔ 스캐너는 상태표 `action_items:` feed-scan.mjs:80-83).
| 프로젝트 | 회고 대기 에픽 | 실행 기록 | 막힌 이유 |
|---|---|---|---|
| Baroos | 0 | epic-retro.json 5 · 회고 문서 8 · 인박스 `🟡 회고 질문` 7 | — |
| BarosOne | **11** | 없음 | 회고는 편성 0일 때만(run-night.mjs:2208) · 마지막 편성 0 = 12-11 · 클론 `.claude/skills` 에 bmad-retrospective 없음 |
| BarosBid | 0 | 없음 | 새 판 스킬 — 엔진 지시문과 맞는지 미검증 |
끼울 자리: `runRetroStep()`(run-night.mjs:2148) 성공 분기 또는 feed-scan 이 회고 문서를 읽게.

### A+. 깃러너 held · running/ 고아
- held: `finish()` 가 `held/` 로 옮기고 STATUS.log 한 줄(gitrunner.sh:77-85) — 스크립트는 아무에게도 안 알림. 12-18 17:10 「origin 가져오기 실패」 held → 12-19 13:25 브리핑 창이 손으로 재투입. 지금 held 0.
- running/ 고아: 시작 때 `mv queue→running`(61-62) · 죽은 잠금은 넘겨받지만(28-31) `qlist` 는 `queue/` 만(36-37) → **영영 안 집힘**. 지금 0. 복구 자리 = 잠금 넘겨받는 분기(30행) 뒤.

## B. BarosOne · BarosBid main 반영
| | BarosOne | BarosBid |
|---|---|---|
| 방식 | `baroone-main-merge`(평일 4회 + 주말 매시 · 실측 매일 매시 40분 트리거도) → `run-main-merge.ps1` → `main-merge.sh` | 깃러너 대화 창이 `check-request.sh`/`batch-apply.sh` · 예약 없음 |
| 검사 | 빨리감기·`vendor/` 변경 없음·비밀값 모양(24-27) → `typecheck && lint && test:all`(32) → 러너 틈 최대 200분 대기 후 `push TIP:main`(38-43) | 합치기 → `npm run qa` → 러너 잠금 풀린 틈 → 빨리감기 푸시 |
| 배포 | **없음**(main-merge.sh:5) | 운영 대상 아직 없음 |
| 최근 | 성공 누계 35 · 마지막 ✅ 12-18 19:54 · 그 뒤 ❌ 23 · 최신(12-20 12:10) 통과 2198 · 실패 11(흔들리는 시험 섞임) | done 12-10:4 · 12-11:4 · 12-16:1 · 그 뒤 0 · 체인 13일 |
| Actions | `.github` 없음 | `.github` 없음 |
Baroos `ci.yml`·`offsite-backup.yml` — 최근 60회 성공 0(결제 실패/지출 한도).

## C. 재사용 후보
| 재료 | 내용 | 세 프로젝트 |
|---|---|---|
| `dev-status` | `_bmad/bmm/config.yaml` → epics·sprint-status·스토리·auto-pipeline-logs·slots.log·runner.lock → HTML + `scan.mjs`(JSON) | config 는 세 클론 모두 · `tools/dev-status/sources.json` 은 Baroos 만 → 총괄은 `scan.mjs --root <러너 클론>` JSON |
| `daily-brief` | lib.sh RUNNER/STATE/TASK → 지난 라운드·현황판·사람 몫·추천 · 읽기 전용 | 프로젝트 무관 설계 · 사람이 불러야 돎 · 옛 표기(텔레그램·`[지금작업중]`) 남음 |
| 살아 있음 판정 | `runner.lock{pid,at,hb}` · slots.log 시각(180분 정체 · watchdog.mjs:66,184) · 죽은 lock = pid 사망 + 심박 30분(67) · watchdog.log 30분마다 진단/판정 · `gap-apply.disabled.json{winpid,phase,deadline}` · `human-gates.json{at,humanGates,excluded(cls),picked,chainAgeDays,unmergedBranches}` · `chain-info.json` · main-merge.log · gitrunner/STATUS.log | 세 곳 같은 모양 · 지금 세 곳 판정 ok · gap-apply 세 곳 모두 `waiting` |
| `needs-human.json` | 없음(커밋 0 · 파일 0 · nonstop-floor 갈래도 43edf73 그대로) | 총괄 쪽 읽기 계약을 먼저 제안 가능 |

## D. 실측 수치
**K4 하루 done 증가**(상태표 done 줄 수 날짜별 차이)
| | 12-13 | 14 | 15 | 16 | 17 | 18 | 19 | 20(낮) | 7일 평균 |
|---|---|---|---|---|---|---|---|---|---|
| Baroos | +2 | +10 | +11 | +11 | +4 | 0 | +2 | 0 | 약 5.7 |
| BarosOne | +4 | +3 | +1 | +2 | +4 | +2 | 0 | 0 | 약 2.3 |
| BarosBid | +1 | 0 | 0 | +2 | +4 | 0 | 0 | 0 | 약 1.0 |
멈춘 구간: 12-18~19 Baroos 25.8h · BarosOne 25.4h · BarosBid 23.3h · BarosBid 12-13~14 12.3h · 2.5h 공백 잦음(150분 시한과 맞물림 — 추정).

**K2 창 손작업 넘김**
| 넘김 | 실측 | 하루 |
|---|---|---|
| 틈 적용(일감 반영·차단 해제·엔진 교체 섞임) | 7일 Baroos 32 · BarosOne 13 · BarosBid 21 | 약 9.4 |
| 러너일감 요청서 | 12-10 뒤 Baroos 6 · BarosOne 7 · BarosBid 4 | 약 1.7 |
| main 반영 요청(러너발) | Baroos 4/10일 · BarosBid 9/10일 · BarosOne 0 | 약 1.3 |
| 회고 조치 옮기기 | 회고 8건 중 1건만 요청서로 | 0.1 미만 |
| held 재투입 | 12-17~19 손 기록 약 8줄 | 약 2~3 |
→ 합계 **하루 약 12~15건**(추정).

**남은 스토리**
| | done | 남음 | 편성기가 뺀 것 | 돌릴 수 있는 것 |
|---|---|---|---|---|
| Baroos | 935(+취소 4) | 38 | 사람 ③ 28 · 범위 밖 4 | 약 6 |
| BarosOne | 115 | 37 | 사람 ③ 16 · 범위 밖 5 | 16 |
| BarosBid | 16 | 82(ready 61) | 선행 8 · 사람 5 · 범위 밖 4 · 기타 49 | 16(「단계 A 만」) |
→ 「프로젝트 완료」 신호 후보 = `human-gates.json` `picked==0 && excluded 가 전부 ③/scope` + 회고 대기 0 + main 과의 차이 0(Baroos 는 운영선 에픽만 따로).

**예약 작업**: Baroos `auto-slots`·`watchdog`·`gitrunner`(5분)·`dev-sync`·`staff-request`·`video-manual`·`vite-reaper`·`codex-latest`·`claude-token-check`·`disk-cleanup` · BarosOne `baroone-nonstop`·`watchdog`·`main-merge`·`console` · BarosBid `barosbid-auto-slots`(마지막 결과 0x80070420)·`watchdog` · **BarosBid 깃러너 예약 없음**.

## E. BMad 겹침
| 스킬 | 하는 일 | 겹침 |
|---|---|---|
| `bmad-retrospective`(Baroos·BarosBid · BarosOne 없음) | 에픽 회고 | 엔진 epic-retro 가 이걸 부름 → 겹침 아니라 위에 얹음 |
| `bmad-correct-course`(Baroos 만) | 큰 변경 영향 분석 → 변경 제안 | 「새 스토리 만드는 문」 하나 더 |
| `bmad-sprint-status`·`sprint-planning`(Baroos 만) | 상태 요약 / 상태표 생성 | dev-status·daily-brief·human-gates 와 요약 겹침 · sprint-planning 은 상태표를 새로 써서 러너 창 단독 작성 원칙과 충돌 |
| BarosBid `bmad-build-auto` | 스토리 하나 무인 완주 | 러너 엔진과 같은 역할(사용 여부 미확인) |

## 재사용 가능 / 건드리면 위험
- 재사용: 살아 있음 판정 파일들 · `dev-status/scan.mjs` · `gitrunner-lib.mjs validate` · epic-retro 의 임시 워크트리 방식 · 엔진 `notify` 경로.
- 위험: Baroos 개발선 → main 자동 반영 · 상태표·epics 쓰는 주체 추가 · `gitrunner.sh` 를 바로 세 프로젝트 공용으로 · 실행 중 `ops/*.sh` 덮어쓰기.

## 추천
1. A1 은 프로젝트별: BarosOne = 이미 자동(검사 실패 해결 먼저) · BarosBid = `pushBranchOnce` 뒤 요청서 자동 + 깃러너 예약화 · Baroos = 자동 생성 제외, 총괄은 「이식 후보 목록」만.
2. A2 는 라운드 루프(2202~2207)에 「대기열 1건 흡수」 · `stories[]` 등재만 자동 · 먼저 형식 고정(양식 밖 칸 · `done/` 통일 · 받는 쪽 검사기).
3. BarosOne 회고 막힘 먼저(스킬 설치 · 편성 0 아니어도 회고 돌릴지).
4. 깃러너 `running/` 고아 복구 + 일시 실패 held 자동 재투입 1회.
5. `needs-human.json` 읽기 계약을 총괄 쪽에서 먼저 제안(`project·at·kind·since·evidence·ask·severity`).

## 확인 못 한 것
- BarosOne 실제 운영 배포 경로 · Baroos 러너일감 20261218-1330 반영 여부 · BarosBid 새 판 회고 스킬 호환 · `bmad-build-auto` 사용 여부 · K2 중 일감 반영만의 비율 · K3(창 여는 횟수) · Baroos done 의 운영선 유입분 · 12-18 PC 종료 여부 · 0x80070420 뜻.
