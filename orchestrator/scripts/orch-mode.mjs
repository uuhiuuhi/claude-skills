#!/usr/bin/env node
/**
 * orch-mode.mjs — 보고 주기·경보 운용 모드(`~/.orchestrator/mode.json`) 보기·바꾸기 (O5 · 2026-12-21)
 *
 * **👤 이 터미널에서 직접** 돌린다. 총괄 창·보험은 이 파일을 쓰지 않는다 — 숫자를 세어 제안만 한다(PLAN 4절 「주 1회 모드」 · 5절 O5 · references/p6-cadence.md).
 * LLM 0 · 외부 의존성 0 · 자식 프로세스 0 · 네트워크 0.
 *
 * 사용: node orch-mode.mjs show                     지금 모드 + 보고 주기 집계(읽기만 — Claude 창 안에서도 된다)
 *       node orch-mode.mjs set weekly               주 1회 모드로(보고 = 월요일만 · 경보 = 보험 직접 확인) — 집계가 「전환 조건 충족」일 때만
 *       node orch-mode.mjs set daily                매일 모드로 복귀(보고 = 매일 · 경보 = 창 대기 루프) — 언제나 허용
 *   시험 전용: 환경변수 ORCH_TEST_DIR(임시 폴더 아래 시험 폴더 안의 .orchestrator)일 때만 `--config <projects.json>` · `--now <ISO>`.
 *
 * **`set` 은 Claude 창 안에서는 거부한다**(O5 2차): 환경변수 `CLAUDECODE` 가 있으면(Claude Code 가 자기 창의 명령에 붙이는 표시) 쓰지 않고 「터미널에서 👤 이 직접」을 낸다.
 *   총괄 창·보험·다른 창이 예약 지시문을 어기고 이 명령을 불러도 모드가 바뀌지 않게 하는 문턱이다 — **사람 확인(인증)은 아니다**: 그 표시가 없는 터미널에서 돌리면 누구든 바꿀 수 있다.
 * 유효한 조합은 둘뿐: 매일 = daily·loop / 주 1회 = weekly·direct(이 스크립트는 그 둘만 쓴다 · 판독 = alert-lib readModeFile 하나 — 경보 길과 같은 검증).
 *
 * 파일 모양: { "schema":"orch-mode/1", "report":"daily"|"weekly", "alert":"loop"|"direct", "changedAt":<ISO>, "by":"terminal" }
 *   by = 「터미널에서 돌린 orch-mode 가 썼다」는 표시일 뿐 — 누가 돌렸는지 검증한 값이 아니다.
 * 경로 = `~/.orchestrator/mode.json` 고정(인수로 못 바꾼다). 쓰기 = orch-record 의 경로 검사 + 임시 파일 → 이름 바꾸기(원자적).
 * `set weekly` 조건 = orch-report p6Tally 의 weeklyEligible === true(어제까지 7일 연속 기록 · 말 건 날 ≤1 · 실제 정지 푸시 ≤1(시험 푸시는 안 센다) · 결정 대기 0 · 운영 14일 뒤).
 *   **실제 정지 푸시 수는 날짜별 기록(아침 보고 때 적힌 값)이 아니라 경보 기록(alerts.log)에서 그 7일을 날짜별로 다시 센다**(alert-lib dailyPushes — 아침 보고 뒤에 나간 푸시가 빠지지 않게).
 *   경보 기록이 하루라도 덮지 못하면(기록 없음·손상·격리·그 날 시작보다 늦게 시작) 그날은 모름 → 거부 + 까닭.
 *   하나라도 아니거나 모르면(기록 빠진 날·깨진 기록 파일 포함) 거부하고 까닭을 낸다 — 모드 파일은 그대로다.
 * 모드를 바꿔도 **앱의 예약 주기는 따로** 바꿔야 한다(출력 끝에 안내) — 이 스크립트는 예약을 만지지 않는다.
 * 종료 코드: 0 = 보여 줌·바꿈(이미 그 모드 포함) · 2 = 거부·사용법·경로 문제(모드 파일 그대로)
 */
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadMetrics, overlayPushes, p6Tally, localDay, addDays } from './orch-report.mjs'
import { orchRoot, checkDir, forbiddenRoots, writeAtomic } from './orch-record.mjs'
import { MODE_SCHEMA, MODE_PAIRS, readModeFile, openContext, dailyPushes } from './alert-lib.mjs'

export { readModeFile } // mode.json 판독기는 alert-lib 의 것 하나(없음 = absent · 무효(조합 틀림 포함) = broken → 매일 모드)
const fail = (code, why) => Object.assign(new Error(why), { code })
const norm = (p) => { const s = resolve(p).replace(/[\\/]+$/, ''); return process.platform === 'win32' ? s.toLowerCase() : s }

/** 총괄 폴더(검사 통과한 실제 경로) + 러너 폴더 목록. 설정을 못 읽으면 예외 — 목록 없이는 쓰지 않는다(orch-record 와 같은 규칙). */
function openDir({ testDir = null, configPath = undefined } = {}) {
  if (testDir === null && configPath !== undefined) throw fail('EINPUT', '--config 는 시험 전용 — 운영은 정본 projects.json 만 읽음')
  const { roots, orchestratorDir } = forbiddenRoots(configPath)
  const dir = checkDir(orchRoot(testDir), roots)
  if (orchestratorDir !== null && norm(orchestratorDir) !== norm(dir)) throw fail('EORCHCONFIG', 'projects.json 의 orchestratorDir 가 총괄 폴더(~/.orchestrator)와 다름 — 쓰지 않음')
  return { dir, roots }
}

/**
 * 보고 주기 집계(읽기만) — 날짜별 기록(metrics) + **경보 기록에서 날짜별로 다시 센 푸시 수**(pushes = alert-lib dailyPushes 결과 · 오늘-7 … 오늘)로 p6Tally.
 * 푸시 칸은 경보 기록의 값이 이긴다(그 날을 덮지 못하면 모름 — 날짜별 기록에 적힌 수로 채우지 않는다). 오늘 결정 대기 = 오늘 기록에 적힌 값(없으면 모름).
 * pushUnknown = 최근 7일(어제까지) 중 경보 기록으로 푸시 수를 못 센 날.
 */
export function cadence(dir, nowMs, pushes = null) {
  const today = localDay(nowMs)
  const m = loadMetrics(join(dir, 'metrics'), today)
  const todayRec = m.records.find((r) => r.day === today)
  const tally = p6Tally(overlayPushes(m.records, pushes), { today, decisionsNow: todayRec?.decisionsWaiting ?? null, firstDay: m.firstDay })
  const win = Array.from({ length: 7 }, (_, i) => addDays(today, i - 7))
  return { today, readable: m.readable, tally, pushUnknown: pushes ? win.filter((d) => !pushes[d]) : win }
}
/** 경보 기록에서 오늘-7 … 오늘의 날짜별 확정 푸시 수(읽기만 · 경보 길과 같은 총괄 폴더 검사). */
function pushesOf({ testDir, configPath, nowMs }) {
  const ctx = openContext({ testDir: testDir ?? undefined, configPath, now: nowMs, env: {} })
  const today = localDay(nowMs)
  return dailyPushes(ctx, addDays(today, -7), today)
}
const md = (day) => day.slice(5)
const MODE_TEXT = { daily: '매일 보고 · 경보 = 창 대기 루프 + 보험 2시간', weekly: '주 1회 보고(월요일) · 경보 = 보험 직접 확인(1시간)' }
const modeText = (m) => MODE_TEXT[m.report]
/** 예약 주기 안내(고정 문장) — 모드 파일과 앱의 예약은 따로 바뀐다. */
const GUIDE = {
  weekly: '앱에서 예약 주기도 바꾸세요: 「총괄 경보 보험」 2시간 → 1시간마다 · 「총괄 매일 보고」 매일 → 월요일만(08:30)',
  daily: '앱에서 예약 주기도 바꾸세요: 「총괄 경보 보험」 1시간 → 2시간마다 · 「총괄 매일 보고」 월요일만 → 매일(08:30)',
}
const pushWhy = (c) => (c.pushUnknown.length ? `경보 기록(alerts.log)으로 실제 정지 푸시를 못 센 날 ${c.pushUnknown.length}일(${c.pushUnknown.slice(0, 3).map(md).join('·')}${c.pushUnknown.length > 3 ? '…' : ''} — 기록 없음·손상·격리·그 날보다 늦게 시작)` : null)
function cadenceLines(c) {
  const t = c.tally
  const out = [`보고 주기 집계(P6) 최근 7일(${md(t.window.from)}~${md(t.window.to)}): 말 건 날 ${t.talkedDays} · 실제 정지 푸시 ${t.realStopPushes}(시험 ${t.testPushes} 제외 · 경보 기록에서 다시 셈) · 결정 대기 0인 날 ${t.decisionZeroDays}/7 · 운영 ${t.operatedDays === null ? '일수 모름' : `${t.operatedDays}일째`}`]
  if (pushWhy(c)) out.push(`  ⚠ ${pushWhy(c)}`)
  out.push(t.weeklyEligible === true ? '  → 주 1회 전환: 조건 충족' : t.weeklyEligible === false ? `  → 주 1회 전환: 아직 아님 — ${t.notEligibleWhy.join(' · ')}` : `  → 주 1회 전환: 판단 보류 — ${t.weeklyEligible.why}(모르는 날은 0 으로 세지 않는다)`)
  out.push(t.returnSignal === true ? `  → 매일 복귀 신호: 있음(이번 주 실제 정지 푸시 ${t.weekPushes} · 지금 결정 대기 ${t.decisionsNow ?? '모름'})` : t.returnSignal === false ? '  → 매일 복귀 신호: 없음' : '  → 매일 복귀 신호: 모름(이번 주 기록 일부 없음)')
  return out
}

/** show — 읽기만. */
export function showMode({ testDir = null, configPath = undefined, nowMs = Date.now() } = {}) {
  if (!Number.isFinite(nowMs)) throw fail('EINPUT', '--now 시각을 읽지 못함')
  const { dir } = openDir({ testDir, configPath })
  const mode = readModeFile(dir); const c = cadence(dir, nowMs, pushesOf({ testDir, configPath, nowMs }))
  const note = mode.state === 'absent' ? ' (mode.json 없음 → 매일 모드)' : mode.state === 'broken' ? ` (⚠ mode.json 무효 — ${mode.why} → 매일 모드로 읽힌다 · set daily 또는 set weekly 로 다시 쓴다)` : mode.changedAt ? ` (바꾼 때 ${mode.changedAt})` : ''
  return { ok: true, dir, mode, cadence: c, lines: [`총괄 모드 — 지금: ${modeText(mode)}${note}`, ...cadenceLines(c)] }
}

/**
 * set — report = 'weekly'(경보 = 보험 직접 확인) | 'daily'(경보 = 창 대기 루프). 유효한 조합은 이 둘뿐이다.
 * **Claude 창 안에서는 거부**(env.CLAUDECODE 가 있으면 code ECLAUDE · 파일 그대로 — 총괄 창·보험이 불러도 안 바뀐다 · 사람 확인은 아니다).
 * weekly 는 집계가 「전환 조건 충족」일 때만(아니면 code EREFUSED + 까닭 · 파일 그대로) · daily 는 언제나.
 *   실제 정지 푸시는 경보 기록에서 그 7일을 다시 센다 — 하루라도 못 세면(모름) 거부.
 */
export function setMode(report, { testDir = null, configPath = undefined, nowMs = Date.now(), env = process.env } = {}) {
  if (!Number.isFinite(nowMs)) throw fail('EINPUT', '--now 시각을 읽지 못함')
  if (report !== 'weekly' && report !== 'daily') throw fail('EINPUT', 'set weekly 또는 set daily')
  if (env?.CLAUDECODE !== undefined) throw fail('ECLAUDE', 'Claude 창 안에서는 바꿀 수 없음 — 터미널에서 👤 이 직접 돌린다(show 는 여기서도 된다)')
  const { dir, roots } = openDir({ testDir, configPath })
  const before = readModeFile(dir); const c = cadence(dir, nowMs, pushesOf({ testDir, configPath, nowMs }))
  const after = { report, alert: MODE_PAIRS[report] }
  if (report === 'weekly' && (c.tally.weeklyEligible !== true || c.pushUnknown.length)) {
    const base = c.tally.weeklyEligible === true ? null : c.tally.weeklyEligible === false ? c.tally.notEligibleWhy.join(' · ') : `판단 보류 — ${c.tally.weeklyEligible.why}`
    const why = [base, pushWhy(c)].filter(Boolean).join(' · ')
    throw Object.assign(fail('EREFUSED', `주 1회 전환 거부 — ${why}`), { lines: [`거부 — 주 1회 전환 조건이 아직 아님: ${why}`, ...cadenceLines(c), `모드는 그대로: ${modeText(before)}`] })
  }
  const same = before.state === 'ok' && before.report === after.report && before.alert === after.alert
  if (!same) writeAtomic(dir, join(dir, 'mode.json'), `${JSON.stringify({ schema: MODE_SCHEMA, report: after.report, alert: after.alert, changedAt: new Date(nowMs).toISOString(), by: 'terminal' }, null, 2)}\n`, roots)
  const lines = [same ? `이미 그 모드 — ${modeText(after)}(파일 그대로)` : `바꿈: ${modeText(before)}${before.state === 'broken' ? '(무효 파일이라 매일 모드로 읽히던 것)' : ''} → ${modeText(after)}`, GUIDE[after.report]]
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
      if (!['--config', '--now'].includes(a[i]) || a[i + 1] === undefined || Object.hasOwn(o, a[i])) throw fail('EINPUT', '사용: orch-mode.mjs show | set weekly | set daily')
      if (testDir === null) throw fail('EINPUT', `${a[i]} 는 시험 전용(ORCH_TEST_DIR 일 때만)`)
      o[a[i]] = a[++i]
    }
    const opts = { testDir, configPath: o['--config'] !== undefined ? resolve(o['--config']) : undefined, nowMs: o['--now'] !== undefined ? Date.parse(o['--now']) : Date.now() }
    if (pos[0] === 'show' && pos.length === 1) r = showMode(opts)
    else if (pos[0] === 'set' && pos.length === 2) r = setMode(pos[1], opts) // env = 이 프로세스의 환경 — CLAUDECODE 가 있으면 거부
    else throw fail('EINPUT', '사용: orch-mode.mjs show | set weekly | set daily')
  } catch (e) { r = { ok: false, lines: Array.isArray(e?.lines) ? e.lines : [`거부 — ${String(e?.message ?? e).split('\n')[0].slice(0, 200)}`] } }
  process.stdout.write(`${r.lines.join('\n')}\n`)
  process.exitCode = r.ok ? 0 : 2
}
