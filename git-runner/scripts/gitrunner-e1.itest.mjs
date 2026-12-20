// 깃러너 E1 통합 시험 — 진짜 gitrunner.sh 를 임시 폴더에서 돌린다(Windows · Git Bash · PowerShell 필요).
//   node --test --test-concurrency=1 git-runner/scripts/gitrunner-e1.itest.mjs
// 안전: 설정 줄(B·G·M·W · PROD·DEV·SITE · SB · PATH)을 임시 값으로 바꾼 사본만 돌리고, 바꾼 사본에 운영 값이 남아 있으면 시험을 멈춘다.
// 바깥 도구(npm·npx·curl·supabase·sleep·date)는 가짜(stub)로 막는다 — 운영 DB·배포·사이트에 닿지 않는다. origin = 임시 bare 저장소.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const BASH = 'C:\\Program Files\\Git\\usr\\bin\\bash.exe'
const PATHX = `C:\\Program Files\\Git\\usr\\bin;C:\\Program Files\\Git\\mingw64\\bin;${process.env.PATH}`
const px = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms, what) {
  const end = Date.now() + ms
  while (Date.now() < end) { if (fn()) return; await sleep(100) }
  throw new Error(`시간 초과: ${what}`)
}
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim()

const HOOK = `block() {
  [ "\${GR_T_BLOCK:-}" = "$1" ] || return 0
  local f="$GR_T_DIR/count-$1" n; n=$(( $(cat "$f" 2>/dev/null || echo 0) + 1 )); echo $n > "$f"
  [ "$n" = "\${GR_T_BLOCK_N:-1}" ] || return 0
  echo $$ > "$GR_T_DIR/reached"
  for i in $(seq 1 1200); do [ -f "$GR_T_DIR/release" ] && break; /usr/bin/sleep 0.1; done
  [ "$(cat "$GR_T_DIR/release" 2>/dev/null)" = ok ] || exit 1
}
`
const STUBS = {
  '_hook.sh': HOOK,
  npm: `#!/usr/bin/env bash
. "$(dirname "$0")/_hook.sh"
case "$*" in *typecheck*) block checked;; esac; exit 0
`,
  npx: `#!/usr/bin/env bash
. "$(dirname "$0")/_hook.sh"
case "$1" in
  vite) mkdir -p dist/assets dist/manual; echo "x testprodref0000 x" > dist/assets/index-abc123.js; echo c > dist/assets/chunk-1.js
        head -c 120000 /dev/zero | tr '\\0' a > dist/manual/index.html;;
  wrangler) case "$2" in deployments) echo "00000000-0000-0000-0000-000000000001";; deploy) block web; echo "Current Version ID: 11111111-2222-3333-4444-555555555555";; esac;;
esac; exit 0
`,
  curl: `#!/usr/bin/env bash
. "$(dirname "$0")/_hook.sh"
case "$*" in
  */manual/*) out=""; prev=""; for a in "$@"; do [ "$prev" = -o ] && out=$a; prev=$a; done; { head -c 110000 /dev/zero | tr '\\0' a; echo 'id="attendance"'; } > "$out";;
  */assets/*) printf 200;;
  *functions/v1*) printf 401;;
  *) block verify
     if [ -n "\${GR_T_PUSHX:-}" ] && [ ! -f "$GR_T_DIR/pushedx" ]; then touch "$GR_T_DIR/pushedx"; bash "$GR_T_PUSHX" >/dev/null 2>&1; fi
     echo '<script src="/assets/index-abc123.js"></script>';;
esac; exit 0
`,
  supabase: `#!/usr/bin/env bash
. "$(dirname "$0")/_hook.sh"
st="$GR_T_DIR/ledger.txt"
case "$*" in
  *"functions deploy"*) exit 0;;
  *" -f "*) f=""; prev=""; for a in "$@"; do [ "$prev" = -f ] && f=$a; prev=$a; done
     block dbapply; grep -oE "values \\('[0-9]{14}'" "$f" | grep -oE '[0-9]{14}' >> "$st"; echo '[]';;
  *schema_migrations*) if [ -s "$st" ]; then printf '['; sort -u "$st" | sed 's/.*/{"version": "&"}/' | paste -sd,; printf ']\\n'; else echo '[]'; fi;;
  *) echo '[]';;
esac; exit 0
`,
  sleep: `#!/usr/bin/env bash
case "$1" in 0.*) exec /usr/bin/sleep "$1";; *) exec /usr/bin/sleep 0.05;; esac
`,
  date: `#!/usr/bin/env bash
if [ -n "\${GR_T_WEEKDAY:-}" ]; then case "$*" in "+%u") echo 3; exit 0;; "+%H%M") echo 1000; exit 0;; "+%F") echo 2026-12-16; exit 0;; esac; fi
exec /usr/bin/date "$@"
`,
}

/** 한 시험용 세상: origin(bare) · 작업 폴더 W · 본선 M · 상태 폴더 G · 가짜 도구 S */
function world() {
  const T = mkdtempSync(join(tmpdir(), 'gr-e1i-'))
  const P = { T, B: join(T, 'b'), M: join(T, 'm'), W: join(T, 'w'), O: join(T, 'origin.git'), S: join(T, 'stub'), D: join(T, 'td'), SEED: join(T, 'seed') }
  P.G = join(P.B, 'gitrunner')
  for (const d of [P.G, P.M, P.S, P.D, join(P.M, 'public', 'manual')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(P.M, '.env.production'), 'VITE_X=1\n'); writeFileSync(join(P.M, 'public', 'manual', 'index.html'), 'm')
  for (const [n, body] of Object.entries(STUBS)) { writeFileSync(join(P.S, n), body); chmodSync(join(P.S, n), 0o755) }
  git(T, 'init', '-q', '--bare', '-b', 'main', P.O)
  writeFileSync(join(P.O, 'hooks', 'pre-receive'), '#!/bin/sh\nif [ -f "$GIT_DIR/reject-once" ]; then rm -f "$GIT_DIR/reject-once"; echo "거절(시험)" >&2; exit 1; fi\nexit 0\n')
  git(T, 'clone', '-q', P.O, P.SEED); cfg(P.SEED); git(P.SEED, 'config', 'core.autocrlf', 'false')
  const f = (p, s) => { mkdirSync(dirname(join(P.SEED, p)), { recursive: true }); writeFileSync(join(P.SEED, p), s) }
  f('package.json', '{"name":"t","private":true}\n'); f('src/a.txt', 'a\n'); f('public/.keep', '')
  f('_bmad-output/implementation-artifacts/RELEASE-LOG.md', '# RELEASE-LOG\n')
  f('tools/deploy/preflight.mjs', 'process.exit(0)\n')
  f('tools/ops/additive-check.mjs', "import{writeFileSync}from'node:fs';const a=process.argv;writeFileSync(a[a.indexOf('--json')+1],JSON.stringify({files:[]}));console.log('ok')\n")
  git(P.SEED, 'add', '-A'); git(P.SEED, 'commit', '-qm', 'seed'); git(P.SEED, 'push', '-q', 'origin', 'main')
  git(T, 'clone', '-q', P.O, P.W); cfg(P.W); git(P.W, 'config', 'core.autocrlf', 'false')
  // 설정 줄만 바꾼 사본 + 도우미
  let sh = readFileSync(join(HERE, 'gitrunner.sh'), 'utf8')
  const rep = (re, to) => { assert.equal((sh.match(re) || []).length, 1, `설정 줄 하나: ${re}`); sh = sh.replace(re, to) }
  rep(/^B=.*$/m, `B=${px(P.B)}; G=$B/gitrunner; M=${px(P.M)}; W=${px(P.W)}`)
  rep(/^PROD=.*$/m, 'PROD=testprodref0000; DEV=testdevref0000; SITE=http://127.0.0.1:9')
  rep(/^SB=.*$/m, `SB="${px(P.S)}/supabase"`)
  rep(/^export PATH=.*$/m, `export PATH="${px(P.S)}:/c/nvm4w/nodejs:$PATH"`)
  for (const bad of ['baroos-auto', 'eubtqkueostvgmvschfa', 'dahsgpporxvdstqayqla', 'jngsystem', '/c/Projects/jng-os']) assert.ok(!sh.includes(bad), `운영 값 남음: ${bad}`)
  writeFileSync(join(P.G, 'gitrunner.sh'), sh)
  for (const n of ['gitrunner-lib.mjs', 'gitrunner-state.mjs', 'gitrunner-lock.ps1', 'holidays.txt']) copyFileSync(join(HERE, n), join(P.G, n))
  return P
}
function cfg(dir) { git(dir, 'config', 'user.email', 't@t'); git(dir, 'config', 'user.name', 't') }

/** 기능 갈래 하나 만들어 origin 에 올림 · { commit, base } */
function feature(P, name, files = { [`src/${name}.txt`]: `${name}\n` }, { toMain = false } = {}) {
  git(P.SEED, 'fetch', '-q', 'origin'); git(P.SEED, 'checkout', '-q', '-B', `auto/${name}`, 'origin/main')
  const base = git(P.SEED, 'rev-parse', 'HEAD')
  for (const [p, s] of Object.entries(files)) { mkdirSync(dirname(join(P.SEED, p)), { recursive: true }); writeFileSync(join(P.SEED, p), s) }
  git(P.SEED, 'add', '-A'); git(P.SEED, 'commit', '-qm', `feat ${name}`)
  const commit = git(P.SEED, 'rev-parse', 'HEAD')
  git(P.SEED, 'push', '-q', 'origin', `auto/${name}`)
  if (toMain) git(P.SEED, 'push', '-q', 'origin', 'HEAD:main')
  return { commit, base }
}
function putReq(P, id, { commit, base }, extra = {}) {
  mkdirSync(join(P.G, 'queue'), { recursive: true })
  const r = { id, requester: '시험', branch: `auto/${id}`, commit, base, summary: '시험 배포', checks: 'qa', rollback: 'revert', ...extra }
  writeFileSync(join(P.G, 'queue', `${id}.json`), JSON.stringify(r, null, 2))
  return r
}

/** gitrunner.sh 한 번 실행 · { done: Promise<code>, pid } */
function start(P, env = {}) {
  const ch = spawn(BASH, [px(join(P.G, 'gitrunner.sh'))], { env: { ...process.env, PATH: PATHX, GR_T_DIR: px(P.D), QUIET_HOURS: '0', ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''; ch.stdout.on('data', (d) => { out += d }); ch.stderr.on('data', (d) => { out += d })
  const done = new Promise((r) => ch.on('exit', (c) => r(c)))
  ch.on('error', (e) => { out += `\n[spawn 오류] ${e.message}` })
  return { pid: ch.pid, done, out: () => out, alive: () => ch.exitCode === null && ch.signalCode === null }
}
async function run(P, env = {}) { const r = start(P, env); const c = await r.done; return { code: c, out: r.out() } }
const taskkill = (pid) => { try { execFileSync('taskkill', ['/F', '/PID', String(pid)], { stdio: 'ignore' }) } catch { /* 이미 끝남 */ } }
/** 막힌 지점에서 주인 bash 를 강제 종료(트리 아님 = 보조 프로세스는 OS 가 정리) */
async function killAt(P, point, env = {}, n = 1) {
  const r = start(P, { GR_T_BLOCK: point, GR_T_BLOCK_N: String(n), ...env })
  await waitFor(() => existsSync(join(P.D, 'reached')), 400000, `${point} 도달`)
  taskkill(r.pid); await r.done
  writeFileSync(join(P.D, 'release'), 'no') // 남은 가짜 도구 풀어 줌(실패로 끝)
  await sleep(300)
  return r
}
const ls = (P, d) => (existsSync(join(P.G, d)) ? readdirSync(join(P.G, d)).sort() : [])
const status = (P) => (existsSync(join(P.G, 'STATUS.log')) ? readFileSync(join(P.G, 'STATUS.log'), 'utf8') : '')
const result = (P, d, id) => JSON.parse(readFileSync(join(P.G, d, `${id}.result.json`), 'utf8')).result
const evidence = (P) => JSON.parse(execFileSync('node', [join(P.G, 'gitrunner-state.mjs'), 'evidence', P.G, P.W], { encoding: 'utf8' }))

// 시험끼리는 세상(임시 폴더·잠금 파일·가짜 도구 상태)이 따로라 동시에 돌려도 된다(느린 프로세스 시작 시간을 줄이려고)
describe('깃러너 E1 통합', { concurrency: 5 }, () => {
test('정상 배포 — done · H·LH 전체 번호 · LH 부모 = H · 기록 파일만 · 반영 증거 일치', async () => {
  const P = world(); putReq(P, 'ok1', feature(P, 'ok1'))
  const r = await run(P); assert.equal(r.code, 0, r.out)
  assert.deepEqual(ls(P, 'done').filter((f) => f.startsWith('ok1')), ['ok1.json', 'ok1.phase', 'ok1.result.json', 'ok1.side-effect'])
  const x = result(P, 'done', 'ok1')
  assert.match(x.main, /^[0-9a-f]{40}$/); assert.match(x.logHead, /^[0-9a-f]{40}$/)
  assert.equal(x.logParent, x.main); assert.equal(x.logFiles, '_bmad-output/implementation-artifacts/RELEASE-LOG.md'); assert.equal(x.logPushed, 'yes'); assert.equal(x.mode, 'real')
  assert.ok(status(P).includes(`main ${x.main} · 기록 ${x.logHead}(푸시 yes · 부모 = H)`))
  const ph = JSON.parse(readFileSync(join(P.G, 'done', 'ok1.phase'), 'utf8'))
  assert.deepEqual(ph.history.map((h) => h.phase), ['claimed', 'fetched', 'merged', 'checked', 'pushing', 'db', 'ef', 'web', 'verify', 'recorded'])
  const e = evidence(P); assert.equal(e.verdict, 'match', e.reason); assert.equal(e.remoteMain, x.logHead)
  assert.deepEqual(ls(P, 'running'), [])
})

test('기록 푸시 중 다른 커밋 끼어듦 — LH 부모 ≠ H → 반영 증거 「판정 불가」', async () => {
  const P = world(); putReq(P, 'px', feature(P, 'px'))
  const side = join(P.T, 'side'); git(P.T, 'clone', '-q', P.O, side); cfg(side)
  const script = join(P.T, 'pushx.sh')
  writeFileSync(script, `cd "${px(side)}" && git fetch -q origin && git checkout -q -B main origin/main && echo x > x.txt && git add x.txt && git commit -qm X && git push -q origin main\n`)
  const r = await run(P, { GR_T_PUSHX: px(script) }); assert.equal(r.code, 0, r.out)
  const x = result(P, 'done', 'px')
  assert.notEqual(x.logParent, x.main); assert.equal(x.logPushed, 'yes')
  assert.match(status(P), /부모 ≠ H/)
  const e = evidence(P); assert.equal(e.verdict, 'undetermined'); assert.match(e.reason, /부모가 정확히 H 하나가 아님/)
})

test('real 검사 중(checked) 주인 강제 종료 → 다음 회차가 바로 잠금을 잡고(파일 남아 있어도) 대기열로 복구해 끝까지', async () => {
  const P = world(); putReq(P, 'k1', feature(P, 'k1'))
  await killAt(P, 'checked')
  assert.ok(existsSync(join(P.G, 'lock.file')), '잠금 파일은 남아 있다')
  assert.deepEqual(ls(P, 'running'), ['k1.json', 'k1.phase.json'])
  const r = await run(P); assert.equal(r.code, 0, r.out)
  assert.match(status(P), /k1 · recovered · 부작용 전\(checked\)/)
  assert.ok(ls(P, 'done').includes('k1.json'), r.out)
})

test('푸시 거절 → 다시 합치기(단계 역행) → 검사 중 종료 = 표식 때문에 복구 안 함(held · 원격 증거)', async () => {
  const P = world(); putReq(P, 'pr', feature(P, 'pr'))
  writeFileSync(join(P.O, 'reject-once'), '1')
  await killAt(P, 'checked', {}, 2)
  const ph = JSON.parse(readFileSync(join(P.G, 'running', 'pr.phase.json'), 'utf8'))
  assert.deepEqual(ph.history.map((h) => h.phase).slice(-3), ['pushing', 'merged', 'checked'], '단계가 뒤로 감(N1)')
  assert.ok(existsSync(join(P.G, 'running', 'pr.side-effect')))
  const r = await run(P); assert.equal(r.code, 0, r.out)
  const x = result(P, 'held', 'pr'); assert.equal(x.code, 'E_ORPHAN'); assert.match(x.remoteMain, /^[0-9a-f]{40}$/)
  assert.ok(!ls(P, 'queue').includes('pr.json'))
})

test('real 화면 배포 중(web) · 실측 중(recorded 직전) 종료 → held', async () => {
  for (const point of ['web', 'verify']) {
    const P = world(); putReq(P, 'w1', feature(P, 'w1'))
    await killAt(P, point)
    const r = await run(P); assert.equal(r.code, 0, r.out)
    assert.equal(result(P, 'held', 'w1').code, 'E_ORPHAN', point)
    assert.equal(JSON.parse(readFileSync(join(P.G, 'held', 'w1.phase'), 'utf8')).phase, point === 'web' ? 'web' : 'verify')
  }
})

test('real 운영 DB 적용 중(db 일부) 종료 → held', async () => {
  const P = world(); putReq(P, 'd1', feature(P, 'd1', { 'supabase/migrations/20261220000001_add_x.sql': 'create table x(id int);\n' }))
  await killAt(P, 'dbapply')
  const r = await run(P); assert.equal(r.code, 0, r.out)
  assert.equal(result(P, 'held', 'd1').code, 'E_ORPHAN')
})

test('already 경로(이미 main 에 있음) DB 적용 중 종료 → 복구 안 됨(R3-1)', async () => {
  const P = world()
  const f = feature(P, 'al', { 'supabase/migrations/20261220000002_add_y.sql': 'create table y(id int);\n' }, { toMain: true })
  putReq(P, 'al', f)
  await killAt(P, 'dbapply')
  const se = JSON.parse(readFileSync(join(P.G, 'running', 'al.side-effect'), 'utf8')); assert.match(se.what, /already/)
  const r = await run(P); assert.equal(r.code, 0, r.out)
  assert.equal(result(P, 'held', 'al').code, 'E_ORPHAN')
  assert.ok(!ls(P, 'queue').includes('al.json'))
})

test('미리 검사(pre) 중 종료 → 사본은 격리 · 원본은 대기열에 그대로 · 다음 회차가 정상 처리', async () => {
  const P = world(); putReq(P, 'p1', feature(P, 'p1'))
  await killAt(P, 'checked', { QUIET_HOURS: '1', GR_T_WEEKDAY: '1' })
  assert.equal(JSON.parse(readFileSync(join(P.G, 'running', 'p1.phase.json'), 'utf8')).mode, 'pre')
  assert.ok(ls(P, 'queue').includes('p1.json'))
  const r = await run(P); assert.equal(r.code, 0, r.out)
  assert.match(status(P), /p1 · quarantine · 실제 배포가 아님\(mode=pre\)/)
  assert.ok(ls(P, 'done').includes('p1.json'), r.out)
})

test('연습(GR_DRY=1) 중 종료 → 연습 기동은 복구 경로 자체를 끔 · 실제 기동이 격리', async () => {
  const P = world(); putReq(P, 'y1', feature(P, 'y1'))
  await killAt(P, 'checked', { GR_DRY: '1' })
  assert.deepEqual(ls(P, 'running'), ['y1.json', 'y1.phase.json'])
  await run(P, { GR_DRY: '1' })
  assert.deepEqual(ls(P, 'running'), ['y1.json', 'y1.phase.json'], '연습 기동은 손대지 않음')
  await run(P)
  assert.deepEqual(ls(P, 'running'), []); assert.match(status(P), /y1 · quarantine · 실제 배포가 아님\(mode=dry\)/)
  assert.ok(!ls(P, 'queue').includes('y1.json'))
})

test('E_FETCH — 1회만 자동 재투입(원장 먼저) · 두 번째는 held 유지', async () => {
  const P = world(); putReq(P, 'f1', feature(P, 'f1'))
  const off = `${P.O}.off`
  renameSync(P.O, off)
  await run(P)
  assert.equal(result(P, 'held', 'f1').code, 'E_FETCH'); assert.ok(ls(P, 'held').includes('f1.retry'))
  await run(P) // 재투입 → 또 가져오기 실패
  assert.equal(readFileSync(join(P.G, 'retry-ledger.jsonl'), 'utf8').trim().split('\n').length, 1)
  assert.equal(result(P, 'held', 'f1').code, 'E_FETCH')
  renameSync(off, P.O)
  await run(P)
  assert.match(status(P), /f1 · held · 자동 재투입 안 함 — 이미 한 번 자동 재투입함\(1회 한도\)/)
  assert.ok(ls(P, 'held').includes('f1.json')); assert.ok(!ls(P, 'done').includes('f1.json'))
})

test('E_FETCH 뒤 연결이 돌아오면 재투입돼 판정을 처음부터 거쳐 done', async () => {
  const P = world(); putReq(P, 'f2', feature(P, 'f2'))
  renameSync(P.O, `${P.O}.off`); await run(P); renameSync(`${P.O}.off`, P.O)
  const r = await run(P); assert.equal(r.code, 0, r.out)
  assert.match(status(P), /f2 · retried/); assert.ok(ls(P, 'done').includes('f2.json'), r.out)
  const ph = JSON.parse(readFileSync(join(P.G, 'done', 'f2.phase'), 'utf8')); assert.equal(ph.history[0].phase, 'claimed')
})

test('승인 기록 있는 held(E_FETCH)는 자동 재투입 제외', async () => {
  const P = world(); putReq(P, 'a1', feature(P, 'a1'), { businessApproved: '👤 12-19', businessApprovedKey: 'abc' })
  renameSync(P.O, `${P.O}.off`); await run(P); renameSync(`${P.O}.off`, P.O)
  await run(P)
  assert.match(status(P), /a1 · held · 자동 재투입 안 함 — 승인·기술 확인 기록 있음\(businessApproved,businessApprovedKey\)/)
  assert.ok(ls(P, 'held').includes('a1.json')); assert.ok(!existsSync(join(P.G, 'retry-ledger.jsonl')))
})

test('동시 기동 2개 → 하나만 일한다', async () => {
  const P = world(); putReq(P, 'c1', feature(P, 'c1')); putReq(P, 'c2', feature(P, 'c2'))
  const a = start(P, { GR_T_BLOCK: 'checked' }); const b = start(P, { GR_T_BLOCK: 'checked' })
  await waitFor(() => existsSync(join(P.D, 'reached')), 400000, '한쪽 도달')
  await waitFor(() => !a.alive() || !b.alive(), 120000, '다른 쪽 종료')
  assert.equal([a, b].filter((x) => x.alive()).length, 1)
  assert.equal(ls(P, 'queue').length, 1); assert.equal(ls(P, 'running').filter((f) => f.endsWith('.phase.json')).length, 1)
  writeFileSync(join(P.D, 'release'), 'ok'); await Promise.all([a.done, b.done])
  assert.equal(ls(P, 'done').filter((f) => /^c\d\.json$/.test(f)).length, 1)
})

test('잠금 보조 프로세스만 강제 종료 → 다른 실행은 주인 기록을 보고 물러남(동시 작업 0) · 주인 끝난 뒤엔 정상', async () => {
  const P = world(); putReq(P, 'h1', feature(P, 'h1')); putReq(P, 'h2', feature(P, 'h2'))
  const a = start(P, { GR_T_BLOCK: 'checked' })
  await waitFor(() => existsSync(join(P.D, 'reached')), 400000, '도달')
  const lockPath = join(P.G, 'lock.file').replace(/\//g, '\\')
  const pids = execFileSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*-File*gitrunner-lock.ps1*' -and $_.CommandLine -like '*${lockPath.replace(/'/g, "''")}*' } | ForEach-Object { $_.ProcessId }`], { encoding: 'utf8' }).trim().split(/\s+/).filter(Boolean)
  assert.equal(pids.length, 1, '보조 프로세스 하나'); taskkill(pids[0]); await sleep(500)
  const before = status(P)
  const b = await run(P)
  assert.ok(!/요청 h2 시작/.test(b.out) && !existsSync(join(P.G, 'running', 'h2.json')), b.out)
  assert.equal(status(P), before); assert.ok(ls(P, 'queue').includes('h2.json'))
  writeFileSync(join(P.D, 'release'), 'ok'); assert.equal(await a.done, 0)
  assert.ok(ls(P, 'done').includes('h1.json'))
  const c = await run(P); assert.equal(c.code, 0, c.out); assert.ok(ls(P, 'done').includes('h2.json'), c.out)
})

test('출처 불명·결과 파일·같은 id 충돌은 격리(시작 전 상태를 꾸며서)', async () => {
  const P = world(); const f = feature(P, 'q1')
  mkdirSync(join(P.G, 'running'), { recursive: true }); mkdirSync(join(P.G, 'done'), { recursive: true })
  writeFileSync(join(P.G, 'running', 'stray.json'), '{"id":"stray"}')
  writeFileSync(join(P.G, 'running', 'stray2.json.result.json'), '{}')
  const req = putReq(P, 'q1', f); renameSync(join(P.G, 'queue', 'q1.json'), join(P.G, 'running', 'q1.json'))
  execFileSync('node', [join(P.G, 'gitrunner-state.mjs'), 'phase', P.G, 'q1', 'real', 'claimed', join(P.G, 'running', 'q1.json')])
  writeFileSync(join(P.G, 'done', 'q1.json'), JSON.stringify(req)) // 같은 id 가 done 에
  await run(P)
  assert.deepEqual(ls(P, 'running'), [])
  assert.match(status(P), /stray · quarantine · 단계 기록 없음/); assert.match(status(P), /stray2 · quarantine/); assert.match(status(P), /q1 · quarantine · 같은 id/)
})

test('주인 bash 만 강제 종료해도 자식(가짜 wrangler)이 살아 있으면 잠금 유지 → 자식이 끝난 뒤에야 다음 회차가 잡음(held)', async () => {
  const P = world(); putReq(P, 'j1', feature(P, 'j1')); putReq(P, 'j2', feature(P, 'j2'))
  const a = start(P, { GR_T_BLOCK: 'web' })
  await waitFor(() => existsSync(join(P.D, 'reached')), 400000, 'web 도달')
  taskkill(a.pid); await a.done
  const before = status(P)
  const b = await run(P)  // 자식이 아직 돌고 있음 → 잠금 못 잡음
  assert.equal(status(P), before, b.out); assert.ok(existsSync(join(P.G, 'running', 'j1.json'))); assert.ok(ls(P, 'queue').includes('j2.json'))
  writeFileSync(join(P.D, 'release'), 'no'); await sleep(2500)
  const c = await run(P); assert.equal(c.code, 0, c.out)
  assert.equal(result(P, 'held', 'j1').code, 'E_ORPHAN')
})

test('GR_DRY_REQ 만 주고 GR_DRY=1 을 빠뜨리면 잠금 전에 멈춤(아무것도 안 바뀜)', async () => {
  const P = world(); const req = putReq(P, 'z1', feature(P, 'z1'))
  const ext = join(P.T, 'ext.json'); writeFileSync(ext, JSON.stringify({ ...req, id: 'zx' }))
  const r = await run(P, { GR_DRY_REQ: px(ext) })
  assert.equal(r.code, 2, r.out); assert.ok(ls(P, 'queue').includes('z1.json')); assert.equal(status(P), '')
})

test('전환기 — 옛 판 lock 폴더가 있으면(주인 살아 있든 죽었든) 물러나고 만들지도 지우지도 않음 · 폴더가 없어지면 진행', async () => {
  const P = world(); putReq(P, 'o1', feature(P, 'o1'))
  mkdirSync(join(P.G, 'lock'), { recursive: true }); writeFileSync(join(P.G, 'lock', 'pid'), String(process.pid))
  await run(P); assert.ok(ls(P, 'queue').includes('o1.json'), '살아 있는 옛 주인 → 물러남')
  writeFileSync(join(P.G, 'lock', 'pid'), '999999')
  const d = await run(P); assert.ok(ls(P, 'queue').includes('o1.json'), `죽은 주인이어도 자동으로 넘겨받지 않음(astra E1 #4) ${d.out}`)
  assert.equal(readFileSync(join(P.G, 'lock', 'pid'), 'utf8'), '999999', '남의 폴더를 지우지 않음')
  rmSync(join(P.G, 'lock'), { recursive: true }) // 깃러너 창이 옛 실행 끝을 확인하고 지움
  const r = await run(P); assert.equal(r.code, 0, r.out); assert.ok(ls(P, 'done').includes('o1.json'), r.out)
  assert.ok(!existsSync(join(P.G, 'lock')), '새 판은 옛 잠금 폴더를 만들지 않음')
})

test('부작용 뒤 held 된 요청을 확인 없이 다시 넣으면 held(E_SIDE_EFFECT_HISTORY) · 원장 시각을 sideEffectAck 로 적은 손 재시도만 진행(already → done)', async () => {
  const P = world(); const f = feature(P, 'h1'); putReq(P, 'h1', f)
  await killAt(P, 'web')
  await run(P); assert.equal(result(P, 'held', 'h1').code, 'E_ORPHAN')
  renameSync(join(P.G, 'held', 'h1.json'), join(P.G, 'queue', 'h1.json')) // 확인 없이 다시 넣음(astra E1 #1)
  await run(P)
  const x = result(P, 'held', 'h1'); assert.equal(x.code, 'E_SIDE_EFFECT_HISTORY')
  const at = JSON.parse(readFileSync(join(P.G, 'side-effect-ledger.jsonl'), 'utf8').trim().split('\n')[0]).at
  assert.ok(x.line.includes(at), x.line); assert.deepEqual(ls(P, 'queue'), [])
  putReq(P, 'h1', f, { sideEffectAck: at })
  const r = await run(P); assert.equal(r.code, 0, r.out)
  assert.ok(ls(P, 'done').includes('h1.json'), r.out); assert.match(status(P), /h1 · done · /)
})

test('잠금 보조 — 주인 강제 종료 뒤 자식이 상한(LimitSec)을 넘겨도 안 끝나면 묶음 전체를 끝내고 자식 0 확인 뒤에만 놓음', async () => {
  const T = mkdtempSync(join(tmpdir(), 'gr-lk-')); const lock = join(T, 'lock.file'); const st = join(T, 'st.txt'); const kid = join(T, 'kid.pid')
  const script = join(T, 'own.sh')
  writeFileSync(script, `W=$(cat /proc/$$/winpid)
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$(cygpath -w "${px(join(HERE, 'gitrunner-lock.ps1'))}")" -Path "$(cygpath -w "${px(lock)}")" -Owner "$W" -LimitSec 8 > "${px(st)}" &
for i in $(seq 1 300); do grep -q LOCKED "${px(st)}" 2>/dev/null && break; /usr/bin/sleep 0.2; done
/usr/bin/sleep 600 &
echo $! > "${px(kid)}"
wait
`)
  const ch = spawn(BASH, [px(script)], { env: { ...process.env, PATH: PATHX }, stdio: 'ignore' })
  await waitFor(() => existsSync(kid) && readFileSync(kid, 'utf8').trim() !== '', 120000, '자식 시작')
  assert.match(readFileSync(st, 'utf8'), /LOCKED/)
  const held = () => { try { closeSync(openSync(lock, 'r+')); return false } catch { return true } }
  assert.ok(held(), '잠금 쥠')
  taskkill(ch.pid)
  await sleep(3000); assert.ok(held(), '상한 전 = 자식이 살아 있어 계속 쥠')
  await waitFor(() => !held(), 90000, '상한 뒤 묶음 종료 → 놓음')
})

test('부작용 뒤 중단 + 대기열에 같은 id → 둘 다 격리 · 다시 배포 안 함', async () => {
  const P = world(); const f = feature(P, 's1'); putReq(P, 's1', f)
  await killAt(P, 'web')
  putReq(P, 's1', f) // 누군가 같은 요청을 다시 넣음
  await run(P)
  assert.deepEqual(ls(P, 'queue'), []); assert.ok(!ls(P, 'done').includes('s1.json'))
  assert.match(status(P), /s1 · quarantine · .*대기열의 같은 id 사본도 격리/)
})
})
