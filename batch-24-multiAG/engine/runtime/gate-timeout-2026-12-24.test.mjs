// 2026-12-24 BarosOne 12-6 회귀 시험 — unit 이 20분 제한에 끊겼고 끊기기 전 1,413건이 모두 통과였는데 코드 실패로 세어 수리를 돌렸다.
// 재시도·상한·이어 하기는 engine-e2e.test.mjs 「검사 시간 초과」가 증명하고, 여기서는 판정만 문다.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { showsFailure } from './quality-rules.mjs'
import { executeGate, timeoutOnlyFailure } from './quality-gates.mjs'

const TAP = 'TAP version 13\n# 방식 affected · 시험 파일 96/110개\nok 1 - 실패(reject): AssertionError 를 던지면 FAIL 로 적는다 (tests/test_a.py::T.test_x)\nok 2 - 경계: 3 failed 라는 글자\n'
const unit = (o = {}) => ({ name: 'unit', result: 'fail', exit: 1, timedOut: true, output: TAP, ...o })
const ok = { name: 'lint', result: 'pass', exit: 0, output: '' }
const policy = (gates, o = {}) => ({ verdict: 'not-ready', integrity: [], gates, ...o })

describe('[검사 시간 초과] 끊긴 것뿐일 때만 코드 실패가 아니다', () => {
  it('정상 — 끊긴 관문 이름을 돌려준다 · 통과한 시험 제목에 든 실패 낱말은 세지 않는다 · 출력이 없어도(시작에서 멈춤) 같다', () => {
    assert.deepEqual(timeoutOnlyFailure(policy([ok, unit()])), ['unit'])
    assert.deepEqual(timeoutOnlyFailure(policy([unit({ output: '' }), unit({ name: 'lint' })])), ['unit', 'lint'])
  })
  it('실패 — 끊기기 전에 실패가 찍혔으면 코드 실패다(TAP·Vitest·unittest·pytest·TypeScript·ESLint)', () => {
    for (const line of ['not ok 3 - 달력', ' FAIL  tests/a.test.ts > 달력', ' × tests/a.test.ts > 달력 3ms', '\u001b[31m ❯ tests/a.test.ts (5 tests | 1 failed) 3ms\u001b[39m', '      Tests  1 failed | 4 passed (5)', 'FAIL: test_x (test_a.T)',
      'ERROR: test_x (test_a.T)', 'FAILED tests/test_a.py::test_x', 'src/a.ts(3,1): error TS2322: x', '✖ 2 problems (1 error, 1 warning)', 'AssertionError: 1 != 2',
      '⎯⎯⎯⎯ Unhandled Rejection ⎯⎯⎯⎯', 'TypeError: x is not a function', 'error during build:', 'Build failed in 3.2s', 'Error: config load failed', 'Traceback (most recent call last):', 'Error: [vitest-pool]: Failed to start forks worker for test files C:/x/a.test.ts.']) {
      assert.equal(showsFailure(TAP + line + '\n'), true, line)
      assert.equal(timeoutOnlyFailure(policy([unit({ output: TAP + line + '\n' })])), null, line)
    }
  })
  it('경계 — 끊기지 않은 실패가 섞임 · 관문 부재 · 무결성 차단 · 출력 앞이 잘림 · 통과 · 보고서 없음은 null', () => {
    for (const p of [policy([unit(), { ...ok, result: 'fail', exit: 1 }]), policy([unit({ timedOut: false })]), policy([unit(), { name: 'security', result: 'required-missing', exit: null }]),
      policy([unit()], { integrity: [{ level: 'block', rule: 'test-only' }] }), policy([unit({ truncated: true })]), policy([unit()], { codeFingerprint: 'a', afterFingerprint: 'b' }), policy([ok, unit({ name: 'lint' })], { executedTests: { result: 'not-verified' } }), policy([ok]), policy([]), { verdict: 'ready', gates: [unit()] }, null]) assert.equal(timeoutOnlyFailure(p), null)
  })
  it('실제 관문 — 제한에 걸리면 timedOut · 4MB 를 넘겨 앞을 버리면 truncated', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gate-timeout-'))
    try {
      writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'x', scripts: { slow: 'node slow.mjs', loud: 'node loud.mjs' } }))
      writeFileSync(join(root, 'slow.mjs'), "console.log('ok 1 - a'); setTimeout(() => {}, 60000)")
      writeFileSync(join(root, 'loud.mjs'), "process.stdout.write('x'.repeat(5 * 1024 * 1024))")
      const slow = await executeGate({ name: 'unit', script: 'slow' }, { root, timeoutMs: 5000 })
      assert.deepEqual([slow.result, slow.timedOut, slow.truncated], ['fail', true, undefined])
      assert.deepEqual(timeoutOnlyFailure(policy([slow])), ['unit'])
      const loud = await executeGate({ name: 'unit', script: 'loud' }, { root })
      assert.deepEqual([loud.result, loud.truncated, loud.output.length], ['pass', true, 4 * 1024 * 1024])
    } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
  })
})
