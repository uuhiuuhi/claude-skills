// install-orch.test.mjs — O5 시험: 총괄 스킬 설치 「바꿔치기」(덮어쓰기 금지) — 미리 보기 쓰기 0 · 첫 설치 · 재설치(백업) · 거부 · 도중 실패 되돌림 · 롤백
// 실행: node --test orchestrator/scripts/install-orch.test.mjs
// 전부 임시 폴더: 가짜 저장소(이 스크립트를 복사해 넣는다 = 원본은 스크립트 자기 위치 기준) + 가짜 홈(ORCH_INSTALL_TEST_HOME). 진짜 ~/.claude/skills·~/.orchestrator 는 건드리지 않는다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, copyFileSync, symlinkSync, utimesSync, rmSync, existsSync, lstatSync, realpathSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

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
const stagings = (hm) => readdirSync(hm.skills).filter((n) => n.startsWith('.orchestrator.new-'))
const installed = (hm) => JSON.parse(readFileSync(join(hm.target, 'INSTALLED.json'), 'utf8'))
const SRC_FILES = ['SKILL.md', 'projects.json', 'references/a.md', 'scripts/install-orch.mjs', 'scripts/tool.mjs', 'scripts/tool.test.mjs', 'scripts/wait.sh']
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
  assert.match(out.stdout, new RegExp(`커밋 ${r.head()}\\(main\\) · 파일 7개`)); assert.match(out.stdout, /대상: .+\/\.claude\/skills\/orchestrator — 없음\(첫 설치\) \[시험용 가짜 홈\]/)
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
  assert.equal(out.status, 0, out.stdout + out.stderr); assert.match(out.stdout, /✅ 설치 끝 — 커밋 [0-9a-f]{9} · 파일 8개/); assert.match(out.stdout, /옛 판 없음\(첫 설치\)/)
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
  assert.equal(syn.status, 3); assert.match(syn.stdout, /백업 확인 실패 — 아무것도 안 바꿈/); assert.equal(fingerprint(hm.target), v2)
  writeFileSync(join(bak1, 'scripts', 'tool.mjs'), good)
  // 되돌리기
  const out = run(r, hm, ['--rollback', bak1, '--apply'])
  assert.equal(out.status, 0, out.stdout + out.stderr); assert.match(out.stdout, /✅ 되돌림/)
  assert.equal(fingerprint(hm.target), v1, '대상 = 지정 백업 그대로'); assert.equal(installed(hm).commit, c1); assert.equal(existsSync(bak1), false, '백업은 옮겨졌다(복사 아님)')
  const moved = baks(hm).find((n) => n.includes(`-orchestrator-rollback-${c2.slice(0, 9)}`))
  assert.ok(moved, `직전 판(v2)의 새 백업: ${baks(hm).join(', ')}`); assert.equal(fingerprint(join(hm.claude, moved, 'orchestrator')), v2)
  // 되돌리기 도중 실패 = 전과 같다
  const back2 = join(hm.claude, moved, 'orchestrator')
  const f = run(r, hm, ['--rollback', back2, '--apply'], { ORCH_INSTALL_TEST_FAIL: 'swap' })
  assert.equal(f.status, 4); assert.equal(fingerprint(hm.target), v1); assert.equal(fingerprint(back2), v2)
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
