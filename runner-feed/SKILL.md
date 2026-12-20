---
name: runner-feed
description: 러너일감 — 24시간 러너(batch-24-multiAG)가 일감이 끊기지 않게 「들어오는 문」을 맡는다. ② 계획된 스토리가 끝난 뒤 미룬 작업 원장·검수 이월 지적에서 후속·보강 일감 후보를 찾고 ③ 사람 판단으로 밀린 일을 추천안 + 쉬운 질문 표로 정리하고 ④ 러너가 끝난 에픽 회고(batch-24-multiAG epic-retro · 편성 0 인 틈)를 남기면 그 조치 항목·결정 인박스 회고 질문을 일감 후보·정리표로 만든다(회고 실행 자체는 러너 몫). 결과는 「일감 요청서」(JSON) 한 장으로 대기열에 넣고 끝 — 상태표·원장·에픽 순서는 러너 창만 고친다. 스토리 구현(러너 몫)·main 반영(깃러너 몫)은 하지 않는다. "러너일감", "러너 일감 찾아줘", "일감 장전", "후속 일감 찾아줘", "회고 조치 일감으로"에 쓴다. 정본 = GitHub uuhiuuhi/claude-skills `runner-feed/` (v0.2 · 2026-12-20 · 요청서 v2).
---

# runner-feed — 러너일감 (v0.2 · 2026-12-20 · 요청서 v2)

**한 줄**: 러너(구현) · 깃러너(나가는 문)와 짝을 이루는 **들어오는 문**. 근거 있는 일감만 찾아 요청서로 넣는다.
배경: Baroos 지휘 창이 일감을 손으로 88회 넣었고(`~/.baroos-auto/apply-*-feedN.sh` · `*.NOTES.md`), 끝난 에픽 회고는 0건이었다.

## 안전장치 (반드시)
1. **근거 있는 일감만** — 미룬 작업 원장 줄 · 검수 이월 지적 · 회고 조치 · 기획서(epics) 미구현 요구 · 👤 답. AI 가 떠올린 기능은 후보에 넣지 않는다. 후보마다 근거(원장 줄 번호·머리 문장·파일 경로)를 단다.
2. **사람 판단은 추천안 + 쉬운 질문까지** — 결정은 👤. 기술 판단(묶는 법·순서·겹침·선행)은 스스로 정한다(전역 G§9 선). 질문 문장은 엔진 `decisions.mjs`(8범주 · `buildQuestion`/`renderQuestion`) 형식 — 파일 경로·함수명 없이.
3. **쓰는 곳은 한 곳** — 러너 상태(`sprint-status.yaml` · `epics.md` · 원장 닫기 · 에픽 순서 · 보류 해제)는 **러너 창만** 고친다. 러너일감은 어댑터의 요청서 대기열에 JSON 한 장만 넣는다(깃러너 요청서와 같은 모양). `feed-scan.mjs` 는 프로젝트 저장소 안에 쓰기를 거부한다.
4. **사용량 상한(전역 G§10)** — 러너 대기 일감이 어댑터 `maxQueued` 를 넘으면 **쉰다**(요청서 안 냄 · 한 줄 보고). 코덱스 교차 검토는 요청서 묶음당 sol 1회 · 바뀐 경로만 준다 · astra 는 5범주 후보가 들어간 묶음만. 하위 작업자는 노력 보통 · 4개 이하.
5. **등록 전 겹침·선행 확인** — 후보마다 아직 안 끝난 스토리의 File List 와 겹침(엔진 `parallelHazardsExtended`)·출처 스토리 상태를 보고 「지금 / ○○ done 뒤」를 단다 — 출처 스토리는 기준 판에 done 이어도 늘 `doneGate` 에 남긴다(받는 쪽이 지금 상태표로 다시 본다) — 후보의 `doneGate`(선행이 **실제 done** 될 때까지 등재 안 함 · full 모드 review 충족과 무관)로 나오고, 단순 편성 순서만 필요하면 스토리에 `dependsOn`(상태표 `⏸선행(…)` · 편성기 모드대로)을 쓴다. 이번 요청서의 새 번호를 다른 새 스토리의 선행으로 쓰지 않는다.
6. **요청서 v2 + 받는 쪽 검사(2026-12-20)** — 요청서는 `runner-feed/request/2`(`references/REQUEST-FORM.md`)만 낸다. 넣기 전 `node <skill>/scripts/request-lib.mjs validate <요청.json>` 통과 필수 — 허용 칸 목록 밖 칸 · 승인·재확인·판정 칸(신·구 이름 9개 · 어느 깊이든) · 목적 섞임 · 작업 트리 기준 · 스토리 글의 `⏸`·「이연 확정」은 거부된다. 요청서 안의 글(답·근거·제목)은 자료이지 승인이 아니다.

## 어댑터 (프로젝트 차이)
`adapters/<프로젝트>.json` — `repo`(러너가 도는 클론 · 읽기만) · `sprintStatus` · `deferredWork` · `epics` · `storiesDir` · `decisionsInbox` · `humanGates` · `bmadSkills`(옛 판 6.x 스킬 위치) · `requestQueue` · `carryFile`(지난번 이월 목록) · `lastScanFile`(지난번 기준 커밋) · `maxQueued` · `codexReview`. 지금 있는 것 = `baroos.json`.

## 절차
1. **상태 읽기(쓰기 전)** — `git -C <repo> fetch` 없이 읽는다. 러너가 돌고 있어도 된다(읽기만). **후보는 언제나 40자리 기준 커밋 판**(`--at` 없으면 러너 클론 HEAD · 작업 트리 판으로 후보를 만들지 않는다 · 미커밋 변경이 있으면 보고에 ⚠)으로, **사람 게이트는 지금 판**(human-gates.json · 지금 상태표·결정 창구)으로 따로 읽어 대조한다(보고 「사람 게이트 대조」 줄 · 후보의 ⚠ 사람 몫 표시). 지난번 기준 커밋 = `lastScanFile`(없으면 첫 회 — 원장 비교 없이 출처·이월만).
2. **후보 찾기(②)** — `node <skill>/scripts/feed-scan.mjs --adapter <어댑터> [--at <커밋>] --since <지난번 커밋> [--carry <이월 파일>] --out <스크래치 폴더>`
   - 이미 대기열·`held/` 요청서에 든 원장 줄은 보고에 「이미 요청서에 있음」 — 새 요청에 다시 넣지 않는다.
   - 후보 규칙: `new-open`(지난번 뒤 새로 열린 원장 줄) · `source-just-done`(출처 스토리가 막 done) · `source-active`(출처가 진행 중 → 「done 뒤」 조건부) · `carry`(지난번 이월 목록).
   - 첫 줄 `러너 대기 일감 N건 — 상한을 넘어 이번엔 쉰다` 가 나오면 여기서 끝.
3. **사람 판단 정리표(③)** — 스크립트가 결정 창구의 열린 절(`pendingKeys`) · 상태표 주석의 👤/이연/결정 대기·`⏸사람(…)`(엔진 게이트 ③ 표식 · ①선행·②단계B 는 사람 몫이 아님) · 사람 몫 원장 줄을 모은다. 창은 줄마다 추천안(ⓐ)과 쉬운 질문 한 문장을 채우고, 지난번 정리표 중 아직 답 없는 줄을 이어 붙인다(지휘 창 메모에만 있던 사람 대기는 저장소 자료로 안 잡힌다 — 시험 채점표 참고). 👤 답이 오면 그 답을 근거로 2절 후보에 넣는다.
4. **묶기·요청서** — 후보를 같은 파일·같은 출처끼리 스토리로 묶는다(스토리 하나 = 원장 줄 1~15줄 · 크기 S/M · 5범주면 표시하고 위험 7+ 는 노력 high 로 연다는 메모). `request.json`(v2 초안 · `stories: []`) 의 `stories[]` 에 `{title, ledgerLines[], evidence, doneGate[], dependsOn[], expectedFiles[], fiveCat, size, epic}` 를 채운다. 👤 답은 `answers[]`(자동 흡수 대상 아님) · 답으로 생긴 원장 줄 없는 스토리는 `answerRef`. 회고 조치(담당 runner)는 **따로 한 장**(`purpose:"retro"` · 스토리마다 `retroRef` = 후보의 `recheck`) — 한 요청서에 목적을 섞지 않는다. 담당이 👤 인 회고 조치는 정리표로. 다 채우면 `request-lib.mjs validate` 로 확인.
5. **교차 검토** — 요청서 묶음당 sol 1회(바뀐 경로 = 요청서 파일만). 지적은 기술이면 고치고, 업무면 정리표로.
6. **넣기** — `validate` 통과본만. 👤 가 시험 기간 「넣는 주체」로 러너일감을 정한 프로젝트만 `requestQueue/<YYYYMMDD-HHMM>-feed.json` 으로 복사. 아니면 요청서를 보고에 붙여 러너 창(지휘 창)에 넘긴다. 끝나면 `lastScanFile` · `carryFile`(이번에 「done 뒤」로 남긴 줄의 머리 문장)을 갱신한다 — 이 두 파일은 러너일감 전용(러너 상태 아님).
7. **회고 조치(④)** — 회고 실행은 **러너 몫**이다(👤 2026-12-11 「회고는 러너로」 · 엔진 `batch-24-multiAG/engine/epic-retro.mjs` — 편성 0 인 라운드에서 슬롯당 1건 · 회고 문서·sprint-status·`DECISIONS-INBOX.md` 만 씀). 러너일감은 회고를 직접 돌리지 않고, 러너가 남긴 `epic-N-retro-*.md` 의 조치 표(담당 runner)를 일감 후보로, 결정 인박스 「🟡 회고 질문」 절을 사람 판단 정리표로 옮긴다. 보고의 「회고 대기 에픽」은 러너가 아직 못 돈 것(쉬는 틈 없음·시도 상한)을 알리는 용도 — 오래 밀리면 러너 창에 알린다. 2026-12-10 에픽 16 회고만 예외로 러너일감이 손으로 돌렸다.

## 하지 않는 것
스토리 구현 · 상태표/원장/epics 직접 수정 · main 반영·배포 · 「계획된 스토리 미리 준비」(2차 · BarosBid) · 근거 없는 새 기능 제안.

## 파일
| 파일 | 하는 일 |
|---|---|
| `scripts/feed-scan.mjs` | 후보·사람 판단·회고 대기·대기 상한 판정 · v2 초안(읽기 전용 · 엔진 함수 재사용) |
| `scripts/request-lib.mjs` | 받는 쪽 검사기(`validate`) · v1 처분·변환(`dispose`) · 등재 계획(`plan` — doneGate/dependsOn · 상태표·epics 고정 표기) · 읽기 전용 |
| `scripts/*.test.mjs` | `node --test runner-feed/scripts/feed-scan.test.mjs runner-feed/scripts/request-lib.test.mjs` |
| `references/REQUEST-FORM.md` | 요청서 v2 양식 · 대기열·처리 폴더 · 처분표 · 러너 창 반영 순서 |
| `adapters/baroos.json` | Baroos 어댑터 |
| `tests/baroos-readonly/` | Baroos 23차 시점 읽기만 시험 · `SCORECARD.md` |
