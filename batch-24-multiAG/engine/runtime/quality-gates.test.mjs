import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { splitDiffByFile } from './quality-rules.mjs';
import { classifyRisk, changedCoverage, gatePlan, authorizationVerdict, runQuality, fingerprint, collectChanges, executeGate, executedTestVerdict, apiAuthorizationVerdict, qualityRunOutcome, qualityFailureKind } from './quality-gates.mjs';
import { testIntegrityFindings } from './quality-rules.mjs';
import { readRecord } from './schema-migration.mjs';

const diff = (file, added, removed = []) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,${removed.length} +1,${added.length} @@\n${removed.map(x => '-' + x).concat(added.map(x => '+' + x)).join('\n')}\n`;
const names = risk => gatePlan({ typecheck: 'x', lint: 'x', 'test:affected': 'x', coverage: 'x', 'test:api': 'x', 'test:authorization': 'x', 'test:security': 'x', 'test:perf': 'x' }, risk).map(g => g.name);
for (const [file, lines, category] of [
  ['README.md', ['hello'], 'docs'], ['public/logo.svg', ['<svg/>'], 'docs'],
  ['src/math.ts', ['// better comment'], 'docs'], ['src/math.ts', ['export const x = 1'], 'fast'],
  ['src/api/item.ts', ['export const GET = handler'], 'api'], ['db/migrations/a.sql', ['ALTER TABLE users ADD name text'], 'auth-db'],
  ['src/cache/item.ts', ['export const cached = 1'], 'performance'], ['package.json', ['{}'], 'standard'],
]) test(`risk normal classification ${category}: ${file}`, () => {
  const risk = classifyRisk({ files: [file], diff: diff(file, lines) });
  assert.equal(risk.category, category);
  if (category === 'docs') assert.deepEqual(names(risk), []);
  if (category === 'fast') assert.deepEqual(names(risk), ['typecheck', 'lint', 'unit', 'coverage']);
});
test('API uses affected integration; authorization/security only auth-db', () => {
  const api = classifyRisk({ files: ['src/api/items.ts'], diff: diff('src/api/items.ts', ['export const GET = handler']) });
  assert.ok(names(api).includes('api')); assert.ok(!names(api).includes('authorization')); assert.ok(!names(api).includes('performance'));
  const auth = classifyRisk({ files: ['src/auth.ts'], diff: diff('src/auth.ts', ['export const requireAuth = fn']) });
  assert.ok(names(auth).includes('authorization')); assert.ok(names(auth).includes('security'));
});
test('ordinary batch/queue path does not trigger performance merely by name', () => {
  assert.equal(classifyRisk({ files: ['src/batch/queue.mjs'], diff: diff('src/batch/queue.mjs', ['export const label = 1']) }).performance, false);
});
test('removed auth/performance expressions still trigger required tests', () => {
  const r = classifyRisk({ files: ['src/x.ts'], diff: diff('src/x.ts', ['const x = []'], ['const x = Promise.all(items); requireAuth(x)']) });
  assert.equal(r.authDb, true); assert.equal(r.performance, true);
});
const coverageDiff = diff('src/x.ts', Array.from({ length: 10 }, (_, n) => `const x${n} = ${n}`));
const lcov = hits => `SF:src/x.ts\n${Array.from({ length: 10 }, (_, n) => `DA:${n + 1},${n < hits ? 1 : 0}`).join('\n')}\nend_of_record\n`;
test('coverage boundary exactly 90% passes; 80% fails', () => {
  assert.equal(changedCoverage({ diff: coverageDiff, lcov: lcov(9) }).result, 'pass');
  assert.equal(changedCoverage({ diff: coverageDiff, lcov: lcov(8) }).result, 'fail');
});
test('coverage missing/excluded changed line is not verified', () => {
  assert.equal(changedCoverage({ diff: coverageDiff, lcov: '' }).result, 'not-verified');
  const c = changedCoverage({ diff: coverageDiff, lcov: lcov(10).replace('DA:10,1', '') });
  // 2026-09-08 4-2: an instrumented file's added line without a DA row is a non-statement line (V8 LCOV lists DA only for statements) — excluded, not unknown
  assert.deepEqual(c.unknown, []); assert.equal(c.result, 'pass');
  // a file with no LCOV record at all stays unknown (never loaded/instrumented — fail closed)
  const u = changedCoverage({ diff: coverageDiff, lcov: 'SF:src/other.ts\nDA:1,1\nend_of_record\n' });
  assert.equal(u.unknown.length, 10); assert.equal(u.result, 'not-verified');
});
test('branch diff coverage cannot be hidden by full line coverage', () => {
  const c = changedCoverage({ diff: coverageDiff, lcov: lcov(10).replace('end_of_record', 'BRDA:1,0,0,1\nBRDA:1,0,1,-\nend_of_record') });
  assert.equal(c.percent, 100); assert.equal(c.branchPercent, 50); assert.equal(c.result, 'fail');
});
test('coverage comments and structural lines have no denominator; malformed counts fail', () => {
  assert.equal(changedCoverage({ diff: diff('src/x.ts', ['// c', '}', 'import x from "x"']), lcov: '' }).result, 'pass');
  assert.throws(() => changedCoverage({ diff: coverageDiff, lcov: 'SF:src/x.ts\nDA:NaN,-2' }), /invalid LCOV/);
});
test('coverage uses diff lines instead of unrelated whole repository misses', () => {
  assert.equal(changedCoverage({ diff: coverageDiff, lcov: lcov(10) + 'SF:src/unrelated.ts\nDA:1,0\nend_of_record' }).percent, 100);
});
const authReport = () => ({ nonce: 'fresh', codeFingerprint: 'fp', endpoints: [{ source: 'src/api/items.ts', method: 'GET', route: '/items', authorizationApplied: true, cases: { anonymous: 401, forbidden: 403, allowed: 200, crossTenant: 404 } }] });
test('authorization normal 401/403/2xx/tenant isolation contract passes', () => {
  assert.equal(authorizationVerdict(authReport(), { nonce: 'fresh', codeFingerprint: 'fp', endpoints: [{ source: 'src/api/items.ts', method: 'GET', route: '/items' }] }).result, 'pass');
});
for (const kind of ['anonymous', 'forbidden', 'allowed', 'crossTenant']) test(`authorization failure blocks wrong ${kind}`, () => {
  const r = authReport(); r.endpoints[0].cases[kind] = 500;
  assert.equal(authorizationVerdict(r, { nonce: 'fresh', codeFingerprint: 'fp' }).result, 'fail');
});
test('authorization boundary rejects missing, stale, incomplete, no-middleware reports', () => {
  for (const report of [null, {}, { ...authReport(), nonce: 'old' }, { ...authReport(), endpoints: [] }]) assert.equal(authorizationVerdict(report, { nonce: 'fresh', codeFingerprint: 'fp' }).result, 'not-verified');
  assert.equal(authorizationVerdict(authReport(), { nonce: 'fresh', codeFingerprint: 'fp', endpoints: [{ source: 'src/api/missing.ts', method: 'GET', route: '/missing' }] }).result, 'fail');
  const r = authReport(); r.endpoints[0].authorizationApplied = false;
  assert.equal(authorizationVerdict(r, { nonce: 'fresh', codeFingerprint: 'fp' }).result, 'fail');
});
for (const [file, lines, removed, rule] of [
  ['tests/a.test.ts', ['test.only("x", () => {})'], [], 'test-only'],
  ['tests/a.test.ts', ['test.skip("x", () => {})'], [], 'test-skip'],
  ['tests/a.test.ts', ['test("x", () => {})'], [], 'empty-test'],
  ['tests/a.test.ts', ['assert.ok(true)'], [], 'trivial-assertion'],
  ['tests/a.test.ts', ['expect(x).toBeTruthy()'], ['expect(x).toEqual({id: 1})'], 'assertion-weakened'],
  ['src/x.ts', ['/* c8 ignore next */'], [], 'coverage-exclude'],
  ['tsconfig.json', ['"strict": false'], [], 'gate-config-weakened'],
  ['tests/a.test.ts', [], ['test("gone", () => assert.equal(x, 1))'], 'deleted-test-case'],
]) test(`bypass failure blocks ${rule}`, () => {
  assert.ok(testIntegrityFindings({ diff: diff(file, lines, removed) }).some(f => f.rule === rule && f.level === 'block'));
});
test('legacy migration preserves queue/ledger and unknown fields, changes only schema namespace', () => {
  const old = { schema: 'night-batch-ops/ledger/1', days: { today: [1, 2] }, nested: { schema: 'auto-story-finish/verification/1', completion: { verdict: 'not-verified' } } };
  const next = readRecord(JSON.stringify(old));
  assert.equal(next.schema, 'batch-24-multiag/ledger/1'); assert.equal(next.nested.schema, 'batch-24-multiag/verification/1'); assert.deepEqual(next.days, old.days); assert.equal(next.nested.completion.verdict, 'not-verified');
});

function fixture(t, { docs = false, scripts = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'quality-policy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (p, text) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), text); };
  const git = args => { const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git(['init', '-q']); git(['config', 'user.name', 'fixture']); git(['config', 'user.email', 'fixture@example.invalid']);
  put('.gitignore', 'coverage/\n_bmad-output/\n');
  put('package.json', JSON.stringify({ scripts: docs ? {} : { typecheck: 'node tools/typecheck.mjs', lint: 'node tools/lint.mjs', 'test:affected': 'node tools/unit.mjs', coverage: 'node tools/coverage.mjs', ...scripts } }));
  git(['add', '.']); git(['commit', '-qm', 'baseline']);
  if (docs) put('README.md', 'documentation\n');
  else {
    put('src/math.ts', 'export const value = 1\n');
    put('tests/math.test.ts', 'test("normal value", () => assert.equal(value, 1))\ntest("rejects invalid", () => assert.throws(bad))\ntest("boundary empty", () => assert.equal(size([]), 0))\n');
  }
  return { root, put, git };
}
const fake = (fx, calls, options = {}) => async (gate) => {
  calls.push(gate.name);
  if (gate.name === 'coverage') fx.put('coverage/lcov.info', `SF:src/math.ts\nDA:1,${options.miss ? 0 : 1}\nend_of_record\n`);
  return { ...gate, command: `npm run ${gate.script}`, result: options.fail === gate.name ? 'fail' : 'pass', exit: options.fail === gate.name ? 1 : 0, durationMs: 1, output: 'ok 1 - normal value\nok 2 - rejects invalid\nok 3 - boundary empty' };
};
test('run normal: docs execute zero commands; cache reuses exact code and base', async t => {
  const fx = fixture(t, { docs: true }); const calls = [];
  const a = await runQuality({ root: fx.root, execute: fake(fx, calls) });
  assert.equal(a.verdict, 'ready'); assert.equal(a.risk.category, 'docs'); assert.deepEqual(calls, []);
  assert.equal((await runQuality({ root: fx.root, execute: fake(fx, calls) })).cacheHit, true);
});
test('run normal: mandatory gates, fresh changed coverage, fingerprint, cache then invalidation', async t => {
  const fx = fixture(t), calls = [];
  const first = await runQuality({ root: fx.root, execute: fake(fx, calls) });
  assert.equal(first.verdict, 'ready'); assert.equal(first.coverage.percent, 100); assert.equal(first.codeFingerprint, fingerprint(fx.root));
  assert.deepEqual(calls, ['typecheck', 'lint', 'unit', 'coverage']);
  assert.equal((await runQuality({ root: fx.root, execute: fake(fx, calls) })).cacheHit, true);
  fx.put('src/math.ts', 'export const value = 2\n');
  assert.equal((await runQuality({ root: fx.root, execute: fake(fx, calls) })).cacheHit, undefined);
});
test('run failure: uncovered code prevents ready and is not cached', async t => {
  const fx = fixture(t), calls = [];
  const a = await runQuality({ root: fx.root, execute: fake(fx, calls, { miss: true }) });
  assert.equal(a.verdict, 'not-ready'); assert.equal(a.coverage.percent, 0);
  const b = await runQuality({ root: fx.root, execute: fake(fx, calls) }); assert.equal(b.cacheHit, undefined); assert.equal(b.verdict, 'ready');
});
test('run failure: missing script, missing test kinds and RED fast gate stop', async t => {
  const fx = fixture(t, { scripts: { typecheck: '' } }), calls = [];
  const a = await runQuality({ root: fx.root, execute: fake(fx, calls) });
  assert.equal(a.verdict, 'not-verified'); assert.equal(a.gates[0].result, 'required-missing'); assert.deepEqual(calls, []);
  fx.put('tests/math.test.ts', 'test("normal", () => assert.equal(value, 1))\n');
  assert.equal((await runQuality({ root: fx.root, execute: fake(fx, calls) })).verdict, 'not-ready');
});
test('run boundary: stale LCOV cannot pass a command that emits no report', async t => {
  const fx = fixture(t); fx.put('coverage/lcov.info', 'SF:src/math.ts\nDA:1,1\nend_of_record');
  const a = await runQuality({ root: fx.root, execute: async gate => ({ ...gate, result: 'pass', exit: 0, output: 'ok 1 - normal value\nok 2 - rejects invalid\nok 3 - boundary empty' }) });
  assert.equal(a.coverage.result, 'not-verified'); assert.equal(a.verdict, 'not-ready');
});
test('run failure: command changes code after validation', async t => {
  const fx = fixture(t), calls = []; const run = fake(fx, calls);
  const a = await runQuality({ root: fx.root, execute: async (g, c) => { const r = await run(g, c); if (g.name === 'coverage') fx.put('src/math.ts', 'export const value = 9\n'); return r; } });
  assert.equal(a.verdict, 'not-ready'); assert.notEqual(a.codeFingerprint, a.afterFingerprint);
});
test('execute gate rejects missing commands and captures actual process failure', async t => {
  const fx = fixture(t, { scripts: { lint: 'node -e "process.exit(7)"' } });
  assert.equal((await executeGate({ name: 'missing', script: null }, { root: fx.root })).result, 'required-missing');
  const r = await executeGate({ name: 'lint', script: 'lint' }, { root: fx.root }); assert.equal(r.exit, 7); assert.equal(r.result, 'fail'); assert.ok(r.durationMs >= 0);
});
test('collect changes includes committed branch diff and untracked additions', t => {
  const fx = fixture(t); const base = fx.git(['rev-parse', 'HEAD']); fx.git(['add', '.']); fx.git(['commit', '-qm', 'implementation']);
  fx.put('extra.md', 'extra'); const c = collectChanges(fx.root, base); assert.ok(c.files.includes('src/math.ts')); assert.ok(c.files.includes('extra.md')); assert.throws(() => collectChanges(fx.root, 'missing-ref'));
});


test('comment normal: inline/block comments are docs while literal changes remain code', () => {
  for (const [added,removed] of [['const n = 1; // new','const n = 1; // old'],['/* revised */','/* before */']]) assert.equal(classifyRisk({files:['src/a.ts'],diff:diff('src/a.ts',[added],[removed])}).category,'docs');
  assert.equal(classifyRisk({files:['src/a.ts'],diff:diff('src/a.ts',['const url="https://new"'],['const url="https://old"'])}).category,'fast');
  assert.equal(classifyRisk({files:['src/a.ts'],diff:diff('src/a.ts',['const text="a  b"'],['const text="a b"'])}).category,'fast');
});
test('custom sensitivity can add required scopes; docs still require no code tests', () => {
  const r = classifyRisk({files:['src/list.ts'],diff:diff('src/list.ts',['export const x = 1']),sensitivePaths:{api:['src/list'],authDb:['src/list'],performance:['src/list']}});
  assert.equal(r.category,'auth-db');assert.equal(r.api,true);assert.equal(r.performance,true);
  assert.equal(classifyRisk({files:['README.md'],diff:diff('README.md',['text']),sensitivePaths:{performance:['README']}}).category,'docs');
});
test('executed tests failure: exit zero without passing cases and quoted fake cases are insufficient', () => {
  const d=diff('tests/x.test.ts',["test('normal', () => assert.equal(x, 1))"]);
  assert.equal(executedTestVerdict(d,'# tests 0').result,'not-verified');
  assert.equal(executedTestVerdict(d,'not ok 1 - normal').result,'not-verified');
  assert.equal(executedTestVerdict(d,'ok 1 - normal # SKIP condition').result,'not-verified');
  assert.equal(executedTestVerdict(d,'ok 1 - normal').result,'pass');
  assert.equal(executedTestVerdict(diff('tests/x.test.ts',[`const quoted = "test('fake', () => assert.ok(x))";`]),'ok 1 - fake').result,'not-verified');
});
test('API report boundary: explicit public reason, stale nonce, missing endpoint and missing authorization', () => {
  const context={nonce:'n',codeFingerprint:'f',endpoints:[{source:'src/api/x.ts',method:'GET',route:'/x'}]};
  const report={nonce:'n',codeFingerprint:'f',endpoints:[{source:'src/api/x.ts',method:'GET',route:'/x',public:true,publicReason:'Public health endpoint with no tenant data'}]};
  assert.equal(apiAuthorizationVerdict(report,context).result,'pass');
  assert.equal(apiAuthorizationVerdict({...report,nonce:'old'},context).result,'not-verified');
  assert.equal(apiAuthorizationVerdict({...report,endpoints:[]},context).result,'fail');
  assert.equal(apiAuthorizationVerdict({...report,endpoints:[{...report.endpoints[0],publicReason:''}]},context).result,'fail');
});
test('run normal: commands shared by unit and coverage execute once; independent checks overlap', async t => {
  const fx=fixture(t,{scripts:{'test:affected':'node both.mjs',coverage:'node both.mjs'}}),calls=[];
  let active=0,peak=0;
  const result=await runQuality({root:fx.root,execute:async (g)=>{
    calls.push(g.name);active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,15));
    if(g.name==='unit') fx.put('coverage/lcov.info','SF:src/math.ts\nDA:1,1\nend_of_record\n');
    active--;return {...g,result:'pass',exit:0,durationMs:15,output:'ok 1 - normal value\nok 2 - rejects invalid\nok 3 - boundary empty'};
  }});
  assert.equal(result.verdict,'ready',JSON.stringify(result));assert.equal(peak,3);assert.deepEqual(calls,['typecheck','lint','unit']);assert.equal(result.gates.find(g=>g.name==='coverage').sharedCommand,true);
});
test('run failure: API/security/performance required-missing, irrelevant optional commands absent', async t => {
  for(const [path,gate] of [['src/api/x.ts','api'],['src/auth/session.ts','security'],['src/cache/x.ts','performance']]){
    const fx=fixture(t);fx.put(path,gate==='api'?"app.get('/x', handler)\n":'export const value = 1\n');const r=await runQuality({root:fx.root,execute:fake(fx,[])});
    assert.equal(r.verdict,'not-verified');assert.equal(r.gates.find(g=>g.name===gate).result,'required-missing');
  }
});
test('run landing normal/full failure: one full and integration; no worker coverage or performance rerun', async t => {
  const fx=fixture(t,{scripts:{'test:all':'node full.mjs','test:integration':'node integration.mjs'}}),calls=[];
  const result=await runQuality({root:fx.root,phase:'landing',execute:fake(fx,calls)});
  assert.equal(result.verdict,'ready');assert.deepEqual(calls,['full','integration']);
  fx.put('src/math.ts','export const value = 2\n');const next=[];
  assert.equal((await runQuality({root:fx.root,phase:'landing',execute:fake(fx,next,{fail:'full'})})).verdict,'not-ready');assert.deepEqual(next,['full']);
});
test('run auth/API normal and failure: fresh complete reports plus changed coverage are mandatory', async t => {
  const fx=fixture(t,{scripts:{'test:api':'node api.mjs','test:security':'node security.mjs','test:authorization':'node authorization.mjs'}});
  fx.put('src/api/auth.ts',"app.get('/auth', authorize)\n");
  const run=async (g,c)=>{
    if(g.name==='coverage') fx.put('coverage/lcov.info','SF:src/math.ts\nDA:1,1\nend_of_record\nSF:src/api/auth.ts\nDA:1,1\nend_of_record\n');
    const report={nonce:c.env.BATCH_VERIFICATION_NONCE,codeFingerprint:c.env.BATCH_CODE_FINGERPRINT,endpoints:[{source:'src/api/auth.ts',method:'GET',route:'/auth',authorizationApplied:true,cases:{anonymous:401,forbidden:403,allowed:204,crossTenant:404}}]};
    if(g.name==='api') fx.put('coverage/api-authorization.json',JSON.stringify(report));
    if(g.name==='authorization') fx.put('coverage/authorization.json',JSON.stringify(report));
    return {...g,result:'pass',exit:0,output:'ok 1 - normal value\nok 2 - rejects invalid\nok 3 - boundary empty'};
  };
  const r=await runQuality({root:fx.root,execute:run});assert.equal(r.verdict,'ready',JSON.stringify(r));assert.equal(r.api.result,'pass');assert.equal(r.authorization.result,'pass');
  fx.put('src/math.ts','export const value = 3\n');
  const bad=await runQuality({root:fx.root,execute:async(g,c)=>{const out=await run(g,c);if(g.name==='authorization')fx.put('coverage/authorization.json','{}');return out;}});
  assert.equal(bad.verdict,'not-ready');assert.equal(bad.authorization.result,'not-verified');
});

test('API handler outside conventional directory requires authorization evidence for that source', () => {
  const risk=classifyRisk({files:['src/server.ts'],diff:'diff --git a/src/server.ts b/src/server.ts\n--- a/src/server.ts\n+++ b/src/server.ts\n@@ -0,0 +1 @@\n+export const GET = () => response();\n'});
  assert.equal(risk.category,'api'); assert.deepEqual(risk.apiFiles,['src/server.ts']);
});

test('cache failure: a ready label with missing gate evidence forces verification again', async t => {
  const fx=fixture(t),calls=[]; const first=await runQuality({root:fx.root,execute:fake(fx,calls)});
  const dir=join(fx.root,'_bmad-output/implementation-artifacts/auto-pipeline-logs/quality-cache');
  const { readdirSync }=await import('node:fs'); const file=join(dir,readdirSync(dir)[0]);
  writeFileSync(file,JSON.stringify({...first,gates:[]})); const next=[];
  const result=await runQuality({root:fx.root,execute:fake(fx,next)}); assert.equal(result.verdict,'ready');assert.equal(result.cacheHit,undefined);assert.equal(next.length,4);
  const before=fingerprint(fx.root);fx.put('.claude/pipeline-settings.json','{"permissions":{"deny":[]}}');assert.notEqual(fingerprint(fx.root),before);
});


test('cache failure matrix: incomplete, stale, failed, low-coverage and unexecuted evidence never authorizes reuse', async t => {
  const fx=fixture(t),first=await runQuality({root:fx.root,execute:fake(fx,[])});
  assert.equal(first.verdict,'ready');
  const dir=join(fx.root,'_bmad-output/implementation-artifacts/auto-pipeline-logs/quality-cache');
  const {readdirSync}=await import('node:fs'),file=join(dir,readdirSync(dir)[0]);
  const mutations=[
    c=>{c.schema='legacy/quality/1'},c=>{c.commit='old'},c=>{c.phase='landing'},
    c=>{c.afterFingerprint='changed'},c=>{c.gates=null},
    c=>{c.gates[0].result='fail'},c=>{c.gates[0].exit=1},c=>{c.gates[0].script='unknown'},
    c=>{delete c.coverage},c=>{c.coverage.unknown=['src/math.ts:1']},
    c=>{c.coverage.percent=89.9},c=>{c.coverage.branchPercent=89.9},
    c=>{c.coverage.minimum=0},c=>{c.executedTests.result='not-verified'},
    c=>{c.testEvidence.result='not-verified'},
  ];
  for(const mutate of mutations){
    const cached=structuredClone(first);mutate(cached);writeFileSync(file,JSON.stringify(cached));
    const calls=[],r=await runQuality({root:fx.root,execute:fake(fx,calls)});
    assert.equal(r.cacheHit,undefined);assert.equal(r.verdict,'ready');assert.equal(calls.length,4);
  }
});


test('comment language boundary: SQL/Python/template comments are docs; quoted SQL and hash values remain code',()=>{
  for(const [path,added,removed] of [['db/schema.sql','-- updated explanation','-- previous explanation'],['src/task.py','# new explanation','# previous explanation'],['src/view.vue','<!-- new explanation -->','<!-- previous explanation -->']]) assert.equal(classifyRisk({files:[path],diff:diff(path,[added],[removed])}).category,'docs');
  assert.equal(classifyRisk({files:['db/schema.sql'],diff:diff('db/schema.sql',["SELECT '-- new'"],["SELECT '-- old'"])}).category,'auth-db');
  assert.equal(classifyRisk({files:['src/task.py'],diff:diff('src/task.py',['value = "# new"'],['value = "# old"'])}).category,'fast');
});

test('coverage ignores non-JS sources (SQL migrations) and project coverageExclude prefixes (2026-09-10 5-3)', () => {
  const sqlDiff = diff('supabase/migrations/20260910190500_x.sql', ['create table public.t (id int);', 'grant select on public.t to authenticated;'])
  assert.equal(changedCoverage({ diff: coverageDiff + sqlDiff, lcov: lcov(10) }).unknown.length, 0)
  assert.equal(changedCoverage({ diff: coverageDiff + sqlDiff, lcov: lcov(10) }).result, 'pass')
  const denoDiff = diff('supabase/functions/fn/policy.ts', ['export const a = 1', 'export const b = 2'])
  assert.equal(changedCoverage({ diff: coverageDiff + denoDiff, lcov: lcov(10) }).result, 'not-verified')
  assert.equal(changedCoverage({ diff: coverageDiff + denoDiff, lcov: lcov(10), exclude: ['supabase/functions/'] }).result, 'pass')
})

test('authorization accepts an intentionally public endpoint only with a specific publicReason (2026-09-10 outbox-dispatch)', () => {
  const pub = { source: 'supabase/functions/outbox-dispatch/index.ts', method: 'POST', route: '/functions/v1/outbox-dispatch', public: true, publicReason: 'pg_cron 이 공유 시크릿 헤더로 호출하는 발송 워커 — 사용자 역할 케이스가 존재하지 않는다' };
  const scope = [{ source: pub.source, method: 'POST', route: pub.route }];
  assert.equal(authorizationVerdict({ nonce: 'fresh', codeFingerprint: 'fp', endpoints: [pub] }, { nonce: 'fresh', codeFingerprint: 'fp', endpoints: scope }).result, 'pass');
  assert.equal(authorizationVerdict({ nonce: 'fresh', codeFingerprint: 'fp', endpoints: [{ ...pub, publicReason: 'short' }] }, { nonce: 'fresh', codeFingerprint: 'fp', endpoints: scope }).result, 'fail');
  assert.equal(authorizationVerdict({ nonce: 'fresh', codeFingerprint: 'fp', endpoints: [{ ...pub, public: false }] }, { nonce: 'fresh', codeFingerprint: 'fp', endpoints: scope }).result, 'fail');
})

// ---- 2026-10-08 실사고: coverage::ready 반복 STOP (2-18 R5 · 1-54 · 4-22) ----
// 러너 클론의 `git ls-files -z --cached --others` 출력이 1,054,484 바이트로 spawnSync 기본 maxBuffer(1 MiB)를 넘어
// ENOBUFS → fingerprint() 가 'cannot fingerprint code' 를 던짐 → quality-gates CLI 가 보고서를 못 쓰고 exit 1 →
// 파이프라인이 **어제의 docs/ready 보고서**를 다시 읽어 coverage.result 'not-required' !== 'pass' 로 coverage 실패로 분류했다.
test('fingerprint: tracked file list over 1 MiB still fingerprints (ENOBUFS 실사고 2026-10-08)', t => {
  const fx = fixture(t, { docs: true });
  const blob = fx.git(['hash-object', '-w', '--stdin']);
  const dir = 'd/' + 'x'.repeat(150);
  const lines = Array.from({ length: 7000 }, (_, i) => `100644 ${blob}\t${dir}/f${i}.md`).join('\n') + '\n';
  const r = spawnSync('git', ['update-index', '--index-info'], { cwd: fx.root, input: lines, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const size = spawnSync('git', ['ls-files', '-z', '--cached'], { cwd: fx.root, maxBuffer: 64 * 1024 * 1024 }).stdout.length;
  assert.ok(size > 1024 * 1024, `fixture must exceed 1 MiB (got ${size})`);
  assert.match(fingerprint(fx.root), /^[0-9a-f]{64}$/);
});
test('run boundary: fingerprint fails once → retried once → normal verdict', async t => {
  const fx = fixture(t, { docs: true }); let n = 0;
  const flaky = root => { if (n++ === 0) throw new Error('cannot fingerprint code'); return fingerprint(root); };
  const r = await runQuality({ root: fx.root, execute: fake(fx, []), fingerprintCode: flaky });
  assert.equal(r.verdict, 'ready'); assert.equal(n, 2);
});
test('run failure: fingerprint fails twice → not-verified report instead of an exception (no stale report)', async t => {
  const fx = fixture(t); const calls = []; let n = 0;
  const broken = () => { n++; throw new Error('cannot fingerprint code'); };
  const r = await runQuality({ root: fx.root, execute: fake(fx, calls), fingerprintCode: broken });
  assert.equal(r.verdict, 'not-verified'); assert.match(r.why, /cannot fingerprint code/); assert.equal(n, 2);
  assert.deepEqual(calls, [], 'no gate runs without a code fingerprint');
});
test('outcome normal: fresh ready report with exit 0 is GREEN without mismatch', () => {
  const o = qualityRunOutcome({ status: 0, report: { verdict: 'ready', gates: [] } });
  assert.equal(o.code, 0); assert.equal(o.mismatch, null); assert.equal(o.policy.verdict, 'ready');
});
test('outcome boundary: ready report with non-zero exit trusts verdict and records the mismatch', () => {
  const o = qualityRunOutcome({ status: 1, report: { verdict: 'ready', gates: [], coverage: { result: 'not-required' } } });
  assert.equal(o.code, 0); assert.match(o.mismatch, /exit=1/); assert.match(o.mismatch, /verdict=ready/);
  const killed = qualityRunOutcome({ status: null, report: { verdict: 'ready', gates: [] } });
  assert.equal(killed.code, 0); assert.match(killed.mismatch, /exit=null/);
});
test('outcome failure: missing report is not-verified RED; not-ready with exit 0 stays RED', () => {
  const missing = qualityRunOutcome({ status: 1, report: null, stderr: 'quality not-verified: cannot fingerprint code\n' });
  assert.equal(missing.code, 1); assert.equal(missing.policy.verdict, 'not-verified'); assert.match(missing.policy.why, /cannot fingerprint code/);
  const lying = qualityRunOutcome({ status: 0, report: { verdict: 'not-ready', gates: [] } });
  assert.equal(lying.code, 1); assert.match(lying.mismatch, /verdict=not-ready/);
  assert.equal(qualityRunOutcome({ status: 0, report: { verdict: 'not-verified', gates: [] } }).code, 1);
  assert.equal(qualityRunOutcome({ status: 0, report: 'garbage' }).code, 1);
});
test('failure kind: coverage not-required is not a coverage failure; fail/not-verified still are', () => {
  assert.notEqual(qualityFailureKind({ coverage: { result: 'not-required' } }, null), 'coverage');
  assert.equal(qualityFailureKind({ coverage: { result: 'not-required' } }, { name: 'unit' }), 'unit');
  // 2026-10-08: 게이트 전부 pass 인데 권한 보고서가 not-verified 면 원인 이름은 authorization 이다(lint 로 오표기 금지)
  assert.equal(qualityFailureKind({ coverage: { result: 'pass' }, authorization: { result: 'not-verified' }, gates: [{ name: 'lint', result: 'pass' }] }, undefined), 'authorization');
  assert.equal(qualityFailureKind({ coverage: { result: 'pass' }, api: { result: 'fail' } }, undefined), 'api');
  assert.equal(qualityFailureKind({ coverage: { result: 'pass' }, authorization: { result: 'pass' } }, { name: 'unit' }), 'unit');
  assert.equal(qualityFailureKind({ coverage: { result: 'fail' } }, null), 'coverage');
  assert.equal(qualityFailureKind({ coverage: { result: 'not-verified' } }, { name: 'coverage' }), 'coverage');
  assert.equal(qualityFailureKind({ coverage: { result: 'pass' } }, { name: 'lint' }), 'lint');
  assert.equal(qualityFailureKind({ integrity: [{ level: 'block' }], coverage: { result: 'fail' } }, null), 'integrity');
  assert.equal(qualityFailureKind({ executedTests: { result: 'not-verified' }, coverage: { result: 'fail' } }, null), 'unit-evidence');
  assert.equal(qualityFailureKind({ verdict: 'not-verified' }, null), 'quality');
});

// 2026-12-19 BarosOne 원장 403 · 👤 「전부 추천대로」: 고객사 격리 검사(C2 = test:security)를 보안 위험 분류와 무관하게 매 변경에 넣는다 —
// 엔진에 박지 않고 프로젝트 설정 quality.config.json 「alwaysGates」 로 고른다.
test('alwaysGates — 위험 분류와 무관하게 고른 관문을 매 변경에 넣고, 문서 전용·착지 단계는 종전대로', () => {
  const scripts = { typecheck: 'x', lint: 'x', 'test:affected': 'x', coverage: 'x', 'test:security': 'x' };
  const fast = classifyRisk({ files: ['src/math.ts'], diff: diff('src/math.ts', ['export const x = 1']) });
  assert.ok(!gatePlan(scripts, fast).some(g => g.name === 'security'), '설정이 없으면 종전대로 빠진다');
  const sec = gatePlan(scripts, fast, 'worker', { alwaysGates: ['security'] }).find(g => g.name === 'security');
  assert.equal(sec?.script, 'test:security'); assert.match(sec.reason, /alwaysGates/);
  const auth = classifyRisk({ files: ['src/auth.ts'], diff: diff('src/auth.ts', ['export const requireAuth = fn']) });
  assert.equal(gatePlan(scripts, auth, 'worker', { alwaysGates: ['security'] }).filter(g => g.name === 'security').length, 1, '이미 고른 관문은 겹치지 않는다');
  const docs = classifyRisk({ files: ['README.md'], diff: diff('README.md', ['hi']) });
  assert.deepEqual(gatePlan(scripts, docs, 'worker', { alwaysGates: ['security'] }), []);
  assert.ok(!gatePlan(scripts, fast, 'landing', { alwaysGates: ['security'] }).some(g => g.name === 'security'));
  assert.ok(!gatePlan(scripts, fast, 'worker', { alwaysGates: ['nope'] }).some(g => g.name === 'nope'), '모르는 이름은 무시');
});

// ── 2026-12-25 검사 범위 이월 — 보존 커밋 뒤에도 그 스토리 파일만 옛 기준에서 다시 본다 ──
test('collectChanges scope: only the story files since base plus the current tree; other commits are left out', () => {
  const root = mkdtempSync(join(tmpdir(), 'scope-'));
  const g = (...a) => { const r = spawnSync('git', a, { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const put = (p, body) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), body); };
  const commit = m => { g('add', '-A'); g('commit', '-q', '-m', m); return g('rev-parse', 'HEAD'); };
  try {
    g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'core.autocrlf', 'false');
    put('src/gone.ts', 'export const gone = 1\n'); put('src/crlf.ts', 'export const a = 1\r\nexport const b = 1\r\n'); put('src/keep.ts', 'export const k = 1\n');
    const base = commit('base');
    const mine = ['src/gone.ts', 'src/crlf.ts', 'src/한글 이름.ts', 'src/[id].ts', 'src/same.ts'];
    rmSync(join(root, 'src/gone.ts')); put('src/crlf.ts', 'export const a = 1\r\nexport const b = 2\r\n'); put('src/한글 이름.ts', 'export const h = 1\n'); put('src/[id].ts', 'export const id = 1\n');
    commit('STOP');
    put('src/i.ts', 'export const other = 1\n'); put('src/other.ts', 'export const other = 2\n'); commit('someone else'); // src/i.ts = `[id]` 를 glob 으로 읽으면 걸리는 이름
    put('src/keep.ts', 'export const k = 2\n'); put('src/new.ts', 'export const n = 1\n');
    const scoped = collectChanges(root, base, mine);
    assert.deepEqual(scoped.changes.map(c => `${c.status} ${c.path}`).sort(), ['A src/[id].ts', 'A src/new.ts', 'A src/한글 이름.ts', 'D src/gone.ts', 'M src/crlf.ts', 'M src/keep.ts']);
    assert.equal(scoped.base, base);
    assert.doesNotMatch(scoped.diff, /other/);
    assert.match(scoped.diff, /^\+export const b = 2/m); assert.doesNotMatch(scoped.diff, /^[+-]export const a = 1/m);
    for (const p of ['src/한글 이름.ts', 'src/[id].ts', 'src/gone.ts', 'src/new.ts']) assert.ok(scoped.diff.includes(`diff --git a/${p} b/${p}`), p);
    assert.ok(collectChanges(root, base).files.includes('src/other.ts'), 'files 없이 부르면 종전 전체 범위');
    assert.deepEqual(collectChanges(root, 'HEAD', ['src/other.ts']).files.sort(), ['src/keep.ts', 'src/new.ts'], 'base 가 HEAD 면 종전과 같다');
    g('checkout', '-q', '--', '.'); rmSync(join(root, 'src/new.ts'));
    const none = collectChanges(root, base, []);
    assert.deepEqual([none.files, none.diff], [[], ''], '빈 범위가 전체로 넓어졌다');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('collectChanges scope boundary: more paths than one Windows command line can hold', () => {
  const root = mkdtempSync(join(tmpdir(), 'scope-many-'));
  const g = (...a) => { const r = spawnSync('git', a, { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  try {
    g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('commit', '-q', '--allow-empty', '-m', 'base');
    const base = g('rev-parse', 'HEAD'), dir = `src/${'d'.repeat(60)}`;
    mkdirSync(join(root, dir), { recursive: true });
    const files = Array.from({ length: 700 }, (_, i) => `${dir}/file-${i}.ts`);
    for (const [i, p] of files.entries()) writeFileSync(join(root, p), `export const v = ${i}\n`);
    g('add', '-A'); g('commit', '-q', '-m', 'many'); g('commit', '-q', '--allow-empty', '-m', 'head');
    const c = collectChanges(root, base, files);
    assert.equal(c.files.length, 700); assert.equal((c.diff.match(/^diff --git /gm) ?? []).length, 700);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ── 2026-12-25 2차 — 옛 기준과 상쇄되는 이번 변경(되돌리기 · 남의 새 시험 삭제)이 목록에서 사라지지 않는다 ──
const OWN = ['src/math.ts', 'tests/math.test.ts'];
const carried = t => { // 기준 → 내 STOP 보존(구현·시험) → 남의 착지(시험 추가)
  const fx = fixture(t);
  fx.put('src/old.ts', 'export const old = 1\n'); fx.git(['add', 'src/old.ts']); fx.git(['commit', '-qm', 'old', '--', 'src/old.ts']);
  const from = fx.git(['rev-parse', 'HEAD']);
  fx.put('src/old.ts', 'export const old = 2\n'); fx.git(['add', '.']); fx.git(['commit', '-qm', 'STOP']);
  fx.put('tests/b.test.ts', 'test("b", () => assert.equal(b, 1))\n'); fx.git(['add', '.']); fx.git(['commit', '-qm', 'someone else']);
  return { ...fx, from };
};
test('collectChanges carry-over failure: a revert to the old base and a deleted newer test stay in the list as changes against HEAD', t => {
  const fx = carried(t);
  fx.put('src/old.ts', 'export const old = 1\n'); rmSync(join(fx.root, 'tests/b.test.ts'));
  const c = collectChanges(fx.root, fx.from, [...OWN, 'src/old.ts']);
  assert.deepEqual(c.changes.map(x => `${x.status} ${x.path}`).sort(), ['A src/math.ts', 'A tests/math.test.ts', 'D tests/b.test.ts', 'M src/old.ts']);
  assert.match(c.diff, /^-export const old = 2$/m); assert.match(c.diff, /^\+export const old = 1$/m); assert.match(c.diff, /^-test\("b"/m);
  assert.equal((c.diff.match(/^diff --git /gm) ?? []).length, 4, '같은 파일이 두 번 실렸다');
});
test('collectChanges carry-over failure: a revert to the old base plus one comment is still a code change against HEAD, not a comment-only one', t => {
  const fx = carried(t);
  fx.put('src/old.ts', 'export const old = 1\n// note\n');
  const c = collectChanges(fx.root, fx.from, ['src/old.ts']);
  assert.deepEqual(c.changes.map(x => `${x.status} ${x.path}`), ['M src/old.ts']);
  assert.notEqual(classifyRisk(c).category, 'docs');
});
test('collectChanges carry-over boundary: a comment added now does not hide the carried-over code and tests of that file', t => {
  const fx = carried(t);
  for (const p of OWN) fx.put(p, readFileSync(join(fx.root, p), 'utf8') + '// note\n');
  const before = collectChanges(fx.root, fx.from, OWN), by = splitDiffByFile(before.diff);
  assert.equal((before.diff.match(/^diff --git /gm) ?? []).length, 2, before.diff);
  for (const p of OWN) assert.ok(by[p].added.length > 1, p + ' — 앞 회차에 보존된 줄이 사라졌다');
  assert.notEqual(classifyRisk(before).category, 'docs');
});
test('carry-over integrity failure: deleting a test that landed after the base is blocked once', async t => {
  const fx = carried(t);
  rmSync(join(fx.root, 'tests/b.test.ts'));
  const r = await runQuality({ root: fx.root, base: fx.from, scope: [...OWN, 'src/old.ts'], execute: fake(fx, []) });
  assert.equal(r.verdict, 'not-ready');
  assert.deepEqual(r.integrity.filter(f => f.rule === 'deleted-test').map(f => f.file), ['tests/b.test.ts']);
});
test('carry-over integrity boundary: weakening the story\'s own preserved test is seen against HEAD; a finding both diffs show is reported once', async t => {
  const fx = carried(t), body = readFileSync(join(fx.root, 'tests/math.test.ts'), 'utf8').split('\n');
  fx.put('tests/math.test.ts', ['test.only("x", () => assert.equal(value, 1))', ...body.slice(2)].join('\n'));
  const r = await runQuality({ root: fx.root, base: fx.from, scope: OWN, execute: fake(fx, []) });
  assert.equal(r.integrity.filter(f => f.rule === 'test-only').length, 1, JSON.stringify(r.integrity));
  assert.equal(r.integrity.filter(f => f.rule === 'deleted-test-case').length, 1, JSON.stringify(r.integrity));
});
test('collectChanges carry-over failure: an engine install that landed after the base is not this story\'s change (unmapped changed file)', t => {
  const fx = carried(t);
  fx.put('tools/auto/model-routing.test.mjs', 'test("engine", () => {})\n'); fx.put('tools/auto/watchdog.mjs', 'export const w = 1\n'); fx.put('tools/auto/quality.config.json', '{}\n');
  fx.git(['add', '.']); fx.git(['commit', '-qm', 'chore(engine): install']);
  const all = collectChanges(fx.root, fx.from);
  assert.deepEqual(all.files.filter(p => p.startsWith('tools/auto/')), ['tools/auto/quality.config.json'], '프로젝트 소유 설정만 남는다');
  assert.ok(all.files.includes('src/math.ts') && all.files.includes('tests/b.test.ts'), '스토리 코드가 같이 빠졌다');
  assert.doesNotMatch(all.diff, /watchdog|model-routing/);
  assert.deepEqual(collectChanges(fx.root, fx.from, [...OWN, 'tools/auto/watchdog.mjs']).files.sort(), [...OWN].sort(), '되돌려진 엔진 사본이 기록에 남아 있어도 설치 때문에 막히지 않는다');
});
test('collectChanges carry-over failure: code a worker left in the engine folder is checked, whatever the caller narrows to, before or after an install', t => {
  const fx = carried(t), mine = 'tools/auto/project-worker.mjs', both = 'tools/auto/report.mjs';
  fx.put(mine, 'export const p = 1\n'); fx.put(both, 'export const r = 1\n');
  fx.git(['add', '.']); fx.git(['commit', '-qm', 'chore(batch): STOP 잔여물 보존 — 1-17 (exit 1)']);
  fx.put(both, 'export const r = 2\n'); fx.put('tools/auto/watchdog.mjs', 'export const w = 1\n');
  fx.git(['add', '.']); fx.git(['commit', '-qm', 'chore(engine): install']);
  for (const files of [null, [...OWN, mine, both]]) {
    const c = collectChanges(fx.root, fx.from, files);
    assert.deepEqual(c.files.filter(p => p.startsWith('tools/auto/')).sort(), [mine, both], String(files)); assert.match(c.diff, /project-worker/); assert.doesNotMatch(c.diff, /watchdog/);
  }
});
test('collectChanges carry-over boundary: an engine copy edited now is still listed, once, against either base', t => {
  const fx = carried(t);
  fx.put('tools/auto/watchdog.mjs', 'export const w = 1\n'); fx.git(['add', '.']); fx.git(['commit', '-qm', 'chore(engine): install']);
  fx.put('tools/auto/watchdog.mjs', 'export const w = 2\n');
  for (const base of ['HEAD', fx.from]) {
    const c = collectChanges(fx.root, base);
    assert.equal(c.files.filter(p => p === 'tools/auto/watchdog.mjs').length, 1, base);
    assert.equal((c.diff.match(/^diff --git a\/tools\/auto\/watchdog/gm) ?? []).length, 1, base); assert.match(c.diff, /^\+export const w = 2$/m);
  }
});
