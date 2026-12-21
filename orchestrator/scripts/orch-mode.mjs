#!/usr/bin/env node
/**
 * orch-mode.mjs — 보고 주기·경보 운용 모드(`~/.orchestrator/mode.json`) 보기·바꾸기 (O5 · 2026-12-21)
 *
 * **👤 이 터미널에서 직접** 돌린다. 총괄 창·보험은 이 파일을 쓰지 않는다 — 숫자를 세어 제안만 한다(PLAN 4절 「주 1회 모드」 · 5절 O5 · references/p6-cadence.md).
 * LLM 0 · 외부 의존성 0 · 자식 프로세스 0 · 네트워크 0.
 *
 * 사용: node orch-mode.mjs show                     지금 모드 + 보고 주기 집계(읽기만)
 *       node orch-mode.mjs set weekly               주 1회 모드로(보고 = 월요일만 · 경보 = 보험 직접 확인) — 집계가 「전환 조건 충족」일 때만
 *       node orch-mode.mjs set daily                매일 모드로 복귀(보고 = 매일 · 경보 = 창 대기 루프) — 언제나 허용
 *       node orch-mode.mjs set daily --alert direct 매일 보고는 그대로 두고 경보만 보험 직접 확인으로(창 대기 루프를 못 쓰는 환경용 — alert-path.md 「알려진 한계」 1)
 *   시험 전용: 환경변수 ORCH_TEST_DIR(임시 폴더 아래 시험 폴더 안의 .orchestrator)일 때만 `--config <projects.json>` · `--now <ISO>`.
 *
 * 파일 모양: { "schema":"orch-mode/1", "report":"daily"|"weekly", "alert":"loop"|"direct", "changedAt":<ISO>, "by":"user-cli" }
 *   읽는 쪽 = alert-lib readMode(없음·깨짐·schema 다름 = 매일 모드) — 이 파일의 readModeFile 도 같은 규칙(시험이 대조한다).
 * 경로 = `~/.orchestrator/mode.json` 고정(인수로 못 바꾼다). 쓰기 = orch-record 의 경로 검사 + 임시 파일 → 이름 바꾸기(원자적).
 * `set weekly` 조건 = orch-report p6Tally 의 weeklyEligible === true(어제까지 7일 연속 기록 · 말 건 날 ≤1 · 실제 정지 푸시 ≤1(시험 푸시는 안 센다) · 결정 대기 0 · 운영 14일 뒤).
 *   하나라도 아니거나 모르면(기록 빠진 날·깨진 기록 파일 포함) 거부하고 까닭을 낸다 — 모드 파일은 그대로다.
 * 모드를 바꿔도 **앱의 예약 주기는 따로** 바꿔야 한다(출력 끝에 안내) — 이 스크립트는 예약을 만지지 않는다.
 * 종료 코드: 0 = 보여 줌·바꿈(이미 그 모드 포함) · 2 = 거부·사용법·경로 문제(모드 파일 그대로)
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadMetrics, p6Tally, localDay } from './orch-report.mjs'
import { orchRoot, checkDir, forbiddenRoots, writeAtomic } from './orch-record.mjs'
import { MODE_SCHEMA } from './alert-lib.mjs'

const fail = (code, why) => Object.assign(new Error(why), { code })
const norm = (p) => { const s = resolve(p).replace(/[\\/]+$/, ''); return process.platform === 'win32' ? s.toLowerCase() : s }
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/** 총괄 폴더(검사 통과한 실제 경로) + 러너 폴더 목록. 설정을 못 읽으면 예외 — 목록 없이는 쓰지 않는다(orch-record 와 같은 규칙). */
function openDir({ testDir = null, configPath = undefined } = {}) {
  if (testDir === null && configPath !== undefined) throw fail('EINPUT', '--config 는 시험 전용 — 운영은 정본 projects.json 만 읽음')
  const { roots, orchestratorDir } = forbiddenRoots(configPath)
  const dir = checkDir(orchRoot(testDir), roots)
  if (orchestratorDir !== null && norm(orchestratorDir) !== norm(dir)) throw fail('EORCHCONFIG', 'projects.json 의 orchestratorDir 가 총괄 폴더(~/.orchestrator)와 다름 — 쓰지 않음')
  return { dir, roots }
}

/** mode.json 읽기(읽기만) — state: absent / ok / broken. 없음·깨짐·schema 다름·모르는 값 = 매일 모드(daily·loop). alert-lib readMode 와 같은 결과여야 한다. */
export function readModeFile(dir) {
  let raw
  try { raw = readFileSync(join(dir, 'mode.json'), 'utf8') } catch (e) { return { state: e?.code === 'ENOENT' ? 'absent' : 'broken', report: 'daily', alert: 'loop', changedAt: null } }
  let m = null
  try { m = JSON.parse(raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw) } catch { m = null }
  if (!isObj(m) || m.schema !== MODE_SCHEMA) return { state: 'broken', report: 'daily', alert: 'loop', changedAt: null }
  return { state: 'ok', report: m.report === 'weekly' ? 'weekly' : 'daily', alert: m.alert === 'direct' ? 'direct' : 'loop', changedAt: typeof m.changedAt === 'string' && Number.isFinite(Date.parse(m.changedAt)) ? m.changedAt : null }
}

/** 보고 주기 집계(읽기만) — 날짜별 기록(metrics)으로 p6Tally. 오늘 결정 대기 = 오늘 기록에 적힌 값(없으면 모름). */
export function cadence(dir, nowMs) {
  const today = localDay(nowMs)
  const m = loadMetrics(join(dir, 'metrics'), today)
  const todayRec = m.records.find((r) => r.day === today)
  return { today, readable: m.readable, tally: p6Tally(m.records, { today, decisionsNow: todayRec?.decisionsWaiting ?? null, firstDay: m.firstDay }) }
}
const md = (day) => day.slice(5)
const MODE_TEXT = { 'daily/loop': '매일 보고 · 경보 = 창 대기 루프 + 보험 2시간', 'daily/direct': '매일 보고 · 경보 = 보험 직접 확인(1시간)', 'weekly/direct': '주 1회 보고(월요일) · 경보 = 보험 직접 확인(1시간)', 'weekly/loop': '주 1회 보고(월요일) · 경보 = 창 대기 루프(손으로 고친 조합 — set weekly 로 다시 맞추기를 권함)' }
const modeText = (m) => MODE_TEXT[`${m.report}/${m.alert}`]
/** 예약 주기 안내(고정 문장) — 모드 파일과 앱의 예약은 따로 바뀐다. */
const GUIDE = {
  'weekly/direct': '앱에서 예약 주기도 바꾸세요: 「총괄 경보 보험」 2시간 → 1시간마다 · 「총괄 매일 보고」 매일 → 월요일만(08:30)',
  'daily/loop': '앱에서 예약 주기도 바꾸세요: 「총괄 경보 보험」 1시간 → 2시간마다 · 「총괄 매일 보고」 월요일만 → 매일(08:30)',
  'daily/direct': '앱에서 예약 주기도 바꾸세요: 「총괄 경보 보험」 2시간 → 1시간마다 · 「총괄 매일 보고」는 매일(08:30) 그대로',
}
function cadenceLines(c) {
  const t = c.tally
  const out = [`보고 주기 집계(P6) 최근 7일(${md(t.window.from)}~${md(t.window.to)}): 말 건 날 ${t.talkedDays} · 실제 정지 푸시 ${t.realStopPushes}(시험 ${t.testPushes} 제외) · 결정 대기 0인 날 ${t.decisionZeroDays}/7 · 운영 ${t.operatedDays === null ? '일수 모름' : `${t.operatedDays}일째`}`]
  out.push(t.weeklyEligible === true ? '  → 주 1회 전환: 조건 충족' : t.weeklyEligible === false ? `  → 주 1회 전환: 아직 아님 — ${t.notEligibleWhy.join(' · ')}` : `  → 주 1회 전환: 판단 보류 — ${t.weeklyEligible.why}(모르는 날은 0 으로 세지 않는다)`)
  out.push(t.returnSignal === true ? `  → 매일 복귀 신호: 있음(이번 주 실제 정지 푸시 ${t.weekPushes} · 지금 결정 대기 ${t.decisionsNow ?? '모름'})` : t.returnSignal === false ? '  → 매일 복귀 신호: 없음' : '  → 매일 복귀 신호: 모름(이번 주 기록 일부 없음)')
  return out
}

/** show — 읽기만. */
export function showMode({ testDir = null, configPath = undefined, nowMs = Date.now() } = {}) {
  if (!Number.isFinite(nowMs)) throw fail('EINPUT', '--now 시각을 읽지 못함')
  const { dir } = openDir({ testDir, configPath })
  const mode = readModeFile(dir); const c = cadence(dir, nowMs)
  const note = mode.state === 'absent' ? ' (mode.json 없음 → 매일 모드)' : mode.state === 'broken' ? ' (⚠ mode.json 을 못 읽거나 모양이 다름 → 매일 모드로 읽힌다)' : mode.changedAt ? ` (바꾼 때 ${mode.changedAt})` : ''
  return { ok: true, dir, mode, cadence: c, lines: [`총괄 모드 — 지금: ${modeText(mode)}${note}`, ...cadenceLines(c)] }
}

/**
 * set — report = 'weekly' | 'daily' · alert = 'loop' | 'direct' | null(기본: weekly → direct · daily → loop).
 * weekly 는 집계가 「전환 조건 충족」일 때만(아니면 code EREFUSED + 까닭 · 파일 그대로) · daily 는 언제나.
 */
export function setMode(report, { alert = null, testDir = null, configPath = undefined, nowMs = Date.now() } = {}) {
  if (!Number.isFinite(nowMs)) throw fail('EINPUT', '--now 시각을 읽지 못함')
  if (report !== 'weekly' && report !== 'daily') throw fail('EINPUT', 'set weekly 또는 set daily')
  if (alert !== null && !(report === 'daily' && (alert === 'loop' || alert === 'direct'))) throw fail('EINPUT', '--alert 는 set daily 에서만(loop · direct) — 주 1회 모드의 경보는 늘 보험 직접 확인')
  const { dir, roots } = openDir({ testDir, configPath })
  const before = readModeFile(dir); const c = cadence(dir, nowMs)
  const after = { report, alert: report === 'weekly' ? 'direct' : alert ?? 'loop' }
  if (report === 'weekly' && c.tally.weeklyEligible !== true) {
    const why = c.tally.weeklyEligible === false ? c.tally.notEligibleWhy.join(' · ') : `판단 보류 — ${c.tally.weeklyEligible.why}`
    throw Object.assign(fail('EREFUSED', `주 1회 전환 거부 — ${why}`), { lines: [`거부 — 주 1회 전환 조건이 아직 아님: ${why}`, ...cadenceLines(c), `모드는 그대로: ${modeText(before)}`] })
  }
  const same = before.state === 'ok' && before.report === after.report && before.alert === after.alert
  if (!same) writeAtomic(dir, join(dir, 'mode.json'), `${JSON.stringify({ schema: MODE_SCHEMA, report: after.report, alert: after.alert, changedAt: new Date(nowMs).toISOString(), by: 'user-cli' }, null, 2)}\n`, roots)
  const lines = [same ? `이미 그 모드 — ${modeText(after)}(파일 그대로)` : `바꿈: ${modeText(before)} → ${modeText(after)}`, GUIDE[`${after.report}/${after.alert}`]]
  if (report === 'weekly' && c.tally.returnSignal === true) lines.push(`⚠ 매일 복귀 신호가 이미 있다(이번 주 실제 정지 푸시 ${c.tally.weekPushes}) — 다시 살펴보세요`)
  return { ok: true, dir, changed: !same, before, after, cadence: c, lines }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let r
  try {
    const a = process.argv.slice(2); const testDir = process.env.ORCH_TEST_DIR || null
    const pos = []; const o = {}
    for (let i = 0; i < a.length; i++) {
      if (!a[i].startsWith('--')) { pos.push(a[i]); continue }
      if (!['--alert', '--config', '--now'].includes(a[i]) || a[i + 1] === undefined || Object.hasOwn(o, a[i])) throw fail('EINPUT', '사용: orch-mode.mjs show | set weekly | set daily [--alert direct]')
      if (a[i] !== '--alert' && testDir === null) throw fail('EINPUT', `${a[i]} 는 시험 전용(ORCH_TEST_DIR 일 때만)`)
      o[a[i]] = a[++i]
    }
    const opts = { testDir, configPath: o['--config'] !== undefined ? resolve(o['--config']) : undefined, nowMs: o['--now'] !== undefined ? Date.parse(o['--now']) : Date.now() }
    if (pos[0] === 'show' && pos.length === 1 && o['--alert'] === undefined) r = showMode(opts)
    else if (pos[0] === 'set' && pos.length === 2) r = setMode(pos[1], { ...opts, alert: o['--alert'] ?? null })
    else throw fail('EINPUT', '사용: orch-mode.mjs show | set weekly | set daily [--alert direct]')
  } catch (e) { r = { ok: false, lines: Array.isArray(e?.lines) ? e.lines : [`거부 — ${String(e?.message ?? e).split('\n')[0].slice(0, 200)}`] } }
  process.stdout.write(`${r.lines.join('\n')}\n`)
  process.exitCode = r.ok ? 0 : 2
}
