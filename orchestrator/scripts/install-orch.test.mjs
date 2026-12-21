// install-orch.test.mjs — O5 시험: 총괄 스킬 설치 「바꿔치기」(덮어쓰기 금지) — 미리 보기 쓰기 0 · 첫 설치 · 재설치(백업) · 거부 · 도중 실패 되돌림 · 롤백
// 실행: node --test orchestrator/scripts/install-orch.test.mjs
// 전부 임시 폴더: 가짜 저장소(이 스크립트를 복사해 넣는다 = 원본은 스크립트 자기 위치 기준) + 가짜 홈(ORCH_INSTALL_TEST_HOME). 진짜 ~/.claude/skills·~/.orchestrator 는 건드리지 않는다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, copyFileSync, symlinkSync, utimesSync, rmSync, renameSync, existsSync, lstatSync, realpathSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { planRollback, applyRollback } from './install-orch.mjs' // 되돌리기는 원본 저장소와 무관 — 가짜 홈(env 주입)으로 함수째 불러 시험 자리(hook)를 쓴다

const HERE = dirname(fileURLToPath(import.meta.url))
const INSTALLER = join(HERE, 'install-orch.mjs')
const ROOT = realpathSync.native(mkdtempSync(join(tmpdir(), 'orch-install-test-')))
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* 임시 폴더 */ } })

function gitT(cwd, args) {
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  return execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', ...args], { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
}
const put = (base, rel, text) => { const p = join(base, ...rel.split('/')); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); return p }
/** 가짜 저장소 — repo/orchestrator/(원본) + repo/other/(설치와 무관). 설치 스크립트는 진짜 것을 복사해 넣는다. */
function repo(name, extra = {}) {
  const top = join(ROOT, name, 'repo'); const src = join(top, 'orchestrator')
  mkdirSync(join(src, 'scripts'), { recursive: true })
  copyFileSync(INSTALLER, join(src, 'scripts', 'install-orch.mjs'))
  const files = {
    'SKILL.md': '# 가짜 총괄 v1\n', 'projects.json': '{"schema":"orch-projects/1"}\n', 'references/a.md': '참고 v1\n',
    'scripts/tool.mjs': 'export const version = 1\n', 'scripts/wait.sh': '#!/usr/bin/env bash\necho hi\n',
    // 필수 파일(REQUIRED) — 설치본에 꼭 있어야 하는 이름들(내용은 가짜)
    'scripts/alert-lib.mjs': 'export const lib = 1\n', 'scripts/alert-wait.sh': '#!/usr/bin/env bash\necho wait\n', 'scripts/orch-scan.mjs': 'export const scan = 1\n', 'scripts/orch-report.mjs': 'export const report = 1\n', 'scripts/orch-record.mjs': 'export const record = 1\n',
    'scripts/orch-tally.mjs': 'export const tally = 1\n', 'scripts/orch-mode.mjs': 'export const mode = 1\n', 'references/schedules.md': '예약 지시문 v1\n', 'references/insurance-prompt.md': '보험 지시문 v1\n', // 3차에 더한 필수 파일(설치 스크립트 자신은 위에서 복사)
    'scripts/tool.test.mjs': "throw new Error('시험 파일은 설치할 때 가져오지(import) 않는다')\n", // 문법은 맞다 — 가져오면 실패한다
    ...extra,
  }
  for (const [rel, text] of Object.entries(files)) put(src, rel, text)
  put(top, 'other/x.txt', '설치와 무관\n')
  gitT(top, ['init', '-q', '-b', 'main']); gitT(top, ['add', '-A']); gitT(top, ['commit', '-q', '-m', 'v1'])
  const r = { top, src, script: join(src, 'scripts', 'install-orch.mjs') }
  r.head = () => gitT(top, ['rev-parse', 'HEAD']).trim()
  r.commit = (rel, text, msg = 'next') => { put(src, rel, text); gitT(top, ['add', '-A']); gitT(top, ['commit', '-q', '-m', msg]); return r.head() }
  return r
}
/** 가짜 홈 — .claude/skills 만 있다. */
function home(name) {
  const h = join(ROOT, name, 'home'); mkdirSync(join(h, '.claude', 'skills'), { recursive: true })
  return { h, claude: join(h, '.claude'), skills: join(h, '.claude', 'skills'), target: join(h, '.claude', 'skills', 'orchestrator'), orch: join(h, '.orchestrator') }
}
const run = (r, hm, args = [], env = {}) => spawnSync(process.execPath, [r.script, ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, ORCH_INSTALL_TEST_HOME: hm.h, ...env } })
function fingerprint(dir) {
  const out = []
  const walk = (d, rel) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); const x = rel ? `${rel}/${e.name}` : e.name; if (e.isSymbolicLink()) out.push(`${x}|link`); else if (e.isDirectory()) { out.push(`${x}/`); walk(p, x) } else out.push(`${x}|${createHash('sha256').update(readFileSync(p)).digest('hex')}`) } }
  if (existsSync(dir)) walk(dir, '')
  return out.sort().join('\n')
}
const tree = (dir) => fingerprint(dir).split('\n').filter((l) => l && !l.endsWith('/')).map((l) => l.split('|')[0])
const baks = (hm) => readdirSync(hm.claude).filter((n) => n.startsWith('skills.bak-')).sort()
const stagings = (hm) => [...readdirSync(hm.claude).filter((n) => n.startsWith('.orchestrator-install-')), ...readdirSync(hm.skills).filter((n) => n !== 'orchestrator')] // 임시(준비) 폴더(스킬 폴더 밖 `.claude` 바로 아래) + 스킬 폴더 안의 대상 아닌 것(설치 잠금·옛 위치 임시 폴더) — 끝나면 하나도 안 남아야 한다
const installed = (hm) => JSON.parse(readFileSync(join(hm.target, 'INSTALLED.json'), 'utf8'))
const LOCK = '.orchestrator.install.lock'
const SRC_FILES = ['SKILL.md', 'projects.json', 'references/a.md', 'references/insurance-prompt.md', 'references/schedules.md', 'scripts/alert-lib.mjs', 'scripts/alert-wait.sh', 'scripts/install-orch.mjs', 'scripts/orch-mode.mjs', 'scripts/orch-record.mjs', 'scripts/orch-report.mjs', 'scripts/orch-scan.mjs', 'scripts/orch-tally.mjs', 'scripts/tool.mjs', 'scripts/tool.test.mjs', 'scripts/wait.sh']
const HOME_ENV = (hm) => ({ ORCH_INSTALL_TEST_HOME: hm.h })
/** 설치 두 번(v1 → v2) 해 둔 가짜 홈 — 되돌리기 시험 재료: bak1 = v1 백업 · 대상 = v2 */
function twice(name) {
  const r = repo(name); const hm = home(name)
  assert.equal(run(r, hm, ['--apply']).status, 0); r.commit('scripts/tool.mjs', 'export const version = 2\n', 'v2'); assert.equal(run(r, hm, ['--apply']).status, 0)
  const bak1 = join(hm.claude, baks(hm)[0], 'orchestrator')
  return { r, hm, bak1, v1: fingerprint(bak1), v2: fingerprint(hm.target) }
}
const thrown = (fn) => { try { fn(); return null } catch (e) { return e } }
/** 경보 루프 표식 — 심박이 ageMin 분 전 · run 이면 loop.run 도 둔다 */
function loop(hm, ageMin, { run: withRun = true, broken = false } = {}) {
  mkdirSync(hm.orch, { recursive: true }); const at = new Date(Date.now() - ageMin * 60000)
  writeFileSync(join(hm.orch, 'loop.json'), broken ? '{ 깨짐' : JSON.stringify({ schema: 'orch-loop/1', gen: 3, owner: 'w1', startedAt: at.toISOString(), heartbeatAt: at.toISOString(), hb: at.toISOString() }))
  utimesSync(join(hm.orch, 'loop.json'), at, at)
  if (withRun) { writeFileSync(join(hm.orch, 'loop.run'), JSON.stringify({ token: 't', owner: 'w1', gen: 3 })); utimesSync(join(hm.orch, 'loop.run'), at, at) } else rmSync(join(hm.orch, 'loop.run'), { force: true })
}

test('미리 보기(기본) — 쓰기 0: 원본 커밋·대상 상태·할 일만 보여 준다', () => {
  const r = repo('preview'); const hm = home('preview')
  const before = fingerprint(hm.h); const src = fingerprint(r.top)
  const out = run(r, hm)
  assert.equal(out.status, 0, out.stdout + out.stderr)
  assert.match(out.stdout, new RegExp(`커밋 ${r.head()}\\(main\\) · 파일 16개`)); assert.match(out.stdout, /대상: .+\/\.claude\/skills\/orchestrator — 없음\(첫 설치\) \[시험용 가짜 홈\]/)
  assert.match(out.stdout, /경보 루프: 안 돎/); assert.match(out.stdout, /미리 보기 — 아무것도 바꾸지 않았다\(설치하려면 --apply\)/)
  assert.equal(fingerprint(hm.h), before, '가짜 홈 그대로'); assert.equal(fingerprint(r.top), src, '원본 저장소 그대로')
  // 거부될 상태도 미리 보기는 보여 주기만 한다(종료 코드 0 · 쓰기 0)
  loop(hm, 1); put(r.src, 'SKILL.md', '# 고치는 중\n')
  const b2 = fingerprint(hm.h); const warn = run(r, hm)
  assert.equal(warn.status, 0); assert.match(warn.stdout, /⚠ 지금은 거부됨: .*미커밋 변경 1건.*경보 루프가 도는 중/); assert.equal(fingerprint(hm.h), b2)
})

test('첫 설치(대상 없음) — 추적 중인 파일만 통째로 · INSTALLED.json(전체 커밋) · 임시 폴더·백업 안 남음', () => {
  const r = repo('first'); const hm = home('first')
  put(r.top, 'other/y.txt', '저장소의 다른 곳은 미커밋이어도 상관없다\n')
  const out = run(r, hm, ['--apply'])
  assert.equal(out.status, 0, out.stdout + out.stderr); assert.match(out.stdout, /✅ 설치 끝 — 커밋 [0-9a-f]{9} · 파일 17개/); assert.match(out.stdout, /옛 판 없음\(첫 설치\)/)
  assert.deepEqual(tree(hm.target), ['INSTALLED.json', ...SRC_FILES].sort())
  for (const rel of SRC_FILES) assert.equal(readFileSync(join(hm.target, rel), 'utf8'), readFileSync(join(r.src, rel), 'utf8'), rel)
  const ins = installed(hm)
  assert.deepEqual(Object.keys(ins), ['schema', 'commit', 'at', 'from']); assert.equal(ins.schema, 'orch-install/1'); assert.equal(ins.commit, r.head()); assert.match(ins.commit, /^[0-9a-f]{40}$/)
  assert.ok(Math.abs(Date.parse(ins.at) - Date.now()) < 120000); assert.equal(ins.from, r.src.replace(/\\/g, '/'))
  assert.deepEqual(stagings(hm), [], '임시 폴더 안 남음'); assert.deepEqual(baks(hm), [], '첫 설치는 백업 없음'); assert.deepEqual(readdirSync(hm.skills), ['orchestrator'])
})

test('재설치 — 옛 판은 스킬 폴더 밖 백업으로 옮기고(덮어쓰지 않는다) 새 판을 그 이름으로 · 같은 날 같은 커밋이면 -2', () => {
  const r = repo('again'); const hm = home('again')
  assert.equal(run(r, hm, ['--apply']).status, 0)
  const c1 = r.head(); writeFileSync(join(hm.target, 'local-note.txt'), '설치본에 손으로 둔 파일\n')
  const old = fingerprint(hm.target)
  const c2 = r.commit('scripts/tool.mjs', 'export const version = 2\n', 'v2')
  const out = run(r, hm, ['--apply'])
  assert.equal(out.status, 0, out.stdout + out.stderr)
  const bak = baks(hm)
  assert.equal(bak.length, 1); assert.match(bak[0], new RegExp(`^skills\\.bak-\\d{4}-\\d{2}-\\d{2}-orchestrator-${c2.slice(0, 9)}$`))
  const bakDir = join(hm.claude, bak[0], 'orchestrator')
  assert.equal(fingerprint(bakDir), old, '옛 판은 통째로(손으로 둔 파일·설치 기록까지) 백업으로 옮겨졌다'); assert.equal(JSON.parse(readFileSync(join(bakDir, 'INSTALLED.json'), 'utf8')).commit, c1)
  assert.equal(readFileSync(join(hm.target, 'scripts', 'tool.mjs'), 'utf8'), 'export const version = 2\n'); assert.equal(installed(hm).commit, c2)
  assert.equal(existsSync(join(hm.target, 'local-note.txt')), false, '옛 폴더 위에 덮어쓴 것이 아니라 폴더째 바뀌었다')
  assert.deepEqual(readdirSync(hm.skills), ['orchestrator'], '백업은 스킬 폴더 밖(스킬 목록에 안 잡힌다)'); assert.match(out.stdout, /되돌리기: node install-orch\.mjs --rollback ".+\/orchestrator" --apply/)
  // 같은 날 같은 커밋으로 또 설치 — 백업 이름이 겹치지 않는다(-2)
  assert.equal(run(r, hm, ['--apply']).status, 0)
  assert.deepEqual(baks(hm), [bak[0], `${bak[0]}-2`]); assert.equal(fingerprint(bakDir), old, '앞 백업은 그대로')
})

test('거부 — 원본 orchestrator/ 에 미커밋 변경(추적 안 된 새 파일 포함)이 있으면 설치하지 않는다', () => {
  const r = repo('dirty'); const hm = home('dirty')
  assert.equal(run(r, hm, ['--apply']).status, 0)
  const before = fingerprint(hm.h)
  put(r.src, 'scripts/tool.mjs', 'export const version = 99 // 커밋 안 함\n')
  const a = run(r, hm, ['--apply'])
  assert.equal(a.status, 3); assert.match(a.stdout, /거부 — 원본 orchestrator\/ 에 미커밋 변경 1건/); assert.equal(fingerprint(hm.h), before)
  gitT(r.top, ['checkout', '-q', '--', '.']); put(r.src, 'scripts/new-tool.mjs', 'export const x = 1\n')
  const b = run(r, hm, ['--apply'])
  assert.equal(b.status, 3); assert.match(b.stdout, /미커밋 변경 1건/); assert.equal(fingerprint(hm.h), before, '대상·백업·임시 폴더 모두 그대로')
  rmSync(join(r.src, 'scripts', 'new-tool.mjs')); put(r.top, 'other/x.txt', '다른 폴더의 변경은 막지 않는다\n')
  assert.equal(run(r, hm, ['--apply']).status, 0)
})

test('거부 — 총괄 창 경보 루프가 도는 중(심박 5분 이내 ∧ loop.run 있음)이면 설치·되돌리기를 하지 않는다 · 읽기만', () => {
  const r = repo('loop'); const hm = home('loop')
  assert.equal(run(r, hm, ['--apply']).status, 0)
  r.commit('SKILL.md', '# 가짜 총괄 v2\n')
  loop(hm, 1)
  const before = fingerprint(hm.h)
  const a = run(r, hm, ['--apply'])
  assert.equal(a.status, 3); assert.match(a.stdout, /거부 — 총괄 창 경보 루프가 도는 중\(루프 심박 [\d.]+분 전\) — 창이 끝난 뒤\(또는 다음 날 창 시작 전\) 다시/); assert.equal(fingerprint(hm.h), before, '루프 파일도 대상도 그대로')
  loop(hm, 0, { broken: true }) // 세대 파일을 못 읽는데 표식이 방금 것 = 도는 중으로 친다
  assert.equal(run(r, hm, ['--apply']).status, 3)
  loop(hm, 10) // 죽은 루프(심박 10분 전)는 막지 않는다
  assert.equal(run(r, hm, ['--apply']).status, 0, '심박이 5분을 넘었으면 설치된다')
  r.commit('SKILL.md', '# 가짜 총괄 v3\n'); loop(hm, 1, { run: false }) // 심박은 새것이어도 루프 표식이 없으면(끝난 루프) 막지 않는다
  assert.equal(run(r, hm, ['--apply']).status, 0); assert.equal(readFileSync(join(hm.target, 'SKILL.md'), 'utf8'), '# 가짜 총괄 v3\n')
  assert.deepEqual(readdirSync(hm.orch).sort(), ['loop.json'], '총괄 폴더에는 아무것도 쓰지 않는다')
})

test('도중 실패 = 되돌림 — 복사 중·확인 중·바꿔치기 중 실패해도 대상은 전과 같다 · 임시 폴더·빈 백업 안 남음 · 종료 코드 4', () => {
  const r = repo('fail'); const hm = home('fail')
  assert.equal(run(r, hm, ['--apply']).status, 0)
  r.commit('scripts/tool.mjs', 'export const version = 2\n')
  const before = fingerprint(hm.target)
  for (const stage of ['copy', 'check', 'swap']) {
    const out = run(r, hm, ['--apply'], { ORCH_INSTALL_TEST_FAIL: stage })
    assert.equal(out.status, 4, `${stage}: ${out.stdout}`); assert.match(out.stdout, /^실패 — /m)
    assert.equal(fingerprint(hm.target), before, `${stage}: 대상은 전과 같다`); assert.deepEqual(stagings(hm), [], `${stage}: 임시 폴더 안 남음`); assert.deepEqual(baks(hm), [], `${stage}: 백업 폴더 안 남음`)
  }
  assert.match(run(r, hm, ['--apply'], { ORCH_INSTALL_TEST_FAIL: 'swap' }).stdout, /옛 판을 제자리로 되돌림/)
  // 첫 설치(대상 없음)에서 바꿔치기가 실패하면 대상은 여전히 없다
  const hm2 = home('fail-first')
  assert.equal(run(r, hm2, ['--apply'], { ORCH_INSTALL_TEST_FAIL: 'swap' }).status, 4); assert.deepEqual(readdirSync(hm2.skills), [])
  // 새 판 자체가 잘못됨: 문법 오류 · 가져오기 실패(이웃 스킬 없음) · 셸 스크립트 줄바꿈 — 대상은 그대로
  for (const [name, rel, text, why] of [
    ['syntax', 'scripts/tool.mjs', 'export const = \n', /문법 확인\(node --check\) 실패: scripts\/tool\.mjs/],
    ['import', 'scripts/tool.mjs', "import { x } from '../../no-such-skill/engine/x.mjs'\nexport const y = x\n", /가져오기\(import\) 실패: scripts\/tool\.mjs/],
    ['crlf', 'scripts/wait.sh', '#!/usr/bin/env bash\r\necho hi\r\n', /줄바꿈이 LF 가 아님.*scripts\/wait\.sh/],
  ]) {
    const rr = repo(`fail-${name}`, { [rel]: text }); const hh = home(`fail-${name}`)
    put(hh.target, 'SKILL.md', '# 먼저 깔려 있던 판\n'); const keep = fingerprint(hh.h)
    const out = run(rr, hh, ['--apply'])
    assert.equal(out.status, 4, `${name}: ${out.stdout}`); assert.match(out.stdout, why); assert.equal(fingerprint(hh.h), keep, `${name}: 가짜 홈 전체가 그대로`)
  }
  assert.equal(run(r, hm, ['--apply']).status, 0, '실패 주입이 없으면 같은 원본이 설치된다'); assert.equal(readFileSync(join(hm.target, 'scripts', 'tool.mjs'), 'utf8'), 'export const version = 2\n')
})

test('롤백 — 지금 대상을 새 백업으로 빼고 지정 백업을 제자리로 · --apply 없으면 미리 보기 · 같은 검사(경로 모양·루프·문법)', () => {
  const r = repo('rollback'); const hm = home('rollback')
  assert.equal(run(r, hm, ['--apply']).status, 0); const c1 = r.head()
  const c2 = r.commit('scripts/tool.mjs', 'export const version = 2\n', 'v2')
  assert.equal(run(r, hm, ['--apply']).status, 0)
  const bak1 = join(hm.claude, baks(hm)[0], 'orchestrator'); const v1 = fingerprint(bak1); const v2 = fingerprint(hm.target)
  const pre = run(r, hm, ['--rollback', bak1])
  assert.equal(pre.status, 0); assert.match(pre.stdout, /미리 보기 — 아무것도 바꾸지 않았다/); assert.equal(fingerprint(hm.target), v2); assert.equal(fingerprint(bak1), v1)
  // 거부: 백업 모양이 아닌 경로 · 스킬 폴더 안 · 루프 도는 중 · 백업 안 스크립트 문법 오류
  const stray = join(hm.h, 'elsewhere', 'orchestrator'); put(stray, 'SKILL.md', 'x'); mkdirSync(join(stray, 'scripts'))
  for (const bad of [stray, hm.target, join(hm.claude, 'skills.bak-none', 'orchestrator'), dirname(bak1), join(bak1, 'scripts')]) {
    const o = run(r, hm, ['--rollback', bad, '--apply'])
    assert.equal(o.status, 3, `${bad}: ${o.stdout}`); assert.equal(fingerprint(hm.target), v2)
  }
  loop(hm, 1); assert.equal(run(r, hm, ['--rollback', bak1, '--apply']).status, 3); loop(hm, 30)
  const good = readFileSync(join(bak1, 'scripts', 'tool.mjs'), 'utf8'); writeFileSync(join(bak1, 'scripts', 'tool.mjs'), 'export const = \n')
  const syn = run(r, hm, ['--rollback', bak1, '--apply'])
  assert.equal(syn.status, 3); assert.match(syn.stdout, /백업 확인 실패 — 아무것도 안 바꿈/); assert.equal(fingerprint(hm.target), v2); assert.deepEqual(stagings(hm), [], '준비 폴더·잠금 안 남음')
  writeFileSync(join(bak1, 'scripts', 'tool.mjs'), good)
  // 되돌리기 — 지정 백업은 옮기지 않고 사본을 놓는다(O5 2차: 대상 옆 준비 폴더에 복사 → 확인 → 바꿔치기)
  const out = run(r, hm, ['--rollback', bak1, '--apply'])
  assert.equal(out.status, 0, out.stdout + out.stderr); assert.match(out.stdout, /✅ 되돌림/)
  assert.equal(fingerprint(hm.target), v1, '대상 = 지정 백업 그대로'); assert.equal(installed(hm).commit, c1); assert.equal(fingerprint(bak1), v1, '지정 백업은 그대로 남는다(사본을 놓는다)')
  assert.deepEqual(stagings(hm), [], '준비 폴더·잠금 안 남음'); assert.deepEqual(readdirSync(hm.skills), ['orchestrator'])
  const moved = baks(hm).find((n) => n.includes(`-orchestrator-rollback-${c2.slice(0, 9)}`))
  assert.ok(moved, `직전 판(v2)의 새 백업: ${baks(hm).join(', ')}`); assert.equal(fingerprint(join(hm.claude, moved, 'orchestrator')), v2)
  // 되돌리기 도중 실패 = 전과 같다
  const back2 = join(hm.claude, moved, 'orchestrator')
  const f = run(r, hm, ['--rollback', back2, '--apply'], { ORCH_INSTALL_TEST_FAIL: 'swap' })
  assert.equal(f.status, 4); assert.equal(fingerprint(hm.target), v1); assert.equal(fingerprint(back2), v2); assert.deepEqual(stagings(hm), [])
})

test('설치·되돌리기 공용 잠금(2차 sol high) — 잠금이 있으면 거부(아무것도 안 바뀜) · 낡은 잠금(죽은 PID · 30분 초과)은 회수 · 끝나면 지운다', () => {
  const { r, hm, bak1, v2 } = twice('lock')
  r.commit('SKILL.md', '# 가짜 총괄 v3\n')
  const lockP = join(hm.skills, LOCK)
  const hold = (pid, ageMin = 0) => { writeFileSync(lockP, JSON.stringify({ schema: 'orch-install-lock/1', pid, at: new Date().toISOString(), token: 'other' })); const at = new Date(Date.now() - ageMin * 60000); utimesSync(lockP, at, at) }
  hold(process.pid) // 살아 있는 다른 실행(이 시험 프로세스)이 쥔 새 잠금
  const before = fingerprint(hm.h)
  for (const args of [['--apply'], ['--rollback', bak1, '--apply']]) {
    const o = run(r, hm, args)
    assert.equal(o.status, 3, o.stdout); assert.match(o.stdout, /거부 — 다른 설치·되돌리기가 진행 중\(잠금 .+ · pid \d+\)/); assert.equal(fingerprint(hm.h), before, `${args.join(' ')}: 대상·백업·남의 잠금 모두 그대로`)
  }
  assert.equal(run(r, hm).status, 0, '미리 보기는 잠금을 보지도 만들지도 않는다'); assert.equal(fingerprint(hm.h), before)
  // 죽은 PID 의 잠금 = 낡음 → 회수하고 설치
  const dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid
  hold(dead)
  const a = run(r, hm, ['--apply'])
  assert.equal(a.status, 0, a.stdout + a.stderr); assert.equal(readFileSync(join(hm.target, 'SKILL.md'), 'utf8'), '# 가짜 총괄 v3\n'); assert.equal(existsSync(lockP), false, '끝나면 잠금을 지운다')
  // PID 는 살아 있어도 30분 넘은 잠금 = 낡음(PID 재사용 대비) · 30분 안이면 거부
  hold(process.pid, 29); assert.equal(run(r, hm, ['--rollback', bak1, '--apply']).status, 3)
  hold(process.pid, 31)
  const b = run(r, hm, ['--rollback', bak1, '--apply'])
  assert.equal(b.status, 0, b.stdout + b.stderr); assert.equal(existsSync(lockP), false); assert.notEqual(fingerprint(hm.target), v2)
  // 실패해도 잠금은 남지 않는다 · 잠금 자리에 폴더가 있으면 건드리지 않고 거부
  assert.equal(run(r, hm, ['--apply'], { ORCH_INSTALL_TEST_FAIL: 'check' }).status, 4); assert.equal(existsSync(lockP), false)
  mkdirSync(lockP); const o2 = run(r, hm, ['--apply'])
  assert.equal(o2.status, 3); assert.match(o2.stdout, /잠금 자리에 파일이 아닌 것/); assert.equal(lstatSync(lockP).isDirectory(), true)
})

test('임시 폴더(2차 sol high · astra medium) — 이름 = 시각 + 난수 · 이미 있는 폴더는 지우지 않고 끝낸다 · 정리는 이번 실행이 만든 것만', () => {
  const { r, hm, bak1, v2 } = twice('staging')
  const a = planRollback(bak1, { env: HOME_ENV(hm) }); const b = planRollback(bak1, { env: HOME_ENV(hm) })
  assert.match(a.staging.replace(/\\/g, '/'), /\/\.claude\/\.orchestrator-install-rollback-\d{8}-\d{6}-[0-9a-f]{8}$/); assert.notEqual(a.staging, b.staging, '같은 초에 계획해도 이름이 다르다')
  const pre = run(r, hm)
  assert.match(pre.stdout, /\/\.claude\/\.orchestrator-install-new-\d{8}-\d{6}-[0-9a-f]{8} 에 복사·확인/)
  // 그 이름의 폴더가 이미 있다(남의 것) → 만들지 못함 = 지우지 않고 끝 · 대상 그대로
  mkdirSync(a.staging); writeFileSync(join(a.staging, 'someone-else.txt'), '남의 준비본\n')
  const e = thrown(() => applyRollback(a))
  assert.equal(e?.exit, 4, String(e?.message)); assert.match(e.message, /임시 폴더를 새로 만들지 못함 — 아무것도 안 바꿈/)
  assert.equal(readFileSync(join(a.staging, 'someone-else.txt'), 'utf8'), '남의 준비본\n', '남의 폴더는 그대로'); assert.equal(fingerprint(hm.target), v2); assert.equal(existsSync(join(hm.skills, LOCK)), false, '잠금은 놓는다')
})

test('바꾸기 직전 재확인(2차 sol high) — 임시 폴더가 정션으로 바뀌었으면 중단·되돌림 · 그 사이 루프가 켜졌으면 거부(설치·되돌리기 같은 바꿔치기)', (t) => {
  const { hm, bak1, v1, v2 } = twice('recheck')
  // ⓓ 복사·확인하는 사이에 루프가 켜짐 → 바꾸지 않는다(코드 3) · 준비 폴더는 치운다
  const p1 = planRollback(bak1, { env: HOME_ENV(hm) })
  const e1 = thrown(() => applyRollback(p1, { hook: (stage) => { if (stage === 'before-check') loop(hm, 0.5) } }))
  assert.equal(e1?.exit, 3, String(e1?.message)); assert.match(e1.message, /경보 루프가 도는 중/); assert.equal(fingerprint(hm.target), v2); assert.deepEqual(stagings(hm), []); assert.equal(fingerprint(bak1), v1)
  loop(hm, 30)
  // ⓒ 옛 판을 백업으로 옮긴 뒤, 새 판을 놓기 직전에 임시 폴더가 정션으로 바뀜 → 링크 너머를 대상 자리에 놓지 않고 옛 판을 되돌린다(코드 4)
  const outside = join(hm.h, 'outside'); put(outside, 'SKILL.md', '# 링크 너머\n'); const keep = fingerprint(outside)
  const p2 = planRollback(bak1, { env: HOME_ENV(hm) })
  let linked = true
  const e2 = thrown(() => applyRollback(p2, { hook: (stage) => { if (stage !== 'before-swap-in') return; rmSync(p2.staging, { recursive: true, force: true }); try { symlinkSync(outside, p2.staging, 'junction') } catch { linked = false } } }))
  if (!linked) { t.skip('이 PC 에서는 폴더 링크를 못 만든다'); return }
  assert.equal(e2?.exit, 4, String(e2?.message)); assert.match(e2.message, /옛 판을 제자리로 되돌림: 바꾸기 직전 확인 — 임시 폴더가 링크·정션으로 바뀌었거나 없어짐/)
  assert.equal(fingerprint(hm.target), v2, '대상은 전과 같다'); assert.equal(fingerprint(outside), keep, '링크 너머는 그대로'); assert.equal(lstatSync(p2.staging).isSymbolicLink(), true, '링크가 된 임시 폴더는 지우지 않는다')
  assert.equal(baks(hm).some((n) => n.includes('rollback')), false, '빈 백업 폴더 안 남음'); assert.equal(existsSync(join(hm.skills, LOCK)), false)
  rmSync(p2.staging, { recursive: false, force: true })
  // 대상이 계획 때와 달라짐(그 사이 다른 손 작업으로 대상이 사라짐) → 중단
  const p3 = planRollback(bak1, { env: HOME_ENV(hm) }); const aside = join(hm.h, 'aside')
  const e3 = thrown(() => applyRollback(p3, { hook: (stage) => { if (stage === 'before-check') renameSync(hm.target, aside) } }))
  assert.equal(e3?.exit, 4); assert.match(e3.message, /대상 상태가 계획 때와 달라짐/); assert.equal(existsSync(hm.target), false); assert.equal(fingerprint(aside), v2)
})

test('되돌릴 백업 검사 강화(2차 sol high · astra medium) — 안에 링크가 있으면 거부 · 필수 파일이 빠지면 거부 · 준비 폴더에서 가져오기까지 확인', (t) => {
  const { r, hm, bak1, v2 } = twice('bakcheck')
  // 필수 파일 누락
  const scanP = join(bak1, 'scripts', 'orch-scan.mjs'); const good = readFileSync(scanP); rmSync(scanP)
  const a = run(r, hm, ['--rollback', bak1, '--apply'])
  assert.equal(a.status, 3, a.stdout); assert.match(a.stdout, /백업 확인 실패 — 아무것도 안 바꿈: 필수 파일 없음: scripts\/orch-scan\.mjs/); assert.equal(fingerprint(hm.target), v2); assert.deepEqual(stagings(hm), [])
  writeFileSync(scanP, good)
  // 가져오기 실패(문법은 맞지만 없는 이웃을 가져옴) — 옛 판은 문법만 봐서 통과했다
  const toolP = join(bak1, 'scripts', 'tool.mjs'); const tool = readFileSync(toolP); writeFileSync(toolP, "import { x } from '../../no-such-skill/engine/x.mjs'\nexport const y = x\n")
  const b = run(r, hm, ['--rollback', bak1, '--apply'])
  assert.equal(b.status, 3, b.stdout); assert.match(b.stdout, /가져오기\(import\) 실패: scripts\/tool\.mjs/); assert.equal(fingerprint(hm.target), v2); assert.deepEqual(stagings(hm), [])
  writeFileSync(toolP, tool)
  // 새 판에도 같은 필수 목록
  const rr = repo('bakcheck-new'); rmSync(join(rr.src, 'scripts', 'alert-wait.sh')); gitT(rr.top, ['add', '-A']); gitT(rr.top, ['commit', '-q', '-m', 'drop']); const hh = home('bakcheck-new')
  const n = run(rr, hh, ['--apply'])
  assert.equal(n.status, 4, n.stdout); assert.match(n.stdout, /필수 파일 없음: scripts\/alert-wait\.sh/); assert.deepEqual(readdirSync(hh.skills), [])
  // 백업 안의 링크(정션) — 링크 너머를 복사하지 않는다
  const outside = join(hm.h, 'outside'); put(outside, 'evil.mjs', 'export const e = 1\n')
  try { symlinkSync(outside, join(bak1, 'scripts', 'linked'), 'junction') } catch { t.skip('이 PC 에서는 폴더 링크를 못 만든다'); return }
  const c = run(r, hm, ['--rollback', bak1, '--apply'])
  assert.equal(c.status, 3, c.stdout); assert.match(c.stdout, /일반 파일·폴더가 아닌 것\(링크·정션\)이 있음: scripts\/linked/); assert.equal(fingerprint(hm.target), v2); assert.deepEqual(stagings(hm), [])
})

test('임시 폴더는 스킬 폴더 밖(12-21 고침) — 설치·되돌리기 도중 어느 시점에도 스킬 폴더 안에 대상 말고 다른 폴더가 생기지 않는다 · 이웃 스킬 가져오기는 설치될 자리 기준으로 확인', async () => {
  // 원본이 이웃 스킬을 상대 경로로 가져온다(진짜 총괄의 orch-scan → ../../batch-24-multiAG 와 같은 모양) — 임시 폴더가 스킬 폴더 밖이어도 스킬 폴더의 이웃으로 풀려야 한다
  const r = repo('outside', { 'scripts/nb.mjs': "import { n } from '../../neighbor-skill/engine/n.mjs'\nimport { lib } from './alert-lib.mjs'\nexport const m = n + lib\n" }); const hm = home('outside')
  put(hm.skills, 'neighbor-skill/engine/n.mjs', 'export const n = 1\n')
  const mod = await import(pathToFileURL(r.script).href) // 가짜 저장소에 든 사본 = 원본이 가짜 저장소 → 설치(apply)를 함수째 불러 시험 자리(hook)를 쓴다
  const seen = []
  const watch = (pl) => (stage) => { seen.push(stage); assert.deepEqual(readdirSync(hm.skills).filter((n) => !['orchestrator', 'neighbor-skill', LOCK].includes(n)), [], `${stage}: 스킬 폴더 안에 대상·이웃·잠금 말고는 없다`); if (stage !== 'before-lock') { assert.equal(dirname(pl.staging), hm.claude); assert.equal(lstatSync(pl.staging).isDirectory(), true, `${stage}: 임시 폴더는 .claude 바로 아래`) } }
  for (const v of [1, 2]) { // 첫 설치(대상 없음) · 재설치(백업으로 옮김)
    if (v === 2) r.commit('scripts/tool.mjs', 'export const version = 2\n', 'v2')
    const pl = mod.plan({ env: HOME_ENV(hm) }); assert.deepEqual(pl.blockers, []); assert.match(pl.staging.replace(/\\/g, '/'), /\/\.claude\/\.orchestrator-install-new-\d{8}-\d{6}-[0-9a-f]{8}$/)
    mod.apply(pl, { hook: watch(pl) })
    assert.deepEqual(readdirSync(hm.skills).sort(), ['neighbor-skill', 'orchestrator']); assert.deepEqual(readdirSync(hm.claude).filter((n) => n.startsWith('.orchestrator')), [], '임시 폴더 안 남음'); assert.equal(installed(hm).commit, r.head())
  }
  assert.deepEqual(seen, ['before-lock', 'before-copy', 'before-check', 'before-swap-in', 'before-lock', 'before-copy', 'before-check', 'before-backup', 'before-swap-in'])
  // 되돌리기도 같다(준비 폴더 = .claude 바로 아래 · 이웃 가져오기 확인 통과)
  const bak1 = join(hm.claude, baks(hm)[0], 'orchestrator'); const p3 = planRollback(bak1, { env: HOME_ENV(hm) }); seen.length = 0
  applyRollback(p3, { hook: watch(p3) })
  assert.deepEqual(seen, ['before-lock', 'before-copy', 'before-check', 'before-backup', 'before-swap-in']); assert.deepEqual(readdirSync(hm.skills).sort(), ['neighbor-skill', 'orchestrator']); assert.equal(readFileSync(join(hm.target, 'scripts', 'tool.mjs'), 'utf8'), 'export const version = 1\n')
  // 임시 폴더가 같은 이름의 **다른 진짜 폴더**로 바뀜(확인 안 한 판) → 놓지 않고 옛 판을 되돌린다 · 남의 폴더는 지우지 않는다(12-21 sol high)
  const p4 = planRollback(bak1, { env: HOME_ENV(hm) }); const v1 = fingerprint(hm.target)
  const e4 = thrown(() => applyRollback(p4, { hook: (stage) => { if (stage !== 'before-swap-in') return; renameSync(p4.staging, join(hm.h, 'moved-staging')); mkdirSync(p4.staging); writeFileSync(join(p4.staging, 'SKILL.md'), '# 확인 안 한 판\n') } }))
  assert.equal(e4?.exit, 4, String(e4?.message)); assert.match(e4.message, /옛 판을 제자리로 되돌림: 바꾸기 직전 확인 — 임시 폴더가 링크·정션으로 바뀌었거나 없어짐\(또는 다른 폴더로 바뀜\)/)
  assert.equal(fingerprint(hm.target), v1, '대상은 전과 같다'); assert.equal(readFileSync(join(p4.staging, 'SKILL.md'), 'utf8'), '# 확인 안 한 판\n', '이번 실행이 만든 폴더가 아니면 지우지 않는다'); rmSync(p4.staging, { recursive: true })
  // 이웃 스킬이 없으면 종전대로 걸린다(임시 폴더 옆이 아니라 스킬 폴더에서 찾는다 — .claude 바로 아래에 같은 이름을 둬도 통하지 않는다)
  renameSync(join(hm.skills, 'neighbor-skill'), join(hm.claude, 'neighbor-skill')); r.commit('scripts/tool.mjs', 'export const version = 3\n', 'v3')
  const old = join(hm.skills, '.orchestrator.new-20261221-155100-deadbeef'); mkdirSync(old); const gone = join(hm.claude, '.orchestrator-install-new-20261221-155100-deadbeef'); mkdirSync(gone)
  const warn = run(r, hm); assert.match(warn.stdout, /⚠ 전에 중단된 설치가 남긴 임시 폴더 2개.+\/skills\/\.orchestrator\.new-20261221-155100-deadbeef · .+\/\.claude\/\.orchestrator-install-new-20261221-155100-deadbeef/); assert.equal(existsSync(old) && existsSync(gone), true, '알리기만 — 지우지 않는다'); rmSync(old, { recursive: true }); rmSync(gone, { recursive: true })
  const keep = fingerprint(hm.target); const no = run(r, hm, ['--apply'])
  assert.equal(no.status, 4, no.stdout); assert.match(no.stdout, /가져오기\(import\) 실패: scripts\/nb\.mjs/); assert.equal(fingerprint(hm.target), keep); assert.deepEqual(stagings(hm), [])
})

// ── O5 3차: 쓰기마다 직전에 실제 경로 확인 · 필수 파일 목록 보강 · 설치 전 예약 끄기 안내 ─────────────────────────────
/** 스킬 폴더(~/.claude/skills)를 옆으로 치우고 그 이름을 다른 곳을 가리키는 정션으로 바꾼다 → 못 만들면 false(원래대로 되돌린다) */
function hijackSkills(hm, outside) {
  const aside = `${hm.skills}.real`; renameSync(hm.skills, aside)
  try { symlinkSync(outside, hm.skills, 'junction'); return aside } catch { renameSync(aside, hm.skills); return false }
}
test('쓰기 직전 경로 재확인(3차 둘 다 high) — 잠금 파일을 만들기 전 · 복사를 시작하기 전에 스킬 폴더가 정션으로 바뀌었으면 그 너머에 아무것도 쓰지 않는다', (t) => {
  // ① 잠금을 만들기 직전: 계획 때는 진짜 폴더였는데 그 사이 정션으로 바뀜 → 거부(코드 3) · 링크 너머에 잠금 파일도 임시 폴더도 없다(2차 판은 여기에 잠금을 만들고 복사까지 했다)
  const a = twice('place-lock'); const outA = join(a.hm.h, 'outside'); mkdirSync(outA)
  const p1 = planRollback(a.bak1, { env: HOME_ENV(a.hm) }); assert.deepEqual(p1.blockers, [])
  let asideA = null
  const e1 = thrown(() => applyRollback(p1, { hook: (stage) => { if (stage === 'before-lock') asideA = hijackSkills(a.hm, outA) } }))
  if (asideA === false) { t.skip('이 PC 에서는 폴더 링크를 못 만든다'); return }
  assert.equal(e1?.exit, 3, String(e1?.message)); assert.match(e1.message, /스킬 폴더\(또는 \.claude\)가 링크·정션으로 바뀜 — 아무것도 안 바꿈\(잠금도 만들지 않음\)/)
  assert.deepEqual(readdirSync(outA), [], '링크 너머에 잠금·임시 폴더가 없다'); assert.equal(fingerprint(join(asideA, 'orchestrator')), a.v2, '진짜 스킬 폴더의 대상은 그대로'); assert.deepEqual(readdirSync(asideA), ['orchestrator'])
  assert.equal(fingerprint(a.bak1), a.v1); assert.equal(baks(a.hm).some((n) => n.includes('rollback')), false)
  // ② 복사를 시작하기 직전(잠금·임시 폴더는 이미 만든 뒤): 정션으로 바뀜 → 중단(코드 4) · 링크 너머에 한 파일도 복사하지 않는다 · 링크 너머의 것을 지우지도 않는다
  const b = twice('place-copy'); const outB = join(b.hm.h, 'outside'); put(outB, 'keep.txt', '링크 너머의 파일\n'); const keepB = fingerprint(outB)
  const p2 = planRollback(b.bak1, { env: HOME_ENV(b.hm) })
  let asideB = null
  const e2 = thrown(() => applyRollback(p2, { hook: (stage) => { if (stage === 'before-copy') asideB = hijackSkills(b.hm, outB) } }))
  assert.equal(e2?.exit, 4, String(e2?.message)); assert.match(e2.message, /쓰기 직전 확인 — 스킬 폴더\(또는 \.claude\)가 링크·정션으로 바뀜 — 대상은 그대로\(링크 너머에 쓰지 않는다\)/)
  assert.equal(fingerprint(outB), keepB, '링크 너머는 그대로(복사 0 · 삭제 0)'); assert.equal(fingerprint(join(asideB, 'orchestrator')), b.v2)
  assert.equal(existsSync(p2.staging), false, '이번 실행이 만든 임시 폴더(스킬 폴더 밖 — 정션과 무관한 진짜 폴더)는 복사 없이 치운다'); assert.deepEqual(readdirSync(asideB).sort(), [LOCK, 'orchestrator'], '진짜 스킬 폴더에는 임시 폴더가 생긴 적이 없다')
  assert.equal(existsSync(join(asideB, LOCK)), true, '링크로 바뀐 뒤에는 잠금도 지우지 않는다(링크 너머를 건드리지 않게 — 30분 뒤 낡은 잠금으로 풀린다)')
  // 소스: 설치(apply)도 같은 확인을 같은 자리에서 한다(되돌리기와 한 벌) — 잠금 → 임시 폴더 전 → 복사 전
  const src = readFileSync(INSTALLER, 'utf8').replace(/\r\n/g, '\n')
  const body = src.slice(src.indexOf('export function apply(pl'), src.indexOf('/** 되돌리기 재료'))
  const order = ['acquireLock(pl)', 'guardPlaces(pl)', 'makeStaging(pl.staging)', 'guardPlaces(pl, pl.staging)', 'copyTree(SRC, pl.staging'].map((s) => body.indexOf(s))
  assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])), `apply 의 확인 순서: ${order.join(',')}`)
  const lockFn = src.slice(src.indexOf('function acquireLock(pl)'), src.indexOf('function releaseLock('))
  assert.ok(lockFn.indexOf('placeProblem(pl)') > 0 && lockFn.indexOf('placeProblem(pl)') < lockFn.indexOf("writeFileSync(path, body, { flag: 'wx' })"), '잠금 파일을 만들기 전에 경로 확인')
})

test('실패 복구의 이동 직전 재확인(3차 둘 다 high) — 옛 판을 되돌리려는 순간 스킬 폴더가 정션이면 옮기지 않고 옛 판 위치만 알린다(코드 5) · 정상 복구는 그대로', (t) => {
  const { hm, bak1, v1, v2 } = twice('place-restore'); const outside = join(hm.h, 'outside'); mkdirSync(outside)
  const pl = planRollback(bak1, { env: HOME_ENV(hm) })
  let aside = null
  const e = thrown(() => applyRollback(pl, { hook: (stage) => {
    if (stage === 'before-swap-in') throw new Error('주입 — 새 판을 놓는 데 실패') // 옛 판(v2)은 이미 백업 자리로 옮겨졌다
    if (stage === 'before-restore') aside = hijackSkills(hm, outside)
  } }))
  if (aside === false) { t.skip('이 PC 에서는 폴더 링크를 못 만든다'); return }
  assert.equal(e?.exit, 5, String(e?.message))
  assert.match(e.message, /바꿔치기 실패 \+ 되돌리지 않음\(스킬 폴더\(또는 \.claude\)가 링크·정션으로 바뀜 — 옮기지 않았다\) — 옛 판은 .+skills\.bak-.+-orchestrator-rollback-.+\/orchestrator 에 그대로 있다/)
  assert.deepEqual(readdirSync(outside), [], '링크 너머에 옛 판을 놓지 않는다')
  assert.equal(fingerprint(pl.backup.path), v2, '옛 판은 백업 자리에 온전히 남아 있다(출력이 그 위치를 알린다)'); assert.equal(fingerprint(bak1), v1)
  // 경로가 멀쩡하면 종전대로 제자리로 되돌린다(코드 4)
  const ok = twice('place-restore-ok'); const p2 = planRollback(ok.bak1, { env: HOME_ENV(ok.hm) })
  const e2 = thrown(() => applyRollback(p2, { hook: (stage) => { if (stage === 'before-swap-in') throw new Error('주입') } }))
  assert.equal(e2?.exit, 4); assert.match(e2.message, /옛 판을 제자리로 되돌림/); assert.equal(fingerprint(ok.hm.target), ok.v2); assert.deepEqual(stagings(ok.hm), [])
  // 옛 판을 옮기기 직전에 백업 자리가 정션으로 바뀜 → 옮기지 않는다(대상 그대로 · 코드 4)
  const bk = twice('place-backup'); const p3 = planRollback(bk.bak1, { env: HOME_ENV(bk.hm) }); const out3 = join(bk.hm.h, 'outside'); mkdirSync(out3)
  const e3 = thrown(() => applyRollback(p3, { hook: (stage) => { if (stage === 'before-backup') { rmSync(p3.backup.dir, { recursive: true }); symlinkSync(out3, p3.backup.dir, 'junction') } } }))
  assert.equal(e3?.exit, 4, String(e3?.message)); assert.match(e3.message, /바꿔치기 실패 — 대상은 그대로: 바꾸기 직전 확인 — 백업 자리가 링크·정션으로 바뀌었거나 없어짐/)
  assert.equal(fingerprint(bk.hm.target), bk.v2); assert.deepEqual(readdirSync(out3), [], '정션 너머로 옛 판을 옮기지 않는다'); assert.equal(lstatSync(p3.backup.dir).isSymbolicLink(), true, '남이 놓은 링크는 지우지 않는다')
})

test('필수 파일 목록 보강(3차 둘 다) — 보험 집계·모드·설치 스크립트·예약 지시문 두 장이 빠진 판은 새 판 설치도 되돌리기도 거부 · 설치 전 예약 끄기 안내가 미리 보기에 나온다', async () => {
  const { REQUIRED, BEFORE_NOTE } = await import('./install-orch.mjs')
  const added = ['scripts/orch-tally.mjs', 'scripts/orch-mode.mjs', 'scripts/install-orch.mjs', 'references/schedules.md', 'references/insurance-prompt.md']
  for (const rel of added) assert.ok(REQUIRED.includes(rel), rel)
  for (const rel of REQUIRED) assert.equal(existsSync(join(HERE, '..', ...rel.split('/'))), true, `진짜 원본에 있는 파일: ${rel}`)
  // 새 판: 하나씩 뺀 원본은 설치되지 않는다(대상 그대로)
  for (const rel of added.filter((x) => x !== 'scripts/install-orch.mjs')) { // 설치 스크립트 자신은 원본에서 빼면 돌릴 수가 없다 — 되돌리기 쪽에서 본다
    const name = `req-${rel.replace(/\W/g, '-')}`; const rr = repo(name); rmSync(join(rr.src, ...rel.split('/'))); gitT(rr.top, ['add', '-A']); gitT(rr.top, ['commit', '-q', '-m', 'drop']); const hh = home(name)
    const n = run(rr, hh, ['--apply'])
    assert.equal(n.status, 4, `${rel}: ${n.stdout}`); assert.match(n.stdout, new RegExp(`필수 파일 없음: ${rel.replace(/[.]/g, '\\.')}`)); assert.deepEqual(readdirSync(hh.skills), [])
  }
  // 되돌릴 백업: 하나씩 빠진 백업은 거부(아무것도 안 바뀜)
  const { r, hm, bak1, v2 } = twice('req-rollback')
  for (const rel of added) {
    const p = join(bak1, ...rel.split('/')); const keep = readFileSync(p); rmSync(p)
    const o = run(r, hm, ['--rollback', bak1, '--apply'])
    assert.equal(o.status, 3, `${rel}: ${o.stdout}`); assert.match(o.stdout, new RegExp(`백업 확인 실패 — 아무것도 안 바꿈: 필수 파일 없음: ${rel.replace(/[.]/g, '\\.')}`)); assert.equal(fingerprint(hm.target), v2); assert.deepEqual(stagings(hm), [])
    writeFileSync(p, keep)
  }
  // 미리 보기(설치·되돌리기)에 경합 회피 절차 한 줄 — 예약 끄기 → 창 닫기 → 설치 → 예약 다시 켜기
  assert.match(BEFORE_NOTE, /앱에서 「총괄 매일 보고」 예약을 끄고, 오늘 총괄 창이 열려 있으면 그 창을 닫은 뒤 설치\(되돌리기\)한다 → 끝나면 예약을 다시 켠다/)
  for (const args of [[], ['--rollback', bak1]]) { const pre = run(r, hm, args); assert.equal(pre.status, 0); assert.ok(pre.stdout.includes(BEFORE_NOTE), args.join(' ')); assert.equal(fingerprint(hm.target), v2) }
  const sch = readFileSync(join(HERE, '..', 'references', 'schedules.md'), 'utf8')
  assert.match(sch, /설치·되돌리기 전에 앱에서 「총괄 매일 보고」 예약을 끄고/); assert.match(sch, /예약을 다시 켠다/)
})

test('시험 홈 주입(2차 astra medium) — 임시 폴더 환경변수(TEMP·TMP)를 바꿔 진짜 홈을 「시험 홈」으로 넣어도 받지 않는다 · 운영 경로는 임시 폴더와 무관', () => {
  const r = repo('homeenv'); const me = realpathSync.native(homedir())
  // 미리 보기(쓰기 0)로만 확인한다 — 받아들였다면 종료 코드 0 과 「[시험용 가짜 홈]」이 나온다
  for (const fake of [dirname(me), dirname(dirname(me))]) {
    const out = spawnSync(process.execPath, [r.script], { encoding: 'utf8', windowsHide: true, env: { ...process.env, TEMP: fake, TMP: fake, TMPDIR: fake, ORCH_INSTALL_TEST_HOME: me } })
    assert.equal(out.status, 3, `${fake}: ${out.stdout}`); assert.match(out.stdout, /ORCH_INSTALL_TEST_HOME/); assert.equal(/시험용 가짜 홈/.test(out.stdout), false)
  }
  const src = readFileSync(INSTALLER, 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  assert.equal(src.split('tmpdir()').length - 1, 1, 'os.tmpdir 은 시험 값 판정 한 곳에서만 쓴다'); assert.match(src, /if \(!injected\) return \{ home: realpathSync\.native\(homedir\(\)\), test: false \}/)
})

test('거부 — 대상이나 스킬 폴더가 링크(정션)면 바꾸지 않는다 · 링크 너머는 그대로', (t) => {
  const r = repo('link'); const hm = home('link')
  const real = join(hm.h, 'real-place'); put(real, 'SKILL.md', '# 링크 너머의 폴더\n')
  try { symlinkSync(real, hm.target, 'junction') } catch { t.skip('이 PC 에서는 폴더 링크를 못 만든다'); return }
  const before = fingerprint(real)
  const pre = run(r, hm); assert.equal(pre.status, 0); assert.match(pre.stdout, /⚠ 링크·폴더 아님/)
  const out = run(r, hm, ['--apply'])
  assert.equal(out.status, 3); assert.match(out.stdout, /거부 — 대상\(~\/\.claude\/skills\/orchestrator\)이 링크·정션임/)
  assert.equal(fingerprint(real), before); assert.equal(lstatSync(hm.target).isSymbolicLink(), true); assert.deepEqual(baks(hm), []); assert.deepEqual(stagings(hm), [])
  // 스킬 폴더 자체가 링크인 홈
  const hm2 = home('link-skills'); rmSync(hm2.skills, { recursive: true }); const realSkills = join(hm2.h, 'real-skills'); mkdirSync(realSkills)
  symlinkSync(realSkills, hm2.skills, 'junction')
  const o2 = run(r, hm2, ['--apply'])
  assert.equal(o2.status, 3); assert.match(o2.stdout, /스킬 폴더가 없거나 링크임/); assert.deepEqual(readdirSync(realSkills), [])
  // 대상 자리에 파일
  const hm3 = home('link-file'); writeFileSync(hm3.target, 'x')
  assert.equal(run(r, hm3, ['--apply']).status, 3); assert.equal(readFileSync(hm3.target, 'utf8'), 'x')
})

test('사용법·경로 고정 — 대상은 명령줄로 못 바꾼다 · 시험용 홈은 임시 폴더 아래만(아니면 진짜 홈으로 떨어지지 않고 거부) · 설치본에서는 못 돌린다', () => {
  const r = repo('usage'); const hm = home('usage')
  for (const bad of [['--target', hm.h], ['--dir', hm.h], [hm.h], ['--apply', '--apply'], ['--rollback'], ['--rollback', '--apply'], ['--force']]) {
    const out = run(r, hm, bad)
    assert.equal(out.status, 2, bad.join(' ')); assert.deepEqual(readdirSync(hm.skills), [])
  }
  for (const badHome of [homedir(), realpathSync.native(tmpdir()), 'relative/home', join(ROOT, 'no-such-home')]) {
    const out = spawnSync(process.execPath, [r.script, '--apply'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, ORCH_INSTALL_TEST_HOME: badHome } })
    assert.equal(out.status, 3, `${badHome}: ${out.stdout}`); assert.match(out.stdout, /ORCH_INSTALL_TEST_HOME/)
  }
  // 설치본(저장소가 아닌 곳)에 든 사본으로는 설치하지 않는다
  assert.equal(run(r, hm, ['--apply']).status, 0)
  const copy = spawnSync(process.execPath, [join(hm.target, 'scripts', 'install-orch.mjs'), '--apply'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, ORCH_INSTALL_TEST_HOME: hm.h } })
  assert.equal(copy.status, 3, copy.stdout); assert.deepEqual(baks(hm), [])
  // 소스: 대상 경로는 홈에서만 만든다 · git 은 읽기 명령만 · 네트워크 없음
  const src = readFileSync(INSTALLER, 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  assert.match(src, /target: join\(home, '\.claude', 'skills', 'orchestrator'\)/); assert.match(src, /const GIT_READ = new Set\(\['rev-parse', 'status', 'ls-files'\]\)/)
  for (const bad of [/node:(http|https|net|dgram|tls|dns)\b/, /\bfetch\s*\(/, /\beval\s*\(/, /schtasks/, /'(push|commit|checkout|reset|clean|fetch|pull|merge)'/]) assert.equal(bad.test(src), false, `금지 패턴 ${bad}`)
})
