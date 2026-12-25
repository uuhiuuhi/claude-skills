// 품질 규칙 테스트 — 실측 로그 형태(tsc · eslint · vitest)를 픽스처로 쓴다. LLM 호출 0.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { codexRepairPrompt } from './providers/codex.mjs'
import {
  REPAIR_DEFAULTS, buildVerificationManifest, classifyQaFailure, compactQualityLedger, deletedTestJustified, detectGates, escalateRepairIntroduced,
  escalationReport, parseQaChain, performanceTriggers, qaSubchecks, repairDecision, securityTriggers, splitDiffByFile, testIntegrityFindings,
} from './quality-rules.mjs'

const SCRIPTS = { dev: 'vite', build: 'tsc -b && vite build', typecheck: 'tsc -b --noEmit', lint: 'eslint . --max-warnings=0', test: 'vitest run', qa: 'npm run typecheck && npm run lint && npm run test' }

describe('[quality] 게이트 탐지 — package.json 에 실제로 있는 명령만', () => {
  it('있는 것은 available+cmd · 없는 것은 available=false(임의 가정 금지)', () => {
    const g = detectGates(SCRIPTS)
    assert.deepEqual(g.qa, { available: true, cmd: 'npm run qa', script: 'qa' })
    assert.equal(g.lint.cmd, 'npm run lint')
    assert.equal(g.typecheck.cmd, 'npm run typecheck')
    assert.equal(g.test.cmd, 'npm run test')
    assert.equal(g.build.available, true)
    for (const k of ['coverage', 'e2e', 'security', 'performance']) assert.equal(g[k].available, false, k)
    assert.equal(detectGates({}).qa.available, false)
    assert.equal(detectGates(undefined).qa.available, false)
  })
  it('qa 사슬 파싱', () => {
    assert.deepEqual(parseQaChain(SCRIPTS.qa), ['typecheck', 'lint', 'test'])
    assert.deepEqual(parseQaChain('npm test'), ['test'])
    assert.deepEqual(parseQaChain(''), [])
  })
})

describe('[quality] qa 실패 분류 — 종류 + 안정적 서명(줄 번호 제외) + 발췌', () => {
  it('tsc: path(line,col): error TSxxxx → typecheck · 서명 = 파일:코드', () => {
    const r = classifyQaFailure('> company-os@0.0.0 typecheck\n> tsc -b --noEmit\n\nsrc/features/a.ts(41,7): error TS2322: Type \'string\' is not assignable to type \'number\'.\nsrc/features/a.ts(52,3): error TS2304: Cannot find name \'x\'.\n')
    assert.equal(r.kind, 'typecheck')
    assert.equal(r.signature, 'typecheck:src/features/a.ts:TS2322')
    assert.ok(r.excerpt.includes('TS2322'))
    // 줄 번호가 바뀌어도 같은 원인 서명
    assert.equal(classifyQaFailure('src/features/a.ts(99,1): error TS2322: x').signature, r.signature)
  })
  it('eslint(실측 2026-08-28 로그 형태): 파일 + 규칙 id', () => {
    const log = '\n> company-os@0.0.0 lint\n> eslint . --max-warnings=0\n\n\nC:\\Projects\\x\\tools\\auto\\run-night.mjs\n  324:17  error  The value assigned to \'merged\' is not used in subsequent statements  no-useless-assignment\n\n✖ 1 problem (1 error, 0 warnings)\n'
    const r = classifyQaFailure(log)
    assert.equal(r.kind, 'lint')
    assert.equal(r.signature, 'lint:C:\\Projects\\x\\tools\\auto\\run-night.mjs:no-useless-assignment')
  })
  it('vitest: FAIL 줄 → test · 서명 = 파일 > 케이스', () => {
    const log = ' ❯ tests/a.test.ts (3)\n   × suite > case 1\n\n FAIL  tests/a.test.ts > suite > case 1\nAssertionError: expected 1 to be 2\n\n Test Files  1 failed | 156 passed (157)\n      Tests  1 failed | 4314 passed (4315)\n'
    const r = classifyQaFailure(log)
    assert.equal(r.kind, 'test')
    assert.equal(r.signature, 'test:tests/a.test.ts > suite > case 1')
  })
  it('vite build 실패 → build · 정체불명 → unknown(마지막 오류 줄)', () => {
    assert.equal(classifyQaFailure('vite v6 building for production...\nerror during build:\nRollupError: x').kind, 'build')
    const u = classifyQaFailure('npm ERR! something odd')
    assert.equal(u.kind, 'unknown')
    assert.ok(u.signature.startsWith('unknown:'))
  })
  it('테스트 이름 안의 "error TS" 문구는 typecheck 로 오분류하지 않는다(실측 로그 함정)', () => {
    const log = ' ✓ tests/db/guard.test.ts > 소스에 error TS2322 문구가 없다\n FAIL  tests/b.test.ts > k\nAssertionError: x'
    assert.equal(classifyQaFailure(log).kind, 'test')
  })
  it('ANSI 색 코드·CR 은 제거하고 판정한다', () => {
    assert.equal(classifyQaFailure('\u001b[31msrc/a.ts(1,1): error TS1005: x\u001b[0m\r\n').signature, 'typecheck:src/a.ts:TS1005')
  })
})

// ── 2026-12-24 BarosBid 7-1·1-9 실사고(하루 13회) — 진짜 실패는 migration-versions 2건인데 원인을 통과한(✓) 시험 줄로 적었다 ──────────────
describe('[quality] 통과한 시험의 제목은 실패 원인이 아니다', () => {
  // 실제 보안 검사 기록의 모양만 딴 합성 기록(vitest verbose · 색 코드 포함)
  const FILE = 'tests/repo/migration-versions.test.ts', T1 = '버전 번호(Story 1.17) > 정상: 번호가 겹치지 않는다', T2 = '버전 번호(Story 1.17) > 정상: r3 은 새 번호로만 있다'
  const security = ({ ms = 15, noise = '', passed = ['tests/tools/activation-check.test.ts > JSONC 해석 > JSON 이 아니면 error 를 던진다', 'tests/repo/qa-order.test.ts > 실패(fail): Vite build 를 부르는 가짜 시험 글은 걸린다', 'tests/repo/lint.test.ts > eslint 설정에 구멍이 없다'] } = {}) => [
    '# npm run test:security', '', '> x@0.0.0 test:security', '> vitest run tests/repo tests/tools', '', ' RUN  v4.1.10 C:/x', '', noise,
    ` \u001b[31m×\u001b[39m ${FILE} > ${T1} ${ms}ms`, '   → expected 1 to be +0 // Object.is equality', ` × ${FILE} > ${T2} 3ms`, '   → expected false to be true // Object.is equality',
    ...passed.flatMap((t) => Array.from({ length: 60 }, (_, i) => ` \u001b[32m✓\u001b[39m ${t} ${i} ${ms + i}ms`)),
    '', '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯', '', ` FAIL  ${FILE} > ${T1}`, 'AssertionError: expected 1 to be +0 // Object.is equality', '', ' ❯ tests/repo/migration-versions.test.ts:20:31', '',
    ` FAIL  ${FILE} > ${T2}`, 'AssertionError: expected false to be true // Object.is equality', '', ' Test Files  1 failed | 76 passed (77)', '      Tests  2 failed | 2833 passed (2835)', '',
  ].join('\n')

  it('실사고 재현 — 종류 test · 서명 = 진짜 FAIL · 발췌에 FAIL 과 단언이 있고 통과 줄은 없다', () => {
    const r = classifyQaFailure(security())
    assert.equal(r.kind, 'test')
    assert.equal(r.signature, `test:${FILE} > ${T1}`)
    for (const want of [`FAIL  ${FILE} > ${T1}`, 'expected 1 to be +0', `FAIL  ${FILE} > ${T2}`, 'expected false to be true']) assert.ok(r.excerpt.includes(want), want)
    assert.doesNotMatch(r.excerpt, /✓/)
  })
  it('걸린 시간·통과한 시험의 순서가 달라도 서명이 같다(같은 원인 3회 규칙이 걸린다)', () => {
    const a = classifyQaFailure(security()).signature
    assert.equal(classifyQaFailure(security({ ms: 7, passed: ['tests/x.test.ts > build failed 를 error 로 적는다'] })).signature, a)
    // 요약(FAIL)을 못 찍고 끊긴 기록 — × 줄만 있다
    const cut = (ms) => classifyQaFailure(security({ ms }).split('\n').slice(0, 40).join('\n'))
    assert.equal(cut(15).signature, a)
    assert.equal(cut(2).signature, a)
  })
  it('실패 앞에 찍힌 명령 줄·시험 출력의 낱말도 진짜 실패를 가리지 않는다', () => {
    for (const noise of ['> vite build && vitest run', '> eslint . && vitest run', 'stderr | tests/a.test.ts > build failed 를 적는다\nstep error: vite build failed\n']) {
      const r = classifyQaFailure(security({ noise }))
      assert.equal(r.signature, `test:${FILE} > ${T1}`, noise)
      assert.ok(r.excerpt.includes('AssertionError'), noise)
    }
  })
  it('실패한 시험의 제목에 build failed·eslint·error TS 가 있어도 종류는 test', () => {
    for (const title of ['tests/a.test.ts > build failed 를 적는다', 'tests/a.test.ts > eslint 규칙', 'tests/a.test.ts > src/a.ts(1,1): error TS2322 를 읽는다']) {
      for (const log of [` × ${title} 3ms\n`, ` FAIL  ${title}\nError: x\n`, `not ok 3 - ${title}\n`, `✖ ${title} (3.21ms)\n`]) {
        const r = classifyQaFailure(log)
        assert.deepEqual([r.kind, r.signature], ['test', `test:${title}`], log)
      }
    }
  })
  it('통과·건너뜀·묶음 제목뿐이면 종류를 지어내지 않는다(unknown) · 발췌는 끝부분 그대로', () => {
    const log = ' ✓ a > build failed 1ms\n ✔ b > eslint (1.2ms)\n √ c > vite build 1ms\n ↓ d > AssertionError\n▶ e build failed\n﹣ f eslint (0.1ms) # SKIP\n# Subtest: g vite build\nok 1 - h build failed\nok - i eslint\nnot ok 2 - j vite build # TODO 나중\nstdout | k.test.ts > eslint\n마지막 줄'
    const r = classifyQaFailure(log)
    assert.deepEqual([r.kind, r.signature], ['unknown', 'unknown:마지막 줄'])
    assert.ok(r.excerpt.includes('✓ a > build failed'))
    // 긴 기록은 끝을 남긴다 — 마지막 줄에 까닭이 있다
    assert.ok(classifyQaFailure(Array.from({ length: 60 }, () => ' ✓ ' + '가'.repeat(300)).join('\n') + '\n# 바뀐 줄 90% 미달').excerpt.endsWith('# 바뀐 줄 90% 미달'))
  })
  it('TAP(파이썬 실행기)·node --test 실패 — 서명 = 처음 실패한 시험 · 발췌에 단언', () => {
    const py = 'TAP version 13\nok 1 - tests/test_a.py::T.test_build_failed\nok 2 - eslint\nnot ok 3 - tests/test_b.py::T.test_sum\n#   Traceback (most recent call last):\n#   AssertionError: 3 != 4\nok 4 - tests/test_c.py::T.test_x\n1..4\n'
    const r = classifyQaFailure(py)
    assert.deepEqual([r.kind, r.signature], ['test', 'test:tests/test_b.py::T.test_sum'])
    assert.ok(r.excerpt.includes('3 != 4'))
    assert.equal(classifyQaFailure(py.replace('not ok 3', 'not ok 7')).signature, r.signature)
    const tap = "# Subtest: 묶음\n    # Subtest: vite build\n    ok 1 - vite build\n    # Subtest: 합\n    not ok 2 - 합\n      ---\n      duration_ms: 0.6\n      error: '1 !== 2'\n      name: 'AssertionError'\n      ...\n    1..2\nnot ok 1 - 묶음\n"
    assert.equal(classifyQaFailure(tap).signature, 'test:합')
    const spec = (ms) => `▶ 묶음 build failed\n  ✔ error 를 던진다 (1.1ms)\n  ✖ 합 (${ms}ms)\n${'  ✖ 다른 실패 (1ms)\n'.repeat(100)}✖ 묶음 build failed (2.4ms)\nℹ fail 1\n\n✖ failing tests:\n\ntest at a.test.mjs:6:3\n✖ 합 (${ms}ms)\n  AssertionError [ERR_ASSERTION]: 1 !== 2\n`
    assert.equal(classifyQaFailure(spec('0.8024')).signature, 'test:a.test.mjs > 합')
    assert.equal(classifyQaFailure(spec('12')).signature, 'test:a.test.mjs > 합')
    assert.ok(classifyQaFailure(spec('12')).excerpt.includes('1 !== 2'))
    // 제목이 같아도 파일이 다르면 다른 원인 · 뒤에 실패한 시험이나 단언의 값이 바뀌어도 같은 원인
    const at = (file, why) => classifyQaFailure(`✖ health check (1.7ms)\n✖ 둘째 (1ms)\n\n✖ failing tests:\n\ntest at ${file}:1:1\n✖ health check (1.7ms)\n  TypeError: x\n\ntest at z.mjs:2:1\n✖ 둘째 (1ms)\n  AssertionError [ERR_ASSERTION]: ${why}\n`).signature
    assert.equal(at('a.mjs', 'abcd'), 'test:a.mjs > health check')
    assert.equal(at('a.mjs', 'abcd'), at('a.mjs', 'efgh'))
    assert.notEqual(at('a.mjs', 'x'), at('b.mjs', 'x'))
    // 제목 끝의 (100ms) 는 걸린 시간이 아니다
    assert.equal(classifyQaFailure(' FAIL  tests/a.test.ts > 제한 시간 (100ms)\nError: x\n').signature, 'test:tests/a.test.ts > 제한 시간 (100ms)')
  })
  it('진짜 타입 오류·린트·빌드 실패는 종전과 같은 종류·서명 — 통과 줄이 섞여도, 뒤에 시험 실패가 있어도', () => {
    const pass = ' ✓ tests/a.test.ts > eslint error 를 build failed 로 적는다 1ms\n', fail = '\n FAIL  tests/z.test.ts > k\nAssertionError: x\n'
    const cases = [
      ['src/a.ts(1,1): error TS2322: x', 'typecheck:src/a.ts:TS2322'],
      ['> eslint .\n\nC:\\x\\a.mjs\n  3:1  error  안 쓰는 값  no-unused-vars\n\n✖ 1 problem (1 error, 0 warnings)', 'lint:C:\\x\\a.mjs:no-unused-vars'],
      ['vite v6.0.0 building for production...\n✓ 3 modules transformed.\n✗ Build failed in 45ms\nerror during build:\nRollupError: x', 'build:error during build:'],
      ['error during build:\nRollupError: x', 'build:error during build:'],
    ]
    for (const [log, signature] of cases) for (const text of [log, pass + log, log + fail, pass + log + fail]) {
      const r = classifyQaFailure(text)
      assert.deepEqual([`${r.signature}`, r.kind], [signature, signature.split(':')[0]], text)
    }
    assert.ok(classifyQaFailure(cases[1][0] + fail).excerpt.includes('no-unused-vars'))
    // 빌드 오류는 코드 조각에 환경값이 섞일 수 있어 싣지 않는다
    assert.deepEqual(cases.map(([log]) => classifyQaFailure(log).failures.at(-1)), ['src/a.ts(1,1): error TS2322: x', '3:1  error  안 쓰는 값  no-unused-vars', undefined, undefined])
  })
  it('엔진 배선 — 수리 지시문에 진짜 FAIL 이 실린다(다른 칸이 길어도) · 시험이 찍은 값은 싣지 않는다 · 짚을 줄이 없으면 칸도 없다', () => {
    // 엔진은 실행 즉시 배치를 도는 스크립트라 import 하지 않고 실패 기록을 만드는 문장만 떼어 돌린다
    const src = readFileSync(new URL('./auto-story-pipeline.mjs', import.meta.url), 'utf8')
    const stmt = /^ +failure = (\{ kind, signature: .+\});\r?$/m.exec(src)?.[1]
    assert.ok(stmt, '실패 기록 문장을 찾지 못했다')
    const build = (output, scrubLog = (t) => t) => {
      const failedGate = { name: 'security', script: 'test:security', result: 'fail', output }
      const q = { policy: { verdict: 'not-ready', executedTests: { missing: 'x'.repeat(9000) } } }
      return new Function('kind', 'failedGate', 'classified', 'q', 'late', 'scrubLog', `return ${stmt}`)('security', failedGate, classifyQaFailure(output), q, null, scrubLog)
    }
    const failure = build(security())
    assert.equal(failure.signature, `security:test:security:test:${FILE} > ${T1}`)
    const prompt = codexRepairPrompt({ story: '7-1', storyFile: 's.md', failure })
    assert.ok(prompt.includes(`${FILE} > ${T1}`) && prompt.includes(`"${FILE}"`), prompt) // 첫 실패의 이름(서명) + 실패한 파일
    // 시험이 찍은 값은 이름·모양과 상관없이 싣지 않는다 — 수리 워커(Codex)에게는 .env 를 못 보게 막아 두었다
    const leak = build(`${security()}\n FAIL  tests/k.test.ts > 키 opaquefake\nAssertionError: expected 'opaquefake' to be ''\n+ Received\n+ opaquefake\n ❯ tests/k.test.ts:3:5\n`).excerpt
    assert.ok(leak.includes('tests/k.test.ts:3:5') && !leak.includes('opaquefake'), leak)
    for (const none of ['node check.mjs\nDB_PASS opaquefake 가 비었다', undefined]) assert.equal(build(none).excerpt.includes('failures'), false)
  })
})

describe('[quality] 수리 예산 — 같은 원인 N회 · 총 M회 · 꺼짐 · 무한루프 없음', () => {
  it('기본값 = 같은 원인 3 · 총 5', () => {
    assert.deepEqual(REPAIR_DEFAULTS, { totalRepairAttempts: 5, sameRootCauseMaxRetries: 3 })
  })
  it('첫 실패 → 수리 · 같은 원인 3회 수리 후 4번째 관측 → 중단 · 총 5회 소진 → 중단', () => {
    assert.equal(repairDecision({ attempts: 0, signatures: ['a'] }).repair, true)
    assert.equal(repairDecision({ attempts: 2, signatures: ['a', 'a', 'a'] }).repair, true) // 3번째 관측 = 2회 수리했음 → 한 번 더
    const stop = repairDecision({ attempts: 3, signatures: ['a', 'a', 'a', 'a'] })
    assert.equal(stop.repair, false)
    assert.match(stop.why, /같은 원인/)
    assert.equal(repairDecision({ attempts: 4, signatures: ['a', 'b', 'c', 'd', 'e'] }).repair, true)
    const budget = repairDecision({ attempts: 5, signatures: ['a', 'b', 'c', 'd', 'e', 'f'] })
    assert.equal(budget.repair, false)
    assert.match(budget.why, /총 수리 시도 5회/)
  })
  it('autoRepair 0(종전 동작) → 절대 수리하지 않는다 · 설정으로 조정', () => {
    assert.equal(repairDecision({ attempts: 0, signatures: ['a'], cfg: { totalRepairAttempts: 0 } }).repair, false)
    assert.equal(repairDecision({ attempts: 1, signatures: ['a', 'a'], cfg: { sameRootCauseMaxRetries: 1 } }).repair, false)
    assert.equal(repairDecision({ attempts: 1, signatures: ['a', 'b'], cfg: { totalRepairAttempts: 2 } }).repair, true)
    assert.equal(repairDecision({ attempts: 2, signatures: ['a', 'b', 'c'], cfg: { totalRepairAttempts: 2 } }).repair, false)
  })
  it('종결성 — 어떤 서명 열이 와도 총 상한 안에서 반드시 false 에 닿는다', () => {
    for (const sigs of [['a', 'a', 'a', 'a', 'a', 'a'], ['a', 'b', 'a', 'b', 'a', 'b'], ['a', 'b', 'c', 'd', 'e', 'f']]) {
      let attempts = 0, stopped = false
      for (let i = 1; i <= 10; i++) { const d = repairDecision({ attempts, signatures: sigs.slice(0, i) }); if (!d.repair) { stopped = true; break } attempts++ }
      assert.ok(stopped && attempts <= 5, `무한루프: ${sigs}`)
    }
  })
})

describe('[quality] 테스트 무결성 — 꼼수 탐지 · 정당한 삭제는 사유로 통과', () => {
  const diff = [
    'diff --git a/tests/y.test.ts b/tests/y.test.ts',
    '--- a/tests/y.test.ts', '+++ b/tests/y.test.ts',
    '@@ -1,6 +1,5 @@',
    ' import x',
    '+it.only("x", () => {})',
    '+// @ts-ignore',
    '+describe.skip("s", () => {})',
    '-expect(a).toBe(1)', '-expect(b).toBe(2)', '-expect(c).toBe(3)',
    '+expect(true).toBe(true)',
    'diff --git a/src/z.ts b/src/z.ts',
    '--- a/src/z.ts', '+++ b/src/z.ts',
    '@@ -10,2 +10,3 @@',
    '+// eslint-disable-next-line no-console',
    '+console.log(1)',
    'diff --git a/vite.config.ts b/vite.config.ts',
    '--- a/vite.config.ts', '+++ b/vite.config.ts',
    '@@ -1,1 +1,2 @@',
    '+  exclude: ["tests/hard.test.ts"],',
  ].join('\n')
  it('block: .only · 사유 없는 테스트 삭제 / warn: skip · ts-ignore · eslint-disable · 항상 참 단언 · 단언 약화 · exclude', () => {
    const f = testIntegrityFindings({ changes: [{ status: 'D', path: 'tests/x.test.ts' }, { status: 'M', path: 'src/z.ts' }], diff, storyText: '' })
    const rules = f.map((x) => `${x.level}:${x.rule}`)
    assert.ok(rules.includes('block:deleted-test'))
    assert.ok(rules.includes('block:test-only'))
    assert.ok(rules.includes('block:test-skip'))
    assert.ok(rules.includes('block:ts-ignore'))
    assert.ok(rules.includes('block:eslint-disable'))
    assert.ok(rules.includes('block:trivial-assertion'))
    assert.ok(rules.includes('block:assertion-weakened'))
    assert.ok(rules.includes('block:coverage-exclude'))
    const only = f.find((x) => x.rule === 'test-only')
    assert.equal(only.file, 'tests/y.test.ts')
    assert.equal(only.line, 2) // hunk +1 시작 · 문맥 1줄 뒤
  })
  it('스토리에 삭제 사유가 있으면 warn 으로 내려간다', () => {
    assert.ok(deletedTestJustified('- `tests/x.test.ts` 삭제 — 기능이 사라져 무의미', 'tests/x.test.ts'))
    assert.ok(!deletedTestJustified('tests/x.test.ts 를 고쳤다', 'tests/x.test.ts'))
    const f = testIntegrityFindings({ changes: [{ status: 'D', path: 'tests/x.test.ts' }], diff: '', storyText: 'x.test.ts 삭제: 대체됨' })
    assert.deepEqual(f.map((x) => x.level + ':' + x.rule), ['block:deleted-test-justified'])
  })
  it('비테스트 파일 삭제·평범한 변경은 무소음 · 빈 입력 안전', () => {
    assert.deepEqual(testIntegrityFindings({ changes: [{ status: 'D', path: 'src/old.ts' }], diff: 'diff --git a/src/a.ts b/src/a.ts\n@@ -1,1 +1,2 @@\n+const y = 1\n' }), [])
    assert.deepEqual(testIntegrityFindings({}), [])
  })
  it('게이트 설정 변조(package.json qa/lint/typecheck/test 스크립트 · tsconfig · eslint/vite 설정)는 경고 · 무관한 package.json 줄은 무소음(F32)', () => {
    const d1 = 'diff --git a/package.json b/package.json\n@@ -1,3 +1,3 @@\n-    "qa": "npm run typecheck && npm run lint && npm run test",\n+    "qa": "npm run typecheck",\n'
    assert.deepEqual(testIntegrityFindings({ diff: d1 }).map((f) => `${f.level}:${f.rule}`), ['warn:gate-config-changed'])
    const d2 = 'diff --git a/package.json b/package.json\n@@ -1,2 +1,3 @@\n+    "lodash": "^4",\n'
    assert.deepEqual(testIntegrityFindings({ diff: d2 }), [])
    const d3 = 'diff --git a/tsconfig.app.json b/tsconfig.app.json\n@@ -1,2 +1,3 @@\n+    "strict": false,\n'
    assert.equal(testIntegrityFindings({ diff: d3 })[0].rule, 'gate-config-changed')
  })
  it('수리 라운드가 새로 만든 warn 은 block 으로 승격 · 기준선에 있던 것은 그대로(F5)', () => {
    const base = [{ level: 'warn', rule: 'ts-ignore', file: 'src/old.ts', line: 3, detail: 'd' }]
    const cur = [
      { level: 'warn', rule: 'ts-ignore', file: 'src/old.ts', line: 9, detail: 'd' },
      { level: 'warn', rule: 'test-skip', file: 'tests/a.test.ts', line: 1, detail: 'd' },
      { level: 'block', rule: 'test-only', file: 'tests/a.test.ts', line: 2, detail: 'd' },
    ]
    const out = escalateRepairIntroduced(base, cur)
    assert.deepEqual(out.map((f) => `${f.level}:${f.rule}`), ['warn:ts-ignore', 'block:test-skip(repair-introduced)', 'block:test-only'])
    assert.deepEqual(escalateRepairIntroduced([], []), [])
  })
  it('같은 파일·같은 rule 이어도 **새 줄**이면 신규다 — 줄 내용 지문까지 비교(리뷰 #8)', () => {
    const base = [{ level: 'warn', rule: 'test-skip', file: 'tests/a.test.ts', line: 3, detail: 'd', fp: "it.skip('오래된 것', () => {})" }]
    // 같은 지문(줄 번호만 밀림) = 선재 흔적 → 그대로 warn
    const same = escalateRepairIntroduced(base, [{ ...base[0], line: 40 }])
    assert.deepEqual(same.map((f) => f.level), ['warn'])
    // 같은 파일에 같은 종류의 **다른** skip 을 새로 넣었다 → 기존 warning 에 가려지지 않는다
    const added = escalateRepairIntroduced(base, [base[0], { ...base[0], line: 9, fp: "it.skip('방금 막은 것', () => {})" }])
    assert.deepEqual(added.map((f) => `${f.level}:${f.rule}`), ['warn:test-skip', 'block:test-skip(repair-introduced)'])
  })
  it('무결성 findings 는 지문(fp)을 담는다 — 공백만 다른 줄은 같은 지문', () => {
    const d = (line) => `diff --git a/tests/a.test.ts b/tests/a.test.ts\n@@ -1,1 +1,2 @@\n+${line}\n`
    const a = testIntegrityFindings({ diff: d("it.skip('x', () => {})") })[0]
    const b = testIntegrityFindings({ diff: d("it.skip('x',   () => {})   ") })[0]
    assert.equal(a.rule, 'test-skip')
    assert.equal(a.fp, "it.skip('x', () => {})")
    assert.equal(a.fp, b.fp, '공백 차이는 같은 지문이어야 한다')
  })
  it('빈 테스트 본문·node:assert 류 항상-참 단언도 잡는다', () => {
    const f = (line) => testIntegrityFindings({ diff: `diff --git a/tests/a.test.ts b/tests/a.test.ts\n@@ -1,1 +1,2 @@\n+${line}\n` }).map((x) => x.rule)
    assert.deepEqual(f("it('언젠가 쓴다', () => {})"), ['empty-test'])
    assert.deepEqual(f('  assert.ok(1)'), ['trivial-assertion'])
    assert.deepEqual(f("it('진짜 테스트', () => { assert.equal(sum(1,2), 3) })"), [])
  })
  it('splitDiffByFile 줄 번호 — hunk 헤더 기준', () => {
    const d = splitDiffByFile('diff --git a/f.ts b/f.ts\n@@ -5,2 +7,3 @@\n ctx\n+A\n-R\n+B\n')
    assert.deepEqual(d['f.ts'].added, [{ line: 8, text: 'A' }, { line: 9, text: 'B' }])
    assert.deepEqual(d['f.ts'].removed, [{ text: 'R' }])
  })
})

describe('[quality] 조건부 게이트 트리거 — 변경 내용 기반', () => {
  it('security: 경로(auth/rls/migrations/upload…) 또는 diff 키워드', () => {
    assert.equal(securityTriggers({ files: ['src/features/tickets/list.tsx'] }).required, false)
    assert.equal(securityTriggers({ files: ['supabase/migrations/20260901_x.sql'] }).required, true)
    const r = securityTriggers({ files: ['src/a.ts'], diff: '+  el.innerHTML = html' })
    assert.equal(r.required, true)
    assert.ok(r.reasons[0].startsWith('diff:'))
    assert.equal(securityTriggers({ files: ['src/a.ts'], diff: '-  el.innerHTML = html' }).required, false) // 삭제 줄은 트리거 아님
  })
  it('performance: 페이지네이션·캐시·배치·이미지 처리', () => {
    assert.equal(performanceTriggers({ files: ['src/lib/pagination.ts'] }).required, true)
    assert.equal(performanceTriggers({ diff: '+ await Promise.all(items.map(f))' }).required, true)
    assert.equal(performanceTriggers({ files: ['src/ui/Button.tsx'], diff: '+ const a = 1' }).required, false)
  })
})

describe('[quality] 매니페스트 — qa 사슬에서 정직하게 채울 수 있는 것만', () => {
  const gates = detectGates(SCRIPTS)
  it('qa 통과 → 사슬 전부 pass · coverage/e2e 는 n/a(사유) · integration 은 unknown', () => {
    const m = buildVerificationManifest({ story: 's', generatedAt: 't', gates, qa: { chain: ['typecheck', 'lint', 'test'], exit: 0 } })
    assert.equal(m.schema, 'batch-24-multiag/verification/1')
    assert.equal(m.checks.qa, 'pass')
    assert.equal(m.checks.typecheck, 'pass')
    assert.equal(m.checks.lint, 'pass')
    assert.equal(m.checks.unit, 'pass')
    assert.match(m.checks.coverage, /^n\/a/)
    assert.match(m.checks.e2e, /^n\/a/)
    assert.match(m.checks.integration, /^unknown/)
    assert.equal(m.checks.security, 'not-required')
  })
  it('lint 실패 → typecheck pass · lint fail · test not-run', () => {
    assert.deepEqual(qaSubchecks({ chain: ['typecheck', 'lint', 'test'], qaExit: 1, failureKind: 'lint' }), { typecheck: 'pass', lint: 'fail', test: 'not-run' })
    assert.deepEqual(qaSubchecks({ chain: ['typecheck', 'lint', 'test'], qaExit: 1, failureKind: 'unknown' }), { typecheck: 'unknown', lint: 'unknown', test: 'unknown' })
    assert.deepEqual(qaSubchecks({ chain: ['typecheck'], qaExit: null }), { typecheck: 'not-run' })
  })
  it('보안 트리거 + 보안 스크립트 없음 → required-missing(거짓 통과 없음) · 있으면 not-run/결과', () => {
    const m = buildVerificationManifest({ story: 's', generatedAt: 't', gates, qa: { chain: [], exit: 0 }, security: { required: true, reasons: ['경로: auth'] } })
    assert.match(m.checks.security, /^required-missing/)
    assert.deepEqual(m.triggers.security, ['경로: auth'])
    const g2 = detectGates({ ...SCRIPTS, 'test:security': 'vitest run tests/security' })
    assert.equal(buildVerificationManifest({ story: 's', generatedAt: 't', gates: g2, qa: { chain: [], exit: 0 }, security: { required: true, reasons: [] } }).checks.security, 'not-run')
  })
  it('조건부 게이트를 실제로 돌렸으면 그 결과(pass/fail)와 실행 기록이 실린다(#10)', () => {
    const g2 = detectGates({ ...SCRIPTS, 'test:security': 'vitest run tests/security' })
    const m = buildVerificationManifest({
      story: 's', generatedAt: 't', gates: g2, qa: { chain: [], exit: 0 },
      security: { required: true, reasons: ['경로: src/auth/session.ts'], script: 'test:security', exit: 1, result: 'fail' },
    })
    assert.equal(m.checks.security, 'fail')
    assert.deepEqual(m.conditionalGates.security, { script: 'test:security', exit: 1, result: 'fail' })
    assert.deepEqual(m.conditionalGates.performance, { script: null, exit: null, result: 'not-required' })
    // 트리거됐는데 아직 안 돌렸으면 not-run(통과로 세지 않는다)
    const nr = buildVerificationManifest({ story: 's', generatedAt: 't', gates: g2, qa: { chain: [], exit: 0 }, security: { required: true, reasons: [] } })
    assert.equal(nr.conditionalGates.security.result, 'not-run')
  })
  it('보안 게이트 스크립트 이름은 흔한 것들을 본다(audit 포함) · 성능은 perf 계열', () => {
    assert.equal(detectGates({ audit: 'npm audit --audit-level=high' }).security.cmd, 'npm run audit')
    assert.equal(detectGates({ 'test:perf': 'x' }).performance.script, 'test:perf')
    assert.equal(detectGates({}).security.available, false)
  })
  it('수리·무결성·리뷰·에스컬레이션 필드가 실린다', () => {
    const m = buildVerificationManifest({ story: 's', generatedAt: 't', gates, qa: { chain: [], exit: 1, failureKind: 'test' }, repair: { attempts: 2, signatures: ['a', 'a'], exhausted: true }, integrity: [{ level: 'warn' }], review: { provider: 'codex', result: 'findings' }, escalation: 'REPORT' })
    assert.equal(m.checks.qa, 'fail')
    assert.deepEqual(m.repair, { attempts: 2, signatures: ['a', 'a'], exhausted: true })
    assert.equal(m.integrity.length, 1)
    assert.equal(m.review.provider, 'codex')
    assert.equal(m.escalation, 'REPORT')
  })
})

describe('[quality] 에스컬레이션 보고 — 6절 고정(「어떻게 할까요」 금지)', () => {
  it('상황·원인·시도·선택지·추천·위험 순서', () => {
    const r = escalationReport({ story: '2-3', stage: 'qa', situation: 'S', cause: 'C', tried: ['t1', 't2'], options: ['o1'], recommendation: 'R', risk: '중' })
    const idx = ['1) 상황: S', '2) 원인: C', '3) 이미 시도한 것:', '  1. t1', '  2. t2', '4) 선택지:', '  1. o1', '5) 추천: R', '6) 위험도: 중'].map((s) => r.indexOf(s))
    assert.ok(idx.every((i) => i >= 0) && idx.every((v, i) => i === 0 || v > idx[i - 1]), r)
    assert.ok(r.startsWith('🆘 사람 판단 필요 — [2-3] qa'))
    assert.ok(!/어떻게 할까요/.test(r))
  })
})

describe('[quality] Node native coverage bypass', () => {
  it('coverage disabling and ignore-next comments are blocked; quoted documentation is allowed', () => {
    const scan = line => testIntegrityFindings({diff:'diff --git a/src/a.mjs b/src/a.mjs\n--- a/src/a.mjs\n+++ b/src/a.mjs\n@@ -0,0 +1 @@\n+'+line+'\n'});
    for (const directive of ['// node:coverage disable','/* node:coverage ignore next */']) assert.ok(scan(directive).some(f=>f.rule==='coverage-exclude' && f.level==='block'));
    assert.deepEqual(scan('const docs = "node:coverage disable";'),[]);
  });
});

describe('[quality] 엔진 원장 quality 압축 — 지금 지문만 상세 보존 · 나머지는 편성 판정 2칸만', () => {
  const big = (fp, qaExit, verdict) => ({ fingerprint: fp, result: { qaExit, policy: { verdict, gates: { unit: 'x'.repeat(1000) } }, security: { raw: 'y'.repeat(1000) } } })
  it('지문이 다른 항목은 qaExit·policy.verdict 만 남기고 지문을 버린다(재사용 비교에 걸리지 않음)', () => {
    const out = compactQualityLedger({ a: big('old', 0, 'ready'), b: big('now', 1, 'blocked') }, 'now')
    assert.deepEqual(out.a, { compacted: true, result: { qaExit: 0, policy: { verdict: 'ready' } } })
    assert.equal(out.b.fingerprint, 'now')
    assert.equal(out.b.result.security.raw.length, 1000)
  })
  it('이미 압축된 항목은 그대로 · 멱등 · 입력을 바꾸지 않는다', () => {
    const input = { a: big('old', 0, 'ready') }
    const once = compactQualityLedger(input, 'now')
    assert.deepEqual(compactQualityLedger(once, 'other'), once)
    assert.equal(input.a.fingerprint, 'old')
  })
  it('policy 가 없던 항목도 깨지지 않는다 · 빈 입력은 빈 객체', () => {
    assert.deepEqual(compactQualityLedger({ a: { fingerprint: 'o', result: { qaExit: 2 } } }, 'n').a, { compacted: true, result: { qaExit: 2 } })
    assert.deepEqual(compactQualityLedger(undefined, 'n'), {})
  })
})
