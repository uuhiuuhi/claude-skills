#!/usr/bin/env node
// feed-scan.mjs — 러너일감 후보 찾기(읽기 전용).
//
// 근거가 있는 줄만 후보로 낸다: ① 미룬 작업 원장에서 지난번 뒤로 새로 열린 줄 ② 출처 스토리가 막 끝났거나
// 지금 돌고 있는 줄(조건부) ③ 지난번에 「다음 후보」로 넘긴 줄 ④ 회고 조치 항목(action_items · status open).
// 사람 판단이 필요한 줄은 후보에서 빼고 「사람 판단 정리표」로 보낸다.
//
// 이 파일은 프로젝트 파일을 **쓰지 않는다**. `--out <폴더>` 를 주면 그 폴더에만 report.md · request.json 을 쓴다
// (폴더가 프로젝트 저장소 안이면 거부). 요청서를 러너 대기열에 넣는 것은 SKILL.md 절차(사람·러너 창 확인 뒤)다.
// 요청서 양식 = v2(runner-feed/request/2 · references/REQUEST-FORM.md) — 넣기 전 `request-lib.mjs validate` 통과 필수.
//
// 이미 있는 기능은 러너 엔진(batch-24-multiAG/engine)의 것을 그대로 쓴다:
//   parseSprint(상태표) · parallelHazardsExtended(File List 겹침) · parseDependsOn(선행) · needsHuman/buildQuestion/renderQuestion(사람 질문)

import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync, mkdirSync, writeFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve, relative, isAbsolute, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { homedir } from 'node:os'

const HERE = dirname(fileURLToPath(import.meta.url))
const ENGINE = process.env.RUNNER_FEED_ENGINE ?? resolve(HERE, '../../batch-24-multiAG/engine')
const eng = (f) => import(pathToFileURL(join(ENGINE, f)).href)
const { parseSprint } = await eng('story-ledger.mjs')
const { parallelHazardsExtended } = await eng('conflicts.mjs')
const { parseDependsOn } = await eng('plan-dag.mjs')
const { needsHuman, buildQuestion, renderQuestion, pendingKeys } = await eng('decisions.mjs')
const { SCHEMA_V2, retroFingerprint, sprintStatuses, isDone, lfLines } = await import(pathToFileURL(join(HERE, 'request-lib.mjs')).href)

// v2(2026-12-20 · E2): 받는 쪽 검사기 = request-lib.mjs validate · 기준 = 40자리 커밋(작업 트리 기준 금지)
// · 「기준 커밋 판 후보」와 「지금 사람 게이트」를 따로 읽어 대조한다(PLAN 10절 N10).
export const REQUEST_SCHEMA = SCHEMA_V2

// ── 미룬 작업 원장 ───────────────────────────────────────────────────────────
const isItem = (l) => /^- /.test(l)
const isClosed = (l) => /^- (\[x\] )?~~/.test(l) || /^- \[x\]/i.test(l) || /^- ✅/.test(l)

/** 원장 → 맨 바깥 목록 줄들. 줄 번호는 1부터. */
export function parseLedger(text) {
  const lines = String(text ?? '').split('\n')
  const out = []
  let section = ''
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (/^## /.test(l)) { section = l.slice(3).trim(); continue }
    if (!isItem(l)) continue
    const head = (/\*\*(.+?)\*\*/.exec(l)?.[1] ?? l.slice(2, 140)).trim()
    const tag = /\[(\d+)\.(\d+)\]/.exec(l.slice(0, 40)) ?? /Story (\d+)\.(\d+)/.exec(section)
    const sev = /\[(?:[^\]]*?)(high|medium|low)\b/.exec(l.slice(0, 120))?.[1] ?? null
    const fiveCat = /5범주(?!\s*해당\s*(0|없음))/.test(l.slice(0, 200)) && !/이월 금지 5범주 해당 0/.test(l.slice(0, 200))
    const humanOwned = /소유\s*=\s*(사람|👤)/.test(section) || /사람 확인|👤 (결정|확인|승인)/.test(l.slice(0, 300))
    const files = [...new Set([...l.matchAll(/`([A-Za-z0-9_.@/-]+\/[A-Za-z0-9_.@-]+\.[a-z]{1,5})(?::[\d,\-→:]+)?`/g)].map((m) => m[1]))]
    out.push({ line: i + 1, text: l, head, open: !isClosed(l), story: tag ? `${tag[1]}-${tag[2]}` : null, severity: sev, fiveCat, humanOwned, files, section })
  }
  return out
}

/** 지난번 판에는 열려 있지 않던(또는 없던) 열린 줄 — 같은 줄 글자로 비교한다(줄 번호는 밀린다). */
export function newOpenSince(baseItems, nowItems) {
  const base = new Set(baseItems.filter((x) => x.open).map((x) => x.text))
  return nowItems.filter((x) => x.open && !base.has(x.text))
}

// ── 상태표 ───────────────────────────────────────────────────────────────────
export const shortOf = (key) => String(key ?? '').split('-').slice(0, 2).join('-')
export function statusMap(sprintText) {
  const m = new Map()
  for (const r of parseSprint(String(sprintText ?? ''))) m.set(shortOf(r.key), r)
  return m
}

/** 러너가 아직 손대지 않은 일감 수(backlog · ready-for-dev · 편성 제외 표시 없는 것). */
export function queuedCount(sprintText) {
  return parseSprint(String(sprintText ?? '')).filter((r) => (r.status === 'backlog' || r.status === 'ready-for-dev') && !r.optOut && !r.gates?.human?.length).length
}

/** 회고 대기: `epic-N: done` 인데 `epic-N-retrospective` 가 done 이 아닌 에픽. */
export function epicsAwaitingRetro(sprintText) {
  const t = String(sprintText ?? '')
  const done = [...t.matchAll(/^ {2}epic-(\d+): *done\b/gm)].map((m) => Number(m[1]))
  return done.filter((n) => !new RegExp(`^ {2}epic-${n}-retrospective: *done\\b`, 'm').test(t))
}

/** 회고 조치 항목(sprint-status `action_items:` 또는 회고 문서 끝 yaml) 중 status open. */
export function openRetroActions(text) {
  const t = String(text ?? '')
  const at = t.search(/^action_items:\s*$/m)
  if (at < 0) return []
  const out = []
  let cur = null
  for (const l of t.slice(at).split('\n').slice(1)) {
    if (/^\S/.test(l) && !/^```/.test(l)) break
    if (/^```/.test(l)) break
    const s = /^\s*-\s*epic:\s*(\d+)/.exec(l)
    // actionNo = 그 에픽 안 조치 순번(닫힌 것 포함 · 재검사 기준)
    if (s) { cur = { epic: Number(s[1]), actionNo: out.filter((x) => x.epic === Number(s[1])).length + 1 }; out.push(cur); continue }
    const kv = /^\s+(action|owner|status):\s*"?(.*?)"?\s*$/.exec(l)
    if (kv && cur) cur[kv[1]] = kv[2]
  }
  return out.filter((a) => (a.status ?? 'open') === 'open' && a.action)
}

/** 상태표 주석에 사람 몫(👤 · 결정 대기 · 이연 · 승인 대기)이 적힌, 아직 안 끝난 스토리. */
export function humanHeldStories(sprintText) {
  const out = []
  for (const l of lfLines(sprintText)) {
    const m = /^ {2}(\d+-\d+[^:]*): *(backlog|ready-for-dev|in-progress|review)\s+#(.*)$/.exec(l)
    const note = m ? m[3].replace(/⏸\s*단계\s*B\([^)]*\)/g, '') : '' // ② 단계 B 표식 안의 👤 는 사람 몫이 아니다(단계 A 가 돈다 · astra M7)
    if (m && /👤|결정 대기|이연|승인 대기|사람 게이트|사람 몫|⏸\s*사람\(/.test(note)) out.push({ key: m[1], why: m[3].replace(/[*`]/g, '').trim().slice(0, 160) })
  }
  return out
}

// ── 후보 고르기 ──────────────────────────────────────────────────────────────
const HUMAN_SUBJECT = (x) => ({ kind: 'unfinished-task', title: x.head, why: x.head })

/** 사람 판단 줄인가 — 원장이 사람 몫으로 적었거나, 엔진의 8범주 판정이 「묻는다」면. */
export function humanVerdict(x) {
  if (x.humanOwned) return { ask: true, category: 'product-intent', why: '원장이 사람 확인 몫으로 적었다' }
  return needsHuman(HUMAN_SUBJECT(x))
}

/**
 * @param {object} p
 * @param {object[]} p.items 지금 원장 줄
 * @param {object[]} p.baseItems 지난번 원장 줄(없으면 []) — 없으면 ① 은 건너뛴다
 * @param {Map} p.now 지금 상태표(statusMap) · @param {Map} p.base 지난번 상태표
 * @param {string[]} p.carry 지난번 「다음 후보」(원장 줄 머리 문장 일부 또는 `L<번호>`)
 * @param {{key:string,files:string[]}[]} p.active 아직 done 이 아닌 스토리의 File List
 */
export function pickCandidates({ items, baseItems = [], now, base = new Map(), carry = [], active = [] }) {
  const reasons = new Map()
  const add = (x, r) => { if (!x.open) return; const e = reasons.get(x.line) ?? { item: x, why: [] }; e.why.push(r); reasons.set(x.line, e) }

  if (baseItems.length) for (const x of newOpenSince(baseItems, items)) add(x, 'new-open')
  for (const x of items) {
    const st = x.story ? now.get(x.story)?.status : null
    const was = x.story ? base.get(x.story)?.status : null
    if (st === 'done' && was && was !== 'done') add(x, 'source-just-done')
    if (st === 'in-progress' || st === 'review') add(x, 'source-active')
  }
  for (const c of carry) {
    const lm = /^L(\d+)$/.exec(String(c).trim())
    for (const x of items) if (lm ? x.line === Number(lm[1]) : x.text.includes(c)) add(x, 'carry')
  }

  const candidates = []
  const human = []
  for (const { item: x, why } of [...reasons.values()].sort((a, b) => a.item.line - b.item.line)) {
    const v = humanVerdict(x)
    if (v.ask) { human.push({ item: x, verdict: v, why }); continue }
    const hold = new Set()
    // 출처 스토리는 기준 판 상태와 관계없이 늘 doneGate — 받는 쪽이 **지금** 상태표에서 정확히 done 인지 다시 본다
    // (done-pending·짧은 키 중복·기준 뒤 되돌림을 생성기가 done 으로 오인해 조건을 지우지 않게 · astra H4)
    if (x.story && now.has(x.story)) hold.add(x.story)
    const others = active.filter((s) => shortOf(s.key) !== x.story)
    for (const s of others) {
      const r = parallelHazardsExtended([x.files, s.files], { rules: [] })
      if (!r.parallelOk) hold.add(shortOf(s.key))
    }
    // doneGate = 출처 스토리·같은 파일 스토리가 「실제 done」 이 될 때까지 등재하지 않는다(v1 holdUntilDone 의 뜻 그대로 · full 모드 review 충족과 무관)
    candidates.push({ line: x.line, head: x.head, story: x.story, severity: x.severity, fiveCat: x.fiveCat, files: x.files, why, doneGate: [...hold].sort() })
  }
  return { candidates, human }
}

// ── 사람 판단 정리표 ─────────────────────────────────────────────────────────
export function humanTable(human = [], gates = [], pending = []) {
  const fromInbox = pending.map((p) => ({ item: { head: p.why, story: p.key === '(프로젝트 전체)' ? null : shortOf(p.key) }, verdict: { ask: true, category: 'product-intent', why: '결정 창구에 답이 아직 없다' } }))
  human = [...human, ...fromInbox]
  const qs = human.map((h, i) => buildQuestion({ ...HUMAN_SUBJECT(h.item), story: h.item.story, situation: h.item.head }, h.verdict.category ? h.verdict : { ...h.verdict, category: 'product-intent' }, { index: i + 1 }))
  const gateRows = gates.map((g) => `- 👤 ${g.key ?? g.title ?? '?'} — ${g.why ?? g.reason ?? g.text ?? ''}`)
  return { questions: qs, markdown: [...qs.slice(0, 10).map(renderQuestion), ...(gateRows.length ? ['### 러너가 이미 사람 몫으로 멈춘 것', '', ...gateRows, ''] : [])].join('\n') }
}

// ── 파일 읽기(읽기 전용) ─────────────────────────────────────────────────────
export function reader(repo, commit) {
  return (rel) => {
    if (!rel) return null
    if (isAbsolute(rel)) return existsSync(rel) ? readFileSync(rel, 'utf8') : null
    if (!commit) { const p = join(repo, rel); return existsSync(p) ? readFileSync(p, 'utf8') : null }
    try { return execFileSync('git', ['-C', repo, 'show', `${commit}:${rel}`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null }
  }
}

export function fileListOf(storyText) {
  const m = /^#{2,3} File List\s*$([\s\S]*?)(?=^#{2,3} |$(?![\s\S]))/m.exec(String(storyText ?? ''))
  if (!m) return []
  return [...new Set([...m[1].matchAll(/`?([A-Za-z0-9_.@-]+(?:\/[A-Za-z0-9_.@-]+)+\.[a-z]{1,5})`?/g)].map((x) => x[1]))]
}

const expandHome = (p) => (typeof p === 'string' && p.startsWith('~/') ? join(homedir(), p.slice(2)) : p)

export function loadAdapter(path) {
  const a = JSON.parse(readFileSync(path, 'utf8'))
  for (const k of ['repo', 'humanGates', 'requestQueue', 'carryFile']) if (a[k]) a[k] = expandHome(a[k])
  for (const k of ['repo', 'sprintStatus', 'deferredWork', 'storiesDir']) if (!a[k]) throw new Error(`어댑터에 ${k} 가 없다`)
  return a
}

/** 커밋 이름 → 40자리(읽기만). 못 찾으면 null. */
export function resolveCommit(repo, ref) {
  const git = (...a) => execFileSync('git', ['--no-optional-locks', '-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    // 러너 클론이 git 저장소가 아니면 상위 폴더 저장소의 HEAD 를 잘못 집는다 — 저장소 뿌리가 그 폴더일 때만
    if (resolve(git('rev-parse', '--show-toplevel')).toLowerCase() !== resolve(repo).toLowerCase()) return null
    return git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`) || null
  } catch { return null }
}
function dirtyFiles(repo, rels) {
  try { return execFileSync('git', ['--no-optional-locks', '-C', repo, 'status', '--porcelain', '--', ...rels.filter(Boolean)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean).map((l) => l.slice(3)) } catch { return [] }
}

/**
 * 기준 커밋 판 후보 ↔ 지금 사람 게이트 대조(PLAN 10절 N10). 기준 커밋을 지정해도 그 뒤에 걸린 사람 게이트를 놓치지 않는다.
 *  출처 스토리나 doneGate 선행이 **지금** 사람 몫이면 후보에 waitsOnHuman 표시(빼지 않는다 — 사람 몫 판정 글자 규칙이 넓어
 *  후보를 놓치지 않게 · 묶는 창이 보고 정한다). blocked = 그중 출처 스토리 자체가 사람 몫인 후보(보고용).
 * @param gateKeys human-gates.json 의 지금 게이트 키(② 단계 B 는 단계 A 가 돌므로 넣지 않는다)
 */
/** 상태표에서 사람 몫으로 멈춘 짧은 키 — 주석 글자(👤·결정 대기 등) + 편성기 판정(③ ⏸사람(…) · 옛 「⏸ 러너 편성 제외」 optOut · sol M4). */
export function humanHeldKeys(sprintText) {
  const rows = parseSprint(String(sprintText ?? '')).filter((r) => r.status !== 'done' && (r.optOut || r.gates?.human?.length))
  return new Set([...humanHeldStories(sprintText).map((x) => shortOf(x.key)), ...rows.map((r) => shortOf(r.key))])
}

export function gateCheck({ candidates = [], basisSprint = '', nowSprint = '', gateKeys = [], basisGateKeys = [] }) {
  const heldAt = new Set([...humanHeldKeys(basisSprint), ...basisGateKeys.map(shortOf)])
  const heldNow = new Set([...humanHeldKeys(nowSprint), ...gateKeys.map(shortOf)])
  const kept = candidates.map((c) => {
    const waits = [...new Set([...(c.story && heldNow.has(c.story) ? [c.story] : []), ...(c.doneGate ?? []).filter((k) => heldNow.has(k))])]
    return waits.length ? { ...c, waitsOnHuman: waits } : c
  })
  return {
    candidates: kept, blocked: kept.filter((c) => c.story && c.waitsOnHuman?.includes(c.story)).map((c) => c.line),
    newGates: [...heldNow].filter((k) => !heldAt.has(k)).sort(),
    clearedGates: [...heldAt].filter((k) => !heldNow.has(k)).sort(),
  }
}

/** 대기열(와 형제 held/) 요청서들의 스토리 원장 줄(v1·v2 공통 ledgerLines) — 읽기만. */
export function requestedLines(queueDir) {
  const lines = new Set()
  if (!queueDir) return { lines }
  try {
    for (const dir of [queueDir, join(dirname(queueDir), 'held')]) {
      if (!existsSync(dir)) continue
      for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
        const r = JSON.parse(readFileSync(join(dir, f), 'utf8'))
        for (const s of Array.isArray(r?.stories) ? r.stories : []) for (const n of Array.isArray(s?.ledgerLines) ? s.ledgerLines : []) if (Number.isInteger(n)) lines.add(n)
      }
    }
  } catch (e) { return { lines, error: `대기열 요청서를 못 읽었다(${e.message.slice(0, 80)}) — 중복 요청 표시가 불완전` } }
  return { lines }
}

export function scan({ adapter, at = null, since = null, carry = [], now: clock = new Date() }) {
  // v2: 기준은 언제나 40자리 커밋 — --at 이 없으면 러너 클론 HEAD(작업 트리 판으로 후보를 만들지 않는다)
  const atSha = resolveCommit(adapter.repo, at ?? 'HEAD')
  if (!atSha) throw new Error(`기준 커밋을 못 정함(${at ?? 'HEAD'}) — v2 는 작업 트리를 기준으로 쓰지 않는다`)
  const sinceSha = since ? resolveCommit(adapter.repo, since) : null
  if (since && !sinceSha) throw new Error(`지난번 커밋을 못 찾음(${since})`)
  // 기준 입력은 저장소 상대 경로만 — 절대 경로면 커밋 판 대신 디스크(작업 트리)를 읽게 된다(sol M5)
  for (const k of ['sprintStatus', 'deferredWork', 'storiesDir', 'epics', 'decisionsInbox']) if (adapter[k] && isAbsolute(adapter[k])) throw new Error(`어댑터 ${k} 는 저장소 상대 경로여야 한다(${adapter[k]})`)
  const rd = reader(adapter.repo, atSha)
  const rdBase = sinceSha ? reader(adapter.repo, sinceSha) : null
  const rdNow = reader(adapter.repo, null) // 지금 판 — 사람 게이트 대조에만(읽기만)
  const sprint = rd(adapter.sprintStatus)
  if (sprint == null) throw new Error(`기준 커밋 ${atSha.slice(0, 12)} 에 상태표(${adapter.sprintStatus})가 없다`)
  const now = statusMap(sprint)
  const base = rdBase ? statusMap(rdBase(adapter.sprintStatus) ?? '') : new Map()
  const ledgerText = rd(adapter.deferredWork)
  if (ledgerText == null) throw new Error(`기준 커밋 ${atSha.slice(0, 12)} 에 원장(${adapter.deferredWork})이 없다`)
  const items = parseLedger(ledgerText)
  const baseItems = rdBase ? parseLedger(rdBase(adapter.deferredWork) ?? '') : []
  const strict = sprintStatuses(sprint)
  const active = parseSprint(sprint).filter((r) => !isDone(strict.get(shortOf(r.key)))).map((r) => { // 엄격 판정(done-pending 은 아직 도는 것 · astra H4)
    const t = rd(`${adapter.storiesDir}/${r.key}.md`)
    return { key: r.key, files: fileListOf(t), deps: parseDependsOn(t ?? '') }
  })
  const picked = pickCandidates({ items, baseItems, now, base, carry, active })
  // 지금 사람 게이트 — 기준 커밋과 **따로** 읽는다(종전엔 --at 을 주면 게이트를 통째로 안 읽었다)
  let gates = []
  let gatesError = null
  try { gates = adapter.humanGates && existsSync(adapter.humanGates) ? (JSON.parse(readFileSync(adapter.humanGates, 'utf8')).humanGates ?? []) : [] } catch (e) { gatesError = `human-gates.json 을 못 읽었다(${e.message.slice(0, 80)}) — 사람 게이트 대조가 불완전` }
  if (!Array.isArray(gates)) { gatesError = 'human-gates.json 의 humanGates 가 배열이 아니다 — 사람 게이트 대조가 불완전'; gates = [] }
  const nowSprint = rdNow(adapter.sprintStatus) ?? sprint
  const openNow = adapter.decisionsInbox ? pendingKeys(rdNow(adapter.decisionsInbox) ?? '', { storyKeys: parseSprint(nowSprint).map((x) => x.key) }) : []
  const openAt = adapter.decisionsInbox ? pendingKeys(rd(adapter.decisionsInbox) ?? '', { storyKeys: parseSprint(sprint).map((x) => x.key) }) : []
  const storyKey = (p) => (p.key && p.key !== '(프로젝트 전체)' ? [p.key] : [])
  const gc = gateCheck({
    candidates: picked.candidates, basisSprint: sprint, nowSprint,
    gateKeys: [...gates.filter((g) => g.cls !== 2 && g.key).map((g) => g.key), ...openNow.flatMap(storyKey)],
    basisGateKeys: openAt.flatMap(storyKey),
  })
  // 이미 낸 요청(대기열·보류)에 든 원장 줄 — 새 요청에 다시 넣지 않게 표시(astra M10 · 빼지는 않는다)
  const requested = requestedLines(adapter.requestQueue)
  for (const c of gc.candidates) if (requested.lines.has(c.line)) c.alreadyRequested = true
  const queued = queuedCount(nowSprint)
  const pending = [...openNow, ...humanHeldStories(nowSprint)]
  const dirty = dirtyFiles(adapter.repo, [adapter.sprintStatus, adapter.deferredWork])
  // 회고 조치(원장 줄 없음) — 흡수 직전 재검사 조건(문서·조치 번호·담당·지문)을 함께 남긴다(11절 N10 · 형식 통일은 E4)
  const openActions = openRetroActions(sprint).map((a) => {
    const owner = /^(runner|러너)$/i.test(String(a.owner ?? '').trim()) ? 'runner' : String(a.owner ?? '')
    return { ...a, owner, recheck: { doc: adapter.sprintStatus, epic: a.epic, actionNo: a.actionNo, owner, fingerprint: retroFingerprint({ ...a, owner }) } }
  })
  return {
    basis: { repo: adapter.repo, at: atSha, since: sinceSha, gatesAt: clock.toISOString() },
    warnings: [...(dirty.length ? [`작업 트리에 기준 커밋 뒤 미커밋 변경: ${dirty.join(', ')} — 후보는 기준 커밋 판으로 읽었다`] : []), ...(gatesError ? [gatesError] : []), ...(requested.error ? [requested.error] : [])],
    queued, idle: queued > (adapter.maxQueued ?? 8),
    ledger: { total: items.length, open: items.filter((x) => x.open).length },
    candidates: gc.candidates, human: picked.human, gates, pending,
    gateCheck: { blocked: gc.blocked, newGates: gc.newGates, clearedGates: gc.clearedGates, complete: !gatesError },
    retro: { awaiting: epicsAwaitingRetro(sprint), openActions },
  }
}

export function renderReport(r, { project = '' } = {}) {
  const ht = humanTable(r.human, r.gates, r.pending)
  const row = (c) => `| L${c.line} | ${c.story ?? '-'} | ${c.severity ?? '-'}${c.fiveCat ? ' · 5범주' : ''} | ${c.why.join(' · ')} | ${c.doneGate.length ? `${c.doneGate.join(', ')} done 뒤` : '지금'}${c.waitsOnHuman?.length ? ` (⚠ ${c.waitsOnHuman.join(', ')} 사람 몫)` : ''}${c.alreadyRequested ? ' (이미 요청서에 있음 — 다시 넣지 않음)' : ''} | ${c.head.replace(/\|/g, '/').slice(0, 90)} |`
  const g = r.gateCheck ?? { blocked: [], newGates: [], clearedGates: [] }
  return [
    `# 러너일감 후보 — ${project} (기준 ${String(r.basis.at).slice(0, 12)}${r.basis.since ? ` · 지난번 ${String(r.basis.since).slice(0, 12)}` : ''} · 사람 게이트 읽은 때 ${r.basis.gatesAt ?? '-'})`,
    '',
    ...(r.warnings ?? []).map((w) => `- ⚠ ${w}`),
    `- 사람 게이트 대조: 지금 새로 걸림 ${g.newGates.join(', ') || '없음'} · 풀림 ${g.clearedGates.join(', ') || '없음'} · 출처 스토리가 지금 사람 몫인 후보 ${g.blocked.length}건${g.blocked.length ? `(${g.blocked.map((l) => 'L' + l).join(', ')} — 후보 표에 ⚠)` : ''}`,
    `- 러너 대기 일감 ${r.queued}건${r.idle ? ' — **상한을 넘어 이번엔 쉰다**(새 요청서 안 냄)' : ''}`,
    `- 원장 열린 줄 ${r.ledger.open} / 전체 ${r.ledger.total} · 후보 ${r.candidates.length} · 사람 판단 ${r.human.length + (r.pending?.length ?? 0)}`,
    `- 회고 대기 에픽: ${r.retro.awaiting.join(', ') || '없음'} · 열린 회고 조치 ${r.retro.openActions.length}건`,
    '',
    '## 일감 후보(근거 = 원장 줄)',
    '',
    '| 줄 | 출처 스토리 | 심각도 | 왜 후보 | 언제 | 머리 문장 |',
    '|---|---|---|---|---|---|',
    ...r.candidates.map(row),
    '',
    ...(r.retro.openActions.length ? ['## 회고 조치 → 일감 후보', '', ...r.retro.openActions.map((a) => `- 에픽 ${a.epic} · ${a.action} (담당 ${a.owner ?? '-'})`), ''] : []),
    '## 사람 판단 정리표',
    '',
    ht.markdown || '(없음)',
  ].join('\n')
}

/** v2 요청서 초안 — stories 는 창이 후보를 묶어 채운다(SKILL.md 4절). 낼 때 `request-lib.mjs validate` 통과 필수. */
export function buildRequest(r, { project, id, now = new Date() }) {
  const humanQuestions = humanTable(r.human, r.gates, r.pending).questions.map((q) => ({ title: q.title, category: q.category, fingerprint: q.fingerprint, ...(q.story ? { story: q.story } : {}) }))
  return {
    schema: REQUEST_SCHEMA, id, project, origin: 'runner-feed', purpose: 'feed', createdAt: now.toISOString(),
    basis: { repo: r.basis.repo, at: r.basis.at, ...(r.basis.since ? { since: r.basis.since } : {}), ...(r.basis.gatesAt ? { gatesAt: r.basis.gatesAt } : {}) },
    stories: [],
    ...(humanQuestions.length ? { humanQuestions } : {}),
    // 참고 — 자동 흡수 대상 아님(묶기 전 원본 후보 · 회고 조치와 재검사 조건 · 게이트 대조)
    reference: { candidates: r.candidates, retroActions: r.retro.openActions, gateCheck: r.gateCheck ?? null },
  }
}

/** 실제 경로(가장 가까운 있는 부모를 realpath · 연결 폴더 포함) 기준 — `..scratch` 같은 이름을 밖으로 오인하지 않게(astra M9). */
function realish(p) {
  let cur = resolve(p)
  const rest = []
  while (!existsSync(cur) && dirname(cur) !== cur) { rest.unshift(basename(cur)); cur = dirname(cur) }
  try { cur = realpathSync.native(cur) } catch {}
  return join(cur, ...rest)
}
function insideRepo(dir, repo) {
  const rel = relative(realish(repo), realish(dir)).toLowerCase()
  return rel === '' || !(rel === '..' || rel.startsWith('..' + sep) || rel.startsWith('../') || isAbsolute(rel))
}

function args(argv) {
  const o = { carry: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const v = () => argv[++i]
    if (a === '--adapter') o.adapter = v()
    else if (a === '--at') o.at = v()
    else if (a === '--since') o.since = v()
    else if (a === '--carry') o.carryFile = v()
    else if (a === '--out') o.out = v()
    else if (a === '--json') o.json = true
    else if (a === '--id') o.id = v()
  }
  return o
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const o = args(process.argv.slice(2))
  if (!o.adapter) { console.error('사용: node feed-scan.mjs --adapter <어댑터.json> [--at <커밋>] [--since <커밋>] [--carry <파일>] [--out <폴더>] [--json]'); process.exit(2) }
  const adapter = loadAdapter(o.adapter)
  const carryPath = o.carryFile ?? adapter.carryFile
  const carry = carryPath && existsSync(carryPath) ? readFileSync(carryPath, 'utf8').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#')) : []
  let r
  try { r = scan({ adapter, at: o.at ?? null, since: o.since ?? null, carry }) } catch (e) { console.error(`멈춤: ${e.message}`); process.exit(4) }
  const report = renderReport(r, { project: adapter.project })
  if (o.out) {
    if (insideRepo(o.out, adapter.repo)) { console.error('거부: 출력 폴더가 프로젝트 저장소 안이다 — 러너일감은 프로젝트에 쓰지 않는다'); process.exit(3) }
    mkdirSync(o.out, { recursive: true })
    writeFileSync(join(o.out, 'report.md'), report)
    writeFileSync(join(o.out, 'request.json'), JSON.stringify(buildRequest(r, { project: adapter.project, id: o.id ?? `feed-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}` /* 초 단위 고유(같은 날 두 장이 같은 id 로 멱등 판정에 섞이지 않게 · sol H6) */ }), null, 2))
  }
  console.log(o.json ? JSON.stringify(r, null, 2) : report)
}
