#!/usr/bin/env node
/**
 * alert-lib.mjs — 총괄(orchestrator) 경보 길: 루프 세대 · 사건 · 발송 덩어리 · 기록 (O4 · 2026-12-21)
 *
 * LLM 0 · 외부 의존성 0 · Node 20 이상 · 자식 프로세스 0 · 네트워크 0.
 * 계획 = docs/briefs/orchestrator-2026-12-20/PLAN.md 4절 · 5절 O4 · 10절 N5·N6. 창이 부르는 순서 = orchestrator/references/alert-path.md.
 *
 * 쓰는 곳 = 총괄 폴더(`--dir` > 환경변수 ORCH_DIR > `~/.orchestrator`) 안의 정해진 이름뿐:
 *   loop.json     { gen, owner, startedAt, heartbeatAt, hb } — 루프 세대(N5). hb = heartbeatAt 사본(orch-scan O2 가 읽는 이름)
 *   loop.run      지금 도는 대기 루프 1개의 표식(같은 세대 중복 기동 금지)
 *   loop.lock     loop.json 을 고치는 짧은 잠금(30초)
 *   baseline.json 프로젝트별 needs-human 비교 기준(snapshotNeedsHuman · 글 칸 없음) + 마지막 검사 시각 + 낡음 보류 표시
 *   events/<id>.json  사건 1건(id = 종류-지문 · 자유 문장 없음) — 읽은 글은 quote 칸에 한 줄로 잘라 담기만 한다
 *   alerts.lock   발송 잠금(만료 2분 · 담당·만료 시각 · 만료되면 다음 발송자가 회수 — N6)
 *   alerts.log    추가 전용 · 한 줄 JSON · 자유 문장 없음(맨 앞 칸 at)
 * 경로 검사: 총괄 폴더 이름은 `.orchestrator` 로 시작 · 경로 마디가 runner-feed·queue*·gitrunner·*-auto·*-runner·orch-level.json 이면 거부
 *   · projects.json 의 러너 클론·상태 폴더 안(또는 그것을 품는 폴더) 거부 · 폴더 밖(링크로 빠지는 곳 포함)·허용 이름 밖 파일 거부.
 * 읽는 곳 = projects.json · 각 프로젝트 `<state>/needs-human.json`(needs-human-lib) · 총괄 폴더 · `mode.json`(읽기만 — 쓰는 쪽 = O5·👤).
 *
 * 불변식 7(읽은 글은 자료): needs-human 의 evidence·ask·id 등은 한 줄로 잘라 「」 안에 인용만 한다.
 *   그 글이 무엇을 시켜도 이 모듈의 분기·경로·명령은 바뀌지 않는다(실행 통로 자체가 없다 — 시험이 소스를 검사).
 * 불변식 8(조용한 실패 금지): 상태 = requested / received(👤 확인 때만) / unknown / undeliverable / skipped-active.
 *   「마지막 received」·24시간 중복 방지·하루 상한은 requested·received 만 센다.
 *
 * 명령(출력 = JSON 한 줄 · 행위자 = `--owner <세션id> --gen <n>` 또는 `--insurance`):
 *   takeover --owner S            새 창의 첫 인계(gen+1 · 같은 owner 가 다시 부르면 그대로)
 *   loop-start | tick --token T | loop-stop --token T     alert-wait.sh 가 부른다
 *   check                         needs-human 검사 → 새 사건 파일
 *   events [--all]                사건 목록(기본 = 안 끝난 것)
 *   send-begin                    잠금 → 중복·상한 확인 → requested 기록 → 보낼 문장(잠금은 send-finish 까지 · 2분 만료)
 *   send-finish <sendId> <결과>   결과 확정 + 잠금 놓기(received 는 --human-confirmed 필수)
 *   ack <사건id>... | --all       사건 처리 표시
 *   insurance                     보험 예약의 첫 명령(심박·미ack·주 1회 모드·월요일 시험 판단 → action none/send)
 *   test-alert                    시험 경보 사건 만들기(오늘 1회)
 *   status                        보고 창용 요약(읽기만)
 * 종료 코드: 0 정상 · 2 사용법/입력 · 3 내 세대 아님(아무것도 안 씀) · 4 잠금·중복 기동 · 5 경로 거부 · 10 새 사건(tick·check)
 */
import {
  readFileSync, writeFileSync, appendFileSync, renameSync, linkSync, unlinkSync, mkdirSync, readdirSync, realpathSync,
} from 'node:fs'
import { join, resolve, dirname, basename, sep } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { readNeedsHuman, snapshotNeedsHuman } from './needs-human-lib.mjs'

export const EXIT = { OK: 0, USAGE: 2, NOT_OWNER: 3, BUSY: 4, REFUSED: 5, EVENTS: 10 }
export const STATUSES = ['requested', 'received', 'unknown', 'undeliverable', 'skipped-active']
export const LOCK_TTL_MS = 2 * 60000 // 발송 잠금 만료(N6)
export const DEDUPE_MS = 24 * 3600000 // 같은 id 24시간 1번
export const DAILY_CAP = 4 // 하루(최근 24시간) 낱건 상한 — 넘으면 묶음 1건
export const RETRY_MAX = 3 // 미전송 재시도 상한(첫 발송 뒤 24시간 안)
export const RETRY_GAP_MS = 30 * 60000 // 같은 사건 재시도 사이 최소 간격(한 보험 회차에 한 번)
export const UNACKED_MIN = 15 // ack 없는 사건이 이만큼 지나면 보험이 직접 처리
export const LOOP_STALE_MIN = 5 // 루프 심박(1분)이 이만큼 없으면 루프 사망으로 본다
export const LOOP_DUP_MS = 3 * 60000 // 같은 세대 루프의 심박이 이보다 새것이면 중복 기동 거부
export const OBSERVE_GAP_MS = 10 * 60000 // 직전 검사가 이보다 오래됐으면 「관측 끊김」(PC 잠듦·재시작·루프 사망 뒤 첫 검사)
export const STALE_GRACE_MS = 35 * 60000 // 관측 끊김 뒤 처음 본 낡음은 감시자(30분 주기)가 한 번 돌 시간을 준 뒤에만 사건으로
const COUNTED = new Set(['requested', 'received'])
const UNDELIVERED = new Set(['unknown', 'undeliverable', 'skipped-active'])
const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_CONFIG = join(HERE, '..', 'projects.json')
const DIR_NAME = /^\.orchestrator(-[a-z0-9-]+)?$/i
const BAD_SEGMENT = /^(runner-feed|queue.*|gitrunner|.*-auto|.*-runner|orch-level\.json)$/i
const ALLOWED = /^(loop\.json|loop\.run|loop\.lock|alerts\.lock|alerts\.log|baseline\.json|events\/[A-Za-z0-9._-]{1,100}\.json)$/
const SCRATCH = /\.(tmp|stale)-[a-f0-9]{8}$/
const OWNER_ID = /^[A-Za-z0-9_.:-]{1,80}$/
const INSURANCE = Object.freeze({ role: 'insurance' })

class AlertError extends Error { constructor(exit, why) { super(why); this.exit = exit } }
const fail = (exit, why) => { throw new AlertError(exit, why) }
const iso = (ms) => new Date(ms).toISOString()
const pad = (n) => String(n).padStart(2, '0')
export const localDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
const sha = (s) => createHash('sha256').update(s).digest('hex')
const rand = (n = 4) => randomBytes(n).toString('hex')
const norm = (p) => { const s = resolve(p).replace(/[\\/]+$/, ''); return process.platform === 'win32' ? s.toLowerCase() : s }
const within = (child, parent) => { const c = norm(child); const p = norm(parent); return c === p || c.startsWith(p + sep) }
const sleep = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }
const label = (actor) => (actor.role === 'owner' ? `owner:${actor.owner}:${actor.gen}` : 'insurance')

/** 읽은 글 → 한 줄 인용(제어 문자·줄바꿈·인용 괄호 제거 · 길이 자름). 글자가 아니면 빈 글. */
export function oneLine(v, max = 80) {
  const flat = (typeof v === 'string' ? v : '').replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').replace(/[「」]/g, "'").replace(/\s+/g, ' ').trim()
  const cp = Array.from(flat)
  return cp.length > max ? `${cp.slice(0, max - 1).join('')}…` : flat
}

// ── 경로 검사 ────────────────────────────────────────────────────────────────
/** 실제 경로 — 있는 데까지는 링크를 풀고, 아직 없는 꼬리는 그대로 붙인다. */
function realPath(p) {
  let cur = resolve(p); const tail = []
  for (;;) {
    try { return join(realpathSync(cur), ...tail) } catch {
      const up = dirname(cur)
      if (up === cur) return resolve(p)
      tail.unshift(basename(cur)); cur = up
    }
  }
}

function loadConfig(configPath) {
  try {
    const cfg = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''))
    if (!Array.isArray(cfg?.projects) || !cfg.projects.length) return { error: 'projects 배열이 비었음', projects: [] }
    const projects = []
    for (const p of cfg.projects) {
      if (typeof p?.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(p.id) || typeof p.state !== 'string' || !p.state.trim()) return { error: 'projects 항목의 id·state 칸이 잘못됨', projects: [] }
      projects.push({ id: p.id, name: oneLine(p.name ?? p.id, 30), state: p.state, clone: typeof p.clone === 'string' ? p.clone : null, configProject: typeof p.configProject === 'string' ? p.configProject : null, gitrunnerDir: typeof p.release?.gitrunnerDir === 'string' ? p.release.gitrunnerDir : null })
    }
    return { projects }
  } catch (e) { return { error: `projects.json 읽기 실패: ${oneLine(e?.message, 100)}`, projects: [] } }
}

/**
 * 실행 문맥. dir = 총괄 폴더(검사 통과한 실제 경로) · now = 기준 시각(ms · 시험용으로만 바꾼다).
 * 여기서는 아무것도 만들지 않는다(폴더는 첫 쓰기 때).
 */
export function openContext({ dir, configPath = DEFAULT_CONFIG, now, env = process.env } = {}) {
  const nowMs = now === undefined || now === null ? null : now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.parse(now)
  if (nowMs !== null && !Number.isFinite(nowMs)) fail(EXIT.USAGE, '--now 를 시각으로 읽지 못함')
  const config = loadConfig(configPath)
  const root = realPath(dir ?? env.ORCH_DIR ?? join(homedir(), '.orchestrator'))
  if (!DIR_NAME.test(basename(root))) fail(EXIT.REFUSED, `총괄 폴더 이름은 .orchestrator 로 시작해야 함: ${root}`)
  for (const seg of root.split(/[\\/]+/)) if (BAD_SEGMENT.test(seg)) fail(EXIT.REFUSED, `총괄 폴더 경로에 금지 마디 「${seg}」: ${root}`)
  for (const p of config.projects) {
    for (const other of [p.state, p.clone, p.gitrunnerDir]) {
      if (!other) continue
      const o = realPath(other)
      if (within(root, o) || within(o, root)) fail(EXIT.REFUSED, `총괄 폴더가 러너 폴더와 겹침: ${root} ↔ ${other}`)
    }
  }
  return { dir: root, config, configPath, now: () => nowMs ?? Date.now() }
}

/** 쓰기·지우기 대상 경로 — 허용 이름 + 총괄 폴더 안(링크를 푼 실제 경로 기준)일 때만 돌려준다. */
export function guarded(ctx, rel) {
  const r = String(rel).replace(/\\/g, '/')
  if (!ALLOWED.test(r.replace(SCRATCH, ''))) fail(EXIT.REFUSED, `허용 목록 밖 파일: ${oneLine(r, 80)}`)
  const abs = join(ctx.dir, ...r.split('/'))
  if (!within(realPath(abs), ctx.dir)) fail(EXIT.REFUSED, `총괄 폴더 밖을 가리킴: ${oneLine(r, 80)}`)
  return abs
}

// ── 쓰기 기본 동작(전부 guarded 를 거친다) ─────────────────────────────────────
function retryBusy(fn) {
  for (let i = 0; ; i++) {
    try { return fn() } catch (e) {
      if (i >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e
      sleep(15 * (i + 1))
    }
  }
}
function ensureParent(abs) { mkdirSync(dirname(abs), { recursive: true }) }
function writeAtomic(ctx, rel, text) {
  const abs = guarded(ctx, rel); const tmp = guarded(ctx, `${rel}.tmp-${rand()}`)
  ensureParent(abs)
  writeFileSync(tmp, text)
  try { retryBusy(() => renameSync(tmp, abs)) } catch (e) { try { unlinkSync(tmp) } catch { /* 남은 임시 파일은 무해 */ } throw e }
}
/** 없을 때만 만든다(원자적) → 만들었으면 true · 이미 있으면 false. */
function createOnce(ctx, rel, text) {
  const abs = guarded(ctx, rel); const tmp = guarded(ctx, `${rel}.tmp-${rand()}`)
  ensureParent(abs)
  writeFileSync(tmp, text)
  try { linkSync(tmp, abs); return true } catch (e) {
    if (e?.code === 'EEXIST') return false
    try { writeFileSync(abs, text, { flag: 'wx' }); return true } catch (e2) { if (e2?.code === 'EEXIST') return false; throw e2 } // 링크가 안 되는 파일 시스템
  } finally { try { unlinkSync(tmp) } catch { /* 무해 */ } }
}
function removeFile(ctx, rel) { try { retryBusy(() => unlinkSync(guarded(ctx, rel))) } catch (e) { if (e?.code !== 'ENOENT') throw e } }
function appendLog(ctx, rec) {
  const abs = guarded(ctx, 'alerts.log')
  ensureParent(abs)
  appendFileSync(abs, `${JSON.stringify({ at: iso(ctx.now()), ...rec })}\n`)
}
function readJson(abs) { try { return JSON.parse(readFileSync(abs, 'utf8').replace(/^\uFEFF/, '')) } catch { return null } }
const readState = (ctx, rel) => readJson(join(ctx.dir, ...rel.split('/')))

// ── 잠금 ─────────────────────────────────────────────────────────────────────
/**
 * 잠금 파일 = { holder, token, acquiredAt, expiresAt, ... }. 만료(또는 깨진) 잠금은 이름 바꾸기에 이긴 한 곳만 회수한다.
 * 늦게 온 쪽이 남의 새 잠금을 옮겼으면 되돌려 놓고 물러난다. mine(cur) 이 참이면 만료 전이라도 자기 잠금으로 보고 회수한다.
 * 반환 = { token, reclaimed(회수한 옛 잠금 내용 | null) } 또는 null(남이 쥐고 있음).
 */
function acquire(ctx, name, { ttlMs, holder, waitMs = 0, extra = {}, mine = () => false }) {
  const token = rand(8); const deadline = Date.now() + waitMs
  let reclaimed = null
  for (let tries = 0; tries < 200; tries++) {
    const nowMs = ctx.now()
    if (createOnce(ctx, name, JSON.stringify({ holder, token, acquiredAt: iso(nowMs), expiresAt: iso(nowMs + ttlMs), ...extra }))) return { token, reclaimed }
    const cur = readState(ctx, name)
    const exp = Date.parse(cur?.expiresAt)
    if (!cur || !Number.isFinite(exp) || exp <= nowMs || mine(cur)) {
      const aside = `${name}.stale-${rand()}`
      try { renameSync(guarded(ctx, name), guarded(ctx, aside)) } catch { continue } // 다른 쪽이 먼저 치움 → 다시 시도
      const moved = readState(ctx, aside)
      if (cur && moved && moved.token !== cur.token) { // 내가 본 그 잠금이 아님(방금 생긴 남의 잠금) → 되돌린다
        try { linkSync(guarded(ctx, aside), guarded(ctx, name)) } catch { /* 그 사이 또 다른 잠금이 생김 */ }
        removeFile(ctx, aside)
      } else { removeFile(ctx, aside); reclaimed = moved ?? cur ?? { broken: true }; continue }
    }
    if (Date.now() >= deadline) return null
    sleep(40)
  }
  return null
}
function release(ctx, name, token) { if (readState(ctx, name)?.token === token) removeFile(ctx, name) }
function withLoopLock(ctx, fn) {
  const lock = acquire(ctx, 'loop.lock', { ttlMs: 30000, holder: 'loop', waitMs: 10000 })
  if (!lock) fail(EXIT.BUSY, 'loop.lock 을 10초 안에 못 잡음')
  try { return fn() } finally { release(ctx, 'loop.lock', lock.token) }
}

// ── 기록 읽기 ────────────────────────────────────────────────────────────────
function readLog(ctx) {
  let text
  try { text = readFileSync(join(ctx.dir, 'alerts.log'), 'utf8') } catch { return [] }
  const out = []
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { const o = JSON.parse(line); if (o && typeof o === 'object') out.push(o) } catch { /* 깨진 줄은 건너뜀 */ } }
  return out
}
/** 발송 기록 재생: sendId → { at(보낸 시각), status(마지막 줄), pending, mode, test, events, keys, actor }. 보낸 순서로 정렬. */
function replaySends(log) {
  const m = new Map()
  for (const l of log) {
    if (l.type !== 'send' || typeof l.sendId !== 'string') continue
    const s = m.get(l.sendId)
    if (!s) m.set(l.sendId, { sendId: l.sendId, at: Date.parse(l.at), status: l.status, pending: !!l.pending, mode: l.mode ?? 'single', test: !!l.test, events: Array.isArray(l.events) ? l.events : [], keys: Array.isArray(l.keys) ? l.keys : [], actor: l.actor ?? null })
    else if (s.status !== 'received') { s.status = l.status; s.pending = false; s.orphan = l.note === 'no-finish' }
  }
  return [...m.values()].filter((s) => Number.isFinite(s.at) && STATUSES.includes(s.status)).sort((a, b) => a.at - b.at)
}
/** 지금 기준 발송 목록 — 시작만 하고 끝맺지 못한 발송은, 그 잠금이 살아 있을 때만 「보내는 중(requested)」으로 본다. 아니면 unknown(끝맺지 못함). */
function sendsNow(ctx) {
  const sends = replaySends(readLog(ctx))
  const lock = readState(ctx, 'alerts.lock')
  const live = lock && Date.parse(lock.expiresAt) > ctx.now() ? lock.sendId : null
  for (const s of sends) if (s.pending && s.sendId !== live) { s.status = 'unknown'; s.pending = false; s.orphan = true }
  return sends
}
function listEvents(ctx) {
  let names
  try { names = readdirSync(join(ctx.dir, 'events')) } catch { return [] }
  const out = []
  for (const n of names) {
    if (!/^[A-Za-z0-9._-]{1,100}\.json$/.test(n) || SCRATCH.test(n)) continue
    const e = readJson(join(ctx.dir, 'events', n))
    if (e && typeof e === 'object' && e.id === n.slice(0, -5) && typeof e.kind === 'string' && Number.isFinite(Date.parse(e.at))) out.push(e)
    else out.push({ id: n.slice(0, -5), broken: true })
  }
  return out.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0) || (a.id < b.id ? -1 : 1))
}

// ── 루프 세대(N5) ────────────────────────────────────────────────────────────
function readLoop(ctx) {
  const l = readState(ctx, 'loop.json')
  return l && Number.isInteger(l.gen) && typeof l.owner === 'string' ? l : null
}
function parseActor({ owner, gen, insurance } = {}) {
  if (insurance) return INSURANCE
  if (typeof owner !== 'string' || !OWNER_ID.test(owner)) fail(EXIT.USAGE, '--owner <세션id>(영문·숫자·_.:- 80자 이하) 또는 --insurance 가 필요')
  const g = typeof gen === 'number' ? gen : /^\d+$/.test(String(gen ?? '')) ? Number(gen) : NaN
  if (!Number.isInteger(g) || g < 1) fail(EXIT.USAGE, '--gen <takeover 가 돌려준 숫자> 가 필요')
  return { role: 'owner', owner, gen: g }
}
/** 지금 loop.json 의 주인이 이 행위자인가(보험은 세대와 무관하게 참). */
export function isOwner(ctx, actor) {
  if (actor.role === 'insurance') return true
  const l = readLoop(ctx)
  return !!l && l.owner === actor.owner && l.gen === actor.gen
}
const NOT_OWNER = (ctx) => { const l = readLoop(ctx); return { exit: EXIT.NOT_OWNER, ok: false, why: '내 세대가 아님(다른 창이 인계) — 아무것도 쓰지 않음', current: l ? { gen: l.gen } : null } }
function writeLoop(ctx, l, nowMs) { writeAtomic(ctx, 'loop.json', JSON.stringify({ schema: 'orch-loop/1', gen: l.gen, owner: l.owner, startedAt: l.startedAt, heartbeatAt: iso(nowMs), hb: iso(nowMs) })) }

/** 새 창의 첫 인계 — 이때만 gen 이 오른다. 같은 owner 가 다시 부르면 그대로(중복 증가 없음). */
export function takeover(ctx, owner) {
  if (typeof owner !== 'string' || !OWNER_ID.test(owner)) fail(EXIT.USAGE, '--owner <세션id> 가 필요')
  return withLoopLock(ctx, () => {
    const cur = readLoop(ctx)
    if (cur && cur.owner === owner) return { exit: EXIT.OK, ok: true, gen: cur.gen, owner, changed: false }
    const logged = readLog(ctx).reduce((mx, l) => (l.type === 'takeover' && Number.isInteger(l.gen) ? Math.max(mx, l.gen) : mx), 0) // loop.json 이 깨져도 세대는 뒤로 가지 않는다
    const gen = Math.max(cur?.gen ?? 0, logged) + 1
    const nowMs = ctx.now()
    writeLoop(ctx, { gen, owner, startedAt: iso(nowMs) }, nowMs)
    appendLog(ctx, { type: 'takeover', gen, owner })
    return { exit: EXIT.OK, ok: true, gen, owner, changed: true, previousGen: cur?.gen ?? null }
  })
}

export function loopStart(ctx, actor) {
  if (actor.role !== 'owner') fail(EXIT.USAGE, 'loop-start 는 --owner·--gen 으로만')
  if (!isOwner(ctx, actor)) return NOT_OWNER(ctx)
  return withLoopLock(ctx, () => {
    const l = readLoop(ctx)
    if (!l || l.owner !== actor.owner || l.gen !== actor.gen) return NOT_OWNER(ctx)
    const nowMs = ctx.now()
    const run = readState(ctx, 'loop.run')
    if (run && run.owner === actor.owner && run.gen === actor.gen && nowMs - Date.parse(l.heartbeatAt) < LOOP_DUP_MS) {
      return { exit: EXIT.BUSY, ok: false, why: '같은 세대 루프가 이미 돌고 있음(중복 기동 금지 · 죽은 루프면 3분 뒤 다시)' }
    }
    const token = rand(8)
    writeAtomic(ctx, 'loop.run', JSON.stringify({ token, owner: actor.owner, gen: actor.gen, startedAt: iso(nowMs) }))
    writeLoop(ctx, l, nowMs)
    return { exit: EXIT.OK, ok: true, token, mode: readMode(ctx).alert }
  })
}

/** 1분마다: 세대 확인 → 심박 → 검사. 새 사건이면 루프 표식을 지우고 종료 코드 10(루프는 끝나서 창을 깨운다). */
export function tick(ctx, actor, token) {
  if (actor.role !== 'owner' || typeof token !== 'string' || !token) fail(EXIT.USAGE, 'tick 은 --owner·--gen·--token 으로만')
  if (!isOwner(ctx, actor)) return NOT_OWNER(ctx)
  const beat = withLoopLock(ctx, () => {
    const l = readLoop(ctx)
    if (!l || l.owner !== actor.owner || l.gen !== actor.gen) return NOT_OWNER(ctx)
    if (readState(ctx, 'loop.run')?.token !== token) return { exit: EXIT.NOT_OWNER, ok: false, why: '루프 표식이 내 것이 아님(다른 루프가 이어받음) — 아무것도 쓰지 않음' }
    writeLoop(ctx, l, ctx.now())
    return null
  })
  if (beat) return beat
  const r = check(ctx, actor)
  if (r.exit === EXIT.EVENTS) { try { loopStop(ctx, actor, token) } catch { /* 표식이 남아도 깨우기 신호가 먼저다(3분 뒤 다시 켤 수 있다) */ } }
  return r
}
export function loopStop(ctx, actor, token) {
  if (typeof token !== 'string' || !token) fail(EXIT.USAGE, 'loop-stop 은 --token 이 필요')
  if (!isOwner(ctx, actor)) return NOT_OWNER(ctx)
  return withLoopLock(ctx, () => { if (readState(ctx, 'loop.run')?.token === token) removeFile(ctx, 'loop.run'); return { exit: EXIT.OK, ok: true } })
}

/** mode.json(읽기만 · 쓰는 쪽 = O5·👤). 없거나 모르는 값 = 매일 모드(loop). 주 1회 모드 = alert:"direct". */
export function readMode(ctx) {
  const m = readState(ctx, 'mode.json')
  const report = m?.report === 'weekly' ? 'weekly' : 'daily'
  const alert = m?.alert === 'direct' ? 'direct' : 'loop'
  return { report, alert }
}

// ── 사건 ─────────────────────────────────────────────────────────────────────
const keyOf = (dkey) => sha(dkey).slice(0, 16)
/** 사건 1건 만들기(같은 사건은 한 번만 — id 가 내용에서 정해진다). 만들었으면 id, 이미 있으면 null. */
function makeEvent(ctx, actor, { kind, alertId, disc = '', dkey = alertId, project = null, name = null, severity = null, notify = true, test = false, quote = {} }) {
  const id = `${kind}-${sha(`${kind}\n${alertId}\n${disc}`).slice(0, 16)}`
  const doc = { schema: 'orch-event/1', id, kind, key: keyOf(dkey), project, name, severity, at: iso(ctx.now()), notify, test, by: label(actor), quote, ack: null }
  if (!createOnce(ctx, `events/${id}.json`, JSON.stringify(doc, null, 2))) return null
  try { appendLog(ctx, { type: 'event', id, kind, project, notify, ...(test ? { test: true } : {}) }) } catch { /* 사건 파일이 정본 */ }
  return id
}
function coveredKeys(sends, nowMs) {
  const set = new Set()
  for (const s of sends) if (COUNTED.has(s.status) && s.at >= nowMs - DEDUPE_MS) for (const k of s.keys) set.add(k)
  return set
}

/**
 * needs-human 검사 → 새 사건 파일. 순서 = 사건 먼저 쓰고 기준(baseline) 나중(중간에 죽어도 사건이 빠지지 않고, 다시 돌아도 같은 id 라 겹치지 않는다).
 * 사건 종류: new(새 항목) · worsened(심각도 상승) · resolved(해결) · read-error(깨진 파일·사라진 파일) · producer-stale(writtenAt 90분) · loop-anomaly(설정 못 읽음).
 */
export function check(ctx, actor) {
  if (!isOwner(ctx, actor)) return NOT_OWNER(ctx)
  const nowMs = ctx.now(); const day = localDay(nowMs)
  const made = []
  const add = (spec) => { const id = makeEvent(ctx, actor, spec); if (id) made.push(id) }
  if (ctx.config.error) {
    add({ kind: 'loop-anomaly', alertId: 'orch:config-error', disc: day, quote: { detail: oneLine(ctx.config.error, 100) } })
    return { exit: made.length ? EXIT.EVENTS : EXIT.OK, ok: false, newEvents: made, configError: true, projects: {} }
  }
  const base = readState(ctx, 'baseline.json')
  const covered = coveredKeys(sendsNow(ctx), nowMs)
  const next = { schema: 'orch-baseline/1', checkedAt: iso(nowMs), projects: {}, staleHold: {} }
  const lastCheck = Date.parse(base?.checkedAt)
  const continuous = Number.isFinite(lastCheck) && nowMs - lastCheck <= OBSERVE_GAP_MS
  const summary = {}
  for (const p of ctx.config.projects) {
    const common = { project: p.id, name: p.name }
    const read = () => {
      try { return readNeedsHuman(join(p.state, 'needs-human.json'), { now: nowMs, prev: base?.projects?.[p.id] ?? null, project: p.configProject }) } catch (e) {
        return { status: 'read-error', errors: [`검사기 오류: ${e?.message ?? ''}`], items: [], newItems: [], worsened: [], resolved: [], stale: false, vanished: false, baseline: base?.projects?.[p.id] ?? null }
      }
    }
    let r = read()
    for (let i = 0; i < 2 && (r.status === 'read-error' || r.vanished); i++) { sleep(150); r = read() } // 감시자가 파일을 바꾸는 순간의 일시 실패는 사건으로 만들지 않는다
    const byId = new Map(r.items.map((x) => [x.id, x]))
    const q = (x) => ({ id: oneLine(x.id, 90), kind: oneLine(x.kind, 30), ask: oneLine(x.ask, 90), evidence: oneLine(x.evidence, 60) })
    for (const id of r.newItems) { const x = byId.get(id); add({ ...common, kind: 'new', alertId: id, severity: x.severity, quote: q(x) }) }
    for (const w of r.worsened) { const x = byId.get(w.id); add({ ...common, kind: 'worsened', alertId: w.id, disc: w.to, dkey: `${w.id}|worsened|${w.to}`, severity: x.severity, quote: { ...q(x), from: w.from } }) }
    for (const x of r.resolved) add({ ...common, kind: 'resolved', alertId: x.id, dkey: `${x.id}|resolved`, severity: x.severity, quote: { id: oneLine(x.id, 90) } })
    // 이어지는 고장은 24시간에 한 번만 다시 사건이 된다(직전 발송이 살아 있으면 만들지 않음)
    if (r.status === 'read-error' && !covered.has(keyOf(`${p.id}:read-error`))) add({ ...common, kind: 'read-error', alertId: `${p.id}:read-error`, disc: day, quote: { detail: oneLine(r.errors[0], 100) } })
    if (r.vanished && !covered.has(keyOf(`${p.id}:vanished`))) add({ ...common, kind: 'read-error', alertId: `${p.id}:vanished`, disc: day, quote: { detail: 'needs-human.json 이 사라짐(계약상 지우지 않는 파일)' } })
    // 생산자 심박 낡음: 멈춘 writtenAt 값마다 한 번(감시자가 일찍 끝나 writtenAt 이 안 바뀌는 「차이 1」 포함).
    // 관측이 끊겼다가(PC 잠듦·재시작) 처음 본 낡음은 바로 알리지 않고 35분 뒤에도 그대로일 때만 알린다(거짓 경보 방지).
    if (r.stale) {
      let hold = base?.staleHold?.[p.id]
      if (!hold || hold.writtenAt !== r.writtenAt) hold = continuous ? null : { writtenAt: r.writtenAt, since: iso(nowMs) }
      if (!hold || nowMs - Date.parse(hold.since) >= STALE_GRACE_MS) add({ ...common, kind: 'producer-stale', alertId: `${p.id}:producer-stale`, disc: r.writtenAt ?? '', quote: { ageMin: Math.round(r.ageMin) } })
      if (hold) next.staleHold[p.id] = hold
    }
    const snap = r.baseline ? snapshotNeedsHuman(r) : null
    if (snap) next.projects[p.id] = snap
    summary[p.id] = { status: r.status, stale: !!r.stale, ageMin: r.ageMin ?? null, active: r.items.length }
  }
  let baselineError = false
  try { writeAtomic(ctx, 'baseline.json', JSON.stringify(next)) } catch (e) { if (e instanceof AlertError) throw e; baselineError = true } // 기준을 못 써도 사건은 이미 있다(다음 회차에 같은 id 라 겹치지 않음)
  return { exit: made.length ? EXIT.EVENTS : EXIT.OK, ok: true, newEvents: made, projects: summary, ...(baselineError ? { baselineError } : {}) }
}

/** 사건 처리 표시(창·보험이 발송 덩어리를 끝낸 뒤). ids = 사건 id 배열 또는 'all'. */
export function ack(ctx, actor, ids) {
  if (!isOwner(ctx, actor)) return NOT_OWNER(ctx)
  const want = ids === 'all' ? null : new Set(ids)
  const done = []
  for (const e of listEvents(ctx)) {
    if (e.broken || e.ack || (want ? !want.has(e.id) : !e.notify)) continue // --all 은 알림 대상만(기록용 사건은 보고 창이 id 로 ack)
    if (!isOwner(ctx, actor)) return NOT_OWNER(ctx)
    writeAtomic(ctx, `events/${e.id}.json`, JSON.stringify({ ...e, ack: { at: iso(ctx.now()), by: label(actor) } }, null, 2))
    appendLog(ctx, { type: 'ack', id: e.id, actor: label(actor) })
    done.push(e.id)
  }
  return { exit: EXIT.OK, ok: true, acked: done }
}

// ── 보낼 문장(읽은 글은 「」 안 인용뿐) ─────────────────────────────────────────
export function textOf(e) {
  const n = e.name ?? '총괄'; const q = e.quote ?? {}
  const body = {
    new: `[총괄] ${n} 사람 확인 필요(${e.severity}) — 요청 「${q.ask}」 · 근거 「${q.evidence}」`,
    worsened: `[총괄] ${n} 심각도 상승 ${oneLine(q.from, 10) || '?'}→${e.severity} — 요청 「${q.ask}」`,
    resolved: `[총괄] ${n} 해결됨 — 「${q.id}」 항목이 사라짐`,
    'read-error': `[총괄] ${n} 사람 필요 파일 읽기 오류 — 「${q.detail}」`,
    'producer-stale': `[총괄] ${n} 감시자 기록이 ${q.ageMin}분째 멈춤 — 정지를 못 볼 수 있음(경보 경로 고장 의심)`,
    'loop-anomaly': `[총괄] 경보 길 이상 — 「${q.detail}」`,
    test: '[시험] 총괄 경보 길 주간 점검 — 받으셨으면 총괄 창에 「받음」이라고 답해 주세요',
  }[e.kind] ?? `[총괄] ${n} 알 수 없는 사건(${oneLine(e.kind, 20)})`
  return Array.from(body.replace(/\s+/g, ' ')).slice(0, 240).join('')
}

/**
 * 이번에 보낼 한 덩어리 고르기(쓰기 없음). 창(owner) = 새 사건만 · 보험 = 창이 못 챙긴 새 사건 + 미전송 재시도.
 * 반환 = { pick: { mode, events } | null, capped: [사건], gaveUp: [사건] }
 */
function choose(ctx, actor, sends) {
  const nowMs = ctx.now(); const since = nowMs - DEDUPE_MS
  const covered = coveredKeys(sends, nowMs)
  const byEvent = new Map()
  for (const s of sends) for (const id of s.events) { if (!byEvent.has(id)) byEvent.set(id, []); byEvent.get(id).push(s) }
  const fresh = []; const retry = []; const testRetry = []; const gaveUp = []
  const hb = Date.parse(readLoop(ctx)?.heartbeatAt)
  const takeAll = actor.role === 'owner' || readMode(ctx).alert === 'direct' || !Number.isFinite(hb) || nowMs - hb > LOOP_STALE_MIN * 60000
  for (const e of listEvents(ctx)) {
    if (e.broken || !e.notify) continue
    const every = byEvent.get(e.id) ?? []
    const mine = every.filter((s) => s.orphan).length <= 1 ? every.filter((s) => !s.orphan) : every // 끝맺지 못한 발송 1번까지는 없던 일로 보고 바로 다시 보낸다(N6)
    if (mine.some((s) => COUNTED.has(s.status))) continue // 이미 요청이 나감
    if (covered.has(e.key)) continue // 같은 id 24시간 1번
    if (!mine.length) {
      // 보험은 창의 몫을 가로채지 않는다 — 루프가 살아 있으면 「15분 넘은 사건 · 보험이 만든 사건 · 끝맺지 못한 발송이 있는 사건」만 맡는다
      if (takeAll || e.by === 'insurance' || every.length || nowMs - Date.parse(e.at) > UNACKED_MIN * 60000) fresh.push(e)
      continue
    }
    const last = mine.at(-1)
    if (!UNDELIVERED.has(last.status)) continue
    const retries = e.test ? mine.length - 1 : mine.filter((s) => s.mode === 'retry').length
    if (retries >= RETRY_MAX || nowMs - mine[0].at >= DEDUPE_MS) { if (!e.test) gaveUp.push(e) } // 시험 경보는 포기 목록에 안 올린다(다음 주에 다시)
    else if (nowMs - last.at >= RETRY_GAP_MS) (e.test ? testRetry : retry).push(e)
  }
  const real = fresh.filter((e) => !e.test); const tests = fresh.filter((e) => e.test)
  let pick = null; let capped = []
  if (real.length) {
    const used = sends.filter((s) => COUNTED.has(s.status) && s.at >= since && !s.test)
    if (used.filter((s) => s.mode === 'single').length < DAILY_CAP) pick = { mode: 'single', events: [real[0]] }
    else if (!used.some((s) => s.mode === 'bundle')) pick = { mode: 'bundle', events: real }
    else capped = real // 상한 + 묶음까지 씀 → 자리가 날 때까지 기다린다(다음 보고에 실림)
  }
  if (!pick && tests.length) pick = { mode: 'test', events: [tests[0]] }
  if (!pick && actor.role === 'insurance' && retry.length) pick = { mode: 'retry', events: retry }
  if (!pick && actor.role === 'insurance' && testRetry.length) pick = { mode: 'test', events: [testRetry[0]] } // 시험 경보 재시도는 실제 경보와 섞지 않는다
  return { pick, capped, gaveUp }
}
function composeText(pick) {
  const first = textOf(pick.events[0]); const n = pick.events.length
  if (pick.mode === 'single' || pick.mode === 'test') return first
  const cut = (s, m) => Array.from(s).slice(0, m).join('')
  if (pick.mode === 'bundle') return cut(`[총괄] 경보 상한(하루 ${DAILY_CAP}건) 초과 — 추가 ${n}건 묶음 · 첫 건: ${first.replace(/^\[총괄\] /, '')}`, 240)
  return cut(`[총괄·재전송 ${n}건] 전달 확인이 안 된 경보 — ${first.replace(/^\[총괄\] /, '')}${n > 1 ? ` 외 ${n - 1}건` : ''}`, 240)
}

// ── 발송 덩어리(N6) ──────────────────────────────────────────────────────────
/**
 * alerts.lock 아래: 고아 발송 확정 → 중복·상한 확인 → `requested` 기록 → 보낼 문장.
 * action 'send' 이면 잠금을 쥔 채 돌아간다(창이 푸시 도구를 부르는 동안 · 2분 만료) — send-finish 가 놓는다.
 * 창이 그 사이 멈추면 2분 뒤 다음 발송자가 잠금을 회수하고, 끝맺지 못한 발송을 unknown 으로 확정한 뒤 다시 보낸다.
 */
export function sendBegin(ctx, actor) {
  if (!isOwner(ctx, actor)) return NOT_OWNER(ctx)
  const me = label(actor)
  const sendId = `s-${iso(ctx.now()).replace(/[-:.TZ]/g, '').slice(0, 14)}-${rand()}`
  const lock = acquire(ctx, 'alerts.lock', { ttlMs: LOCK_TTL_MS, holder: me, extra: { sendId }, mine: (cur) => actor.role === 'owner' && cur.holder === me }) // 같은 창이 send-finish 를 빼먹고 다시 부르면 자기 잠금을 회수
  if (!lock) { const cur = readState(ctx, 'alerts.lock'); return { exit: EXIT.BUSY, ok: false, action: 'busy', why: '다른 발송이 진행 중 — 30초 뒤 다시(2분 넘으면 회수됨)', expiresAt: cur?.expiresAt ?? null } }
  let keep = false
  try {
    if (!isOwner(ctx, actor)) return NOT_OWNER(ctx) // 잠금 안에서 한 번 더(N5)
    for (const s of replaySends(readLog(ctx))) if (s.pending) appendLog(ctx, { type: 'send', sendId: s.sendId, status: 'unknown', note: 'no-finish', actor: me }) // 끝맺지 못한 발송 = unknown
    const sends = replaySends(readLog(ctx))
    const { pick, capped, gaveUp } = choose(ctx, actor, sends)
    const log = readLog(ctx)
    const cappedToday = new Set(log.filter((l) => l.type === 'capped' && Date.parse(l.at) >= ctx.now() - DEDUPE_MS).flatMap((l) => l.events ?? []))
    const newCapped = capped.filter((e) => !cappedToday.has(e.id)).map((e) => e.id)
    if (newCapped.length) appendLog(ctx, { type: 'capped', events: newCapped, actor: me })
    const everGaveUp = new Set(log.filter((l) => l.type === 'gave-up').flatMap((l) => l.events ?? []))
    const newGaveUp = gaveUp.filter((e) => !everGaveUp.has(e.id)).map((e) => e.id)
    if (newGaveUp.length) appendLog(ctx, { type: 'gave-up', events: newGaveUp, actor: me })
    if (!pick) return { exit: EXIT.OK, ok: true, action: 'none', capped: capped.map((e) => e.id), gaveUp: gaveUp.map((e) => e.id) }
    const ids = pick.events.map((e) => e.id)
    appendLog(ctx, { type: 'send', sendId, status: 'requested', pending: true, mode: pick.mode, ...(pick.mode === 'test' ? { test: true } : {}), events: ids, keys: [...new Set(pick.events.map((e) => e.key))], actor: me })
    keep = true
    return { exit: EXIT.OK, ok: true, action: 'send', sendId, mode: pick.mode, events: ids, text: composeText(pick), lockExpiresAt: iso(ctx.now() + LOCK_TTL_MS) }
  } finally { if (!keep) release(ctx, 'alerts.lock', lock.token) }
}

/** 발송 결과 확정(잠금 밖에서도 된다 — 늦은 확정·👤 수신 확인). received 는 👤 이 받았다고 답했을 때만(humanConfirmed). */
export function sendFinish(ctx, actor, sendId, status, { humanConfirmed = false } = {}) {
  if (!STATUSES.includes(status)) fail(EXIT.USAGE, `결과는 ${STATUSES.join(' / ')} 중 하나`)
  if (status === 'received' && !humanConfirmed) fail(EXIT.USAGE, 'received 는 👤 이 「받음」이라고 답했을 때만 — --human-confirmed 를 붙인다(푸시 도구가 요청 성공이라고만 하면 requested)')
  if (status === 'received' && actor.role !== 'owner') fail(EXIT.USAGE, 'received 는 총괄 보고 창(--owner)만 기록한다 — 보험은 👤 답을 받을 수 없다')
  if (!isOwner(ctx, actor)) return NOT_OWNER(ctx)
  const s = replaySends(readLog(ctx)).find((x) => x.sendId === sendId)
  if (!s) fail(EXIT.USAGE, '모르는 sendId')
  if (s.status === 'received') return { exit: EXIT.OK, ok: true, sendId, status: 'received', unchanged: true }
  // received 줄의 at = 보낸 시각(경보 경로가 실제로 통한 시각) · 확인한 시각은 confirmedAt
  appendLog(ctx, { ...(status === 'received' ? { at: iso(s.at), confirmedAt: iso(ctx.now()) } : {}), type: 'send', sendId, status, mode: s.mode, ...(s.test ? { test: true } : {}), actor: label(actor) })
  const lock = readState(ctx, 'alerts.lock')
  if (lock?.sendId === sendId) release(ctx, 'alerts.lock', lock.token)
  return { exit: EXIT.OK, ok: true, sendId, status }
}

// ── 집계(불변식 8 — received 만) ──────────────────────────────────────────────
/** 경보 경로 마지막 received = 👤 이 받았다고 확인한 발송 중 가장 늦게 보낸 것(시험 경보 포함 · test 칸으로 구분). 없으면 null. */
export function lastReceived(ctx) {
  const got = sendsNow(ctx).filter((s) => s.status === 'received')
  if (!got.length) return null
  const s = got.reduce((a, b) => (b.at > a.at ? b : a))
  return { at: iso(s.at), sendId: s.sendId, test: s.test, ageMin: Math.round((ctx.now() - s.at) / 60000) }
}
/** 발송 집계 — 실제 경보(real)와 시험(test)을 따로 센다. pushes = requested + received. */
export function alertStats(ctx, { sinceMs = ctx.now() - DEDUPE_MS } = {}) {
  const blank = () => ({ pushes: 0, requested: 0, received: 0, unknown: 0, undeliverable: 0, 'skipped-active': 0 })
  const out = { since: iso(sinceMs), real: blank(), test: blank() }
  for (const s of sendsNow(ctx)) {
    if (s.at < sinceMs) continue
    const b = s.test ? out.test : out.real
    b[s.status]++
    if (COUNTED.has(s.status)) b.pushes++
  }
  return out
}

// ── 시험 경보 · 보험 · 요약 ───────────────────────────────────────────────────
/** 시험 경보 사건(하루 1개 · 시험 표시 · 상한·실제 집계에 안 섞임). */
export function testAlert(ctx, actor) {
  if (!isOwner(ctx, actor)) return NOT_OWNER(ctx)
  const day = localDay(ctx.now())
  const id = makeEvent(ctx, actor, { kind: 'test', alertId: `test:${day}`, disc: day, test: true })
  return { exit: EXIT.OK, ok: true, created: !!id, event: id }
}

/**
 * 보험 예약의 첫 명령. 직접 검사 조건 = 주 1회 모드(매번) · 루프 심박 낡음 · ack 없는 사건 15분 초과.
 * 월요일이면 시험 경보 사건을 만든다(하루 1개). action 'none' 이면 보험은 도구를 더 부르지 않고 한 줄로 끝낸다.
 */
export function insurance(ctx) {
  const nowMs = ctx.now(); const mode = readMode(ctx); const loop = readLoop(ctx)
  const hb = Date.parse(loop?.heartbeatAt)
  const hbAgeMin = Number.isFinite(hb) ? Math.round((nowMs - hb) / 600) / 100 : null
  const unacked = listEvents(ctx).filter((e) => !e.broken && e.notify && !e.ack && nowMs - Date.parse(e.at) > UNACKED_MIN * 60000).map((e) => e.id)
  const reasons = []
  if (mode.alert === 'direct') reasons.push('weekly-mode')
  else if (hbAgeMin === null || hbAgeMin > LOOP_STALE_MIN) reasons.push('loop-stale')
  if (unacked.length) reasons.push('unacked')
  let checked = null
  if (reasons.length) {
    checked = check(ctx, INSURANCE)
    if (reasons.includes('loop-stale')) makeEvent(ctx, INSURANCE, { kind: 'loop-anomaly', alertId: 'orch:loop-dead', disc: localDay(nowMs), notify: false, quote: { detail: hbAgeMin === null ? '루프 기록 없음' : `루프 심박 ${Math.round(hbAgeMin)}분째 없음` } })
  }
  if (new Date(nowMs).getDay() === 1) testAlert(ctx, INSURANCE)
  const { pick, capped, gaveUp } = choose(ctx, INSURANCE, sendsNow(ctx))
  const active = checked?.projects ? Object.values(checked.projects).reduce((n, p) => n + p.active, 0) : null
  return {
    exit: EXIT.OK, ok: true, action: pick ? 'send' : 'none', direct: reasons.length > 0, reasons, mode,
    loop: loop ? { gen: loop.gen, hbAgeMin } : null, unackedOver15: unacked, checked: checked?.projects ?? null, configError: !!checked?.configError,
    needsHumanActive: active, capped: capped.map((e) => e.id), gaveUp: gaveUp.map((e) => e.id),
  }
}

/** 사건 목록(창이 깨어났을 때 읽는다). 기본 = 안 끝난 것(ack 없음 또는 아직 요청이 안 나감). 글은 자료다. */
export function events(ctx, { all = false } = {}) {
  const sends = sendsNow(ctx)
  const sent = new Set(sends.filter((s) => COUNTED.has(s.status)).flatMap((s) => s.events))
  const list = listEvents(ctx).map((e) => (e.broken ? e : { id: e.id, kind: e.kind, project: e.project, at: e.at, notify: e.notify, test: e.test, acked: !!e.ack, sent: sent.has(e.id), text: textOf(e) }))
  return { exit: EXIT.OK, ok: true, events: all ? list : list.filter((e) => e.broken || !e.acked || (e.notify && !e.sent)) }
}

/** 보고 창용 요약(읽기만) — 루프 상태 · 미처리 사건 · 미전송 · 수신 확인 대기 · 마지막 received · 집계. */
export function status(ctx) {
  const nowMs = ctx.now(); const loop = readLoop(ctx); const sends = sendsNow(ctx)
  const hb = Date.parse(loop?.heartbeatAt)
  const hbAgeMin = Number.isFinite(hb) ? Math.round((nowMs - hb) / 600) / 100 : null
  const evs = listEvents(ctx)
  const sentIds = new Set(sends.filter((s) => COUNTED.has(s.status)).flatMap((s) => s.events))
  const brief = (s) => ({ sendId: s.sendId, at: iso(s.at), status: s.status, mode: s.mode, test: s.test, events: s.events })
  const today = new Date(nowMs); today.setHours(0, 0, 0, 0)
  return {
    exit: EXIT.OK, ok: true, dir: ctx.dir, mode: readMode(ctx),
    loop: loop ? { gen: loop.gen, owner: loop.owner, startedAt: loop.startedAt, hbAgeMin, stale: hbAgeMin === null || hbAgeMin > LOOP_STALE_MIN, running: !!readState(ctx, 'loop.run') } : null,
    unacked: evs.filter((e) => !e.broken && !e.ack).map((e) => e.id),
    unsent: evs.filter((e) => !e.broken && e.notify && !sentIds.has(e.id)).map((e) => ({ id: e.id, kind: e.kind, project: e.project, at: e.at, test: e.test, text: textOf(e) })),
    brokenEvents: evs.filter((e) => e.broken).map((e) => e.id),
    undelivered: sends.filter((s) => UNDELIVERED.has(s.status) && s.at >= nowMs - 2 * DEDUPE_MS).map(brief), // 다음 보고 맨 위에 싣는다(skipped-active 포함)
    awaitingConfirm: sends.filter((s) => s.status === 'requested' && !s.pending && s.at >= nowMs - 2 * DEDUPE_MS).map(brief), // 👤 이 「받음」이라 하면 send-finish <sendId> received --human-confirmed
    lastReceived: lastReceived(ctx),
    stats24h: alertStats(ctx), statsToday: alertStats(ctx, { sinceMs: today.getTime() }),
  }
}

// ── 명령줄 ────────────────────────────────────────────────────────────────────
export function main(argv, env = process.env) {
  const flags = {}; const pos = []
  const VALUE = new Set(['--dir', '--config', '--owner', '--gen', '--token', '--now'])
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (VALUE.has(a)) { if (argv[i + 1] === undefined) fail(EXIT.USAGE, `${a} 값이 없음`); flags[a.slice(2)] = argv[++i] } else if (/^--[a-z-]+$/.test(a)) flags[a.slice(2)] = true
    else pos.push(a)
  }
  const [cmd, ...rest] = pos
  const ctx = openContext({ dir: flags.dir, configPath: flags.config ? resolve(flags.config) : undefined, now: flags.now, env })
  const actor = () => parseActor({ owner: flags.owner, gen: flags.gen, insurance: flags.insurance })
  switch (cmd) {
    case 'takeover': return takeover(ctx, flags.owner)
    case 'loop-start': return loopStart(ctx, actor())
    case 'tick': return tick(ctx, actor(), flags.token)
    case 'loop-stop': return loopStop(ctx, actor(), flags.token)
    case 'check': return check(ctx, actor())
    case 'events': return events(ctx, { all: !!flags.all })
    case 'send-begin': return sendBegin(ctx, actor())
    case 'send-finish': return sendFinish(ctx, actor(), rest[0], rest[1], { humanConfirmed: !!flags['human-confirmed'] })
    case 'ack': if (!flags.all && !rest.length) fail(EXIT.USAGE, 'ack <사건id>... 또는 ack --all'); return ack(ctx, actor(), flags.all ? 'all' : rest)
    case 'insurance': return insurance(ctx)
    case 'test-alert': return testAlert(ctx, actor())
    case 'status': return status(ctx)
    default: fail(EXIT.USAGE, '명령: takeover · loop-start · tick · loop-stop · check · events · send-begin · send-finish · ack · insurance · test-alert · status')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let out
  try { out = main(process.argv.slice(2)) } catch (e) {
    out = e instanceof AlertError ? { exit: e.exit, ok: false, why: e.message } : { exit: 1, ok: false, why: `내부 오류: ${oneLine(e?.message, 200)}` }
  }
  process.stdout.write(`${JSON.stringify(out)}\n`)
  process.exitCode = out.exit ?? 0
}
