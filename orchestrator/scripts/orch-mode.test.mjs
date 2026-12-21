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
const opts = (dir, extra = {}) => ({ testDir: dir, configPath: CONFIG, nowMs: NOW, ...extra })
const modeFile = (dir) => JSON.parse(readFileSync(join(dir, 'mode.json'), 'utf8'))
const refusal = (fn) => { try { fn(); return null } catch (e) { return e } }
const tree = (dir) => { const out = []; const walk = (d, rel) => { for (const e of readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(join(d, e.name), r); else out.push(r) } }; walk(dir, ''); return out.sort() }
const FAKE_HOME = join(ROOT, 'fake-home'); mkdirSync(FAKE_HOME, { recursive: true })
const cli = (args, { dir = null } = {}) => {
  const e = { ...process.env, TZ: 'Asia/Seoul', USERPROFILE: FAKE_HOME, HOME: FAKE_HOME }
  delete e.ORCH_TEST_DIR; if (dir !== null) e.ORCH_TEST_DIR = dir
  return spawnSync(process.execPath, [MODE, ...args], { encoding: 'utf8', windowsHide: true, env: e })
}

test('show — 읽기만: mode.json 이 없으면 매일 모드 · 집계 줄 · 아무것도 만들지 않는다', () => {
  const dir = newDir('show'); metrics(dir, quietDays(20))
  const before = tree(dir)
  const r = showMode(opts(dir))
  assert.equal(r.ok, true); assert.deepEqual([r.mode.state, r.mode.report, r.mode.alert], ['absent', 'daily', 'loop'])
  assert.match(r.lines[0], /^총괄 모드 — 지금: 매일 보고 · 경보 = 창 대기 루프 \+ 보험 2시간 \(mode\.json 없음 → 매일 모드\)$/)
  assert.match(r.lines[1], /^보고 주기 집계\(P6\) 최근 7일\(12-16~12-22\): 말 건 날 0 · 실제 정지 푸시 0\(시험 0 제외\) · 결정 대기 0인 날 7\/7 · 운영 20일째$/)
  assert.match(r.lines[2], /주 1회 전환: 조건 충족/); assert.match(r.lines[3], /매일 복귀 신호: 모름/, '오늘 기록이 아직 없으면 0 이 아니라 모름')
  assert.deepEqual(tree(dir), before, 'show 는 쓰기 0')
  writeFileSync(join(dir, 'mode.json'), '{ 깨짐')
  assert.match(showMode(opts(dir)).lines[0], /⚠ mode\.json 을 못 읽거나 모양이 다름 → 매일 모드로 읽힌다/); assert.equal(readFileSync(join(dir, 'mode.json'), 'utf8'), '{ 깨짐')
})

test('set weekly — 7일 경계: 어제까지 7일이 모두 있어야 한다 · 하루 빠지면 거부(모르는 날을 0 으로 세지 않음) · 창 밖 날은 상관없음', () => {
  const ok = newDir('week-ok'); metrics(ok, quietDays(20, { [addDays(TODAY, -8)]: null })) // 창(오늘-7…어제) 밖의 하루가 빠진 것은 상관없다
  const r = setMode('weekly', opts(ok))
  assert.equal(r.changed, true); assert.deepEqual(modeFile(ok), { schema: 'orch-mode/1', report: 'weekly', alert: 'direct', changedAt: iso(NOW), by: 'user-cli' })
  assert.match(r.lines[0], /^바꿈: 매일 보고 · 경보 = 창 대기 루프 \+ 보험 2시간 → 주 1회 보고\(월요일\) · 경보 = 보험 직접 확인\(1시간\)$/)
  assert.equal(r.lines[1], '앱에서 예약 주기도 바꾸세요: 「총괄 경보 보험」 2시간 → 1시간마다 · 「총괄 매일 보고」 매일 → 월요일만(08:30)')
  assert.deepEqual(tree(ok).filter((f) => !f.startsWith('metrics/')), ['mode.json'], '임시 파일이 남지 않는다')
  assert.deepEqual(A.readMode(A.openContext({ testDir: ok, configPath: CONFIG, now: NOW })), { report: 'weekly', alert: 'direct' }, '읽는 쪽(alert-lib)이 그대로 읽는다')
  for (const back of [1, 4, 7]) { // 창 안의 하루(어제 · 가운데 · 가장 앞)가 빠지면 거부
    const dir = newDir(`week-miss-${back}`); metrics(dir, quietDays(20, { [addDays(TODAY, -back)]: null }))
    const e = refusal(() => setMode('weekly', opts(dir)))
    assert.equal(e?.code, 'EREFUSED', `오늘-${back}`); assert.match(e.message, /판단 보류 — 기록 6\/7일/); assert.equal(existsSync(join(dir, 'mode.json')), false)
    assert.match(e.lines[0], /^거부 — 주 1회 전환 조건이 아직 아님: 판단 보류 — 기록 6\/7일$/); assert.match(e.lines.at(-1), /^모드는 그대로: 매일 보고/)
  }
  const none = newDir('week-none')
  assert.equal(refusal(() => setMode('weekly', opts(none)))?.code, 'EREFUSED', '기록 폴더가 없으면 거부'); assert.deepEqual(tree(none), [])
  // 한 칸만 모르는 날(푸시 수 모름)도 빠진 날이다
  const cell = newDir('week-cell'); metrics(cell, quietDays(20, { [addDays(TODAY, -2)]: { realStopPushes: null } }))
  assert.match(refusal(() => setMode('weekly', opts(cell))).message, /기록 6\/7일/)
})

test('set weekly — 시험 푸시는 세지 않는다 · 실제 정지 푸시 ≤1 · 말 건 날 ≤1 · 결정 대기 0', () => {
  const d1 = addDays(TODAY, -1); const d3 = addDays(TODAY, -3); const d5 = addDays(TODAY, -5)
  // 시험 푸시만 잔뜩(월요일 시험 경보 등) + 실제 1건 + 말 건 날 1일 = 조건 충족
  const tests = newDir('p6-tests'); metrics(tests, quietDays(20, { [d1]: { testPushes: 3 }, [d3]: { testPushes: 2, realStopPushes: 1 }, [d5]: { userTurns: 4 } }))
  assert.equal(setMode('weekly', opts(tests)).after.report, 'weekly')
  assert.equal(cadence(tests, NOW).tally.testPushes, 5); assert.equal(cadence(tests, NOW).tally.realStopPushes, 1)
  // 시험 푸시만 적히고 실제 정지 푸시 칸이 모름인 날 = 모름(시험 수로 실제 수를 대신하지 않는다)
  const only = newDir('p6-test-only'); metrics(only, quietDays(20, { [d1]: { testPushes: 3, realStopPushes: null } }))
  assert.match(refusal(() => setMode('weekly', opts(only))).message, /판단 보류 — 기록 6\/7일/)
  const cases = [
    ['p6-push2', { [d1]: { realStopPushes: 1 }, [d3]: { realStopPushes: 1 } }, /실제 정지 푸시 2건/],
    ['p6-talk2', { [d1]: { userTurns: 1 }, [d5]: { userTurns: 2 } }, /말 건 날 2일/],
    ['p6-wait', { [d3]: { decisionsWaiting: 1 } }, /결정 대기 있던 날 1일/],
  ]
  for (const [name, over, why] of cases) {
    const dir = newDir(name); metrics(dir, quietDays(20, over))
    const e = refusal(() => setMode('weekly', opts(dir)))
    assert.equal(e?.code, 'EREFUSED', name); assert.match(e.message, why); assert.equal(existsSync(join(dir, 'mode.json')), false)
  }
})

test('set weekly — 운영 14일 전에는 거부(첫 날짜별 기록 기준) · 14일째부터 허용', () => {
  const young = newDir('age-10'); metrics(young, quietDays(10))
  const e = refusal(() => setMode('weekly', opts(young)))
  assert.equal(e?.code, 'EREFUSED'); assert.match(e.message, /운영 10일째\(14일 뒤부터 판단\)/); assert.equal(existsSync(join(young, 'mode.json')), false)
  const d13 = newDir('age-13'); metrics(d13, quietDays(13)); assert.match(refusal(() => setMode('weekly', opts(d13))).message, /운영 13일째/)
  const d14 = newDir('age-14'); metrics(d14, quietDays(14)); assert.equal(setMode('weekly', opts(d14)).changed, true)
  // 이름만 날짜인 깨진 파일은 운영 시작일로 치지 않는다
  const fake = newDir('age-fake'); metrics(fake, { ...quietDays(10), [addDays(TODAY, -30)]: '{ 깨짐' })
  assert.match(refusal(() => setMode('weekly', opts(fake))).message, /운영 10일째/)
})

test('깨진 날짜별 기록 — 창 안에 깨진 파일이 있으면 그날은 빠진 날 = 전환 거부 · 모드 파일은 그대로', () => {
  for (const [name, text] of [['json', '{ 깨짐'], ['schema', JSON.stringify({ schema: 'other/1', day: addDays(TODAY, -3), p6: QUIET })], ['day', JSON.stringify({ schema: 'orch-metrics/1', day: '2026-01-01', p6: QUIET })], ['p6', JSON.stringify({ schema: 'orch-metrics/1', day: addDays(TODAY, -3) })]]) {
    const dir = newDir(`broken-${name}`); metrics(dir, { ...quietDays(20), [addDays(TODAY, -3)]: text })
    writeFileSync(join(dir, 'mode.json'), JSON.stringify({ schema: 'orch-mode/1', report: 'daily', alert: 'loop', changedAt: iso(NOW - 86400000), by: 'user-cli' }))
    const before = readFileSync(join(dir, 'mode.json'), 'utf8')
    const e = refusal(() => setMode('weekly', opts(dir)))
    assert.equal(e?.code, 'EREFUSED', name); assert.match(e.message, /기록 6\/7일/); assert.equal(readFileSync(join(dir, 'mode.json'), 'utf8'), before)
  }
})

test('주중 복귀 — set daily 는 언제나 허용(기록이 없어도 · 깨져도 · 조건과 무관) · 복귀 신호는 보험이 남긴 기록으로 센다', () => {
  const dir = newDir('return'); metrics(dir, quietDays(20))
  setMode('weekly', opts(dir, { nowMs: NOW - 2 * 86400000 })) // 월요일에 주 1회로
  // 주중(월·화)에 실제 정지 푸시 2건 — 주 1회 모드에서는 보험 집계가 그날 기록에 남긴 값
  metrics(dir, { [addDays(TODAY, -2)]: { userTurns: 1, realStopPushes: 1, testPushes: 1, decisionsWaiting: 0 }, [addDays(TODAY, -1)]: { userTurns: null, realStopPushes: 1, testPushes: 0, decisionsWaiting: 1 }, [TODAY]: { userTurns: null, realStopPushes: 0, testPushes: 0, decisionsWaiting: 1 } })
  const s = showMode(opts(dir))
  assert.match(s.lines[0], /^총괄 모드 — 지금: 주 1회 보고\(월요일\) · 경보 = 보험 직접 확인\(1시간\)/); assert.equal(s.cadence.tally.returnSignal, true); assert.equal(s.cadence.tally.weekPushes, 2)
  assert.match(s.lines.at(-1), /매일 복귀 신호: 있음\(이번 주 실제 정지 푸시 2 · 지금 결정 대기 1\)/)
  const r = setMode('daily', opts(dir))
  assert.equal(r.changed, true); assert.deepEqual(modeFile(dir), { schema: 'orch-mode/1', report: 'daily', alert: 'loop', changedAt: iso(NOW), by: 'user-cli' })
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

test('경보 운용만 따로 — set daily --alert direct(매일 보고 + 보험 직접 확인) · 주 1회 모드의 경보는 늘 direct · 모르는 값 거부', () => {
  const dir = newDir('alert'); metrics(dir, quietDays(20))
  const r = setMode('daily', opts(dir, { alert: 'direct' }))
  assert.deepEqual([modeFile(dir).report, modeFile(dir).alert], ['daily', 'direct']); assert.match(r.lines[0], /→ 매일 보고 · 경보 = 보험 직접 확인\(1시간\)$/); assert.match(r.lines[1], /2시간 → 1시간마다 · 「총괄 매일 보고」는 매일\(08:30\) 그대로$/)
  assert.deepEqual(A.readMode(A.openContext({ testDir: dir, configPath: CONFIG, now: NOW })), { report: 'daily', alert: 'direct' })
  for (const bad of [() => setMode('weekly', opts(dir, { alert: 'loop' })), () => setMode('weekly', opts(dir, { alert: 'direct' })), () => setMode('daily', opts(dir, { alert: 'off' })), () => setMode('monthly', opts(dir)), () => setMode('daily', opts(dir, { nowMs: NaN }))]) assert.equal(refusal(bad)?.code, 'EINPUT')
  assert.deepEqual([modeFile(dir).report, modeFile(dir).alert], ['daily', 'direct'], '거부는 파일을 바꾸지 않는다')
})

test('읽는 쪽과 같은 규칙 — 없음·깨짐·schema 다름·모르는 값 = 매일 모드(alert-lib readMode 와 대조)', () => {
  const dir = newDir('read')
  const ctx = () => A.openContext({ testDir: dir, configPath: CONFIG, now: NOW })
  const same = (text, want) => {
    if (text === null) rmSync(join(dir, 'mode.json'), { force: true }); else writeFileSync(join(dir, 'mode.json'), text)
    const mine = readModeFile(dir); const lib = A.readMode(ctx())
    assert.deepEqual({ report: mine.report, alert: mine.alert }, lib, String(text)); assert.deepEqual(lib, want, String(text))
  }
  const D = { report: 'daily', alert: 'loop' }
  same(null, D); same('', D); same('{ 깨짐', D); same('[]', D); same('null', D); same('"weekly"', D)
  same(JSON.stringify({ report: 'weekly', alert: 'direct' }), D) // schema 없음 = 모양이 다름 → 매일 모드
  same(JSON.stringify({ schema: 'orch-mode/2', report: 'weekly', alert: 'direct' }), D)
  same(JSON.stringify({ schema: 'orch-mode/1', report: 'WEEKLY', alert: 1 }), D)
  same(JSON.stringify({ schema: 'orch-mode/1', report: 'weekly', alert: 'direct', changedAt: iso(NOW), by: 'user-cli' }), { report: 'weekly', alert: 'direct' })
  same(`${String.fromCharCode(0xFEFF)}${JSON.stringify({ schema: 'orch-mode/1', report: 'daily', alert: 'direct' })}`, { report: 'daily', alert: 'direct' })
  assert.equal(A.MODE_SCHEMA, 'orch-mode/1')
})

test('경로 고정 — 총괄 폴더는 인수로 못 바꾼다 · 시험 폴더는 임시 폴더 아래 .orchestrator 만 · 러너 폴더·링크·설정 오류면 쓰지 않는다', () => {
  for (const bad of [join(STATE, '.orchestrator'), join(ROOT, 'x', 'orchestrator'), join(tmpdir(), '.orchestrator'), '.orchestrator']) assert.equal(refusal(() => setMode('daily', opts(bad)))?.code, 'EORCHDIR', bad)
  assert.equal(existsSync(join(STATE, '.orchestrator')), false)
  const dir = newDir('paths')
  assert.equal(refusal(() => setMode('daily', { testDir: dir, configPath: join(ROOT, 'no-such.json'), nowMs: NOW }))?.code, 'EORCHCONFIG', '러너 폴더 목록을 모르면 쓰지 않는다')
  assert.equal(refusal(() => setMode('daily', { testDir: null, configPath: CONFIG, nowMs: NOW }))?.code, 'EINPUT', '운영은 --config 를 받지 않는다')
  mkdirSync(join(dir, 'mode.json')) // mode.json 자리에 폴더
  assert.equal(refusal(() => setMode('daily', opts(dir)))?.code, 'EORCHPATH'); assert.deepEqual(tree(dir), [])
})

test('명령줄 — show · set · 거부는 종료 코드 2 + 까닭 · 시험 옵션은 ORCH_TEST_DIR 일 때만 · 가짜 홈에는 아무것도 안 생긴다', () => {
  const dir = newDir('cli'); metrics(dir, quietDays(10))
  const t = ['--config', CONFIG, '--now', iso(NOW)]
  const show = cli(['show', ...t], { dir })
  assert.equal(show.status, 0); assert.match(show.stdout, /^총괄 모드 — 지금: 매일 보고/); assert.match(show.stdout, /주 1회 전환: 아직 아님 — 운영 10일째/)
  const no = cli(['set', 'weekly', ...t], { dir })
  assert.equal(no.status, 2); assert.match(no.stdout, /^거부 — 주 1회 전환 조건이 아직 아님: 운영 10일째\(14일 뒤부터 판단\)\n/); assert.equal(existsSync(join(dir, 'mode.json')), false)
  metrics(dir, quietDays(20))
  const yes = cli(['set', 'weekly', ...t], { dir })
  assert.equal(yes.status, 0); assert.match(yes.stdout, /^바꿈: .+\n앱에서 예약 주기도 바꾸세요: 「총괄 경보 보험」 2시간 → 1시간마다 · 「총괄 매일 보고」 매일 → 월요일만\(08:30\)\n$/); assert.equal(modeFile(dir).report, 'weekly')
  const back = cli(['set', 'daily', '--alert', 'direct', ...t], { dir })
  assert.equal(back.status, 0); assert.deepEqual([modeFile(dir).report, modeFile(dir).alert], ['daily', 'direct'])
  for (const bad of [[], ['set'], ['set', 'weekly', 'now'], ['show', 'x'], ['show', '--alert', 'direct'], ['set', 'daily', '--dir', dir], ['set', 'daily', '--alert'], ['unset', 'daily'], ['set', 'daily', '--alert', 'loop', '--alert', 'direct']]) {
    const r = cli([...bad, ...(bad.includes('--dir') ? [] : t)], { dir })
    assert.equal(r.status, 2, bad.join(' ')); assert.match(r.stdout, /^거부 — /)
  }
  assert.deepEqual([modeFile(dir).report, modeFile(dir).alert], ['daily', 'direct'])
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
  assert.match(src, /import \{[^}]*\bwriteAtomic\b[^}]*\} from '\.\/orch-record\.mjs'/); assert.match(src, /import \{ MODE_SCHEMA \} from '\.\/alert-lib\.mjs'/)
  // p6Tally·loadMetrics 를 그대로 쓴다(전환 규칙이 보고와 한 곳)
  const m = loadMetrics(join(newDir('same-rule'), 'metrics'), TODAY)
  assert.equal(m.readable, false); assert.deepEqual(p6Tally(m.records, { today: TODAY }).weeklyEligible.unknown, true)
})
