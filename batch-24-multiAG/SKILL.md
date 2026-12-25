---
name: batch-24-multiag
description: BMad 프로젝트에서 Claude Fable, Opus, Sonnet과 Codex Astra, Sol, Terra를 품질 등급별 구현·독립 리뷰 쌍으로 자동 운용하는 24시간 배치를 설치·업데이트·실행·진단하거나 “Story 4-1부터 4-4까지 마무리해줘” 같은 수동 스토리 완료 요청에 사용한다. night-batch-ops와 auto-story-finish를 대체하는 유일한 canonical 스킬이다. Fable 한도 시 Opus 전환, 공유 모델 상태, 병렬 워커, QA 게이트, 재개 근거와 운영 러너의 무중단 교체를 포함한다.
---

# batch-24-multiAG

BMad 스토리를 24시간 자동 편성하면서 Claude와 Codex를 구현·독립 리뷰에 함께 사용한다. 작업 속도는 서로 독립인 스토리를 병렬 실행해 높이고, 품질은 구현자와 리뷰어를 다른 제공자·모델로 분리하고 QA 게이트와 산출물 지문으로 지킨다.

## 실행 방식 두 가지 — 둘 다 자동이다

| 방식 | 누가 시작하나 | 누가 모델을 고르고 검사·리뷰를 돌리나 | 언제 쓰나 |
|---|---|---|---|
| **24시간 러너** | 예약작업(30분마다 · 사람 없음) | 편성기 + 엔진 | 평소. 남은 일이 있으면 밤낮 없이 계속 돈다 |
| **지휘 실행** | 사람의 한마디(「4-1부터 4-4까지 마무리해줘」) | 대화 창의 지휘 모델(오케스트레이터)이 같은 엔진을 불러서 | 특정 스토리를 지금 바로 끝내고 싶을 때 · 러너가 못 푸는 것을 풀 때 |

두 방식 모두 사용자가 모델을 고르거나 검사를 직접 돌리지 않는다. 사용자에게 설명할 때 「수동」이라고 부르지 않는다 — 「지휘 실행」이라고 한다.
사용자 몫은 되돌릴 수 없는 실행(기준 갈래 병합·운영 배포·운영 DB·외부 발송)의 승인뿐이다.

**에픽 회고도 러너 몫이다**(👤 2026-12-11): 편성할 스토리가 0건인 라운드에서 스토리가 전부 done 이고 `epic-N-retrospective` 가 done 이 아닌 에픽 1건을 `/bmad-retrospective` 비대화형으로 돌린다(`engine/epic-retro.mjs` · 기본 opus · 상한 25분 · 자정 근처 건너뜀 · 에픽당 하루 1회 · 시도 상한 2). 작업자는 **임시 워크트리**에서 깃 차단막 아래 돌고, 회고 문서·`DECISIONS-INBOX.md`·sprint-status 의 그 에픽 회고 줄 한 줄만 바꿨을 때만 커밋해 러너 갈래에 fast-forward 한다. 그 밖(삭제·다른 파일·다른 상태 줄·작업자의 git 조작)이면 임시 워크트리째 버린다 — 본 트리는 건드리지 않는다. 조치 항목을 일감으로 바꾸는 일은 러너일감(`runner-feed`) 몫. 끄기 = `auto.config.json` 의 `"retro": { "enabled": false }`.

**하루 1회 틈 회고**(E6 · 2026-12-21 · 기본 꺼짐): 편성 0 틈이 오지 않아 회고가 밀리는 프로젝트는 `auto.config.json` 에 `"retro": { "daily": { "enabled": true } }` 를 켠다. 켜면 편성이 있는 라운드에서도 하향 동기 뒤·편성 전(스토리 작업자가 아직 없는 틈)에 그날 회고를 아직 안 돌렸으면 1건을 돌린다. 편성 0 경로와 이 경로는 상태 폴더 `epic-retro.json` 의 같은 일일 기록(`daily: { date, runs }` · 작업자를 띄운 횟수 — 실패도 1회)을 보고 써서 하루 상한(`retro.daily.max` · 기본 1)을 함께 지킨다 — 켠 프로젝트는 편성 0 경로도 이 상한을 따른다. 자정 근처 건너뜀·에픽당 하루 1회·시도 상한·리허설 제외·고정판 확인은 그대로이고, 회고 단계의 예외·실패는 그 단계만 건너뛰고 편성은 계속된다. 꺼 두면 종전과 같다(일일 기록을 읽지도 쓰지도 않는다). **스킬 확인**: 작업자는 임시 워크트리에서 돌므로 `.claude/skills/bmad-retrospective/SKILL.md` 가 러너 갈래 HEAD 에 커밋돼 있거나 사용자 스킬 폴더에 있어야 한다 — 없으면 시도를 소모하지 않고 경고 한 줄로 건너뛴다(`retro.daily` 를 켠 프로젝트만 확인 · 끈 프로젝트는 확인하지 않는다 = 종전 동작). **기록·기한**: `epic-retro.json` 은 원자 교체로 쓰고, 파일이 깨져 읽지 못하면 회고만 건너뛴다(`state-unreadable` · 편성은 계속 · 파일을 고치거나 지우면 재개). 작업자는 기한(`retro.timeoutMin`) 뒤 프로세스 트리째 끊고 기다리는 동안 lock 심박을 유지하며, 워크트리 준비가 실패해 작업자를 못 띄운 경우(`prep: …`)는 시도·일일 몫을 쓰지 않는다. 옵션을 당일에 켜면 그날 이미 돈 회고(에픽별 `last`)도 상한에 합산한다.

**용어**: 파일 이름의 `night`(`run-night.mjs` · `night-last-run.md` · `night-queue.json`)는 처음에 밤에만 돌리던 때의 이름이 남은 것이다.
지금은 24시간 돈다. 설치본 경로·예약작업·런타임 핀이 이 이름에 묶여 있어 파일 이름은 그대로 두고, **사용자에게 하는 설명에서는 「24시간 러너」·「지난 라운드」라고 부른다.**

## 모델 정책

| 작업 등급 | 구현 | 독립 리뷰 |
|---|---|---|
| 빠른 처리 | Claude Sonnet | Codex Terra medium |
| 표준·복잡 | Claude Opus | Codex Sol high |
| 고위험·최종 검증 | Claude Fable | Codex Astra high |

계획 오케스트레이터는 Fable을 우선 사용하고 사용량 한도에 닿으면 Opus로 전환한다. 한 모델의 한도·인증·일시 장애 상태는 모든 워커가 공유하며, 같은 모델을 반복 호출하지 않는다. 세부 조건과 완료 근거는 [references/MODEL-ROUTING.md](references/MODEL-ROUTING.md)를 따른다.

**한도 종료는 실패로 세지 않는다(전역 규칙 · 2026-12-14).** 작업자가 계정·모델 사용 한도(5시간·주간·모델별 · CLI 줄 「You've hit/reached your … limit · resets …」 · `rate_limit_error`)로 끝나면 엔진은 기록의 다른 낱말(401·authentication 등)보다 먼저 `limit` 으로 분류하고(`model-policy.mjs` `planLimitKind` — 두 분류기 공용), 풀림 시각까지 그 모델을 보류한다(exit 5 = 날씨 · 실패 횟수·차단기·사람 판단 🆘 에 넣지 않음). 「monthly spend limit」 만 `spend`. 새 한도 문구가 `auth`·`other` 로 새면 `runtime/failure-classify.test.mjs` 에 실측 문구를 먼저 넣고 고친다.

**사람 게이트는 3분류로 적는다(전역 규칙 · 2026-12-15).** sprint-status 값 줄 주석에 괄호가 바로 붙은 표식만 편성에 쓴다 — ① `⏸선행(1.3·2.1~2.4)` = 사람 불필요 · 선행이 끝나면 자동 편성 ② `⏸단계B(원 9 켜기·비밀 등록)` = 단계 A 만 편성 · 단계 B 는 `human-gates.json` 사람 몫 ③ `⏸사람(대표 결정)` = 제외 + `human-gates.json` 한 줄. 옛 「⏸ 러너 편성 제외」 = ③ · 「⏸ 착수 승인 대기(…)」 같은 자유 문장은 표식이 아니다(편성에 영향 없음) · 선행 괄호를 못 읽으면 ③. 편성 0건인데 남은 스토리가 있으면 슬롯 일지에 `편성 0건 이유 — ①선행 N · ②단계B N · ③사람 N …` 한 줄이 찍히고, 「사람 대기 정지」는 사람 몫(③ · ② 단계 B · 사람 몫에 막힌 ①)만 남았을 때뿐이다. `autonomy.epicScope: "listed-next"` = 적힌 에픽에 사람 몫만 남으면 다음 에픽으로 넘어간다(켜기 전에 다음 에픽 줄의 표식을 먼저 분류할 것 — 표식 없는 줄은 그대로 편성된다). ③ 표식은 지휘 창만 푼다(12-11 승인 전 편성 사고 재발 방지) · 위험 7+ 는 단계 A 도 교차 검토 · main 반영·배포·클라우드·비밀·외부 발송은 종전대로 사람. **선택 기능(기본 꺼짐 · 👤 2026-12-23 BarosBid)**: `auto.config.json` 에 `"stageADoneSatisfiesDeps": true` 를 켜면, 상태가 in-progress·review 이고 지휘 창이 사람 결정 뒤 값 줄 주석에 `⏸단계A완료(YYYY-MM-DD)` 를 붙인 선행을 뒤 스토리의 선행 충족으로 본다(편성기 후보 선정·계획 검증기 같은 잣대 · `story-ledger.depSatisfaction`). `⏸단계B(…)` 는 근거가 아니다 · 취소선(`~~…~~`)·날짜 없음·미착수 상태는 무효 · 선행 자신의 `BLOCKED-ON-HUMAN` 은 충족 판정에 영향 없고 선행 자신은 종전대로 편성 제외 · 편성 기록 `_편성.notes` 에 「선행 X 는 단계A 완료 표식(날짜) — 선택 기능으로 충족 처리」 한 줄.

## 프로젝트 설치

대상 프로젝트 루트에서 실행한다.

```powershell
node "$env:USERPROFILE\.claude\skills\batch-24-multiAG\install.mjs" --force
```

설치기는 실행 엔진과 모델 런타임을 프로젝트의 `tools/auto/` 아래에 함께 고정한다. 전역 스킬의 이후 변경이 실행 중인 배치에 섞이지 않는다. 기존 `auto.config.json`과 수동 큐는 보존한다.

설치 후 `tools/auto/auto.config.json`에서 프로젝트별 `epicOrder`, 상태 폴더, 동시 실행 수를 확인한다.

**GitHub Actions(👤 2026-12-22)**: 러너 `auto/*` 푸시와 운영 판 태그 `prod/*` 푸시는 GitHub Actions 를 부르지 않아야 한다(검사는 러너·깃러너가 로컬에서 · 조직 jngsystem-corp 저장소 전체가 월 무료 3,000분을 나눠 쓴다 — 12월 Baroos `ci.yml` 이 모든 푸시에 돌아 조직 Actions 가 멈췄다). 워크플로 트리거 = `push: branches: [main]` + `pull_request`, 둘 다 `paths-ignore: ['**/*.md', '_bmad-output/**']` · `on: [push]` 같은 갈래 제한 없는 트리거 금지 · `schedule` 은 주 1회처럼 꼭 필요한 빈도만. 사용량 = `gh api organizations/jngsystem-corp/settings/billing/usage` — 70% 를 넘는 달이면 👤 에게 알린다(지출 한도·결제는 👤 만). 여섯 모델 정책은 `modelPolicy.enabled: true`일 때 적용된다. `workers.max`와 `providers.*.max`는 동시 실행 상한이며 하루 총 호출량 제한이 아니다.

**검사가 메모리 한도로 죽을 때(👤 2026-12-23)**: 일지에 `Reached heap limit` · `JavaScript heap out of memory` 가 있으면 코드 결함이 아니라 Node 힙 상한(지정이 없으면 PC 메모리와 무관하게 약 4GB)에 닿은 것이다. 엔진은 이 실패를 일반 게이트 실패와 구분하지 못하므로 러너 창이 일지로 가린다. ① 코드를 고치는 수리·회수를 되풀이하지 않는다 ② 그 프로젝트 정본 `package.json` 의 해당 스크립트에 상한을 적는다(예 `node --max-old-space-size=8192 node_modules/typescript/bin/tsc -b --noEmit`) — 러너·깃러너·작업 창이 같은 스크립트를 부르므로 한 곳이면 된다 ③ 게이트 정의 변경이라 작업 창 → 교차 검토 → 깃러너 요청서로 main 에 넣는다(러너 클론에만 두면 main 기준으로 다시 맞출 때 사라진다) ④ 값은 프로젝트별이다 — 실측 사용량(`tsc --extendedDiagnostics` 의 Memory used)에 여유를 더해 정하고, 이 실패가 없는 프로젝트에는 넣지 않는다. 선례 = Baroos 2026-12-20~22(실측 4.25~4.8GB → 8GB).

## 실행과 검증

먼저 실제 호출 없이 편성 결과를 확인한다.

```powershell
node tools/auto/plan-queue.mjs --dry
node --test tools/auto/model-routing.test.mjs
```

실행 로그의 `[MODEL-ROUTE]`에서 선택 모델, 대체 이유와 구현·리뷰 분리를 확인한다. 상태 폴더의 모델 건강 상태와 검증 매니페스트에서 한도 전환, QA 결과, 코드·리뷰 지문을 확인한다. QA가 RED이면 중단하고 push하지 않는다.

## 운영 러너 업데이트

실행 중인 러너 파일을 덮어쓰지 않는다. lock의 PID와 실제 프로세스가 모두 사라진 배치 경계에서 예약 작업의 새 진입을 잠시 막고, 검토된 커밋을 운영 브랜치에 적용한 다음 라우팅 테스트와 dry plan을 실행한다. 검증이 통과한 뒤 예약 작업을 다시 활성화한다. 작업 트리에 배치 산출물이 남아 있으면 정리하거나 되돌리지 말고 현재 라운드의 정상 종료를 기다린다.

예약 등록과 복구 절차는 [AUTOFINISH.md](AUTOFINISH.md), 모델별 장애 범위와 증거 기준은 [references/MODEL-ROUTING.md](references/MODEL-ROUTING.md)를 참고한다.

다른 PC 에 처음 설치하는 순서(준비물 · 복사본 · 계정 풀 · 예약 작업 · 체크리스트)는 [INSTALL-NEW-PC.md](INSTALL-NEW-PC.md).

## 계정 풀(자동 전환)

Claude 계정이 둘 이상이면 계정별 CLI 로그인 정보를 상태 폴더(`<stateDir>/accounts/<라벨>.json`)에 보관해 두고, 러너가 **라운드 경계**에서 사용량 기준으로 바꿔 끼운다(기본 꺼짐). 데스크톱 앱과 CLI 는 로그인 저장소가 따로라 앱에서 계정을 바꿔도 러너는 그대로다 — 이 기능은 CLI 쪽(`~/.claude/.credentials.json` 의 `claudeAiOauth`)만 바꾼다. `mcpOAuth` 등 다른 키는 보존하고, 바꾸기 전 백업 1개(`.credentials.json.bak-<시각>`)를 남긴다.

사람 절차(한 번):

1. 계정 A 로 `claude auth login` → `node tools/auto/runtime/account-pool.mjs save <라벨A>`
2. `claude auth login` 으로 계정 B → `node tools/auto/runtime/account-pool.mjs save <라벨B>`
3. `tools/auto/auto.config.json` 에 `"accounts": { "enabled": true, "switchAt": 95, "models": ["fable","opus"], "cooldownMin": 30 }` → 러너 재설치(`node ~/.claude/skills/batch-24-multiAG/install.mjs --force`) + 런타임 핀 재기록(라운드 경계에서)

확인·수동 조작: `account-pool.mjs status`(계정별 세션·주간·모델별 % 와 자동 전환 판정 · 토큰은 꼬리 6자만) · `switch <라벨>` · `save-back`. 상태 폴더는 `--state-dir` → `AUTO_BATCH_STATE_DIR` → `auto.config.json` 의 `stateDir` 순으로 정한다.

전환 조건: 현재 계정의 주간 전체 ≥ `switchAt` **또는** `models` 의 모델별이 전부 ≥ `switchAt`(쓸 만한 Claude 모델이 없다) **또는**(`onSession` 기본 true) 세션(5시간) ≥ `switchAt` 이고, 다른 계정 중 주간 전체·세션·그 모델별이 모두 기준 아래인 가장 여유 있는 계정이 있을 때. 직전 전환 뒤 `cooldownMin` 분 안에는 바꾸지 않는다. 쉬는 계정은 접근 토큰이 만료돼 사용량을 못 읽는 일이 잦다 — 갱신 토큰이 살아 있고 최근 「찼다」로 떠난 계정이 아니면 그 계정으로 넘어가고(`blindWhenExpired` 기본 true), 첫 `claude -p` 가 토큰을 갱신한다. 전환 로그는 `[ACCOUNT] 전환 <from> → <to> (사유)` 한 줄이다.

주의:
- **쓴 뒤 저장** — CLI 는 토큰을 스스로 갱신해 파일을 다시 쓴다. 러너는 Claude 실행기가 끝날 때마다 그 값을 풀에 되돌려 놓는다(`save-back`). 지금 로그인 정보가 어느 풀 계정인지 확인되지 않으면(풀에 없는 계정으로 로그인함) **전환하지 않는다** — 그대로 덮으면 그 계정 토큰을 잃는다. 그때는 `save <라벨>` 이 필요하다.
- 같은 PC 의 대화형 `claude` 창도 같은 파일을 쓴다. 대화형 창이 옛 계정 토큰을 갱신해 덮으면 러너는 다음 `save-back` 에서 현재 표식을 그 계정으로 정정하고, 다음 라운드에 다시 판정한다.
- 갱신 토큰까지 만료되면(`status` 에 「재로그인 필요」) 그 계정으로 `claude auth login` → `save <라벨>` 을 다시 한다. `claude auth logout` 은 쓰지 않는다(저장해 둔 토큰이 서버에서 무효가 될 수 있다).
- 두 계정을 번갈아 쓰는 것은 각 계정 한도 안에서만이다 — 한도를 합치거나 늘리는 기능이 아니다.

## 돌고 있는 러너 다루기 — 운영 도구

배치는 Claude 밖(윈도우 예약작업)에서 돈다. 대화 창에서 러너를 지켜보거나 끼어들 때는 [ops/README.md](ops/README.md)의 도구를 쓴다.
프로젝트 고유값(러너 폴더·상태 폴더·예약작업 이름)은 도구에 박혀 있지 않고 `AUTO_RUNNER_DIR` 의 `tools/auto/auto.config.json` 에서 읽는다.

```bash
export AUTO_RUNNER_DIR=<러너 폴더>
OPS=~/.claude/skills/batch-24-multiAG/ops
bash $OPS/watch-current.sh ""                                   # 지금 도는 스토리·단계·모델 키
WATCH_MAX_MIN=120 bash $OPS/watch-current.sh "<키>"             # 칸 1줄째(백그라운드) — 러너 진행 · 바뀌거나 40분 멈추면 끝나며 창을 깨운다
bash $OPS/gap-queue.sh add --id <id> --script <적용스크립트.sh> --msg "<커밋 메시지>"   # 라운드 경계에 넣을 문서·설정 반영을 줄에 세운다(여러 건)
bash $OPS/gap-queue.sh run                                      # 칸 2줄째(백그라운드) — 줄 선 반영을 차례로 넣는다 · 상태 = gap-queue.sh list
```

러너가 도는 동안 러너 폴더와 기준 갈래에 직접 쓰지 않는다. 반영은 라운드 경계에서만 한다 — `gap-queue.sh` 가 `gap-apply.sh` 를 부르고, 줄에 여럿이면 한 틈에 최대 10건을 이어 넣는다(반영마다 대기를 따로 띄우지 않는다).
옛 엔진(배치 사이에서 스스로 비키지 않는 판) 러너의 라운드가 하루 넘게 길어 첫 틈이 오지 않을 때만, **사람 승인 뒤에** `add … --batch-edge` 를 쓴다 — 막 시작한 다음 배치를 되물려 라운드를 마감시킨다. 새 엔진에는 필요 없다.

## 백그라운드 작업 표기 규칙

사용자는 백그라운드 칸의 제목만 보고 「지금 무엇이 돌고 있는지」 판단한다. 기다리는 심부름만 떠 있으면 그것을 실제 작업으로 오해하고,
실제 배치는 Claude 밖에서 돌아 그 칸에 아예 안 보인다. 그래서 이 스킬로 띄우는 모든 백그라운드 작업(Monitor·백그라운드 셸·하위 에이전트)은 아래를 지킨다.

1. **제목(description)은 사용자의 언어로 쓴다.** 사용자가 한국어를 쓰면 한국어다.
2. **제목 형식은 `[상태/계정/모델 판/종류] 작업내용` 이다.** 칸은 앞부분만 보이니 작업내용은 띄어쓰기 없이 짧게 쓴다.

   | 칸 | 적는 것 |
   |---|---|
   | 상태 | `작업`(만들거나 고친다 — 기획·개발·조사 보고서·기록 반영 포함) · `검토`(읽고 지적만 한다) · `대기`(조건이 오면 실행한다) · `감시`(멈춤 경보만 한다). **러너·깃러너·예약 작업처럼 창 밖 프로그램을 보여 주는 줄은 그 프로그램이 지금 하는 일** — 만들기·고치기·검사 = `작업` · 리뷰 = `검토` · 쉬거나 기다림 = `대기` |
   | 계정 | `A`(대화 창 주계정) · `B`(보조 작업자 계정) · `C`(코덱스) — 그 일을 실제로 하는 쪽 |
   | 모델 | 이름과 판(예 `OPUS 5.6`) — 모델을 쓰지 않으면 `-` |
   | 종류 | 무슨 일인지 한 낱말(예 `러너` · `반영줄` · `구현` · `교차검토`) |

   ```text
   [작업/B/OPUS 5.6/러너] 2-7고치기·수리1/5·4/7번째
   [대기/A/-/반영줄] 쉬는틈에반영6건차례로
   [검토/C/SOL 6.2/교차검토] 스토리2-7검토
   ```

3. **지휘 창의 칸에는 러너에 관해 두 줄만 띄운다**(👤 2026-12-24 — 감시·대기가 하나하나 떠서 「러너가 지금 하는 일」이 안 보였다).
   - **러너 진행 1줄** — 러너가 도는 동안 항상 켠다. `ops/watch-current.sh ""` 로 키를 읽고 `WATCH_MAX_MIN=120 ops/watch-current.sh "<키>"` 를 백그라운드로 띄우며
     제목에 **스토리 번호·단계·모델·몇 번째인지**를 직접 적는다. 모델은 일지의 `[MODEL-ROUTE] … model=` 값과 표시기가 찍은 판을 그대로 쓴다(추측 금지).
     제목은 시작할 때 고정되므로 표시기는 스토리·단계·작동 여부가 바뀌면 한 줄 찍고 스스로 끝난다. 그때 새 키로 제목을 바꿔 다시 띄운다(매분 알림 금지).
   - **반영 줄 1줄** — 러너 틈에 넣을 반영이 있을 때만. `ops/gap-queue.sh add` 로 줄에 넣고 `ops/gap-queue.sh run` 하나를 백그라운드로 띄운다. 도는 중에 `add` 해도 그 `run` 이 집어 간다.
   - 정체 감시·틈 대기·lock 감시를 **따로 띄우지 않는다** — 정체는 러너 진행 줄이, 틈 대기는 반영 줄이 맡는다.
4. **실제로 만드는 작업(하위 작업자·검토 작업)은 각자 한 줄로 띄운다** — 위 두 줄에 합치지 않는다.
5. **감시·대기에는 시한과 「시한이 지나면 할 일」을 둔다.** 러너 진행 줄은 작동중에 일지와 러너 폴더 파일이 모두 20분 그대로면 `⚠ 정체 의심` 을 찍고 계속하고, 40분 그대로이고 러너 아래 프로그램도 일하지 않으면(긴 품질 검사는 파일을 안 써도 멈춤이 아니다) `🔴 멈춘 것으로 본다 — 사람 확인 필요` 를 찍고 끝나 창을 깨운다. 🔴 로 끝난 뒤에는 원인을 확인하고 나서 다시 띄운다.
   변화 없이 `WATCH_MAX_MIN` 이 지나거나 반영 줄이 「시한 끝」 으로 끝나면(기본 48시간) 다시 띄운다. 반영 줄이 ⚠·🔴 로 끝나면 `gap-queue.sh list` 와 `gap-apply.log` 를 보고 `retry` 또는 `remove` 한다.
6. **새 창에 넘기는 지시문에도 이 규칙과 「진행 표시기 먼저 켜기」를 적는다.**

## 수동 스토리 완료

“Story 4-1부터 4-4까지 마무리”, “11-2,11-3 create-dev-review”, “dev-review만”도 이 스킬로 처리한다.
먼저 실제 git worktree로 격리하고 프로젝트 설치본에서 sprint 키를 해석하고 done은 제외한다. 의존성이 해결되지 않은 스토리는 계획에서 보류한다.

```powershell
node tools/auto/finish-stories.mjs --from 4-1 --to 4-4 --dry-run
node tools/auto/finish-stories.mjs --from 4-1 --to 4-4
node tools/auto/finish-stories.mjs --stories 11-2,11-3 --stages dev,review
```

수동 명령은 create → dev → QA·자동 수리 → 교차 제공자 review를 수행하며 commit/push는 기본 꺼짐이다.
CLI 인증이 만료되면 살아 있는 기존 엔진이 없는지 확인한 뒤 대화창에서 같은 순서를 직접 진행한다.
직접 진행도 독립 제공자 리뷰와 동일 품질 manifest를 요구한다. 독립 리뷰 제공자를 호출할 수 없으면
구현은 보존하고 `not-verified`로 남긴다. 같은 제공자의 다른 모델을 독립 리뷰로 대신하지 않는다.

## 필수 품질 정책

[QUALITY-GATES.md](references/QUALITY-GATES.md)가 검사 선택·증거·캐시 계약의 정본이다.
먼저 docs / fast / standard / api / auth-db / performance를 판정한다. docs에는 코드 검사 없음.
코드에는 typecheck·lint·영향 unit 및 변경 줄/분기 coverage 90%를 요구한다.
API에만 관련 integration, 인증·권한·DB·RLS에만 authorization/security, 성능 변경에만 performance를 실행한다.
필수 스크립트·실행 증거·새 정상/실패/경계 테스트가 없으면 완료·commit·push를 차단한다.
`--no-manifest`, `--integrity off`, 예전 `integrationGate.enabled: false`로 필수 정책을 끌 수 없다.

전체 unit/integration은 병렬 landing 후 한 번 실행한다. 문서-only landing에는 실행하지 않는다.
같은 커밋·지문·diff·검사 구현·설정의 성공 결과만 재사용한다. 같은 명령은 한 번 실행해 공유한다.
중앙 실행 시간이 기존보다 30% 이상 늘면 원인을 분석하고 검사 선택·캐시·병렬화를 조정한다.

신규 파일 구조적 건너뛰기 완화(2026-10-16 · 3-14 실사고): base 에 없던 검사 파일(`git cat-file` 실측)은 diff 전체가 「바뀐 줄」이라도 「고친 블록 안」 판정을 빼고 전이 영향 모듈과 같은 완화를 탄다.
승인표의 구조적 kind(armed-write-probe·fixture-env·duplicate-of-anon-baseline·not-verifiable-at-layer)와 `fixture-absent-covered-by-static`(coveredBy 가 같은 실행에서 통과할 때만)이 대상이다.
기존 파일을 바로 고쳐 건너뛴 블록이 diff 안이면 종전대로 막는다(4.16). 정본 = QUALITY-GATES.md 「Reviewed integration skip policy」.

## 통합·복구

[마이그레이션](references/MIGRATION.md)을 따른다. `engine/`과 그 안의 `runtime/`이 유일한 소스다.
프로젝트는 이 트리를 `tools/auto/`로 고정하며 전역 스킬의 존재를 실행 조건으로 삼지 않는다.
기존 상태·원장 파일명과 예약 작업 ID는 보존하고 구 schema를 읽어서 새 기록만
`batch-24-multiag/*`로 쓴다. 두 구 스킬의 운영 복구 자료는 `references/`로 이관했다.
역사 문서의 과거 모델/검사 정책보다 현재 SKILL.md와 QUALITY-GATES.md가 우선한다.

전역 중복 스킬 삭제는 통합 전체 회귀와 격리 설치 스모크가 모두 통과한 후 수행한다.
운영 설치는 lock 파일과 실제 runner PID가 모두 없는 배치 경계에서만 한다.
예약 작업을 잠시 비활성화하고 기존 스토리·로그를 그대로 보존한 상태로 검토 커밋의 도구만 반영한다.
라우팅·품질 테스트와 dry plan 성공 후 원래 활성 상태를 복구한다. 운영 원격 브랜치는 명시 승인 없이 push하지 않는다.
