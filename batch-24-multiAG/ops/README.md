# ops — 24시간 러너 운영 도구 (프로젝트 공용)

엔진(`engine/`)은 프로젝트에 설치되어 배치를 돌린다. 이 폴더는 **돌고 있는 러너를 사람·지휘 세션이 다루는 도구**다.
설치하지 않고 스킬 폴더에서 바로 쓴다 — 러너의 런타임 핀과 무관하므로 배치가 도는 중에 갱신해도 된다.

프로젝트 고유값은 스크립트에 없다. 전부 `AUTO_RUNNER_DIR`(러너 폴더)의 `tools/auto/auto.config.json` 에서 읽는다.

| 값 | 환경변수 | 설정 키 | 기본값 |
|---|---|---|---|
| 러너 폴더 | `AUTO_RUNNER_DIR` | — | 현재 폴더 |
| 상태 폴더 | `AUTO_BATCH_STATE_DIR` | `stateDir` | `~/.claude-auto/<project>` |
| 예약작업 이름 | `AUTO_RUNNER_TASK` | `watchdog.runnerTask` | `<project>-auto-slots` |
| 정본 스킬 폴더(감시자 재설치용) | `WD_CANONICAL_DIR` | `watchdog.canonicalDir` | 이웃 `claude-skills/batch-24-multiAG` → `~/.claude/skills/batch-24-multiAG` |
| 진단 세션 폴더(감시자) | `WD_PROJECT_DIR` | `watchdog.projectDir` | 러너 폴더 |

## 도구

| 파일 | 하는 일 | 바꾸는 것 |
|---|---|---|
| `watch-current.sh` | 지금 도는 스토리·단계·모델을 한 줄로. 바뀌면 찍고 끝난다(제목을 바꿔 다시 띄운다) | 없음 |
| `watch-progress.sh` | 진행 표시 + 정체 감지(20분 ⚠ · 40분 🔴 · 90분 자동 종료) | 없음 |
| `gap-apply.sh` | 라운드 경계에서 러너를 세우고 문서·설정 묶음을 적용·커밋한 뒤 재개. 예약 끄기·켜기·러너 정지·잔여물 보관·되돌림을 **매번 확인**하고, 확인하지 못하면 러너를 재개하지 않고 🔴 줄을 남긴다(종료 코드 3). **기본 = 분리 실행**: 본체를 1회성 예약작업 `<예약작업>-gap-apply` 로 넘기고 부른 셸은 바로 끝난다(대화 창이 닫혀도 같이 죽지 않음 · 진행 = `<상태>/gap-apply.log`). 대기 상한 기본 300분 | 러너 폴더 커밋 · 예약작업 끔/켬 · 1회성 예약작업 등록 |
| `engine-swap.sh` | 엔진 교체 표준 적용 스크립트 — `install.mjs --force` 뒤 정본과 지문 전수 비교. 시험은 틈 밖(정본 폴더)에서 미리 | 러너 `tools/auto` |
| `engine-sync-check.mjs` | **반영 확인** — 러너 `tools/auto` 엔진 지문을 정본과 전수 비교 + 교체 뒤 감시자 일지에 「예약 꺼짐 점검」 줄 확인(끝 0 = 반영됨 · 1 = 다름 · 3 = 다음 감시자 회차 대기) | 없음 |
| `gap-apply.sh --hold` | 경계에서 세우기만(릴리스 준비) | 예약작업 끔 |
| `stop-runner-tree.ps1` | **이 러너 폴더의** 프로세스 트리만 종료하고 남은 수(`remaining=`)를 알린다. 이름이 같은 다른 프로젝트의 러너·표시기 셸은 잡지 않는다 | 프로세스 종료 |
| `run-hidden.ps1` | 예약작업용 숨김 기동 래퍼(슬롯·감시자 공용) | 없음 |
| `cfg.mjs` | 설정 값 읽기 · 런타임 핀 재기록(위 도구가 부른다) | 핀 파일 |

## 새 프로젝트에 붙이는 순서

1. 프로젝트 루트에서 `node ~/.claude/skills/batch-24-multiAG/install.mjs --force` — 엔진이 `tools/auto/` 에 깔린다.
2. `tools/auto/auto.config.json` 에 `project` · `stateDir` · `epicOrder` 를 적는다. 예약작업 이름을 기본값과 다르게 쓰면 `watchdog.runnerTask` 도.
3. 러너 전용 복사본(clone)을 하나 둔다 — 사람이 쓰는 폴더와 같은 폴더에서 배치를 돌리면 서로의 변경을 쓸어 담는다.
4. 윈도우 예약작업 2개를 `run-hidden.ps1` 로 등록한다: `<project>-auto-slots`(30분 · `run-night.mjs --auto-plan`) · `<project>-watchdog`(30분 · 슬롯과 엇갈리게 · `watchdog.mjs`).
   둘 다 「배터리 전원이면 시작 안 함」·「배터리로 바뀌면 중지」를 끈다.
5. 대화 창에서 러너를 지켜볼 때는 `watch-current.sh ""` 로 키를 읽고 Monitor 로 `watch-current.sh "<키>"` 를 띄운다.

## 엔진 교체와 반영 확인 (2026-12-20)

12-19 감시자 복구판이 세 러너에 들어가지 않은 경위: 교체 스크립트가 「이번 수리」만 grep 으로 확인했고(설치본이 갱신되기 전에 깐 클론은 옛 감시자 그대로),
BarosOne 은 새 판을 깐 뒤 틈 안에서 돌린 시험이 3시간 뒤 실패해 되돌림이 옛 판으로 돌려놓았다(그동안 예약은 꺼진 채).

1. 정본(스킬 폴더)에서 엔진 시험을 **먼저** 돌린다 — 틈 안에서 오래 걸리는 시험을 돌리지 않는다.
2. `AUTO_RUNNER_DIR=<러너> bash gap-apply.sh --go <스킬>/ops/engine-swap.sh "chore(engine): <판> 설치"` (분리 실행이 기본).
3. 적용이 끝나면(`gap-apply.log` 「완료 — 재개」) `node <스킬>/ops/engine-sync-check.mjs --runner <러너>` — 끝 3 이면 30분 뒤 다시. 끝 0 이 「반영됨」이다.

## 「사람 필요」 표시 파일 계약 — `<상태 폴더>/needs-human.json` (2026-12-20)

텔레그램 경보는 👤 결정으로 끊었다(복구하지 않음). 러너가 **멈췄고 스스로 못 살아나는** 경우를 감시자가 이 파일에 남기고,
총괄 관리자(별도 창 · 읽기 계약 = 갈래 `auto/2026-12-20-orchestrator-plan` 의 `docs/briefs/orchestrator-2026-12-20/PLAN.md` 5절 O1)가 읽어 Claude 앱 푸시로 보낸다 — 읽는 쪽은 이 스킬 밖이다.

| 항목 | 규칙 |
|---|---|
| 쓰는 쪽 | `watchdog.mjs` 단독(30분마다). 엔진의 다른 실패를 더할 때도 별도 실패 파일에 남기고 감시자가 모아 쓴다 |
| 쓰기 방식 | **매 회차 통째로 다시 쓴다**(임시 파일 → 이름 바꾸기). 항목이 없어도 쓴다 — `writtenAt` 이 감시자 심박이다(90분 넘게 낡으면 읽는 쪽은 「경보 경로 고장」으로 본다) |
| 해소 | 파일은 새것인데 그 항목이 사라짐. **파일은 지우지 않는다**(파일 없음 = 미설치) |
| 항목 id | `project:kind:since` — 같은 고장은 회차가 바뀌어도 같은 id(`since` = 처음 꺼짐을 본 시각). 읽는 쪽은 id 당 한 번 알린다 |
| 지금 쓰는 항목 | `runner-stopped` 하나 — 예약이 꺼진 채 살아 있는 주체가 없어 경보 판정이거나, 되살리기를 시도했는데 켜짐(Enabled=True · Ready/Running)을 확인하지 못함 |

```json
{
  "schema": "needs-human/1",
  "producer": "watchdog",
  "version": "2026-12-20",
  "writtenAt": "2026-12-20T02:21:38.000Z",
  "items": [
    {
      "id": "baroone:runner-stopped:2026-12-20T01:21:38.000Z",
      "project": "baroone",
      "at": "2026-12-20T02:21:38.000Z",
      "kind": "runner-stopped",
      "since": "2026-12-20T01:21:38.000Z",
      "severity": "high",
      "evidence": "watchdog.log 「예약 꺼짐 점검 — alert · 예약이 75분째 꺼져 있고 살아 있는 주체가 없음(끈 주체 표식 없음)」 · 예약 baroone-nonstop",
      "ask": "baroone 러너가 멈췄고 스스로 다시 켜지 못합니다 — … 러너 폴더 상태를 확인한 뒤 Enable-ScheduledTask baroone-nonstop 해 주세요(일부러 세운 것이면 상태 폴더에 runner-paused 파일)."
    }
  ]
}
```
- 시각은 UTC ISO 문자열. `ask` 는 사람에게 그대로 보여도 되는 한국어 한 문장이다.
- 새 `kind` 를 더할 때는 `schema` 를 올리지 않는다(읽는 쪽은 모르는 `kind` 도 `ask` 를 그대로 알린다). 필드를 빼거나 뜻을 바꿀 때만 `needs-human/2`.

## 실사고에서 나온 규칙

- **틈은 lock 부재가 아니라 라운드 경계다.** 연속 실행 루프는 lock 을 놓지 않는다.
- **gap-apply 를 대화 창 셸의 자식으로 돌리지 않는다**(12-18 세 러너 합계 약 74시간 정지). 기본 분리 실행을 쓰고 `--foreground` 는 시험에만.
- **러너가 도는 동안 러너 폴더·기준 갈래(main)에 쓰지 않는다.** 커밋 가드가 원격 변화를 워커 푸시로 오인해 멈춘다.
- **`tools/auto/` 를 바꾼 커밋 뒤에는 런타임 핀을 다시 적는다.** 안 하면 다음 슬롯이 「핀 불일치」로 조용히 선다(`gap-apply.sh` 가 한다).
- **적용 스크립트는 사본에서 먼저 검산한다.** 셸 큰따옴표 문자열 안의 역따옴표는 명령으로 실행된다.
- **스토리 문서의 「선행」 줄에 `숫자-숫자` 꼴(예: T14-1)을 쓰지 않는다.** 편성기가 선행 스토리로 읽어 편성에서 뺀다.
- **감시에는 시한과 「시한이 지나면 할 일」을 둔다.** 라운드가 시한보다 길면 `적용 생략` 으로 끝나니 다시 건다.
- **비밀값(토큰·키)은 상태 폴더에 두고 저장소에 넣지 않는다.** 워커 환경에서는 원격 인증 수단을 지운다.
