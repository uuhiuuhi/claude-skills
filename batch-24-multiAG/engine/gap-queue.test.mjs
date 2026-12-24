// 2026-12-24 반영 줄(ops/gap-queue)과 진행 표시기(ops/watch-current.sh) 시험 — 사용자 결정 「지휘 창 칸 = 러너 진행 1줄 + 반영 줄 1줄」.
// 가짜 gap-apply 가 시나리오대로 유지보수 잠금·로그 줄·끝 줄을 만든다. 진짜 러너·상태 폴더·예약 작업은 만지지 않는다(전부 임시 폴더).
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'

const OPS = join(dirname(fileURLToPath(import.meta.url)), '..', 'ops')
const HAS_BASH = spawnSync('bash', ['-c', 'true']).status === 0
const SKIP = { skip: !HAS_BASH && 'bash 없음', concurrency: 6 }
const ROOT = mkdtempSync(join(tmpdir(), 'gap-queue-'))
after(() => rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 }))
const fwd = (p) => p.replace(/\\/g, '/')
const stamp = '2026-12-24 01:02:03 [gap-apply]'
const REQ = (n) => `1800000000-${n}`
const endLine = (req, code) => `${stamp} 분리 실행 본체 끝 req=${req} exit=${code}`

// 가짜 gap-apply — steps.json 의 n번째 단계대로: out/exit = 걸지 못하고 바로 끝 · lines/code = 본체가 남긴 줄과 끝 코드 · hold = 잠금을 쥔 채 남음 · dsh = 실행 스크립트를 남김
const FAKE = join(ROOT, 'fake-gap-apply.sh'), FAKE_JS = join(ROOT, 'fake-gap-apply.mjs')
writeFileSync(FAKE, `#!/usr/bin/env bash\nexport MSYS2_ARG_CONV_EXCL='*'\nexec node "${fwd(FAKE_JS)}" "$@"\n`)
writeFileSync(FAKE_JS, `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
const S = process.env.AUTO_BATCH_STATE_DIR, at = (f) => S + '/' + f
const n = existsSync(at('calls.log')) ? readFileSync(at('calls.log'), 'utf8').trim().split('\\n').length : 0
appendFileSync(at('calls.log'), JSON.stringify({ args: process.argv.slice(2), canon: process.env.ENGINE_CANONICAL ?? null }) + '\\n')
const step = JSON.parse(readFileSync(at('steps.json'), 'utf8'))[n] ?? { out: '시나리오에 없는 호출', exit: 9 }
const req = '1800000000-' + (n + 1), stamp = '${stamp}'
if (step.dsh) writeFileSync(at('gap-apply-detached-' + req + '.sh'), step.dsh)
if (step.hold) writeFileSync(at('gap-apply.lock'), process.env.TEST_PID + ' 2026-12-24 01:02:03 req=' + req + ' st=1\\n')
for (const l of step.lines ?? []) appendFileSync(at('gap-apply.log'), (l.startsWith('!') ? l.slice(1) : stamp + ' ' + l) + '\\n')
if (step.body) appendFileSync(at('gap-apply-detached.out'), step.body + '\\n')
if (step.code !== undefined) appendFileSync(at('gap-apply.log'), stamp + ' 분리 실행 본체 끝 req=' + req + ' exit=' + step.code + '\\n')
if (step.hangMs) await new Promise((r) => setTimeout(r, step.hangMs))
if (step.out !== undefined) { console.log(step.out); process.exit(step.exit) }
console.log("분리 실행 시작 — 예약 작업 'fake-gap-apply' (본체 pid 1 · 요청 " + req + ") · 진행 = x · 취소 = y")
`)

const BOUNDARY = ['예약 끔(확인) — 라운드 경계 또는 lock 부재 대기(최대 300분 · 5초 폴링 · 취소 = /x/gap-apply.cancel)', '라운드 경계 도달 — 러너 정지', '엔진 장부 커밋 1edbeef']
const ok = (sha) => ({ lines: [...BOUNDARY, `커밋 ${sha} (이전 00000000)`, '완료 — 재개'], code: 0 })
const SKIPPED = { lines: [BOUNDARY[0], '300분 경과 — 적용 생략(라운드가 더 길다 · 다시 걸 것)'], code: 1 }

let seq = 0
function setup(steps = [], extraEnv = {}) {
  const dir = join(ROOT, `s${++seq}`)
  mkdirSync(dir)
  const at = (f) => join(dir, f)
  writeFileSync(at('steps.json'), JSON.stringify(steps))
  writeFileSync(at('apply.sh'), 'true\n')
  const env = { ...process.env, AUTO_BATCH_STATE_DIR: fwd(dir), GAP_QUEUE_APPLY: fwd(FAKE), GAP_QUEUE_POLL_MS: '40', TEST_PID: String(process.pid), ENGINE_CANONICAL: 'C:/leaked', ...extraEnv }
  const start = (...args) => {
    const child = spawn(process.execPath, [join(OPS, 'gap-queue.mjs'), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d }); child.stderr.on('data', (d) => { out += d })
    return { child, done: new Promise((res) => child.on('close', (code) => res({ code, out }))) }
  }
  const t = {
    dir, at, start,
    q: (...args) => start(...args).done,
    add: (id, ...more) => t.q('add', '--id', id, '--script', at('apply.sh'), '--msg', `chore: ${id}`, ...more),
    items: () => JSON.parse(readFileSync(at('gap-queue.json'), 'utf8')).items,
    item: (id) => t.items().find((i) => i.id === id),
    write: (items) => writeFileSync(at('gap-queue.json'), JSON.stringify({ schema: 'gap-queue/1', items })),
    calls: () => existsSync(at('calls.log')) ? readFileSync(at('calls.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [],
    log: (...lines) => appendFileSync(at('gap-apply.log'), lines.map((l) => `${l}\n`).join('')),
    lock: (req, pid = process.pid) => writeFileSync(at('gap-apply.lock'), `${pid} 2026-12-24 01:02:03 req=${req} st=1\n`),
    finish: (req, step) => { t.log(...step.lines.map((l) => `${stamp} ${l}`)); rmSync(at('gap-apply.lock'), { force: true }); t.log(endLine(req, step.code)) },
    until: async (cond, what) => { for (let k = 0; k < 400; k++) { try { if (cond()) return } catch { /* 쓰는 중 */ } await new Promise((r) => setTimeout(r, 25)) } assert.fail(`기다리다 끝남: ${what}`) },
  }
  return t
}
const running = (t, id, more = {}) => ({ id, script: fwd(t.at('apply.sh')), msg: `chore: ${id}`, add: null, waitMin: 1440, engineCanonical: null, status: 'running', req: null, logFrom: 0, outFrom: 0, foreignReq: null, calledAt: Date.now(), ...more })
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid

describe('gap-queue 명령', SKIP, () => {
  it('add·list·remove·retry — 중복 id·없는 스크립트·틀린 인자 거부', async () => {
    const t = setup()
    assert.equal((await t.add('a')).code, 0)
    assert.equal((await t.add('b', '--add', 'docs tools/x', '--wait-min', '600')).code, 0)
    const dup = await t.add('a')
    assert.equal(dup.code, 2); assert.match(dup.out, /같은 id/)
    assert.equal((await t.q('add', '--id', 'c', '--script', t.at('none.sh'), '--msg', 'm')).code, 2)
    assert.equal((await t.add('한글')).code, 2)
    assert.equal((await t.add('d', '--wait-min', '0')).code, 2)
    assert.equal((await t.add('d', '--foreground', '1')).code, 2)
    assert.deepEqual(t.items().map((i) => [i.id, i.waitMin, i.add, i.status]), [['a', 1440, null, 'waiting'], ['b', 600, 'docs tools/x', 'waiting']])
    assert.equal(t.item('a').script, fwd(t.at('apply.sh')))
    assert.match((await t.q('list')).out, /1\. a \[waiting\] chore: a\n2\. b \[waiting\] chore: b/)
    assert.equal((await t.q('retry', '--id', 'a')).code, 2, 'waiting 은 retry 대상이 아니다')
    assert.equal((await t.q('remove', '--id', 'a')).code, 0)
    t.write([running(t, 'r'), { ...running(t, 'f'), status: 'failed', exit: 1 }, { ...running(t, 'in'), status: 'failed', exit: 3, commit: 'abc1234' }])
    const rm = await t.q('remove', '--id', 'r')
    assert.equal(rm.code, 2); assert.match(rm.out, /gap-apply\.cancel/)
    assert.equal((await t.q('retry', '--id', 'f')).code, 0); assert.equal(t.item('f').status, 'waiting')
    assert.equal((await t.q('retry', '--id', 'in')).code, 2, '커밋까지 된 항목은 다시 걸지 않는다')
    assert.equal((await t.q('remove', '--id', 'in')).code, 0)
  })

  it('동시에 add 해도 하나도 잃지 않는다', async () => {
    const t = setup(), ids = ['a', 'b', 'c', 'd', 'e']
    for (const r of await Promise.all(ids.map((i) => t.add(i)))) assert.equal(r.code, 0, r.out)
    assert.deepEqual(t.items().map((i) => i.id).sort(), ids)
  })

  it('껍데기(gap-queue.sh) — 러너 설정에서 상태 폴더를 읽고 상대 경로·「/」 로 시작하는 메시지를 그대로 저장한다', async () => {
    const t = setup(), runner = join(t.dir, 'runner')
    mkdirSync(join(runner, 'tools', 'auto'), { recursive: true })
    writeFileSync(join(runner, 'tools', 'auto', 'auto.config.json'), JSON.stringify({ project: 'fake', stateDir: fwd(t.dir) }))
    const env = { ...process.env, AUTO_RUNNER_DIR: fwd(runner) }
    delete env.AUTO_BATCH_STATE_DIR; delete env.AUTO_RUNNER_TASK
    const r = spawnSync('bash', [fwd(join(OPS, 'gap-queue.sh')), 'add', '--id', 'x', '--script', 'apply.sh', '--msg', '/bmad 한글 "따옴표" 메시지'], { cwd: t.dir, env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.equal(t.item('x').msg, '/bmad 한글 "따옴표" 메시지')
    assert.match(t.item('x').script, /^[A-Za-z]:\/.*\/apply\.sh$/)
  })
})

describe('gap-queue run — 끝난 요청 판정', SKIP, () => {
  it('두 건을 순서대로 · 인자를 그대로 넘김 · 요약 · exit 0', async () => {
    const t = setup([ok('aaaaaaa'), ok('bbbbbbb')])
    const msg = `it's "큰따옴표" * $HOME (괄호)`
    await t.q('add', '--id', 'a', '--script', t.at('apply.sh'), '--msg', msg, '--add', 'docs x/y', '--wait-min', '77', '--engine-canonical', t.dir)
    await t.add('b')
    const r = await t.q('run')
    assert.equal(r.code, 0, r.out)
    assert.deepEqual(t.items().map((i) => [i.id, i.status, i.commit]), [['a', 'done', 'aaaaaaa'], ['b', 'done', 'bbbbbbb']], '장부 커밋(1edbeef)이 아니라 반영 커밋')
    const s = fwd(t.at('apply.sh'))
    assert.deepEqual(t.calls(), [
      { args: ['--go', s, msg, '--wait-min', '77', '--add', 'docs x/y'], canon: fwd(t.dir) },
      { args: ['--go', s, 'chore: b', '--wait-min', '1440'], canon: null },
    ])
    assert.match(r.out, /반영 줄 끝 — 2건[\s\S]*a — 커밋 aaaaaaa[\s\S]*b — 커밋 bbbbbbb/)
    assert.equal(existsSync(t.at('gap-queue.run.lock')), false)
  })

  it('변경 0 = done(변경 없음)', async () => {
    const t = setup([{ lines: [...BOUNDARY, '변경 0 — 커밋 없음'], code: 0 }])
    await t.add('a')
    assert.equal((await t.q('run')).code, 0)
    assert.deepEqual([t.item('a').status, t.item('a').commit, t.item('a').note], ['done', null, '변경 없음'])
  })

  it('적용 생략 → 자동으로 다시 걸어 성공 · 횟수 기록', async () => {
    const t = setup([SKIPPED, SKIPPED, ok('ccccccc')])
    await t.add('a')
    const r = await t.q('run')
    assert.equal(r.code, 0, r.out)
    assert.equal(t.calls().length, 3)
    assert.deepEqual([t.item('a').status, t.item('a').retries, t.item('a').commit], ['done', 2, 'ccccccc'])
  })

  it('--batch-edge 는 항목에 저장되고 다시 걸 때도 넘어간다 · 안 준 항목과 칸이 없는 옛 줄 파일은 종전 인자 그대로', async () => {
    const t = setup([SKIPPED, ok('aaaaaaa'), ok('bbbbbbb'), ok('ccccccc')])
    await t.add('a', '--batch-edge', '--add', 'docs'); await t.add('b')
    assert.equal((await t.q('add', '--id', 'x', '--script', t.at('apply.sh'), '--msg', '--batch-edge', '문구')).code, 2, '값 자리의 글자는 스위치가 아니다')
    assert.equal(t.item('a').batchEdge, true)
    assert.deepEqual(Object.keys(t.item('b')), ['id', 'script', 'msg', 'add', 'waitMin', 'engineCanonical', 'status', 'addedAt'])
    t.write([...t.items(), { ...running(t, 'c'), status: 'waiting' }])
    assert.equal((await t.q('run')).code, 0)
    const s = fwd(t.at('apply.sh')), a = ['--go', s, 'chore: a', '--wait-min', '1440', '--add', 'docs', '--batch-edge']
    assert.deepEqual(t.calls().map((c) => c.args), [a, a, ...['b', 'c'].map((i) => ['--go', s, `chore: ${i}`, '--wait-min', '1440'])])
  })

  it('적용 실패 → 뒤 항목은 걸지 않고 exit 1 · 다시 run 해도 넘어가지 않는다 · remove 뒤에는 이어 간다', async () => {
    const t = setup([{ lines: [...BOUNDARY, '!검사 실패 화면 줄', '적용 스크립트 실패 exit=1 — 되돌림', '되돌림 확인 — HEAD 00000000'], code: 1 }, ok('ddddddd')])
    await t.add('a'); await t.add('b')
    const r = await t.q('run')
    assert.equal(r.code, 1); assert.match(r.out, /⚠ a — 적용 실패[\s\S]*검사 실패 화면 줄[\s\S]*적용 스크립트 실패/)
    assert.doesNotMatch(r.out, /엔진 장부 커밋/, '끝 4줄만')
    assert.deepEqual(t.items().map((i) => i.status), ['failed', 'waiting'])
    assert.equal((await t.q('run')).code, 1)
    assert.equal(t.calls().length, 1)
    await t.q('remove', '--id', 'a')
    assert.equal((await t.q('run')).code, 0)
    assert.equal(t.item('b').commit, 'ddddddd')
  })

  it('exit 3 → 🔴 사람 확인 · 자동으로 다시 걸지 않는다', async () => {
    const t = setup([{ lines: [...BOUNDARY, '🔴 되돌림을 확인하지 못함'], code: 3 }])
    await t.add('a'); await t.add('b')
    const r = await t.q('run')
    assert.equal(r.code, 3); assert.match(r.out, /🔴 사람 확인 필요/)
    assert.equal((await t.q('run')).code, 3)
    assert.equal(t.calls().length, 1)
  })

  it('취소 → failed(취소됨)로 두고 멈춘다', async () => {
    const t = setup([{ lines: [BOUNDARY[0], '취소 — 아무것도 하지 않음'], code: 0 }])
    await t.add('a'); await t.add('b')
    const r = await t.q('run')
    assert.equal(r.code, 1); assert.equal(t.calls().length, 1)
    assert.deepEqual([t.item('a').status, t.item('a').note], ['failed', '취소됨'])
  })

  it('끝 코드 0 인데 결과 줄이 없으면 사람 확인', async () => {
    const t = setup([{ lines: BOUNDARY, code: 0 }])
    await t.add('a')
    assert.equal((await t.q('run')).code, 3)
    assert.equal(t.item('a').status, 'failed')
  })

  it('다른 gap-apply 가 잡고 있으면 기다렸다 다시(화면 출력 · 본체 출력 파일 둘 다)', async () => {
    const t = setup([
      { out: '다른 gap-apply 가 이미 대기 중입니다(x: 1) — 아무것도 하지 않음', exit: 2 },
      { out: '다른 분리 실행 요청이 띄우는 중입니다(x) — 아무것도 하지 않음', exit: 2 },
      { out: `분리 실행 본체가 이미 끝남(exit=2) — x 마지막 줄 참고\n${endLine(REQ(3), 2)}`, exit: 2, body: '다른 gap-apply(또는 되살리는 중인 감시자)가 잠금을 쥐고 있습니다(x)', code: 2 },
      ok('eeeeeee'),
    ])
    await t.add('a')
    const r = await t.q('run')
    assert.equal(r.code, 0, r.out)
    assert.equal(t.calls().length, 4); assert.equal(t.item('a').commit, 'eeeeeee')
  })

  it('기다리는 동안 목록에 이유가 보이고 걸리면 지워진다', async () => {
    const busy = { out: '다른 gap-apply 가 이미 대기 중입니다(x: 1) — 아무것도 하지 않음', exit: 2 }
    const t = setup(Array(200).fill(busy)); await t.add('a')
    const r = await t.q('run', '--max-min', '0.02')
    assert.equal(r.code, 0); assert.match(r.out, /시한 끝[\s\S]*a \[waiting\] chore: a · 다른 gap-apply 를 기다리는 중/)
    const u = setup([busy, { hold: true }]); await u.add('a')
    const run = u.start('run')
    await u.until(() => u.item('a').req, '요청 번호')
    assert.equal(u.item('a').note, null)
    u.finish(REQ(2), ok('abababa')); assert.equal((await run.done).code, 0)
  })

  it('부르자마자 끝난 요청은 출력에 찍힌 이 요청의 번호로만 이어 받는다(앞 요청의 끝 줄이 같이 보여도) · 없으면 사람 확인', async () => {
    const out = '분리 실행 본체가 이미 끝남(exit=0) — x 마지막 줄 참고'
    const t = setup([{ ...ok('1231231'), out: `${out}\n${endLine('old-1', 0)}\n${endLine(REQ(1), 0)}`, exit: 0 }]); await t.add('a')
    t.finish('old-1', ok('0000001'))
    assert.equal((await t.q('run')).code, 0); assert.equal(t.item('a').commit, '1231231')
    const u = setup([{ ...ok('1231231'), out, exit: 0 }]); await u.add('a')
    assert.equal((await u.q('run')).code, 3); assert.deepEqual([u.item('a').status, u.item('a').req], ['failed', null])
  })

  it('부르다 시한 초과로 끊기면 보이는 요청을 채택하지 않고 사람 확인', async () => {
    const t = setup([{ hold: true, hangMs: 8000 }], { GAP_QUEUE_LAUNCH_MS: '4000' }); await t.add('a')
    const r = await t.q('run')
    assert.equal(r.code, 3); assert.match(r.out, /시한 초과로 끊음/)
    assert.deepEqual([t.calls().length, t.item('a').req, t.item('a').status], [1, null, 'failed'])
  })

  it('적용 스크립트가 줄바꿈 없이 끝나 도구 줄이 뒤에 붙어도 읽는다', async () => {
    const t = setup([{ lines: [...BOUNDARY, `!prepared${stamp} 커밋 5656565 (이전 00000000)`, '완료 — 재개'], code: 0 }]); await t.add('a')
    assert.equal((await t.q('run')).code, 0)
    assert.equal(t.item('a').commit, '5656565')
  })

  it('run 이 집기 전에 remove 하고 같은 id 로 다시 넣으면 새 내용으로 부른다', async () => {
    const t = setup([ok('6767676')]); await t.add('a')
    writeFileSync(t.at('gap-queue.lock'), 'test')   // 줄 잠금을 쥔 동안 내용을 바꾼다
    const run = t.start('run')
    await t.until(() => existsSync(t.at('gap-queue.run.lock')), 'run 잠금')
    const { status, ...fresh } = running(t, 'a')
    t.write([{ ...fresh, msg: '새 메시지', add: 'docs', status: 'waiting' }]); rmSync(t.at('gap-queue.lock'))
    assert.equal((await run.done).code, 0)
    assert.deepEqual(t.calls().map((c) => c.args), [['--go', fwd(t.at('apply.sh')), '새 메시지', '--wait-min', '1440', '--add', 'docs']])
  })

  it('적용 스크립트가 찍은 비슷한 글에 속지 않는다', async () => {
    const t = setup([{ lines: [...BOUNDARY, '!커밋 dddd111 (이전 0)', '!  [gap-apply] 커밋 dddd222 (이전 0)', `![gap-apply] 분리 실행 본체 끝 req=${REQ(1)} exit=1`, '변경 0 — 커밋 없음'], code: 0 }]); await t.add('a')
    assert.equal((await t.q('run')).code, 0)
    assert.deepEqual([t.item('a').status, t.item('a').commit], ['done', null])
    const fake = [...BOUNDARY, '!검사 화면: 300분 경과 — 적용 생략', `!${stamp} 300분 경과 — 적용 생략(적용 스크립트가 찍음)`, '적용 스크립트 실패 exit=1 — 되돌림']
    const u = setup([{ lines: fake, code: 1 }]); await u.add('a')
    assert.equal((await u.q('run')).code, 1, '러너 폴더를 만진 뒤면 적용 생략으로 보지 않는다')
    assert.equal(u.calls().length, 1)
  })

  it('그 밖의 exit 2 → failed · exit 1 / 본체가 떴는지 모르면 사람 확인', async () => {
    const t = setup([{ out: '적용 스크립트 없음: x', exit: 2 }]); await t.add('a')
    const r = await t.q('run')
    assert.equal(r.code, 1); assert.match(r.out, /적용 스크립트 없음/); assert.equal(t.item('a').status, 'failed')
    const u = setup([{ out: '🔴 분리 실행을 확인하지 못함(90초 안에 …)', exit: 2 }]); await u.add('a')
    assert.equal((await u.q('run')).code, 3)
  })

  it('앞에 섞인 다른 요청의 커밋을 이 요청의 결과로 세지 않는다', async () => {
    const t = setup([{ ...SKIPPED, lines: ['커밋 9999999 (이전 00000000)', `!${endLine('other-1', 0)}`, ...SKIPPED.lines] }, ok('fffffff')])
    await t.add('a')
    assert.equal((await t.q('run')).code, 0)
    assert.equal(t.item('a').commit, 'fffffff')
  })
})

describe('gap-queue run — 도는 중·다시 띄움·사라짐', SKIP, () => {
  it('도는 중 add 를 집어 가고 · 둘째 run 은 거부하고 · 도는 항목은 못 뺀다', async () => {
    const t = setup([{ hold: true }, ok('2222222')])
    await t.add('a')
    const run = t.start('run')
    await t.until(() => t.item('a').req, 'a 의 요청 번호')
    const second = await t.q('run')
    assert.equal(second.code, 2); assert.match(second.out, /이미 돌고/)
    assert.match((await t.add('b')).out, /도는 run 이/)
    assert.equal((await t.q('remove', '--id', 'a')).code, 2)
    assert.equal(t.calls().length, 1)
    t.finish(REQ(1), ok('1111111'))
    const r = await run.done
    assert.equal(r.code, 0, r.out)
    assert.deepEqual(t.items().map((i) => i.commit), ['1111111', '2222222'])
  })

  it('REQ 저장 뒤 run 이 죽음 → 다시 run 은 새로 걸지 않고 이어서 기다린다', async () => {
    const t = setup([{ hold: true }])
    await t.add('a')
    const first = t.start('run')
    await t.until(() => t.item('a').req, '요청 번호')
    first.child.kill('SIGKILL'); await first.done
    const again = t.start('run')
    await t.until(() => readFileSync(t.at('gap-queue.run.lock'), 'utf8').startsWith(`${again.child.pid} `), '둘째 run 의 잠금')
    t.finish(REQ(1), ok('3333333'))
    assert.equal((await again.done).code, 0)
    assert.equal(t.calls().length, 1); assert.equal(t.item('a').commit, '3333333')
  })

  it('REQ 저장 전에 죽음 → 부른 흔적(잠금 · 끝 줄 · 실행 스크립트 · 띄우기 잠금)이 하나라도 있으면 사람 확인', async () => {
    const traces = [
      (t) => t.lock(REQ(7)),
      (t) => t.finish(REQ(7), ok('4444444')),
      (t) => writeFileSync(t.at(`gap-apply-detached-${REQ(7)}.sh`), '#'),
      (t) => writeFileSync(t.at('gap-apply.launch'), '1'),
    ]
    await Promise.all(traces.map(async (leave, k) => {
      const t = setup([ok('6666666')]); t.write([running(t, 'a')]); leave(t)
      assert.equal((await t.q('run')).code, 3, `흔적 ${k}`)
      assert.deepEqual([t.calls().length, t.item('a').status, t.item('a').commit], [0, 'failed', null])
    }))
  })

  it('REQ 저장 전에 죽음 → 흔적이 없으면(부르기 전부터 있던 요청·실행 스크립트는 흔적이 아님) 다시 건다', async () => {
    const t = setup([ok('6666666')])
    t.finish('old-1', ok('0000001'))
    const f = t.at('gap-apply-detached-old-1.sh'), old = new Date(Date.now() - 60_000)
    writeFileSync(f, '#'); utimesSync(f, old, old)
    t.write([running(t, 'a', { foreignReq: 'old-1' })])
    assert.equal((await t.q('run')).code, 0)
    assert.deepEqual([t.calls().length, t.item('a').commit], [1, '6666666'])
  })

  it('부르기 직전에 다른 run 이 이어받았으면 부르지 않고 exit 2', async () => {
    const t = setup([ok('6666666')]); await t.add('a')
    writeFileSync(t.at('gap-queue.lock'), 'test')   // 줄 잠금을 쥐어 run 을 심박 뒤·부르기 전에 세운다
    const run = t.start('run')
    await t.until(() => readFileSync(t.at('gap-queue.run.lock'), 'utf8').startsWith(`${run.child.pid} `), 'run 잠금')
    await new Promise((r) => setTimeout(r, 200))
    writeFileSync(t.at('gap-queue.run.lock'), `${process.pid} 1`)
    rmSync(t.at('gap-queue.lock'))
    const r = await run.done
    assert.equal(r.code, 2); assert.match(r.out, /이어받음/)
    assert.equal(t.calls().length, 0)
    assert.equal(readFileSync(t.at('gap-queue.run.lock'), 'utf8'), `${process.pid} 1`, '남의 잠금은 지우지 않는다')
  })

  it('잠금의 pid 를 다른 프로그램이 이어받음(시작 시각 다름 · 로그 15분 조용) → 죽은 것 · 시작 시각이 같으면 산 것', async () => {
    const start = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${process.pid}).StartTime.ToUniversalTime().ToString('yyyyMMddHHmmssfff')`], { encoding: 'utf8' }).stdout.trim()
    assert.match(start, /^\d{17}$/)
    const make = (st, ageMin) => {
      const t = setup([ok('6666666')]); t.write([running(t, 'a', { req: REQ(9) })]); t.log(`${stamp} ${BOUNDARY[0]}`)
      writeFileSync(t.at('gap-apply.lock'), `${process.pid} 2026-12-24 01:02:03 req=${REQ(9)} st=${st}\n`)
      const old = new Date(Date.now() - ageMin * 60_000); utimesSync(t.at('gap-apply.log'), old, old)
      return t
    }
    const reused = make('20200101000000000', 16), alive = make(start, 16), recent = make('20200101000000000', 14)
    const [a, b, c] = await Promise.all([reused.q('run'), alive.q('run', '--max-min', '0.05'), recent.q('run', '--max-min', '0.02')])
    assert.equal(a.code, 0, a.out); assert.equal(reused.calls().length, 1)
    for (const [r, t] of [[b, alive], [c, recent]]) { assert.match(r.out, /시한 끝/); assert.equal(t.calls().length, 0) }
  })

  // 우리 잠금(run · 줄 파일 · .reclaim) — ageMin = 마지막 심박이 몇 분 전인가
  const put = (t, name, text, ageMin = 0) => { const d = new Date(Date.now() - ageMin * 60_000); writeFileSync(t.at(name), text); utimesSync(t.at(name), d, d) }
  const RUN = 'gap-queue.run.lock', LONG_AGO = 1_000_000_000_000
  const alive = () => `${process.pid} ${Date.now()}`

  it('산 pid 의 run 잠금은 심박이 낡아도 뺏지 않고 지우지 않는다(번호를 이어받은 것인지는 심박이 낡았을 때만 본다)', async () => {
    for (const [text, age] of [[alive(), 11], [`${process.pid} ${LONG_AGO}`, 0], ['못 읽는 내용', 11], ['', 0]]) {
      const t = setup([ok('6666666')]); await t.add('a'); put(t, RUN, text, age)
      const r = await t.q('run')
      assert.equal(r.code, 2, `${text} · ${age}분`); assert.match(r.out, /이미 돌고/)
      assert.equal(readFileSync(t.at(RUN), 'utf8'), text); assert.equal(t.calls().length, 0)
    }
  })

  it('죽은 pid 는 바로 · 잠금보다 나중에 뜬 pid 와 빈 잠금은 낡았으면 이어받는다', async () => {
    for (const [text, age] of [[`${deadPid()} ${Date.now()}`, 0], [`${process.pid} ${LONG_AGO}`, 11], ['', 1]]) {
      const t = setup([ok('6666666')]); await t.add('a'); put(t, RUN, text, age)
      const r = await t.q('run')
      assert.equal(r.code, 0, `${text} · ${age}분 — ${r.out}`); assert.equal(t.item('a').commit, '6666666')
    }
  })

  it('회수하다 죽은 .reclaim 은 회수하고 · 산 쪽이 쥔 .reclaim 은 낡아도 그대로 둔다', async () => {
    const t = setup([ok('6666666')]); await t.add('a')
    const dead = `${deadPid()} ${Date.now()}`
    for (const n of [RUN, 'gap-queue.lock']) { put(t, n, dead); put(t, `${n}.reclaim`, n === RUN ? dead : '', 1) }
    const r = await t.q('run')
    assert.equal(r.code, 0, r.out); assert.equal(t.item('a').commit, '6666666')
    const u = setup([ok('6666666')]), mine = alive(); await u.add('a')
    put(u, RUN, dead); put(u, `${RUN}.reclaim`, mine, 2)
    assert.equal((await u.q('run')).code, 2)
    assert.deepEqual([readFileSync(u.at(RUN), 'utf8'), readFileSync(u.at(`${RUN}.reclaim`), 'utf8')], [dead, mine])
  })

  it('줄 파일 잠금도 산 주인이 쥐고 있으면 낡아도 기다린다', async () => {
    const t = setup(); await t.add('a')
    const mine = alive(); put(t, 'gap-queue.lock', mine, 5)
    const list = t.start('list')
    await new Promise((r) => setTimeout(r, 3000))
    assert.equal(readFileSync(t.at('gap-queue.lock'), 'utf8'), mine)
    rmSync(t.at('gap-queue.lock'))
    assert.equal((await list.done).code, 0)
  })

  it('경계 대기 중 사라짐 → 다시 건다(PC 가 꺼져 주인 죽은 잠금이 남은 경우도)', async () => {
    const t = setup([{ lines: [BOUNDARY[0]] }, ok('8888888')]); await t.add('a')
    writeFileSync(t.at('gap-apply.disabled.json'), '{"phase":"waiting"}')
    assert.equal((await t.q('run')).code, 0)
    assert.deepEqual([t.calls().length, t.item('a').retries, t.item('a').commit], [2, 1, '8888888'])
    const u = setup([ok('8888888')])
    u.write([running(u, 'a', { req: REQ(1) })]); u.lock(REQ(1), deadPid())
    assert.equal((await u.q('run')).code, 0); assert.equal(u.calls().length, 1)
  })

  it('러너 폴더를 만지던 중 사라짐(표식 applying · 경계 도달 · lock 없음) → 사람 확인', async () => {
    const mark = setup([{ lines: [BOUNDARY[0]] }]); await mark.add('a')
    writeFileSync(mark.at('gap-apply.disabled.json'), '{"phase":"applying"}')
    const hit = setup([{ lines: BOUNDARY }]); await hit.add('a')
    const free = setup([{ lines: [BOUNDARY[0], 'lock 없음(러너 종료) — 바로 진행'] }]); await free.add('a')
    for (const t of [mark, hit, free]) {
      const r = await t.q('run')
      assert.equal(r.code, 3, r.out); assert.equal(t.calls().length, 1); assert.equal(t.item('a').status, 'failed')
    }
  })

  it('커밋 뒤 사라짐 → 표식과 상관없이 사람 확인(커밋 기록 · 예약 확인 안내 · retry 거부 · remove 로 진행)', async () => {
    await Promise.all([null, '{"phase":"waiting"}', '{"phase":"applying"}', '{깨짐'].map(async (mark) => {
      const t = setup([{ lines: [...BOUNDARY, '커밋 abcabca (이전 00000000)'] }, ok('6666666')]); await t.add('a'); await t.add('b')
      if (mark) writeFileSync(t.at('gap-apply.disabled.json'), mark)
      for (const r of [await t.q('run'), await t.q('run')]) { assert.equal(r.code, 3, r.out); assert.match(r.out, /러너 예약이 켜졌는지·런타임 핀을 확인한 뒤 remove/) }
      assert.deepEqual([t.item('a').status, t.item('a').commit, t.calls().length], ['failed', 'abcabca', 1])
      assert.equal((await t.q('retry', '--id', 'a')).code, 2)
      await t.q('remove', '--id', 'a')
      assert.equal((await t.q('run')).code, 0); assert.equal(t.item('b').commit, '6666666')
    }))
  })

  it('커밋 뒤 사라지고 그 뒤 다른 요청이 끝나도 → 커밋을 기록하고 retry 거부', async () => {
    const t = setup()
    t.write([running(t, 'a', { req: REQ(1) })])
    writeFileSync(t.at('gap-apply.log'), [...BOUNDARY, '커밋 abcabca (이전 00000000)', `분리 실행 본체 끝 req=${REQ(9)} exit=0`].map((l) => `2026-12-24 11:00:00 [gap-apply] ${l}\n`).join(''))
    assert.equal((await t.q('run')).code, 3)
    assert.equal(t.item('a').commit, 'abcabca'); assert.equal((await t.q('retry', '--id', 'a')).code, 2)
  })

  it('러너가 바로 다시 뜨지 않았으면 끝 줄에 알린다', async () => {
    const t = setup([{ lines: [...BOUNDARY, '커밋 abcabca (이전 00000000)', '재기동 1회 — lock 없음(할 일이 없거나 기동 실패 · 일지 확인)'], code: 0 }]); await t.add('a')
    const r = await t.q('run'); assert.equal(r.code, 0); assert.match(r.out, /커밋 abcabca · ⚠ 러너가 바로 다시 뜨지 않음/)
  })

  it('시한 끝 → 목록을 찍고 exit 0 · 항목은 running 그대로', async () => {
    const t = setup([{ hold: true }]); await t.add('a')
    const r = await t.q('run', '--max-min', '0.02')
    assert.equal(r.code, 0); assert.match(r.out, /시한 끝[\s\S]*1\. a \[running\]/)
    assert.equal(t.item('a').status, 'running')
  })
})

describe('watch-current — 슬롯 번호·종류·멈춤', SKIP, () => {
  const ROUND = '- 실행 대상 배치: 7건'
  /** logMin·fileMin = 일지·러너 폴더 파일을 고친 지 몇 분 됐나 · inside = 상태 폴더가 러너 폴더 안 · later = 10초 뒤 일지에 붙일 줄 · WATCH_MAX_MIN=0 이라 한 번 보고 끝난다. */
  function watch(lines, { key = '', logMin = 0, fileMin = 0, lock = false, inside = false, later = '' } = {}) {
    const root = join(ROOT, `w${++seq}`), runner = join(root, 'runner'), dir = inside ? join(runner, 'state') : root, slots = join(dir, 'slots.log')
    mkdirSync(join(runner, 'tools', 'auto'), { recursive: true }); mkdirSync(dir, { recursive: true })
    writeFileSync(join(runner, 'tools', 'auto', 'auto.config.json'), JSON.stringify({ project: 'fake', stateDir: fwd(dir) }))
    writeFileSync(slots, lines.join('\n') + '\n')
    if (inside) writeFileSync(join(dir, 'gap-apply.log'), '대기 10분째\n')
    if (later) setTimeout(() => appendFileSync(slots, `${later}\n`), 10_000)
    if (lock) writeFileSync(join(dir, 'runner.lock'), JSON.stringify(lock === true ? {} : { pid: lock }))
    for (const [f, min] of [[slots, logMin], [join(runner, 'tools', 'auto', 'auto.config.json'), fileMin]]) { const d = new Date(Date.now() - min * 60_000); utimesSync(f, d, d) }
    const e = { ...process.env, AUTO_RUNNER_DIR: fwd(runner), MODEL_VERSIONS_JSON: fwd(join(dir, 'none.json')), WATCH_MAX_MIN: '0' }
    delete e.AUTO_BATCH_STATE_DIR
    return new Promise((res) => {
      const c = spawn('bash', [fwd(join(OPS, 'watch-current.sh')), key], { env: e, stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''; c.stdout.on('data', (d) => { out += d }); c.stderr.on('data', (d) => { out += d })
      c.on('close', (code) => res({ code, out }))
    })
  }
  const pos = async (lines) => { const { out } = await watch(lines); const m = /^KEY=[^|]*\|([^|]*)\|[^|(]*\(([^)]*)\)/m.exec(out); assert.ok(m, out); return `${m[1]} ${m[2]}` }

  it('자유 라벨 머리줄 4종의 번호와 종류', async () => {
    const heads = [['==== 회수 1-274 ====', '회수'], ['==== 마감 재검수 1-272 ====', '마감 재검수'], ['==== 신규 4 — 2-7 공고 상세와 첨부 확인 ====', '신규'], ['==== B1 12-6 회수 ====', '회수']]
    const got = await Promise.all(heads.map((_, k) => pos(['==== 회수 9-9 ====', ROUND, ...heads.slice(0, k + 1).flatMap(([h]) => ['', h, '작업 중'])])))
    assert.deepEqual(got, heads.map(([, kind], k) => `${k + 1}/7 ${kind}`))
  })
  it('슬롯 끝 줄은 세지 않고 · 종류 없는 라벨은 ?', async () => {
    assert.equal(await pos([ROUND, '==== 신규 2-7 ====', '==== 야간 배치 종료 — OK 회수 3 ====']), '1/7 신규')
    assert.equal(await pos([ROUND, '==== 신규 2-7 ====', '==== FABLE-1: 12-8 ====']), '2/7 ?')
  })
  it('새 라운드에서 번호가 다시 1부터', async () => {
    assert.equal(await pos([ROUND, '==== 신규 2-7 ====', '==== 회수 2-8 ====', '- 실행 대상 배치: 3건', '==== 신규 2-9 ====']), '1/3 신규')
  })
  it('라운드 시작 줄이 4000줄보다 앞이어도 센다', async () => {
    assert.equal(await pos([ROUND, '==== 회수 2-7 ====', ...Array(5000).fill('긴 일지'), '==== 신규 2-8 ====']), '2/7 신규')
  })
  it('병렬 시도가 순차로 바뀌며 두 번 찍힌 같은 배치는 한 번만 센다', async () => {
    assert.equal(await pos([ROUND, '==== 신규 2-7 (병렬 3폭 시도) ====', '- 폴백', '==== 신규 2-7 ====', '==== 회수 2-8 ====']), '2/7 회수')
  })
  it('병렬로 완주한 뒤 같은 라벨의 다음 배치는 따로 센다', async () => {
    assert.equal(await pos([ROUND, '==== 신규 2-7 (병렬 3폭 시도) ====', '- 완주: 신규 2-7 (병렬)', '==== 신규 2-7 ====']), '2/7 신규')
  })
  it('정체 = 일지와 러너 폴더 파일의 실제 나이 · 작동중일 때만', async () => {
    const lines = [ROUND, '==== 신규 2-7 ====']
    const key = /^KEY=(.*)$/m.exec((await watch(lines, { lock: true })).out)[1]
    const see = async (o) => { const r = await watch(lines, { key, lock: true, ...o }); assert.equal(r.code, 0); return r.out }
    // 파일은 오래 그대로여도 러너 아래 프로그램이 일하면 멈춤이 아니다(b) · 떠 있기만 하면 멈춤이다(q) · 확인하는 15초 사이 일지가 다시 움직이면 멈춤이 아니다(moved)
    const kid = (code) => spawn(process.execPath, ['-e', `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(code)}], { stdio: 'ignore' }); setTimeout(() => process.exit(), 60000)`], { stdio: 'ignore' })
    const busy = kid('const t = Date.now(); while (Date.now() - t < 60000);'), quiet = kid('setTimeout(() => {}, 60000)'), old = { logMin: 50, fileMin: 60 }
    const kids = Promise.all([see({ ...old, lock: busy.pid }), see({ ...old, lock: quiet.pid }), see({ ...old, lock: quiet.pid, later: '다시 움직임' })])
      .finally(() => { for (const c of [busy, quiet]) spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F']) })
    const [[b, q, moved], inside, red, warn, worker, fresh, idle] = await Promise.all([kids,
      see({ logMin: 50, fileMin: 60, inside: true }),
      see({ logMin: 50, fileMin: 60 }), see({ logMin: 50, fileMin: 25 }), see({ logMin: 50, fileMin: 10 }), see({ logMin: 1, fileMin: 60 }),
      see({ logMin: 300, fileMin: 300, lock: false, key: key.replace('작동중', '쉬는중') }),
    ])
    assert.ok(red.startsWith(`KEY=${key}\n🔴 `), red); assert.match(red, /50분째/); assert.doesNotMatch(red, /⚠|변화 없음/)
    assert.match(inside, /🔴/, '러너 폴더 안의 상태 폴더 로그는 살아 있다는 증거가 아니다')
    assert.match(warn, /^⚠[^\n]*25분째[^\n]*\nKEY=[^\n]*\n[^\n]*변화 없음/)
    assert.match(q, /🔴/)
    for (const out of [b, moved, worker, fresh, idle]) { assert.doesNotMatch(out, /⚠|🔴/); assert.match(out, /변화 없음/) }
  })
})
