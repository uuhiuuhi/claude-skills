// 2026-12-24 반영(gap-apply)이 기다리면 배치 하나가 끝난 자리(마지막 배치 뒤 포함)에서 러너를 끝낸다 — 판정 함수 + 실제 run-night.mjs(엔진은 스텁).
// 표식·잠금의 주인은 이 시험 프로세스다(진짜 gap-apply 무접촉).
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gapApplyWaiting, procStartCommand } from './runner-rules.mjs'
import { cleanRoots, stubRunner } from './fixtures/stub-runner.mjs'

const START = '20261224010203456', NOW = Date.parse('2026-12-24T03:00:00Z')
const mark = (o = {}) => JSON.stringify({ winpid: 4242, start: START, orig: 'True', phase: 'waiting', at: '2026-12-24T10:00:00+0900', deadline: '2026-12-24T16:00:00+0900', ...o })
const lock = (pid = 4242, st = START) => `${pid} 2026-12-24 10:00:00 req=1-2 st=${st}\n`

describe('[gapYield] 반영 대기 판정', () => {
  const judge = (o = {}) => gapApplyWaiting({ markText: mark(), lockText: lock(), ownerAlive: () => true, now: NOW, ...o })
  it('waiting · 시한 전 · 잠금 주인 같음 · 주인 생존이면 참(대기 시작 시각을 돌려준다) — restoring 칸이 없는 옛 표식도 같다', () => {
    assert.deepEqual(judge(), { since: '2026-12-24T10:00:00+0900' })
  })
  it('하나라도 아니거나 모르는 모양이면 거짓 — 비싼 주인 조회도 하지 않는다', () => {
    let asked = 0
    const ownerAlive = () => { asked++; return true }
    const bad = {
      '취소 파일': { cancelled: true }, '예약 되살리는 중': { markText: mark({ restoring: true }) },
      '원래 꺼짐': { markText: mark({ orig: 'False' }) }, '원래 상태 모름': { markText: mark({ orig: undefined }) },
      applying: { markText: mark({ phase: 'applying' }) }, hold: { markText: mark({ phase: 'hold' }) }, human: { markText: mark({ phase: 'human' }) },
      '시한 지남': { now: Date.parse('2026-12-24T07:00:01Z') }, '시한 없음': { markText: mark({ deadline: '' }) },
      '잠금 없음': { lockText: undefined }, '빈 잠금': { lockText: '' }, '잠금 주인 다름': { lockText: lock(4243) }, '잠금 시작 시각 다름': { lockText: lock(4242, '20261224010203457') }, '옛 잠금(st 없음)': { lockText: '4242 2026-12-24 10:00:00' },
      '깨진 json': { markText: '{"winpid":4242,' }, '표식 없음': { markText: undefined }, 'null': { markText: 'null' }, '배열': { markText: '[]' }, '시작 시각 없음': { markText: mark({ start: '' }) }, 'pid 모양 다름': { markText: mark({ winpid: '4242; x' }) },
    }
    for (const [why, o] of Object.entries(bad)) assert.equal(judge({ ownerAlive, ...o }), null, why)
    assert.equal(asked, 0)
  })
  it('주인이 죽었거나 조회가 실패하면 거짓', () => {
    assert.equal(judge({ ownerAlive: () => false }), null)
    assert.equal(judge({ ownerAlive: () => { throw new Error('x') } }), null)
    assert.equal(gapApplyWaiting(), null)
  })
})

describe('[gapYield] 틈을 내준 뒤 — 반영 도구·감시자가 같은 트리에서 엇갈리지 않는다', () => {
  const src = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
  it('gap-apply: lock 부재로 잡은 뒤의 안정 대기는 applying 표식보다 먼저다(여기서 죽어도 waiting 이라 감시자가 되살린다)', () => {
    const s = src('../ops/gap-apply.sh')
    assert.equal(s.split('sleep 8').length, 2)
    assert.ok(s.indexOf('sleep 8') < s.indexOf('\nwrite_mark applying'))
    assert.match(s.slice(s.indexOf('sleep 8'), s.indexOf('\nwrite_mark applying')), /-f "\$CANCEL"/, '그 사이 들어온 취소도 본다')
  })
  it('감시자: 예약이 꺼져 있으면 반복 정지 수리·편성 제외·하향 동기 수리로 가지 않는다', () => {
    const s = src('./watchdog.mjs'), at = (v) => s.indexOf(`verdict = '${v}'`)
    assert.match(s, /!lock && taskState === 'Disabled'\) verdict = 'task-off'/)
    for (const v of ['repeat', 'repeat-after-fix', 'downsync']) assert.ok(at('task-off') < at(v), v)
    assert.ok(!s.includes("verdict === 'task-off'"), '행동 없음 갈래로 간다')
  })
})

// 엔진 스텁 — 부를 때마다 스토리를 적고, at 번째(기본 1) 부름에 표식을 만든다(cancel = 취소 파일도). 평소엔 그 스토리를 done 으로 커밋(실작업).
const ENGINE_STUB = `
import { appendFileSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
const S = process.env.E2E_STATE, o = JSON.parse(process.env.E2E_OPT), art = join('_bmad-output', 'implementation-artifacts')
const story = process.argv[process.argv.indexOf('--stories') + 1], calls = join(S, 'calls.log'), first = !existsSync(calls)
appendFileSync(calls, story + '\\n')
const nth = readFileSync(calls, 'utf8').split('\\n').filter(Boolean).length
if (nth === (o.at ?? 1) && o.mark) { writeFileSync(join(S, 'gap-apply.lock'), o.mark.lock); writeFileSync(join(S, 'gap-apply.disabled.json'), o.mark.text); if (o.cancel) writeFileSync(join(S, 'gap-apply.cancel'), '') }
if (o.idle) process.exit(0)
const code = first ? (o.code ?? 0) : 0
if (code) { mkdirSync(join(art, 'auto-pipeline-logs'), { recursive: true }); writeFileSync(join(art, 'auto-pipeline-logs', 'exit-info.json'), JSON.stringify({ code, kind: code === 5 ? 'limit' : 'qa', story, at: new Date().toISOString() })) }
if (code !== 5 || o.partial) {
  if (code) appendFileSync(join(art, story + '.md'), '\\n- 진행 기록\\n')
  else { const p = join(art, 'sprint-status.yaml'); writeFileSync(p, readFileSync(p, 'utf8').replace('  ' + story + ': ready-for-dev', '  ' + story + ': done')) }
  spawnSync('git', ['add', '-A']); spawnSync('git', ['commit', '-qm', 'work ' + story])
}
process.exit(code)
`

describe('[gapYield] run-night — 배치가 끝난 자리에서 틈을 내준다', { timeout: 900_000, skip: process.platform !== 'win32' && '주인 확인이 PowerShell 이라 Windows 에서만' }, () => {
  after(cleanRoots)
  const [A, B, C] = ['2-1-a', '2-2-b', '2-3-c'], ALL = [A, B, C]
  let myStart
  /** 지금 기다리는 gap-apply 의 표식·잠금(주인 = 이 시험 프로세스) */
  const waiting = (o = {}) => {
    myStart ??= spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', procStartCommand(process.pid)], { encoding: 'utf8' }).stdout.trim()
    assert.match(myStart, /^\d{17}$/)
    const m = { winpid: process.pid, start: myStart, deadline: new Date(Date.now() + 3_600_000).toISOString(), ...o }
    return { text: mark(m), lock: lock(process.pid, m.start) }
  }
  const run = (opt = {}, { config = {}, before = false, manual = false, keys = ALL } = {}) => {
    const fx = stubRunner({
      engineStub: ENGINE_STUB, config, stories: Object.fromEntries(keys.map((k) => [k, `# Story ${k}\n\nStatus: ready-for-dev\n\n## Tasks / Subtasks\n\n- [ ] T1\n\n## Dev Notes\n`])),
      queue: manual ? { planned: 'manual', defaults: { commit: false, push: false }, batches: keys.map((k) => ({ label: k, stories: [k], stages: ['dev'] })) } : null,
    })
    if (before) { writeFileSync(join(fx.state, 'gap-apply.disabled.json'), opt.mark.text); writeFileSync(join(fx.state, 'gap-apply.lock'), opt.mark.lock) }
    return fx.run(opt)
  }
  const YIELD = /반영\(gap-apply\)이 \S+ 부터 라운드 경계를 기다린다 — 남은 배치 [12]건은 돌리지 않고 러너를 끝내 lock 을 놓는다/
  const YIELD_END = /반영\(gap-apply\)이 \S+ 부터 라운드 경계를 기다린다 — 다음 라운드를 편성하지 않고 러너를 끝내 lock 을 놓는다/
  const ROUND_END = '남은 일이 있는지 다시 편성한다' // ops/lib.sh ROUND_DONE_MARK
  /** 돌던 배치까지만 → 틈 → 다음 편성 없이 정상 종료(lock 부재) · 원장에는 실제로 돈 것만 */
  const yielded = (r, { status = 0, calls = [A], planned = calls, why = YIELD } = {}) => {
    assert.match(r.out, why, r.tail)
    assert.match(r.report, why, '요약 파일에도 남는다')
    assert.equal(r.status, status, r.tail)
    assert.deepEqual([r.calls, r.planned, r.plans], [calls, planned, 1], r.tail)
    assert.ok(!r.locked, 'lock 이 남았다')
    assert.match(r.out, /==== 야간 배치 종료 — /)
    for (const s of [ROUND_END, '공회전', '자정 경과']) assert.ok(!r.out.includes(s) && !r.notices.includes(s), s)
  }

  it('1건째 뒤에 표식 → 2·3건째는 안 돌고 다음 편성 없이 끝난다 · 안 돈 2건만 환불', () => {
    const r = run({ mark: waiting() })
    yielded(r)
    assert.match(r.out, /원장 환불: .* 2건을 하루 상한 기록에서 제외\(3 → 1\)/)
    assert.match(r.notices, /반영에 틈 내줌 — 완주 1배치[\s\S]*남은 2배치는 다음 편성으로/)
  })
  it('첫 배치 전에 이미 기다리고 있어도 1건은 돈다', () => yielded(run({ mark: waiting() }, { before: true })))
  it('실작업이 하나도 없으면 내주지 않는다 — 뒤 배치까지 다 돌고 공회전 경보가 그대로 나온다', () => {
    const r = run({ mark: waiting(), idle: true })
    assert.deepEqual([r.status, r.calls, r.plans, r.locked], [0, ALL, 1, false], r.tail)
    assert.ok(!r.out.includes('반영(gap-apply)이') && r.out.includes('공회전 종료') && r.notices.includes('공회전 종료'), r.tail)
  })
  it('첫 배치가 한도(exit 5) 무작업이면 돌 수 있는 뒤 배치 1건까지 돌고 내준다 · 한도 배치와 안 돈 배치만 환불', () => {
    const r = run({ mark: waiting(), code: 5 })
    yielded(r, { status: 5, calls: [A, B], planned: [B] })
    assert.equal(r.windows[0].total ?? 0, 0)
  })
  it('첫 배치가 일부 작업을 남기고 한도로 끝나도 다른 프로바이더일 수 있는 뒤 배치 1건은 돌고 내준다', () =>
    yielded(run({ mark: waiting(), code: 5, partial: true }), { status: 5, calls: [A, B] }))
  it('배치 1건짜리 라운드에서 기다리기 시작해도 편성은 1번뿐이고 lock 이 풀린다 · 환불할 것 없음', () => {
    const r = run({ mark: waiting() }, { keys: [A] })
    yielded(r, { why: YIELD_END })
    assert.ok(!r.out.includes('원장 환불'))
  })
  it('마지막 배치 도중 기다리기 시작해도 같다', () => yielded(run({ mark: waiting(), at: 3 }), { calls: ALL, why: YIELD_END }))
  it('배치 1건이 스토리 단위 STOP(exit 1)으로 끝나 이어 돌 라운드도 같다 · 종료 코드는 실제 결과 그대로', () => yielded(run({ mark: waiting(), code: 1 }, { keys: [A] }), { status: 1, why: YIELD_END }))
  it('원래 끝날 라운드(공회전·한도 STOP)는 기다리는 반영이 있어도 문구와 종료 코드가 그대로다', () => {
    for (const [why, opt, status] of [['공회전', { idle: true }, 0], ['한도', { code: 5 }, 5]]) {
      const r = run({ mark: waiting(), ...opt }, { keys: [A] })
      assert.deepEqual([r.status, r.calls, r.plans, r.locked], [status, [A], 1, false], `${why}: ${r.tail}`)
      assert.ok(!r.out.includes('반영(gap-apply)이') && !r.out.includes(ROUND_END), why)
      assert.equal(r.out.includes('공회전 종료'), why === '공회전', why)
    }
  })
  it('표식이 없으면 · gapYield:false 면 · 주인의 시작 시각이 다르면(pid 재사용) · 취소했으면 · 예약을 되살리는 중이면 · 원래 꺼져 있었으면 한 라운드에 3건 다 돌고 다시 편성한다', () => {
    const cases = {
      '표식 없음': [], '끔': [{ mark: waiting() }, { config: { gapYield: false } }], '주인 다름': [{ mark: waiting({ start: '20200101000000000' }) }],
      '취소': [{ mark: waiting(), cancel: true }], '되살리는 중': [{ mark: waiting({ restoring: true }) }], '원래 꺼짐': [{ mark: waiting({ orig: 'False' }) }],
    }
    for (const [why, args] of Object.entries(cases)) {
      const r = run(...args)
      assert.ok(r.out.includes(ROUND_END), `${why}: ${r.tail}`)
      assert.equal(r.heads(r.out.slice(0, r.out.indexOf(ROUND_END))), 3, `${why}: ${r.tail}`)
      assert.ok(!r.out.includes('반영(gap-apply)이') && !r.out.includes('원장 환불'), why)
      assert.deepEqual([r.calls, r.planned], [ALL, ALL], why)
    }
  })
  it('사람이 쓴 수동 큐는 끊지 않는다(한 번만 소비되므로 남은 배치를 잃는다) — 다 돈 뒤 다음 편성 전에 내준다', () => {
    const r = run({ mark: waiting() }, { manual: true })
    assert.deepEqual([r.calls, r.plans, r.locked], [ALL, 0, false], r.tail)
    assert.match(r.out, YIELD_END)
    assert.ok(!r.out.includes('남은 배치') && !r.out.includes(ROUND_END), r.tail)
  })
  for (const [code, o] of [[1, { status: 1 }], [8, {}]]) {
    it(`첫 배치가 exit ${code} 로 끝나도 같은 판정 · 종료 코드는 실제 결과 그대로 · 차단기는 돈 배치만 센다`, () => {
      const r = run({ mark: waiting(), code })
      yielded(r, o)
      assert.equal(r.windows[0].total ?? 0, code === 1 ? 1 : 0)
    })
  }
})
