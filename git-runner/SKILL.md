---
name: git-runner
description: 깃러너 — 배포·main 반영을 한 곳(예약 작업)에서만 하는 배포 줄. 작업 창·러너 지휘 창은 리뷰·done 뒤 「배포 요청서」(JSON) 한 장을 대기열에 넣고 끝내고, 예약 작업 BaroOS-gitrunner 가 5분마다 1건씩 최신 main 과 합치기 → 합친 판 검사 → main 푸시(먼저) → 운영 DB 덧셈만 자동 적용 → 화면 배포(Cloudflare Workers) → 실측(RED 면 되돌림) → RELEASE-LOG·태그까지 한다. 배포 안 하는 시간(기본 평일 08:50~11:50·13:00~18:30 · 토·일·공휴일은 종일 배포)에는 사람이 직접 요청한 건만 처리하고 나머지는 「미리 검사」만 돌려 둔다. 기술 판정은 자동 검사로 하고(허용 값 목록 넓히기·발송 함수 이름표 줄·유일 색인은 운영 실측 뒤 자동 · 기존 Edge Function 코드 수정은 교차 검토 기록이 있으면 자동 배포 · 실패 시 직전 main 판으로 되돌림), 예약 실행·외부 발송·자료 삭제·새 Edge Function 처럼 업무에 닿는 변경은 요청서의 업무 영향 문장(businessImpact)으로 사람에게 묻는다(승인 C안 · 2026-11-29). "배포 요청 넣어줘", "깃러너 설치", "깃러너 상태", "배포 줄 어떻게 돼", "멈춘 배포 요청 봐줘"에 사용한다. 정본 = GitHub uuhiuuhi/claude-skills `git-runner/` (v0.1 · 2026-11-11).
---

# git-runner (v0.1 · 2026-11-11)

**한 줄**: 배포를 여러 창이 각자 하면 나중 판이 앞 판의 수정을 빠뜨린다(BaroOS 11-09 실사고). 그래서 **배포·main 반영은 깃러너 한 곳**만 하고, 다른 창은 **요청서만** 낸다.

## 구성 (scripts/)
| 파일 | 하는 일 |
|---|---|
| `gitrunner.sh` | 본체. 잠금(OS 배타 파일 핸들 · E1) → 고아 판정·held 재투입 → 대기열 1건 → 합치기·판정·검사 → main 푸시 → 운영 DB 덧셈 → 빌드·배포 → 실측 → 기록. 연습 = `GR_DRY=1`(푸시·DB·배포 끔 · 고아 판정·재투입도 끔) |
| `gitrunner-lock.ps1` | 잠금 보조(E1). `lock.file` 을 공유 없음으로 쥐고 주인 bash 가 끝날 때까지 유지 · 파일 안에 주인 pid+시작 시각 → 보조만 죽어도 다음 실행이 물러남 |
| `gitrunner-state.mjs` | 단계 기록(`phase`) · 부작용 진입 표식(`side-effect`) · 고아 판정(`recover`) · held 재투입(`retry`) · 반영 증거(`evidence` · 읽기만) — 시험 `gitrunner-state.test.mjs`(단위) · `gitrunner-e1.itest.mjs`(진짜 gitrunner.sh 를 임시 폴더·가짜 도구로) |
| `gitrunner-lib.mjs` | 요청서 검사(`validate`) · 칸 읽기(`get`) · 교체되는 함수/뷰·유일 색인 찾기(`replaced`) · 운영 적용 묶음 만들기(`build-apply` = 한 트랜잭션 · 이미 적용 가드 · 장부 기록) · 결과 파일(`result`) · C안 판정(`db-plan`·`widen-sql`·`widen-check`·`label-only`·`unique-plan`·`count-of` · 시험 `gitrunner-lib.test.mjs` = `node --test`) |
| `run-gitrunner-hidden.ps1` | 예약 작업 실행기. 할 일(대기열 · running/ 에 남은 것 · held/*.retry)이 없으면 bash 도 띄우지 않고 끝 |
| `register-gitrunner-task.ps1` | 예약 작업 등록(스크립트 기본값 1분 반복 · 운영 PC 의 `BaroOS-gitrunner` 는 5분 간격 — 다시 등록하면 1분으로 돌아가니 간격 확인 · IgnoreNew) — **사람이 한 번 실행**(대화 창 자동 실행 모드는 지속 실행 등록을 막는다) |
| `references/REQUEST-FORM.md` | 요청서 양식·제출법·결과 위치 — 요청하는 창에 이 파일을 알려 준다 |

## 흐름
1. **대기열**: `~/.baroos-auto/gitrunner/queue/<YYYYMMDD-HHMM>-<주제>.json` (이름 순서대로). 필수 칸 = id·requester·branch(`auto/`)·commit(40자)·summary·checks·rollback · DB 파일이 있으면 compat(지금 운영 화면이 그대로 도는 이유)·access(누가 읽고 실행하나) 필수.
2. **배포 안 하는 시간**(평일 08:50~11:50 · 13:00~18:30 · **토·일·공휴일은 시간 지정 없이 바로 배포** — 공휴일 목록 = `scripts/holidays.txt` · 👤 2026-11-14): `"humanRequested": true` + `"humanConfirmed"`(사람이 직접 「배포해줘」 한 건을 깃러너 창이 「지금 배포를 진행합니다」 확인 칩으로 재확인한 것 — 작업 창이 스스로 적기 금지 · 👤 2026-11-13)만 처리. 배포 가능 시간에는 `"waitingFollowUp"`(배포 뒤 대화 창이 기다리는 후속 작업)이 있는 요청을 먼저 처리한다(👤 2026-11-13). 나머지는 **미리 검사**(합치기·판정·검사만 · 운영 무변경) → 걸리면 `held/` 로 옮겨 요청 창이 고칠 시간을 주고, 통과하면 `precheck/<id>.ok`(main·커밋·합친 트리) 기록 → 시간이 끝난 뒤 main 이 그대로면 검사 없이 바로 반영.
3. **합치기**: 최신 `origin/main` 위에 요청 커밋(앞으로 감기 우선 · 아니면 merge). 상태표(`sprint-status.yaml`) 하나만 충돌이면 키 단위로 합침, 그 밖 충돌 = 멈춤.
4. **판정(C안 · 👤 2026-11-29 「추천으로」 — 기술 판정은 자동 검사 · 사람에게는 업무 영향만)**: `tools/ops/additive-check.mjs --json` 판정 → 도우미 `db-plan` 이 넓히기·질문·기술 확인으로 나눈다.
   - **자동**: 덧셈 · 「허용 값 목록」 CHECK 넓히기(원문 직전 정의 ⊆ 새 목록 + 적용 직전 운영 `pg_get_constraintdef` 실측 = 직전 정의 · `widen-check`) · 발송 담당 함수의 알림 이름표 사전 줄 더하기(`label-only`) · 유일 색인(운영 중복 0 실측 · `unique-plan`·`count-of`) · 기존 함수 코드 수정(`crossReview` 필수).
   - **사람 업무 확인(멈춤)**: 예약 실행·트리거 켜기 · 자료 삭제/변경 · 칸·표 없애기 · 권한 축소 · 새 함수 · 발송 논리 변경 · 새 비밀값 — 요청서 `businessImpact` 문장(없으면 멈춤)이 `result.ask` 로 남고, 깃러너 창이 그대로 묻고 `businessApproved` 를 적는다.
   - **깃러너 창 직접(멈춤)**: 이미 있던 마이그레이션 수정/삭제 · 공용 `_shared` · 판정기가 읽지 못한 문장(`techChecked`) · 자동 조건 실측 불일치. 옛 칸 `efApproved`·`dbApproved`·`uniqueChecked` 는 이행기 호환.
5. **검사**: 타입 검사 · 바뀐 파일 eslint · 정적 시험(원장·마이그레이션 가드 + 바뀐 시험 · 실DB 시험 제외) — 요청 창이 전체 qa 를 했으므로 「합친 결과가 깨지지 않았나」만.
6. **main 푸시 먼저**(거절 = main 이 움직임 → 3회까지 다시 합침) → `ls-remote` 실측.
7. **운영 DB 덧셈**: 운영 장부에 없는 새 마이그레이션만 · 교체되는 함수/뷰의 지금 정의를 먼저 떠 둠 · 한 트랜잭션 적용 → 장부 재실측. 산출물 = `~/.baroos-auto/archive/release-<날짜>-gitrunner-<id>/`(apply-prod.sql · CHECKS.md · before-*.json).
8. **화면 배포**: `.env.production`·`public/manual`(gitignore 대상) 복사 → preflight(파이프 없이) → vite build → 번들 호스트 실측(운영 ref ≥1 · 개발 ref 0) → `wrangler deploy --env production`.
9. **실측**: 서빙 번들 = 빌드 번들 · 조각 200 · `/manual/` 크기 >100KB + 장 표식(200 만으론 SPA 대체라 무의미). RED = 직전 판 `wrangler rollback`.
10. **기록**: RELEASE-LOG 한 절 + 태그 `prod/<날짜-시각>-<판>` → main 푸시. 결과 = `done/` · `held/` · `STATUS.log`.

## 단계 기록·고아 복구·재투입·반영 증거 (E1 · 2026-12-20 · 총괄 관리자 계획 PLAN 5절 E1 + 10~12절)
- **잠금**: 폴더(`mkdir lock`) 대신 보조 프로세스가 쥔 배타 파일 핸들(`lock.file`). 프로세스가 죽으면 OS 가 풀어 주므로 「죽은 잠금 넘겨받기」가 없다 · 못 잡으면 그 회차는 그냥 끝. bash 가 강제 종료돼도 그 자식(wrangler·supabase 등)이 끝날 때까지 쥐고, 30분이 지나면 남은 자식을 모두 끝낸 뒤 「자식 0」을 확인하고서야 놓는다(조회 실패도 계속 쥠). 옛 판 `lock/` 폴더가 있으면 주인이 살았든 죽었든 물러나고 만들지도 지우지도 않는다 — 남아 있으면 깃러너 창이 옛 실행 끝을 확인하고 지운다.
- **단계 기록** `running/<id>.phase.json`: `mode`(real 실제 · pre 미리 검사 · dry 연습) · 단계 claimed → fetched → merged → checked → pushing → db → ef → web → verify → recorded 를 **각 단계 직전**에 원자적으로 씀(claimed 는 대기열에서 옮기기 전 · 요청 지문 `reqHash` 포함). 쓰기 실패 = 그 단계 전에 held(`E_PHASE`).
- **부작용 진입 표식** `running/<id>.side-effect`: 첫 main 푸시 시도 직전(already 경로는 운영 DB·서버 기능·화면 진입 직전) · 재시도·재합치기에도 안 지움 · 쓰기 실패 = held(`E_MARKER`).
- **고아 판정**(잠금 직후 매번 · 연습 기동 제외): real ∧ 표식 없음 ∧ 단계 < pushing ∧ 지문 일치 ∧ 같은 id 없음 → `queue/` 로 복구 · pre/dry·결과 파일·기록 없음·지문 다름·같은 id 충돌 → `quarantine/`(사유 `*.why.txt`) · 표식 있음 또는 단계 ≥ pushing → `held/`(`code: E_ORPHAN` + 단계 기록 + 원격 main SHA). 결과는 STATUS.log 한 줄.
- **부작용 이력 검사**(실제 배포로 집기 전): 같은 id 가 `side-effect-ledger.jsonl` 에 있으면(앞서 main 푸시·운영 변경에 들어간 적 있음) 집은 뒤 바로 held(`E_SIDE_EFFECT_HISTORY`) — 멈춤 줄에 원장 시각이 적힌다. **손 재시도** = 깃러너 창이 원격 main·운영 상태를 확인한 뒤 요청서에 `"sideEffectAck": "<그 원장 시각>"` 을 적어 다시 넣는다(이 칸은 승인 칸이라 자동 재투입 대상이 아님). 원장이 깨졌으면 아무것도 집지 않는다.
- **held 자동 재투입**(1회): 구조화 오류 `E_FETCH`(origin 가져오기 실패 · 부작용 전) ∧ 결과·단계 기록 모두 real ∧ 지문·결과 사본 일치 ∧ 승인·기술 확인 칸(신·구 + `sideEffectAck` 10개) 없음 ∧ `retry-ledger.jsonl` 에 같은 id+커밋+지문 없음 → 원장 먼저 기록(fsync) → `retrying/`(대기열 밖 확인 칸)에서 지문 재확인 → `queue/` 로 공개. 중간에 죽어 `retrying/` 에 남으면 다음 회차가 원장 지문과 대조해 공개하거나 격리. 재실행은 판정을 처음부터. 나머지 held·격리는 깃러너 창이 손으로(총괄은 읽어 보고만).
- **반영 증거**: 성공 결과에 `main`(배포 커밋 H) · `logHead`(RELEASE-LOG 기록 커밋 LH) 전체 번호 · `logPushed` · `logParent` · `logFiles`, STATUS.log 성공 줄에도 H·LH 전체 번호. `node gitrunner-state.mjs evidence <G> <작업폴더>` = 원격 main 이 LH(기록 푸시 성공 · LH 부모 = H · 바꾼 파일 = RELEASE-LOG 만) 또는 H(기록 푸시 실패)면 `match` · 아니면 `undetermined`(판정 불가) · running/ 미완료가 있으면 `in-progress`.
- held·done 칸의 딸린 파일 이름은 `.json` 으로 끝나지 않는다(`<id>.phase` · `<id>.side-effect` · `<id>.retry`) — 감시 스크립트가 요청서로 세지 않게.

## 지금 하는 일 보기 (`scripts/gitrunner-now.sh` · 읽기만)
- `bash ~/.claude/skills/git-runner/scripts/gitrunner-now.sh ""` = 지금 상태 한 줄(상태 · 요청 id · 하는 일 · 대기열 · 멈춤함 · 권하는 백그라운드 제목)과 `KEY=` 를 찍고 끝.
- `WATCH_MAX_MIN=120 bash gitrunner-now.sh "<KEY>"` 를 찍힌 제목(예 `[작업/A/-/깃러너] 26.2배포·검사`)으로 백그라운드에 띄운다. 하는 일이 바뀌거나 새 held 가 생기면 한 줄 찍고 끝난다 → 새 KEY·제목으로 다시 띄운다.
- 같은 요청을 60분 넘게 처리 중이면 🔴 를 찍고 끝난다 — 원인을 확인하고 나서 다시 띄운다. 폴더 = `GITRUNNER_DIR` · 멈춤 기준 = `WATCH_STALL_MIN`.
- 단계 = 합치기 → 검사 → main반영 → 배포(운영 DB·화면) → 마무리. 깃러너가 쓰는 잠금·단계 기록 파일은 열지 않는다.

## 설치 (BaroOS 기준 · 다른 프로젝트는 스크립트 맨 위 값만 바꾼다)
1. `scripts/*`(시험 파일 제외 · `gitrunner-lock.ps1`·`gitrunner-state.mjs` 포함) 를 `~/.baroos-auto/gitrunner/` 에 복사, `references/REQUEST-FORM.md` 도 같은 폴더에. 실행 중 덮어쓰기 금지 — 깃러너 창의 바꿔치기 절차: 예약 작업 끄기 → 돌던 실행 끝·옛 `lock/` 폴더 없음 확인(남았으면 주인 죽음 확인 뒤 지움) → 교체 → 켜기. 옛 판 폴더가 남아 있으면 새 판은 일하지 않는다.
2. 작업 폴더: `git -C <본선> worktree add --detach <W> origin/main` → `npm ci`. (`gitrunner.sh` 의 `M`·`W`·`PROD`·`DEV`·`SITE`·`SB` 값)
3. 사람이 한 번: `powershell -NoProfile -ExecutionPolicy Bypass -File ~/.baroos-auto/gitrunner/register-gitrunner-task.ps1`
4. 연습: 시험 요청서를 넣고 `GR_DRY=1 bash gitrunner.sh` → `held/` 에 「연습」 결과.

## 함께 쓰는 엔진 수리 (batch-24-multiAG)
- 러너 워커가 끝난 뒤 원격 변화 비교는 **자기 갈래 이동 + 로컬 커밋을 가리키는 새 ref** 만 본다(`remoteMoved`) — 깃러너가 main 을 올려도 러너가 STOP(exit 6) 하지 않는다.
- 하향 동기 코드 충돌 = `downSyncCodeConflict: "continue"` 면 휴면 대신 `downsync-conflict.json` 을 남기고 계속.

## 절대 규칙
- 외부 발송(발송 논리 변경 포함) · 새 Edge Function · 새 비밀값 · 예약 실행(pg_cron)·트리거 · 자료 삭제/변경 · 칸·표 없애기 · 권한 축소는 **자동으로 하지 않는다**(held/ → 요청서 `businessImpact` 로 사람 업무 확인). 자동 예외는 위 4 의 좁은 조건(실측 포함)뿐이다.
- 요청 창은 직접 main 푸시·`wrangler deploy` 를 하지 않는다.
- 실제 화면 확인(`screen-check`)은 요청서를 내는 창이 요청 직전에 하고 결과를 `checks` 에 적는다 · 화면이 안 바뀌는 변경은 「화면 변경 없음」(👤 2026-12-26 · 문서 규칙 — 깃러너가 이 칸의 내용을 판정하지는 않는다).
- 알림(텔레그램 등)은 보내지 않는다 — 결과는 파일로 본다(BaroOS 👤 11-11 중단 지시).
