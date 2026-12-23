// story-writes.mjs — 스토리 원장·sprint-status·deferred-work 에 대한 **순수 텍스트 변환**.
//
// 왜 엔진(node)이 직접 쓰나: Codex 리뷰는 read-only 샌드박스라 파일을 못 쓴다. 대신 구조화 JSON 을 받아
// 여기서 bmad-code-review 와 같은 자리·같은 형식으로 기재한다(형식은 providers/codex.mjs 렌더러 소유).
// 개행은 원문(CRLF/LF)을 따른다 — Windows 파일 교훈(CRLF 주의).
import { openFindings } from '../story-ledger.mjs'

const eol = (text) => (String(text).includes('\r\n') ? '\r\n' : '\n')
const withEol = (block, nl) => String(block).replace(/\r?\n/g, nl)

/** `## Tasks …` 절 끝(다음 `## ` 앞)에 블록을 붙인다 — 편성기(readStorySignals)가 Tasks 절 안의 `- [ ]` 를
 *  일감으로 세므로 **반드시 그 절 안**이어야 한다. Tasks 절이 없으면 파일 끝에 `### Review Findings` 를 연다. */
export function insertReviewFindings(md, block) {
  const text = String(md ?? '')
  const nl = eol(text)
  const b = withEol(block, nl)
  const tasksAt = text.search(/^## Tasks/m)
  if (tasksAt < 0) return text.replace(/\s*$/, '') + nl + nl + '### Review Findings' + nl + nl + b + nl
  const rest = text.slice(tasksAt + 1)
  const nextH2 = rest.search(/^## /m)
  const endIdx = nextH2 < 0 ? text.length : tasksAt + 1 + nextH2
  const before = text.slice(0, endIdx).replace(/\s*$/, '')
  const after = text.slice(endIdx)
  return before + nl + nl + b + nl + nl + after
}

/** 스토리 `Status: <값>` 줄(첫 등장) — 뒤의 주석은 보존 */
export function setStoryStatus(md, status) {
  const text = String(md ?? '')
  const re = /^(Status:[ \t]*)(\S+)/m
  if (!re.test(text)) return { text, changed: false }
  const next = text.replace(re, (_, p) => `${p}${status}`)
  return { text: next, changed: next !== text }
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** sprint-status.yaml 의 `  <key>: <status>` 한 줄만 바꾼다 — 주석·다른 줄·STATUS DEFINITIONS 보존.
 *  last_updated 는 값만 갱신(뒤 주석 보존). 키가 없으면 changed=false(호출부가 경고). */
export function setSprintStatus(yaml, key, status, date) {
  const text = String(yaml ?? '')
  const re = new RegExp('^( {2}' + escapeRe(key) + ':[ \\t]*)(backlog|ready-for-dev|in-progress|review|done)\\b', 'm')
  if (!re.test(text)) return { text, changed: false }
  let next = text.replace(re, (_, p) => `${p}${status}`)
  if (date) next = next.replace(/^(last_updated:[ \t]*)(\S+)/m, (_, p) => `${p}${date}`)
  return { text: next, changed: next !== text }
}

/** 열린 findings 수 — 편성기와 엔진이 다르게 세면 안 되므로 story-ledger `openFindings` 를 그대로 쓴다(2026-12-23 — 종전엔 정규식 사본).
 *  이전 라운드의 열린 Patch/Decision 이 남아 있으면 「이번 라운드 0건」이어도 done 이 아니다(F30).
 *  `[다른 스토리 소관: …]` 표식 줄은 세지 않되, high·5범주는 담당 접수가 확인돼 닫힐 때까지 센다. */
export const countOpenFindings = (text, tag) => openFindings(String(text ?? ''), tag)

/** DECISIONS-INBOX.md 맨 위(H1 아래)에 결정 대기 절을 끼운다 — 편성기 규칙 2 는 인박스에 스토리 번호(예 2.3)가
 *  있는지 본다(단일 창구). 형식은 현행 인박스 관례(`## 🟠 결정 대기 — … (등재 <날짜> …)`). */
export function appendDecisionsInbox(text, { storyKey, date, decisions = [], source = 'Codex 교차리뷰(무인 배치)', mode = 'wait' }) {
  const t = String(text ?? '')
  if (!decisions.length) return t
  const nl = eol(t)
  const short = storyKey.split('-').slice(0, 2).join('.')
  // mode 'post-hoc'(자율운전 full · 2026-09-03): 사람 결정 대기가 아니라 **AI 결정 후보**로 등재한다 —
  // 다음 라운드(replan/dev)가 ⭐추천안을 자동 채택하고 근거를 이 인박스에 남기며, 사람은 사후 확인만 한다.
  if (mode === 'post-hoc') {
    const section = [
      `## 🔵 사후 확인 — AI 결정 후보 Story ${short} ${source} Decision ${decisions.length}건 (등재 ${date} · 자율운전: 다음 라운드가 추천안을 자동 채택)`,
      '',
      `스토리 파일 \`${storyKey}.md\` 의 Review Findings 절에 \`- [ ] [Review][Decision]\` 로 기재됨. 다음 replan/dev 라운드가 ⭐추천안을 채택해 \`- [x] ~~원문~~ — ✅ AI 결정(날짜 · 선택 · 사후 확인)\` 로 닫고 근거를 아래 절에 남긴다. 되돌리려면 「내가 할 일 뭐야」에서 그 항목을 뒤집는다.`,
      '',
      ...decisions.map((d) => `- ${d}`),
      '',
    ].join(nl)
    return insertBelowH1(t, section, nl)
  }
  const section = [
    `## 🟠 결정 대기 — Story ${short} ${source} Decision ${decisions.length}건 (등재 ${date} · 무인 규칙 ③ 정책/UX 판단은 즉시 대기)`,
    '',
    `스토리 파일 \`${storyKey}.md\` 의 Review Findings 절에 \`- [ ] [Review][Decision]\` 로 기재됨. 확정되면 그 줄을 \`- [x] ~~원문~~ — ✅ 👤 확정(날짜 · 선택)\` 로 닫고 이 절을 「✅ 해소」로 바꾼다.`,
    '',
    ...decisions.map((d) => `- ${d}`),
    '',
  ].join(nl)
  return insertBelowH1(t, section, nl)
}

/** H1 바로 아래에 절을 끼운다(H1 이 없으면 맨 앞) — 결정 대기·사후 확인 절이 같은 자리를 쓴다. */
function insertBelowH1(t, section, nl) {
  const h1End = t.search(/\r?\n/)
  if (!t.startsWith('#') || h1End < 0) return section + nl + t
  const head = t.slice(0, h1End)
  const rest = t.slice(h1End).replace(/^(\r?\n)+/, '')
  return head + nl + nl + section + nl + rest
}

/** deferred-work.md 끝에 절 하나 추가 (bmad-code-review step-04 §2 와 같은 제목 형식) */
export function appendDeferredWork(text, heading, bullets) {
  const t = String(text ?? '')
  const nl = eol(t)
  if (!bullets || bullets.length === 0) return t
  const body = [`## ${heading}`, '', ...bullets.map((b) => `- ${b}`)].join(nl)
  return t.replace(/\s*$/, '') + nl + nl + body + nl
}

/** 이관 접수 증거 — 원장에 이 지적이 이 담당 몫의 **열린 목록 줄**로 적혀 있는가(쓴 뒤 다시 읽은 원장으로 확인한다). */
export const hasForeignReceipt = (ledger, it) => Boolean(it?.owner) &&
  String(ledger ?? '').split(/\r?\n/).some((l) => l.startsWith(`- ${it.text} — ⏭️ 다른 스토리 소관(소유 = ${it.owner} · `))

/** 다른 스토리 소관 지적(review-tail.routeForeignFindings 의 closed)을 소유 스토리별 절로 deferred-work 끝에 붙인다 — **멱등**:
 *  같은 지적 원문이 이미 「다른 스토리 소관(」 꼬리로 적혀 있으면 다시 넣지 않는다(다음 라운드가 같은 지적을 또 내도 한 번만).
 *  high·5범주(guarded)는 **그 담당 몫의 열린 줄**이 있을 때만 이미 적힌 것으로 본다 — 「소유 미상」·다른 담당·해결 표시(✅)가 붙은 옛 줄은 접수가 아니다. */
export function appendForeignDeferred(text, { storyKey = '', date = '', source = 'code review', items = [] } = {}) {
  let t = String(text ?? '')
  const seen = new Set()
  const byOwner = new Map()
  for (const it of items ?? []) {
    // 2026-12-19 BarosOne 원장 651: 닫을 때 줄 머리(「- 」와 원문 사이)에 ✅ 해결 표시를 붙이는 관행이라 「- 원문」 열쇠로는 못 찾아
    // 같은 지적이 다시 이관됐다 — 목록 줄 어디에든 「원문 — ⏭️ 다른 스토리 소관(」이 있으면 이미 이관된 것으로 본다.
    const key = `${it.text} — ⏭️ 다른 스토리 소관(`
    if (seen.has(it.text) || (it.guarded ? hasForeignReceipt(t, it) : t.split(/\r?\n/).some((l) => /^\s*- /.test(l) && l.includes(key)))) continue
    seen.add(it.text)
    const owner = it.owner || '소유 미상'
    if (!byOwner.has(owner)) byOwner.set(owner, [])
    byOwner.get(owner).push(`${it.text} — ⏭️ 다른 스토리 소관(소유 = ${owner} · 출처 ${storyKey} · ${date} · 대상 ${it.path})${it.guarded ? ' ⚠ high/이월 금지 5범주 — 소유 스토리가 반드시 회수' : ''}`)
  }
  for (const [owner, bullets] of byOwner) t = appendDeferredWork(t, `Deferred from: ${source} of ${storyKey} (${date}) — 다른 스토리 소관(소유 = ${owner})`, bullets)
  return t
}

/** `### Completion Notes List` **줄** 바로 아래에 완료 기록 블록을 끼운다.
 *  ⚠️ 문자열 `replace(heading, …)` 이 아니라 **줄 단위 일치**다 — 2026-09-06 실사고: 2-22 의 Patch finding 본문에
 *  "### Completion Notes List" 라는 문구가 들어 있어 첫 문자열 일치가 그 줄 한가운데였고, 블록이 줄을 두 동강 내
 *  「✅ 해소」 꼬리를 잘라 원장 가드(닫힘 표기)가 RED 가 됐다. 헤딩 줄이 없으면 파일 끝에 헤딩을 연다. */
export function appendCompletionNotes(md, notes) {
  const text = String(md ?? '')
  const nl = eol(text)
  const block = withEol(notes, nl)
  const heading = '### Completion Notes List'
  const lines = text.split(nl)
  const at = lines.findIndex((l) => l.trim() === heading)
  if (at < 0) return text.replace(/\s*$/, '') + nl + nl + heading + nl + nl + block + nl
  lines.splice(at + 1, 0, '', block)
  return lines.join(nl)
}
