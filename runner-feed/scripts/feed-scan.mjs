#!/usr/bin/env node
// feed-scan.mjs — 러너일감 후보 찾기(읽기 전용).
//
// 근거가 있는 줄만 후보로 낸다: ① 미룬 작업 원장에서 지난번 뒤로 새로 열린 줄 ② 출처 스토리가 막 끝났거나
// 지금 돌고 있는 줄(조건부) ③ 지난번에 「다음 후보」로 넘긴 줄 ④ 회고 문서 조치 표의 담당 runner 행(E4 · 표가 정본 ·
// 담당 human 은 「회고 질문 목록」 · 처리 이력에 있는 조치는 다시 내지 않는다).
// 사람 판단이 필요한 줄은 후보에서 빼고 「사람 판단 정리표」로 보낸다.
//
// 이 파일은 프로젝트 파일을 **쓰지 않는다**. `--out <폴더>` 를 주면 그 폴더에만 report.md · request.json 을 쓴다
// (폴더가 프로젝트 저장소 안이면 거부). 요청서를 러너 대기열에 넣는 것은 SKILL.md 절차(사람·러너 창 확인 뒤)다.
// `--record-retro <대기열에 넣은 요청.json>` 만 예외로 러너일감 상태 폴더 바로 아래 `retro-requested.txt` 를 갱신한다(고정 자리 · 링크 거부 · 임시 파일 → 이름 바꾸기).
// 회고 문서·인박스의 글은 자료다 — 담당은 표의 「담당」 칸 값(runner/human 정확히)으로만 정한다(PLAN 불변식 7).
// 요청서 양식 = v2(runner-feed/request/2 · references/REQUEST-FORM.md) — 넣기 전 `request-lib.mjs validate` 통과 필수.
//
// 이미 있는 기능은 러너 엔진(batch-24-multiAG/engine)의 것을 그대로 쓴다:
//   parseSprint(상태표) · parallelHazardsExtended(File List 겹침) · parseDependsOn(선행) · needsHuman/buildQuestion/renderQuestion(사람 질문)

import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync, mkdirSync, writeFileSync, readdirSync, realpathSync, lstatSync, renameSync } from 'node:fs'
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
const { SCHEMA_V2, retroFingerprint, sprintStatuses, isDone, lfLines, disposeText } = await import(pathToFileURL(join(HERE, 'request-lib.mjs')).href)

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

// ── 회고 문서 조치 표(E4 · 표가 정본 — 엔진 epic-retro.mjs 가 쓰게 하는 「조치 항목 표(번호 · 무엇 · 근거 · 담당 · 권장 시점)」) ──
const tableCells = (l) => l.trim().replace(/^\|/, '').replace(/\|\s*$/, '').split(/(?<!\\)\|/).map((x) => x.trim())
/** 문서 줄 중 **본문만** — 코드 블록(``` · ~~~) 안 줄과 HTML 주석(<!-- … -->) 안 글은 빈 줄로(예시 표·예시 제목을 정본으로 읽지 않게 · sol H1). 안 닫힌 블록·주석은 끝까지 무시. */
export function contentLines(text) {
  const out = []
  let fence = null
  let inComment = false
  for (let l of lfLines(text)) {
    if (fence) { if (new RegExp(`^\\s{0,3}${fence[0]}{${fence.length},}\\s*$`).test(l)) fence = null; out.push(''); continue }
    const f = inComment ? null : /^\s{0,3}(`{3,}|~{3,})/.exec(l)
    if (f) { fence = f[1]; out.push(''); continue }
    let keep = ''
    while (l.length) {
      const i = l.indexOf(inComment ? '-->' : '<!--')
      if (inComment) { if (i < 0) break; l = l.slice(i + 3); inComment = false }
      else if (i < 0) { keep += l; break }
      else { keep += l.slice(0, i); l = l.slice(i + 4); inComment = true }
    }
    out.push(keep)
  }
  return out
}
/** 담당 칸 값 → runner | human | other. **칸 값이 정확히** runner/human(러너/사람/👤)일 때만 — 문장이 섞이면 other(후보도 질문도 아님 · 창이 본다). */
export function retroOwner(cell) {
  const t = String(cell ?? '').replace(/[*`]/g, '').trim()
  return /^(runner|러너)$/i.test(t) ? 'runner' : /^(human|사람|👤)$/i.test(t) ? 'human' : 'other'
}
const RETRO_SECTION = /조치 항목|\bAction Items\b/i // 「Action Items」 = 옛 회고(에픽 16 픽스처) 제목 별칭
const ACTION_COL = /^(무엇|조치|내용)/
const SEP_ROW = (c) => c.length > 0 && c.every((x) => /^:?-+:?$/.test(x))
/**
 * 회고 문서 → 「조치 항목」 절의 첫 조치 표 행들(코드 블록·주석 안 표는 무시 · 머리 줄에 담당 + 조치(무엇/조치) 칸이 있고 바로 아래가 구분선일 때만 표로 인정).
 * key = 조치 키: 표 # 칸 값(`1` · `H1` — 행이 위에 끼어들어도 안 바뀐다 · sol M133) · # 칸이 없거나 비면 행 순번. actionNo = key 가 숫자일 때 그 수(요청서 retroRef.actionNo) · 아니면 null.
 * 행의 글(무엇·근거)은 자료일 뿐 — 담당·상태 판정에 쓰지 않는다(담당 = 담당 칸 · 닫힘 = 조치 칸이 ~~ 또는 ✅ 로 시작).
 */
export function parseRetroActionTable(text, { doc = null, epic = null } = {}) {
  const out = []
  let inSec = false
  let head = null
  let pending = null // 머리 줄 후보 — 바로 다음 줄이 구분선이어야 표
  for (const l of contentLines(text)) {
    const h = /^(#{1,6}) (.*)$/.exec(l)
    if (h) { if (head) break; pending = null; if (RETRO_SECTION.test(h[2])) inSec = true; else if (h[1].length <= 2) inSec = false; continue }
    if (!inSec) continue
    if (!/^\s*\|/.test(l)) { if (head) break; pending = null; continue }
    const c = tableCells(l)
    if (!head) {
      if (pending && SEP_ROW(c) && c.length === pending.length) { head = pending; continue }
      pending = c.includes('담당') && c.some((x) => ACTION_COL.test(x)) ? c : null
      continue
    }
    const col = (re) => head.findIndex((x) => re.test(x))
    const malformed = c.length !== head.length // 칸 수가 머리와 다르면(글 속 | 등) 어느 칸이 담당인지 믿지 않는다
    const action = c[col(ACTION_COL)] ?? ''
    const no = c[col(/^(#|번호)$/)] ?? ''
    const cleanNo = no.replace(/[*`~#\s]/g, '')
    const key = /^[\p{L}\p{N}._-]{1,20}$/u.test(cleanNo) ? cleanNo : String(out.length + 1)
    out.push({
      doc, epic, key, actionNo: /^\d{1,6}$/.test(key) && Number(key) >= 1 ? Number(key) : null, no, action,
      owner: malformed ? 'other' : retroOwner(c[head.indexOf('담당')]), ownerText: malformed ? '(칸 수 다름)' : c[head.indexOf('담당')],
      evidence: c[col(/^근거/)] ?? '', when: c[col(/^(권장 시점|성공 기준)/)] ?? '',
      status: /^(~~|✅)/.test(action) ? 'done' : 'open',
    })
  }
  // 같은 조치 키가 두 행이면 어느 행인지 정할 수 없다 — 둘 다 후보·질문에서 뺀다(창이 본다)
  const seen = new Map()
  for (const a of out) seen.set(a.key, (seen.get(a.key) ?? 0) + 1)
  for (const a of out) if (seen.get(a.key) > 1) { a.owner = 'other'; a.ownerText = '(조치 번호 중복)' }
  return out
}

const RETRO_Q_HEAD = /^## 🟡 회고 질문\s*[—–-]\s*에픽\s*(\d+)(?:\s*\(([^)]*)\))?/
/**
 * 결정 인박스의 `## 🟡 회고 질문 — 에픽 N (날짜)` 절(엔진 회고가 담당 human 조치를 올린 곳). 답이 끝나 머리가 바뀐 절(✅ 등)·코드 블록 안 제목은 안 잡힌다.
 * keys = 그 절의 **질문 제목 줄**(### … · 번호 목록의 `**#H1 …**`)에 적힌 조치 키(`(조치 #6)` · `#H1` · `### H1.`) — 질문 단위 대조용(sol M184).
 * docs = 절 안에 적힌 회고 문서 파일 이름(있으면 그 문서의 조치만 이 절과 맞춘다).
 */
export function retroQuestionSections(inboxText) {
  const out = []
  let cur = null
  for (const l of contentLines(inboxText)) {
    if (/^#{1,2} /.test(l)) {
      const m = RETRO_Q_HEAD.exec(l)
      cur = m ? { epic: Number(m[1]), date: m[2] ?? null, heading: l.slice(3).trim(), keys: new Set(), docs: [] } : null
      if (cur) out.push(cur)
      continue
    }
    if (!cur) continue
    for (const d of l.matchAll(/epic-\d+-retro-\d{4}-\d{2}-\d{2}\.md/g)) if (!cur.docs.includes(d[0])) cur.docs.push(d[0])
    const title = /^#{3,6} (.*)$/.exec(l)?.[1] ?? /^\s*(?:\d+\.|[-*])\s+(\*\*#.*)$/.exec(l)?.[1]
    if (!title) continue
    for (const k of title.matchAll(/#([\p{L}\p{N}._-]{1,20})/gu)) cur.keys.add(k[1].replace(/[._-]+$/, ''))
    const lead = /^([A-Za-z]{1,3}\d{1,4})\./.exec(title)
    if (lead && !title.includes('#')) cur.keys.add(lead[1]) // `### H1. …` 처럼 # 표기 없이 조치 키로 시작하는 제목
  }
  return out
}
/** 인박스에서 「🟡 회고 질문」 절을 뺀 글 — 사람 게이트(pendingKeys) 판정 입력용. 그 절의 질문 제목에 스토리 번호·「결정 대기」가 인용돼도 게이트가 되지 않는다(sol M388). */
export function withoutRetroQuestionSections(inboxText) {
  const src = lfLines(inboxText)
  const seen = contentLines(inboxText)
  let skip = false
  return src.filter((_, i) => { if (/^#{1,2} /.test(seen[i])) skip = RETRO_Q_HEAD.test(seen[i]); return !skip }).join('\n')
}

/** 처리 이력 키 — request-lib recheckRetroRef 의 requested 와 같은 모양(문서#에픽#조치 번호#내용 지문). 프로젝트는 이력 파일 줄 첫 칸. */
export const retroKey = (a) => `${a.doc}#${a.epic}#${a.actionNo}#${a.fingerprint}`
/**
 * 이력 파일(탭 구분: 프로젝트 · 키 · 요청 id · 시각) → 그 프로젝트의 키 집합. 없으면 빈 집합.
 * exceptId = 흡수 직전 재검사 때 **자기 요청 id** 가 적은 줄은 뺀다(넣을 때 적은 제 줄 때문에 「이미 요청」으로 막히지 않게 — 다른 요청이 같은 조치를 냈는지만 본다).
 */
export function loadRetroRequested(file, project, { exceptId = null } = {}) {
  const set = new Set()
  if (!file || !existsSync(file)) return set
  for (const l of lfLines(readFileSync(file, 'utf8'))) {
    const [p, key, id] = l.split('\t')
    if (key && p === project && !(exceptId && id === exceptId)) set.add(key)
  }
  return set
}
/** 요청서(retro 목적)의 스토리 retroRef → 이력 파일에 적을 줄. */
export function retroHistoryLines(req, { now = new Date() } = {}) {
  return (Array.isArray(req?.stories) ? req.stories : []).filter((x) => x?.retroRef).map((x) => [req.project, retroKey(x.retroRef), req.id, now.toISOString()].join('\t'))
}
/**
 * 이력 갱신 — 다시 읽고 (프로젝트 · 키) 중복을 뺀 **전체**를 임시 파일에 쓴 뒤 이름 바꾸기로 교체(sol M519 · 원본 끝에 개행이 없어도 줄이 붙지 않는다).
 * 잠금은 없다 — 러너일감 창 하나만 쓴다(단일 창 사용). @returns 새로 적은 줄 수
 */
export function writeRetroHistory(file, lines = []) {
  const keyOf = (l) => l.split('\t').slice(0, 2).join('\t')
  const all = existsSync(file) ? lfLines(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')).filter((l) => l.trim()) : []
  const have = new Set(all.map(keyOf))
  let added = 0
  for (const l of lines) if (!have.has(keyOf(l))) { have.add(keyOf(l)); all.push(l); added++ }
  if (!added) return 0
  const tmp = `${file}.tmp-${process.pid}`
  writeFileSync(tmp, all.join('\n') + '\n')
  renameSync(tmp, file)
  return added
}

/**
 * 조치 행 → 후보(담당 runner · 열림 · 처리 이력에 없음) · 질문(담당 human · 열림) · 이미 요청 · 그 밖(담당 표기가 runner/human 아님 · 조치 번호가 숫자 아닌 runner 행).
 * 후보의 recheck = 요청서 스토리 retroRef 에 그대로 넣는 흡수 직전 재검사 조건(행 존재 ∧ 담당 runner ∧ 지문 ∧ 미요청).
 * 질문의 inInbox = 그 에픽 「🟡 회고 질문」 절의 질문 제목에 **이 조치 키**가 있을 때만(절 하나 있다고 에픽 전체를 올린 것으로 보지 않는다 · sol M184).
 * incomplete = 대기열 조회가 불완전 — 후보를 확정하지 않고 held(보류)로 낸다(sol M342).
 */
export function classifyRetroActions(actions = [], { requested = new Set(), inbox = [], incomplete = false } = {}) {
  const r = { candidates: [], questions: [], requested: [], other: [], held: [], closed: 0 }
  const asked = (a) => inbox.some((s) => s.epic === a.epic && s.keys?.has(a.key) && (!s.docs?.length || s.docs.includes(basename(String(a.doc)))))
  for (const a of actions) {
    if (a.status !== 'open' || !a.action) { r.closed++; continue }
    const fingerprint = retroFingerprint(a)
    if (a.owner === 'runner' && a.actionNo == null) r.other.push({ ...a, fingerprint, ownerText: `${a.ownerText} · 조치 번호가 숫자 아님` })
    else if (a.owner === 'runner') {
      const c = { ...a, fingerprint, recheck: { doc: a.doc, epic: a.epic, actionNo: a.actionNo, owner: 'runner', fingerprint } }
      ;(requested.has(retroKey(c)) ? r.requested : incomplete ? r.held : r.candidates).push(c)
    } else if (a.owner === 'human') r.questions.push({ ...a, fingerprint, inInbox: asked(a) })
    else r.other.push({ ...a, fingerprint })
  }
  return r
}

/** 기준 커밋 판의 회고 문서 목록(`epic-N-retro-YYYY-MM-DD.md` — 엔진 retroDocPath 모양 · 읽기만). */
export function listRetroDocs(repo, commit, dir) {
  let names = []
  try { names = execFileSync('git', ['--no-optional-locks', '-C', repo, 'ls-tree', '-z', '--name-only', commit, `${dir}/`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0') } catch { return [] }
  return names.map((p) => ({ doc: p, m: /(?:^|\/)epic-(\d+)-retro-\d{4}-\d{2}-\d{2}\.md$/.exec(p) })).filter((x) => x.m).map((x) => ({ doc: x.doc, epic: Number(x.m[1]) })).sort((a, b) => a.epic - b.epic || a.doc.localeCompare(b.doc))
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
  for (const k of ['repo', 'humanGates', 'requestQueue', 'carryFile', 'retroRequestedFile']) if (a[k]) a[k] = expandHome(a[k])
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

/**
 * 이미 낸 요청(읽기만) — lines = 대기열·held/ 요청서의 원장 줄(v1·v2 공통 ledgerLines) · retro = queue/·held/·done/ 에 든 retro 요청의 조치 키
 * (done/ 까지 봐서 이력 파일에 못 적고 끝난 요청의 조치도 다시 안 나온다 · sol H3). exceptId = 그 id 의 요청은 뺀다(흡수 직전 재검사 때 자기 요청).
 * project 를 주면 다른 프로젝트 요청은 무시. 파일 하나를 못 읽어도 나머지는 계속 읽고 errors 에 남긴다(조회 불완전 · sol M342).
 */
export function requestedLines(queueDir, { project = null, exceptId = null } = {}) {
  const lines = new Set()
  const retro = new Set()
  const errors = []
  if (!queueDir) return { lines, retro, errors }
  const root = dirname(queueDir)
  for (const [dir, ledger] of [[queueDir, true], [join(root, 'held'), true], [join(root, 'done'), false]]) {
    let names = []
    try { if (existsSync(dir)) names = readdirSync(dir).filter((x) => x.endsWith('.json')) } catch (e) { errors.push(`${basename(dir)}/ (${e.message.slice(0, 60)})`); continue }
    for (const f of names) {
      let r
      try { r = JSON.parse(readFileSync(join(dir, f), 'utf8').replace(/^\uFEFF/, '')) } catch (e) { errors.push(`${basename(dir)}/${f} (${e.message.slice(0, 60)})`); continue }
      if (!r || typeof r !== 'object' || !Array.isArray(r.stories)) continue
      if (project && String(r.project ?? '').toLowerCase() !== project.toLowerCase()) continue
      for (const s of r.stories) {
        if (ledger) for (const n of Array.isArray(s?.ledgerLines) ? s.ledgerLines : []) if (Number.isInteger(n)) lines.add(n)
        const ref = s?.retroRef
        if (r.purpose === 'retro' && !(exceptId && r.id === exceptId) && ref && typeof ref === 'object' && typeof ref.doc === 'string' && Number.isInteger(ref.epic) && Number.isInteger(ref.actionNo) && typeof ref.fingerprint === 'string') retro.add(retroKey(ref))
      }
    }
  }
  return { lines, retro, errors, ...(errors.length ? { error: `대기열 요청서를 못 읽었다(${errors.slice(0, 3).join(' · ')}) — 중복 요청 표시가 불완전 · 회고 조치 후보는 보류` } : {}) }
}

export const RETRO_HISTORY_NAME = 'retro-requested.txt'
/**
 * 회고 처리 이력 파일 — **고정 자리만**: 어댑터 상태 폴더(대기열 옆 = `<상태>/runner-feed/`) 바로 아래 `retro-requested.txt`(carry.txt·last-scan.txt 와 같은 자리 · sol H4).
 * 어댑터 `retroRequestedFile` 은 그 자리와 같을 때만 받는다(다른 경로 = 거부 — 설정으로 쓰는 곳을 옮기지 못하게).
 */
export function retroHistoryFile(adapter) {
  if (!adapter.requestQueue) { if (adapter.retroRequestedFile) throw new Error('회고 처리 이력 자리를 정할 수 없다(requestQueue 없음)'); return null }
  const fixed = join(dirname(resolve(adapter.requestQueue)), RETRO_HISTORY_NAME)
  if (adapter.retroRequestedFile && resolve(adapter.retroRequestedFile).toLowerCase() !== fixed.toLowerCase()) throw new Error(`회고 처리 이력 파일은 상태 폴더 바로 아래 ${RETRO_HISTORY_NAME} 만 된다(${adapter.retroRequestedFile})`)
  return fixed
}
const isLink = (p) => { try { return lstatSync(p).isSymbolicLink() } catch { return false } }

/** 흡수용 재검사가 받는 회고 문서 경로 — storiesDir 바로 아래 정규 회고 파일 이름만(절대 경로·`..`·다른 폴더 거부 · sol H2). 맞으면 { doc, epic } · 아니면 null. */
export function canonicalRetroDoc(adapter, input) {
  const doc = String(input ?? '').replace(/\\/g, '/')
  if (!doc || isAbsolute(doc) || /^[A-Za-z]:/.test(doc) || doc.split('/').some((p) => p === '..' || p === '.' || p === '')) return null
  const dir = String(adapter.storiesDir ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
  const m = doc.startsWith(dir + '/') ? /^epic-(\d+)-retro-\d{4}-\d{2}-\d{2}\.md$/.exec(doc.slice(dir.length + 1)) : null
  return m ? { doc, epic: Number(m[1]) } : null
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
  const openNow = adapter.decisionsInbox ? pendingKeys(withoutRetroQuestionSections(rdNow(adapter.decisionsInbox) ?? ''), { storyKeys: parseSprint(nowSprint).map((x) => x.key) }) : []
  const openAt = adapter.decisionsInbox ? pendingKeys(withoutRetroQuestionSections(rd(adapter.decisionsInbox) ?? ''), { storyKeys: parseSprint(sprint).map((x) => x.key) }) : []
  const storyKey = (p) => (p.key && p.key !== '(프로젝트 전체)' ? [p.key] : [])
  const gc = gateCheck({
    candidates: picked.candidates, basisSprint: sprint, nowSprint,
    gateKeys: [...gates.filter((g) => g.cls !== 2 && g.key).map((g) => g.key), ...openNow.flatMap(storyKey)],
    basisGateKeys: openAt.flatMap(storyKey),
  })
  // 이미 낸 요청(대기열·보류)에 든 원장 줄 — 새 요청에 다시 넣지 않게 표시(astra M10 · 빼지는 않는다)
  const requested = requestedLines(adapter.requestQueue, { project: adapter.project ?? null })
  for (const c of gc.candidates) if (requested.lines.has(c.line)) c.alreadyRequested = true
  const queued = queuedCount(nowSprint)
  const pending = [...openNow, ...humanHeldStories(nowSprint)]
  const dirty = dirtyFiles(adapter.repo, [adapter.sprintStatus, adapter.deferredWork])
  // 회고 조치(원장 줄 없음) — 흡수 직전 재검사 조건(문서·조치 번호·담당·지문)을 함께 남긴다(11절 N10)
  // openActions = 옛 상태표 action_items — 재검사할 회고 문서 행이 없어 **후보로 내지 않는다**(「옛 형식 — 손 처리」 목록으로만 보고 · sol M404)
  // E4: 회고 문서 조치 표가 정본 — 담당 runner 만 후보 · human 은 질문 목록 · 처리 이력에 있으면 뺀다
  const openActions = openRetroActions(sprint)
  const retroDocs = listRetroDocs(adapter.repo, atSha, adapter.storiesDir)
  const retroRows = retroDocs.flatMap((d) => parseRetroActionTable(rd(d.doc) ?? '', d))
  const inboxSections = adapter.decisionsInbox ? retroQuestionSections(rdNow(adapter.decisionsInbox) ?? '') : []
  const history = loadRetroRequested(retroHistoryFile(adapter), adapter.project)
  const cls = classifyRetroActions(retroRows, { requested: new Set([...history, ...requested.retro]), inbox: inboxSections, incomplete: requested.errors.length > 0 })
  return {
    basis: { repo: adapter.repo, at: atSha, since: sinceSha, gatesAt: clock.toISOString() },
    warnings: [...(dirty.length ? [`작업 트리에 기준 커밋 뒤 미커밋 변경: ${dirty.join(', ')} — 후보는 기준 커밋 판으로 읽었다`] : []), ...(gatesError ? [gatesError] : []), ...(requested.error ? [requested.error] : [])],
    queued, idle: queued > (adapter.maxQueued ?? 8),
    ledger: { total: items.length, open: items.filter((x) => x.open).length },
    candidates: gc.candidates, human: picked.human, gates, pending,
    gateCheck: { blocked: gc.blocked, newGates: gc.newGates, clearedGates: gc.clearedGates, complete: !gatesError },
    retro: {
      awaiting: epicsAwaitingRetro(sprint), openActions,
      docs: retroDocs.map((d) => ({ ...d, rows: retroRows.filter((x) => x.doc === d.doc).length })),
      candidates: cls.candidates, questions: cls.questions, requested: cls.requested, other: cls.other, held: cls.held, closed: cls.closed,
      inboxSections: inboxSections.map((x) => ({ epic: x.epic, date: x.date, heading: x.heading, keys: [...x.keys], docs: x.docs })),
    },
  }
}

export function renderReport(r, { project = '' } = {}) {
  const ht = humanTable(r.human, r.gates, r.pending)
  const row = (c) => `| L${c.line} | ${c.story ?? '-'} | ${c.severity ?? '-'}${c.fiveCat ? ' · 5범주' : ''} | ${c.why.join(' · ')} | ${c.doneGate.length ? `${c.doneGate.join(', ')} done 뒤` : '지금'}${c.waitsOnHuman?.length ? ` (⚠ ${c.waitsOnHuman.join(', ')} 사람 몫)` : ''}${c.alreadyRequested ? ' (이미 요청서에 있음 — 다시 넣지 않음)' : ''} | ${c.head.replace(/\|/g, '/').slice(0, 90)} |`
  const g = r.gateCheck ?? { blocked: [], newGates: [], clearedGates: [] }
  const rt = { docs: [], candidates: [], questions: [], requested: [], other: [], held: [], closed: 0, ...r.retro }
  const cell = (x, n) => String(x ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, n)
  return [
    `# 러너일감 후보 — ${project} (기준 ${String(r.basis.at).slice(0, 12)}${r.basis.since ? ` · 지난번 ${String(r.basis.since).slice(0, 12)}` : ''} · 사람 게이트 읽은 때 ${r.basis.gatesAt ?? '-'})`,
    '',
    ...(r.warnings ?? []).map((w) => `- ⚠ ${w}`),
    `- 사람 게이트 대조: 지금 새로 걸림 ${g.newGates.join(', ') || '없음'} · 풀림 ${g.clearedGates.join(', ') || '없음'} · 출처 스토리가 지금 사람 몫인 후보 ${g.blocked.length}건${g.blocked.length ? `(${g.blocked.map((l) => 'L' + l).join(', ')} — 후보 표에 ⚠)` : ''}`,
    `- 러너 대기 일감 ${r.queued}건${r.idle ? ' — **상한을 넘어 이번엔 쉰다**(새 요청서 안 냄)' : ''}`,
    `- 원장 열린 줄 ${r.ledger.open} / 전체 ${r.ledger.total} · 후보 ${r.candidates.length} · 사람 판단 ${r.human.length + (r.pending?.length ?? 0)}`,
    `- 회고 대기 에픽: ${r.retro.awaiting.join(', ') || '없음'} · 옛 형식 회고 조치(상태표 action_items · 손 처리) ${r.retro.openActions.length}건`,
    ...(rt.docs.length ? [`- 회고 문서 ${rt.docs.length}건 · 조치 후보(담당 runner) ${rt.candidates.length} · 회고 질문(담당 human) ${rt.questions.length} · 이미 요청함 ${rt.requested.length}${rt.held.length ? ` · **보류(조회 불완전) ${rt.held.length}**` : ''} · 담당 표기 밖 ${rt.other.length} · 닫힘 ${rt.closed}`] : []),
    '',
    '## 일감 후보(근거 = 원장 줄)',
    '',
    '| 줄 | 출처 스토리 | 심각도 | 왜 후보 | 언제 | 머리 문장 |',
    '|---|---|---|---|---|---|',
    ...r.candidates.map(row),
    '',
    ...(r.retro.openActions.length ? ['## 옛 형식 회고 조치 — 손 처리(상태표 action_items · 자동 후보·재검사 대상 아님)', '', ...r.retro.openActions.map((a) => `- 에픽 ${a.epic} · ${a.action} (담당 ${a.owner ?? '-'})`), ''] : []),
    ...(rt.candidates.length ? ['## 회고 조치 후보(근거 = 회고 문서 조치 표 · 담당 runner)', '', '| 에픽 | # | 조치 | 근거 | 권장 시점 | 문서 |', '|---|---|---|---|---|---|', ...rt.candidates.map((a) => `| ${a.epic} | ${cell(a.no, 8)} | ${cell(a.action, 110)} | ${cell(a.evidence, 60)} | ${cell(a.when, 30)} | ${basename(a.doc)} |`), ''] : []),
    ...(rt.held.length ? [`- ⚠ 회고 조치 보류(조회 불완전) ${rt.held.length}건 — 대기열 요청서를 다 읽지 못해 이미 낸 조치인지 확정 못 함 · 후보로 내지 않았다(${rt.held.map((a) => `에픽 ${a.epic} #${a.no}`).join(', ')})`, ''] : []),
    ...(rt.requested.length ? [`- 이미 요청한 회고 조치 ${rt.requested.length}건 — 다시 내지 않음(${rt.requested.map((a) => `에픽 ${a.epic} #${a.no}`).join(', ')})`, ''] : []),
    ...(rt.questions.length ? ['## 회고 질문 목록(담당 human — 결정은 👤)', '', '| 에픽 | # | 무엇 | 결정 인박스 |', '|---|---|---|---|', ...rt.questions.map((a) => `| ${a.epic} | ${cell(a.no, 8)} | ${cell(a.action, 130)} | ${a.inInbox ? '🟡 회고 질문 절에 있음' : '없음 — 올릴 것'} |`), ''] : []),
    ...(rt.other.length ? [`- 담당 표기가 runner/human 이 아닌 조치 ${rt.other.length}건 — 후보·질문에 넣지 않았다(창이 본다): ${rt.other.map((a) => `에픽 ${a.epic} #${a.no}(${cell(a.ownerText, 20)})`).join(', ')}`, ''] : []),
    '## 사람 판단 정리표',
    '',
    ht.markdown || '(없음)',
  ].join('\n')
}

/** v2 요청서 초안 — stories 는 창이 후보를 묶어 채운다(SKILL.md 4절). 낼 때 `request-lib.mjs validate` 통과 필수. */
export function buildRequest(r, { project, id, now = new Date() }) {
  const humanQuestions = humanTable(r.human, r.gates, r.pending).questions.map((q) => ({ title: q.title, category: q.category, fingerprint: q.fingerprint, ...(q.story ? { story: q.story } : {}) }))
  // 담당 human 회고 조치 — 결정 인박스 「🟡 회고 질문」 절에 **그 조치 키의 질문**이 아직 없는 것만(있으면 엔진 회고가 이미 올린 것 · 다시 올리지 않는다)
  for (const q of r.retro.questions ?? []) if (!q.inInbox) humanQuestions.push({ title: `회고 조치(에픽 ${q.epic} #${q.no}) — ${String(q.action).replace(/\s+/g, ' ').slice(0, 900)}`, category: 'product-intent', fingerprint: q.fingerprint })
  return {
    schema: REQUEST_SCHEMA, id, project, origin: 'runner-feed', purpose: 'feed', createdAt: now.toISOString(),
    basis: { repo: r.basis.repo, at: r.basis.at, ...(r.basis.since ? { since: r.basis.since } : {}), ...(r.basis.gatesAt ? { gatesAt: r.basis.gatesAt } : {}) },
    stories: [],
    ...(humanQuestions.length ? { humanQuestions } : {}),
    // 참고 — 자동 흡수 대상 아님(묶기 전 원본 후보 · 회고 조치와 재검사 조건 · 게이트 대조)
    // retroActions = 회고 문서 표의 담당 runner 후보(recheck = retro 목적 요청서 스토리의 retroRef) — 옛 action_items 는 넣지 않는다(손 처리)
    reference: { candidates: r.candidates, retroActions: [...(r.retro.candidates ?? [])], gateCheck: r.gateCheck ?? null },
  }
}

const storyText = (x, max) => String(x ?? '').replace(/[\r\n\u2028\u2029\u0085\u000b\u000c]+/g, ' ').replace(/⏸/g, '').replace(/이연\s*확정/g, '이연(확정)').replace(/\s+/g, ' ').trim().slice(0, max)
/**
 * retro 목적 요청서 초안 — **회고 문서 1개당 1장**(받는 쪽 plan 이 문서 한 개씩 재검사한다 · sol M SKILL:29). 조치 후보 1건 = 스토리 1건(창이 묶기·epic·크기를 손본다).
 * @returns {{doc:string, request:object}[]}
 */
export function buildRetroRequests(r, { project, id, now = new Date() }) {
  const docs = [...new Set((r.retro.candidates ?? []).map((c) => c.doc))]
  return docs.map((doc, i) => ({
    doc,
    request: {
      schema: REQUEST_SCHEMA, id: `${id}-retro${i + 1}`, project, origin: 'runner-feed', purpose: 'retro', createdAt: now.toISOString(),
      basis: { repo: r.basis.repo, at: r.basis.at, ...(r.basis.gatesAt ? { gatesAt: r.basis.gatesAt } : {}) },
      stories: r.retro.candidates.filter((c) => c.doc === doc).map((c) => ({
        title: storyText(`회고 조치 에픽 ${c.epic} #${c.key} — ${c.action}`, 200),
        evidence: storyText(`${basename(doc)} 「조치 항목」 표 #${c.key}${c.evidence ? ` · 근거: ${c.evidence}` : ''}`, 3000),
        retroRef: c.recheck,
      })),
    },
  }))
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
    else if (a === '--record-retro') o.recordRetro = v()
    else if (a === '--retro-recheck') o.retroRecheck = v()
  }
  return o
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const o = args(process.argv.slice(2))
  if (!o.adapter) { console.error('사용: node feed-scan.mjs --adapter <어댑터.json> [--at <커밋>] [--since <커밋>] [--carry <파일>] [--out <폴더>] [--json] | --record-retro <대기열 queue/ 에 넣은 retro 요청.json> | --retro-recheck <회고 문서 경로> --id <그 요청 id> [--at <커밋>] [--out <파일>]'); process.exit(2) }
  const adapter = loadAdapter(o.adapter)
  if (o.recordRetro) {
    // 넣은 retro 요청서의 조치를 처리 이력에 적는다 — 이력 = 상태 폴더 바로 아래 고정 이름(링크·저장소 안 거부) · 요청서 = queue/ 에 실제로 든 파일 · 받는 쪽과 같은 원문 검사 통과본만
    let file = null
    try { file = retroHistoryFile(adapter) } catch (e) { console.error(`거부: ${e.message}`); process.exit(3) }
    if (!file || insideRepo(file, adapter.repo)) { console.error('거부: 회고 처리 이력 파일이 없거나 프로젝트 저장소 안이다'); process.exit(3) }
    if (isLink(file) || isLink(dirname(file))) { console.error('거부: 회고 처리 이력 파일(또는 상태 폴더)이 링크다 — 링크를 따라 쓰지 않는다'); process.exit(3) }
    const src = resolve(o.recordRetro)
    if (!existsSync(src) || isLink(src) || realish(dirname(src)).toLowerCase() !== realish(adapter.requestQueue).toLowerCase()) { console.error(`거부: 대기열(${adapter.requestQueue}) 안에 실제로 넣은 요청 파일만 이력에 적는다`); process.exit(1) }
    const d = disposeText(readFileSync(src, 'utf8'), { channel: 'feed', project: adapter.project })
    if (d.disposition !== 'accept' || d.converted || d.request.purpose !== 'retro') { console.error(`거부: 받는 쪽 검사를 통과한 retro 목적 v2 요청서가 아니다 — ${(d.reasons ?? []).slice(0, 3).join(' · ') || 'purpose ≠ retro'}`); process.exit(1) }
    const lines = retroHistoryLines(d.request)
    const added = writeRetroHistory(file, lines)
    console.log(`회고 처리 이력 ${added}건 적음(이미 있던 것 ${new Set(lines.map((l) => l.split('\t')[1])).size - added}건) — ${file}`)
    process.exit(0)
  }
  if (o.retroRecheck) {
    // 흡수 직전 재검사 자료 — `request-lib.mjs plan --retro` 에 그대로 준다({doc, actions(지금 문서의 조치 행), requested(이미 요청 = 처리 이력 + queue/·held/·done/ 의 retro 요청 · --id 요청 제외)})
    // 보류(exit 5) = 지금 문서로 재검사할 수 없는 경우: 정규 회고 문서 경로 아님 · --at ≠ 현재 기준 커밋 · 그 문서에 미커밋 변경 · 대기열 조회 불완전
    const hold = (why) => { console.error(`보류: ${why}`); process.exit(5) }
    const head = resolveCommit(adapter.repo, 'HEAD')
    if (!head) { console.error('멈춤: 기준 커밋을 못 정함'); process.exit(4) }
    const ref = canonicalRetroDoc(adapter, o.retroRecheck)
    if (!ref) hold(`회고 문서 경로는 ${adapter.storiesDir}/epic-N-retro-YYYY-MM-DD.md(저장소 상대)만 받는다 — ${o.retroRecheck}`)
    if (o.at && resolveCommit(adapter.repo, o.at) !== head) hold(`--at(${o.at}) 이 러너 클론의 현재 기준 커밋(${head.slice(0, 12)})과 다르다 — 지난 판으로 재검사하지 않는다`)
    if (dirtyFiles(adapter.repo, [ref.doc]).length) hold(`회고 문서에 미커밋 변경이 있다(${ref.doc}) — 커밋된 뒤 다시`)
    const text = reader(adapter.repo, head)(ref.doc)
    if (text == null) hold(`현재 기준 커밋에 그 회고 문서가 없다(${ref.doc})`)
    let history
    try { history = loadRetroRequested(retroHistoryFile(adapter), adapter.project, { exceptId: o.id ?? null }) } catch (e) { hold(e.message) }
    const q = requestedLines(adapter.requestQueue, { project: adapter.project ?? null, exceptId: o.id ?? null })
    if (q.errors.length) hold(q.error)
    const json = JSON.stringify({ doc: ref.doc, at: head, actions: parseRetroActionTable(text, ref), requested: [...new Set([...history, ...q.retro])] }, null, 2)
    if (o.out) {
      // 파일로 받기(UTF-8 · BOM 없음) — PowerShell 5.1 의 `>` 는 UTF-16 으로 저장해 plan 이 못 읽는다
      if (insideRepo(o.out, adapter.repo)) { console.error('거부: 출력 파일이 프로젝트 저장소 안이다'); process.exit(3) }
      mkdirSync(dirname(resolve(o.out)), { recursive: true })
      writeFileSync(o.out, json + '\n')
      console.log(`재검사 자료 적음 — ${resolve(o.out)}`)
    } else console.log(json)
    process.exit(0)
  }
  const carryPath = o.carryFile ?? adapter.carryFile
  const carry = carryPath && existsSync(carryPath) ? readFileSync(carryPath, 'utf8').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#')) : []
  let r
  try { r = scan({ adapter, at: o.at ?? null, since: o.since ?? null, carry }) } catch (e) { console.error(`멈춤: ${e.message}`); process.exit(4) }
  const report = renderReport(r, { project: adapter.project })
  if (o.out) {
    if (insideRepo(o.out, adapter.repo)) { console.error('거부: 출력 폴더가 프로젝트 저장소 안이다 — 러너일감은 프로젝트에 쓰지 않는다'); process.exit(3) }
    mkdirSync(o.out, { recursive: true })
    writeFileSync(join(o.out, 'report.md'), report)
    const feedId = o.id ?? `feed-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}`
    // retro 목적 초안 = 회고 문서 1개당 1장(request-retro-<n>.json)
    buildRetroRequests(r, { project: adapter.project, id: feedId }).forEach((x, i) => writeFileSync(join(o.out, `request-retro-${i + 1}.json`), JSON.stringify(x.request, null, 2)))
    writeFileSync(join(o.out, 'request.json'), JSON.stringify(buildRequest(r, { project: adapter.project, id: feedId /* 초 단위 고유(같은 날 두 장이 같은 id 로 멱등 판정에 섞이지 않게 · sol H6) */ }), null, 2))
  }
  console.log(o.json ? JSON.stringify(r, null, 2) : report)
}
