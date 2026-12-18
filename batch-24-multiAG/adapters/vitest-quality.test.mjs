import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { affectedModules, GENERATED_CHANGE, inside, readConfig, capabilities, assertRunEvidence, selectAffected, runAdapter, validateSkipPolicy, evaluateSkip, withProjectEnvFile, loadTypeScript, analyzeSource, resolvesImport, testTouched, diffHunks, touchedByDiff, newFilesVsBase } from './vitest-quality.mjs';

const dependencies = { vitest: '4.1.10', '@vitest/coverage-v8': '4.1.10' };
const adapter = fileURLToPath(new URL('./vitest-quality.mjs', import.meta.url));
function fixture(t, config = { unit: { include: ['tests/**/*.test.js'] } }) {
  const root = mkdtempSync(join(tmpdir(), 'vitest-quality-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(join(root, 'quality-adapter.config.json'), JSON.stringify(config));
  return root;
}
function modules(...states) {
  return [{ children: { *allTests() { for (const state of states) yield { result: () => ({ state }) }; } } }];
}

test('capability checks dependencies without claiming execution and never leaks environment values', t => {
  const root = fixture(t);
  const config = { unit: { include: ['tests/*.js'] }, integration: { include: ['tests/db/*.js'], requiredEnv: ['QA_PASSWORD', 'QA_EMAIL'] } };
  const result = capabilities(root, config, { QA_PASSWORD: 'do-not-print-this' }, dependencies);
  assert.equal(result.verified, false);
  assert.equal(result.capabilities.affected.available, true);
  assert.equal(result.capabilities.integration.available, false);
  assert.deepEqual(result.capabilities.integration.missingEnv, ['QA_EMAIL']);
  assert.equal(JSON.stringify(result).includes('do-not-print-this'), false);
  for (const mode of ['api', 'authorization', 'security', 'performance']) assert.equal(result.capabilities[mode].available, false);
  assert.equal(capabilities(root, config, {}, { ...dependencies, '@vitest/coverage-v8': '4.1.9' }).capabilities.affected.available, false);
});

test('declared integration environment resolves from the project env file after the process environment, without leaking values', t => {
  const root = fixture(t);
  const config = { unit: { include: ['tests/*.js'] }, integration: { include: ['tests/db/*.js'], requiredEnv: ['QA_URL', 'QA_KEY', 'QA_FLAG'] } };
  assert.equal(capabilities(root, config, {}, dependencies).capabilities.integration.available, false);
  writeFileSync(join(root, '.env.local'), ['# comment', 'export QA_URL="https://example.invalid" ', "QA_KEY='do-not-print-this'", 'QA_FLAG=1 # inline comment', 'QA_EMPTY=', ''].join('\n'));
  const merged = withProjectEnvFile(root, config, { QA_FLAG: 'process-wins', QA_URL: '', QA_KEY: '   ' });
  // Exactly `process.env.X || fromFile.X`: a set value wins, an empty value falls back, a whitespace-only value is kept
  // (truthy for `||`) and therefore reads as absent/unarmed downstream — never silently replaced by the file value.
  assert.deepEqual([merged.QA_URL, merged.QA_KEY, merged.QA_FLAG, merged.QA_EMPTY], ['https://example.invalid', '   ', 'process-wins', '']);
  assert.equal(capabilities(root, config, { QA_KEY: '   ' }, dependencies).capabilities.integration.available, false);
  const result = capabilities(root, config, {}, dependencies);
  assert.equal(result.capabilities.integration.available, true);
  assert.equal(JSON.stringify(result).includes('do-not-print-this'), false);
  assert.deepEqual(capabilities(root, { ...config, integration: { ...config.integration, requiredEnv: ['QA_URL', 'QA_EMPTY'] } }, {}, dependencies).capabilities.integration.missingEnv, ['QA_EMPTY']);
  assert.throws(() => withProjectEnvFile(root, { integration: { envFile: '../outside.env' } }, {}), /file name in the project root/);
});

test('path containment rejects traversal and a junction escaping the project', t => {
  const root = fixture(t);
  assert.throws(() => inside(root, '../lcov.info'), /inside project/);
  assert.throws(() => inside(root, root), /inside project/);
  const outside = mkdtempSync(join(tmpdir(), 'quality-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  symlinkSync(outside, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => inside(root, 'escape/lcov.info'), /symlink escapes/);
});

test('configuration requires explicit test scope and environment variable names', t => {
  const root = fixture(t, { unit: { include: [] } });
  assert.throws(() => readConfig(root), /unit.include/);
  writeFileSync(join(root, 'quality-adapter.config.json'), JSON.stringify({ integration: { include: ['tests/db/**'], requiredEnv: ['QA_PASSWORD=secret'] } }));
  assert.throws(() => readConfig(root), /environment variable names/);
});

test('execution evidence rejects no tests, errors, interrupted run and strict integration skips', () => {
  assert.throws(() => assertRunEvidence([]), /zero tests/);
  assert.throws(() => assertRunEvidence(modules('skipped')), /zero passing/);
  assert.throws(() => assertRunEvidence(modules('passed'), [{}]), /unhandled/);
  assert.throws(() => assertRunEvidence(modules('passed'), [], 'interrupted'), /failed/);
  assert.throws(() => assertRunEvidence(modules('passed', 'skipped'), [], 'passed', true), /skipped/);
  assert.deepEqual(assertRunEvidence(modules('passed', 'skipped')), { passed: 1, total: 2 });
});

test('affected selection maps each source through Vitest and deduplicates shared tests', async t => {
  const root = fixture(t);
  const spec = { project: { name: 'unit' }, moduleId: join(root, 'tests/foo.test.js') };
  const seen = [];
  const ctx = { config: { related: undefined }, async getRelevantTestSpecifications() { seen.push(this.config.related[0]); return [spec]; } };
  const result = await selectAffected(ctx, root, ['src/foo.js', 'tests/foo.test.js'], {});
  assert.deepEqual(result, [spec]);
  assert.equal(seen.length, 2);
  assert.equal(ctx.config.related, undefined);
  ctx.getRelevantTestSpecifications = async () => [];
  await assert.rejects(selectAffected(ctx, root, ['src/orphan.js'], {}), /unmapped/);
  await assert.rejects(selectAffected(ctx, root, ['supabase/migrations/change.sql'], {}), /unsupported executable coverage/);
  await assert.rejects(selectAffected(ctx, root, ['functions/index.ts'], { unsupportedSourcePrefixes: ['functions/'] }), /unsupported/);
});

test('a changed test module excluded from the unit scope is left to its own stage; an excluded source still has to map', async t => {
  // 2026-12-16 BarosBid 1-12: tests/postbuild/** is excluded from unit (needs a real build) → «unmapped changed file» ×3.
  const root = fixture(t);
  const spec = { project: { name: 'unit' }, moduleId: join(root, 'tests/foo.test.js') };
  const ctx = { config: { related: undefined }, async getRelevantTestSpecifications() { return this.config.related[0].endsWith('foo.js') ? [spec] : []; } };
  const config = { unit: { include: ['tests/**/*.test.{ts,tsx}'], exclude: ['tests/postbuild/**'] } };
  assert.deepEqual(await selectAffected(ctx, root, ['src/foo.js', 'tests/postbuild/authorization-surface.build.test.ts'], config), [spec]);
  await assert.rejects(selectAffected(ctx, root, ['src/foo.js', 'tests/postbuild/authorization-surface.build.test.ts'], { unit: { include: ['tests/**'] } }), /unmapped changed file: tests\/postbuild/);
  await assert.rejects(selectAffected(ctx, root, ['tests/postbuild/helper.ts'], config), /unmapped changed file: tests\/postbuild\/helper.ts/);
  await assert.rejects(selectAffected(ctx, root, ['tests/postbuild/authorization-surface.build.test.ts'], config), /no changed JavaScript source or tests to map/);
});

test('a non-JavaScript executable (SQL migration) maps to the guard tests that name it, and stays unsupported when none does', async t => {
  // 2026-10-11 24-9: every migration story stopped at «unsupported executable coverage» although a guard test asserted the
  // migration's statements by path — the file was rejected before any test could run.
  const root = fixture(t);
  mkdirSync(join(root, 'scripts'));
  const named = join(root, 'scripts/guard.test.mjs');
  const other = join(root, 'scripts/other.test.mjs');
  writeFileSync(named, 'test("047", () => read("docs/migrations/047_deny_write.sql"))');
  writeFileSync(other, 'test("unrelated", () => 1)');
  const specs = [{ project: { name: 'unit' }, moduleId: named }, { project: { name: 'unit' }, moduleId: other }];
  const ctx = { config: { related: undefined }, async getRelevantTestSpecifications() { return this.config.related === undefined ? specs : []; } };
  const result = await selectAffected(ctx, root, ['docs/migrations/047_deny_write.sql'], {});
  assert.deepEqual(result.map(s => s.moduleId), [named]);
  assert.equal(ctx.config.related, undefined);
  await assert.rejects(selectAffected(ctx, root, ['docs/migrations/048_unnamed.sql'], {}), /unsupported executable coverage/);
});

test('missing coverage and missing integration environment stop before loading Vitest', async t => {
  const root = fixture(t, { unit: { include: ['tests/**'] }, integration: { include: ['tests/db/**'], requiredEnv: ['QA_PASSWORD'] } });
  const noLoad = async () => { assert.fail('must not load Vitest'); };
  await assert.rejects(runAdapter({ root, createVitest: noLoad, dependencies: { vitest: '4.1.10', '@vitest/coverage-v8': null } }), /matching coverage/);
  await assert.rejects(runAdapter({ root, mode: 'integration', env: {}, createVitest: noLoad, dependencies }), /requires declared environment/);
  await assert.rejects(runAdapter({ root, mode: 'authorization', dependencies }), /unsupported/);
  await assert.rejects(runAdapter({ root, mode: 'capability', required: ['api'], dependencies }), /capability unavailable/);
});

test('a stale LCOV cannot be accepted after a run that writes no coverage', async t => {
  const root = fixture(t);
  spawnSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture'], { cwd: root, windowsHide: true });
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/foo.js'), 'export const foo = 1');
  mkdirSync(join(root, 'coverage'));
  writeFileSync(join(root, 'coverage/lcov.info'), 'SF:src/foo.js\nDA:1,1\nend_of_record\n');
  let runs = 0;
  let closed = false;
  const createVitest = async (_mode, options) => ({
    config: {},
    async getRelevantTestSpecifications() { return [{ project: {}, moduleId: join(root, 'tests/foo.test.js') }]; },
    async standalone() {},
    async runTestSpecifications() { runs++; options.reporters[1].onTestRunEnd(modules('passed'), [], 'passed'); },
    async close() { closed = true; },
  });
  await assert.rejects(runAdapter({ root, dependencies, createVitest, env: { BATCH_BASE: 'HEAD', BATCH_CHANGED_FILES: '["src/foo.js"]' } }), /fresh LCOV missing/);
  assert.equal(runs, 1);
  assert.equal(closed, true);
  assert.equal(existsSync(join(root, 'coverage/lcov.info')), false);
});

const nodeModules = process.env.VITEST_QUALITY_TEST_NODE_MODULES;
function realFixture(t, config) {
  const root = fixture(t, config);
  symlinkSync(resolve(nodeModules), join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  mkdirSync(join(root, 'tests/db'), { recursive: true });
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'vite.config.js'), 'export default { test: { include: ["tests/**/*.test.js"] } }');
  writeFileSync(join(root, 'src/math.js'), 'export const double = n => n * 2;\n');
  writeFileSync(join(root, 'tests/math.test.js'), 'import { test, expect } from "vitest"; import { double } from "../src/math.js"; test("real mapping and assertion",()=>expect(double(2)).toBe(4));\n');
  return root;
}
function cli(root, mode, extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [adapter, mode], { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
}

test('real Vitest all excludes DB while strict integration rejects its skipped test', { skip: !nodeModules }, t => {
  const root = realFixture(t, { unit: { include: ['tests/**/*.test.js'] }, integration: { include: ['tests/db/**/*.test.js'], requiredEnv: ['QA_LOCAL_FIXTURE'] } });
  writeFileSync(join(root, 'tests/db/live.test.js'), 'import { test, expect } from "vitest"; test.skip("unavailable DB",()=>expect(true).toBe(true));');
  const unit = cli(root, 'all');
  assert.equal(unit.status, 0, unit.stdout + unit.stderr);
  assert.match(unit.stdout, /real mapping and assertion/);
  assert.doesNotMatch(unit.stdout, /unavailable DB/);
  const integration = cli(root, 'integration', { QA_LOCAL_FIXTURE: 'local-only' });
  assert.notEqual(integration.status, 0);
  assert.match(integration.stderr + integration.stdout, /skipped|zero passing|not-verified/);
});

test('real Vitest related runs the affected test once and creates actual LCOV', { skip: !nodeModules || !existsSync(join(nodeModules ?? '', '@vitest/coverage-v8/package.json')) }, t => {
  const root = realFixture(t, { unit: { include: ['tests/**/*.test.js'] } });
  const commands = [
    ['init', '-q'],
    ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture'],
  ];
  for (const args of commands) assert.equal(spawnSync('git', args, { cwd: root, windowsHide: true }).status, 0);
  writeFileSync(join(root, 'tests/unrelated.test.js'), 'throw new Error("unrelated test must not execute")');
  const result = cli(root, 'affected', { BATCH_BASE: 'HEAD', BATCH_CHANGED_FILES: '["src/math.js","tests/math.test.js"]', BATCH_LCOV_REPORT: join(root, 'coverage/lcov.info') });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const lcov = readFileSync(join(root, 'coverage/lcov.info'), 'utf8');
  assert.match(lcov.replace(/\\/g, '/'), /SF:src\/math.js/);
  assert.match(lcov, /DA:1,1/);
  assert.match(result.stdout, /"passed":1/);
  t.diagnostic('real affected fixture: one test executed once; LCOV source math.js LF=1 LH=1 (100%)');
});

// ---- reviewed integration skip policy (2026-09-06) ----
const POLICY = (entries) => ({ schema: 'batch-24-multiag/skip-policy/1', reviewedOn: '2026-09-06', reviewedBy: 'fixture', entries });
const optionalEntry = (over = {}) => ({ file: 'tests/db/live.test.js', test: 'unarmed probe', category: 'optional-not-applicable', kind: 'armed-write-probe', rationale: 'writes rows; runs only when armed', evidence: { envNotArmed: 'QA_PROBE_ARMED' }, ...over });
function fakeModules(root, specs) {
  return specs.map(({ file, tests }) => ({
    moduleId: join(root, file),
    state: () => 'passed',
    children: { *allTests() { for (const t of tests) yield { module: { moduleId: join(root, file) }, fullName: t.name, name: t.name, options: { mode: t.mode ?? 'run' }, result: () => ({ state: t.state, note: t.note }) }; } },
  }));
}

test('skip policy validation: schema, category, evidence, duplicates and environment names are enforced', { skip: !nodeModules }, t => {
  const root = realFixture(t); // typescript (for AST binding checks) comes from the real dependency tree
  // Environment evidence must be bound to the test's own gating code: an actual lookup (process.env.NAME …) in the test
  // file or in a module the test imports — parsed as an AST, so comments, strings, regex literals, JSON or unrelated
  // files never count.
  writeFileSync(join(root, 'tests/db/live.test.js'), [
    "import { armed } from './client.js'",
    "// import './stranger.js'  (commented import must not count)",
    '// process.env.QA_COMMENT_LOOKUP  (commented lookup must not count)',
    'const text = "process.env.QA_STRING_LOOKUP"  // lookup inside a string must not count',
    'const re = /process.env.QA_REGEX_LOOKUP/g  // lookup inside a regex literal must not count',
    'if (text) /process.env.QA_IF_REGEX/.test(text)  // regex after a control condition must not count',
    "const other = settings['QA_BRACKET_OTHER']  // bracket access on another object must not count",
    "const bracket = process.env['QA_BRACKET_ENV']  // bracket access on process.env counts",
    'const ratio = 4 / process.env.QA_DIVISION / 2  // division stays code',
    'const gate = process.env.QA_PROBE_ARMED',
    '',
  ].join('\n'));
  writeFileSync(join(root, 'tests/db/client.js'), 'export const armed = () => process.env.QA_SHARED_FLAG;\n');
  writeFileSync(join(root, 'tests/db/stranger.js'), 'export const other = () => process.env.QA_STRANGER_FLAG;\n');
  for (const name of ['QA_BRACKET_ENV', 'QA_DIVISION']) assert.equal(validateSkipPolicy(root, POLICY([optionalEntry({ evidence: { envNotArmed: name } })])).entries.length, 1, name);
  for (const name of ['QA_COMMENT_LOOKUP', 'QA_STRING_LOOKUP', 'QA_REGEX_LOOKUP', 'QA_IF_REGEX', 'QA_BRACKET_OTHER']) assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ evidence: { envNotArmed: name } })])), new RegExp(`never looks up ${name}`), name);
  writeFileSync(join(root, 'tests/db/broken.test.js'), 'const x = ;\n');
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ file: 'tests/db/broken.test.js' })])), /does not parse/);
  const ok = POLICY([optionalEntry(), { file: 'tests/db/live.test.js', test: 'required one', category: 'required-missing', kind: 'stale-static-skip', rationale: 'QA account exists; test still it.skip' }]);
  assert.equal(validateSkipPolicy(root, ok), ok);
  assert.equal(validateSkipPolicy(root, POLICY([optionalEntry({ evidence: { envNotArmed: 'QA_SHARED_FLAG', envSource: 'tests/db/client.js' } })])).entries.length, 1);
  assert.throws(() => validateSkipPolicy(root, { ...ok, schema: 'other' }), /schema/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ category: 'waived' })])), /category/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ evidence: {} })])), /evidence/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ evidence: { envNotArmed: 'BAD=1' } })])), /environment variables/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ evidence: { envNotArmed: 'QA_COMMENT_ONLY' } })])), /never looks up QA_COMMENT_ONLY/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ evidence: { envNotArmed: 'QA_UNRELATED' } })])), /never looks up QA_UNRELATED/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ evidence: { envNotArmed: 'QA_STRANGER_FLAG', envSource: 'tests/db/stranger.js' } })])), /does not import tests\/db\/stranger\.js/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ evidence: { envNotArmed: 'QA_PROBE_ARMED', envSource: 'quality-adapter.config.json' } })])), /must be a JavaScript\/TypeScript module/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ evidence: { envMissing: ['QA_SHARED_FLAG'], envSource: 'tests/db/missing.js' } })])), /envSource does not exist/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ evidence: { documented: { reference: 'a real document' } } })])), /documentation alone/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ evidence: { documented: {} } })])), /documentation alone/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ evidence: { coveredBy: { file: 'src/not-a-test.js', test: 'x' } } })])), /coveredBy.file must be a test file/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry(), optionalEntry()])), /duplicate/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ rationale: '' })])), /rationale/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ file: '../outside.test.js' })])), /inside project/);
  assert.throws(() => validateSkipPolicy(root, POLICY([optionalEntry({ file: 'src/not-a-test.js' })])), /not a test file/);
  writeFileSync(join(root, 'quality-adapter.config.json'), JSON.stringify({ unit: { include: ['tests/**'] }, integration: { include: ['tests/db/**'], requiredEnv: ['QA_X'], skipPolicy: { schema: 'nope' } } }));
  assert.throws(() => readConfig(root), /schema/);
});

test('skip decisions: unlisted, required, unknown change scope, affected module, stale evidence all block; only proven optional skips are approved', () => {
  const policy = POLICY([
    optionalEntry(),
    optionalEntry({ test: 'covered duplicate', kind: 'duplicate', evidence: { coveredBy: { file: 'tests/db/anon.test.js', test: 'anon baseline' } } }),
    optionalEntry({ test: 'fixture env', kind: 'fixture-env', evidence: { envMissing: ['QA_SECRET_ID'] }, note: 'no vault item' }),
    { file: 'tests/db/live.test.js', test: 'required one', category: 'required-missing', kind: 'stale-static-skip', rationale: 'QA account exists; test still it.skip' },
  ]);
  // Vitest reports `suite > … > name`; a covering test may be named by its own name or its full name.
  const scope = (files = [], reasons = [], over = {}) => ({ modules: new Set(files), all: reasons.length > 0, reasons, ...over });
  const ctx = (over = {}) => ({ env: {}, passed: new Set(['tests/db/anon.test.js\0anon suite > anon baseline']), affected: scope(), ...over });
  const at = (name, over = {}) => ({ file: 'tests/db/live.test.js', name, state: 'skipped', ...over });
  assert.equal(evaluateSkip(at('unarmed probe'), policy, ctx()).verdict, 'approved');
  assert.match(evaluateSkip(at('nobody listed'), policy, ctx()).reason, /unclassified/);
  assert.match(evaluateSkip(at('required one'), policy, ctx()).reason, /required-missing/);
  assert.match(evaluateSkip(at('unarmed probe'), policy, ctx({ affected: null })).reason, /change scope unknown/);
  assert.match(evaluateSkip(at('unarmed probe'), policy, ctx({ affected: scope(['tests/db/live.test.js']) })).reason, /affected by the change/);
  // 2026-10-10: the test module itself was edited (tests appended) and nothing changed maps to it → the skipped test's block decides.
  const direct = (touched) => scope(['tests/db/live.test.js'], [], { direct: new Set(['tests/db/live.test.js']), transitive: new Set(), touched: () => touched });
  const untouched = evaluateSkip(at('unarmed probe'), policy, ctx({ affected: direct(false) }));
  assert.equal(untouched.verdict, 'approved');
  assert.match(untouched.reason, /outside the diff/);
  assert.match(evaluateSkip(at('unarmed probe'), policy, ctx({ affected: direct(true) })).reason, /lies in the edited lines/);
  // No diff probe wired (older caller) → conservative block; a transitively affected module blocks even when the block is untouched.
  assert.match(evaluateSkip(at('unarmed probe'), policy, ctx({ affected: scope(['tests/db/live.test.js'], [], { direct: new Set(['tests/db/live.test.js']), transitive: new Set() }) })).reason, /affected by the change/);
  assert.match(evaluateSkip(at('unarmed probe'), policy, ctx({ affected: scope(['tests/db/live.test.js'], [], { direct: new Set(['tests/db/live.test.js']), transitive: new Set(['tests/db/live.test.js']), touched: () => false }) })).reason, /affected by the change/);
  // Evidence still decides after the module tolerance: a covering test that did not pass keeps blocking.
  assert.match(evaluateSkip(at('covered duplicate'), policy, ctx({ affected: direct(false), passed: new Set() })).reason, /covering test did not pass/);
  assert.match(evaluateSkip(at('unarmed probe'), policy, ctx({ affected: scope([], ['non-JavaScript change cannot be mapped: supabase/migrations/x.sql']) })).reason, /cannot be mapped to integration modules \(non-JavaScript change cannot be mapped: supabase\/migrations\/x\.sql\)/);
  // Arming follows the project's probes: any non-empty value except '0'/'false' arms — 'off', 'no', '00' are armed.
  for (const value of ['1', 'true', 'yes', 'on', 'off', 'no', '00', ' x ']) assert.match(evaluateSkip(at('unarmed probe'), policy, ctx({ env: { QA_PROBE_ARMED: value } })).reason, /is armed/, value);
  for (const value of ['0', 'false', 'FALSE', '', '  ']) assert.equal(evaluateSkip(at('unarmed probe'), policy, ctx({ env: { QA_PROBE_ARMED: value } })).verdict, 'approved', value);
  assert.equal(evaluateSkip(at('covered duplicate'), policy, ctx()).verdict, 'approved');
  assert.match(evaluateSkip(at('covered duplicate'), policy, ctx({ passed: new Set() })).reason, /covering test did not pass/);
  assert.match(evaluateSkip(at('fixture env', { note: 'no vault item provisioned' }), policy, ctx({ env: { QA_SECRET_ID: 'x' } })).reason, /environment provides QA_SECRET_ID/);
  assert.match(evaluateSkip(at('fixture env', { note: 'different' }), policy, ctx()).reason, /note does not match/);
  assert.equal(evaluateSkip(at('fixture env', { note: 'no vault item provisioned' }), policy, ctx()).verdict, 'approved');
  assert.match(evaluateSkip(at('unarmed probe', { state: 'failed' }), policy, ctx()).reason, /failed/);
});

// 2026-10-12 실사고(스토리 2-48): 소스만 고쳤는데 그 소스를 import 하는 공용 실DB 모듈이 전이 영향을 받아, 승인된 구조적
// 건너뛰기 8건이 전부 block 됐다. 전이적으로만 영향받은 모듈에서는 구조적 종류 + 같은 실행에서 성립한 증거일 때만 approved.
test('structural skips in a transitively affected module are approved only when their evidence holds; static-guard kinds and edited blocks still block', () => {
  const policy = POLICY([
    optionalEntry(),
    optionalEntry({ test: 'anon duplicate', kind: 'duplicate-of-anon-baseline', evidence: { coveredBy: { file: 'tests/db/anon.test.js', test: 'anon baseline' } } }),
    optionalEntry({ test: 'fixture env', kind: 'fixture-env', evidence: { envMissing: ['QA_SECRET_ID'] } }),
    optionalEntry({ test: 'layer limit', kind: 'not-verifiable-at-layer', evidence: { coveredBy: { file: 'tests/db/anon.test.js', test: 'anon baseline' }, documented: { reference: 'docs/x.md' } } }),
    optionalEntry({ test: 'static guarded', kind: 'stale-static-skip', evidence: { coveredBy: { file: 'tests/db/anon.test.js', test: 'anon baseline' } } }),
    optionalEntry({ test: 'fixture gone', kind: 'fixture-missing', evidence: { coveredBy: { file: 'tests/db/anon.test.js', test: 'anon baseline' } } }),
  ]);
  const live = 'tests/db/live.test.js';
  const transitive = { modules: new Set([live]), all: false, reasons: [], direct: new Set(), transitive: new Set([live]) };
  const passed = new Set(['tests/db/anon.test.js\0anon suite > anon baseline']);
  const ctx = (over = {}) => ({ env: {}, passed, affected: transitive, ...over });
  const at = (name) => ({ file: live, name, state: 'skipped' });
  // (1) duplicate-of-anon-baseline + covering test passed → approved, distinguishable in the log
  const dup = evaluateSkip(at('anon duplicate'), policy, ctx());
  assert.equal(dup.verdict, 'approved');
  assert.match(dup.reason, /module affected but structural skip \(duplicate-of-anon-baseline\) — evidence held/);
  // (2) same, covering test did not pass → blocking
  assert.match(evaluateSkip(at('anon duplicate'), policy, ctx({ passed: new Set() })).reason, /covering test did not pass/);
  // (3) armed-write-probe: unarmed → approved · armed → blocking
  assert.match(evaluateSkip(at('unarmed probe'), policy, ctx()).reason, /structural skip \(armed-write-probe\) — evidence held/);
  assert.equal(evaluateSkip(at('unarmed probe'), policy, ctx({ env: { QA_PROBE_ARMED: '1' } })).verdict, 'blocking');
  assert.match(evaluateSkip(at('unarmed probe'), policy, ctx({ env: { QA_PROBE_ARMED: '1' } })).reason, /is armed/);
  // (4) fixture-env: variable absent → approved · present → blocking
  assert.match(evaluateSkip(at('fixture env'), policy, ctx()).reason, /structural skip \(fixture-env\) — evidence held/);
  assert.match(evaluateSkip(at('fixture env'), policy, ctx({ env: { QA_SECRET_ID: 'x' } })).reason, /environment provides QA_SECRET_ID/);
  // (5) static-guard kinds stay blocked even with holding evidence — a changed source may break the guard's premise
  for (const name of ['static guarded', 'fixture gone']) assert.match(evaluateSkip(at(name), policy, ctx()).reason, /affected by the change/, name);
  // (6) 4.16: the module was edited directly and the skipped block itself lies in the edited lines → still blocking,
  //     also when the module is transitively affected at the same time; unknown direct/transitive scope stays blocking
  const edited = { modules: new Set([live]), all: false, reasons: [], direct: new Set([live]), transitive: new Set(), touched: () => true };
  assert.match(evaluateSkip(at('anon duplicate'), policy, ctx({ affected: edited })).reason, /lies in the edited lines/);
  assert.match(evaluateSkip(at('anon duplicate'), policy, ctx({ affected: { ...edited, transitive: new Set([live]) } })).reason, /affected by the change/);
  assert.match(evaluateSkip(at('anon duplicate'), policy, ctx({ affected: { modules: new Set([live]), all: false, reasons: [] } })).reason, /affected by the change/);
  assert.match(evaluateSkip(at('anon duplicate'), policy, ctx({ affected: { ...transitive, all: true, reasons: ['x.sql'] } })).reason, /cannot be mapped/);
  // (7) not-verifiable-at-layer + covering test passed → approved · covering test missing → blocking
  assert.match(evaluateSkip(at('layer limit'), policy, ctx()).reason, /structural skip \(not-verifiable-at-layer\) — evidence held/);
  assert.match(evaluateSkip(at('layer limit'), policy, ctx({ passed: new Set() })).reason, /covering test did not pass/);
  // A structural kind without mechanical evidence (unvalidated policy) is never relaxed.
  assert.match(evaluateSkip(at('bare'), POLICY([optionalEntry({ test: 'bare', kind: 'fixture-env', evidence: { documented: { reference: 'r' } } })]), ctx()).reason, /affected by the change/);
});

// 2026-10-16 실사고(스토리 3-14 · 릴리스 열차 T2): 체인에서 새로 생긴 검사 파일은 base 기준 diff 전체가 「바뀐 줄」이라 승인된
// 구조적 건너뛰기까지 전부 「고친 블록 안」으로 block 됐다. 신규 파일은 전이 영향 모듈과 같은 완화 경로를 탄다(4.16 규칙은 기존 파일에 그대로).
test('a test module new vs the base takes the structural relaxation; existing edited modules (4.16) and non-structural kinds still block', () => {
  const live = 'tests/db/live.test.js';
  const policy = POLICY([
    optionalEntry({ file: live, test: 'anon duplicate', kind: 'duplicate-of-anon-baseline', evidence: { coveredBy: { file: 'tests/db/anon.test.js', test: 'anon baseline' } } }),
    optionalEntry({ file: live, test: 'unarmed probe' }),
    optionalEntry({ file: live, test: 'fixture env', kind: 'fixture-env', evidence: { envMissing: ['QA_SECRET_ID'] } }),
    optionalEntry({ file: live, test: 'static covered', kind: 'fixture-absent-covered-by-static', evidence: { coveredBy: { file: 'tests/db/anon.test.js', test: 'anon baseline' }, documented: { reference: 'r' } } }),
    optionalEntry({ file: live, test: 'static env only', kind: 'fixture-absent-covered-by-static', evidence: { envMissing: ['QA_SECRET_ID'] } }),
    optionalEntry({ file: live, test: 'static guarded', kind: 'stale-static-skip', evidence: { coveredBy: { file: 'tests/db/anon.test.js', test: 'anon baseline' } } }),
  ]);
  const passed = new Set(['tests/db/anon.test.js\0anon suite > anon baseline']);
  // the whole new file is the diff: touched() is true for every block; direct, and also transitive when it imports changed source
  const created = (over = {}) => ({ modules: new Set([live]), all: false, reasons: [], direct: new Set([live]), transitive: new Set(), touched: () => true, newFiles: new Set([live]), ...over });
  const ctx = (over = {}) => ({ env: {}, passed, affected: created(), ...over });
  const at = name => ({ file: live, name, state: 'skipped' });
  // (1) new file + structural kind + evidence held -> approved, marked in the reason (direct-only and direct+transitive alike)
  for (const affected of [created(), created({ transitive: new Set([live]) })]) {
    for (const name of ['anon duplicate', 'unarmed probe', 'fixture env']) {
      const d = evaluateSkip(at(name), policy, ctx({ affected }));
      assert.equal(d.verdict, 'approved', name);
      assert.match(d.reason, /\(new file vs base — structural skip with mechanical evidence\)/, name);
    }
  }
  //     evidence still decides: covering test missing / fixture env present / probe armed -> blocking
  assert.match(evaluateSkip(at('anon duplicate'), policy, ctx({ passed: new Set() })).reason, /covering test did not pass/);
  assert.match(evaluateSkip(at('fixture env'), policy, ctx({ env: { QA_SECRET_ID: 'x' } })).reason, /environment provides QA_SECRET_ID/);
  assert.match(evaluateSkip(at('unarmed probe'), policy, ctx({ env: { QA_PROBE_ARMED: '1' } })).reason, /is armed/);
  // (2) new file + non-structural kind -> blocking as before
  assert.match(evaluateSkip(at('static guarded'), policy, ctx()).reason, /lies in the edited lines/);
  assert.match(evaluateSkip(at('static guarded'), policy, ctx({ affected: created({ transitive: new Set([live]) }) })).reason, /affected by the change/);
  //     a structural kind without mechanical evidence (unvalidated policy) is never relaxed, new file or not
  assert.match(evaluateSkip(at('bare'), POLICY([optionalEntry({ file: live, test: 'bare', kind: 'fixture-env', evidence: { documented: { reference: 'r' } } })]), ctx()).reason, /lies in the edited lines/);
  // (3) 4.16 regression: an EXISTING module edited directly with the skipped block in the diff -> blocking (newFiles empty / unknown)
  for (const newFiles of [new Set(), null, undefined]) {
    assert.match(evaluateSkip(at('anon duplicate'), policy, ctx({ affected: created({ newFiles }) })).reason, /lies in the edited lines/, String(newFiles));
    assert.match(evaluateSkip(at('static covered'), policy, ctx({ affected: created({ newFiles }) })).reason, /lies in the edited lines/, String(newFiles));
  }
  //     another module being new does not relax this one
  assert.match(evaluateSkip(at('anon duplicate'), policy, ctx({ affected: created({ newFiles: new Set(['tests/db/other.test.js']) }) })).reason, /lies in the edited lines/);
  // (4) fixture-absent-covered-by-static in a new file: coveredBy passed -> approved · not passed -> blocking · no coveredBy -> blocking
  const sc = evaluateSkip(at('static covered'), policy, ctx({ affected: created({ transitive: new Set([live]) }) }));
  assert.equal(sc.verdict, 'approved');
  assert.match(sc.reason, /new file vs base/);
  assert.match(evaluateSkip(at('static covered'), policy, ctx({ passed: new Set() })).reason, /covering test did not pass/);
  assert.match(evaluateSkip(at('static env only'), policy, ctx()).reason, /lies in the edited lines/);
  //     `all` (unmappable change) still denies everything
  assert.match(evaluateSkip(at('anon duplicate'), policy, ctx({ affected: created({ all: true, reasons: ['x.sql'] }) })).reason, /cannot be mapped/);
});

// 2026-11-02 실사고(스토리 1-157 · 1.67 같은 봉쇄): 공용 도우미만 고친 스토리에서, 그 도우미를 import 하는 검사 모듈의 승인된
// fixture-absent-covered-by-static 건너뛰기가 전이 영향만으로 block 됐다. 전이 영향 + coveredBy 통과일 때만 허용한다.
test('fixture-absent-covered-by-static in a transitively-only affected module is approved only when coveredBy passed; direct edits still block', () => {
  const live = 'tests/db/live.test.js';
  const policy = POLICY([
    optionalEntry({ file: live, test: 'static covered', kind: 'fixture-absent-covered-by-static', evidence: { coveredBy: { file: live, test: 'static guard' }, documented: { reference: 'r' } } }),
    optionalEntry({ file: live, test: 'static env only', kind: 'fixture-absent-covered-by-static', evidence: { envMissing: ['QA_SECRET_ID'] } }),
  ]);
  const passed = new Set([`${live} guard suite > static guard`]);
  const transitive = { modules: new Set([live]), all: false, reasons: [], direct: new Set(), transitive: new Set([live]), newFiles: new Set() };
  const ctx = (over = {}) => ({ env: {}, passed, affected: transitive, ...over });
  const at = name => ({ file: live, name, state: 'skipped' });
  // (1) transitive only + coveredBy passed in the same run -> approved, marked as a structural relaxation
  const ok = evaluateSkip(at('static covered'), policy, ctx());
  assert.equal(ok.verdict, 'approved');
  assert.match(ok.reason, /module affected but structural skip \(fixture-absent-covered-by-static\) — evidence held/);
  // (2) transitive only + coveredBy did not pass / is missing -> blocking
  assert.match(evaluateSkip(at('static covered'), policy, ctx({ passed: new Set() })).reason, /covering test did not pass/);
  assert.match(evaluateSkip(at('static covered'), policy, ctx({ passed: new Set(['tests/db/other.test.js static guard']) })).reason, /covering test did not pass/);
  assert.match(evaluateSkip(at('static env only'), policy, ctx()).reason, /affected by the change/);
  //     a failed (not skipped) result is never relaxed
  assert.equal(evaluateSkip({ ...at('static covered'), state: 'failed' }, policy, ctx()).reason, 'failed');
  // (3) direct edit (4.16) -> blocking, alone or together with the transitive mark; unmappable change -> blocking
  const edited = { modules: new Set([live]), all: false, reasons: [], direct: new Set([live]), transitive: new Set(), touched: () => true, newFiles: new Set() };
  assert.match(evaluateSkip(at('static covered'), policy, ctx({ affected: edited })).reason, /lies in the edited lines/);
  assert.match(evaluateSkip(at('static covered'), policy, ctx({ affected: { ...edited, transitive: new Set([live]) } })).reason, /affected by the change/);
  assert.match(evaluateSkip(at('static covered'), policy, ctx({ affected: { ...transitive, all: true, reasons: ['x.sql'] } })).reason, /cannot be mapped/);
});

test('files absent at the base are found with one cat-file batch — committed, untracked and unknown base', t => {
  const root = fixture(t);
  const git = (...args) => { const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  git('init', '-q'); git('config', 'user.email', 'x@y'); git('config', 'user.name', 'x'); git('config', 'commit.gpgsign', 'false');
  mkdirSync(join(root, 'tests/db'), { recursive: true });
  writeFileSync(join(root, 'tests/db/old.test.js'), "it('a', () => {});\n");
  git('add', '.'); git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  writeFileSync(join(root, 'tests/db/old.test.js'), "it('a', () => {});\nit('b', () => {});\n");
  writeFileSync(join(root, 'tests/db/added in chain.test.js'), "it('c', () => {});\n");
  git('add', '.'); git('commit', '-q', '-m', 'chain');
  writeFileSync(join(root, 'tests/db/untracked.test.js'), "it('d', () => {});\n");
  assert.deepEqual([...newFilesVsBase(root, base, new Set(['tests/db/old.test.js', 'tests/db/added in chain.test.js', 'tests/db/untracked.test.js']))].sort(), ['tests/db/added in chain.test.js', 'tests/db/untracked.test.js']);
  assert.deepEqual([...newFilesVsBase(root, base, [])], []);
  assert.equal(newFilesVsBase(root, 'no-such-base', ['tests/db/old.test.js']), null); // unknown base must not mark everything new
});

test('execution evidence with a policy tolerates only approved optional skips and reports both lists exactly', t => {
  const root = fixture(t);
  const policy = { ...POLICY([optionalEntry(), { file: 'tests/db/live.test.js', test: 'required one', category: 'required-missing', kind: 'fixture-missing', rationale: 'needs a second QA account' }]), root, env: {}, affected: { modules: new Set(), all: false, reasons: [] } };
  const good = fakeModules(root, [{ file: 'tests/db/live.test.js', tests: [{ name: 'runs', state: 'passed' }, { name: 'unarmed probe', state: 'skipped', mode: 'skip' }] }]);
  const result = assertRunEvidence(good, [], 'passed', true, policy);
  assert.deepEqual({ passed: result.passed, total: result.total, approved: result.skipped.approvedOptional.length, blocking: result.skipped.blocking.length }, { passed: 1, total: 2, approved: 1, blocking: 0 });
  assert.equal(result.skipped.approvedOptional[0].kind, 'armed-write-probe');
  const bad = fakeModules(root, [{ file: 'tests/db/live.test.js', tests: [{ name: 'runs', state: 'passed' }, { name: 'unarmed probe', state: 'skipped' }, { name: 'required one', state: 'skipped' }, { name: 'stranger', state: 'skipped' }] }]);
  assert.throws(() => assertRunEvidence(bad, [], 'passed', true, policy), error => {
    assert.match(error.message, /2 skipped integration test\(s\) block landing \(approved optional skips: 1\)/);
    assert.deepEqual(error.skipped.blocking.map(b => b.test), ['required one', 'stranger']);
    assert.match(error.skipped.blocking[0].reason, /required-missing: needs a second QA account/);
    assert.match(error.skipped.blocking[1].reason, /unclassified/);
    return true;
  });
  // Without a policy the strict behaviour is unchanged.
  assert.throws(() => assertRunEvidence(good, [], 'passed', true), /skipped/);
  assert.deepEqual(assertRunEvidence(good, [], 'passed', false), { passed: 1, total: 2 });
});

test('real Vitest integration with a reviewed policy: approved optional skip lands only with change scope and outside affected modules', { skip: !nodeModules }, t => {
  const policy = POLICY([
    { file: 'tests/db/live.test.js', test: 'unarmed write probe', category: 'optional-not-applicable', kind: 'armed-write-probe', rationale: 'creates rows; runs only when QA_LOCAL_PROBE_ARMED=1', evidence: { envNotArmed: 'QA_LOCAL_PROBE_ARMED' } },
  ]);
  const root = realFixture(t, { unit: { include: ['tests/**/*.test.js'] }, integration: { include: ['tests/db/**/*.test.js'], requiredEnv: ['QA_LOCAL_FIXTURE'], skipPolicy: policy } });
  // node_modules is a junction into a real dependency tree — never `git add .` it (output floods maxBuffer and kills the child).
  writeFileSync(join(root, '.gitignore'), 'node_modules\ncoverage\n');
  for (const args of [['init', '-q'], ['add', '.gitignore', 'package.json', 'quality-adapter.config.json', 'vite.config.js', 'src', 'tests'], ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture']]) {
    const r = spawnSync('git', args, { cwd: root, windowsHide: true, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  }
  // The probe's own file references its arming variable (policy validation binds env evidence to the gating code).
  writeFileSync(join(root, 'tests/db/live.test.js'), 'import { test, expect } from "vitest"; const armed = process.env.QA_LOCAL_PROBE_ARMED; test("live read",()=>expect(1).toBe(1)); test.skip("unarmed write probe",()=>expect(armed).toBe(undefined)); ');
  writeFileSync(join(root, 'tests/db/other.test.js'), 'import { test, expect } from "vitest"; test("other read",()=>expect(2).toBe(2)); test.skip("unlisted skip",()=>expect(true).toBe(true));');
  const base = { QA_LOCAL_FIXTURE: 'local-only' };
  // 1. no change scope → optional tolerance denied (fail closed) and the unlisted skip is named
  const noScope = cli(root, 'integration', base);
  assert.notEqual(noScope.status, 0);
  assert.match(noScope.stderr, /change scope unknown/);
  assert.match(noScope.stderr, /other\.test\.js > unlisted skip — unclassified/);
  // 2. change scope given but an unlisted skip still blocks; remove it and the approved skip is tolerated
  writeFileSync(join(root, 'tests/db/other.test.js'), 'import { test, expect } from "vitest"; test("other read",()=>expect(2).toBe(2));');
  const scoped = cli(root, 'integration', { ...base, BATCH_BASE: 'HEAD', BATCH_CHANGED_FILES: '["src/math.js"]' });
  assert.equal(scoped.status, 0, scoped.stdout + scoped.stderr);
  assert.match(scoped.stdout, /\[skip-policy\] approved optional skips[^\n]*: 1/);
  assert.match(scoped.stdout, /"approvedOptional":\[\{"file":"tests\/db\/live\.test\.js","test":"unarmed write probe"/);
  // 3. the probe becomes armed → it must run, so its skip blocks
  const armed = cli(root, 'integration', { ...base, BATCH_BASE: 'HEAD', BATCH_CHANGED_FILES: '["src/math.js"]', QA_LOCAL_PROBE_ARMED: '1' });
  assert.notEqual(armed.status, 0);
  assert.match(armed.stderr, /QA_LOCAL_PROBE_ARMED is armed/);
  // 4. the change is the skipped test's own module. 2026-10-10: tests appended elsewhere in the file keep the tolerance
  //    (the skipped test's block lies outside the diff); editing the skipped test itself still denies it.
  const multiline = ['import { test, expect } from "vitest";', 'const armed = process.env.QA_LOCAL_PROBE_ARMED;', 'test("live read", () => {', '  expect(1).toBe(1);', '});', 'test.skip("unarmed write probe", () => {', '  expect(armed).toBe("1");', '});', ''].join('\n');
  writeFileSync(join(root, 'tests/db/live.test.js'), multiline);
  for (const args of [['add', 'tests/db/live.test.js'], ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'multiline probe']]) {
    const r = spawnSync('git', args, { cwd: root, windowsHide: true, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  }
  writeFileSync(join(root, 'tests/db/live.test.js'), multiline + ['test("appended read", () => {', '  expect(3).toBe(3);', '});', ''].join('\n'));
  const appended = cli(root, 'integration', { ...base, BATCH_BASE: 'HEAD', BATCH_CHANGED_FILES: '["tests/db/live.test.js"]' });
  assert.equal(appended.status, 0, appended.stdout + appended.stderr);
  assert.match(appended.stdout, /"approvedOptional":\[\{"file":"tests\/db\/live\.test\.js","test":"unarmed write probe"/);
  assert.match(appended.stdout, /outside the diff/);
  writeFileSync(join(root, 'tests/db/live.test.js'), multiline.replace('expect(armed).toBe("1")', 'expect(armed).toBe("yes")'));
  const affected = cli(root, 'integration', { ...base, BATCH_BASE: 'HEAD', BATCH_CHANGED_FILES: '["tests/db/live.test.js"]' });
  assert.notEqual(affected.status, 0);
  assert.match(affected.stderr, /affected by the change[^\n]*lies in the edited lines/);
  // A declared module change with no diff at all (the file equals the base) is not a touch either — the diff decides, not the list.
  writeFileSync(join(root, 'tests/db/live.test.js'), multiline);
  const nodiff = cli(root, 'integration', { ...base, BATCH_BASE: 'HEAD', BATCH_CHANGED_FILES: '["tests/db/live.test.js"]' });
  assert.equal(nodiff.status, 0, nodiff.stdout + nodiff.stderr);
  // 5. a non-JavaScript change (SQL migration, the policy file itself) cannot be mapped → all optional tolerance denied
  for (const file of ['supabase/migrations/20260906_security.sql', 'quality-adapter.config.json', 'package.json', 'tools/migrate/samples/billing/contracts.jsonl', 'tests/db/fixtures/rows.csv', 'docs/samples/contracts.jsonl']) {
    const r = cli(root, 'integration', { ...base, BATCH_BASE: 'HEAD', BATCH_CHANGED_FILES: JSON.stringify(['src/math.js', file]) });
    assert.notEqual(r.status, 0, file);
    assert.match(r.stderr, /cannot be mapped to integration modules \(non-JavaScript change cannot be mapped: /, file);
  }
  // 5a. an engine artifact nothing maps to (GENERATED_CHANGE, 2026-09-28) is ignored — the tolerance stays (expectation was stale until 2026-10-10).
  const artifact = cli(root, 'integration', { ...base, BATCH_BASE: 'HEAD', BATCH_CHANGED_FILES: JSON.stringify(['src/math.js', '_bmad-output/seed.json']) });
  assert.equal(artifact.status, 0, artifact.stdout + artifact.stderr);
  // 5b. a non-JavaScript executable referenced by a test module (guard test naming the migration) maps to that module — tolerance kept
  writeFileSync(join(root, 'tests/db/guard.test.js'), 'import { test, expect } from "vitest"; test("guard 20260906_security",()=>expect("supabase/migrations/20260906_security.sql").toContain("20260906_security"));');
  const guarded = cli(root, 'integration', { ...base, BATCH_BASE: 'HEAD', BATCH_CHANGED_FILES: JSON.stringify(['src/math.js', 'supabase/migrations/20260906_security.sql']) });
  assert.equal(guarded.status, 0, guarded.stderr);
  assert.doesNotMatch(guarded.stderr, /cannot be mapped to integration modules/);
  rmSync(join(root, 'tests/db/guard.test.js'));
  // 6. a JavaScript change Vitest cannot map to any integration test → denied as well (impact cannot be established)
  const unmapped = cli(root, 'integration', { ...base, BATCH_BASE: 'HEAD', BATCH_CHANGED_FILES: '["src/orphan.js"]' });
  assert.notEqual(unmapped.status, 0);
  assert.match(unmapped.stderr, /unmapped changed file: src\/orphan\.js/);
  // 7. documents never widen or narrow the scope
  const docs = cli(root, 'integration', { ...base, BATCH_BASE: 'HEAD', BATCH_CHANGED_FILES: '["src/math.js","README.md","docs/notes.txt"]' });
  assert.equal(docs.status, 0, docs.stdout + docs.stderr);
});

test('AST binding: comments, strings and regular-expression literals never establish imports or environment lookups', { skip: !nodeModules }, t => {
  const root = realFixture(t);
  const ts = loadTypeScript(root);
  const src = [
    '// process.env.QA_C',
    '/* env.QA_B */',
    'const s = "process.env.QA_S"',
    "const t = 'x' // env.QA_T",
    'const ok = process.env.QA_OK',
    "const br = fromFile['QA_BR']",
    "const no = settings['QA_NO']",
    'const tpl = `env.QA_TPL ${1}`',
    'const re = /process.env.QA_RX/g',
    'const re2 = x.match(/env.QA_RX2["]/)',
    'if (ok) /process.env.QA_IF/.test(s)',
    'let n = 2; n++ / process.env.QA_POST / 2',
    'const o = {} / process.env.QA_OBJ / 2',
    'const d = total / process.env.QA_DIV / 2',
    'function f() { return /env.QA_RET/.test(s) }',
    '',
  ].join('\n');
  const { envNames, imports } = analyzeSource(ts, src, 'tests/db/x.test.ts');
  assert.deepEqual(['QA_OK', 'QA_BR', 'QA_POST', 'QA_OBJ', 'QA_DIV', 'QA_NO', 'QA_C', 'QA_B', 'QA_S', 'QA_T', 'QA_TPL', 'QA_RX', 'QA_RX2', 'QA_IF', 'QA_RET'].map(k => envNames.has(k)), [true, true, true, true, true, false, false, false, false, false, false, false, false, false, false]);
  assert.deepEqual(imports, []);
  const specs = text => analyzeSource(ts, text, 'tests/db/live.test.ts').imports;
  assert.deepEqual(specs([
    "import { a } from './client'",
    "export { b } from './other'",
    "const c = require('./c')",
    "const d = await import('./sub')",
    "import 'vitest'",
    "// import './commented'",
    'const re = /from "\\.\\/regex"/',
    'const str = "from \'./string\'"',
  ].join('\n')), ['./client', './other', './c', './sub', 'vitest']);
  assert.throws(() => analyzeSource(ts, 'const x = ;', 'tests/db/broken.test.ts'), /does not parse/);
  writeFileSync(join(root, 'tests/db/client.ts'), 'export const a = 1\n');
  const test = 'tests/db/live.test.ts';
  assert.equal(resolvesImport(['./client'], test, 'tests/db/client.ts', root), true);
  assert.equal(resolvesImport(['./client.js'], test, 'tests/db/client.ts', root), true, 'TypeScript ESM .js specifier resolves to the .ts file when no .js file exists');
  writeFileSync(join(root, 'tests/db/client.js'), 'export const a = 2\n');
  assert.equal(resolvesImport(['./client.js'], test, 'tests/db/client.ts', root), false, 'a real .js file at that path is a different module');
  assert.equal(resolvesImport(['./client.js'], test, 'tests/db/client.js', root), true);
  assert.equal(resolvesImport(['./sub'], test, 'tests/db/sub/index.ts', root), true);
  assert.equal(resolvesImport(['vitest', '../client'], test, 'tests/db/client.ts', root), false);
  // A non-source suffix (json/css/…) is a real module path, never an omitted extension.
  assert.equal(resolvesImport(['./client.json'], test, 'tests/db/client.json.ts', root), false);
  assert.equal(resolvesImport(['./client.json'], test, 'tests/db/client.json', root), true);
  assert.equal(resolvesImport(['./styles.css'], test, 'tests/db/styles.css.js', root), false);
});

test('a fully skipped module is classified test by test under a policy; a failed module still ends the run', t => {
  const root = fixture(t);
  const policy = { ...POLICY([optionalEntry()]), root, env: {}, affected: { modules: new Set(), all: false, reasons: [] } };
  const skippedModule = [{ moduleId: join(root, 'tests/db/live.test.js'), state: () => 'skipped', children: { *allTests() { yield { module: { moduleId: join(root, 'tests/db/live.test.js') }, fullName: 'unarmed probe', name: 'unarmed probe', options: { mode: 'skip' }, result: () => ({ state: 'skipped' }) }; } } }];
  const passing = fakeModules(root, [{ file: 'tests/db/other.test.js', tests: [{ name: 'runs', state: 'passed' }] }]);
  const result = assertRunEvidence([...passing, ...skippedModule], [], 'passed', true, policy);
  assert.deepEqual([result.passed, result.skipped.approvedOptional.length, result.skipped.blocking.length], [1, 1, 0]);
  assert.throws(() => assertRunEvidence([...passing, ...skippedModule], [], 'passed', true), /skipped or failed integration module/);
  const failedModule = [{ moduleId: join(root, 'tests/db/bad.test.js'), state: () => 'failed', children: { *allTests() {} } }];
  assert.throws(() => assertRunEvidence([...passing, ...failedModule], [], 'passed', true, policy), /failed integration module/);
});

test('change scope: engine artifacts nothing maps to are ignored; mapped artifacts and real code stay fail-closed', async t => {
  const root = fixture(t);
  mkdirSync(join(root, 'tests/db'), { recursive: true });
  // A guard test that names an artifact by path — that artifact is NOT ignored, it affects the test naming it.
  writeFileSync(join(root, 'tests/db/ledger-guard.test.js'), "const p = '_bmad-output/implementation-artifacts/sprint-status.yaml';\n");
  const mapped = new Map([[resolve(root, '_bmad-output/tools/imported-helper.mjs').replaceAll('\\', '/'), [{ project: { name: 'unit' }, moduleId: join(root, 'tests/db/uses-helper.test.js') }]]]);
  const ctx = { config: { related: undefined }, async getRelevantTestSpecifications() { return mapped.get(this.config.related[0]) ?? []; } };
  const artifacts = [
    '_bmad-output/implementation-artifacts/auto-pipeline-logs/1-44-repair1-kinds.mjs',
    '_bmad-output/implementation-artifacts/auto-pipeline-logs/1-44-quality.json',
    '_bmad-output/implementation-artifacts/auto-pipeline-logs/1-44-dev.log',
    '_bmad-output/implementation-artifacts/screen-check-1-44/scenarios-1-44.mjs',
    'packages/web/auto-pipeline-logs/state.json',
    'coverage/lcov.info',
  ];
  // The 2026-09-27 landing shape: evidence files only → no reason, tolerance stays available.
  const onlyArtifacts = await affectedModules(ctx, root, artifacts);
  assert.deepEqual(onlyArtifacts, { modules: new Set(), all: false, reasons: [], direct: new Set(), transitive: new Set() });
  assert.equal(ctx.config.related, undefined);
  // An artifact a test names (non-JavaScript) or imports (JavaScript) still affects that test — never silently dropped.
  const named = await affectedModules(ctx, root, ['_bmad-output/implementation-artifacts/sprint-status.yaml', '_bmad-output/tools/imported-helper.mjs']);
  assert.deepEqual([...named.modules].sort(), ['tests/db/ledger-guard.test.js', 'tests/db/uses-helper.test.js']);
  assert.equal(named.all, false);
  assert.deepEqual([...named.transitive].sort(), ['tests/db/ledger-guard.test.js', 'tests/db/uses-helper.test.js']);
  assert.equal(named.direct.size, 0);
  const edited = await affectedModules(ctx, root, ['tests/db/live.test.js', '_bmad-output/tools/imported-helper.mjs']);
  assert.deepEqual([...edited.direct], ['tests/db/live.test.js']);
  assert.deepEqual([...edited.transitive], ['tests/db/uses-helper.test.js']);
  // Real code keeps failing closed — artifacts beside it do not launder it.
  const mixed = await affectedModules(ctx, root, [...artifacts, 'src/orphan.js', 'supabase/migrations/20990101000000_x.sql', 'package.json']);
  assert.equal(mixed.all, true);
  assert.deepEqual(mixed.reasons, ['unmapped changed file: src/orphan.js', 'non-JavaScript change cannot be mapped: supabase/migrations/20990101000000_x.sql', 'non-JavaScript change cannot be mapped: package.json']);
  // The pattern is a directory-boundary match — look-alike names are code, not artifacts.
  for (const file of ['src/coverage/report.ts', 'coverage-report.ts', 'src/_bmad-output/x.ts', 'my-auto-pipeline-logs/x.mjs', 'auto-pipeline-logs.mjs']) assert.equal(GENERATED_CHANGE.test(file), false, file);
  const lookalike = await affectedModules(ctx, root, ['src/coverage/report.ts']);
  assert.deepEqual(lookalike.reasons, ['unmapped changed file: src/coverage/report.ts']);
});

test('change scope pattern stays identical to the quality gate judgement exclusion', () => {
  const gate = readFileSync(resolve(fileURLToPath(new URL('.', import.meta.url)), '../engine/runtime/quality-gates.mjs'), 'utf8');
  const declared = /const generated = (\/.*\/);/.exec(gate)?.[1];
  assert.equal(declared, String(GENERATED_CHANGE));
});

test('skipped-test block location: only hunks inside the named test count as touching it; unlocatable tests stay touched', () => {
  const content = [
    "describe('suite', () => {",
    "  it('first one', async () => {",
    "    await run();",
    "    expect(1).toBe(1);",
    "  });",
    "",
    "  it(",
    "    'second one with a long name',",
    "    async (ctx) => {",
    "      ctx.skip();",
    "    },",
    "  );",
    "  it('third one', () => {});",
    "});",
  ].join('\n');
  assert.equal(testTouched(content, [[13, 13]], 'first one'), false);          // hunk on the third test only
  assert.equal(testTouched(content, [[3, 4]], 'first one'), true);             // body of the first test edited
  assert.equal(testTouched(content, [[5, 5]], 'first one'), true);             // its closing line
  assert.equal(testTouched(content, [[10, 10]], 'second one with a long name'), true); // multi-line it( — opener on the previous line
  assert.equal(testTouched(content, [[6, 6]], 'second one with a long name'), false);  // blank line between tests
  assert.equal(testTouched(content, [[13, 13]], 'second one with a long name'), false);
  assert.equal(testTouched(content, [[2, 2]], 'nobody'), true);                // not found → conservative
  assert.equal(testTouched(content, null, 'first one'), true);                 // diff unavailable → conservative
  assert.equal(testTouched(content, [], 'first one'), false);                  // no hunks at all
});

test('diff hunks against a base commit come back as new-file line ranges and feed the memoized touched() probe', t => {
  const root = fixture(t);
  const git = (...args) => { const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  git('init', '-q'); git('config', 'user.email', 'x@y'); git('config', 'user.name', 'x'); git('config', 'commit.gpgsign', 'false');
  mkdirSync(join(root, 'tests/db'), { recursive: true });
  const before = ["it('a', () => {", "  one();", "});", "it('b', () => {", "  two();", "});", ''].join('\n');
  writeFileSync(join(root, 'tests/db/live.test.js'), before);
  git('add', '.'); git('commit', '-q', '-m', 'base');
  const after = ["it('a', () => {", "  one();", "});", "it('b', () => {", "  two();", "});", "it('c', () => {", "  three();", "});", ''].join('\n');
  writeFileSync(join(root, 'tests/db/live.test.js'), after);
  assert.deepEqual(diffHunks(root, 'HEAD', 'tests/db/live.test.js'), [[7, 9]]);
  const touched = touchedByDiff(root, 'HEAD');
  assert.equal(touched('tests/db/live.test.js', 'a'), false);
  assert.equal(touched('tests/db/live.test.js', 'c'), true);
  assert.equal(touched('tests/db/missing.test.js', 'a'), true);
  assert.equal(diffHunks(root, 'no-such-base', 'tests/db/live.test.js'), null);
});
