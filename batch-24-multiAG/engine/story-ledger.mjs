// 스토리 원장 해석기 — **단일 소스** (2026-09-01 👤 승인 · 운영 체계 정비 P0-a)
//
// 왜 하나로 모으는가: 편성기·현황판·가드·아침 브리핑이 각자 Markdown 문장을 해석하다
// 표기 차이(👤 인용 · 「새 화면 0」 부정문 · 굵은 표기)로 오판이 반복됐다 — 2026-08-30
// 굵게 16건이 0으로 읽혀 11.2 가 열린 결함 8건인 채 closeout 편성 · 2026-08-31 하루에
// 미완 Task 줄의 👤 인용이 사람 게이트로 오판돼 3회(4-3·4-6·2-10) 편성 제외.
// 한쪽을 고치면 다른 쪽에서 다시 사고가 났으므로, 해석 규칙은 이 파일 하나만 고친다.
//
// ⚠️ 이 파일은 **프로젝트 중립**이다 — 목업 게이트의 표기·경로는 auto.config.json 의
// mockupGate 가 소유한다(MOCKUP_GATE_DEFAULT 는 기본값일 뿐 하드코딩이 아니다).
//
// 소비자 배선(단계적): ① plan-queue(2026-09-01 완료) ② story-ledger-guard ③ dev-status
// ④ morning-brief — ②~④ 는 P1 에서 이 모듈로 갈아탄다.
//
// P1 예고(구조화 필드): 신규 기록은 자유문장 해석 대신 `status/type/severity/human_gate/
// defer_allowed` 필드를 함께 적고, 이 파서가 「필드가 있으면 필드 우선 · 없으면 종전
// 문장 해석 폴백」으로 읽는다 — 기존 963건 일괄 변환은 하지 않는다(래칫).
import { FOREIGN_MARK_RE, MARK_PATH_SRC, foreignIsMine, isGuardedFinding, violatesOwnAc } from './runtime/review-scope.mjs'

/**
 * 열린 findings 를 센다 — ⚠️ **표기 흔들림을 흡수해야 한다**.
 *
 * 2026-08-30 실사고: 판정 정규식이 `- [ ] [Review][Patch]` 만 셌는데 원장 2건이
 * `- [ ] **[Review][Patch][high] …` (굵게)로 적혀 있어 **16건이 0건으로 읽혔다**.
 * 그래서 굵게/기울임 표시와 들여쓰기를 허용한다. `- [x]`(해소분)는 그대로 제외된다.
 */
// (2026-10-02 5-18·4-18 오귀속 실사고) `[다른 스토리 소관: <경로>]` 표식 줄은 그 스토리의 열린 지적이 아니다 — 세지 않는다
// (줄은 원장에 남고 엔진이 소유 스토리로 이관한다 · runtime/story-writes.countOpenFindings 는 이 함수 그대로다).
// (2026-12-23 22-7 5차 high 4건 오이관) 단 high·5범주·AC 위반 표식 줄은 담당 접수가 확인돼 닫힐 때까지 **센다** — 이관 기록이 실패해 열린 채 남아도 done 이 되던 구멍.
export const openFindings = (text, tag) =>
  (text.match(new RegExp('^[ \\t]*- \\[ \\] [*_]{0,2}\\[Review\\]\\[' + tag + '\\](?![^\\n]*\\[다른 스토리 소관:)', 'gm')) ?? []).length +
  openGuardedForeign(text).filter((f) => f.tag === tag).length

/** i 번째 줄(목록 항목)에 이어지는 줄 = 들여쓴 줄(중첩 불릿 포함) · 빈 줄 뒤에 들여쓴 문단이 오면 그 문단까지(CommonMark 목록 항목 경계 · Codex 3차 H1).
 *  헤딩·펜스(앞 공백 0~3)는 항목이 아니다. to = 볼 범위의 끝(제외). */
export function findingContinuation(lines, i, to = lines.length) {
  const isIndented = (line) => /^[ \t]+\S/.test(line) && !atxHeadingDepth(line) && !/^ {0,3}(`{3,}|~{3,})/.test(line)
  const cont = []; let j = i + 1
  while (j < to) {
    if (lines[j].trim() === '') { let k = j + 1; while (k < to && lines[k].trim() === '') k++; if (k < to && isIndented(lines[k])) { j = k; continue } break }
    if (!isIndented(lines[j])) break
    cont.push(lines[j]); j++
  }
  return cont
}

const FOREIGN_LINE_RE = new RegExp('^[ \\t]*- \\[ \\] [*_]{0,2}\\[Review\\]\\[(Patch|Decision)\\].*?\\[다른 스토리 소관:(?:[ \\t]*' + MARK_PATH_SRC + '\\])?')
/** 아직 닫히지 않은 「다른 스토리 소관」 지적 중 완료를 막는 것들(펜스 밖) — {i, tag, path, line, full, guarded}. 경로가 없거나 표식이 덜 닫힌 줄도 센다(path '').
 *  high·5범주(guarded) + 심각도와 상관없이 합격 조건(AC) 위반이라고 적힌 것(2026-12-23 2차 — 누구의 AC 인지는 스토리 키를 아는 판정기가 가른다). */
export function openGuardedForeign(text) {
  const src = String(text ?? '')
  if (!FOREIGN_MARK_RE.test(src)) return []
  const lines = src.split(/\r?\n/), out = []
  let fence = null
  lines.forEach((line, i) => {
    const f = fenceStep(fence, line); fence = f.state
    if (f.toggled || fence) return
    const m = FOREIGN_LINE_RE.exec(line)
    if (!m) return
    const full = [line, ...findingContinuation(lines, i)].join('\n')
    const guarded = isGuardedFinding(line, full)
    if (guarded || violatesOwnAc(full)) out.push({ i, tag: m[1], path: (m[2] ?? '').trim(), line, full, guarded })
  })
  return out
}

/** 이관 확인을 기다리는 지적과, 그것을 뺀 나머지 신호(편성기·엔진 공용 · 2026-12-23).
 *  judge = runtime/review-scope.foreignJudge — 이 스토리 몫(foreignIsMine)으로 판정된 줄은 대기가 아니라 보통의 열린 지적이다.
 *  @returns {null | {held: object[], signals: object, only: boolean}} 대기가 없으면 null · only = 대기 말고는 기계가 할 일이 없다(개발·재검토를 되풀이해도 안 풀린다) */
export function foreignWait(text, judge) {
  const others = openGuardedForeign(text).map((f) => ({ ...f, verdict: judge(f) })).filter((f) => !foreignIsMine(f, f.verdict))
  const held = others.filter((f) => f.guarded)
  if (!held.length) return null
  const drop = new Set(others.map((f) => f.i))
  const signals = readStorySignals(String(text).split(/\r?\n/).filter((_, i) => !drop.has(i)).join('\n'))
  return { held, signals, only: signals.unfinishedTasks === 0 && signals.openPatches === 0 && !signals.openDecision }
}
/** 대기 사유 한 줄 — 편성 제외 사유와 실행 일지가 같은 말을 쓴다. */
export const foreignWaitText = (held) => held.map((f) => `${f.path || '(경로 없음)'} — ${f.verdict.why}`).join(' / ')

/**
 * 사람 게이트 줄 판정 — 미완 Task 가 「사람만 풀 수 있는 항목」인가.
 *
 * ⚠️ 휴리스틱의 알려진 함정(2026-08-31 3회 실사고): 확정 **근거 인용**(「👤 08-31 「…」 확정」)까지
 * 사람 대기로 읽는다. 새로 적을 때는 「2026-08-31 확정 「…」」 형태로 이모지·호칭을 빼고,
 * 심은 뒤 `plan-queue --dry` 로 실측한다. 근본 해결은 P1 구조화 필드(human_gate).
 */
export const isHumanGateLine = (line) => /사람 게이트|승인자|👤/.test(line)

/** 스토리 파일 판정 재료 */
export function readStorySignals(text) {
  const openDecisions = openFindings(text, 'Decision')
  const openDecision = openDecisions > 0
  const openPatches = openFindings(text, 'Patch')
  const banPresent = /재투입 금지|마지막 구현 라운드/.test(text)
  // Tasks/Subtasks 절 안의 미완 체크박스만 센다 — Review Findings 의 [ ] 는 dev 엔진 Step 1 이
  // 세지 않는다(feedback_dev_reentry_preconditions). 절 경계 = '## Tasks' ~ 다음 '^## '.
  // 엔진(Step 1)은 h2 Tasks 영역 안의 [ ] 를 전부 센다 — h3 Review Findings 가 그 안에 있으면
  // 그것도 일감이다(2-9·2-24 실측). 밖(h2 형제 절)에 있으면 안 센다(3-1 no-op 실사례).
  // 다만 사람 게이트 항목은 dev 가 코드로 못 푸므로 기계 일감에서 뺀다 — 그것만 남은 스토리를
  // 편성하면 no-op STOP 이 예약된다.
  const tasksSection = /## Tasks[^\n]*\n([\s\S]*?)(?=\n## |$)/.exec(text)?.[1] ?? '' // 마지막 h2 여도 센다(리뷰 권장 · 엔진과 같은 잣대)
  const openTaskLines = tasksSection.match(/^\s*- \[ \] [^\n]*/gm) ?? []
  const unfinishedTasks = openTaskLines.filter((l) => !isHumanGateLine(l)).length
  // 자율운전(full · 2026-09-03) 재료 — 사람 게이트 줄 수/원문과, replan 이 남기는 「사람 질문 대기」 표식.
  // 표식은 'BLOCKED-ON-HUMAN: <질문>' 한 줄이고, 취소선(~~)으로 감싸면 해소된 것으로 본다.
  const humanGateTasks = openTaskLines.length - unfinishedTasks
  const humanGateLines = openTaskLines.filter((l) => isHumanGateLine(l)).map((l) => l.trim())
  // 줄머리(0열)만 인정한다 — 인용(> )·목록(- ) 안의 과거 기재가 게이트를 다시 열지 않게(리뷰 #14)
  const blockedLine = /^BLOCKED-ON-HUMAN:[^\n]*/m.exec(text)?.[0] ?? null
  const blockedOnHuman = blockedLine ? blockedLine.trim() : null
  // File List 절의 백틱 경로(규칙 5 재료) — 경로형(슬래시 포함)만
  const fileSection = /### File List\n([\s\S]*?)(?=\n#{2,3} )/.exec(text)?.[1] ?? ''
  const files = [...fileSection.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]).filter((p) => p.includes('/'))
  // 리뷰 상한(👤 2026-09-07 「2 예」) 재료 — 엔진이 남기는 Codex 교차리뷰 헤딩을 센다.
  //   codexReviewsSinceReplan = **마지막 replan 표식 뒤**(`### Replan <날짜>` · `### 회수 라운드 <날짜>` — replan 프롬프트가 남기고
  //     사람이 연 회수 라운드도 같은 표식) — 한 번 replan 이 돌면 다시 상한만큼 리뷰할 수 있다.
  //   codexReviewsTotal = 마지막 `REVIEW-CAP-RESET:`(0열 · 사람이 풀 때 적는 줄) 뒤의 전체 — 편성기의 「자율 한계」 재료(Sol-high 16차 H2:
  //     replan 이 표식을 남기며 카운터를 되돌리므로 since 만 보면 replan→dev→review 가 사람 게이트 없이 무한히 돈다).
  // 펜스(```/~~~) 안의 줄은 무시한다(Sol-high 16차 M3 — 인용 예시가 카운터를 되돌리지 않게). 인용(> )은 0열이 아니라 원래 안 잡힌다.
  const { reviewsSinceReplan, reviewsTotal, reviewsAll, codexReviewsSinceReplan, codexReviewsTotal } = countReviewRounds(text)
  return { openDecision, openDecisions, openPatches, banPresent, unfinishedTasks, files, humanGateTasks, humanGateLines, blockedOnHuman, reviewsSinceReplan, reviewsTotal, reviewsAll, codexReviewsSinceReplan, codexReviewsTotal }
}

/** ATX 헤딩 깊이(0 = 헤딩 아님) — 앞 공백 0~3 · 구분자 공백/탭(CommonMark · Codex 2차 M5). */
export const atxHeadingDepth = (line) => { const m = /^ {0,3}(#{1,6})[ \t]/.exec(line); return m ? m[1].length : 0 }

/** 펜스 상태기 — 여는 줄이면 {ch,len} 을 기억하고, 같은 기호가 그 길이 이상인 줄에서만 닫는다(4백틱 펜스 안의 3백틱 예시 · Codex 1차 M6/2차 M4).
 *  반환 {state, toggled} — toggled 인 줄(여닫는 줄)과 state 가 있는 줄(펜스 안)은 본문이 아니다. */
export function fenceStep(state, line) {
  if (!state) { const m = /^ {0,3}(`{3,}|~{3,})/.exec(line); return m ? { state: { ch: m[1][0], len: m[1].length }, toggled: true } : { state, toggled: false } }
  const close = new RegExp('^ {0,3}\\' + state.ch + '{' + state.len + ',}[ \\t]*$')
  return close.test(line) ? { state: null, toggled: true } : { state, toggled: false }
}

/** 리뷰 라운드 헤딩 깊이(0 = 아님) — 어느 리뷰어든: bmad-code-review `## Review Findings — N차 …`/`### Review Findings — …` · Codex `### Review Findings — Codex 교차리뷰 …`.
 *  제목이 「Review Findings」로 **시작**하고 뒤에 구분자(— – - : · ( )가 와야 라운드다 — 골격 앵커 `### Review Findings`·`### Review Findings ###`(닫는 #)·
 *  `### Notes on Review Findings format`·본문에 그 문구를 인용한 다른 절 제목은 라운드가 아니다(Codex 2차 M6 · 실물 2건 오탐 실측). */
export function reviewRoundHeadingDepth(line) {
  const t = String(line).replace(/[ \t]+#+[ \t]*$/, '')
  const m = /^ {0,3}(#{2,4})[ \t]+Review Findings[ \t]*[—–\-:·(]/.exec(t)
  return m ? m[1].length : 0
}
export const isCodexReviewHeading = (line) => /^ {0,3}###[ \t]+Review Findings[ \t]+— Codex 교차리뷰/.test(line)

/** 리뷰 라운드 계수 — 줄 단위 · 펜스 인식(길이 추적) · CRLF 무관.
 *  reviews* = **모든 리뷰어**(편성기 상한의 재료) · codex* = Codex 교차리뷰만(종전 호환) · reviewsAll = RESET 무관 전체(헤딩 번호용).
 *  👤 2026-09-07 「리뷰 횟수 최적화」: 상한(maxReviewRoundsPerStory)이 Codex 헤딩만 세어 bmad-code-review 6~13차 스토리 11건에서
 *  한 번도 발동하지 않았다(실측 codexReviewsTotal 0/0 · 11-6 13헤딩 · 11-7 11 · 11-4 10) — 편성기는 이제 reviews* 를 본다. */
export function countReviewRounds(text) {
  // 2026-12-19 (Baroos L11273·L11465 · 1.263 replan 5~7차 · 1-276): replan·회수 절은 관례상 Tasks 절(리뷰 기록 **위**)에 들어가,
  // 줄 위치만 보면 이미 있던 리뷰가 계속 「replan 뒤」로 세어져 「리뷰 3회 소진」 replan 이 되풀이됐다. 그래서 표식들 중 가장 늦은
  // 날짜보다 **이른 날짜**의 리뷰 헤딩은 since 에서 뺀다(같은 날·날짜 없음은 종전대로 센다 — 상한이 늦게 걸리는 쪽으로 틀리지 않게).
  // reviewsTotal(자율 한계 재료)은 그대로.
  let fence = null, lastReplan = -1, lastReset = -1, replanDate = ''
  const all = [], codex = [], dateAt = new Map()
  const dateOf = (line) => /\b(\d{4}-\d{2}-\d{2})\b/.exec(line)?.[1] ?? ''
  String(text ?? '').split(/\r?\n/).forEach((line, i) => {
    const f = fenceStep(fence, line); fence = f.state
    if (f.toggled || fence) return
    if (/^ {0,3}###[ \t]+(Replan|회수 라운드)(?=\s|$)/.test(line)) { lastReplan = i; const d = dateOf(line); if (d > replanDate) replanDate = d }
    else if (/^REVIEW-CAP-RESET:/.test(line)) lastReset = i
    else if (reviewRoundHeadingDepth(line)) { all.push(i); dateAt.set(i, dateOf(line)); if (isCodexReviewHeading(line)) codex.push(i) }
  })
  const olderThanReplan = (i) => !!replanDate && !!dateAt.get(i) && dateAt.get(i) < replanDate
  const since = (xs) => xs.filter((i) => i > lastReplan && i > lastReset && !olderThanReplan(i)).length
  const total = (xs) => xs.filter((i) => i > lastReset).length
  return { reviewsSinceReplan: since(all), reviewsTotal: total(all), reviewsAll: all.length, codexReviewsSinceReplan: since(codex), codexReviewsTotal: total(codex) }
}
/** 종전 이름(호환) — 같은 결과(codex* 필드 포함). */
export const countCodexReviews = countReviewRounds

/** 사람 게이트 3분류 표식(sprint-status 값 줄 주석 · 2026-12-15 BarosBid 편성 0건 실사고) —
 *  ① `⏸선행(1.3·2.1~2.4)` = 앞 스토리가 끝나면 자동 편성(사람 불필요)
 *  ② `⏸단계B(원 9 켜기·비밀 등록)` = 단계 A 만 편성 · 단계 B 는 human-gates 사람 몫
 *  ③ `⏸사람(대표 결정)` = 편성 제외 + human-gates. 옛 「⏸ 러너 편성 제외」 도 ③(optOut 필드로 따로 붙는다).
 *  괄호가 바로 붙은 세 낱말만 표식이다 — 「⏸ 착수 승인 대기(…)」 같은 자유 문장은 종전대로 편성에 영향 없음.
 *  선행 괄호에서 스토리 번호를 하나도 못 읽으면 안전하게 ③ 으로 본다(오타로 승인 전 스토리가 풀리지 않게). */
export function parseGateMarks(comment) {
  const c = String(comment ?? '')
  const grab = (word) => [...c.matchAll(new RegExp('⏸\\s*' + word + '\\(([^)]*)\\)', 'g'))].map((m) => m[1].trim())
  const depBodies = grab('선행')
  const deps = [...new Set(depBodies.flatMap(expandShortKeys))]
  const stageB = grab('단계\\s*B')
  const human = grab('사람')
  for (const b of depBodies) if (expandShortKeys(b).length === 0) human.push('선행 표식 해석 불가: ' + b)
  return { deps, stageB, human }
}
/** 단계 A 완료 표식(선택 기능 · 👤 2026-12-23 BarosBid 「인정 — 러너 다시 돌리기」) — `⏸단계A완료(YYYY-MM-DD)` 의 날짜, 없으면 null.
 *  지휘 창이 사람 결정 뒤에만 붙인다. 취소선(~~…~~) 안의 표식은 무효 · 날짜를 못 읽으면 무효(오타로 선행이 풀리지 않게).
 *  `⏸단계B(…)` 는 「단계 B 몫이 있다」는 뜻일 뿐 단계 A 완료가 아니다 — 이 표식만 근거다. */
export function parseStageADone(comment) {
  const c = String(comment ?? '')
  for (const m of c.matchAll(/⏸\s*단계\s*A\s*완료\(\s*(\d{4})-(\d{2})-(\d{2})\s*\)/g)) {
    // 앞쪽을 한 글자씩 훑는다 — 취소선 안(닫히지 않은 ~~ 포함)이면 무효 · 취소선 밖 괄호 깊이가 0 이 아니면(다른 표식·괄호 안 인용) 무효
    let struck = false, depth = 0
    for (let i = 0; i < m.index; i++) {
      if (c[i] === '~' && c[i + 1] === '~') { struck = !struck; i++; continue }
      if (struck) continue
      if (c[i] === '(') depth++
      else if (c[i] === ')') depth = Math.max(0, depth - 1)
    }
    if (struck || depth > 0) continue
    const [, y, mo, d] = m
    const t = new Date(Date.UTC(+y, +mo - 1, +d))
    if (t.getUTCFullYear() !== +y || t.getUTCMonth() !== +mo - 1 || t.getUTCDate() !== +d) continue // 달력에 없는 날짜
    return y + '-' + mo + '-' + d
  }
  return null
}
/** 선행 충족 판정 — 편성기 후보 선정(①·같은 파일 대기)과 계획 검증기가 **같은 잣대**로 쓴다.
 *  base   = done(+ full 모드는 review · 코드 실재)
 *  stageA = 선택 기능(auto.config.json `stageADoneSatisfiesDeps: true`)이 켜졌을 때만 — 상태 in-progress·review 이고
 *           `⏸단계A완료(날짜)` 표식이 있는 키(base 와 겹쳐도 둔다 — 검증 재시도에서 base 가 빠져도 표식 근거는 남는다).
 *           rows 는 parseSprint(text, { stageADone: true }) 로 읽은 것이어야 한다. 선행 자신의 BLOCKED-ON-HUMAN·봉쇄는 여기서 보지 않는다
 *           (그 줄은 「선행 자신을 다시 편성하지 말라」는 뜻 — 선행 자신의 편성 제외는 종전대로 judge 가 한다). */
export function depSatisfaction(rows, { auto = false, stageADone = false } = {}) {
  const base = rows.filter((r) => r.status === 'done' || (auto && r.status === 'review')).map((r) => r.key)
  const stageA = stageADone
    ? rows.filter((r) => (r.status === 'in-progress' || r.status === 'review') && r.stageADone).map((r) => ({ key: r.key, date: r.stageADone }))
    : []
  return { base, stageA }
}
/** 「1.3·2.1~2.4」 → ['1-3','2-1','2-2','2-3','2-4'] (점·대시 모두 · 같은 에픽 범위만 펼친다) */
export function expandShortKeys(body) {
  const out = []
  for (const tok of String(body ?? '').split(/[·,\s/]+/).filter(Boolean)) {
    const m = /^(\d+)[.-](\d+)(?:~(?:(\d+)[.-])?(\d+))?$/.exec(tok)
    if (!m) continue
    const [, e, a, e2, b] = m
    if (b == null) out.push(e + '-' + a)
    else if (e2 != null && e2 !== e) out.push(e + '-' + a, e2 + '-' + b)
    else for (let i = Number(a); i <= Number(b) && i - Number(a) < 100; i++) out.push(e + '-' + i)
  }
  return out
}

/** sprint-status.yaml → [{key, status, epic}] (스토리 키 행만 — 주석·벌크 무시) */
export function parseSprint(text, { stageADone: readStageA = false } = {}) {
  // Concurrent story updates can leave duplicate YAML keys. Treat the last row
  // as authoritative (the same effective value most YAML consumers expose) so
  // one story is never scheduled twice and then removed entirely by validation.
  const rows = new Map()
  for (const line of text.split('\n')) {
    const m = /^ {2}(\d+-\d+[^:]*): *(backlog|ready-for-dev|in-progress|review|done)\b/.exec(line)
    // 값 줄 주석의 「⏸ 러너 편성 제외」 = 대화형 창 전담(2026-11-12 1-180 실사고) — 편성기가 뺀다(있을 때만 필드를 붙인다)
    if (!m) {
      // 같은 키의 마지막 줄이 읽지 못하는 상태값(deferred 등)이면 앞 줄의 단계 A 표식을 근거로 쓰지 않는다
      const other = readStageA ? /^ {2}(\d+-\d+[^:\s]*)\s*:/.exec(line) : null
      if (other && rows.get(other[1])?.stageADone) { const { stageADone: _drop, ...rest } = rows.get(other[1]); rows.set(other[1], rest) }
      continue
    }
    // 3분류 표식(①②③)이 있을 때만 gates 필드를 붙인다(옛 표식만 있는 줄은 종전 모양 그대로)
    const hash = line.indexOf('#')
    const g = hash >= 0 ? parseGateMarks(line.slice(hash)) : null
    // 단계 A 완료 표식 — 선택 기능을 켠 호출만 읽는다(꺼지면 행 모양 그대로) · 상태값 바로 뒤 공백 + # 인 진짜 주석만(in-progress-paused·in-progress# 은 무효)
    const cm = readStageA ? /^ {2}[^:\s]+\s*: *(?:backlog|ready-for-dev|in-progress|review|done)[ \t]+(#.*)$/.exec(line.replace(/\r$/, '')) : null // CRLF 상태표도 같은 결과
    const stageADone = cm ? parseStageADone(cm[1]) : null
    const key = readStageA ? m[1].trimEnd() : m[1] // 켠 호출만 「키 : 상태」(쌍점 앞 공백)를 같은 키로 — 마지막 행이 앞 표식을 덮는다
    rows.set(key, { key, status: m[2], epic: Number(m[1].split('-')[0]), ...(/#.*⏸\s*러너 편성 제외/.test(line) ? { optOut: true } : {}),
      ...(g && (g.deps.length || g.stageB.length || g.human.length) ? { gates: g } : {}), ...(stageADone ? { stageADone } : {}) })
  }
  return [...rows.values()]
}

/** epics.md 에서 해당 스토리 절 추출 — 키 4-1-... → 헤더 '### Story 4.1:' */
export function epicSection(epicsText, key) {
  const [a, b] = key.split('-')
  // 제목 뒤 쌍점 또는 공백(2026-12-20 BarosBid 실사고 — 「### Story 2.21 제목」 꼴이라 절이 늘 빈칸 → 이연·목업·선행 규칙이 전부 무시됐다).
  // 「2.2」 가 「2.21」 에 걸리지 않게 번호 바로 뒤 글자를 본다.
  const re = new RegExp('^### Story ' + a + '\\.' + b + '(?::|[ \\t])[^\\n]*\\n([\\s\\S]*?)(?=\\n### Story |\\n## |(?![\\s\\S]))', 'm') // 끝 절은 파일 끝까지(2026-12-19 BarosOne ④)
  return re.exec(epicsText)?.[1] ?? ''
}

/** 목업 게이트(규칙 6) 기본값 — 프로젝트가  의  로 덮어쓴다.
 *  marker 가 비면 게이트를 적용하지 않는다(미구성 프로젝트에서 규칙 6 이 전건을 막지 않도록). */
export const MOCKUP_GATE_DEFAULT = Object.freeze({
  marker: '새 화면',
  ruleId: null,
  mockupsDir: 'mockups',
  verdictsPath: 'tools/dev-status/mockup-verdicts.json',
})

/** marker 바로 뒤의 부정 꼬리 — 「새 화면 0」「새 화면 없음」「새 화면이 없」「새 화면은 아니」「새 화면 = 0」 류. */
const MARKER_NEGATION_TAIL_RE = /^\s*(?:[=:：]\s*)?(?:0\b|없|이\s*없|은\s*없|는\s*없|이\s*아니|은\s*아니|는\s*아니|아님|무\b)/
/** marker 가 든 문장 자체가 「목업 대상이 아니다」라고 말하는 경우. */
const MARKER_NEGATION_LINE_RE = /목업\s*(?:선행\s*)?(?:대상|게이트)?\s*(?:이|은|는)?\s*(?:아니|없|불필요|제외)/
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/**
 * marker 판정 — **긍정 언급이 하나라도 있어야** 게이트 대상이다. 부정문(「새 화면 0 이므로 목업 선행 대상이
 * 아니다」 · 「새 화면 없음」)만 있는 절은 대상이 아니다.
 * 왜(실사고): 2026-08-31 · 2026-09-04 — 2.23 epics 의 「새 화면 0 이므로 목업 선행 대상이 아니다(UX-DR-27 단서)」가
 * marker+ruleId 부분 문자열로 매치돼 mockup 단계가 편성됐고, 워커는 (옳게) 아무것도 안 만들어 NO-OP STOP(exit 4)으로
 * 배치가 통째로 섰다. ruleId 는 종전대로 절 어디에든 함께 있어야 한다.
 */
export function mockupMarkerApplies(section, gate = MOCKUP_GATE_DEFAULT) {
  const marker = gate?.marker
  const text = String(section ?? '')
  if (!marker || !text.includes(marker)) return false
  if (gate.ruleId && !text.includes(gate.ruleId)) return false
  const re = new RegExp(escapeRe(marker), 'g')
  let m
  while ((m = re.exec(text)) !== null) {
    const after = text.slice(m.index + marker.length, m.index + marker.length + 16)
    if (MARKER_NEGATION_TAIL_RE.test(after)) continue
    const lineStart = text.lastIndexOf('\n', m.index) + 1
    const lineEnd = text.indexOf('\n', m.index)
    const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd)
    if (MARKER_NEGATION_LINE_RE.test(line)) continue
    return true // 긍정 언급 1건 = 대상
  }
  return false
}

/**
 * 목업 게이트(규칙 6): 새 화면 스토리는 approved 목업이 실재해야 후보.
 * 부분 문자열 함정(2026-08-31 실사고)은 mockupMarkerApplies 가 부정문을 걸러 막는다 — epics 절의
 * 「새 화면 0」「목업 선행 대상이 아니다」는 더 이상 트리거가 아니다. 근본 해결은 P1 구조화 필드.
 */
export function mockupGateOk(section, key, verdicts, gate = MOCKUP_GATE_DEFAULT) {
  const marker = gate?.marker
  if (!marker) return { ok: true, unconfigured: true }
  // ruleId 는 선택 — 지정하면 marker 와 **함께** 있을 때만 게이트가 걸린다(오탐 축소용). 부정문만 있으면 대상 아님.
  if (!mockupMarkerApplies(section, gate)) return { ok: true }
  const dir = String(gate.mockupsDir ?? MOCKUP_GATE_DEFAULT.mockupsDir).replace(/[/\\]+$/, '')
  const prefix = dir + '/story-' + key.split('-').slice(0, 2).join('-') + '-'
  const mine = Object.entries(verdicts?.items ?? {}).filter(([k]) => k.startsWith(prefix))
  const tag = gate.ruleId ? ' — ' + gate.ruleId : ''
  if (mine.length === 0) return { ok: false, why: marker + ' 인데 목업 부재(pending 취급' + tag + ')' }
  const bad = mine.filter(([, v]) => v.verdict !== 'approved')
  if (bad.length > 0) return { ok: false, why: '목업 미승인: ' + bad.map(([k]) => k.split('/').pop()).join(', ') }
  return { ok: true }
}

/** 목업 항목 실측(자율운전 재료) — 이 스토리 접두('<dir>/story-<에픽>-<번호>-')의 verdict 목록.
 *  applies=false 면 게이트 대상 스토리가 아니다(marker/ruleId 판정은 mockupGateOk 와 같다). */
export function mockupEntries(section, key, verdicts, gate = MOCKUP_GATE_DEFAULT) {
  if (!mockupMarkerApplies(section, gate)) return { applies: false, entries: [] }
  const dir = String(gate.mockupsDir ?? MOCKUP_GATE_DEFAULT.mockupsDir).replace(/[/\\]+$/, '')
  const prefix = dir + '/story-' + key.split('-').slice(0, 2).join('-') + '-'
  const entries = Object.entries(verdicts?.items ?? {}).filter(([k]) => k.startsWith(prefix))
    .map(([file, v]) => ({ file, verdict: String(v?.verdict ?? 'pending') }))
  return { applies: true, entries }
}

/**
 * 회수 dev 뒤 상태 승격 판정(2026-12-09 BarosBid 2.1 실사고) — 교차 검수 지적을 고치는 회수 dev 가 끝나 qa 가 통과했는데
 * sprint-status 가 `in-progress` 로 남으면, 편성기(judgeAuto)가 「미완 기계 Task 0 · 열린 Patch 0 · 사람 게이트 줄 있음 · review 아님」을
 * 「사람 게이트만 남음」으로 읽고 빼 버린다(사람이 sprint-status 를 review 로 직접 바꿔 풀었다). 남은 기계 일이 재검수뿐이면 `review` 로 올린다.
 * 사람 게이트 Task 줄(👤)은 막지 않는다 — 그 줄은 재검수와 별개로 남는 사람 몫이고, 바로 그 줄이 있어서 사고가 났다.
 * @returns {'review'|null} 바꿀 상태(그대로 두면 null)
 */
export function recoveryReviewPromotion(storyText, status) {
  if (status !== 'in-progress') return null
  const s = readStorySignals(String(storyText ?? ''))
  if (s.blockedOnHuman || s.openPatches > 0 || s.openDecision || s.unfinishedTasks > 0) return null
  return 'review'
}
