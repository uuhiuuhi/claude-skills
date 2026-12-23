// 2026-12-23 Baroos 9-8 회귀 시험 — PC 과부하로 시험 일꾼이 못 떠 종료 1 이 된 것을 unit 코드 실패로 세어 고칠 코드가 없는데 수리를 돌렸다.
// 실제 품질 루프(재시도·상한·종료)는 engine-e2e.test.mjs 「환경 실패」가 증명하고, 여기서는 판정만 문다.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { workerStartFailure } from './quality-rules.mjs'
import { environmentFailure, ranAndPassed } from './quality-gates.mjs'

const ROOT = 'C:/Projects/x'
const FILES = ['tests/quotes/summary.test.tsx', 'tests/admin/health.test.tsx']
const BLOCK = (f) => ['⎯⎯⎯⎯⎯⎯ Unhandled Error ⎯⎯⎯⎯⎯⎯⎯', `Error: [vitest-pool]: Failed to start forks worker for test files ${ROOT}/${f}.`, ' ❯ Pool.schedule node_modules/vitest/dist/chunks/cli-api.js:3465:5', '',
  'Caused by: Error: [vitest-pool-runner]: Timeout waiting for worker to respond', ' ❯ listOnTimeout node:internal/timers:685:17', ''].join('\n')
const HEAD = (n) => `⎯⎯⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯⎯⎯\n\nVitest caught ${n} unhandled error${n > 1 ? 's' : ''} during the test run.\nThis might cause false positive tests. Resolve unhandled errors to make sure your tests are not affected.\n`
const SUM = (files, tests, n) => ` Test Files  ${files}\n      Tests  ${tests}\n${n ? `     Errors  ${n} error${n > 1 ? 's' : ''}\n` : ''}   Start at  16:43:51\n`
const RUN = ' RUN  v4.1.10 C:/Projects/x\n      Coverage enabled with v8\n'
const TAIL = 'quality adapter not-verified: Vitest failed or reported unhandled errors\n'
/** 9-8 실물 모양 — 앞에 정상 실행 하나, 뒤에 일꾼 오류가 난 실행 하나, 통과한 시험이 stderr 에 찍은 Error 줄 */
const REAL = (n = 1, { files = '7 passed (7)', tests = '240 passed | 2 skipped (242)', extra = '', head = n } = {}) => [
  '\n> company-os@0.0.0 test:affected\n> node tools/qa/test-affected.mjs\n', RUN, ' ✓ tests/auto/guard.test.ts > 가드 1ms', SUM('1 passed (1)', '22 passed (22)', 0),
  RUN, ' ✓ tests/shell/routes.test.tsx > 경로 4ms', SUM(files, tests, n), 'stderr | tests/admin/a.test.tsx > 거부돼도 멈추지 않는다', 'Error: 조회 실패(시험이 일부러 낸 것)', '    at render (a.js:1:1)',
  HEAD(head), ...FILES.slice(0, n).map(BLOCK), extra, '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯', TAIL].join('\n')

describe('[일꾼 시작 실패] 다른 실패가 하나도 없을 때만 환경 실패다', () => {
  it('정상 — 일꾼 시작 시간 초과만 있으면 못 돈 파일을 돌려준다(여러 건 · 색 코드 · CRLF · 하나도 못 돈 실행)', () => {
    assert.deepEqual(workerStartFailure(REAL()), { files: [`${ROOT}/${FILES[0]}`], errors: 1, project: '' })
    assert.deepEqual(workerStartFailure(REAL(2)).files, FILES.map((f) => `${ROOT}/${f}`))
    assert.equal(workerStartFailure(REAL().replace('Error: [vitest-pool]', '\u001b[31m\u001b[1mError\u001b[22m: [vitest-pool]').replace(/\n/g, '\r\n')).errors, 1)
    assert.equal(workerStartFailure(REAL(1, { files: 'no tests', tests: 'no tests' })).errors, 1)
  })
  it('실패가 섞임 — 시험 실패·실패 묶음·단언·TAP 실패가 하나라도 있으면 코드 실패(9-8-r5 = 71건 실패 + 일꾼 오류 1건)', () => {
    assert.equal(workerStartFailure(REAL(1, { files: '20 failed | 1636 passed (1656)', tests: '71 failed | 37353 passed | 148 skipped (37572)' })), null)
    for (const extra of [' FAIL  tests/a.test.ts > 달력', 'AssertionError: expected false to be true', ' × tests/a.test.ts > 달력 3ms', 'not ok 3 - 달력', '⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯', 'ℹ fail 1', 'ERROR: Coverage for lines (80%) does not meet global threshold (90%)', 'quality adapter not-verified: unmapped changed file: src/a.ts'])
      assert.equal(workerStartFailure(REAL(1, { extra })), null, extra)
  })
  it('다른 Unhandled Error 가 섞임 — 잡힌 오류 수가 일꾼 시작 실패 수와 다르면 코드 실패', () => {
    assert.equal(workerStartFailure(REAL(1, { head: 2, extra: '⎯⎯⎯⎯⎯⎯ Unhandled Rejection ⎯⎯⎯⎯⎯⎯⎯\nTypeError: x is not a function\n' })), null)
    assert.equal(workerStartFailure(REAL().replace('Errors  1 error', 'Errors  2 errors')), null)
    // 같은 풀 오류라도 도중에 죽은 것(시작 시간 초과가 아님)은 환경 실패로 보지 않는다 — 시험 코드가 죽였을 수 있다
    assert.equal(workerStartFailure(REAL().replace(/Failed to start forks worker for test files .*/, 'Worker forks emitted error.')), null)
    assert.equal(workerStartFailure(REAL().replace('Timeout waiting for worker to respond', 'Worker exited unexpectedly')), null)
  })
  it('요약 줄을 못 읽음 — 요약 없음 · 한 실행의 요약만 있음 · 앞이 잘림 · 모르는 모양 · 빈 출력은 코드 실패', () => {
    const noSummary = REAL().split('\n').filter((l) => !/^\s*(Test Files|Tests)\s/.test(l)).join('\n')
    assert.equal(workerStartFailure(noSummary), null)
    assert.equal(workerStartFailure(REAL().replace(' Test Files  1 passed (1)\n', '')), null)
    assert.equal(workerStartFailure(REAL().replace(RUN, '')), null)
    assert.equal(workerStartFailure(REAL(1, { files: '7 passed, 1 lost (8)' })), null)
    for (const t of ['', null, undefined, SUM('1 passed (1)', '1 passed (1)', 0)]) assert.equal(workerStartFailure(t), null)
  })
})

describe('[환경 실패] 관문 전체 판정과 통과 증거', () => {
  const unit = (o = {}) => ({ name: 'unit', result: 'fail', exit: 1, output: REAL(), ...o })
  const ok = { name: 'lint', result: 'pass', exit: 0, output: '' }
  const policy = (gates, o = {}) => ({ verdict: 'not-ready', integrity: [], gates, ...o })
  it('실패한 관문이 전부 일꾼 시작 실패일 때만 — 관문 이름과 못 돈 파일', () => {
    assert.deepEqual(environmentFailure(policy([ok, unit()])), [{ gate: 'unit', files: [`${ROOT}/${FILES[0]}`], project: '' }])
  })
  it('다른 관문 실패 · 관문 부재 · 관문 시간 초과 · 강제 종료 · 무결성 차단 · 보고서 없음은 환경 실패가 아니다', () => {
    for (const p of [policy([{ ...ok, result: 'fail', exit: 1, output: 'src/a.ts: error' }, unit()]), policy([{ name: 'security', result: 'required-missing', exit: null }, unit()]), policy([unit({ timedOut: true })]), policy([unit({ exit: null })]),
      policy([unit()], { integrity: [{ level: 'block', rule: 'test-only' }] }), policy([]), policy([ok]), { verdict: 'ready', gates: [unit()] }, null]) assert.equal(environmentFailure(p), null)
  })
  it('통과 증거 — 같은 관문에서 그 파일의 ✓ 줄이 있어야 한다(요약 건수·다른 관문·건너뜀·이름이 겹치는 파일·시험 이름 속 경로는 증거가 아니다)', () => {
    const want = { gate: 'unit', file: `${ROOT}/${FILES[0]}`, project: '' }
    const green = (output, name = 'unit') => policy([{ name, result: 'pass', exit: 0, output }], { verdict: 'ready' })
    assert.equal(ranAndPassed(green(` ✓ ${FILES[0]} > 요약 화면 12ms`), want, ROOT), true)
    assert.equal(ranAndPassed(green(`\u001b[32m✓\u001b[39m ${FILES[0]} (5 tests) 12ms`), want, ROOT), true)
    for (const out of [SUM('8 passed (8)', '241 passed (241)', 0), ` ↓ ${FILES[0]} > 요약 화면`, ` ✓ ${FILES[0]}x > a`, ` ✓ other/${FILES[0]} > a`, ` ✓ tests/b.test.ts > ${FILES[0]} 을 읽는다`, '']) assert.equal(ranAndPassed(green(out), want, ROOT), false, out)
    assert.equal(ranAndPassed(green(` ✓ ${FILES[0]} > a`, 'coverage'), want, ROOT), false)
  })
  it('통과 증거 — 한 관문이 여러 프로젝트를 돌리면 못 뜬 것이 어느 프로젝트인지 출력에 없다: 다른 프로젝트의 ✓ 줄을 증거로 치지 않는다', () => {
    const wantFrom = (output) => { const [e] = environmentFailure(policy([unit({ output })])); return { ...e, file: e.files[0] } }
    const passes = (failed, output) => ranAndPassed(policy([{ name: 'unit', result: 'pass', exit: 0, output }], { verdict: 'ready' }), wantFrom(failed), ROOT)
    const plain = ` ✓ ${FILES[0]} > 요약 화면 12ms`, node = ` ✓ |node| ${FILES[0]} > 요약 화면 12ms`, dom = ` ✓ |dom| ${FILES[0]} > 요약 화면 12ms`
    assert.equal(passes(REAL(), plain), true, '프로젝트가 하나뿐이면(이름표 없음) 종전대로')
    const named = REAL().replace(' ✓ tests/auto/guard.test.ts', ' ✓ |node| tests/auto/guard.test.ts')
    for (const [failed, output] of [[named, node], [named, plain], [REAL(), node], [REAL(), `${node}\n${dom}`], [REAL(), `${plain}\n ✓ |dom| tests/b.test.ts > b`]]) assert.equal(passes(failed, output), false, output)
    // 색을 켠 출력의 이름표에는 막대가 없다( ✓ <빈칸>node<빈칸> 파일)
    assert.equal(passes(REAL().replace(' ✓ tests/auto', ' ✓ \u001b[30m\u001b[46m node \u001b[49m\u001b[39m tests/auto'), plain), false)
  })
})
