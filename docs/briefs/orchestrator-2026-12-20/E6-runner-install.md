# E6 — BarosOne 회고 막힘 수리 · 러너 창이 할 일

작성 2026-12-21 · 대상 = BarosOne 러너 창(러너 클론 `C:\Projects\baros-runner` · 상태 폴더 `C:/Users/user/.baroone-auto`).
이 문서는 안내만 한다 — 설치본·클론은 러너 창이 고친다(PLAN 2절 불변식 9).

## 왜 막혔나
1. 엔진은 편성할 스토리가 0건인 라운드에서만 회고를 돌렸다. BarosOne 은 2026-12-11 뒤로 편성 0 틈이 없었다.
2. BarosOne 러너 클론 `.claude/skills` 에 `bmad-retrospective` 스킬이 없다(2026-12-21 확인: `baroone-design` · `bmad-code-review` · `bmad-create-story` · `bmad-dev-story` 뿐).

회고 대기 에픽 = 1, 3, 4, 7, 8, 9, 13, 14, 15, 16, 19 (11개 · research-inside.md A3).

## 엔진이 바뀐 것 (claude-skills `batch-24-multiAG/engine`)
- `auto.config.json` 의 `retro.daily.enabled`(기본 꺼짐)를 켜면 편성이 있는 라운드에서도 하향 동기 뒤·편성 전에 하루 1건 회고를 돌린다.
- 편성 0 경로와 새 경로가 상태 폴더 `epic-retro.json` 의 같은 일일 기록 `daily: { date, runs }` 로 하루 상한(`retro.daily.max` · 기본 1)을 함께 지킨다.
- 스킬이 없으면 시도를 소모하지 않고 `⚠ 에픽 회고 건너뜀 — bmad-retrospective 스킬을 찾을 수 없다…` 한 줄만 찍는다(`retro.daily.enabled` 를 켠 프로젝트만 · 끈 프로젝트는 스킬 확인을 하지 않는다 = 종전 동작).
- 설정을 켜지 않은 프로젝트(Baroos · BarosBid)는 동작·기록 파일이 종전과 같다.

## 순서 (세 단계 · 순서대로)

### 1. 설치본 반영 — E0·E1 교체 다음 차례 gap-apply
- E0·E1 설치 요청(2026-12-20 전달)이 끝난 다음 차례에, 러너가 쉬는 틈에 기존 gap-apply 절차로 이 판의 `batch-24-multiAG` 를 반영한다. 실행 중 덮어쓰기 금지.
- 바뀐 엔진 파일 = `engine/epic-retro.mjs` · `engine/run-night.mjs` (시험 `engine/epic-retro.test.mjs` · 설명 `SKILL.md`).
- 고정판(런타임 핀)을 쓰는 러너는 평소 교체 절차대로 핀을 갱신한다.
- 이 단계만 하고 2·3 을 안 하면 BarosOne 은 종전과 같다(설정을 켜기 전에는 스킬 확인도 하지 않는다 — 3단계(설정 켜기)는 2단계(스킬 설치) 뒤에 한다).

### 2. BarosOne 러너 클론에 회고 스킬 설치 — **커밋까지**
- 회고 작업자는 러너 갈래 HEAD 로 만든 임시 워크트리에서 돈다. 그래서 스킬 폴더는 **러너 갈래에 커밋돼 있어야** 보인다(클론에 폴더만 복사해 두면 작업자에게 안 보이고, 엔진도 「스킬 없음」으로 판정한다).
- 넣을 자리: `C:\Projects\baros-runner\.claude\skills\bmad-retrospective\` (최소 `SKILL.md`).
- 참고 경로(복사 원본 후보 · 러너 창이 판단): Baroos 러너 클론 `C:\Projects\jng-os-runner\.claude\skills\bmad-retrospective\` (`SKILL.md` · `customize.toml`). BarosOne 의 BMad 판이 Baroos 와 다르면 BarosOne 쪽 BMad 설치 도구로 같은 스킬을 받는 편이 맞다 — 다른 `bmad-*` 스킬(`bmad-dev-story` 등)과 같은 판으로 맞출 것.
- 엔진 지시문이 스킬에 기대하는 것(`engine/epic-retro.mjs` `buildRetroPrompt`): `/bmad-retrospective <에픽 번호>` 로 불리고 · 회고 문서 `_bmad-output/implementation-artifacts/epic-N-retro-YYYY-MM-DD.md` · `sprint-status.yaml` 의 `epic-N-retrospective:` 줄 하나만 done · `DECISIONS-INBOX.md` 수정. 이 세 파일 밖을 건드리면 엔진이 커밋하지 않고 버린다.
- 반영 길: 스킬 폴더는 프로젝트 파일이므로 BarosOne 의 평소 길(작업 갈래 → main → 러너 하향 동기)로 넣는 것이 깔끔하다. 러너 갈래에 직접 커밋해도 엔진은 인식한다.
- 확인(읽기만): `git -C C:/Projects/baros-runner ls-tree --name-only HEAD -- .claude/skills/bmad-retrospective/SKILL.md` 가 그 경로 한 줄을 찍으면 된 것.

### 3. BarosOne 설정에서 `retro.daily` 켜기
- 파일: `C:\Projects\baros-runner\tools\auto\auto.config.json` — 지금 `retro` 칸이 없다. 아래를 더한다.

```json
"retro": { "daily": { "enabled": true } }
```

- 하루 상한을 늘리려면 `"retro": { "daily": { "enabled": true, "max": 2 } }`. 기본 1건이면 11개 에픽에 11일쯤 걸린다 — 회고 1건이 최대 25분(작업자 상한)을 스토리 작업 앞에서 쓰므로, 빨리 털고 싶으면 2~3 으로 올렸다가 다 끝나면 내리는 것을 권한다(러너 창 판단).
- 켠 프로젝트는 편성 0 경로도 이 하루 상한을 따른다(종전엔 편성 0 슬롯마다 1건).

## 반영 뒤 확인
| 볼 것 | 기대 |
|---|---|
| `slots.log` | `· 에픽 N 회고 작업자 시작(임시 워크트리)` → `✔ 에픽 N 회고 커밋 <sha>` 가 하루 1번 |
| `C:/Users/user/.baroone-auto/epic-retro.json` | `"N": { attempts, last, doneAt, sha }` 와 `"daily": { "date": "<오늘>", "runs": 1 }` |
| 러너 갈래 최신 커밋 | `chore(retro): 에픽 N 회고 — 러너 비대화형 (opus · <날짜>)` · 바뀐 파일 = 회고 문서 · sprint-status.yaml · (있으면) DECISIONS-INBOX.md |
| 같은 날 다음 라운드 | 회고 작업자가 다시 뜨지 않는다 |

PLAN E6 완료 기준 「회고 1건 실행 기록」은 위 표의 첫 성공 1건이다.

## 잘 안 될 때
| 로그 | 뜻 | 할 일 |
|---|---|---|
| `⚠ 에픽 회고 건너뜀 — bmad-retrospective 스킬을 찾을 수 없다` | 2단계가 안 됐거나 커밋이 안 됨 | 2단계 확인 명령 |
| `· 에픽 회고 건너뜀 — state-unreadable: …` | 상태 폴더 `epic-retro.json` 이 깨져 읽지 못함(상한이 풀리지 않게 회고만 멈춤 · 편성은 계속) | 파일을 열어 고치거나 지운다(지우면 시도·일일 기록이 0 부터) |
| `· 에픽 회고 건너뜀 — prep: …` | 임시 워크트리·깃 차단막 준비 실패(작업자를 못 띄움 · 시도 소모 없음) | 뒤 문구(갈래·워크트리 오류) 확인 — 다음 라운드가 다시 시도 |
| `· 에픽 회고 건너뜀 — near-midnight` | 자정까지 35분(상한 25 + 정리 10)이 안 남음 | 없음 — 다음 날 |
| `· 에픽 회고 건너뜀 — all-attempted` | 대기 에픽이 전부 시도 상한(2)이거나 오늘 이미 시도 | 실패 원인을 고친 뒤 `epic-retro.json` 의 그 에픽 `attempts` 를 러너 창이 낮춘다 |
| `⚠ 에픽 N 회고 실패 — outside-allowed / no-retro-doc / sprint-…` | 스킬이 허용 세 파일 밖을 건드렸거나 문서·상태 줄을 안 씀 | 스킬 판이 엔진 지시문과 맞는지 확인(위 2단계 「기대하는 것」) |
| `⚠ 하루 1회 회고 단계 예외` · `⚠ 에픽 회고 단계 예외` | 회고 단계 안의 예외 — 편성은 계속됨 | 메시지 보고 원인 확인 |

## 되돌리기
- 끄기 = `retro.daily` 칸을 지우거나 `"enabled": false` → 종전(편성 0 일 때만)으로 돌아간다. 엔진 교체는 필요 없다.
- 회고 전체 끄기 = `"retro": { "enabled": false }`.
- `epic-retro.json` 의 `daily` 칸은 남아 있어도 꺼진 동안엔 읽지 않는다.
