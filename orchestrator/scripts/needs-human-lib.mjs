/**
 * needs-human-lib.mjs — 러너 감시자가 남기는 `<상태 폴더>/needs-human.json` 읽기 계약 + 검사기 (총괄 O1 · 2026-12-20)
 *
 * LLM 0 · 외부 의존성 0 · Node 20 이상 · **읽기 전용**(파일을 만들거나 고치지 않는다 · 쓰는 쪽 = 감시자 watchdog.mjs 단독).
 * 계약 원문 = batch-24-multiAG/ops/README.md 「사람 필요 표시 파일 계약」 · 계획 = docs/briefs/orchestrator-2026-12-20/PLAN.md 5절 O1.
 *
 * 불변식 7(읽은 글은 자료): evidence·ask 등 파일 안의 글은 문자열 그대로 돌려줄 뿐 어떤 실행·쓰기·권한 판단으로도 잇지 않는다.
 * 이 모듈은 child_process·eval·쓰기 함수를 쓰지 않는다(시험이 소스를 검사한다).
 *
 * ── 공개 함수 ─────────────────────────────────────────────────────────────
 * readNeedsHuman(path, { now?, prev?, project? }) → 결과
 *   now     : 기준 시각(Date | ms | ISO · 기본 지금) — 시각으로 못 바꾸면 TypeError(호출 쪽 잘못)
 *   prev    : 지난 회차에 저장해 둔 snapshotNeedsHuman(결과) 값(또는 결과 자체) — 없으면 첫 관측
 *   project : 주면 모든 항목의 project 가 이 값이어야 한다(경로 짝 검증)
 * snapshotNeedsHuman(결과) → 비교 기준 { path, writtenAt, items:[{id,severity}], seenFile }
 *   = **마지막으로 믿을 만했던 관측**(형식 정상 ∧ writtenAt 이 기준보다 새것). 읽기 오류·시각 역행 회차는 기준을 바꾸지 않고
 *   이전 기준을 그대로 넘긴다 → 매 회차 이 값을 저장해 다음 회차 prev 로 주면 된다(글 칸은 담지 않음).
 *
 * 결과 모양:
 *   status    : 'not-installed'(파일 없음) | 'empty'(정상 빈 목록) | 'active'(활성 장애 1건 이상)
 *               | 'resolved'(기준보다 새 파일이고 기준 항목이 모두 사라짐) | 'read-error'(깨진 JSON·형식 위반·읽기 실패·시각 역행 등)
 *   stale     : writtenAt 이 now 보다 STALE_MIN(90)분 넘게 오래됨 = 생산자 심박 멈춤(「경보 경로 고장」) — status 와 별개로 본다
 *   ageMin    : now - writtenAt (분 · 모르면 null)
 *   writtenAt · schema · producer · version : 파일 머리(형식이 맞을 때만 · 아니면 null — writtenAt 은 그 칸만 맞으면 채움)
 *   items     : 검증을 통과한 항목 사본 [{id,project,at,kind,since,severity,evidence,ask}] (read-error 여도 통과한 것은 담는다)
 *   newItems  : 기준에 없던 id 목록(read-error 회차에서 본 항목은 기준에 안 들어가므로 다음 정상 회차에 다시 새 항목으로 나온다 —
 *               같은 id 재알림 막기는 경보 쪽 상한(같은 id 24시간 1번)이 한다)
 *   worsened  : [{id, from, to}] 같은 id 의 severity 상승 · ongoing : 기준에도 있던 id 목록
 *   resolved  : [{id, severity}] 사라진 기준 항목 — 형식 정상 ∧ 기준보다 새 파일일 때만(아니면 비움)
 *   unchanged : writtenAt·항목 id 가 기준과 같음(감시자가 이번 회차를 못 씀 — 예: 설정 파일을 못 읽어 일찍 끝남) → 오래가면 stale
 *   vanished  : 전에 파일을 본 적이 있는데 지금 없음(계약상 파일은 지우지 않으므로 「해결」이 아니라 이상 신호 · 연속 회차에도 유지)
 *   baseline  : 다음 회차 비교 기준(= snapshotNeedsHuman(결과))
 *   errors    : 사람이 읽을 위반 목록(한국어) · read-error 일 때 1건 이상
 */
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

export const SCHEMA = 'needs-human/1'
export const PRODUCER = 'watchdog'
export const STALE_MIN = 90
export const MAX_BYTES = 1024 * 1024
export const FUTURE_SKEW_MIN = 10
/** 낮음 → 높음. 모르는 값은 형식 위반(조용히 묻지 않는다 · 불변식 8). */
export const SEVERITIES = ['low', 'medium', 'high', 'critical']
const ITEM_FIELDS = ['id', 'project', 'at', 'kind', 'since', 'severity', 'evidence', 'ask']
const ISO_UTC = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?Z$/

const isText = (v) => typeof v === 'string' && v.trim() !== ''
const rank = (s) => SEVERITIES.indexOf(s)
/** 글자가 아닌 값도 예외 없이 보여 준다(객체의 toString 을 부르지 않는다). */
const show = (v) => (typeof v === 'string' ? `「${v.slice(0, 60)}」` : `(${v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v})`)
/** UTC ISO 이고 날짜가 실제로 있는 날(2026-11-31 같은 보정 없음). */
function isIso(v) {
  if (typeof v !== 'string') return false
  const m = ISO_UTC.exec(v)
  if (!m) return false
  const d = new Date(Date.parse(v))
  return Number.isFinite(d.getTime()) && d.getUTCFullYear() === +m[1] && d.getUTCMonth() + 1 === +m[2] && d.getUTCDate() === +m[3]
    && d.getUTCHours() === +m[4] && d.getUTCMinutes() === +m[5] && d.getUTCSeconds() === +m[6]
}
const samePath = (a, b) => {
  const n = (p) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p))
  return typeof a === 'string' && typeof b === 'string' && n(a) === n(b)
}

/** 항목 하나 검사 → { item } 또는 { error } */
function checkItem(x, i, project) {
  const where = `items[${i}]`
  if (!x || typeof x !== 'object' || Array.isArray(x)) return { error: `${where} 가 객체가 아님` }
  for (const k of ['id', 'project', 'kind', 'evidence', 'ask']) if (!isText(x[k])) return { error: `${where}.${k} 가 비었거나 글자가 아님` }
  for (const k of ['at', 'since']) if (!isIso(x[k])) return { error: `${where}.${k} 가 UTC ISO 시각이 아님` }
  if (!SEVERITIES.includes(x.severity)) return { error: `${where}.severity ${show(x.severity)} 는 모르는 값(${SEVERITIES.join('/')})` }
  if (x.id !== `${x.project}:${x.kind}:${x.since}`) return { error: `${where}.id 가 「project:kind:since」 와 다름` }
  if (project && x.project !== project) return { error: `${where}.project ${show(x.project)} 가 기대한 프로젝트 「${project}」 와 다름(경로 짝 어긋남)` }
  const item = {}
  for (const k of ITEM_FIELDS) item[k] = x[k] // 모르는 칸은 버린다 — 글은 문자열 그대로(자료)
  return { item }
}

/** prev(스냅샷 또는 결과) → 비교 기준. 결과를 그대로 받으면 그 안의 baseline 을 쓴다. */
function baselineOf(prev) {
  const b = prev?.baseline ?? prev
  if (!b || typeof b !== 'object') return null
  const items = (Array.isArray(b.items) ? b.items : []).filter((x) => x && typeof x.id === 'string').map((x) => ({ id: x.id, severity: x.severity ?? null }))
  return { path: b.path ?? null, writtenAt: isIso(b.writtenAt) ? b.writtenAt : null, items, seenFile: !!b.seenFile }
}

export function readNeedsHuman(path, { now = Date.now(), prev = null, project = null } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.parse(now)
  if (!Number.isFinite(nowMs)) throw new TypeError(`readNeedsHuman: now 를 시각으로 바꿀 수 없음 ${show(now)}`)
  const r = {
    status: null, path, stale: false, ageMin: null, writtenAt: null, schema: null, producer: null, version: null,
    items: [], newItems: [], worsened: [], ongoing: [], resolved: [], unchanged: false, vanished: false, baseline: null, errors: [],
  }
  let base = baselineOf(prev)
  if (base && base.path && !samePath(base.path, path)) {
    r.errors.push(`prev 가 다른 파일의 관측(${base.path}) — 비교하지 않음`)
    base = null
  }
  const keep = base ?? { path, writtenAt: null, items: [], seenFile: false }
  r.baseline = { ...keep, path }
  try {
    read(r, path, nowMs, base, project)
  } catch (e) { // 마지막 방어 — 검사기가 죽어 경보가 조용히 빠지지 않게
    r.errors.push(`검사기 내부 오류: ${e?.message ?? '알 수 없음'}`)
  }
  if (r.status === 'not-installed') return r
  if (r.errors.length) { r.status = 'read-error'; r.resolved = []; r.unchanged = false; r.baseline = { ...keep, path, seenFile: true }; return r }
  if (r.items.length) r.status = 'active'
  else if (r.resolved.length) r.status = 'resolved'
  else r.status = 'empty'
  return r
}

function read(r, path, nowMs, base, project) {
  let raw
  try {
    const st = statSync(path)
    if (!st.isFile()) { r.errors.push('파일이 아님'); return }
    if (st.size > MAX_BYTES) { r.errors.push(`파일이 너무 큼(${st.size} 바이트 > ${MAX_BYTES})`); return }
    raw = readFileSync(path, 'utf8')
  } catch (e) {
    if (e?.code === 'ENOENT' && r.errors.length === 0) { r.status = 'not-installed'; r.vanished = !!base?.seenFile; return }
    r.errors.push(`읽기 실패: ${e?.code ?? ''} ${e?.message ?? ''}`.trim()); return
  }

  let doc
  try { doc = JSON.parse(raw.replace(/^\uFEFF/, '')) } catch (e) { r.errors.push(`깨진 JSON: ${e?.message ?? ''}`); return }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) { r.errors.push('최상위가 객체가 아님'); return }

  // 파일 머리
  const headErr = r.errors.length
  if (doc.schema !== SCHEMA) r.errors.push(`schema ${show(doc.schema)} ≠ 「${SCHEMA}」(모르는 판)`)
  if (doc.producer !== PRODUCER) r.errors.push(`producer ${show(doc.producer)} ≠ 「${PRODUCER}」(단독 작성자 = 감시자)`)
  if (!isText(doc.version)) r.errors.push('version 이 비었거나 글자가 아님')
  if (!isIso(doc.writtenAt)) r.errors.push('writtenAt 이 UTC ISO 시각이 아님')
  if (!Array.isArray(doc.items)) r.errors.push('items 가 배열이 아님')
  if (r.errors.length === headErr) { r.schema = doc.schema; r.producer = doc.producer; r.version = doc.version }

  // 항목
  const seen = new Set()
  if (Array.isArray(doc.items)) {
    doc.items.forEach((x, i) => {
      const c = checkItem(x, i, project)
      if (c.error) { r.errors.push(c.error); return }
      if (seen.has(c.item.id)) { r.errors.push(`items[${i}].id 「${c.item.id}」 중복`); return }
      seen.add(c.item.id)
      r.items.push(c.item)
    })
  }

  // 심박(낡음)·기준 대비 시각 — writtenAt 만 맞으면 다른 위반이 있어도 계산한다
  let newer = !base?.writtenAt
  if (isIso(doc.writtenAt)) {
    r.writtenAt = doc.writtenAt
    const age = (nowMs - Date.parse(doc.writtenAt)) / 60000
    r.ageMin = Math.round(age * 10) / 10
    if (age > STALE_MIN) r.stale = true
    if (age < -FUTURE_SKEW_MIN) r.errors.push(`writtenAt 이 지금보다 ${Math.round(-age)}분 미래(시계 어긋남 — 낡음 판정을 가릴 수 있음)`)
    if (base?.writtenAt) {
      const d = Date.parse(doc.writtenAt) - Date.parse(base.writtenAt)
      newer = d > 0
      if (d < 0) r.errors.push(`writtenAt 이 기준(${base.writtenAt})보다 과거로 감 — 옛 파일로 되돌아감(기준 유지)`)
      if (d === 0) {
        const a = [...seen].sort().join('\n'), b = base.items.map((x) => x.id).sort().join('\n')
        if (a === b) r.unchanged = true
        else r.errors.push('writtenAt 이 기준과 같은데 항목이 다름 — 기준 유지')
      }
    }
  }

  // 기준과 비교
  const pm = new Map((base?.items ?? []).map((x) => [x.id, x.severity]))
  for (const it of r.items) {
    if (!pm.has(it.id)) { r.newItems.push(it.id); continue }
    r.ongoing.push(it.id)
    const from = pm.get(it.id)
    if (rank(it.severity) > rank(from)) r.worsened.push({ id: it.id, from: from ?? null, to: it.severity })
  }
  if (r.errors.length) return
  if (base?.writtenAt && newer) for (const [id, severity] of pm) if (!seen.has(id)) r.resolved.push({ id, severity: severity ?? null })
  // 믿을 만한 관측 = 기준 갱신(새것일 때만 · 같은 시각 같은 항목이면 기준 그대로)
  if (newer) r.baseline = { path, writtenAt: r.writtenAt, items: r.items.map((x) => ({ id: x.id, severity: x.severity })), seenFile: true }
  else r.baseline = { ...r.baseline, seenFile: true }
}

/** 다음 회차 prev 로 저장할 비교 기준(글 칸은 담지 않는다). */
export function snapshotNeedsHuman(result) {
  const b = result?.baseline
  return b ? { path: b.path, writtenAt: b.writtenAt, items: b.items.map((x) => ({ ...x })), seenFile: !!b.seenFile } : null
}
