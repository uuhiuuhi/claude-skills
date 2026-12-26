# 일감 요청서 양식 v2 (runner-feed/request/2 · 2026-12-20)

러너일감 · 다른 창(중요작업·역할별테스트·라스트점검 · 👤 2026-12-26) · 권한 단계가 오른 뒤의 총괄이 만들고, **받는 쪽이 검사한 뒤 러너 창이 반영**한다(뒤에 E3 엔진 흡수로 바뀌어도 검사기는 같다).
받는 쪽 검사기 = `node runner-feed/scripts/request-lib.mjs validate <요청.json> [--project <이름>]` — **허용 칸 목록 방식**(목록 밖 칸은 전부 거부). 검사 경로(일반/총괄)는 **파일이 든 폴더**로 정한다(`queue-orch/` = 총괄 · `queue/` = 일반 · 그 밖의 폴더(초안)만 `--channel` 을 따름 · 옵션이 폴더와 다르면 거부). 원문 글자도 훑어 **같은 칸 이름 중복**·escape 로 적은 승인 칸을 거부한다.
v1(`runner-feed/request/1`)은 더 내지 않는다 — 들어온 v1 은 아래 「처분표」대로 변환·보류한다.

## 대기열과 처리 뒤 폴더 (`<상태>/runner-feed/` 아래 형제 폴더로 통일)
| 폴더 | 누가 넣나 | 뜻 |
|---|---|---|
| `queue/` | 러너일감 + 다른 창(중요작업·역할별테스트·라스트점검) | 일반 요청(`origin` = `runner-feed`·`important-work`·`role-test-together`·`last-check` 중 넣는 창의 것) · 이름 순서대로 · **러너 창은 한 장을 상태표·epics 에 반영한 뒤 다음 장을 `plan` 한다**(둘을 먼저 `plan` 하면 같은 보고서 항목 중복을 못 잡는다) · **다른 창의 파일 이름 = `<id>.json`**(다르면 `validate`·`dispose`·`plan` 이 거부 · `queue/` 밖 초안은 이름을 안 본다 · 러너일감 파일은 종전대로 `<YYYYMMDD-HHMM>-feed.json`) · 같은 이름 파일이 이미 있으면 **덮어쓰지 않고** `id`·파일 이름의 시각을 함께 1분 늦춘다 |
| `queue-orch/` | 총괄(권한 1단계 이상) | 총괄 요청(`origin:"orchestrator"`) — **출처는 폴더로 정한다**(자기 신고 아님 · PLAN 불변식 5) |
| `done/` | 러너 창(뒤에 E3) | 처리 끝(받아서 반영함 · 답만 기록함) — BarosOne 의 옛 `queue/done/` 은 여기로 옮긴다 |
| `held/` | 〃 | 보류(사유 한 줄) — 기준 불명 v1 · 사람이 볼 양식 밖 칸 등 |
| `rejected/` | 〃 | 거부(사유) — 승인 칸 · 혼합 · 빈 요청 · 검사 실패 |
| `frozen/` | E3 | 권한 단계가 내려가 멈춘 총괄 요청(👤 재승인 전 흡수 안 함) |

같은 자리의 파일 `retro-requested.txt` = **회고 조치 처리 이력**(러너일감 전용 · **이 자리·이 이름 고정** — 어댑터 `retroRequestedFile` 에 다른 경로를 적으면 거부 · 링크면 거부) — 한 줄 = `프로젝트<탭>회고 문서#에픽#조치 번호#내용 지문<탭>요청 id<탭>시각`. retro 요청서를 `queue/` 에 넣은 뒤 `node runner-feed/scripts/feed-scan.mjs --adapter <어댑터> --record-retro <queue/ 안 그 파일>` 이 적는다(**`queue/` 에 실제로 든 파일만** · 받는 쪽과 같은 원문 검사(`dispose` — 중복 칸 포함) 통과한 retro 목적만 · 다시 읽고 (프로젝트·키) 중복을 뺀 전체를 임시 파일에 쓴 뒤 이름 바꾸기로 교체 · 잠금 없음 — 러너일감 창 하나만 쓴다). 이력 **또는 `queue/`·`held/`·`done/` 의 retro 요청**에 있는 조치는 다음 스캔에서 후보로 다시 나오지 않는다(이력 기록 전에 끊겨도 재등장·중복 흡수 없음). 대기열 파일을 하나라도 못 읽으면 그 회 회고 조치 후보는 「보류(조회 불완전)」.

## 모양
```json
{
  "schema": "runner-feed/request/2",
  "id": "feed-2026-12-20",
  "project": "Baroos",
  "origin": "runner-feed",
  "purpose": "feed",
  "createdAt": "2026-12-20T05:00:00.000Z",
  "basis": { "repo": "C:/Projects/jng-os-runner", "at": "<40자리 커밋>", "since": "<40자리 커밋>", "gatesAt": "<지금 사람 게이트를 읽은 ISO 시각>" },
  "stories": [
    {
      "title": "영향 범위 래퍼 꼬리 4 — 2.62 관찰 6줄",
      "ledgerLines": [35, 36, 37, 38, 39, 40],
      "evidence": "deferred-work.md 「Deferred from: Story 2.62」 6줄",
      "doneGate": ["2-62"],
      "dependsOn": [],
      "expectedFiles": ["tools/qa/test-affected.mjs"],
      "fiveCat": "배포 안전장치",
      "size": "M",
      "epic": 2,
      "notes": "…"
    }
  ],
  "answers": [ { "id": "a1", "topic": "Q11 로그인 유지 시간", "answer": "최대 8시간", "result": "value-confirmed", "at": "2026-12-20", "ref": { "fingerprint": "1cafdb9369" } } ],
  "humanQuestions": [ { "title": "…", "category": "product-intent", "fingerprint": "…" } ],
  "reference": { "candidates": [ "…feed-scan 원본 후보…" ], "retroActions": [ "…" ], "gateCheck": { "…": "…" } }
}
```

## 칸 (이 밖은 거부)
| 칸 | 필수 | 뜻 · 규칙 |
|---|---|---|
| `schema` | ✅ | `runner-feed/request/2` |
| `id` | ✅ | 영문·숫자·`.-_` 1~80자 — 요청서마다 고유(생성기 기본 = `feed-YYYYMMDD-HHMMSS`) · **다른 창(중요작업·역할별테스트·라스트점검)은 `<YYYYMMDD>-<HHMM>-<origin>`** 또는 그 뒤에 `-<소문자·숫자·하이픈 꼬리>`(예 `20261226-1010-last-check` · `20261226-1010-important-work-crm` · 가운데 글자는 그 요청의 `origin` 과 같아야 함 · 아니면 거부) |
| `project` | ✅ | 어댑터 프로젝트 이름(`Baroos`·`BarosOne`·`BarosBid`) |
| `origin` | ✅ | `queue/` = `runner-feed`·`important-work`·`role-test-together`·`last-check` 만 · `queue-orch/` = `orchestrator` 만(폴더와 다르면 거부) |
| `purpose` | ✅ | `feed`(근거 있는 일감 — 다른 창의 요청서도 이것) · `refill`(바닥 보충 — 받는 쪽이 바닥을 다시 계산 · 러너일감만 · 다른 창 금지) · `retro`(회고 조치 — 러너일감 경로만 · 다른 창·총괄 금지) · 그 밖 거부 · **한 요청서에 한 목적**(섞이면 거부) |
| `createdAt` | ✅ | ISO 시각 |
| `basis.at` | ✅ | **40자리 커밋** — 작업 트리·`(+working-tree)`·짧은 번호 금지 |
| `basis.since` · `basis.repo` · `basis.gatesAt` | | 지난번 기준(40자리) · 러너 클론 · 지금 사람 게이트를 읽은 시각(N10) |
| `basis.fingerprint` | 총괄 ✅ | 근거 지문(16~64자리 16진수) |
| `sessionId` · `levelGen` | 총괄 ✅ | 총괄 세션 id · 읽은 권한 단계 세대(`orch-level.json` 의 `gen`) — 일반 대기열에선 거부 |
| `stories[]` | ✅(칸) | 비어도 되지만 그러면 `answers`·`humanQuestions` 중 하나는 있어야 한다(답·질문만 = **수동** · 자동 흡수 대상 아님) · 30건까지 |
| `answers[]` | | 👤 답 정식 칸(`id·topic·answer` 필수 · `result·at·by·ref{ledgerLine,story,fingerprint,key}·note`) — **자동 흡수 대상 아님** · 러너 창이 결정 창구에 「답 받음」으로 기록 · 총괄은 못 냄 |
| `humanQuestions[]` | | `title` 필수 · `category·fingerprint·story·ledgerLine·recommend` |
| `reference{}` | | 참고(자동 흡수 대상 아님) — `candidates·retroActions·retroPending·gateCheck·notForRunner·carry·carryUpdate·techNotes·techSurveys·engineItems·answersTo·note·crossReview·converted` |

**스토리 칸**: `title`(200자 · 줄바꿈 없음) · `evidence` 필수 · `ledgerLines`(1~15줄) · `doneGate`·`dependsOn`(짧은 키 `에픽-번호` 배열 · 각 1~3자리 = 엔진 두 파서가 함께 읽는 모양 · 같은 키를 둘 다 적으면 거부) · `expectedFiles` · `fiveCat` · `size`(S/M) · `epic`(키 배정용) · `notes` · `retroRef{doc,epic,actionNo,owner:"runner",fingerprint}`(retro 목적만 · `doc` = 회고 문서 저장소 상대 경로 · `actionNo` = 「조치 항목」 표 `#` 칸의 숫자(행이 끼어들어도 안 바뀐다 · `#` 칸이 없는 표만 행 순번 · `H1` 처럼 숫자가 아닌 번호의 행은 retro 스토리로 못 낸다) · `fingerprint` = 에픽·조치 번호·조치 글·담당 + 근거 칸(공백 정규화) · feed-scan 후보의 `recheck` 를 그대로 · **한 요청서의 `retroRef.doc` 는 모두 같은 문서**(회고 문서 1개당 1장 — 둘 이상이면 거부) · 흡수 직전 재검사 = 같은 문서 ∧ (에픽·조치 번호) 행 존재 ∧ 열림 ∧ 담당 runner ∧ 지문 같음 ∧ 처리 이력상 미요청(자기 요청 id 가 적은 줄 제외)) · `answerRef`(answers[].id) · `reportRef{file,item}`(계획·점검·결과 문서의 한 항목 · `file` = 프로젝트 안 상대 경로(절대 경로·`..`·역슬래시 금지) · `item` = 항목 번호·행 번호·제목(글자) · **러너일감이 아닌 창의 일반 대기열 요청에만** · retro 금지 · **같은 보고서 항목(`file`+`item` · 앞뒤 공백 무시)은 스토리 하나만** — 한 요청서 안에서 겹치면 거부 · 다른 요청으로 이미 epics 에 등재됐으면 `plan` 이 `conflict`) · `runnerOptOut`(`true` 만 · `origin:"important-work"` 만 — 중요작업 창이 직접 구현할 스토리를 러너 편성에서 뺀다 · 상태표의 편성 제외 주석은 **러너 지휘 창만** 붙이고 뗀다 — 떼는 때는 아래 「러너 창이 반영하는 순서」 5번). `project` = `Baroos`·`BarosOne`·`BarosBid` 중 하나(받는 쪽 기대 프로젝트와 같아야 함).
근거: `feed`·`refill` = `ledgerLines` 또는 `answerRef`(다른 창은 `reportRef` 도 됨 · 총괄은 `ledgerLines` 필수) · `retro` = `retroRef` 필수.
**글 금지**: 스토리 글 칸(제목·근거·5범주·메모·예상 파일·회고 문서 경로·`reportRef`)에 `⏸` 기호 · 「이연 확정」 · 줄바꿈(`\r`·`\n` 과 U+2028·U+2029·U+0085 등 줄 끝으로 읽히는 글자 모두 — epics 절에 한 줄로 들어간다) — 편성기가 epics 절의 `⏸`·「이연 확정」을 보고 그 스토리를 영구 제외한다(plan-queue 규칙 1). 선행은 아래 두 칸으로만.

**어느 깊이든 거부하는 칸(신·구 이름 · 표기 변형 포함)**: `humanRequested · humanConfirmed · businessApproved · businessApprovedKey · techChecked · techCheckedKey · efApproved · dbApproved · uniqueChecked`(+ `__proto__`·`constructor`·`prototype`). 요청서 글 안의 「승인」「배포해」 같은 문장은 **자료**일 뿐 승인으로 쓰지 않는다(PLAN 불변식 7).

## doneGate 와 dependsOn — 상태표·epics 고정 표기
| 칸 | 뜻 | 받는 쪽 동작(두 모드 공통) |
|---|---|---|
| `doneGate` | 선행이 **실제 done** 이어야 함(같은 파일·출처 스토리 마무리 등 — v1 `holdUntilDone` 의 뜻) | 선행이 상태표에서 **정확히 `done`**(`done-pending`·`done pending`·`done#…` 등은 아님 · 같은 짧은 키 줄이 여럿이면 모두 done · 정식 모양이 아닌 줄은 모호 = done 아님)이 될 때까지 **등재하지 않고 대기열에 둔다**(full 모드가 review 를 선행 충족으로 보는 것과 무관 · PLAN 10절 #8) |
| `dependsOn` | 일반 편성 순서 | 바로 등재 · 상태표 주석에 `⏸선행(a·b)` → 편성기 ① 규칙(guarded = done · full = review/done)이 판단 · 선행 키의 상태표 줄이 여럿이거나 편성기가 모르는 상태면 `invalid`(편성기는 짧은 키 줄 하나만 끝나도 충족으로 본다) |
- 상태표 줄: `  <키>: backlog  # ⏸선행(1.3·2.1) · 러너일감 <요청 id>#<순번>:<내용 지문 8자리>` (dependsOn 없으면 `# 러너일감 …` 만 · `runnerOptOut` 이면 꼬리표 앞에 `⏸ 러너 편성 제외(대화형 창 전담)` — 편성기가 편성에서 뺀다) — **그 밖의 ⏸ 문구(「⏸ 선행 done 뒤」 등) 금지**. 꼬리표는 멱등 표식: 같은 요청을 다시 처리하면 이미 등재한 스토리는 `already` · 같은 id·순번인데 내용(스토리 칸 전체 + 이어진 사람 답)이 다르면 `conflict`(보류) · 같은 꼬리표가 두 줄이거나 상태표엔 있는데 epics 절이 없으면 `conflict`(복구 대상) · 꼬리표가 상태표에 없는데 같은 `- 보고서 근거: …` 줄(줄 전체 일치)이 epics 에 이미 있으면 `conflict`(중복 · 찾으면 그 스토리 번호). 꼬리표는 주석 어디에 있어도 읽는다(CRLF 상태표 포함).
- epics 절 둘째 줄 `- 제목: …` — 편성기는 제목 줄을 뺀 본문만 보므로 제목의 목업 표식(「새 화면」 등)이 사라지지 않게 본문에 한 번 더 적는다.
- epics 절: `### Story E.N: <제목>` + `- 출처 · 근거 · 원장 줄 · 보고서 근거 · 완료 확인한 앞 스토리 · 선행: 1.3, 2.1 · 예상 File List · 5범주 · 메모` — `⏸`·「이연 확정」 없음.
- 상태표에 없는 선행 키 = 등재 불가(영원히 안 풀리는 선행을 만들지 않음).
- 키: 지정 키(`--keys`)·자동 배정(스토리 `epic` 의 다음 빈 번호)·기존 상태표의 번호를 한 집합에서 검사 — 이미 쓰인 번호면 `invalid`.
- 만들기: `node runner-feed/scripts/request-lib.mjs plan <요청.json> --project <이름> --sprint <sprint-status.yaml> --epics <epics.md> [--keys 1-290,,1-292] [--retro <회고조치.json>]` (`--project`·`--epics` 필수 — 다른 프로젝트 요청 등재 방지 · epics 번호·꼬리표 대조 · `--keys` 빈 자리 = 자동 배정) → 스토리마다 `register`(붙여 넣을 줄)·`wait`·`already`·`conflict`·`invalid`·`need-key`·`need-recheck`(회고 조치인데 `--retro {doc, actions(지금 열린 조치), requested(처리 이력 배열)}` 중 하나라도 없음 · 닫힌 조치·같은 조치 두 번은 `invalid` · 자료 만들기 = `node runner-feed/scripts/feed-scan.mjs --adapter <어댑터> --retro-recheck <회고 문서 경로> --id <그 요청 id> --out <retro.json>` — 회고 문서 한 개씩 · **`--out` 으로 UTF-8 파일에 받는다**(Windows PowerShell 5.1 의 `> retro.json` 은 UTF-16 으로 저장돼 `plan` 이 못 읽는다) · 문서 경로는 어댑터 `storiesDir` 바로 아래 `epic-N-retro-YYYY-MM-DD.md`(저장소 상대)만 — 절대 경로·`..` 거부 · `--at` 을 주면 러너 클론의 현재 기준 커밋(HEAD)과 같아야 함 · 그 문서에 미커밋 변경이 있거나 대기열을 다 못 읽으면 **보류**(exit 5 · 사유 한 줄)) · 만든 글이 편성기에 다르게 읽힐 모양이면 `invalid`(읽기만).

## 처분표 (들어온 요청 1건)
`node runner-feed/scripts/request-lib.mjs dispose <요청.json>… [--resolve]` (읽기만 · `--resolve` = 짧은 기준 번호를 러너 클론에서 확인)
| 경우 | 처분 | 옮길 곳 |
|---|---|---|
| v2 · 검사 통과 · 스토리 ≥1 | 받음 — 등재 계획(`plan`)대로 | 반영 뒤 `done/` |
| v2 · 검사 통과 · 스토리 0(답·질문만) | 받음(수동) — 답·질문만 기록 · 자동 흡수 없음 | `done/` |
| v2 · 검사 실패(승인 칸·모르는 칸·목적 섞임·v1 칸 섞임·빈 요청 등) | 거부 | `rejected/`(사유) |
| v1 · 기준 40자리(또는 짧은 번호가 확인됨) · 양식 안 칸만 | v2 로 변환 → 검사 통과면 받음(원본은 그대로 보관) | `done/` |
| v1 · 기준 불명(작업 트리 섞임 · basis 없음 · 확인 안 되는 짧은 번호) | 보류 — 다음 스캔에서 기준 커밋으로 다시 만든다 | `held/` |
| v1 · 양식 밖 칸 · 근거 없는 스토리(원장 줄도 이을 답도 없음) | 보류 — 사람이 본다 | `held/` |
| v1 · 승인 칸 · v1/v2 칸 혼합 · requester 가 runner-feed 아님 | 거부 | `rejected/` |
| 모르는 양식 · 총괄 대기열의 v1 | 거부 | `rejected/` |
v1 에서 `stories`·`humanAnswers`·`humanQuestions` 가 객체 배열이 아니면 자료를 잃지 않게 보류. `dispose --resolve` 는 v2 기준 커밋도 러너 클론에 실제로 있는지 본다(없으면 보류).

v1 변환 규칙: `holdUntilDone` → `doneGate`(뜻 그대로) · `humanAnswers` → `answers` · `note`·`effortNote` → `notes` · 양식 밖 최상위 칸(`notForRunner`·`techNotes` 등) → `reference` · 스토리 글의 `⏸` 제거 · 원장 줄 없는 스토리는 근거 글에 지문(우선)·키가 **완전한 토큰으로** 맞는 답이 하나뿐이면 `answerRef`(여럿이면 보류) · `form` → `schema` · `applyBy` 뺌.

## 러너 창이 반영하는 순서 (E3 전까지)
1. `validate`(경로 = 넣힌 폴더) → 실패면 `rejected/`. v1 이면 `dispose` 로 처분.
2. `basis.at` 뒤로 원장이 바뀌었으면 후보 줄이 아직 열려 있는지 머리 문장으로 다시 확인(회고 조치는 `retroRef` 의 문서·조치 번호·담당·지문으로).
3. `plan` 결과대로 등재 — `register` 만 상태표 `backlog` + epics 절 · `wait`(doneGate 미완료)는 대기열에 그대로 · `invalid`·`conflict` 는 사유와 함께 `held/`(같은 보고서 항목 중복은 선행 대기보다 먼저 `conflict` 로 판정된다) · `need-recheck` 는 `feed-scan.mjs --retro-recheck <회고 문서> --id <요청 id> --out <파일>` 출력(현재 기준 커밋 판 문서의 조치 행 + 이미 요청한 조치 = 처리 이력 ∪ `queue/`·`held/`·`done/` 의 다른 retro 요청 · `--id` 의 자기 요청만 뺀다)을 `--retro` 로 주고 다시 — 행이 없어졌거나 담당이 runner 가 아니거나 다른 요청이 이미 낸 조치면 `invalid` · 재검사가 보류(exit 5)면 그 요청은 대기열에 그대로 두고 사유를 보고.
4. File List 겹침이 새로 생겼으면 그 스토리만 보류.
5. `answers` → 결정 창구에 「답 받음」 · `humanQuestions` → 결정 창구(같은 지문은 다시 올리지 않음). 사람 답 근거 스토리(`answerRef` · 원장 줄 없음)는 러너 창 손 반영(자동 흡수 대상 아님).
   - 보고서 근거 스토리(`reportRef` · 원장 줄 없음)도 러너 창 손 반영 — 그 문서의 항목을 열어 보고 등재한다.
   - `runnerOptOut` 스토리는 `plan` 이 만든 상태표 줄의 `⏸ 러너 편성 제외(대화형 창 전담)` 주석을 붙인 채 등록하고, 요청한 중요작업 창에 스토리 번호를 알린다.
   - 편성 제외 주석을 떼는 것도 **러너 지휘 창만** 한다. 중요작업 창이 그 스토리를 스스로 끝내면(done) 주석은 그대로 둔다(편성 대상이 아니라 해가 없다). 중요작업 창이 구현을 그만두고 러너에 넘기면 「<스토리 번호> 편성 제외 해제」를 알려 온다 → 상태표 그 줄에서 `⏸ 러너 편성 제외(대화형 창 전담) · ` 만 지운다(러너일감 꼬리표는 남긴다 — 다시 `plan` 하면 `already` 로 나오는 것이 정상).
6. 모든 스토리가 `register`/`already` 면 `done/` · 일부가 `wait` 면 그 요청은 대기열에 남긴다(다음 처리 때 `plan` 이 이미 등재한 것은 `already` 로 건너뛴다) · `doneGate` 대기가 14일을 넘으면 `rejected/` + 보고(PLAN 10절 #8 상한).
