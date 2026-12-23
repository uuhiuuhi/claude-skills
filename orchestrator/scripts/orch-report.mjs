#!/usr/bin/env node
/**
 * orch-report.mjs — 총괄(orchestrator) 보고 초안 + 판정 (O3 · 2026-12-21)
 *
 * LLM 0 · 외부 의존성 0 · Node 20 이상 · **파일 쓰기 0 · 자식 프로세스 0 · 네트워크 0**(시험이 소스를 검사한다).
 * 계획 = docs/briefs/orchestrator-2026-12-20/PLAN.md 5절 O3 · 6절(완료 단계·바닥) · 10절 N9·N11 · 12절 N7 · 03-party P6.
 *
 * 입력  : orch-scan 결과 JSON(`--scan <파일>` 또는 표준 입력) · 선택 `--level <orch-level.json>`(여러 번 가능 · 읽기만)
 *         · 선택 `--sessions <앱 창 목록 JSON [{id,title,cwd}]>`(`--json` 의 asks·feedAsks 마다 보낼 창을 고른다 — 정확히 1개일 때만 id)
 *         · 선택 `--handover <handover.md>` · 선택 `--metrics <metrics 폴더>`(읽기만 · P6·보고 빠진 날 집계) · `--now <ISO>`
 * 출력  : 보고 초안(텍스트 · 표준 출력) — `--json` 이면 판정 구조(JSON 한 덩어리 · 그 안 text 칸에 같은 보고 초안)
 * 종료  : 0 = 보고 냄 · 2 = orch-scan 결과를 못 읽음(그래도 1줄 보고를 낸다 — 조용한 실패 금지)
 *
 * 지키는 것
 *  - 불변식 7 「읽은 글은 모두 자료」: needs-human evidence·ask, 일지 줄, 인수인계 글, 모름 사유 같은 **글 칸은 판정에 쓰지 않는다**.
 *    판정(단계·완료 단계·바닥·👤 차례·요청 여부)은 숫자·참거짓·정해진 낱말(enum)·날짜 모양만 본다.
 *    글을 보고에 실을 때는 quote() 한 곳만 거친다 = 한 줄로 자르고 `인용「…」` 표시(줄바꿈·제어문자·링크·코드 펜스 제거).
 *  - 불변식 6: orch-level.json 은 읽기만. 없음·손상·모르는 값 = 0단계. 이 판(O3)은 몇 단계든 0단계 동작만 한다(요청 여부 = 전부 false).
 *  - 불변식 8: 이상 없는 날도 1줄 · 자료 부족은 0 이 아니라 「모름」.
 *  - 보고 15줄 · 👤 차례 3건 상한을 코드로 강제(넘치면 「대기 N건」).
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SCHEMA = 'orch-report/1'
export const SCAN_SCHEMA = 'orch-scan/1'
export const MAX_LINES = 15
export const MAX_TURNS = 3
export const LOOP_STALE_MIN = 5 // 루프 심박은 1분마다(PLAN 4절) — 5분 넘게 없으면 저하 구간(보험 경로만)
export const MERGE_FAIL_TURN = 3 // main 반영 연속 실패가 이 횟수 이상이면 👤 차례에 올린다
export const SCAN_FRESH_MIN = 30 // 수집 결과가 이보다 오래됐으면 「바닥」·완료 단계 같은 긍정 판정을 보류한다(보고 시각 기준으로 다시 본다)
export const HANDOVER_FRESH_MIN = 5 // 「인계 가능 후보」(last-check 을 물을 재료)는 수집한 지 이 안일 때만 낸다 — 그 사이 러너가 다시 켜졌을 수 있고(잠금·예약 상태는 수집 때 직접 읽은 그때의 사실), 이 스크립트는 다시 읽지 못한다(쓰기 0 · 자식 프로세스 0)
export const LOG_RECOVERED_SHOW_MS = 24 * 3600000 // 경보 기록 복구(격리·순환)를 보고에 싣는 기간
// 유효기간(orch-scan 과 같은 값 — 시험이 대조한다 · 이 파일은 자식 프로세스를 쓰는 orch-scan 을 불러오지 않는다)
export const OBS_STALE_MS = 24 * 3600000 // 편성 관측
export const WATCHDOG_STALE_MIN = 90 // 감시자 판정·진단(예약 상태 포함)
export const NEEDS_HUMAN_STALE_MIN = 90
export const LOCK_DEAD_HB_MIN = 30
export const METRICS_SCHEMA = 'orch-metrics/1'
export const IDLE = Object.freeze({ windowH: 24, minRun: 2, lastPickedMax: 2 }) // 「할 일 없음」 경계값(한 곳 — orch-scan 도 이것을 쓴다): 최근 24시간 · 편성 0 이 2회 이상 이어짐 · 마지막 편성 2건 이하
const MAX_READ = 2 * 1024 * 1024

export const U = (why) => ({ unknown: true, why })
export const isUnknown = (v) => !!v && typeof v === 'object' && v.unknown === true
const num = (v) => typeof v === 'number' && Number.isFinite(v)
const obj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

// ── 날짜 ──────────────────────────────────────────────────────────────────────
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const pad = (n) => String(n).padStart(2, '0')
export const localDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
const hm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}` }
const ymd = (day) => day.split('-').map(Number)
const utc = (day) => { const [y, m, d] = ymd(day); return Date.UTC(y, m - 1, d) }
export const addDays = (day, n) => { const t = new Date(utc(day) + n * 86400000); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}` }
export const diffDays = (from, to) => Math.round((utc(to) - utc(from)) / 86400000)
const DOW = ['일', '월', '화', '수', '목', '금', '토']
export const dowOf = (day) => new Date(utc(day)).getUTCDay()
const md = (day) => day.slice(5)
const isoMs = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(v) && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null)
const localMs = (v) => { const t = typeof v === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v) ? new Date(v.replace(' ', 'T')).getTime() : NaN; return Number.isFinite(t) ? t : null } // 감시자 일지 시각 = 이 PC 지역 시각
const dur = (min) => (!num(min) ? '모름' : min < 90 ? `${Math.max(0, Math.round(min))}분` : min < 48 * 60 ? `${Math.round(min / 60)}시간` : `${Math.round(min / 1440)}일`)

// ── 읽은 글 다루기(불변식 7) ───────────────────────────────────────────────────
/** 글을 한 줄로: 제어문자·줄바꿈·보이지 않는 글자 제거 · 링크·코드 펜스·꺾쇠·인용 괄호 무력화 · max 글자에서 자름. */
export function oneLine(text, max = 60) {
  let s = typeof text === 'string' ? text : num(text) ? String(text) : text == null ? '' : '(글 아님)'
  s = s.normalize('NFKC').replace(/[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '') // 전각 기호(［ ＜ ｢ …)를 먼저 보통 글자로 → 아래 무력화가 똑같이 걸린다
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g, ' ')
    .replace(/!?\[([^\]]*)\]\(([^)]*)\)/g, '$1') // [글](주소) → 글
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '(링크 생략)').replace(/\bwww\.\S+/gi, '(링크 생략)')
    .replace(/[`~]/g, "'").replace(/\[/g, '〔').replace(/\]/g, '〕').replace(/</g, '‹').replace(/>/g, '›')
    .replace(/「/g, '『').replace(/」/g, '』').replace(/[*|#]/g, '')
    .replace(/\s+/g, ' ').trim()
  const cp = [...s]
  return cp.length > max ? `${cp.slice(0, max).join('').trimEnd()}…` : s
}
/** 보고에 글을 싣는 유일한 문 — 늘 `인용「…」` 로 감싼다. */
export const quote = (text, max = 60) => `인용「${oneLine(text, max) || '(빈 글)'}」`
/** 정해진 모양의 낱말만 통과(프로젝트 이름·kind 같은 짧은 식별자) — 아니면 null. */
const token = (v, re = /^[\w가-힣.:-]{1,32}$/u) => (typeof v === 'string' && re.test(v) && v !== '__proto__' ? v : null)
/** 줄 길이 상한 — 인용 한가운데서 잘리면 닫는 괄호를 다시 붙인다(인용 경계가 사라지지 않게). */
export const cut = (line, max = 150) => { const cp = [...line]; if (cp.length <= max) return line; const s = `${cp.slice(0, max - 1).join('')}…`; return s.lastIndexOf('인용「') > s.lastIndexOf('」') ? `${s}」` : s }

// ── 권한 단계(읽기만) ─────────────────────────────────────────────────────────
/** orch-level.json 글 → { state, level, gen }. 없음·손상·모르는 값 = 0단계(불변식 6). level 은 0~3 정수(숫자 타입)만 인정. */
export function parseLevel(raw) {
  if (raw === null || raw === undefined) return { state: 'missing', level: 0, gen: null }
  let doc
  try { doc = JSON.parse(String(raw).replace(/^\uFEFF/, '')) } catch { return { state: 'broken', level: 0, gen: null } }
  if (!obj(doc)) return { state: 'broken', level: 0, gen: null }
  const gen = Number.isInteger(doc.gen) && doc.gen >= 0 ? doc.gen : null
  if (!Number.isInteger(doc.level) || doc.level < 0 || doc.level > 3) return { state: 'unknown-value', level: 0, gen }
  return { state: 'ok', level: doc.level, gen }
}
export function readLevelFile(path) {
  let raw = null
  try { raw = readFileSync(path, 'utf8') } catch (e) { if (e?.code !== 'ENOENT') return { state: 'broken', level: 0, gen: null } }
  return raw !== null && raw.length > MAX_READ ? { state: 'broken', level: 0, gen: null } : parseLevel(raw)
}
/** 여러 프로젝트의 단계 기록 → 가장 낮은 값(하나라도 없음·손상이면 0). 경로를 안 주면 0단계 · 프로젝트 수(expected)와 기록 수가 다르면(빠뜨림) 0단계. */
export function effectiveLevel(levels, expected = null) {
  const list = Array.isArray(levels) ? levels : []
  const short = Number.isInteger(expected) && list.length !== expected
  const eff = list.length && !short ? Math.min(...list.map((l) => (l?.state === 'ok' && Number.isInteger(l.level) ? l.level : 0))) : 0
  const count = (s) => list.filter((l) => l?.state === s).length
  return { effective: eff, files: list.length, expected: Number.isInteger(expected) ? expected : null, ok: count('ok'), missing: count('missing'), broken: count('broken') + count('unknown-value'), gens: list.map((l) => l?.gen ?? null) }
}

// ── 인수인계 파일(자료) ───────────────────────────────────────────────────────
/** orch-record 가 쓴 handover.md 를 읽는다. 숫자 칸은 숫자 모양일 때만, 글 칸은 글 그대로(보고에 실을 땐 quote). */
export function parseHandover(text) {
  const r = { date: null, conclusion: null, userTurns: null, realStopPushes: null, testPushes: null, decisionsWaiting: null, remaining: [] }
  if (typeof text !== 'string') return r
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  const first = (re) => { for (const l of lines) { const m = re.exec(l); if (m) return m } return null }
  const n = (s) => (s !== undefined && /^\d{1,4}$/.test(s) ? Number(s) : null)
  r.date = first(/^- 날짜: (\d{4}-\d{2}-\d{2})\s*$/)?.[1] ?? null
  r.conclusion = first(/^- 결론: (.+)$/)?.[1] ?? null
  r.userTurns = n(first(/^- 👤 말 건 횟수: (\d{1,4})\s*$/)?.[1])
  const push = first(/^- 실제 정지 푸시: (\d{1,4}|모름) · 시험 푸시: (\d{1,4}|모름)\s*$/)
  r.realStopPushes = n(push?.[1]); r.testPushes = n(push?.[2])
  r.decisionsWaiting = n(first(/^- 결정 대기: (\d{1,4})\s*$/)?.[1])
  const at = lines.findIndex((l) => /^- 남은 일:\s*$/.test(l))
  if (at >= 0) for (let i = at + 1; i < lines.length && r.remaining.length < 20; i++) { const m = /^ {2}- (.+)$/.exec(lines[i]); if (!m) break; r.remaining.push(m[1]) }
  return r
}

// ── 날짜별 기록(metrics · 읽기만) ─────────────────────────────────────────────
/** metrics 폴더에서 최근 back 일의 P6 재료만 읽는다. 못 읽은 날은 빠진 것으로 둔다(0 으로 채우지 않음).
 *  날짜별 기록으로 인정 = orch-record 가 쓴 모양(schema·day 가 파일 이름과 맞음)뿐 — 운영 시작일(firstDay)도 그런 파일 중 가장 이른 날(이름만 있는 깨진 파일은 안 셈). */
export function loadMetrics(dir, today, back = 14) {
  let names
  try { names = readdirSync(dir) } catch { return { given: true, readable: false, firstDay: null, days: [], records: [], sends: [] } }
  let sends = []
  if (names.includes(SENDS_FILE)) { try { sends = parseSends(readFileSync(join(dir, SENDS_FILE), 'utf8')) } catch { sends = null } }
  const days = names.map((n) => /^(\d{4}-\d{2}-\d{2})\.json$/.exec(n)?.[1]).filter(Boolean).sort()
  const cnt = (v) => (Number.isInteger(v) && v >= 0 ? v : null)
  const readDay = (day) => {
    try {
      const raw = readFileSync(join(dir, `${day}.json`), 'utf8')
      if (raw.length > MAX_READ) return null
      const doc = JSON.parse(raw.replace(/^\uFEFF/, ''))
      return obj(doc) && doc.schema === METRICS_SCHEMA && doc.day === day && obj(doc.p6) ? { ...doc.p6, signal: obj(doc.returnSignal) && doc.returnSignal.signal === true } : null
    } catch { return null } // 그날 기록 못 읽음 = 빠진 날
  }
  const records = []
  // returnSignal = 주 1회 모드의 보험 집계가 그날 남긴 「매일 복귀 신호」(있을 때만 칸이 생긴다 — 월요일에 주간 합계가 새로 시작해도 지난주 신호가 보고에서 사라지지 않게 · O5 2차)
  for (const day of days.filter((d) => d >= addDays(today, -back) && d <= today)) { const p6 = readDay(day); if (p6) records.push({ day, userTurns: cnt(p6.userTurns), realStopPushes: cnt(p6.realStopPushes), testPushes: cnt(p6.testPushes), decisionsWaiting: cnt(p6.decisionsWaiting), ...(p6.signal ? { returnSignal: true } : {}) }) }
  const firstDay = days.filter((d) => d <= today).find((d) => (records.some((r) => r.day === d) ? true : readDay(d) !== null)) ?? null
  return { given: true, readable: true, firstDay, days, records, sends }
}

// ── 발송 장부(metrics/sends.json · 쓰는 곳 = orch-record) ───────────────────────────
/**
 * 보낸 것·보내려던 것 한 줄씩: { key, day, at, tries, result, seen? } — (key, day) 마다 하나.
 *   key = push(휴대폰 1줄) · ask:<id>(러너 창 질문) · feed:<id>(러너일감 창 부탁) · human:<id>(👤 차례에 실제로 나온 사람 몫 질문)
 *   result = claimed(발송권만 잡음 — 결과를 아직 모름) · sent(보냄) · failed(전달 안 됨이 분명함) · seen = 결과 모름·못 보냄을 보고에 한 번 실었음.
 */
export const SENDS_FILE = 'sends.json'
export const SENDS_SCHEMA = 'orch-sends/1'
export const SEND_TRIES = 3 // 하루에 처음 1번 + 다시 2번
export const CLAIM_HOLD_MS = 3600000 // 자정 직전에 잡은 발송권이 이 안에서 결과를 모르면 새 날짜로도 내주지 않는다(자정 뒤에 보내는 중일 수 있다)
/** 장부 글 → 줄 목록 · 깨졌거나 모양이 다르면 null(= 이미 보냈는지 모름). */
export function parseSends(raw) {
  let doc
  try { doc = JSON.parse(String(raw).replace(/^\uFEFF/, '')) } catch { return null }
  const ok = (x) => obj(x) && typeof x.key === 'string' && /^(push|(ask|feed|human):.+)$/.test(x.key) && DAY_RE.test(x.day ?? '') && isoMs(x.at) !== null && Number.isInteger(x.tries) && x.tries >= 1 && ['claimed', 'sent', 'failed'].includes(x.result)
  return obj(doc) && doc.schema === SENDS_SCHEMA && Array.isArray(doc.items) && doc.items.every(ok) ? doc.items : null
}
/** 지금 이 KEY 를 보내면 안 되는가 — 보고기(다시 내지 않기)와 기록기(발송권 내주기)가 같은 규칙 하나를 쓴다. 못 간 것(failed)만 상한까지 다시 보낼 수 있다. */
export function sendBlocked(sends, key, today, nowMs) {
  return sends.some((x) => x.key === key && (x.day === today ? x.result !== 'failed' || x.tries >= SEND_TRIES : x.day === addDays(today, -1) && x.result === 'claimed' && nowMs - isoMs(x.at) < CLAIM_HOLD_MS))
}
/** 보고 맨 위에 한 번은 실을 줄: 결과를 모르는 발송 · 끝내 못 보낸 것(오늘 다시 보낼 수 있는 실패는 아직 아니다). shows = 그 줄에 실제로 실은 항목(다음에 seen 으로 적을 것). */
function sendRows(sends, today, nameOf) {
  if (sends === null) return [{ kind: 'send-log', text: `⚠ 발송 기록(metrics/${SENDS_FILE})을 못 읽음 — 이미 보냈는지 몰라 질문·부탁·알림을 보내지 않는다 · 👤 확인` }]
  const open = sends.filter((x) => !x.seen && x.result !== 'sent' && !(x.result === 'failed' && x.day === today && x.tries < SEND_TRIES))
  const what = (x) => `${x.key === 'push' ? '휴대폰 알림' : `${nameOf(x.key.slice(x.key.indexOf(':') + 1))} ${x.key.startsWith('ask:') ? '러너 창 질문' : '러너일감 창 부탁'}`}(${md(localDay(isoMs(x.at)))} ${hm(isoMs(x.at))}${x.result === 'failed' ? ` · ${x.tries}번 실패` : ''})`
  const row = (kind, head, list) => (list.length ? { kind, text: cut(`⚠ ${head}: ${list.slice(0, 3).map(what).join(' · ')}${list.length > 3 ? ` 외 ${list.length - 3}건(다음 보고에)` : ''}`, 200), shows: list.slice(0, 3).map(({ key, day, at }) => ({ key, day, at })) } : null)
  return [row('send-unsure', '보냈는지 확인 안 됨', open.filter((x) => x.result === 'claimed')), row('send-failed', '못 보냄', open.filter((x) => x.result === 'failed'))].filter(Boolean)
}

/**
 * 날짜별 기록의 푸시 칸을 **경보 기록에서 날짜별로 다시 센 값**(alert-lib pushesByDay)으로 바꾼다(O5 2차 — 아침 보고 때 적힌 수에는 그 뒤에 나간 푸시가 빠진다).
 * byDay = { 'YYYY-MM-DD': { real, test } | null }. 그 표에 있는 날은 표의 값이 이긴다 — **null(경보 기록이 그 날을 덮지 못함)이면 그날 푸시 수는 모름**(적혀 있던 수로 채우지 않는다).
 * 표에는 있는데 기록이 없는 날은 푸시 칸만 든 줄을 보탠다(나머지 칸은 모름 그대로). byDay 가 없으면(옛 수집 결과·경보 길 모름) records 그대로.
 */
export function overlayPushes(records, byDay) {
  const list = Array.isArray(records) ? records : []
  if (!obj(byDay)) return list
  const cnt = (v) => (Number.isInteger(v) && v >= 0 ? v : null)
  const days = Object.keys(byDay).filter((d) => DAY_RE.test(d))
  const push = (d) => ({ realStopPushes: cnt(byDay[d]?.real), testPushes: cnt(byDay[d]?.test) })
  const have = new Set(list.map((r) => r?.day))
  return [...list.map((r) => (r && days.includes(r.day) ? { ...r, ...push(r.day) } : r)), ...days.filter((d) => !have.has(d)).map((d) => ({ day: d, userTurns: null, decisionsWaiting: null, ...push(d) }))]
}

// ── P6 집계(03-party P6 · DECISIONS D6) ───────────────────────────────────────
/**
 * records: [{ day, userTurns, realStopPushes, testPushes, decisionsWaiting }] (모르는 칸 = null)
 * 전환(매일 → 주 1회) = 어제까지 7일 연속: 말 건 날 ≤1 ∧ 실제 정지 푸시 ≤1(시험 푸시 제외) ∧ 결정 대기 0 · 0단계 운영 14일 뒤부터.
 * 복귀(주 1회 → 매일) 신호 = 이번 주(월요일~오늘) 실제 정지 푸시 ≥2 또는 지금 결정 대기 ≥3.
 * 모르는 날이 끼면 「모름」(이미 아닌 것이 확실하면 false). 총괄은 **제안만** — mode.json 은 👤 몫.
 */
export function p6Tally(records, { today, decisionsNow = null, firstDay = null } = {}) {
  const by = new Map((Array.isArray(records) ? records : []).filter((r) => r && DAY_RE.test(r.day ?? '')).map((r) => [r.day, r]))
  const win = Array.from({ length: 7 }, (_, i) => addDays(today, i - 7)) // 오늘-7 … 어제
  const cell = (day, k) => { const v = by.get(day)?.[k]; return Number.isInteger(v) && v >= 0 ? v : null }
  let talkedDays = 0; let realStopPushes = 0; let testPushes = 0; let decisionZeroDays = 0; let decisionBusyDays = 0; const missing = new Set(); const pushUnknownDays = []
  for (const d of win) {
    const t = cell(d, 'userTurns'); const p = cell(d, 'realStopPushes'); const w = cell(d, 'decisionsWaiting')
    if (t === null || p === null || w === null) missing.add(d)
    if (p === null) pushUnknownDays.push(d)
    if (t !== null && t >= 1) talkedDays++
    if (p !== null) realStopPushes += p
    testPushes += cell(d, 'testPushes') ?? 0
    if (w === 0) decisionZeroDays++; else if (w !== null) decisionBusyDays++
  }
  const operatedDays = firstDay && DAY_RE.test(firstDay) ? diffDays(firstDay, today) : null
  const no = []
  if (talkedDays >= 2) no.push(`말 건 날 ${talkedDays}일`)
  if (realStopPushes >= 2) no.push(`실제 정지 푸시 ${realStopPushes}건`)
  if (decisionBusyDays > 0) no.push(`결정 대기 있던 날 ${decisionBusyDays}일`)
  if (operatedDays !== null && operatedDays < 14) no.push(`운영 ${operatedDays}일째(14일 뒤부터 판단)`)
  const unknown = []
  if (missing.size) unknown.push(`기록 ${7 - missing.size}/7일`)
  if (operatedDays === null) unknown.push('운영 시작일 모름')
  const weeklyEligible = no.length ? false : unknown.length ? U(unknown.join(' · ')) : true
  // 복귀 신호
  const monday = addDays(today, -((dowOf(today) + 6) % 7))
  let weekPushes = 0; let weekMissing = 0
  for (let d = monday; d <= today; d = addDays(d, 1)) { const p = cell(d, 'realStopPushes'); if (p === null) weekMissing++; else weekPushes += p } // 오늘 푸시를 모르면 그것도 모름(0 으로 안 셈)
  const dn = Number.isInteger(decisionsNow) && decisionsNow >= 0 ? decisionsNow : null
  const returnSignal = weekPushes >= 2 || (dn !== null && dn >= 3) ? true : weekMissing > 0 || dn === null ? U('이번 주 기록 일부 없음') : false
  // 지난주(지난 월요일~어제·이번 주 월요일 전)에 보험 집계가 남긴 복귀 신호 — 월요일에 주간 합계가 0 에서 다시 시작해도 사라지지 않는다(가장 늦은 날)
  const lastWeekSignal = [...by.values()].filter((r) => r.returnSignal === true && r.day < monday && r.day >= addDays(monday, -7)).map((r) => r.day).sort().at(-1) ?? null
  return {
    window: { from: win[0], to: win[6] }, talkedDays, realStopPushes, testPushes, decisionZeroDays, missingDays: [...missing], pushUnknownDays, operatedDays,
    weeklyEligible, notEligibleWhy: no, returnSignal, weekPushes, decisionsNow: dn, lastWeekSignal,
  }
}

// ── 바닥·완료 단계(PLAN 6절 · 10절 N11 · 12절 N7) ──────────────────────────────
const clsCount = (cls, k) => (obj(cls) && num(cls[k]) ? cls[k] : 0)
const clsOnly = (cls, allowed) => obj(cls) && Object.entries(cls).every(([k, v]) => allowed.includes(k) || !(num(v) ? v > 0 : true))
/** 일감 바닥 = 최근 유효 관측 2라운드 연속 picked 0 ∧ 선행 대기(cls 1)·일일 상한(other)·체인 보류(cls 생략)가 없음. 사람 결정 없어 바닥 = 바닥 ∧ cls 3 ≥ 1. */
export function floorState(planner) {
  const unk = (why) => ({ floor: U(why), humanFloor: U(why) })
  if (!obj(planner) || isUnknown(planner) || planner.status !== 'ok') return unk('편성 관측 모름')
  if (planner.last?.stale24h !== false) return unk('최신 편성 기록이 24시간 넘게 낡음')
  if (!num(planner.damaged?.sinceRecent2)) return unk('편성 기록 손상 여부 모름')
  if (planner.damaged.sinceRecent2 > 0) return unk(`최근 2라운드 구간에 판독 불가 편성 기록 ${planner.damaged.sinceRecent2}줄`)
  const two = (Array.isArray(planner.recent) ? planner.recent : []).slice(-2)
  if (two.length < 2) return unk('유효 관측 2라운드 미만')
  if (!two.every((o) => obj(o) && num(o.picked) && obj(o.cls))) return unk('관측 칸 모름')
  const floor = two.every((o) => o.picked === 0 && clsOnly(o.cls, ['2', '3', 'scope']))
  return { floor, humanFloor: floor && clsCount(two[1].cls, '3') >= 1 }
}

const DONE_STATUS = new Set(['done', 'cancelled', 'canceled'])
export const STAGE_LABEL = { 'in-progress': '진행 중', unknown: '판정 불가', exhausted: '자동 편성 소진', 'human-wait': '사람 몫 대기', 'entry-ok': '입장 조건 4/4', 'handover-candidate': '인계 가능 후보 — 다시 수집해 확인', 'handover-ready': '인계 가능 후보' } // 보고기는 「인계 가능」으로 단정하지 않는다 — 잠금·예약을 다시 읽지 못하므로 늘 후보(창이 묻기 직전에 다시 수집해 확인 · SKILL ④)
const ENTRY_NAME = { c1: '①전부 done', c2: '②마지막 운영 반영', c3: '③러너 정지', c4: '④작업 트리·origin' }
const tri = (ok, note) => ({ ok, note })
const all3 = (list) => (list.some((x) => x === false) ? false : list.some((x) => x !== true) ? U('재료 일부 모름') : true)

/** last-check 입장 조건 4개(last-check/SKILL.md:12) — 읽어서 대조만. 각 조건 = true / false / 「모름」. */
export function entryConditions(p) {
  const c = {}
  // ① 취소 뺀 전부 done (「보류 확정」은 기계가 알 표식이 없어 남아 있으면 미충족으로 본다 — 👤 확인)
  if (!obj(p.stories) || isUnknown(p.stories)) c.c1 = tri(U('상태표 모름'), '상태표 모름')
  else { const left = Object.entries(p.stories).filter(([k]) => !DONE_STATUS.has(k)).reduce((s, [, v]) => s + (num(v) ? v : 0), 0); c.c1 = tri(left === 0, left ? `done 아닌 스토리 ${left}건` : '전부 done') }
  // ② 개발선이 있으면(운영선 방식) 마지막 릴리스가 운영에 나감
  const rel = obj(p.release) && !isUnknown(p.release) ? p.release : null
  const g = rel && obj(rel.gitrunner) && !isUnknown(rel.gitrunner) ? rel.gitrunner : null
  const zero = (v) => (num(v) ? v === 0 : U('모름'))
  if (!rel) c.c2 = tri(U('반영 상태 모름'), '반영 상태 모름')
  else if (rel.mode !== 'ops-line') c.c2 = tri(rel.mode === 'main-merge' || rel.mode === 'gitrunner-window' ? true : U('반영 방식 모름'), '개발선 없음(해당 없음)')
  else c.c2 = tri(all3([g ? zero(g.queue) : U(''), g ? zero(g.running) : U(''), g ? zero(g.held) : U(''), rel.lastSuccessMatchesRemote?.match === true ? true : rel.lastSuccessMatchesRemote?.match === false ? false : U('')]), '운영선 깃러너 대기 0 · 마지막 성공 = 원격 main')
  // ③ 러너 정지(lock 없음 ∧ 예약 꺼짐) — lock 조회 오류·예약 상태 조회 실패(task=?)·감시자 진단이 낡음(옛 Disabled)은 정지가 아니라 「모름」
  //   예약은 **수집 때 직접 조회한 값**(orch-scan schedule.runner — schtasks 조회만)도 꺼짐이어야 한다(5차 sol high): 예약을 다시 켠 직후엔 lock 이 아직 없고
  //   감시자 진단엔 옛 Disabled 가 남는다. 직접 조회가 켜짐·실행 중이면 미충족 · 조회 실패·시간 초과·없음·칸 없음(옛 수집 결과)은 「모름」.
  const lock = p.liveness?.lock; const task = token(p.watchdog?.task); const wdFresh = p.watchdog?.status === 'reporting'
  const sch = obj(p.schedule) && !isUnknown(p.schedule) && obj(p.schedule.runner) && !isUnknown(p.schedule.runner) ? p.schedule.runner : null
  const schOff = !sch ? U('') : sch.enabled === true || sch.running === true ? false : sch.enabled === false && sch.running === false ? true : U('')
  //   틈 적용(gap-apply)이 걸려 있는 동안의 「사용 안 함」은 정지가 아니다 — 틈 적용은 예약을 잠깐 끄고 도는 회차가 끝나면 고친 뒤 다시 켠다(12-21 세 러너 실측: 사용 안 함 + 실행 중 + 틈 적용 waiting).
  const gap = p.liveness?.gapApply; const gapNone = obj(gap) && !isUnknown(gap) && typeof gap.phase === 'string' ? gap.phase === 'none' : U('')
  //   유지보수 잠금(O5 3차 — orch-scan liveness.maintLock: 틈 적용·감시자가 예약·끔 표식을 만지는 동안 쥐는 잠금)이 있으면 정지가 아니다 · 조회 오류·칸 없음(옛 수집 결과)은 「모름」.
  const ml = p.liveness?.maintLock; const maintNone = obj(ml) && !isUnknown(ml) && typeof ml.present === 'boolean' ? !ml.present : U('')
  c.c3 = tri(all3([obj(lock) && !isUnknown(lock) && typeof lock.present === 'boolean' ? !lock.present : U(''), !wdFresh || task === null ? U('') : task === 'Disabled', schOff, gapNone, maintNone]), 'lock 없음 · 예약 꺼짐(직접 조회 + 최신 감시자 진단) · 틈 적용 대기 없음 · 유지보수 잠금 없음')
  // ④ 작업 트리 깨끗 · origin 과 같음(현황판 지표 — 안 돌렸으면 모름 · 운영선 방식은 개발선 origin 대조 재료가 없어 모름)
  const git = obj(p.devStatus) && !isUnknown(p.devStatus) ? p.devStatus.git : null
  if (!obj(git)) c.c4 = tri(U('현황판 안 돌림'), '현황판 안 돌림')
  else if (num(git.dirty) && git.dirty > 0) c.c4 = tri(false, `미커밋 변경 ${git.dirty}`)
  else if (rel?.mode === 'ops-line') c.c4 = tri(U('개발선 origin 대조 재료 없음'), '개발선 origin 대조는 러너 창 확인')
  else {
    // ahead/behind 는 로컬 origin/main 기준이라, 그 origin/main 이 방금 조회한 원격 main(ls-remote)과 같을 때만 믿는다 — 못 읽었으면 「모름」
    const sha = (v) => (typeof v === 'string' && /^[0-9a-f]{40}$/.test(v) ? v : null) // 전체 40자만 — 짧은 번호는 대조 재료가 아니다(앞부분만 같은 다른 커밋을 같다고 하지 않게)
    const rm = sha(rel?.remoteMain); const om = sha(git.originMain)
    c.c4 = tri(all3([zero(git.dirty), zero(git.ahead), zero(git.behind), rm && om ? rm === om : U('')]), 'origin/main 과 같음 · origin/main = 최신 원격 main')
  }
  const keys = Object.keys(ENTRY_NAME)
  return { ...c, met: keys.filter((k) => c[k].ok === true).length, unmet: keys.filter((k) => c[k].ok === false).map((k) => ENTRY_NAME[k]), unknown: keys.filter((k) => isUnknown(c[k].ok)).map((k) => ENTRY_NAME[k]) }
}

/** 반영 증거(6절 「인계 가능」) — 프로젝트별 방식대로. 최신 근거가 없으면 「모름」(= 보류). */
export function releaseEvidence(p) {
  const rel = obj(p.release) && !isUnknown(p.release) ? p.release : null
  if (!rel) return U('반영 상태 모름')
  const g = obj(rel.gitrunner) && !isUnknown(rel.gitrunner) ? rel.gitrunner : null
  const zero = (v) => (num(v) ? v === 0 : U('모름'))
  const yes = (v) => (v === true ? true : v === false ? false : U('모름'))
  if (rel.mode === 'main-merge') return all3([yes(rel.lastSuccessMatchesRemote), obj(rel.mainMerge) && !isUnknown(rel.mainMerge) ? zero(rel.mainMerge.failsSinceSuccess) : U(''), yes(rel.tipInRemoteMain)])
  if (rel.mode === 'gitrunner-window') return all3([yes(rel.tipInRemoteMain), ...['queue', 'waiting', 'running', 'held'].map((k) => (g ? zero(g[k]) : U('')))])
  if (rel.mode === 'ops-line') return all3([yes(rel.lastSuccessMatchesRemote?.match), ...['queue', 'running', 'held'].map((k) => (g ? zero(g[k]) : U('')))])
  return U('반영 방식 모름')
}

/**
 * 완료 단계 판정(프로젝트 하나 · orch-scan 의 프로젝트 객체를 그대로 받는다).
 * 「자동 편성 소진」 = 서로 다른 3일의 최신 유효 편성 기록이 모두 picked 0 ∧ cls 가 명시적으로 3 또는 scope 만
 *   ∧ 미처리 일감 요청 0 ∧ 활성 needs-human 0 ∧ 회고 대기 0. 하나라도 확실히 아니면 「진행 중」, 재료가 모자라면 「판정 불가」.
 * (리허설·검증 실패·키 없는 오류 관측은 orch-scan 이 유효 관측에서 이미 뺀다 — planner.lastByDay 는 유효 관측뿐.)
 */
export function completionStage(p) {
  const no = []; const unknown = []
  const out = (stage, extra = {}) => ({ stage, label: STAGE_LABEL[stage], notYet: no, unknown, humanItems: 0, entry: null, evidence: null, ...extra })
  if (!obj(p) || p.pairOk !== true) { unknown.push('프로젝트 자료 모름'); return out('unknown') }
  const pl = p.planner
  let humanItems = 0
  if (!obj(pl) || isUnknown(pl) || pl.status !== 'ok') unknown.push('편성 관측 모름')
  else {
    if (pl.last?.stale24h !== false) unknown.push('최신 편성 기록이 24시간 넘게 낡음')
    if (!num(pl.damaged?.since3Days)) unknown.push('편성 기록 손상 여부 모름')
    else if (pl.damaged.since3Days > 0) unknown.push(`최근 3일 구간에 판독 불가 편성 기록 ${pl.damaged.since3Days}줄`)
    if (!Array.isArray(pl.lastByDay)) unknown.push('날짜별 편성 기록 없음')
    else {
      const byDay = new Map()
      for (const x of pl.lastByDay) if (obj(x) && DAY_RE.test(x.day ?? '')) byDay.set(x.day, x)
      const top = [...byDay.keys()].sort().reverse().slice(0, 3).map((d) => byDay.get(d))
      for (const x of top) {
        if (!num(x.picked) || !obj(x.cls)) { unknown.push(`${md(x.day)} 편성 기록 칸 모름`); continue }
        if (x.picked !== 0) no.push(`${md(x.day)} 편성 ${x.picked}건`)
        else if (!clsOnly(x.cls, ['3', 'scope'])) no.push(`${md(x.day)} 사람 몫·범위 밖이 아닌 제외(선행·단계 B·상한·표식 없음)`)
      }
      if (top.length < 3) unknown.push(`유효 편성 기록 ${top.length}일(서로 다른 3일 필요)`)
      if (top[0] && obj(top[0].cls)) humanItems = clsCount(top[0].cls, '3')
    }
  }
  const fq = p.feedQueues
  if (!obj(fq) || isUnknown(fq) || !num(fq.pending)) unknown.push('일감 요청 대기열 모름'); else if (fq.pending > 0) no.push(`미처리 일감 요청 ${fq.pending}건`)
  const nh = p.needsHuman
  if (obj(nh) && nh.status === 'active') no.push('활성 needs-human 있음')
  else if (!obj(nh) || isUnknown(nh) || !['empty', 'resolved'].includes(nh.status) || nh.stale !== false) unknown.push('needs-human 모름(미설치·읽기 오류·낡음)')
  const rt = p.retro
  if (!obj(rt) || isUnknown(rt) || !num(rt.waitingTotal)) unknown.push('회고 대기 모름'); else if (rt.waitingTotal > 0) no.push(`회고 대기 ${rt.waitingTotal}건`)
  if (no.length) return out('in-progress')
  if (unknown.length) return out('unknown')
  if (humanItems >= 1) return out('human-wait', { humanItems })
  const entry = entryConditions(p)
  if (entry.met < 4) return out('exhausted', { entry })
  const evidence = releaseEvidence(p)
  return out(evidence === true ? 'handover-ready' : 'entry-ok', { entry, evidence })
}

// ── 보고 시각 기준 재판정 · 경보 길 저하 ───────────────────────────────────────
/**
 * 수집 결과 속 「유효기간이 있는 판정」을 **보고(기록) 시각**으로 다시 낸다 — 원본 시각 칸으로 잰다(2차 sol·astra high):
 *   편성 관측 24시간(planner.last.at) · 감시자 판정 90분(watchdog.verdictAt — 예약 상태 진단도 그 판정에 딸려 온다)
 *   · needs-human 90분(writtenAt) · lock 심박(hbAt). 수집 뒤 시간이 흘러 낡아진 것을 수집 때 판정 그대로 쓰지 않는다.
 * 원본 시각 칸이 없으면 「새것」으로 치지 않는다(모름). lock 이 있는지·pid 가 살았는지 같은 그때의 사실은 다시 잴 수 없다 — 수집 최신성(SCAN_FRESH_MIN)이 막는다.
 */
export function reageProject(p, nowMs) {
  if (!obj(p) || p.pairOk !== true) return p
  const out = { ...p }
  const age = (ms) => Math.round(((nowMs - ms) / 60000) * 10) / 10
  const pl = p.planner
  if (obj(pl) && !isUnknown(pl) && obj(pl.last)) {
    const at = isoMs(pl.last.at)
    out.planner = { ...pl, last: { ...pl.last, ...(at === null ? { stale24h: U('관측 시각 모름') } : { ageMin: age(at), stale24h: nowMs - at > OBS_STALE_MS }) } }
  }
  const wd = p.watchdog
  if (obj(wd) && !isUnknown(wd) && wd.status === 'reporting') {
    const at = localMs(wd.verdictAt)
    out.watchdog = at === null ? { ...wd, status: 'no-verdict' } : { ...wd, verdictAgeMin: age(at), status: age(at) > WATCHDOG_STALE_MIN ? 'watchdog-stopped' : 'reporting' }
  }
  const nh = p.needsHuman
  if (obj(nh) && !isUnknown(nh) && ['active', 'empty', 'resolved'].includes(nh.status)) {
    const at = isoMs(nh.writtenAt)
    out.needsHuman = at === null ? { ...nh, stale: U('기록 시각 모름') } : { ...nh, ageMin: age(at), stale: age(at) > NEEDS_HUMAN_STALE_MIN }
  }
  const lock = p.liveness?.lock; const hb = obj(lock) && !isUnknown(lock) && lock.present === true ? isoMs(lock.hbAt) : null
  if (hb !== null) out.liveness = { ...p.liveness, lock: { ...lock, hbAgeMin: age(hb), dead: lock.pidAlive === false && age(hb) > LOCK_DEAD_HB_MIN } }
  return out
}

/** 경보 길이 **휴대폰 발송을 멈추는 사유** — orch-scan alertPath.degraded 의 정해진 낱말만 본다(글로 판정하지 않는다). */
const STOP_TEXT = { config: '설정 오류', 'log-damaged': '발송 기록 손상', 'log-too-big': '발송 기록이 너무 큼', 'log-unreadable': '발송 기록 못 읽음' }
export const alertStopCodes = (scan) => (obj(scan) && obj(scan.alertPath) && Array.isArray(scan.alertPath.degraded) ? Object.keys(STOP_TEXT).filter((c) => scan.alertPath.degraded.includes(c)) : [])
const alertStopText = (codes) => (codes.length ? `⚠ 경보 길 저하(${codes.map((c) => STOP_TEXT[c]).join(' · ')}) — 휴대폰 경보 발송 멈춤` : null)

// ── 프로젝트 한 줄 + 👤 차례 ──────────────────────────────────────────────────
const SEV = ['low', 'medium', 'high', 'critical']
const UNKNOWN_GROUP = { watchdog: '감시자', liveness: '살아 있음', schedule: '러너 예약', devStatus: '현황판', stories: '상태표', doneByDay: 'done 집계', handoffs: '손 넘김', planner: '편성 관측', needsHuman: 'needs-human', feedQueues: '일감 대기열', retro: '회고', release: '반영' }
/** 객체 안 「모름」 위치(경로 마디 배열) — 일부러 끈 것(--no-devstatus · --no-network · --no-schtasks)은 세지 않는다. */
function unknownPaths(v, path = [], acc = []) {
  if (isUnknown(v)) { if (v.why !== '--no-devstatus' && v.why !== '--no-network' && v.why !== '--no-schtasks') acc.push(path); return acc }
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) unknownPaths(x, [...path, k], acc)
  return acc
}

// ── 완료 없음(👤 12-23) — 러너가 살아 있는지가 아니라 작업이 끝나고 있는지 ─────────────────
/** 상태표에서 done·취소를 뺀 남은 스토리 수 — 못 읽으면 null. */
const remainingOf = (p) => (obj(p.stories) && !isUnknown(p.stories) ? Object.entries(p.stories).filter(([k]) => !DONE_STATUS.has(k)).reduce((s, [, n]) => s + (num(n) ? n : 0), 0) : null)
/** 수집이 어제가 끝난 뒤(오늘)의 것인가 — 아니면 그 수집의 「어제 값」은 진행 중이던 수라 모름이다. */
const yesterdayClosed = (scan, today) => { const at = isoMs(scan.now); return at !== null && localDay(at) >= today }
/**
 * 어제 완료 0 ∧ 남은 일 > 0 → { days, label, remaining, humanOnly } · 아니면 null.
 * days = 어제부터 거슬러 완료 0 이 이어진 완결 일수(모름·완료 있음에서 멈춘다). 어제 값이 모름이거나 수집이 어제가 끝나기 전 것이면 판정하지 않는다(0 으로 세지 않음).
 */
function noCompletionOf(p, stage, today, scan) {
  const diff = p.doneByDay?.diff; const remaining = remainingOf(p)
  if (!obj(diff) || !(remaining > 0) || !yesterdayClosed(scan, today)) return null
  let days = 0
  while (diff[addDays(today, -1 - days)] === 0) days++
  if (!days) return null
  return { days, label: num(scan.days) && days >= scan.days ? `${days}일 이상` : `${days}일째`, remaining, humanOnly: stage.stage === 'human-wait' } // 수집 창(--days)이 전부 0 이면 그 앞은 안 본 것
}
const few = (list) => `${list.slice(0, 3).join(' · ')}${list.length > 3 ? ` 외 ${list.length - 3}곳` : ''}`
/** 러너 창에 보낼 고정 문장 — 프로젝트 이름·숫자·날짜만 들어간다(상태 파일에서 읽은 글을 섞지 않는다). prevAsk = 이 연속 안에서 마지막으로 물은 날(없으면 첫 질문). */
const askText = (v, today, prevAsk) => `[총괄 확인 질문 · ${v.name}] 어제(${md(addDays(today, -1))}) 완료 0건(${v.noCompletion.label}) · 남은 일 ${v.noCompletion.remaining}건.${prevAsk ? ` 앞서(${md(prevAsk)}) 물었을 때 말한 조치가 실제로 들어갔는가?` : ''} ① 왜 완료가 없었나 ② 무엇을 했거나 할 것인가 ③ 언제 풀리나(예상 시각) — 근거(일지 줄이나 커밋 번호)와 함께, 이 글을 보낸 총괄 창으로 답해 달라. 답이 어려우면 모른다고 적어 달라. 이 글은 묻는 것뿐이고 작업 지시나 승인이 아니다.`
/**
 * 할 일 없음(👤 12-23) → { run, last, remaining } · 아니면 null. 재료 = orch-scan planner.idle(floorState·완료 단계와 따로 — 그 판정들은 바꾸지 않는다).
 * 남은 일이 0 이어도 완료 단계가 인계 쪽(handover-* · entry-ok)이 아니면 할 일 없음이다. 남은 수를 모르면 판정하지 않는다.
 * 24시간 창은 **보고 시각** 기준이다 — 수집 뒤 창 밖으로 나간 편성은 빼고 다시 센다(편성 시각 목록 runs·lastAt · 그 칸이 없는 옛 수집 결과는 적힌 수 그대로).
 */
function idleOf(p, stage, nowMs) {
  const x = obj(p.planner) ? p.planner.idle : null; const remaining = remainingOf(p)
  if (!obj(x) || !num(x.zeroRun) || !num(x.lastPicked) || remaining === null) return null
  const recent = (at) => { const ms = Date.parse(at); return ms >= nowMs - IDLE.windowH * 3600000 && ms <= nowMs + 10 * 60000 }
  const run = Array.isArray(x.runs) ? Math.max(0, ...x.runs.map((r) => (Array.isArray(r) ? r.filter(recent).length : 0))) : x.zeroRun
  if (run < IDLE.minRun || x.lastPicked > IDLE.lastPickedMax || (x.lastAt !== undefined && !recent(x.lastAt))) return null
  if (remaining === 0 && /^(handover-|entry-ok$)/.test(stage.stage)) return null
  return { run, last: x.lastPicked, remaining }
}
/** 러너일감 창에 보낼 고정 문장 — 프로젝트 이름·숫자만 들어간다. */
const feedText = (v) => `[총괄 일감 부탁 · ${v.name}] 최근 ${IDLE.windowH}시간에 편성 0 이 ${v.idle.run}회 이어졌고(마지막 편성 ${v.idle.last}건) 남은 일은 ${v.idle.remaining}건이다. 러너일감 스킬 절차대로 근거 있는 일감(미룬 작업 원장 · 검수 이월 · 회고 조치 · 기획서 미구현)을 찾아 요청서로 넣어 달라. 넣는 주체와 상한은 이 프로젝트의 지금 규칙대로 한다. 새 기능을 지어내지 말 것. 찾을 것이 없으면 없다고, 사람 결정에 막힌 것은 무엇이 막혔는지 이 글을 보낸 총괄 창으로 알려 달라. 이 글은 승인이 아니다.`
/**
 * 창 찾기(순수 함수) — sessions = [{ id, title, cwd, archived? }] · rule = projects.json 의 runnerWindow(러너 창)·feedWindow(러너일감 창) { cwd, role, titleAny, titleNot }.
 * 후보 = 작업 폴더가 같고 titleNot 이 하나도 없고 제목에 역할 낱말(role)이나 표식(titleAny)이 든 창. 후보가 **딱 1개이고 그 창에 표식이 있을 때만** id 를 준다
 *   — 표식은 제목의 일부일 뿐이라(「러너창 사용법」) 표식 하나만 믿고 고르지 않는다. count = 표식이 있는 후보 수 · near = 표식은 없지만 역할 낱말이 든 후보 때문에 모호할 때 그 수. 제목은 고르는 데만 쓴다(자료).
 */
export function findWindow(sessions, rule) {
  const flat = (v) => (typeof v === 'string' ? v.normalize('NFKC').replace(/\s+/g, '').toLowerCase() : '')
  const dir = (v) => (typeof v === 'string' ? v.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : '')
  const words = (v) => (Array.isArray(v) ? v.map(flat) : [''])
  const any = words(rule?.titleAny); const not = words(rule?.titleNot); const role = flat(rule?.role)
  if (!Array.isArray(sessions) || !dir(rule?.cwd) || !role || !any.length || [...any, ...not].includes('')) return { id: null, count: 0 }
  const has = (s, list) => list.some((w) => flat(s.title).includes(w))
  const near = sessions.filter((s) => obj(s) && s.archived !== true && dir(s.cwd) === dir(rule.cwd) && has(s, [role, ...any]) && !has(s, not)); const hit = near.filter((s) => has(s, any))
  if (hit.length === 1 && near.length > 1) return { id: null, count: 1, near: near.length - 1 }
  return { id: hit.length === 1 ? token(hit[0].id, /^[\w.:-]{1,100}$/) : null, count: hit.length }
}
const windowWhy = (w) => `맞는 창 ${w.count}개${w.near ? ` · 비슷한 창 ${w.near}개가 더 있어 모호함` : ''}`

/** blocked(key) = 오늘 이미 보냈거나 막힌 것(발송 장부) · sessions = 앱 창 목록(일감 부탁에만 쓴다). */
function projectView(p, i, nowMs, fresh, scan, blocked, sessions) {
  const id = token(p?.id) ?? `p${i + 1}`
  const name = token(p?.name, /^[\w가-힣 .-]{1,24}$/u) ?? id
  const v = { id, name, state: 'ok', line: '', turns: [], stage: completionStage(p), floor: { floor: U('모름'), humanFloor: U('모름') }, numbers: {}, unknownCount: 0, activeItems: 0, noCompletion: null, completionUnknown: false, idle: null, feedAsk: null, notice: null, humanAsk: false, trouble: false }
  const turn = (pri, kind, text, sev = 0, since = 0) => v.turns.push({ pri, sev, since, project: id, kind, text: cut(`[${name}] ${text}`) })
  if (!obj(p) || p.pairOk !== true) {
    v.state = 'broken'; v.trouble = true
    v.line = `${name}: ⚠ 설정 고장 — 상태를 못 읽음(전부 모름)`
    turn(20, 'config', '설정 고장 — 경로 짝이 어긋나 상태를 못 읽음(총괄 projects.json 과 러너 설정 대조)')
    v.unknownCount = 1
    return v
  }
  v.floor = floorState(p.planner)
  if (!fresh.ok) { // 오래된 수집 결과로는 긍정 판정(소진·사람 몫 대기·4/4·인계 가능·바닥)을 내지 않는다
    if (!['in-progress', 'unknown'].includes(v.stage.stage)) v.stage = { ...v.stage, stage: 'unknown', label: STAGE_LABEL.unknown, unknown: [...v.stage.unknown, fresh.why] }
    if (v.floor.floor === true) v.floor = { floor: U(fresh.why), humanFloor: U(fresh.why) }
  } else if (v.stage.stage === 'handover-ready' && fresh.ageMin > HANDOVER_FRESH_MIN) {
    // 「인계 가능」 표시 직전 재확인(3차·4차 sol high): 수집 뒤 러너가 다시 시작했을 수 있다 — 5분 안이어도 「후보」로만 쓰고(묻기 직전 재수집은 창 몫), 5분 넘은 수집이면 「후보 — 다시 수집해 확인」으로 낮춰 묻지 않는다(다른 판정의 30분 기준은 그대로)
    v.stage = { ...v.stage, stage: 'handover-candidate', label: STAGE_LABEL['handover-candidate'] }
  }
  v.unknownCount = unknownPaths(p).length
  const nc = noCompletionOf(p, v.stage, localDay(nowMs), scan); v.noCompletion = nc
  const d = yesterdayClosed(scan, localDay(nowMs)) ? p.doneByDay?.diff?.[localDay(nowMs - 86400000)] : undefined; const left = remainingOf(p)
  // 완료 확인 못 함 — 남은 일이 있는데(또는 남은 수도 모르는데) 어제 완료가 있었는지 모른다. 이때 「정상」이라고 하지 않는다
  const cu = !nc && left !== 0 && (!num(d) || (d === 0 && left === null)); v.completionUnknown = cu
  if (fresh.ok) v.idle = idleOf(p, v.stage, nowMs)
  const parts = []
  // 상태 낱말
  const nh = obj(p.needsHuman) ? p.needsHuman : {}
  const wd = obj(p.watchdog) ? p.watchdog : {}
  const items = nh.status === 'active' && Array.isArray(nh.items) ? nh.items.filter(obj) : []
  v.activeItems = items.length
  const wdAt = typeof wd.verdictAt === 'string' ? /^\d{4}-(\d{2}-\d{2}) (\d{2}:\d{2})/.exec(wd.verdictAt) : null
  v.watchdogStopped = wd.status === 'watchdog-stopped'
  if (items.length) { v.state = 'stop'; parts.push(`⛔ 정지 ${items.length}건`) }
  else if (wd.status === 'watchdog-stopped') { v.state = 'warn'; parts.push(`⚠ 감시자 멈춤(${wdAt ? `${wdAt[1]} ${wdAt[2]} 이후` : '마지막 판정 시각 모름'})`) }
  else if (isUnknown(p.needsHuman) || nh.status === 'read-error') { v.state = 'warn'; parts.push('⚠ 경보 재료(needs-human) 못 읽음') }
  else if (nh.status === 'not-installed') { v.state = 'warn'; parts.push('⚠ 정지 표시 파일(needs-human) 없음') }
  else if (nh.stale === true) { v.state = 'warn'; parts.push(`⚠ 감시자 심박 낡음(${dur(nh.ageMin)})`) }
  else if (isUnknown(p.watchdog) || isUnknown(wd.verdict)) { v.state = 'warn'; parts.push('⚠ 감시자 판정 모름') }
  else if (wd.verdict === 'ok') { if (!nc && !cu) parts.push('정상') }
  else parts.push(`감시자 판정 ${quote(wd.verdict, 24)}`)
  v.trouble = v.state === 'warn' // 완료 없음 말고 다른 이상(결론 줄에서 따로 센다)
  if (nc) { parts.push(`⚠ 완료 없음(${nc.label}${nc.humanOnly ? ' · 사람 몫만 남음' : ''})`); if (v.state === 'ok') v.state = 'warn' }
  if (cu) { parts.push('⚠ 완료 확인 못 함'); if (v.state === 'ok') v.state = 'warn' }
  if (p.liveness?.lock?.dead === true) parts.push('죽은 잠금 남음')
  // 숫자
  const avg = p.doneByDay?.avgFullDays
  v.numbers.doneYesterday = num(d) ? d : null; v.numbers.doneAvg = num(avg) ? avg : null
  parts.push(`어제 done ${num(d) ? (d > 0 ? `+${d}` : d) : '모름'}${num(avg) ? `(평균 ${avg}/일)` : ''}`)
  v.numbers.remaining = left
  parts.push(`남음 ${left ?? '모름'}`)
  const pend = p.feedQueues?.pending; if (num(pend) && pend > 0) parts.push(`일감 요청 대기 ${pend}`)
  v.numbers.feedPending = num(pend) ? pend : null
  const rw = p.retro?.waitingTotal; if (num(rw) && rw > 0) parts.push(`회고 대기 ${rw}`)
  v.numbers.retroWaiting = num(rw) ? rw : null
  const z = p.planner?.consecutivePickedZero
  if (v.idle) parts.push(`할 일 없음(편성 0 ${v.idle.run}회 연속)`) // 같은 뜻의 「일감 바닥」「편성 0 연속」은 겹쳐 적지 않는다
  else if (v.floor.floor === true) parts.push('일감 바닥'); else if (num(z) && z >= 2) parts.push(`편성 0 연속 ${z}회`)
  const rel = obj(p.release) && !isUnknown(p.release) ? p.release : {}
  const fails = rel.mainMerge?.failsSinceSuccess; if (num(fails) && fails > 0) parts.push(`main 반영 실패 ${fails}회 연속`)
  const held = rel.gitrunner?.held; if (num(held) && held > 0) parts.push(`깃러너 멈춘 요청 ${held}`)
  // 완료 단계
  const st = v.stage
  if (st.stage === 'exhausted') parts.push(`완료 단계: 자동 편성 소진 · 입장 조건 ${st.entry.met}/4${st.entry.unmet.length ? ` · 미충족 ${st.entry.unmet.join(' ')}` : ''}${st.entry.unknown.length ? ` · 모름 ${st.entry.unknown.join(' ')}` : ''}`)
  else if (st.stage === 'entry-ok') parts.push(`완료 단계: 입장 조건 4/4 · 반영 증거 ${st.evidence === false ? '미충족' : '모름(보류)'}`)
  else if (st.stage === 'human-wait' || st.stage === 'handover-ready' || st.stage === 'handover-candidate') parts.push(`완료 단계: ${st.label}`)
  else if (st.stage === 'unknown' && p.planner?.last?.picked === 0) parts.push('완료 단계 판정 불가')
  if (v.unknownCount) parts.push(`모름 ${v.unknownCount}`)
  v.line = cut(`${name}: ${parts.join(' · ')}`)
  // 👤 차례
  for (const it of items) { // 순서는 buildReport 가 전체 프로젝트를 합쳐 심각도 → 오래된 순으로 정한다
    const since = isoMs(it.since)
    turn(10, 'needs-human', `러너 정지(${token(it.kind) ?? '종류 모름'}${since !== null ? ` · ${dur((nowMs - since) / 60000)}째` : ''}) — 요청 ${quote(it.ask, 50)}`, SEV.indexOf(it.severity), since ?? Infinity)
  }
  if (!items.length) {
    if (wd.status === 'watchdog-stopped') turn(26, 'watchdog', `감시자 멈춤(${wdAt ? `${wdAt[1]} ${wdAt[2]} 이후 판정 없음` : '판정 시각 모름'}) — 감시자 예약 작업 확인`)
    else if (isUnknown(p.needsHuman) || nh.status === 'read-error') turn(25, 'needs-human-read', '경보 재료(needs-human) 를 못 읽음 — 정지를 놓칠 수 있음 · 감시자 점검')
    else if (nh.status === 'not-installed') turn(25, 'needs-human-missing', '정지 표시 파일(needs-human) 이 없음 — 정지를 놓칠 수 있음 · 감시자 설치 확인')
    else if (nh.stale === true) turn(25, 'needs-human-stale', `감시자 심박이 ${dur(nh.ageMin)}째 멈춤 — 정지를 놓칠 수 있음 · 감시자 점검`)
  }
  // 완료 없음·할 일 없음 안내는 👤 차례에 넣지 않는다 — 맨 위 경고 줄에만(기존 결정 대기를 밀어내거나 P6 복귀 신호를 켜지 않게)
  if (num(held) && held > 0) turn(30, 'gitrunner-held', `깃러너 멈춘 요청 ${held}건 — 깃러너 창에서 확인`)
  const rej = p.feedQueues?.rejected?.count; const fro = p.feedQueues?.frozen?.count
  if ((num(rej) && rej > 0) || (num(fro) && fro > 0)) turn(32, 'feed-rejected', `일감 요청 거부 ${num(rej) ? rej : '모름'}건 · 동결 ${num(fro) ? fro : '모름'}건 — 러너일감 창에서 확인`)
  if (v.idle && !(num(pend) && pend > 0) && !blocked(`feed:${id}`)) { // 이미 기다리는 일감 요청이 있거나 오늘 부탁했으면 또 부탁하지 않는다
    v.feedAsk = { project: id, name, text: feedText(v), window: sessions === null ? null : findWindow(sessions, p.feedWindow) }
    if (v.feedAsk.window && !v.feedAsk.window.id) v.notice = { project: id, kind: 'feed-window', text: cut(`⚠ [${name}] 할 일이 없는데(편성 0 ${v.idle.run}회 연속) 러너일감 창을 못 찾음(${windowWhy(v.feedAsk.window)}) — 창을 열지는 👤 결정`) }
  }
  if (num(fails) && fails >= MERGE_FAIL_TURN) turn(35, 'main-merge', `main 반영 ${fails}회 연속 실패 — 러너 창에서 확인`)
  if (st.stage === 'handover-ready') turn(40, 'last-check', '인계 가능 후보(입장 조건 4/4 · 반영 증거 확인) — 묻기 직전에 다시 수집해 러너 정지(잠금·예약)가 그대로일 때만 「last-check 시작할까요」')
  else if (st.stage === 'handover-candidate') turn(40, 'handover-recheck', `인계 가능 후보(입장 조건 4/4 · 반영 증거) — 수집한 지 ${dur(fresh.ageMin)} 지남 · 다시 수집해 확인한 뒤 판정`)
  else if (st.stage === 'human-wait') { // 러너 창에는 묻지 않고 👤 에게 묻는다 — 0건이 이어지는 동안 하루 한 번(오늘 이미 물었으면 상태만)
    v.humanAsk = !!nc && !blocked(`human:${id}`)
    turn(45, 'human-wait', `자동으로 할 일은 끝남 — 사람 몫 ${st.humanItems}건이 남음(결정 창구 확인)${v.humanAsk ? ` · 완료 없음 — 사람 몫 대기 ${nc.label}, 언제 정할 수 있나요?` : nc ? ` · 완료 없음 ${nc.label}(오늘 이미 여쭘)` : ''}`)
  }
  else if (v.floor.humanFloor === true) turn(46, 'human-floor', '사람 결정이 없어 일감 바닥 — 결정 창구 확인')
  const cap = Array.isArray(p.retro?.capped) ? p.retro.capped.length : 0; const miss = Array.isArray(p.retro?.missingRow) ? p.retro.missingRow.length : 0
  if (cap + miss > 0) turn(50, 'retro', `회고 막힘 — 시도 상한 도달 ${cap} · 회고 행 누락 ${miss}(러너 창에서 확인)`)
  return v
}

// ── 경보 경로 줄 ──────────────────────────────────────────────────────────────
function alertView(scan, views, nowMs, metrics, today) {
  const ap = obj(scan.alertPath) && !isUnknown(scan.alertPath) ? scan.alertPath : {}
  const a = { lastReceivedAt: null, lastReceivedAgeMin: null, lastTestReceivedAt: null, logRecoveredAt: null, recoveredLine: null, loop: 'unknown', stopped: alertStopCodes(scan), degraded: [], gaps: [], producerUnknown: 0 }
  const recMs = isoMs(ap.log?.recoveredAt) // 경보 길이 손상·초과 기록을 격리하고 최근 7일만 남긴 시각(alerts.log 의 log-recovered 줄)
  if (recMs !== null && nowMs - recMs >= -10 * 60000 && nowMs - recMs <= LOG_RECOVERED_SHOW_MS) { a.logRecoveredAt = new Date(recMs).toISOString(); a.recoveredLine = `경보 기록 복구(${md(localDay(recMs))} ${hm(recMs)}) — 손상·초과 기록을 격리하고 최근 7일만 남김 · 그 무렵 중복 알림 가능` }
  for (const c of a.stopped) a.degraded.push(`${STOP_TEXT[c]}(휴대폰 발송 멈춤)`)
  const tr = ap.lastTestReceived; const trMs = obj(tr) && !isUnknown(tr) ? isoMs(tr.at) : null // 시험 경보 수신 — 실제 경보 수신으로 치지 않고 따로 적는다
  if (trMs !== null) a.lastTestReceivedAt = new Date(trMs).toISOString()
  const logBad = ['damaged', 'too-big', 'unreadable'].includes(ap.log?.state)
  const lr = ap.lastReceived; const atMs = obj(lr) && !isUnknown(lr) ? isoMs(lr.at) : null
  const loopKnown = obj(ap.loop) && !isUnknown(ap.loop)
  let head
  if (atMs !== null) { a.lastReceivedAt = new Date(atMs).toISOString(); a.lastReceivedAgeMin = Math.round((nowMs - atMs) / 60000); head = `경보 경로: 마지막 received ${md(localDay(atMs))} ${hm(atMs)}(${dur(a.lastReceivedAgeMin)} 전)` }
  else if (logBad) head = '경보 경로: 마지막 received = 모름(기록 손상)'
  else if (trMs !== null) head = `경보 경로: 실제 경보 수신 기록 없음 · 시험 경보 수신 ${md(localDay(trMs))} ${hm(trMs)}(${dur((nowMs - trMs) / 60000)} 전)`
  else head = loopKnown ? '경보 경로: 마지막 received = 모름(기록 없음)' : '경보 경로 = 모름(O4 전 · received 기록 없음)'
  if (loopKnown) {
    const hbMs = isoMs(ap.loop.hbAt); const hbAge = hbMs === null ? null : (nowMs - hbMs) / 60000 // 보고 시각 기준(원본 심박 시각)
    a.loop = hbAge !== null ? (hbAge > LOOP_STALE_MIN ? 'stale' : 'ok') : 'unknown'
    if (a.loop === 'stale') a.degraded.push(`루프 심박 ${dur(hbAge)}째 없음(보험 경로만)`)
    else if (a.loop === 'unknown') a.degraded.push('루프 심박 모름')
  } else a.degraded.push('모름(루프 기록 없음)')
  const hb = obj(ap.needsHumanHeartbeat) ? ap.needsHumanHeartbeat : {}
  a.producerUnknown = views.filter((v) => v.state !== 'broken' && isUnknown(hb[v.id])).length
  if (a.producerUnknown) a.degraded.push(`정지 표시 파일(needs-human) 없음 ${a.producerUnknown}곳`)
  for (const v of views) if (v.watchdogStopped) a.gaps.push(`${v.name} 감시자`) // 정지 항목과 겹쳐도 관측 끊김은 남긴다
  if (metrics?.readable && metrics.firstDay) {
    const miss = []
    for (let d = addDays(today, -7) < metrics.firstDay ? metrics.firstDay : addDays(today, -7); d < today; d = addDays(d, 1)) if (!metrics.days.includes(d)) miss.push(md(d))
    if (miss.length) a.gaps.push(`보고 없는 날 ${miss.length}일(${miss.slice(0, 3).join('·')}${miss.length > 3 ? '…' : ''})`)
  }
  a.line = cut(`${head} · 저하 구간 ${a.degraded.length ? a.degraded.join(' · ') : '없음'} · 관측 끊김 ${a.gaps.length ? a.gaps.join(' · ') : '없음'}`)
  return a
}

// ── 보고 조립 ─────────────────────────────────────────────────────────────────
/** 15줄 상한: 덜 중요한 줄부터 빼고, 그래도 넘치면 정상 프로젝트 줄을 한 줄로 묶는다. */
export function clampLines(rows, max = MAX_LINES) {
  let list = rows.filter(Boolean)
  for (const drop of ['unknown', 'previous', 'p6', 'weekly', 'level']) { if (list.length <= max) break; list = list.filter((r) => r.kind !== drop) }
  if (list.length > max) {
    const proj = list.filter((r) => r.kind === 'project')
    const room = Math.max(1, max - (list.length - proj.length) - 1)
    const keep = [...proj].sort((a, b) => Number(a.ok) - Number(b.ok)).slice(0, room)
    const rest = proj.filter((r) => !keep.includes(r))
    const fold = { kind: 'project', ok: true, text: cut(`· 그 밖 ${rest.length}개 프로젝트(이상 ${rest.filter((r) => !r.ok).length}): ${rest.map((r) => r.name).join(' ')}`) }
    let done = false
    list = list.flatMap((r) => (r.kind !== 'project' ? [r] : keep.includes(r) ? [r] : done ? [] : ((done = true), [fold])))
  }
  return list.slice(0, max)
}

/** 수집 결과가 보고 시각 기준으로 새것인가 — scan.now(수집 기준 시각)가 없거나 SCAN_FRESH_MIN 분보다 오래됐으면(또는 미래면) 아님. */
export function scanFreshness(scan, nowMs) {
  const at = isoMs(scan?.now)
  const ageMin = at === null ? null : Math.round((nowMs - at) / 60000)
  if (ageMin === null) return { ok: false, ageMin, why: '수집 시각 모름' }
  return ageMin > SCAN_FRESH_MIN || ageMin < -10 ? { ok: false, ageMin, why: `수집 결과가 ${dur(Math.abs(ageMin))} ${ageMin < 0 ? '뒤' : '전'} 것(다시 수집 필요)` } : { ok: true, ageMin, why: null }
}

/**
 * scan = orch-scan 결과 객체 · opts = { nowMs, levels:[parseLevel 결과], handover: parseHandover 결과|null, metrics: loadMetrics 결과|null, sessions: 앱 창 목록|null }
 * → { ok, text, json }. 판정은 이 함수 안에서 끝난다(파일·환경을 읽지 않는다 = 순수 함수).
 */
export function buildReport(scan, { nowMs = Date.now(), levels = [], handover = null, metrics = null, sessions = null } = {}) {
  const today = localDay(nowMs)
  const head = `총괄 보고 ${today}(${DOW[dowOf(today)]}) ${hm(nowMs)}`
  const level = effectiveLevel(levels, Array.isArray(scan?.projects) && scan.projects.length ? scan.projects.length : null)
  const actions = { feedRequest: false, refillRequest: false, lastCheckRequest: false, why: '이 판(O3)은 몇 단계든 0단계 동작만 — 요청서 대기열 쓰기는 1단계 승격 + O7 뒤' }
  if (!obj(scan) || scan.schema !== SCAN_SCHEMA || !Array.isArray(scan.projects) || !scan.projects.length) {
    const why = obj(scan) && typeof scan.configError === 'string' ? ` — ${quote(scan.configError, 60)}` : ''
    const stop = alertStopText(alertStopCodes(scan)) // 설정을 못 읽은 수집 결과 = 같은 설정을 읽는 경보 길도 멈춤 — 1줄 보고에서도 맨 앞에
    const text = `${head} — 결론: ${stop ? `${stop} · ` : ''}⚠ 상태 수집 결과를 못 읽음(orch-scan 출력 없음·모양 다름)${why} · 👤 차례 1건: 총괄 설정·수집 스크립트 확인`
    return { ok: false, text, json: { schema: SCHEMA, ok: false, now: new Date(nowMs).toISOString(), day: today, level, actions, conclusion: { code: 'broken', text }, projects: [], humanTurns: { total: 1, shown: [], waiting: 0 }, lines: 1, text } }
  }
  const fresh = scanFreshness(scan, nowMs)
  const projects = scan.projects.map((p) => reageProject(p, nowMs)) // 유효기간은 수집 시각이 아니라 보고 시각으로 다시 본다
  const sends = Array.isArray(metrics?.sends) ? metrics.sends : [] // 발송 장부 — 못 읽었으면(null) 아래 sendRows 가 알린다(발송권도 안 나온다)
  const blocked = (key) => sendBlocked(sends, key, today, nowMs)
  const views = projects.map((p, i) => projectView(p, i, nowMs, fresh, scan, blocked, sessions))
  // 급한 순서 → (정지 항목은 프로젝트를 가리지 않고) 심각도 높은 것 → 오래된 것 → 프로젝트 순
  const stopCodes = alertStopCodes(scan); const stopText = alertStopText(stopCodes)
  const alertTurn = stopText ? [{ pri: 8, sev: 0, since: 0, project: 'orch', kind: 'alert-degraded', text: cut(`[총괄] 경보 길 저하(${stopCodes.map((c) => STOP_TEXT[c]).join(' · ')}) — 러너가 멈춰도 휴대폰 알림이 안 간다 · PC 에서 ${stopCodes.includes('config') ? '총괄 projects.json' : '~/.orchestrator/alerts.log 의 깨진 줄'} 확인`) }] : []
  const turns = [...alertTurn, ...views.flatMap((v) => v.turns)].map((t, i) => ({ ...t, i })).sort((a, b) => a.pri - b.pri || b.sev - a.sev || a.since - b.since || a.i - b.i).map(({ i, sev, since, ...t }) => t)
  const shown = turns.slice(0, MAX_TURNS); const waiting = turns.length - shown.length
  // 결론 1줄
  const stops = views.filter((v) => v.state === 'stop'); const warns = views.filter((v) => v.trouble)
  const quiet = views.filter((v) => v.noCompletion); const quiet2 = quiet.filter((v) => v.noCompletion.days >= 2)
  const unsure = views.filter((v) => v.completionUnknown)
  const quietText = [quiet.length ? `⚠ 완료 없음 ${quiet.length}곳(${few(quiet.map((v) => `${v.name} ${v.noCompletion.label}`))})` : null, unsure.length ? `⚠ 완료 확인 못 함 ${unsure.length}곳(${few(unsure.map((v) => v.name))})` : null].filter(Boolean).join(' · ')
  // 완료 없음 — 창이 글자 그대로 보낼 고정 문장(러너 창 질문 · 휴대폰 1줄). 낡은 수집이면 내지 않고, 오늘 이미 보냈거나 막힌 것(발송 장부)은 다시 내지 않는다
  const quietItem = (v) => `${v.name} ${v.noCompletion.label}(남음 ${v.noCompletion.remaining}${v.noCompletion.humanOnly ? ' · 사람 몫만 남음' : ''})`
  const asks = !fresh.ok ? [] : views.flatMap((v, i) => {
    if (!v.noCompletion || v.noCompletion.humanOnly || blocked(`ask:${v.id}`)) return []
    let prevAsk = null
    for (let n = 1; n < v.noCompletion.days && !prevAsk; n++) if (sends.some((x) => x.key === `ask:${v.id}` && x.day === addDays(today, -n) && x.result === 'sent')) prevAsk = addDays(today, -n) // 이번 연속 안에서 실제로 물은 날만
    return [{ project: v.id, name: v.name, days: v.noCompletion.days, kind: prevAsk ? 'repeat' : 'first', text: askText(v, today, prevAsk), window: sessions === null ? null : findWindow(sessions, projects[i].runnerWindow) }]
  })
  const feedAsks = views.map((v) => v.feedAsk).filter(Boolean)
  const push = fresh.ok && quiet2.length && !blocked('push') ? `[총괄] 완료 없음 — ${few(quiet2.map(quietItem))}. 총괄 보고를 확인해 주세요.` : null
  const completionCheck = [quiet.length ? `완료 없음 확인 — ${few(quiet.map(quietItem))}` : null, unsure.length ? `완료 확인 못 함 — ${few(unsure.map((v) => v.name))}` : null].filter(Boolean).join(' · ') || null // 주 1회 모드의 월요일 아닌 날에 창이 싣는 한 줄
  const notices = [...asks.filter((a) => a.window && !a.window.id).map((a) => ({ project: a.project, kind: 'runner-window', text: cut(`⚠ [${a.name}] 완료 없음을 물을 러너 창을 못 찾음(${windowWhy(a.window)}) — 보내지 않음`) })), ...views.map((v) => v.notice).filter(Boolean)]
  const sendLines = sendRows(metrics?.sends === null ? null : sends, today, (id) => views.find((v) => v.id === id)?.name ?? token(id) ?? '모르는 프로젝트')
  const names = (list) => list.map((v) => v.name).join('·')
  const stopCount = stops.reduce((s, v) => s + v.activeItems, 0)
  let code; let concl
  if (stops.length) { code = 'stop'; concl = `⛔ 러너 정지 ${stopCount}건(${names(stops)}) — 👤 확인 필요` }
  else if (warns.length) { code = 'warn'; concl = `⚠ 이상 ${warns.length}곳(${names(warns)}) — 👤 확인 필요` }
  else if (quietText) { code = 'warn'; concl = `${quietText} · 👤 차례 ${turns.length}건` }
  else if (turns.length || notices.length || sendLines.length) { code = 'turns'; concl = `러너 이상 없음 · 👤 차례 ${turns.length}건` }
  else { code = 'ok'; concl = `이상 없음 — ${views.length}개 프로젝트 정상 · 👤 차례 0건` }
  if (quietText && (stops.length || warns.length)) concl += ` · ${quietText}`
  if (!fresh.ok) concl += ` · ⚠ ${fresh.why}`
  if (stopText) { concl = `${stopText} · ${concl}`; if (code === 'turns') code = 'warn' } // 맨 위(결론 줄 맨 앞)에 올린다 — 15줄 상한에도 안 밀린다
  const alert = alertView(scan, views, nowMs, metrics, today)
  // P6 — 재료는 검증한 날짜별 기록(metrics)뿐(인수인계 글의 숫자로 빈 날을 채우지 않는다)
  const prev = handover && typeof handover === 'object' ? handover : null
  // 푸시 수는 수집기가 경보 기록에서 날짜별로 다시 센 값(alertPath.pushesByDay)이 있으면 그것으로 — 없으면(옛 수집 결과) 날짜별 기록에 적힌 값 그대로.
  //   전환을 **확정**하는 것은 orch-mode `set weekly` 다(그때 경보 기록으로 한 번 더 센다) — 여기는 제안만.
  const byDay = obj(scan.alertPath) && !isUnknown(scan.alertPath) ? scan.alertPath.pushesByDay : null
  const p6 = p6Tally(overlayPushes(metrics?.records ?? [], byDay), { today, decisionsNow: turns.length, firstDay: metrics?.firstDay ?? null })
  let p6Line
  const p6Nums = `최근 7일(${md(p6.window.from)}~${md(p6.window.to)}) 말 건 날 ${p6.talkedDays} · 실제 정지 푸시 ${p6.realStopPushes}(시험 ${p6.testPushes} 제외) · 결정 대기 0인 날 ${p6.decisionZeroDays}/7`
  if (p6.weeklyEligible === true) p6Line = `보고 주기(P6): ${p6Nums} → 주 1회 전환 조건 충족 — 제안만(바꾸는 것은 👤)`
  else if (p6.weeklyEligible === false) p6Line = `보고 주기(P6): 매일 유지 — ${p6.notEligibleWhy.join(' · ')}`
  else p6Line = `보고 주기(P6): 판단 보류(${p6.weeklyEligible.why}) — 모르는 날은 0 으로 세지 않음`
  if (p6.returnSignal === true) p6Line += ` · 복귀 신호(이번 주 정지 푸시 ${p6.weekPushes} · 결정 대기 ${turns.length}) — 주 1회 모드면 매일 복귀 제안`
  else if (p6.lastWeekSignal) p6Line += ` · 지난주 복귀 신호(${md(p6.lastWeekSignal)} 보험 집계) — 주 1회 모드면 매일 복귀 제안`
  // 이전 창
  let prevLine
  if (!prev || !prev.date) prevLine = '이전 창: 인수인계 기록 없음(첫 보고이거나 못 읽음)'
  else prevLine = `이전 창(${md(prev.date)}): 👤 말 건 횟수 ${prev.userTurns ?? '모름'}${prev.conclusion ? ` · 결론 ${quote(prev.conclusion, 40)}` : ''}${prev.remaining.length ? ` · 남은 일 ${prev.remaining.length}건(첫 줄 ${quote(prev.remaining[0], 30)})` : ''}`
  // 모름
  const groups = {}
  projects.forEach((p, i) => { if (views[i].state === 'broken') { groups['설정'] = (groups['설정'] ?? 0) + 1; return } for (const path of unknownPaths(p)) { const g = UNKNOWN_GROUP[path[0]] ?? '그 밖'; groups[g] = (groups[g] ?? 0) + 1 } })
  const apUnknown = unknownPaths(scan.alertPath ?? {}).length; if (apUnknown) groups['경보 경로'] = apUnknown
  const unknownCount = Object.values(groups).reduce((s, n) => s + n, 0)
  const levelLine = level.effective === 0
    ? `권한: 0단계(읽기 전용 · 단계 기록 ${level.files ? `정상 ${level.ok} · 없음 ${level.missing} · 손상 ${level.broken}${level.expected !== null && level.files !== level.expected ? ` · 프로젝트 ${level.expected}개 중 ${level.files}개만 줌` : ''}` : '경로 안 줌'})`
    : `권한: ${level.effective}단계(단계 기록 ${level.ok}곳) — 이 판(O3)은 0단계 동작만 한다`
  const rows = [
    { kind: 'head', text: cut(`${head} — 결론: ${concl}`) },
    quiet2.length ? { kind: 'no-completion', text: cut(`⚠ 이틀 이상 완료 없음: ${few(quiet2.map(quietItem))}`) } : null,
    ...sendLines,
    ...notices.slice(0, MAX_TURNS).map((n) => ({ kind: n.kind, text: n.text })),
    ...views.map((v) => ({ kind: 'project', ok: v.state === 'ok', name: v.name, text: `· ${v.line}` })),
    turns.length ? { kind: 'turns', text: `👤 차례 ${turns.length}건${waiting ? ` 중 ${shown.length}건` : ''}` } : { kind: 'turns', text: '👤 차례 없음 · 대기 0건' },
    ...shown.map((t, i) => ({ kind: 'turn', text: `  ${i + 1}) ${t.text}`, shows: t.kind === 'human-wait' && views.find((v) => v.id === t.project)?.humanAsk ? [{ key: `human:${t.project}`, day: today, at: new Date(nowMs).toISOString() }] : [] })),
    turns.length ? { kind: 'waiting', text: `대기 ${waiting}건${waiting ? '(위 3건 밖의 👤 차례 — 물으면 펼침)' : ''}` } : null,
    { kind: 'alert', text: alert.line },
    alert.recoveredLine ? { kind: 'alert-recovered', text: cut(alert.recoveredLine) } : null,
    { kind: 'level', text: levelLine },
    { kind: 'p6', text: cut(p6Line) },
    { kind: 'previous', text: cut(prevLine) },
    unknownCount ? { kind: 'unknown', text: cut(`모름 ${unknownCount}곳(0 으로 세지 않음): ${Object.entries(groups).map(([k, n]) => `${k} ${n}`).join(' · ')}`) } : null,
    dowOf(today) === 1 ? { kind: 'weekly', text: '월요일 — 보고 끝에 주간 제안서 1장(최대 5항목)을 붙인다' } : null,
  ]
  const kept = clampLines(rows)
  // 15줄에 밀려 빠진 「모름」·「복귀 신호」는 첫 줄(늘 남는 줄)에 짧게 남긴다 — 줄 수 상한이 자료 부족을 숨기지 않게
  const dropped = (kind) => rows.some((r) => r?.kind === kind) && !kept.some((r) => r.kind === kind)
  const tail = [dropped('unknown') ? `모름 ${unknownCount}곳` : null, dropped('p6') && (p6.returnSignal === true || p6.lastWeekSignal) ? '매일 복귀 신호' : null].filter(Boolean)
  if (tail.length) kept[0] = { ...kept[0], text: cut(`${kept[0].text} · ${tail.join(' · ')}`) }
  const lines = kept.map((r) => r.text)
  const text = lines.join('\n')
  const json = {
    schema: SCHEMA, ok: true, now: new Date(nowMs).toISOString(), day: today, level, actions, scanFresh: fresh,
    conclusion: { code, text: concl },
    projects: views.map((v) => ({ id: v.id, name: v.name, state: v.state, stage: v.stage, floor: v.floor, numbers: v.numbers, noCompletion: v.noCompletion, completionUnknown: v.completionUnknown, idle: v.idle, unknownCount: v.unknownCount, line: v.line })),
    asks, push, feedAsks, notices, completionCheck,
    displayed: kept.flatMap((r) => r.shows ?? []), // 이 보고 글에 **실제로 나온** 사람 몫 질문·발송 경고 — orch-record --report 가 이것만 「물었음·실었음」으로 적는다
    humanTurns: { total: turns.length, shown, waiting, all: turns },
    alertPath: alert, p6, previous: prev ? { date: prev.date, userTurns: prev.userTurns, decisionsWaiting: prev.decisionsWaiting, remaining: prev.remaining.length } : null,
    weekly: { due: dowOf(today) === 1 }, unknownCount, unknownGroups: groups, lines: lines.length, text,
  }
  return { ok: true, text, json }
}

// ── 명령줄 ────────────────────────────────────────────────────────────────────
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2)
  const val = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined }
  const vals = (k) => a.flatMap((x, i) => (x === k && a[i + 1] !== undefined ? [a[i + 1]] : []))
  const nowMs = val('--now') ? Date.parse(val('--now')) : Date.now()
  if (!Number.isFinite(nowMs)) { process.stdout.write('총괄 보고 실패 — --now 시각을 읽지 못함\n'); process.exit(2) }
  let scan = null
  try { const src = val('--scan'); scan = JSON.parse(readFileSync(src && src !== '-' ? src : 0, 'utf8').replace(/^\uFEFF/, '')) } catch { scan = null }
  let handover = null
  if (val('--handover')) { try { const t = readFileSync(val('--handover'), 'utf8'); handover = t.length > MAX_READ ? null : parseHandover(t) } catch { handover = null } }
  const metrics = val('--metrics') ? loadMetrics(val('--metrics'), localDay(nowMs)) : null
  let sessions = null // 앱 창 목록(JSON 배열) — 못 읽으면 null(asks 의 window 도 null = 보내지 않는다)
  if (val('--sessions')) { try { const s = JSON.parse(readFileSync(val('--sessions'), 'utf8').replace(/^\uFEFF/, '')); sessions = Array.isArray(s) ? s : null } catch { sessions = null } }
  let out
  const seenLevel = new Set()
  const levels = vals('--level').map((x) => { const k = resolve(x).toLowerCase(); const dup = seenLevel.has(k); seenLevel.add(k); return dup ? { state: 'broken', level: 0, gen: null } : readLevelFile(x) })
  try { out = buildReport(scan, { nowMs, levels, handover, metrics, sessions }) } catch { // 마지막 방어 — 보고가 조용히 빠지지 않게
    const text = `총괄 보고 ${localDay(nowMs)} — 결론: ⚠ 보고 스크립트 내부 오류로 판정을 못 냄 · 👤 차례 1건: orch-report 확인`
    out = { ok: false, text, json: { schema: SCHEMA, ok: false, conclusion: { code: 'broken', text }, lines: 1, text } }
  }
  process.stdout.write(`${a.includes('--json') ? JSON.stringify(out.json) : out.text}\n`)
  process.exitCode = out.ok ? 0 : 2
}
