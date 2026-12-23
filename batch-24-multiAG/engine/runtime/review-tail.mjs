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
import { NO_DEFER_RE } from './providers/codex.mjs'
import { fenceStep, atxHeadingDepth, reviewRoundHeadingDepth } from '../story-ledger.mjs'
import { FOREIGN_MARK, FOREIGN_MARK_RE, addFileListPaths, violatesOwnAc } from './review-scope.mjs'

// 심각도는 닫는 강조 기호·공백 뒤에도 올 수 있다: `**[Review][Patch]**[high]` · `[Review][Patch] [low]` (1차 H2)
const OPEN_PATCH_RE = /^([ \t]*- )\[ \] ([*_]{0,2}\[Review\]\[Patch\][*_]{0,2}[ \t]*(?:\[([A-Za-z]+)\])?.*)$/
// ── 5범주 틈 좁히기(👤 2026-09-07 「나」) — 단어 목록(NO_DEFER_RE)만으로는 리뷰어가 에둘러 쓰면 medium 이 이월될 수 있다. 두 겹을 더한다.
// ① 리뷰어 표식: 지시문이 5범주 지적에 [5범주]([guard]·[no-defer] 동의어)를 붙이게 한다 — 표식이 있으면 심각도 무관 유지.
const GUARD_TAG_RE = /\[(5범주|guard|no-defer)\]/i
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

// ── 중요 지적은 넘기지 않는다(2026-12-23 · BarosOne 22-7 5차 high 4건이 「소유 미상」·엉뚱한 스토리로 닫혔다) ─────────────────
// high·5범주·이 스토리 AC 위반(그리고 심각도를 모르는 것)은 표식을 떼어 **찾은 스토리의 보통 열린 지적**으로 둔다 — 그 뒤 계수·회수 개발·재검토·완료·상한은
// 다른 지적과 같은 길이다. 고칠 파일은 File List 에 더한다. 나머지(medium·low)만 아래 routeForeignFindings 로 넘어간다.
export const OUT_OF_SCOPE_MARK = '[범위 밖 파일:'
// 대괄호가 든 동적 경로(`[id]` · `[[...slug]]`)도 끝까지 읽는다 · 「a.py · b.js」「a.ts:12」를 받는다
const MARK_PATH_RE = /\[다른 스토리 소관:[ \t]*((?:[^[\]]|\[(?:[^[\]]|\[[^[\]]*\])*\])*)\]/g
const unmark = (s) => String(s ?? '').replaceAll(FOREIGN_MARK, OUT_OF_SCOPE_MARK)
const markedPaths = (s) => [...String(s ?? '').matchAll(MARK_PATH_RE)].flatMap((m) => m[1].split(/\s+·\s+|,\s*|\s+및\s+/))
  .map((p) => p.replace(/`/g, '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/:\d+(?:[-~:]\d+)?$/, '')).filter((p) => /^[^\s<>]*[/.][^\s<>]*$/.test(p))
const isImportant = (sev, full, { story, noDeferPaths }) => !/^(?:medium|low)$/i.test(sev ?? '') || NO_DEFER_RE.test(full) || GUARD_TAG_RE.test(full) ||
  pathGuarded(full, buildNoDeferPathRes(noDeferPaths)) || violatesOwnAc(full, story)
const FINDING_SEV_RE = /\[Review\]\[(Patch|Decision)\][*_]{0,2}[ \t]*(?:\[(high|critical|medium|low)\])?/i
const MARKED_OPEN_RE = /^([ \t]*- )\[ \] ([*_]{0,2}\[Review\]\[(?:Patch|Decision)\].*\[다른 스토리 소관:.*)$/
// 옛 엔진이 담당 없이 닫은 줄. 뒤에 사람·개발자가 덧붙인 말(해소 기록 등)이 있으면 손대지 않는다.
const OLD_UNOWNED_RE = /^([ \t]*- )\[x\] ~~([*_]{0,2}\[Review\]\[(?:Patch|Decision)\].*\[다른 스토리 소관:.*)~~ — ⏭️ 다른 스토리 소관: .*\(이관 · 소유 소유 미상(?: · [^()]*)?\)[ \t]*$/
/** 스토리 본문의 중요 지적을 이 스토리 몫으로 되돌린다(순수 · 멱등) — ① 열린 표식 줄 ② 옛 엔진이 「소유 미상」으로 닫은 줄 중 high 로 적혔거나 5범주가 분명한 것
 *  (등급 없는 옛 결정 항목 · 이월 원장 ledger 에 해결(✅·취소선)로 적힌 것은 열지 않는다). 이미 done 인 스토리에는 부르지 않는다.
 *  @param {{story?:string, noDeferPaths?:string[], ledger?:string}} o
 *  @returns {{text:string, kept:number, reopened:number}} */
export function keepImportantFindings(md, { story = '', noDeferPaths = [], ledger = '' } = {}) {
  const text = String(md ?? '')
  if (!FOREIGN_MARK_RE.test(text)) return { text, kept: 0, reopened: 0 }
  const lines = text.split(/\r?\n/), paths = []
  const solved = (body) => String(ledger).split(/\r?\n/).some((l) => /^\s*- (?:~~|\[x\]|.*✅)/i.test(l) && l.includes(oneLine(body)))
  let kept = 0, reopened = 0, fence = null
  for (let i = 0; i < lines.length; i++) {
    const f = fenceStep(fence, lines[i]); fence = f.state
    if (f.toggled || fence) continue
    const open = MARKED_OPEN_RE.exec(lines[i]), old = open ? null : OLD_UNOWNED_RE.exec(lines[i])
    const m = open ?? old
    if (!m) continue
    const full = [m[2], ...collectContinuation(lines, i, lines.length)].join('\n')
    const [head, tag, sev] = FINDING_SEV_RE.exec(m[2])
    if (open ? !isImportant(sev, full, { story, noDeferPaths })
      : !(/^(?:high|critical)$/i.test(sev ?? '') || ((sev || tag === 'Patch') && (NO_DEFER_RE.test(full) || GUARD_TAG_RE.test(full)))) || solved(full)) continue
    paths.push(...markedPaths(m[2]))
    // 심각도 없는 Patch 는 꼬리 정책이 medium 으로 읽는다 — 중요로 본 것을 적어 둔다
    lines[i] = m[1] + '[ ] ' + unmark(!sev && tag === 'Patch' ? m[2].replace(head, `${head.trimEnd()}[high] `) : m[2])
    if (open) kept++; else reopened++
  }
  if (!kept && !reopened) return { text, kept, reopened }
  return { text: addFileListPaths(lines.join(text.includes('\r\n') ? '\r\n' : '\n'), paths), kept, reopened }
}
/** 같은 규칙을 Codex 리뷰 JSON 에 — 기재·계수·결정 인박스가 이 스토리의 보통 지적과 같은 길을 타게 렌더 **전에** 표식을 뗀다. */
export function keepImportantJson(findings, o = {}) {
  const paths = []
  const out = (Array.isArray(findings) ? findings : []).map((f) => {
    const full = [f.title, f.detail, f.evidence].join('\n')
    if (!FOREIGN_MARK_RE.test(full) || !isImportant(f.severity, `${full}\n${f.file ?? ''}`, { story: o.story ?? '', noDeferPaths: o.noDeferPaths ?? [] })) return f
    paths.push(...markedPaths(full))
    return { ...f, severity: f.severity || 'high', title: unmark(f.title), detail: unmark(f.detail), evidence: unmark(f.evidence) }
  })
  return { findings: out, paths }
}

// ── 다른 스토리 소관 지적 이관(2026-10-02 5-18·4-18 오귀속 실사고) ──────────────────────────────────────────────
// 리뷰어가 변경 파일 목록 밖 파일의 문제에 `[다른 스토리 소관: <경로>]` 를 붙이면 그 줄은 이 스토리의 열린 Patch 가 아니다.
// 엔진이 `- [x] ~~원문~~ — ⏭️ 다른 스토리 소관: <경로>(이관 · 소유 <키> · 날짜)` 로 닫고(원장 가드 닫힘 기호 ⏭️) deferred-work 로 넘긴다 —
// 지적은 사라지지 않는다. 중요 지적은 호출부가 위에서 이미 표식을 뗐으므로 여기 오지 않는다(guarded 표시는 종전 원장 형식).
const FOREIGN_OPEN_RE = /^([ \t]*- )\[ \] ([*_]{0,2}\[Review\]\[(?:Patch|Decision)\].*?\[다른 스토리 소관:[ \t]*([^\]]*)\].*)$/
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
    const path = m[3].trim()
    let owner
    try { owner = String(ownerOf(path) ?? '') } catch { owner = '' }
    owner = owner || '소유 미상'
    const guarded = /\[(?:high|critical)\]/i.test(lines[i]) || NO_DEFER_RE.test(full) || GUARD_TAG_RE.test(full)
    const body = m[2].replace(/\s+$/, '')
    lines[i] = m[1] + '[x] ~~' + body + '~~ — ⏭️ 다른 스토리 소관: ' + path + '(이관 · 소유 ' + owner + (date ? ' · ' + date : '') + ')'
    closed.push({ path, owner, guarded, text: oneLine(body + (cont.length ? ' ' + cont.map(oneLine).join(' ') : '')) })
  }
  return { text: closed.length ? lines.join(nl) : text, closed }
}
