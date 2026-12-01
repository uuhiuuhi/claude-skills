// review-tail.mjs — 리뷰 꼬리 정책(👤 2026-09-07 「리뷰 횟수 최적화」 · 2026-09-01 P0-④ low 꼬리 정책의 집행판).
//
// 왜: 11-6(6차)·11-7(11차)·11-4(10차)·2-25(9차) — 리뷰가 매 라운드 10~20건을 새로 만들어 수렴하지 않았다. 문서 정책
// (2연속 low → Defer 후 done)은 advisory 라 한 번도 집행되지 않았고, 완주 규칙(canBeDone)은 열린 Patch 가 1건이라도 있으면
// done 을 막는다 — 그래서 low 1건이 스토리를 한 라운드(수십만 토큰) 더 돌렸다.
// 무엇: N차(fromRound · 기본 3) 이상의 리뷰 라운드에서 **high/critical 이 아닌** 열린 Patch 를 ⏭️ Defer 로 닫고 deferred-work 로
// 넘긴다(원장 형식 = `- [x] ~~원문~~ — ⏭️ …` · story-ledger-guard 래칫 통과). 이월 금지 5범주(NO_DEFER_RE)는 심각도 무관 그대로 둔다 —
// 판정은 **들여쓴 이어지는 줄까지 포함한 지적 전문**으로 한다(Codex 2차 H1: 첫 줄만 보면 둘째 줄의 「개인정보」가 빠져나간다).
// 심각도 표기 없는 Patch 는 medium 으로 본다(리뷰 지시문이 표기를 의무화한다 · 5범주 어휘는 그래도 잡힌다).
// 대상: applyReviewTail = 파일의 **이번 라운드 블록**(before 를 주면 before 에 없던 리뷰 헤딩 중 마지막 — 삽입 위치가 파일 끝이 아닐 수 있다 · 2차 M3 ·
//       없으면 마지막 리뷰 헤딩)부터 같거나 얕은 깊이의 다음 ATX 헤딩(앞 공백 0~3 · 탭 구분 허용 · 2차 M5) 전 ·
//       applyReviewTailBlock = 삽입 전 렌더 블록 전체(Codex 경로 · 1차 M3). 펜스는 story-ledger.fenceStep(기호·길이 추적).
import { GUARD_TAG_RE, NO_DEFER_RE, hasGuardTag } from './providers/codex.mjs'
import { fenceStep, atxHeadingDepth, reviewRoundHeadingDepth } from '../story-ledger.mjs'
import { FOREIGN_MARK_RE, FOREIGN_MARK_SRC, markPaths } from './review-scope.mjs'

// 심각도는 닫는 강조 기호·공백 뒤에도 올 수 있다: `**[Review][Patch]**[high]` · `[Review][Patch] [low]` (1차 H2)
const OPEN_PATCH_RE = /^([ \t]*- )\[ \] ([*_]{0,2}\[Review\]\[Patch\][*_]{0,2}[ \t]*(?:\[([A-Za-z]+)\])?.*)$/
// ── 5범주 틈 좁히기(👤 2026-09-07 「나」) — 단어 목록(NO_DEFER_RE)만으로는 리뷰어가 에둘러 쓰면 medium 이 이월될 수 있다. 두 겹을 더한다.
// ① 리뷰어 표식(GUARD_TAG_RE): 지시문이 5범주 지적에 [5범주]([guard]·[no-defer] 동의어)를 붙이게 한다 — 표식이 있으면 심각도 무관 유지.
// ② 경로 보호: 지적이 가리키는 **파일 경로**가 민감 영역이면 문구와 무관하게 유지. 엔진 기본(프로젝트 공통 어휘) + autonomy.noDeferPaths(프로젝트 정규식 문자열 배열).
//    경로 토큰만 본다(본문 단어가 아니라) — "session" 같은 낱말이 산문에 있어도 경로가 아니면 안 잡힌다(과잉 유지로 꼬리 정책을 무력화하지 않게).
export const NO_DEFER_PATH_DEFAULT_RE = /(^|[/\\])(supabase|migrations?|auth|login|session|rls|polic(?:y|ies)|permissions?|roles?|billing|invoices?|payments?|charges?|청구|결제|vault|notify|notifications?|outbox|mail|sms|telegram|webhooks?|dispatch|deploy|wrangler|workflows|backup|restore|purge|secrets?|credentials?)(?=[/\\.\-_]|$)|(^|[/\\])\.env(?:\.|$)|\.(?:sql|pem|key)$/i
// 경로 토큰 — 허용 문자(유니코드 글자·숫자·_ . - / \)의 연속을 **한 번의 선형 스캔**으로 자른 뒤(Codex 2차 M1: 구분자 없는 4만 자에서 1.9초 → 선형),
// ① 구분자(/ 또는 \)가 든 것은 경로 ② 구분자 없는 점 토큰은 **위치 표기 안([…]·백틱)** 이거나 점파일(.env)이거나 알려진 파일 확장자일 때만 경로다 —
// `notifications.length`·`session.duration` 같은 산문 멤버식은 경로가 아니다(Codex 2차 M2). 따옴표·괄호·백틱은 문자 클래스 밖이라 자동 제외(1차 M3).
const RUN_RE = /[\p{L}\p{N}_.\-/\\]+/gu
const FILE_EXT_RE = /^(?:[cm]?[jt]sx?|sql|toml|jsonc?|ya?ml|md|env|sh|ps1|bat|cmd|py|rb|go|rs|java|kt|cs|php|tsv|csv|txt|html?|css|scss|svg|pem|key|crt|cer|p12|pfx|lock|cfg|ini|conf|properties|xml|gradle|dockerfile)$/i
export function pathTokens(text) {
  const src = String(text); const out = []
  for (const m of src.matchAll(RUN_RE)) {
    const raw = m[0]; const s = raw.replace(/[.,;:]+$/, '')
    if (s.length < 2 || /^\.{1,2}$/.test(s)) continue
    if (/[/\\]/.test(s)) { out.push(s); continue }
    const dot = s.lastIndexOf('.'); if (dot < 0) continue
    const before = src[m.index - 1] ?? '', after = src[m.index + raw.length] ?? ''
    const inRef = before === '[' || before === '`' || after === ']' || after === '`'
    if (inRef || s.startsWith('.') || FILE_EXT_RE.test(s.slice(dot + 1))) out.push(s)
  }
  return out
}
export function buildNoDeferPathRes(extra = []) {
  const res = [NO_DEFER_PATH_DEFAULT_RE]
  for (const s of Array.isArray(extra) ? extra : []) { try { res.push(new RegExp(String(s), 'i')) } catch { /* 잘못된 정규식은 무시(설정 오류가 밤을 세우지 않게) */ } }
  return res
}
const pathGuarded = (full, res) => pathTokens(full).some((p) => res.some((re) => re.test(p)))
// 지적의 이어지는 줄 = 들여쓴 줄(중첩 불릿 `  - …` 포함) · 빈 줄 뒤에 들여쓴 문단이 오면 그 문단까지(CommonMark 목록 항목 경계 · Codex 3차 H1).
// 헤딩·펜스(앞 공백 0~3)는 항목이 아니다.
const isIndented = (line) => /^[ \t]+\S/.test(line) && !atxHeadingDepth(line) && !/^ {0,3}(`{3,}|~{3,})/.test(line)
/** i 다음부터 to 전까지 이어지는 줄을 모은다 — 반환 [줄들, 다음 인덱스] */
function collectContinuation(lines, i, to) {
  const cont = []; let j = i + 1
  while (j < to) {
    if (lines[j].trim() === '') { let k = j + 1; while (k < to && lines[k].trim() === '') k++; if (k < to && isIndented(lines[k])) { j = k; continue } break }
    if (!isIndented(lines[j])) break
    cont.push(lines[j]); j++
  }
  return cont
}
const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim()

function rewriteRegion(lines, from, to, { round, date, story, noDeferPaths }) {
  const pathRes = buildNoDeferPathRes(noDeferPaths)
  const out = { deferred: [], kept: [] }
  let fence = null
  for (let i = from; i < to; i++) {
    const line = lines[i]
    const f = fenceStep(fence, line); fence = f.state
    if (f.toggled || fence) continue
    const m = OPEN_PATCH_RE.exec(line)
    if (!m) continue
    if (FOREIGN_MARK_RE.test(line)) continue // 다른 스토리 소관 줄은 이 스토리 몫이 아니다 — routeForeignFindings 가 소유 스토리로 이관한다
    const cont = collectContinuation(lines, i, to)
    const full = [line, ...cont].join('\n')
    const tagged = Boolean(m[3])
    const sev = (m[3] || 'medium').toLowerCase()
    if (sev === 'high' || sev === 'critical') { out.kept.push({ line: i + 1, why: sev }); continue }
    if (NO_DEFER_RE.test(full)) { out.kept.push({ line: i + 1, why: '이월 금지 5범주' }); continue }
    if (GUARD_TAG_RE.test(full)) { out.kept.push({ line: i + 1, why: '5범주 표식' }); continue }
    if (pathGuarded(full, pathRes)) { out.kept.push({ line: i + 1, why: '5범주 경로' }); continue }
    const body = m[2].replace(/\s+$/, '')
    lines[i] = m[1] + '[x] ~~' + body + '~~ — ⏭️ Defer(리뷰 꼬리 정책 · ' + round + '차 · ' + date + ' · deferred-work 이관)'
    out.deferred.push(oneLine(body + (cont.length ? ' ' + cont.map(oneLine).join(' ') : '')) + ' — ⏭️ 리뷰 꼬리 정책(' + story + ' ' + round + '차 · ' + date + ' · ' + (tagged ? sev : '심각도 미표기=medium') + ')')
  }
  return out
}

function finish(text, lines, nl, r, round) {
  if (!r.deferred.length) return { text, applied: false, deferred: [], kept: r.kept, why: round + '차 · 이월 대상 0건(high/5범주 유지 ' + r.kept.length + '건)' }
  return { text: lines.join(nl), applied: true, deferred: r.deferred, kept: r.kept, why: round + '차 · ⏭️ 이월 ' + r.deferred.length + '건 · high/5범주 유지 ' + r.kept.length + '건' }
}

const gate = (round, fromRound) => {
  const from = Number(fromRound)
  if (!(from > 0)) return '꼬리 정책 꺼짐(deferTailFromRound 0)'
  if (!(Number(round) >= from)) return round + '차 < 시작 라운드 ' + from + ' — 전 심각도 회수'
  return ''
}

/** 펜스 밖 리뷰 라운드 헤딩 [{i, depth, text}] */
function reviewHeadings(lines) {
  const out = []; let fence = null
  lines.forEach((line, i) => {
    const f = fenceStep(fence, line); fence = f.state
    if (f.toggled || fence) return
    const d = reviewRoundHeadingDepth(line)
    if (d) out.push({ i, depth: d, text: line.trim() })
  })
  return out
}

/**
 * 파일 전체에서 이번 라운드 블록에 적용한다(bmad-code-review 경로).
 * @param {string} md 스토리 원문(리뷰 기재 후)
 * @param {{round:number, fromRound?:number, date?:string, story?:string, before?:string|null, noDeferPaths?:string[]}} o
 *   round = 이번 라운드 번호 · before = 리뷰 워커 실행 전 원문(주면 그때 없던 헤딩 중 마지막을 이번 블록으로 고른다)
 * @returns {{text:string, applied:boolean, deferred:string[], kept:{line:number, why:string}[], why:string}}
 */
export function applyReviewTail(md, { round, fromRound = 3, date = '', story = '', before = null, noDeferPaths = [] } = {}) {
  const text = String(md ?? '')
  const base = { text, applied: false, deferred: [], kept: [] }
  const g = gate(round, fromRound); if (g) return { ...base, why: g }
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const heads = reviewHeadings(lines)
  if (!heads.length) return { ...base, why: '리뷰 라운드 헤딩 없음' }
  let pick = heads[heads.length - 1]
  if (before != null) {
    const seen = new Set(reviewHeadings(String(before).split(/\r?\n/)).map((h) => h.text))
    const fresh = heads.filter((h) => !seen.has(h.text))
    if (fresh.length) pick = fresh[fresh.length - 1]
  }
  // 블록 끝 = 같거나 얕은 깊이의 다음 ATX 헤딩(펜스 밖) — ### Review … 뒤의 ### Replan/회수 라운드 줄은 dev 몫이라 손대지 않는다
  let end = lines.length, fence = null
  for (let i = pick.i + 1; i < lines.length; i++) {
    const f = fenceStep(fence, lines[i]); fence = f.state
    if (f.toggled || fence) continue
    const d = atxHeadingDepth(lines[i])
    if (d && d <= pick.depth) { end = i; break }
  }
  return finish(text, lines, nl, rewriteRegion(lines, pick.i + 1, end, { round, date, story, noDeferPaths }), round)
}

/** 삽입 전 렌더 블록(헤딩 포함 · 한 라운드) 전체에 적용한다(Codex 경로). */
export function applyReviewTailBlock(block, { round, fromRound = 3, date = '', story = '', noDeferPaths = [] } = {}) {
  const text = String(block ?? '')
  const base = { text, applied: false, deferred: [], kept: [] }
  const g = gate(round, fromRound); if (g) return { ...base, why: g }
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  return finish(text, lines, nl, rewriteRegion(lines, 0, lines.length, { round, date, story, noDeferPaths }), round)
}

// ── 다른 스토리 소관 지적 이관(2026-10-02 5-18·4-18 오귀속 실사고) ──────────────────────────────────────────────
// 리뷰어가 변경 파일 목록 밖 파일의 문제에 `[다른 스토리 소관: <경로>]` 를 붙이면 그 줄은 이 스토리의 열린 Patch 가 아니다.
// 엔진이 `- [x] ~~원문~~ — ⏭️ 다른 스토리 소관: <경로>(이관 · 소유 <키> · 날짜)` 로 닫고(원장 가드 닫힘 기호 ⏭️) deferred-work 로 넘긴다 —
// 지적은 사라지지 않는다. 이월 금지 5범주·high 도 같은 길로 **소유 스토리 몫으로** 이관하되 guarded 표시를 남긴다.
// ── 자기 몫 되찾기(2026-12-01 바로원 16-1·16-2·16-3 실사고) ─ 코드가 앞선 STOP 보존 커밋으로 저장돼 차이가 문서뿐이면 리뷰어가 자기 File List
// 파일에도 표식을 붙인다 → 높음·5범주 지적이 「소유 미상」·엉뚱한 스토리로 닫혔다. **다른 처리보다 먼저** 표식을 떼어 이 스토리의 열린 지적으로 되돌린다:
//   own     = 표식 경로 중 하나라도 이 스토리 것(다른 스토리와 같이 가진 파일 포함 · 심각도 무관)
//   unowned = 어느 활성 스토리도 갖지 않은 경로(저장소 경로가 아닌 스토리 키·자리표시 포함)가 있고 지적이 high/5범주
// 나머지(진짜 다른 스토리 파일 · 소유 미상 medium/low)는 종전대로 routeForeignFindings 가 이관한다.
const FOREIGN_OPEN_RE = /^([ \t]*- )\[ \] ([*_]{0,2}\[Review\]\[(?:Patch|Decision)\].*\[다른 스토리 소관:.*)$/
const foreignMarks = (text) => [...String(text).matchAll(new RegExp(FOREIGN_MARK_SRC, 'g'))].map((m) => (m[1] ?? '').trim())
const ownersOf = (raw, ownerOf) => markPaths(raw).map((cands) => {
  for (const c of cands) { let o = ''; try { o = String(ownerOf(c) ?? '') } catch { o = '' } if (o) return o }
  return ''
})
const isGuarded = (head, full, pathRes) => /\[(?:high|critical)\]/i.test(head) || NO_DEFER_RE.test(full) || GUARD_TAG_RE.test(full) || pathGuarded(full, pathRes)
/** 표식을 떼고 남길 이유 — 'own' · 'unowned' · ''(이관 대상) */
function reclaimWhy(marks, { isOwn, ownerOf, guarded }) {
  const mine = (p) => { try { return Boolean(isOwn(p)) } catch { return false } }
  if (marks.some((raw) => markPaths(raw).some((cands) => cands.some(mine)))) return 'own'
  if (!guarded) return ''
  return marks.some((raw) => { const o = ownersOf(raw, ownerOf); return !o.length || o.includes('') }) ? 'unowned' : ''
}
const stripMarks = (s) => String(s ?? '').replace(new RegExp('[ \\t]*' + FOREIGN_MARK_SRC + '[ \\t]*', 'g'), ' ').trim()
const reclaimNote = (why, marks) => ' (엔진: 이관 표식 뗌 — ' + (why === 'own' ? '이 스토리 파일: ' : '소유 스토리 없음: ') + (marks.filter(Boolean).join(', ') || '경로 없음') + ')'

/** 스토리 원문의 열린 지적 줄에서 자기 몫·소유 미상(high/5범주) 표식을 뗀다(Claude 길 · 줄 수·개행 보존). */
export function reclaimForeignMarks(md, { isOwn = () => false, ownerOf = () => '', noDeferPaths = [] } = {}) {
  const text = String(md ?? '')
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const pathRes = buildNoDeferPathRes(noDeferPaths)
  const reclaimed = []
  let fence = null
  for (let i = 0; i < lines.length; i++) {
    const f = fenceStep(fence, lines[i]); fence = f.state
    if (f.toggled || fence) continue
    const m = FOREIGN_OPEN_RE.exec(lines[i])
    if (!m) continue
    const marks = foreignMarks(lines[i])
    const why = reclaimWhy(marks, { isOwn, ownerOf, guarded: isGuarded(lines[i], [lines[i], ...collectContinuation(lines, i, lines.length)].join('\n'), pathRes) })
    if (!why) continue
    lines[i] = m[1] + '[ ] ' + stripMarks(m[2]) + reclaimNote(why, marks)
    reclaimed.push({ why, paths: marks })
  }
  return { text: reclaimed.length ? lines.join(nl) : text, reclaimed }
}

/** Codex 리뷰 JSON 의 findings 에 같은 규칙을 **렌더 전에** 적용한다(high·상태·인박스 결정이 제목 표식으로 판정되므로). 입력은 바꾸지 않는다. */
export function reclaimForeignFindings(findings, { isOwn = () => false, ownerOf = () => '', noDeferPaths = [] } = {}) {
  const pathRes = buildNoDeferPathRes(noDeferPaths)
  const reclaimed = []
  const out = (Array.isArray(findings) ? findings : []).map((f) => {
    const full = [f.title, f.detail, f.evidence].map((s) => String(s ?? '')).join('\n')
    const marks = foreignMarks(full)
    if (!marks.length) return f
    const why = reclaimWhy(marks, { isOwn, ownerOf, guarded: isGuarded('[' + f.severity + ']', full + '\n' + String(f.file ?? ''), pathRes) })
    if (!why) return f
    reclaimed.push({ why, paths: marks })
    return { ...f, title: stripMarks(f.title) || '(제목 없음)', detail: stripMarks(f.detail) + reclaimNote(why, marks), evidence: f.evidence ? stripMarks(f.evidence) : f.evidence }
  })
  return { findings: out, reclaimed }
}

// ── 기존 문제로 닫힌 5범주 되돌리기(👤 2026-12-01 「같이 막기」 · 바로원 16-1 「잘린 보관함 사본」) ─ 리뷰어가 「전부터 있던 문제」·취향으로 분류해
// `- [x] [Review][Defer]` 로 바로 닫은 지적에 [5범주] 표식이 있으면 열린 high Patch 로 되돌린다(Codex 길은 renderReviewFindings 가 같은 일을 한다).
// 낱말·경로는 보지 않는다 — 「배포」「금액」이 든 Defer 가 실기록 226건이라 전부 열면 리뷰가 끝나지 않는다.
const CLOSED_DEFER_RE = /^([ \t]*- )\[x\] ([*_]{0,2})\[Review\]\[(?:Defer|Optional)\]([*_]{0,2})[ \t]*(?:\[(?:critical|high|medium|med|low)\])?[ \t]*(.*)$/i
/** @param {{before?:string}} o before = 리뷰 워커 실행 전 원문 — 그때 이미 있던 줄은 다시 열지 않는다. */
export function promoteGuardedDefers(md, { before = '' } = {}) {
  const text = String(md ?? '')
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const seen = new Set(String(before ?? '').split(/\r?\n/))
  const promoted = []
  let fence = null
  for (let i = 0; i < lines.length; i++) {
    const f = fenceStep(fence, lines[i]); fence = f.state
    if (f.toggled || fence) continue
    const m = CLOSED_DEFER_RE.exec(lines[i])
    if (!m || seen.has(lines[i])) continue
    if (!hasGuardTag([lines[i], ...collectContinuation(lines, i, lines.length)].join('\n'))) continue
    const body = m[4].replace(/[ \t]*⏭️[ \t]*/gu, ' ').trim()
    lines[i] = m[1] + '[ ] ' + m[2] + '[Review][Patch]' + m[3] + '[high] ' + body + ' (이월 금지 5범주 — 엔진 승격)'
    promoted.push(oneLine(body))
  }
  return { text: promoted.length ? lines.join(nl) : text, promoted }
}

/** run-summary 한 줄(공용) */
export const summarizeReclaimed = (reclaimed) => `「다른 스토리 소관」 표식 뗌 ${reclaimed.length}건 — 이 스토리 몫으로 남긴다(${reclaimed.map((r) => `${r.paths.filter(Boolean).join(', ') || '경로 없음'}: ${r.why === 'own' ? '이 스토리 파일' : 'high/5범주인데 소유 스토리 없음'}`).join(' · ')})`

/**
 * @param {string} md 스토리 원문 또는 렌더 블록
 * @param {{date?:string, ownerOf?:(path:string)=>string}} o ownerOf = 경로 → 소유 스토리 키('' = 미상)
 * @returns {{text:string, closed:{path:string, owner:string, guarded:boolean, text:string}[]}}
 */
export function routeForeignFindings(md, { date = '', ownerOf = () => '' } = {}) {
  const text = String(md ?? '')
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const closed = []
  let fence = null
  for (let i = 0; i < lines.length; i++) {
    const f = fenceStep(fence, lines[i]); fence = f.state
    if (f.toggled || fence) continue
    const m = FOREIGN_OPEN_RE.exec(lines[i])
    if (!m) continue
    const cont = collectContinuation(lines, i, lines.length)
    const full = [lines[i], ...cont].join('\n')
    const path = foreignMarks(lines[i])[0] ?? ''
    const owner = [...new Set(ownersOf(path, ownerOf).filter(Boolean))].join(', ') || '소유 미상'
    const guarded = /\[(?:high|critical)\]/i.test(lines[i]) || NO_DEFER_RE.test(full) || GUARD_TAG_RE.test(full)
    const body = m[2].replace(/\s+$/, '')
    lines[i] = m[1] + '[x] ~~' + body + '~~ — ⏭️ 다른 스토리 소관: ' + path + '(이관 · 소유 ' + owner + (date ? ' · ' + date : '') + ')'
    closed.push({ path, owner, guarded, text: oneLine(body + (cont.length ? ' ' + cont.map(oneLine).join(' ') : '')) })
  }
  return { text: closed.length ? lines.join(nl) : text, closed }
}
