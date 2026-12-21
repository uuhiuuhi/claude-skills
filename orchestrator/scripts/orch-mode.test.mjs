// orch-mode.test.mjs — O5 시험: mode.json 보기·바꾸기(👤 터미널 전용) · P6 가짜 기록(7일 경계 · 시험 푸시 제외 · 14일 전 전환 거부 · 주중 복귀 · 깨진 기록 거부)
// 실행: node --test orchestrator/scripts/orch-mode.test.mjs     (전부 임시 폴더 — 진짜 ~/.orchestrator 는 건드리지 않는다)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { showMode, setMode, readModeFile, cadence } from './orch-mode.mjs'
import { addDays, p6Tally, loadMetrics } from './orch-report.mjs'
import * as A from './alert-lib.mjs'

process.env.TZ = 'Asia/Seoul'
const HERE = dirname(fileURLToPath(import.meta.url))
const MODE = join(HERE, 'orch-mode.mjs')
const NOW = Date.parse('2026-12-23T09:00:00+09:00') // 수요일(주중)
const TODAY = '2026-12-23'
const iso = (ms) => new Date(ms).toISOString()
const ROOT = realpathSync.native(mkdtempSync(join(tmpdir(), 'orch-mode-test-')))
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* 임시 폴더 */ } })

// 가짜 러너 폴더(총괄이 쓰면 안 되는 곳) + 그것을 가리키는 projects.json
const STATE = join(ROOT, 'runner', '.fake-auto'); const CLONE = join(ROOT, 'runner', 'clone')
mkdirSync(STATE, { recursive: true }); mkdirSync(CLONE, { recursive: true })
const CONFIG = join(ROOT, 'projects.json')
writeFileSync(CONFIG, JSON.stringify({ schema: 'orch-projects/1', projects: [{ id: 'fake', name: 'Fake', clone: CLONE, state: STATE }] }))

const newDir = (name) => { const d = join(ROOT, name, '.orchestrator'); mkdirSync(d, { recursive: true }); return d }
const QUIET = { userTurns: 0, realStopPushes: 0, testPushes: 0, decisionsWaiting: 0 }
/** 날짜별 기록 쓰기 — days = { 'YYYY-MM-DD': p6 | '깨진 글' } */
function metrics(dir, days) {
  mkdirSync(join(dir, 'metrics'), { recursive: true })
  for (const [day, p6] of Object.entries(days)) writeFileSync(join(dir, 'metrics', `${day}.json`), typeof p6 === 'string' ? p6 : JSON.stringify({ schema: 'orch-metrics/1', day, p6 }))
}
/** 오늘-back … 오늘-1 의 조용한 기록(over 로 날짜별 덮어쓰기 · null 이면 그날 빠짐) */
function quietDays(back, over = {}) {
  const out = {}
  for (let i = back; i >= 1; i--) { const d = addDays(TODAY, -i); if (over[d] === null) continue; out[d] = { ...QUIET, ...over[d] } }
  return out
}
const opts = (dir, extra = {}) => ({ testDir: dir, configPath: CONFIG, nowMs: NOW, env: {}, ...extra }) // env {} = 터미널(Claude 창 표시 CLAUDECODE 없음)
const dayAt = (day, h = 8) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, h).getTime() }
/**
 * 경보 기록(alerts.log) — 실제 정지 푸시 수의 정본(O5 2차: 날짜별 기록의 아침 값이 아니라 여기서 날짜별로 다시 센다).
 * 첫 줄 = 오늘-since 일 0시 직전의 인계(그날부터 기록이 덮는다) · pushes = { 'YYYY-MM-DD': { real, test } }(그날 08시 무렵 확정된 발송) · extra = 끝에 붙일 줄.
 */
function alog(dir, pushes = {}, { since = 25, extra = [] } = {}) {
  const lines = [{ at: iso(dayAt(addDays(TODAY, -since), 0) - 60000), type: 'takeover', gen: 1, owner: 'w1' }]
  let n = 0
  for (const [day, c] of Object.entries(pushes)) for (const [kind, count] of [['real', c.real ?? 0], ['test', c.test ?? 0]]) for (let i = 0; i < count; i++) {
    const s = { type: 'send', sendId: `s-${++n}`, mode: kind === 'test' ? 'test' : 'single', ...(kind === 'test' ? { test: true } : { stop: true }), events: [`e-${n}`], keys: [`k-${n}`] }
    const at = iso(dayAt(day) + n * 1000)
    lines.push({ at, ...s, status: 'requested', pending: true, attempt: 'a', actor: 'owner:w1:1' }, { at, ...s, status: 'requested', actor: 'owner:w1:1' })
  }
  writeFileSync(join(dir, 'alerts.log'), `${[...lines, ...extra].map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')}\n`)
}
const modeFile = (dir) => JSON.parse(readFileSync(join(dir, 'mode.json'), 'utf8'))
const refusal = (fn) => { try { fn(); return null } catch (e) { return e } }
const tree = (dir) => { const out = []; const walk = (d, rel) => { for (const e of readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(join(d, e.name), r); else out.push(r) } }; walk(dir, ''); return out.sort() }
const FAKE_HOME = join(ROOT, 'fake-home'); mkdirSync(FAKE_HOME, { recursive: true })
const cli = (args, { dir = null, claude = false } = {}) => {
  const e = { ...process.env, TZ: 'Asia/Seoul', USERPROFILE: FAKE_HOME, HOME: FAKE_HOME }
  delete e.ORCH_TEST_DIR; if (dir !== null) e.ORCH_TEST_DIR = dir
  delete e.CLAUDECODE; if (claude) e.CLAUDECODE = '1' // 기본 = 터미널(이 시험을 Claude 창이 돌려도) · claude:true = Claude 창 안
  return spawnSync(process.execPath, [MODE, ...args], { encoding: 'utf8', windowsHide: true, env: e })
}

test('show — 읽기만: mode.json 이 없으면 매일 모드 · 집계 줄 · 아무것도 만들지 않는다', () => {
  const dir = newDir('show'); metrics(dir, quietDays(20)); alog(dir)
  const before = tree(dir)
  const r = showMode(opts(dir))
  assert.equal(r.ok, true); assert.deepEqual([r.mode.state, r.mode.report, r.mode.alert], ['absent', 'daily', 'loop'])
  assert.match(r.lines[0], /^총괄 모드 — 지금: 매일 보고 · 경보 = 창 대기 루프 \+ 보험 2시간 \(mode\.json 없음 → 매일 모드\)$/)
  assert.match(r.lines[1], /^보고 주기 집계\(P6\) 최근 7일\(12-16~12-22\): 말 건 날 0 · 실제 정지 푸시 0\(시험 0 제외 · 경보 기록에서 다시 셈\) · 결정 대기 0인 날 7\/7 · 운영 20일째$/)
  assert.match(r.lines[2], /주 1회 전환: 조건 충족/); assert.match(r.lines[3], /매일 복귀 신호: 모름/, '오늘 기록이 아직 없으면 0 이 아니라 모름')
  assert.deepEqual(tree(dir), before, 'show 는 쓰기 0')
  assert.equal(showMode({ ...opts(dir), env: { CLAUDECODE: '1' } }).ok, true, 'show 는 Claude 창 안에서도 된다(읽기만)')
  writeFileSync(join(dir, 'mode.json'), '{ 깨짐')
  assert.match(showMode(opts(dir)).lines[0], /⚠ mode\.json 무효 — JSON 으로 읽히지 않음 → 매일 모드로 읽힌다/); assert.equal(readFileSync(join(dir, 'mode.json'), 'utf8'), '{ 깨짐')
  // 경보 기록이 없으면 푸시 수는 모름 — 날짜별 기록에 0 이 적혀 있어도 「조건 충족」이라 하지 않는다
  const bare = newDir('show-nolog'); metrics(bare, quietDays(20))
  const s = showMode(opts(bare))
  assert.match(s.lines[2], /^ {2}⚠ 경보 기록\(alerts\.log\)으로 실제 정지 푸시를 못 센 날 7일\(12-16·12-17·12-18…/); assert.match(s.lines[3], /주 1회 전환: 판단 보류 — 기록 0\/7일/); assert.deepEqual(tree(bare).filter((f) => !f.startsWith('metrics/')), [])
})

test('set weekly — 7일 경계: 어제까지 7일이 모두 있어야 한다 · 하루 빠지면 거부(모르는 날을 0 으로 세지 않음) · 창 밖 날은 상관없음', () => {
  const ok = newDir('week-ok'); metrics(ok, quietDays(20, { [addDays(TODAY, -8)]: null })); alog(ok) // 창(오늘-7…어제) 밖의 하루가 빠진 것은 상관없다
  const r = setMode('weekly', opts(ok))
  assert.equal(r.changed, true); assert.deepEqual(modeFile(ok), { schema: 'orch-mode/1', report: 'weekly', alert: 'direct', changedAt: iso(NOW), by: 'terminal' })
  assert.match(r.lines[0], /^바꿈: 매일 보고 · 경보 = 창 대기 루프 \+ 보험 2시간 → 주 1회 보고\(월요일\) · 경보 = 보험 직접 확인\(1시간\)$/)
  assert.equal(r.lines[1], '앱에서 예약 주기도 바꾸세요: 「총괄 경보 보험」 2시간 → 1시간마다 · 「총괄 매일 보고」 매일 → 월요일만(08:30)')
  assert.deepEqual(tree(ok).filter((f) => !f.startsWith('metrics/')), ['alerts.log', 'mode.json'], '임시 파일이 남지 않는다')
  assert.deepEqual(A.readMode(A.openContext({ testDir: ok, configPath: CONFIG, now: NOW })), { report: 'weekly', alert: 'direct' }, '읽는 쪽(alert-lib)이 그대로 읽는다')
  for (const back of [1, 4, 7]) { // 창 안의 하루(어제 · 가운데 · 가장 앞)가 빠지면 거부
    const dir = newDir(`week-miss-${back}`); metrics(dir, quietDays(20, { [addDays(TODAY, -back)]: null })); alog(dir)
    const e = refusal(() => setMode('weekly', opts(dir)))
    assert.equal(e?.code, 'EREFUSED', `오늘-${back}`); assert.match(e.message, /판단 보류 — 기록 6\/7일/); assert.equal(existsSync(join(dir, 'mode.json')), false)
    assert.match(e.lines[0], /^거부 — 주 1회 전환 조건이 아직 아님: 판단 보류 — 기록 6\/7일$/); assert.match(e.lines.at(-1), /^모드는 그대로: 매일 보고/)
  }
  const none = newDir('week-none')
  assert.equal(refusal(() => setMode('weekly', opts(none)))?.code, 'EREFUSED', '기록 폴더가 없으면 거부'); assert.deepEqual(tree(none), [])
})

test('실제 정지 푸시의 출처 = 경보 기록(2차 sol·astra high) — 아침 기록값이 0 이어도 그날 오후 푸시를 센다 · 기록이 하루라도 덮지 못하면 모름 = 거부 + 사유', () => {
  const d1 = addDays(TODAY, -1); const d3 = addDays(TODAY, -3)
  // 날짜별 기록(아침 보고 때 적힌 값)은 전부 0 — 그런데 경보 기록에는 그 뒤에 나간 실제 정지 푸시가 2건
  const late = newDir('src-late'); metrics(late, quietDays(20)); alog(late, { [d1]: { real: 1 }, [d3]: { real: 1, test: 2 } })
  const e = refusal(() => setMode('weekly', opts(late)))
  assert.equal(e?.code, 'EREFUSED'); assert.match(e.message, /실제 정지 푸시 2건/); assert.equal(existsSync(join(late, 'mode.json')), false)
  assert.deepEqual([e.lines.some((l) => /실제 정지 푸시 2\(시험 2 제외 · 경보 기록에서 다시 셈\)/.test(l))], [true])
  // 거꾸로: 날짜별 기록에 잘못 적힌 큰 수가 있어도 경보 기록이 0 이면 0(정본은 경보 기록)
  const wrong = newDir('src-wrong'); metrics(wrong, quietDays(20, { [d1]: { realStopPushes: 5 } })); alog(wrong)
  assert.equal(setMode('weekly', opts(wrong)).changed, true)
  // 경보 기록이 창의 앞쪽 날을 덮지 못함(첫 줄이 오늘-3 부터) → 그 앞 4일은 모름
  const short = newDir('src-short'); metrics(short, quietDays(20)); alog(short, {}, { since: 3 })
  const e2 = refusal(() => setMode('weekly', opts(short)))
  assert.equal(e2?.code, 'EREFUSED'); assert.match(e2.message, /판단 보류 — 기록 3\/7일 · 경보 기록\(alerts\.log\)으로 실제 정지 푸시를 못 센 날 4일\(12-16·12-17·12-18…/); assert.equal(existsSync(join(short, 'mode.json')), false)
  // 창 안에서 기록이 격리·복구됨(깨진 줄에 발송이 있었을 수 있다) → 복구한 날까지는 모름
  const rec = newDir('src-recovered'); metrics(rec, quietDays(20)); alog(rec, {}, { extra: [{ at: iso(dayAt(d3, 15)), type: 'log-recovered', from: 'damaged', corrupt: 1, kept: 3, quarantine: 'alerts.log.quarantine-20261220150000' }] })
  assert.match(refusal(() => setMode('weekly', opts(rec))).message, /못 센 날 5일/)
  // 기록 손상(깨진 줄) · 기록 없음 → 전부 모름
  const bad = newDir('src-damaged'); metrics(bad, quietDays(20)); alog(bad, {}, { extra: ['{ 깨진 줄'] })
  assert.match(refusal(() => setMode('weekly', opts(bad))).message, /못 센 날 7일/)
  const none = newDir('src-nolog'); metrics(none, quietDays(20))
  assert.match(refusal(() => setMode('weekly', opts(none))).message, /못 센 날 7일/); assert.equal(existsSync(join(none, 'mode.json')), false)
  // alert-lib dailyPushes 그대로: 덮지 못한 날 = null(0 이 아니다) · 덮은 날 = 날짜별 { real, test }
  const ctx = A.openContext({ testDir: late, configPath: CONFIG, now: NOW })
  const got = A.dailyPushes(ctx, addDays(TODAY, -27), addDays(TODAY, 1))
  assert.deepEqual([got[addDays(TODAY, -27)], got[addDays(TODAY, -26)], got[addDays(TODAY, -25)], got[d3], got[d1], got[TODAY], got[addDays(TODAY, 1)]], [null, null, { real: 0, test: 0 }, { real: 1, test: 2 }, { real: 1, test: 0 }, { real: 0, test: 0 }, null])
  assert.deepEqual(tree(late).filter((f) => !f.startsWith('metrics/')), ['alerts.log'], '읽기만 — 잠금·사건 파일을 만들지 않는다')
})

test('set weekly — 시험 푸시는 세지 않는다 · 실제 정지 푸시 ≤1 · 말 건 날 ≤1 · 결정 대기 0', () => {
  const d1 = addDays(TODAY, -1); const d3 = addDays(TODAY, -3); const d5 = addDays(TODAY, -5)
  // 시험 푸시만 잔뜩(월요일 시험 경보 등) + 실제 1건 + 말 건 날 1일 = 조건 충족
  const tests = newDir('p6-tests'); metrics(tests, quietDays(20, { [d5]: { userTurns: 4 } })); alog(tests, { [d1]: { test: 3 }, [d3]: { test: 2, real: 1 } })
  const r = setMode('weekly', opts(tests))
  assert.equal(r.after.report, 'weekly'); assert.equal(r.cadence.tally.testPushes, 5); assert.equal(r.cadence.tally.realStopPushes, 1)
  const cases = [
    ['p6-push2', {}, { [d1]: { real: 1 }, [d3]: { real: 1 } }, /실제 정지 푸시 2건/],
    ['p6-talk2', { [d1]: { userTurns: 1 }, [d5]: { userTurns: 2 } }, {}, /말 건 날 2일/],
    ['p6-wait', { [d3]: { decisionsWaiting: 1 } }, {}, /결정 대기 있던 날 1일/],
  ]
  for (const [name, over, pushes, why] of cases) {
    const dir = newDir(name); metrics(dir, quietDays(20, over)); alog(dir, pushes)
    const e = refusal(() => setMode('weekly', opts(dir)))
    assert.equal(e?.code, 'EREFUSED', name); assert.match(e.message, why); assert.equal(existsSync(join(dir, 'mode.json')), false)
  }
})

test('set weekly — 운영 14일 전에는 거부(첫 날짜별 기록 기준) · 14일째부터 허용', () => {
  const young = newDir('age-10'); metrics(young, quietDays(10)); alog(young)
  const e = refusal(() => setMode('weekly', opts(young)))
  assert.equal(e?.code, 'EREFUSED'); assert.match(e.message, /운영 10일째\(14일 뒤부터 판단\)/); assert.equal(existsSync(join(young, 'mode.json')), false)
  const d13 = newDir('age-13'); metrics(d13, quietDays(13)); alog(d13); assert.match(refusal(() => setMode('weekly', opts(d13))).message, /운영 13일째/)
  const d14 = newDir('age-14'); metrics(d14, quietDays(14)); alog(d14); assert.equal(setMode('weekly', opts(d14)).changed, true)
  // 이름만 날짜인 깨진 파일은 운영 시작일로 치지 않는다
  const fake = newDir('age-fake'); metrics(fake, { ...quietDays(10), [addDays(TODAY, -30)]: '{ 깨짐' }); alog(fake)
  assert.match(refusal(() => setMode('weekly', opts(fake))).message, /운영 10일째/)
})

test('깨진 날짜별 기록 — 창 안에 깨진 파일이 있으면 그날은 빠진 날 = 전환 거부 · 모드 파일은 그대로', () => {
  for (const [name, text] of [['json', '{ 깨짐'], ['schema', JSON.stringify({ schema: 'other/1', day: addDays(TODAY, -3), p6: QUIET })], ['day', JSON.stringify({ schema: 'orch-metrics/1', day: '2026-01-01', p6: QUIET })], ['p6', JSON.stringify({ schema: 'orch-metrics/1', day: addDays(TODAY, -3) })]]) {
    const dir = newDir(`broken-${name}`); metrics(dir, { ...quietDays(20), [addDays(TODAY, -3)]: text }); alog(dir)
    writeFileSync(join(dir, 'mode.json'), JSON.stringify({ schema: 'orch-mode/1', report: 'daily', alert: 'loop', changedAt: iso(NOW - 86400000), by: 'user-cli' }))
    const before = readFileSync(join(dir, 'mode.json'), 'utf8')
    const e = refusal(() => setMode('weekly', opts(dir)))
    assert.equal(e?.code, 'EREFUSED', name); assert.match(e.message, /기록 6\/7일/); assert.equal(readFileSync(join(dir, 'mode.json'), 'utf8'), before)
  }
})

test('주중 복귀 — set daily 는 언제나 허용(기록이 없어도 · 깨져도 · 조건과 무관) · 복귀 신호는 보험이 남긴 기록으로 센다', () => {
  const dir = newDir('return'); metrics(dir, quietDays(20)); alog(dir)
  setMode('weekly', opts(dir, { nowMs: NOW - 2 * 86400000 })) // 월요일에 주 1회로
  // 주중(월·화)에 실제 정지 푸시 2건 — 경보 기록에서 센다(그날 기록의 푸시 칸은 0 이라도) · 결정 대기는 보험 집계가 그날 기록에 남긴 값
  alog(dir, { [addDays(TODAY, -2)]: { real: 1, test: 1 }, [addDays(TODAY, -1)]: { real: 1 } })
  metrics(dir, { [addDays(TODAY, -2)]: { userTurns: 1, realStopPushes: 0, testPushes: 0, decisionsWaiting: 0 }, [addDays(TODAY, -1)]: { userTurns: null, realStopPushes: 0, testPushes: 0, decisionsWaiting: 1 }, [TODAY]: { userTurns: null, realStopPushes: 0, testPushes: 0, decisionsWaiting: 1 } })
  const s = showMode(opts(dir))
  assert.match(s.lines[0], /^총괄 모드 — 지금: 주 1회 보고\(월요일\) · 경보 = 보험 직접 확인\(1시간\)/); assert.equal(s.cadence.tally.returnSignal, true); assert.equal(s.cadence.tally.weekPushes, 2)
  assert.match(s.lines.at(-1), /매일 복귀 신호: 있음\(이번 주 실제 정지 푸시 2 · 지금 결정 대기 1\)/)
  const r = setMode('daily', opts(dir))
  assert.equal(r.changed, true); assert.deepEqual(modeFile(dir), { schema: 'orch-mode/1', report: 'daily', alert: 'loop', changedAt: iso(NOW), by: 'terminal' })
  assert.equal(r.lines[1], '앱에서 예약 주기도 바꾸세요: 「총괄 경보 보험」 1시간 → 2시간마다 · 「총괄 매일 보고」 월요일만 → 매일(08:30)')
  assert.deepEqual(A.readMode(A.openContext({ testDir: dir, configPath: CONFIG, now: NOW })), { report: 'daily', alert: 'loop' })
  // 결정 대기 ≥3 도 복귀 신호(푸시가 없어도)
  const wait = newDir('return-wait'); metrics(wait, { ...quietDays(20), [TODAY]: { userTurns: null, realStopPushes: 0, testPushes: 0, decisionsWaiting: 3 } })
  assert.equal(cadence(wait, NOW).tally.returnSignal, true)
  // 기록이 하나도 없어도 · mode.json 이 깨져 있어도 매일 복귀는 된다
  const bare = newDir('return-bare'); writeFileSync(join(bare, 'mode.json'), '{ 깨짐')
  assert.equal(setMode('daily', opts(bare)).changed, true); assert.equal(modeFile(bare).report, 'daily')
  // 같은 모드면 파일을 다시 쓰지 않는다(바꾼 때가 그대로)
  const again = setMode('daily', opts(bare, { nowMs: NOW + 60000 }))
  assert.equal(again.changed, false); assert.equal(modeFile(bare).changedAt, iso(NOW)); assert.match(again.lines[0], /^이미 그 모드/)
})

test('모드 조합은 둘뿐(2차 sol·astra medium) — daily·loop / weekly·direct · 틀린 조합(daily·direct · weekly·loop)은 매일 모드로 읽고 무효로 알린다 · orch-mode 는 유효 조합만 쓴다', () => {
  const dir = newDir('pairs'); metrics(dir, quietDays(20)); alog(dir)
  const ctx = () => A.openContext({ testDir: dir, configPath: CONFIG, now: NOW })
  assert.deepEqual(A.MODE_PAIRS, { daily: 'loop', weekly: 'direct' })
  for (const [report, alert] of [['daily', 'direct'], ['weekly', 'loop'], ['weekly', undefined], ['daily', undefined]]) {
    writeFileSync(join(dir, 'mode.json'), JSON.stringify({ schema: 'orch-mode/1', report, alert, changedAt: iso(NOW), by: 'terminal' }))
    const m = A.readMode(ctx())
    assert.deepEqual([m.report, m.alert], ['daily', 'loop'], `${report}/${alert} → 매일 모드`); assert.match(m.invalid, /조합이 유효하지 않음/)
    const st = A.status(ctx())
    assert.deepEqual([st.mode.report, st.mode.alert, st.degraded.includes('mode-invalid')], ['daily', 'loop', true], '보고 창이 맨 위에 실을 낱말')
    assert.equal(readModeFile(dir).state, 'broken'); assert.match(showMode(opts(dir)).lines[0], /^총괄 모드 — 지금: 매일 보고 .+⚠ mode\.json 무효 — report·alert 조합이 유효하지 않음/)
    const ins = A.insurance(A.openContext({ testDir: dir, configPath: CONFIG, now: NOW }))
    assert.equal(ins.reasons.includes('weekly-mode'), false, '무효 파일로는 주 1회 직접 확인·집계가 켜지지 않는다'); assert.match(ins.line ?? '', /저하\(모드 파일\(mode\.json\) 무효 — 매일 모드로 읽음\)/, '보험 끝줄이 「이상 없음」으로 나가지 않는다')
  }
  // 유효한 두 조합은 저하 없음
  for (const [report, alert] of [['daily', 'loop'], ['weekly', 'direct']]) {
    writeFileSync(join(dir, 'mode.json'), JSON.stringify({ schema: 'orch-mode/1', report, alert }))
    assert.deepEqual(A.readMode(ctx()), { report, alert }); assert.equal(A.status(ctx()).degraded.includes('mode-invalid'), false)
  }
  rmSync(join(dir, 'mode.json')); assert.equal(A.status(ctx()).degraded.includes('mode-invalid'), false, '파일 없음 = 매일 모드(무효 아님)')
  // orch-mode 는 유효 조합만 쓴다 — 무효 파일 위에 set 하면 바른 조합으로 다시 쓴다 · 경보만 따로 바꾸는 옵션은 없다
  writeFileSync(join(dir, 'mode.json'), JSON.stringify({ schema: 'orch-mode/1', report: 'daily', alert: 'direct' }))
  assert.equal(setMode('daily', opts(dir)).changed, true); assert.deepEqual([modeFile(dir).report, modeFile(dir).alert], ['daily', 'loop'])
  assert.equal(setMode('weekly', opts(dir)).changed, true); assert.deepEqual([modeFile(dir).report, modeFile(dir).alert], ['weekly', 'direct'])
  for (const bad of [() => setMode('monthly', opts(dir)), () => setMode('daily', opts(dir, { nowMs: NaN }))]) assert.equal(refusal(bad)?.code, 'EINPUT')
  setMode('daily', opts(dir, { alert: 'direct' })); assert.deepEqual([modeFile(dir).report, modeFile(dir).alert], ['daily', 'loop'], '옛 --alert 값은 무시된다(daily = loop 뿐)')
})

test('👤 전용 모드 변경(2차 sol high · astra medium) — set 은 Claude 창 안(CLAUDECODE)에서 거부 · show 는 허용 · by = terminal(검증 아님)', () => {
  const dir = newDir('claude'); metrics(dir, quietDays(20)); alog(dir)
  for (const report of ['weekly', 'daily']) {
    const e = refusal(() => setMode(report, opts(dir, { env: { CLAUDECODE: '1' } })))
    assert.equal(e?.code, 'ECLAUDE', report); assert.match(e.message, /Claude 창 안에서는 바꿀 수 없음 — 터미널에서 👤 이 직접/); assert.equal(existsSync(join(dir, 'mode.json')), false, '아무것도 쓰지 않는다')
  }
  assert.equal(refusal(() => setMode('daily', opts(dir, { env: { CLAUDECODE: '' } })))?.code, 'ECLAUDE', '값이 비어도 표시가 있으면 거부')
  const t = ['--config', CONFIG, '--now', iso(NOW)]
  for (const args of [['set', 'weekly'], ['set', 'daily']]) {
    const r = cli([...args, ...t], { dir, claude: true })
    assert.equal(r.status, 2, args.join(' ')); assert.match(r.stdout, /^거부 — Claude 창 안에서는 바꿀 수 없음 — 터미널에서 👤 이 직접/); assert.equal(existsSync(join(dir, 'mode.json')), false)
  }
  const show = cli(['show', ...t], { dir, claude: true })
  assert.equal(show.status, 0); assert.match(show.stdout, /^총괄 모드 — 지금: 매일 보고/); assert.match(show.stdout, /주 1회 전환: 조건 충족/)
  // 터미널(표시 없음)에서는 된다 — by 칸은 「터미널에서 돌린 orch-mode 가 썼다」는 표시일 뿐
  const ok = cli(['set', 'weekly', ...t], { dir })
  assert.equal(ok.status, 0, ok.stdout); assert.equal(modeFile(dir).by, 'terminal')
  // 예약 승인 표·지시문: 두 예약 모두 orch-mode·install-orch 금지 · 보험은 하위 명령까지 적는다 · 불변식 4 승인 칸 금지
  const read = (name) => readFileSync(join(HERE, '..', 'references', name), 'utf8').replace(/\r\n/g, '\n')
  const sch = read('schedules.md'); const ins = read('insurance-prompt.md')
  const row = (label) => sch.split('\n').find((l) => l.startsWith(`| ${label}`)) ?? ''
  assert.match(row('승인해도 되는 것'), /alert-lib\.mjs insurance` · `… send-begin …` · `… send-check …` · `… send-finish …` · `… ack --all --insurance`/); assert.match(row('승인해도 되는 것'), /orch-tally\.mjs`\(인수 없음\)/)
  assert.match(row('**있으면 안 되는 것**'), /`orch-mode\.mjs`.*`install-orch\.mjs`.*`alert-lib\.mjs … received`/); assert.equal((row('**있으면 안 되는 것**').match(/orch-mode\.mjs/g) ?? []).length, 2, '보험 칸·매일 보고 칸 둘 다')
  assert.match(ins, /어떤 요청·초안에도 승인·재확인·판정 통과 칸을 쓰지 않는다: humanRequested · humanConfirmed · businessApproved · businessApprovedKey · techChecked · techCheckedKey · efApproved · dbApproved · uniqueChecked/)
})

test('읽는 쪽과 같은 규칙 — 없음 = 매일 모드 · 깨짐·schema 다름·모르는 값·틀린 조합 = 매일 모드 + 무효(판독기는 alert-lib 하나)', () => {
  const dir = newDir('read')
  const ctx = () => A.openContext({ testDir: dir, configPath: CONFIG, now: NOW })
  const same = (text, want, state) => {
    if (text === null) rmSync(join(dir, 'mode.json'), { force: true }); else writeFileSync(join(dir, 'mode.json'), text)
    const mine = readModeFile(dir); const lib = A.readMode(ctx())
    assert.deepEqual({ report: mine.report, alert: mine.alert }, { report: lib.report, alert: lib.alert }, String(text)); assert.deepEqual({ report: lib.report, alert: lib.alert }, want, String(text))
    assert.equal(mine.state, state, String(text)); assert.equal('invalid' in lib, state === 'broken', String(text))
  }
  const D = { report: 'daily', alert: 'loop' }
  assert.equal(readModeFile, A.readModeFile, 'orch-mode 의 판독기 = alert-lib 의 판독기 그 자체')
  same(null, D, 'absent'); same('', D, 'broken'); same('{ 깨짐', D, 'broken'); same('[]', D, 'broken'); same('null', D, 'broken'); same('"weekly"', D, 'broken')
  same(JSON.stringify({ report: 'weekly', alert: 'direct' }), D, 'broken') // schema 없음 = 모양이 다름 → 매일 모드
  same(JSON.stringify({ schema: 'orch-mode/2', report: 'weekly', alert: 'direct' }), D, 'broken')
  same(JSON.stringify({ schema: 'orch-mode/1', report: 'WEEKLY', alert: 1 }), D, 'broken')
  same(JSON.stringify({ schema: 'orch-mode/1', report: 'weekly', alert: 'direct', changedAt: iso(NOW), by: 'terminal' }), { report: 'weekly', alert: 'direct' }, 'ok')
  same(`${String.fromCharCode(0xFEFF)}${JSON.stringify({ schema: 'orch-mode/1', report: 'daily', alert: 'loop' })}`, D, 'ok')
  same(JSON.stringify({ schema: 'orch-mode/1', report: 'daily', alert: 'direct' }), D, 'broken'); same(JSON.stringify({ schema: 'orch-mode/1', report: 'weekly', alert: 'loop' }), D, 'broken')
  assert.equal(A.MODE_SCHEMA, 'orch-mode/1')
})

test('경로 고정 — 총괄 폴더는 인수로 못 바꾼다 · 시험 폴더는 임시 폴더 아래 .orchestrator 만 · 러너 폴더·링크·설정 오류면 쓰지 않는다', () => {
  for (const bad of [join(STATE, '.orchestrator'), join(ROOT, 'x', 'orchestrator'), join(tmpdir(), '.orchestrator'), '.orchestrator']) assert.equal(refusal(() => setMode('daily', opts(bad)))?.code, 'EORCHDIR', bad)
  assert.equal(existsSync(join(STATE, '.orchestrator')), false)
  const dir = newDir('paths')
  assert.equal(refusal(() => setMode('daily', { testDir: dir, configPath: join(ROOT, 'no-such.json'), nowMs: NOW, env: {} }))?.code, 'EORCHCONFIG', '러너 폴더 목록을 모르면 쓰지 않는다')
  assert.equal(refusal(() => setMode('daily', { testDir: null, configPath: CONFIG, nowMs: NOW, env: {} }))?.code, 'EINPUT', '운영은 --config 를 받지 않는다')
  mkdirSync(join(dir, 'mode.json')) // mode.json 자리에 폴더
  assert.equal(refusal(() => setMode('daily', opts(dir)))?.code, 'EORCHPATH'); assert.deepEqual(tree(dir), [])
})

test('명령줄 — show · set · 거부는 종료 코드 2 + 까닭 · 시험 옵션은 ORCH_TEST_DIR 일 때만 · 가짜 홈에는 아무것도 안 생긴다', () => {
  const dir = newDir('cli'); metrics(dir, quietDays(10)); alog(dir)
  const t = ['--config', CONFIG, '--now', iso(NOW)]
  const show = cli(['show', ...t], { dir })
  assert.equal(show.status, 0); assert.match(show.stdout, /^총괄 모드 — 지금: 매일 보고/); assert.match(show.stdout, /주 1회 전환: 아직 아님 — 운영 10일째/)
  const no = cli(['set', 'weekly', ...t], { dir })
  assert.equal(no.status, 2); assert.match(no.stdout, /^거부 — 주 1회 전환 조건이 아직 아님: 운영 10일째\(14일 뒤부터 판단\)\n/); assert.equal(existsSync(join(dir, 'mode.json')), false)
  metrics(dir, quietDays(20))
  const yes = cli(['set', 'weekly', ...t], { dir })
  assert.equal(yes.status, 0); assert.match(yes.stdout, /^바꿈: .+\n앱에서 예약 주기도 바꾸세요: 「총괄 경보 보험」 2시간 → 1시간마다 · 「총괄 매일 보고」 매일 → 월요일만\(08:30\)\n$/); assert.equal(modeFile(dir).report, 'weekly')
  const back = cli(['set', 'daily', ...t], { dir })
  assert.equal(back.status, 0); assert.deepEqual([modeFile(dir).report, modeFile(dir).alert], ['daily', 'loop'])
  for (const bad of [[], ['set'], ['set', 'weekly', 'now'], ['show', 'x'], ['show', '--alert', 'direct'], ['set', 'daily', '--dir', dir], ['set', 'daily', '--alert'], ['set', 'daily', '--alert', 'direct'], ['unset', 'daily'], ['set', 'weekly', '--now', iso(NOW), '--now', iso(NOW)]]) {
    const r = cli([...bad, ...(bad.includes('--dir') || bad.includes('--now') ? [] : t)], { dir })
    assert.equal(r.status, 2, bad.join(' ')); assert.match(r.stdout, /^거부 — /)
  }
  assert.deepEqual([modeFile(dir).report, modeFile(dir).alert], ['daily', 'loop'])
  // ORCH_TEST_DIR 없이: 시험 옵션 거부 · 가짜 홈에서 돌려도 정본 설정의 총괄 폴더와 달라 쓰지 않는다(진짜 ~/.orchestrator 도 안 건드린다)
  const prod = cli(['set', 'daily', ...t])
  assert.equal(prod.status, 2); assert.match(prod.stdout, /시험 전용/)
  const fake = cli(['set', 'daily'])
  assert.equal(fake.status, 2); assert.match(fake.stdout, /^거부 — /); assert.equal(existsSync(join(FAKE_HOME, '.orchestrator')), false)
})

test('소스 — 자식 프로세스·네트워크·eval 없음 · 파일 쓰기는 orch-record 의 원자적 쓰기 한 곳으로만 · 예약을 만지는 낱말 없음', () => {
  const src = readFileSync(MODE, 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  for (const bad of [/child_process/, /\beval\s*\(/, /new\s+Function\b/, /\bimport\s*\(/, /\brequire\s*\(/, /writeFileSync|appendFile|renameSync|mkdirSync|rmSync|unlink|copyFile|createWriteStream|truncate|symlinkSync|chmod/, /node:(http|https|net|dgram|tls|dns|worker_threads|vm)\b/, /\bfetch\s*\(|WebSocket/, /schtasks|create_scheduled_task|ScheduledTask/]) assert.equal(bad.test(src), false, `금지 패턴 ${bad}`)
  assert.equal(src.split('writeAtomic(').length - 1, 1, '쓰기는 한 곳')
  assert.match(src, /import \{[^}]*\bwriteAtomic\b[^}]*\} from '\.\/orch-record\.mjs'/); assert.match(src, /import \{[^}]*\breadModeFile\b[^}]*\bdailyPushes\b[^}]*\} from '\.\/alert-lib\.mjs'/)
  assert.match(src, /if \(env\?\.CLAUDECODE !== undefined\) throw fail\('ECLAUDE'/, 'set 은 Claude 창 표시가 있으면 쓰기 전에 거부')
  // p6Tally·loadMetrics 를 그대로 쓴다(전환 규칙이 보고와 한 곳)
  const m = loadMetrics(join(newDir('same-rule'), 'metrics'), TODAY)
  assert.equal(m.readable, false); assert.deepEqual(p6Tally(m.records, { today: TODAY }).weeklyEligible.unknown, true)
})
