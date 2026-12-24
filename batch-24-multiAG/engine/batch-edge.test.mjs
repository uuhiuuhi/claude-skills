// 2026-12-24 gap-apply --batch-edge — 옛 엔진 러너에 첫 틈을 만든다: 배치 하나가 끝나고 순차 1스토리 배치가 막 시작한 순간에 그 배치를 되물린다.
// ① 판단·보상(가짜 프로세스 조회) ② 실제 옛 엔진 세 판 + 실제 gap-apply.sh(예약작업은 가짜 · 러너·상태 폴더는 전부 임시).
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FRESH_S, alive as leftAlive, refund, start, tick } from '../ops/batch-edge.mjs'
import { cleanRoots, stubRunner } from './fixtures/stub-runner.mjs'

const HERE = dirname(fileURLToPath(import.meta.url)), OPS = join(HERE, '..', 'ops')
const MARK = '남은 일이 있는지 다시 편성한다'   // ops/lib.sh ROUND_DONE_MARK
const ROOT = mkdtempSync(join(tmpdir(), 'batch-edge-'))
after(() => { rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 }); cleanRoots() })
const fwd = (p) => p.replace(/\\/g, '/')
const json = (p) => JSON.parse(readFileSync(p, 'utf8'))
const T0 = Date.parse('2026-12-24T03:00:00.000Z'), stamp = (ms) => new Date(ms).toISOString().replace(/\D/g, '')
const D = '2026-12-24', MINE = '4242 2026-12-24 12:00:00 st=1'
process.env.EDGE_LOCKLINE = MINE

// ── 가짜 러너: 프로세스 표(procs) · 상태 폴더 · 시계 ───────────────────────────────────────
let seq = 0
function sim({ batches = [['A', ['2-1-a']], ['B', ['2-2-b']], ['C', ['2-3-c']]], plan = {}, runCmd = 'node tools\\auto\\run-night.mjs --auto-plan', runner = 'C:\\x\\runner' } = {}) {
  const state = join(ROOT, `s${++seq}`); mkdirSync(state)
  const at = (f) => join(state, f), keys = batches.flatMap((b) => b[1])
  const s = { days: { [D]: { planned: [...keys], stops: 0 } }, consumed: {}, windows: { w: { stops: 0 } }, replans: {}, ...plan }
  const t = {
    state, at, now: T0, kills: [], answer: null, lists: 0, pid: 100, worked: false,
    procs: [{ pid: 100, ppid: 1, start: stamp(T0 - 3_600_000), cmd: runCmd }],
    plan: () => json(at('auto-plan-state.json')), setPlan: (v) => writeFileSync(at('auto-plan-state.json'), typeof v === 'string' ? v : JSON.stringify(v)),
    hits: () => (existsSync(at('gap-apply.batch-edge.hit.json')) ? json(at('gap-apply.batch-edge.hit.json')) : []),
    log: (...l) => appendFileSync(at('slots.log'), l.map((x) => `${x}\n`).join('')),
    lock: (o = {}) => writeFileSync(at('runner.lock'), JSON.stringify({ pid: 100, token: 'T', hb: String(t.now), ...o })),
    /** 배치 자식 하나 띄우기(ageMs 전에 시작) */
    child: (story, { ageMs = 1000, stages = 'dev', dir = runner, flags = '--commit --branch auto/x' } = {}) => { const p = { pid: ++t.pid, ppid: 100, start: stamp(t.now - ageMs), cmd: `"node" ${dir}\\tools\\auto\\runtime\\auto-story-pipeline.mjs --stories ${story} --stages ${stages} ${flags}` }; t.procs.push(p); return p },
    end: (...ps) => { t.procs = t.procs.filter((p) => !ps.includes(p)) },
    ps: (_, args, token) => {
      if (args.includes('-Check')) { t.checked = args.join(' '); return t.check ?? '' }
      const kill = args.indexOf('-Kill')
      if (kill < 0) { t.lists++; return [...t.procs.map((p) => `row ${p.pid} ${p.ppid} ${p.start} node.exe ${Buffer.from(p.cmd).toString('base64')}`), 'end', ''].join('\r\n') }
      assert.equal(token, 'T'); assert.deepEqual(t.hits().map((h) => h.phase).at(-1), 'asking', '끝내기 전에 의도가 남아 있다')
      const p = t.procs.find((x) => x.pid === args[kill + 1] && x.start === args[args.indexOf('-Start') + 1])
      const said = t.answer ?? (p ? 'killed' : 'gone')
      if (said !== 'killed') { if (t.lost) t.end(p); return (t.tree ? `tree ${t.tree}\r\n` : '') + (said && `${said}\r\n`) }
      t.end(p); t.kills.push(p.pid)
      return (t.tree ? `tree ${t.tree}\r\n` : '') + `killed ${p.pid} node.exe\r\nkilled 999 claude.exe\r\n` + (t.partial ? '' : `left ${t.left ?? ''}\r\n`)
    },
    start: () => start({ state, ps: t.ps }).join('\n'),
    tick: () => { t.now += 5000; return tick({ state, runner, ps: t.ps, clock: () => t.now, busy: () => t.worked }).join('\n') },
    alive: () => {
      try { const out = leftAlive({ state, ps: t.ps }); return [process.exitCode ?? 0, out.join('')] }
      finally { process.exitCode = 0 }
    },
    refund: (o = {}) => { rmSync(at('runner.lock'), { force: true }); return refund({ state, ...o }).join('\n') },
  }
  t.setPlan(s); t.lock(); writeFileSync(at('gap-apply.lock'), `${MINE}\n`); t.log('이전 기록')
  const q = at('auto-queue-2026-12-24-1100.json'), old = new Date(T0 - 1_800_000)
  writeFileSync(q, JSON.stringify({ batches: batches.map(([label, stories, stages = ['dev']]) => ({ label, stories, stages })) })); utimesSync(q, old, old)
  return t
}
/** 첫 배치가 도는 중에 대기 시작 → 첫 배치 끝 → 둘째 배치 시작 */
function edge(t, more) { const a = t.child('2-1-a'); t.start(); assert.equal(t.tick(), ''); t.end(a); t.log('- 완주: A', '', '==== B ===='); return t.child('2-2-b', more) }
/** 둘째 배치 B 를 되물린 뒤의 원장 — run-night 이 75 를 차단기에 적었다 */
function hitB(o, more) { const t = sim(o); edge(t, more); t.tick(); assert.equal(t.kills.length, 1); const s = t.plan(); s.windows.w = { stops: 1, total: 1, sigs: { '75|B': 1 } }; t.setPlan(s); return t }

describe('[batchEdge] 되물릴지 판단', () => {
  it('첫 배치가 끝나고 둘째가 막 시작하면 둘째만 끝낸다 · 명령줄은 로그에 없다 · 대기 1회에 한 번뿐이고 그 뒤로는 조회하지 않는다', () => {
    const t = sim(), b = edge(t), out = t.tick()
    assert.deepEqual(t.kills, [b.pid]); assert.deepEqual(t.hits().map((h) => [h.phase, h.story, h.pid]), [['killed', '2-2-b', b.pid]])
    assert.match(out, /「B」 의 2-2-b 를 되물림\(pid \d+ · 자손 999 claude\.exe\)/); assert.doesNotMatch(out, /--stories|auto-story-pipeline|⚠/)
    const n = t.lists; t.log('==== C ===='); t.child('2-3-c')
    assert.equal(t.tick(), ''); assert.equal(t.lists, n); assert.equal(t.kills.length, 1)
  })
  it('머리줄이 늘지 않으면 조회도 하지 않는다 · 작업자 출력에 섞인 머리줄로는 죽이지 않는다', () => {
    const t = sim(); t.child('2-1-a'); t.start(); const n = t.lists
    t.log('작업 중'); t.tick(); assert.equal(t.lists, n)
    t.log('==== B ===='); assert.equal(t.tick(), ''); assert.equal(t.lists, n + 1)
    t.tick(); assert.equal(t.lists, n + 1, '한 번 보고 가짜로 정리'); assert.deepEqual(t.kills, [])
  })
  it('자식만 바뀌고 머리줄이 없으면 죽이지 않는다 · 머리줄이 먼저 보이고 자식이 늦게 뜨면 기다렸다 되물린다', () => {
    const t = sim(), a = t.child('2-1-a'); t.start(); t.end(a); t.child('2-2-b'); assert.equal(t.tick(), ''); assert.deepEqual(t.kills, [])
    const u = sim(), a2 = u.child('2-1-a'); u.start(); u.end(a2); u.log('==== B ===='); assert.equal(u.tick(), ''); const b = u.child('2-2-b'); u.tick(); assert.deepEqual(u.kills, [b.pid])
  })
  it('대기 시작 때 자식이 없었거나 라운드가 바뀌었으면 첫 배치는 두고 다음 경계에서 되물린다', () => {
    for (const round of [false, true]) {
      const t = sim(); let a
      if (round) { a = t.child('2-3-c'); t.start(); t.end(a); t.log(`──── 라운드 1 완주 — ${MARK}(연속 실행) ────`) } else t.start()
      t.log('==== A ===='); a = t.child('2-1-a')
      assert.equal(t.tick(), ''); assert.deepEqual(t.kills, [], String(round))
      t.end(a); t.log('==== B ===='); const b = t.child('2-2-b'); t.tick()
      assert.deepEqual(t.kills, [b.pid], String(round))
    }
  })
  it('45초를 넘겼거나(종료 직전 확인 포함) 이미 일을 시작했으면 버리고 다음 경계에서 되물린다', () => {
    assert.equal(FRESH_S, 45)
    const cases = [['늦게 봄', (t) => edge(t, { ageMs: 41_000 }), /늦게 봄/], ['종료 직전에 넘음', (t) => { t.answer = 'stop age'; return edge(t) }, /늦게 봄/], ['일함', (t) => { t.worked = true; return edge(t) }, /이미 일을 시작/]]
    for (const [why, go, re] of cases) {
      const t = sim(), b = go(t)
      assert.match(t.tick(), re, why); assert.equal(t.tick(), ''); assert.deepEqual([t.kills, t.hits()], [[], []], why)
      Object.assign(t, { worked: false, answer: null }); t.end(b); t.log('==== C ===='); const c = t.child('2-3-c'); t.tick(); assert.deepEqual(t.kills, [c.pid], why)
    }
  })
  it('병렬 · 여러 스토리 배치는 되물리지 않는다(이유 한 번) · 직전 배치가 병렬이었어도 다음이 순차 1건이면 되물린다', () => {
    const P = [['A', ['2-1-a']], ['P', ['2-2-b', '2-3-c']], ['Z', ['2-5-e']]], detached = { flags: '--commit' }
    const t = sim({ batches: P }), a = t.child('2-1-a'); t.start(); t.end(a); t.log('==== P (병렬 2폭 시도) ====')
    const b = t.child('2-2-b', detached), c = t.child('2-3-c', detached)
    assert.match(t.tick(), /순차로 도는 1스토리 배치가 아님/); assert.equal(t.tick(), ''); assert.deepEqual(t.kills, [])
    t.end(b, c); t.log('==== Z ===='); const z = t.child('2-5-e'); t.tick(); assert.deepEqual(t.kills, [z.pid])
    for (const [batches, head, kids] of [
      [P, 'P', [['2-2-b,2-3-c', {}]]],                                    // 순차로 도는 2스토리
      [P, 'P', [['2-2-b', {}]]],                                          // 2스토리 배치의 한 자식
      [[['A', ['2-1-a']], ['B', ['2-2-b']]], 'B (병렬 2폭 시도)', [['2-2-b', {}]]],
      [[['A', ['2-1-a']], ['B', ['2-2-b']]], 'B', [['2-2-b', detached]]],  // 떼어 낸 워크트리 모양
      [[['A', ['2-1-a']], ['B', ['2-2-b']]], 'B', [['2-2-b', {}], ['2-3-c', {}]]],
    ]) {
      const u = sim({ batches }), a2 = u.child('2-1-a'); u.start(); u.end(a2); u.log(`==== ${head} ====`); for (const [s, o] of kids) u.child(s, o)
      assert.match(u.tick(), /1스토리 배치가 아님/, head); assert.deepEqual(u.kills, [])
    }
  })
  it('수동 큐 라운드 · 자동 편성 아님 · 다른 폴더 · 편성에 없는 라벨 · 원장 못 읽음 → 되물리지 않고 이유를 한 번만', () => {
    const cases = {
      '수동 큐': [{ plan: { consumed: { h: new Date(T0 - 60_000).toISOString() } } }, /수동 큐/], '시각 모름': [{ plan: { consumed: { h: true } } }, /수동 큐/],
      '수동 실행': [{ runCmd: 'node tools\\auto\\run-night.mjs' }, /자동 편성 실행이 아님/], '다른 폴더': [{ dir: 'C:\\x\\runner-2' }, /이 러너 폴더/],
      '라벨 다름': [{ batches: [['A', ['2-1-a']], ['Z', ['2-2-b']], ['Y', ['2-3-c']]] }, /편성에서 찾지 못함/], '원장 깨짐': [{ broken: true }, /수동 큐/],
      '원장 모양': [{ plan: { windows: { w: { total: 'x' } } } }, /모양이 다름/],
    }
    for (const [why, [o, re]] of Object.entries(cases)) {
      const t = sim(o); if (o.broken) t.setPlan('{깨짐')
      const b = edge(t, o.dir ? { dir: o.dir } : {})
      assert.match(t.tick(), re, why)
      t.end(b); t.log('==== C ===='); t.child('2-3-c', o.dir ? { dir: o.dir } : {})
      assert.equal(t.tick(), '', `${why} — 이유는 한 번만`); assert.deepEqual(t.kills, [], why)
    }
    const t = sim({ plan: { consumed: { h: new Date(T0 - 7_200_000).toISOString() } } }), b = edge(t); t.tick(); assert.deepEqual(t.kills, [b.pid], '앞서 소비한 수동 큐는 상관없다')
  })
  it('lock 의 주인·토큰이 바뀌었거나 run-night 이 아니면 되물리지 않는다', () => {
    for (const change of [(t) => { t.procs[0].start = stamp(T0) }, (t) => { t.procs[0].cmd = 'node other.mjs' }, (t) => t.lock({ token: 'U' })]) {
      const t = sim(); edge(t); change(t); assert.match(t.tick(), /대기 시작 때의 러너가 아님/); assert.deepEqual(t.kills, [])
    }
  })
  it('취소·잠금 잃음이면 하지 않고 · 깃 명령·민감 파일 단계면 미뤘다가 풀리면 되물린다 · 시한이 지나면 버린다', () => {
    const c = sim(); edge(c); c.answer = 'stop cancel'; assert.equal(c.tick(), ''); assert.deepEqual([c.kills, c.hits()], [[], []])
    for (const [a, re] of [['stop lock', /주인이 내가 아님/], ['stop runner', /러너 잠금이 바뀜/], ['fail', /끝내지 못함/]]) { const l = sim(); edge(l); l.answer = a; assert.match(l.tick(), re); l.answer = null; assert.equal(l.tick(), ''); assert.deepEqual([l.kills, l.hits()], [[], []]) }
    for (const busy of ['busy git', 'busy hold']) {
      const t = sim(), b = edge(t); t.answer = busy
      assert.match(t.tick(), /미룸/); assert.equal(t.tick(), ''); assert.deepEqual(t.hits(), []); t.answer = null; t.tick(); assert.deepEqual(t.kills, [b.pid], busy)
      const late = sim(); edge(late); late.answer = busy; late.tick(); late.now += FRESH_S * 1000; assert.match(late.tick(), /늦게 봄/); assert.deepEqual(late.kills, [])
    }
  })
  it('자손은 pid와 시작 시각을 함께 저장하고 재조회한다', () => {
    const t = sim(); t.left = `999:${stamp(T0)}`; edge(t); assert.match(t.tick(), /⚠ .*남은 프로세스를 다시 확인한다/)
    assert.deepEqual(t.hits()[0].left, [{ pid: 999, start: stamp(T0) }])
    t.check = `left ${t.left}\r\n`; assert.equal(t.alive()[0], 3)
    t.check = 'left \r\n'; assert.deepEqual(t.alive(), [0, ''])
  })
  it('left 줄 없음은 불명 — alive 실패 · 다음 요청에서도 기록 보존', () => {
    const t = sim(); t.partial = true; edge(t); t.tick()
    assert.equal(t.alive()[0], 3); assert.equal(t.hits()[0].left, null)
    rmSync(t.at('runner.lock')); t.start(); assert.equal(t.hits()[0].left, null)
    assert.equal(t.alive()[0], 3)
  })
  it('답이 끊겨도 끝내기 직전에 본 자손을 기억해 다시 찾는다 — 중간 부모가 죽은 손자를 놓치지 않는다', () => {
    for (const cut of ['partial', 'lost']) {
      const t = sim(), kin = `102:${stamp(T0)},999:${stamp(T0)}`; t.tree = kin; t[cut] = true; if (cut === 'lost') t.answer = ''
      edge(t); assert.match(t.tick(), /남은 프로세스를 다시 확인한다/); assert.equal(t.hits()[0].left, null)
      t.check = `left 999:${stamp(T0)}\r\n`; assert.equal(t.alive()[0], 3, cut); assert.ok(t.checked.endsWith(`-LeftIds ${kin}`), t.checked)
    }
  })
  it('사람이 남은 것을 치운 뒤의 재요청은 start 가 다시 조회해 풀고 되물릴 수 있다 — 못 풀면 종전대로 막는다', () => {
    for (const [check, kills] of [['left \r\n', 2], [`left 999:${stamp(T0)}\r\n`, 1]]) {
      const t = sim(); t.left = `999:${stamp(T0)}`; edge(t); t.tick(); assert.equal(t.kills.length, 1)
      t.left = ''; t.check = check; rmSync(t.at('runner.lock')); t.start(); t.lock(); t.procs.length = 1
      const a = t.child('2-1-a'); t.start(); t.end(a); t.log('==== C ===='); t.child('2-3-c'); t.tick()
      assert.equal(t.kills.length, kills, check); assert.equal(process.exitCode ?? 0, 0)
    }
  })
  it('답 없음에도 같은 러너 밑에서 같은 자식이 계속 돌면 기록을 지우고 대기', () => {
    const t = sim(); edge(t); t.answer = ''
    t.tick(); assert.deepEqual(t.hits(), []); assert.equal(t.tick(), ''); assert.deepEqual(t.kills, [])
  })
  it('앞 판의 asking + 빈 배열은 확인된 결과가 아니다', () => {
    const t = sim()
    writeFileSync(t.at('gap-apply.batch-edge.hit.json'), JSON.stringify([{ phase: 'asking', pid: 102, start: stamp(T0), left: [] }]))
    assert.equal(t.alive()[0], 3); t.start(); assert.equal(t.hits().length, 1)
  })
  it('답 없음은 러너 정지 및 자식·자손 없음이 확인돼야 풀린다', () => {
    const t = sim(); edge(t); t.answer = ''; t.lost = true; t.tick()
    t.check = 'running\r\n'; assert.equal(t.alive()[0], 3)
    t.check = 'left \r\n'; assert.deepEqual(t.alive(), [0, ''])
    assert.deepEqual(t.hits()[0].left, []); assert.equal(t.hits()[0].phase, 'asking')
  })
})

it('[batchEdge] batch-edge.ps1 은 ASCII 만 — PowerShell 5.1 이 BOM 없는 한글 주석을 잘못 읽어 스크립트가 깨진다', () => {
  assert.ok(readFileSync(join(OPS, 'batch-edge.ps1')).every((b) => b < 128))
})

describe('[batchEdge] 되물린 스토리 보상', () => {
  it('편성 1회 · 그 창에서 늘어난 75 서명만큼의 total·stops · replan 1 만 되돌리고 나머지는 그대로', () => {
    const old = { stops: 2, total: 2, sigs: { '75|B': 2 } }
    const t = sim({ plan: { replans: { '2-2-b': 1, '2-1-a': 1 }, keep: { x: 1 }, windows: { old, w: { stops: 1, total: 2, sigs: { '1|A': 1, '75|B': 1 } } } } }); edge(t, { stages: 'replan,dev' }); t.tick()
    const s = t.plan(); s.windows.w = { stops: 2, total: 3, sigs: { '1|A': 1, '75|B': 2 } }; s.replans['2-2-b'] = 2; s.days[D].planned.push('2-1-a'); t.setPlan(s)
    assert.match(t.refund(), /보상 — 편성 기록 1 · 차단기 1 · 재계획 1/)
    const r = t.plan()
    assert.deepEqual(r.days[D].planned, ['2-1-a', '2-3-c', '2-1-a']); assert.deepEqual(r.windows, { old, w: { stops: 1, total: 2, sigs: { '1|A': 1, '75|B': 1 } } })
    assert.deepEqual([r.replans, r.keep], [{ '2-2-b': 1, '2-1-a': 1 }, { x: 1 }])
    assert.equal(t.refund(), '', '두 번 되돌리지 않는다'); assert.deepEqual(t.plan(), r)
  })
  it('run-night 이 이미 환불했거나 replan 을 세지 않았으면 더 빼지 않는다', () => {
    const t = sim({ plan: { replans: { '2-2-b': 1 }, days: { [D]: { planned: ['2-2-b', '2-1-a', '2-2-b'] } } } }); edge(t, { stages: 'replan,dev' }); t.tick()
    const s = t.plan(); s.days[D].planned = ['2-1-a', '2-2-b']; t.setPlan(s)
    assert.match(t.refund(), /편성 기록 0 · 차단기 0 · 재계획 0/); assert.deepEqual(t.plan(), s)
  })
  it('답을 받지 못했으면 환불하지 않는다(그 사이 자식이 저절로 끝났어도)', () => {
    const t = sim(); edge(t); t.answer = ''; t.lost = true; assert.match(t.tick(), /⚠ .*답을 받지 못함.*남은 프로세스를 다시 확인한다/)
    t.check = 'left \r\n'; assert.deepEqual(t.alive(), [0, '']); assert.equal(t.tick(), ''); const s = t.plan()
    assert.equal(t.refund(), '⚠ 되물렸는지 확인 못 함(2-2-b) — 원장 안 고침'); assert.deepEqual([t.plan(), t.hits(), t.refund()], [s, [], ''])
  })
  it('환불 중에 끊긴 기록을 다시 만나면 고치지 않는다', () => {
    // 원장을 바꾼 뒤 기록을 지우기 전에 끊긴 꼴 — 편성이 2회 남아 있어 값 비교만으로는 한 번 더 빼게 되는 경우
    const t = hitB(), s = t.plan(); s.days[D].planned.push('2-2-b', '2-2-b'); t.setPlan(s); let mid
    assert.match(t.refund({ read: (p) => { mid = readFileSync(t.at('gap-apply.batch-edge.hit.json')); return readFileSync(p, 'utf8') } }), /편성 기록 1/)
    writeFileSync(t.at('gap-apply.batch-edge.hit.json'), mid); assert.deepEqual(t.hits().map((h) => h.phase), ['refunding']); const after1 = t.plan()
    assert.equal(t.refund(), '⚠ 되물린 스토리의 원장을 고치다 끊긴 기록(2-2-b) — 원장 안 고침'); assert.deepEqual([t.plan(), t.hits()], [after1, []])
  })
  it('읽고 쓰는 사이 원장이 바뀌면 새 내용으로 한 번 더 하고 · 또 바뀌면 고치지 않는다 · 그 사이 러너가 떠도', () => {
    const racing = (times, act) => {
      const t = hitB(); let n = 0
      const read = (p) => { if (n++ % 2 === 1 && n / 2 <= times) act(t, n); return readFileSync(p, 'utf8') }   // 홀수 번째 = 쓰기 직전 다시 읽기
      return [t, t.refund({ read })]
    }
    const touch = (t, n) => { const s = t.plan(); s.touched = n; t.setPlan(s) }
    const [once, a] = racing(1, touch); assert.match(a, /편성 기록 1 · 차단기 1/); assert.deepEqual([once.plan().touched, once.plan().days[D].planned], [2, ['2-1-a', '2-3-c']])
    const [twice, b] = racing(2, touch); assert.match(b, /^⚠ .*고치지 않았다/); assert.deepEqual([twice.plan().touched, twice.plan().days[D].planned.length], [4, 3])
    const [ran, c] = racing(1, (t) => t.lock()); assert.match(c, /^⚠ .*고치지 않았다/); assert.equal(ran.plan().days[D].planned.length, 3)
  })
  it('깨졌거나 모양이 다르면 아무것도 고치지 않고 ⚠ 한 줄 · 되물린 것이 없으면 원장을 건드리지 않는다', () => {
    for (const bad of ['{깨짐', '[]', '{"days":{}}', JSON.stringify({ days: { [D]: { planned: ['2-2-b'] } }, windows: { w: { sigs: { '75|B': 'x' } } } })]) {
      const t = hitB(); t.setPlan(bad)
      assert.match(t.refund(), /^⚠ .*고치지 않았다/); assert.equal(readFileSync(t.at('auto-plan-state.json'), 'utf8'), bad)
    }
    const t = sim(); t.child('2-1-a'); t.start(); t.setPlan('{깨짐'); assert.equal(t.refund(), '')
  })
  it('러너가 아직 돌거나 잠금이 내 것이 아니면 미루고, 다음 요청의 start 가 이어받아 멈춘 뒤에 정리한다', () => {
    const t = hitB(), s = t.plan()
    assert.match(refund({ state: t.state }).join(''), /^⚠ .*미룸/); assert.match(t.start(), /미룸/); assert.deepEqual([t.plan(), t.hits().length], [s, 1])
    writeFileSync(t.at('gap-apply.lock'), '남의 잠금'); assert.match(t.refund(), /미룸/); writeFileSync(t.at('gap-apply.lock'), MINE)
    assert.match(t.start(), /보상 — 편성 기록 1 · 차단기 1/); assert.deepEqual([t.plan().days[D].planned, t.hits()], [['2-1-a', '2-3-c'], []])
  })
  it('정리되지 않은 기록이 있는 스토리는 다시 되물리지 않는다', () => {
    const t = hitB(); t.procs.length = 1; const a = t.child('2-1-a'); t.start(); t.end(a); t.log('==== B ===='); t.child('2-2-b')
    assert.match(t.tick(), /지난 되물림 기록/); assert.equal(t.kills.length, 1)
  })
})

it('[batchEdge] gap-apply 인자 — 메시지 자리의 --batch-edge 는 메시지다 · 메시지 뒤나 --hold 뒤에서만 스위치', { skip: spawnSync('bash', ['-c', 'true']).status !== 0 && 'bash 없음' }, () => {
  const src = readFileSync(join(OPS, 'gap-apply.sh'), 'utf8').replace(/\r\n/g, '\n'), from = src.indexOf('\nHOLD=0;'), body = src.slice(from, src.indexOf('\ndone\n', from) + 6)
  const parse = (...a) => spawnSync('bash', ['-c', `${body}\necho "$BATCH_EDGE|$APPLY|$MSG|$ADD"`, 'x', ...a], { encoding: 'utf8' }).stdout.trim()
  const ADD = '_bmad-output tools/auto'
  assert.equal(parse('a.sh', '--batch-edge'), `0|a.sh|--batch-edge|${ADD}`)
  assert.equal(parse('a.sh', '문구', '--wait-min', '9', '--batch-edge'), `1|a.sh|문구|${ADD}`)
  assert.equal(parse('a.sh', '문구', '--add', '--batch-edge'), `0|a.sh|문구|${ADD} --batch-edge`)
  assert.equal(parse('--hold', '--batch-edge'), `1|||${ADD}`)
})

// ── 실제 옛 엔진 + 실제 gap-apply.sh ─────────────────────────────────────────────────
const OLD = ['fa8d255', 'd489c0c', 'df5937a']
const HAS = process.platform === 'win32' && spawnSync('bash', ['-c', 'true']).status === 0 && OLD.every((r) => spawnSync('git', ['cat-file', '-e', `${r}^{commit}`], { cwd: HERE }).status === 0)
// 배치 하나 — 손자 프로세스를 하나 띄우고(detached = 부모가 죽어도 저절로 따라 죽지 않는다), n번째 부름은 go-n 파일이 생길 때까지 돈다
const STUB = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
const S = process.env.E2E_STATE, o = JSON.parse(process.env.E2E_OPT), art = join('_bmad-output', 'implementation-artifacts'), calls = join(S, 'calls.log')
const story = process.argv[process.argv.indexOf('--stories') + 1]
const kid = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 300000)'], { stdio: 'ignore', detached: true, windowsHide: true })
if (o.dirty === story) appendFileSync(join(art, story + '.md'), '\\n- 벌써 고침\\n')
appendFileSync(calls, JSON.stringify({ story, pid: process.pid, kid: kid.pid, at: Date.now() }) + '\\n')
const nth = readFileSync(calls, 'utf8').split('\\n').filter(Boolean).length
if (nth === 1 && o.noise) console.log('\\n==== ' + o.noise + ' ====')
for (let k = 0; k < 6000 && !existsSync(join(S, 'go-' + nth)); k++) await new Promise((r) => setTimeout(r, 50))
kid.kill()
const code = nth === 1 ? (o.code ?? 0) : 0
if (code) appendFileSync(join(art, story + '.md'), '\\n- 진행 기록\\n')
else { const p = join(art, 'sprint-status.yaml'); writeFileSync(p, readFileSync(p, 'utf8').replace('  ' + story + ': ready-for-dev', '  ' + story + ': done')) }
spawnSync('git', ['add', '-A']); spawnSync('git', ['commit', '-qm', 'work ' + story])
process.exit(code)
`
describe('[batchEdge] 옛 엔진 라운드 + gap-apply.sh', { timeout: 1_500_000, skip: !HAS && 'Windows·bash·옛 엔진 커밋이 있을 때만' }, () => {
  const [A, B, C] = ['2-1-a', '2-2-b', '2-3-c']
  const bin = join(ROOT, 'bin'), engineOf = (rev) => join(ROOT, rev, 'batch-24-multiAG', 'engine')
  const setup = (rev) => {
    if (!existsSync(bin)) {
      mkdirSync(bin)
      // 가짜 powershell — 예약작업 명령은 파일 하나로 흉내 내고(진짜 예약작업 무접촉) 나머지(프로세스 조회·임시 러너 정지)만 진짜로 넘긴다
      writeFileSync(join(bin, 'powershell'), ['#!/usr/bin/env bash', 'c="${*: -1}"; f="$FAKE_TASK"', 'case "$c" in',
        '  *Disable-ScheduledTask*) echo False > "$f" ;;', '  *Enable-ScheduledTask*) echo True > "$f" ;;', '  *Settings.Enabled*) cat "$f" ;;',
        '  *ScheduledTask*) ;;', '  *) exec powershell.exe "$@" ;;', 'esac', ''].join('\n'))
      writeFileSync(join(bin, 'sleep'), '#!/usr/bin/env bash\nexec /usr/bin/sleep 0.3\n')
      for (const f of ['powershell', 'sleep']) chmodSync(join(bin, f), 0o755)
    }
    const dir = join(ROOT, rev); if (existsSync(dir)) return
    mkdirSync(dir)
    const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: HERE, encoding: 'utf8' }).stdout.trim()
    assert.equal(spawnSync('git', ['archive', '-o', join(dir, 'e.tar'), rev, 'batch-24-multiAG/engine'], { cwd: top }).status, 0)
    assert.equal(spawnSync('tar', ['-xf', 'e.tar'], { cwd: dir }).status, 0)
    // 편성 앞에 8초 — 진짜 러너는 라운드 사이에 원격 조회·계획 모델 호출이 있지만 빈 임시 저장소는 1초도 안 걸려, gap-apply 가 경계 줄을 보기 전에 다음 라운드가 시작된다(그 경합은 종전부터 있던 것이고 이 시험의 대상이 아니다)
    const pq = join(engineOf(rev), 'plan-queue.mjs')
    writeFileSync(pq, readFileSync(pq, 'utf8').replace('\n', '\nAtomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8000)\n'))
  }
  const spawned = []   // 시험이 중간에 실패해도 띄운 것을 남기지 않는다
  after(() => { for (const c of spawned) if (c.exitCode === null) spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F']) })
  const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
  const until = async (cond, what, ms = 90_000) => { const t = Date.now(); for (;;) { let v; try { v = cond() } catch { /* 쓰는 중 */ } if (v) return v; if (Date.now() - t > ms) assert.fail(`기다리다 끝남: ${typeof what === 'function' ? what() : what}`); await new Promise((r) => setTimeout(r, 100)) } }
  /** 첫 배치가 도는 중에 gap-apply 를 건다 */
  async function scene({ opt = {}, queue = null, args = ['--hold', '--batch-edge'], task = 'True', keys = [A, B, C], first = 1, files = false, rev = OLD[0], ops = OPS } = {}) {
    setup(rev)
    const fx = stubRunner({ engineStub: STUB, engine: engineOf(rev), queue, stories: Object.fromEntries(keys.map((k) => [k, `# Story ${k}\n\nStatus: ready-for-dev\n\n## Tasks / Subtasks\n\n- [ ] T1\n\n${files ? `### File List\n\n- \`src/${k}.ts\`\n\n` : ''}## Dev Notes\n`])) })
    const at = (f) => join(fx.state, f), text = (f) => (existsSync(at(f)) ? readFileSync(at(f), 'utf8') : '')
    writeFileSync(at('task'), `${task}\n`)
    const runner = fx.start(opt), calls = () => text('calls.log').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    spawned.push(runner.child)
    await until(() => calls().length === first, () => `첫 배치 — ${text('slots.log').slice(-1500)}`)
    const env = { ...process.env, AUTO_RUNNER_DIR: fwd(fx.proj), AUTO_BATCH_STATE_DIR: fwd(fx.state), AUTO_RUNNER_TASK: 'batch-edge-test-no-such-task', FAKE_TASK: fwd(at('task')), BIN: fwd(bin), TEMP: fx.tmp, TMP: fx.tmp, LOCALAPPDATA: fx.tmp }
    const launch = () => {
      const gap = spawn('bash', ['-c', `PATH="$(cygpath -u "$BIN"):$PATH" exec bash "${fwd(join(ops, 'gap-apply.sh'))}" --go --foreground "$@" > "$AUTO_BATCH_STATE_DIR/gap.out" 2>&1`, 'x', ...args], { env, windowsHide: true, stdio: 'ignore' })
      spawned.push(gap)
      return new Promise((r) => gap.on('close', r))
    }
    const gapDone = launch()
    await until(() => text('gap-apply.log').includes('예약 끔(확인)'), () => `gap-apply 대기 시작 — ${text('gap.out')}`)
    if (args.includes('--batch-edge') && task === 'True') await until(() => existsSync(at('gap-apply.batch-edge.json')), () => `되물림 준비 — ${text('gap.out')}`)
    return { at, text, calls, runner, gapDone, launch, state: () => json(at('auto-plan-state.json')), go: (n) => writeFileSync(at(`go-${n}`), ''), log: () => text('gap-apply.log') }
  }
  const planned = (s) => Object.values(s.state().days).flatMap((d) => d.planned).sort()
  const sigs = (s) => Object.assign({}, ...Object.values(s.state().windows).map((w) => w.sigs ?? {}))
  /** 취소하고 남은 배치를 끝까지 돌려 러너를 자연히 끝낸다 */
  const finish = async (s) => { writeFileSync(s.at('gap-apply.cancel'), ''); const code = await s.gapDone; for (let n = 1; n < 12; n++) s.go(n); await s.runner.done; return code }

  for (const rev of OLD) it(`${rev} · 배치 3개 라운드 — 첫 배치 도중엔 안 죽이고(가짜 머리줄이 섞여도), 끝나면 둘째를 되물려 셋째 없이 러너가 스스로 끝난다 · 원장에는 첫 배치만`, async () => {
    const s = await scene({ opt: { noise: `신규 ${B}` }, rev })
    await new Promise((r) => setTimeout(r, 6000))
    assert.ok(alive(s.calls()[0].pid) && alive(s.runner.child.pid)); assert.doesNotMatch(s.log(), /되물림\(pid/)
    s.go(1)
    assert.equal(await s.runner.done, 75, s.text('slots.log').slice(-2500) + s.log())
    assert.equal(await s.gapDone, 0, s.log())
    assert.deepEqual(s.calls().map((c) => c.story), [A, B])
    // 둘 다 calls 기록 전에 떴다. 같은 pid가 그 뒤에 새로 떴으면 시험 대상이 아니다.
    for (const c of s.calls()) for (const pid of [c.pid, c.kid]) if (alive(pid)) {
      const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction Stop; if ($p) { ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() } else { 'gone' }`], { encoding: 'utf8' })
      assert.ok(r.status === 0 && (r.stdout.trim() === 'gone' || Number(r.stdout) > c.at), `배치와 손자가 남지 않는다(pid ${pid}, 기록 ${c.at}, 조회 ${r.stdout})`)
    }
    assert.match(s.text('slots.log'), /\*\*중단\(exit 75\)\*\*[\s\S]*남은 배치는 실행하지 않았다/)
    assert.match(s.log(), /2-2-b 를 되물림\(pid \d+ · 자손 \d+ node\.exe\)[\s\S]*lock 없음\(러너 종료\)[\s\S]*되물린 스토리\(2-2-b\) 보상 — 편성 기록 1 · 차단기 1 · 재계획 0[\s\S]*정지 완료/)
    assert.deepEqual(planned(s), [A]); assert.deepEqual(sigs(s), {})
    assert.ok(Object.values(s.state().windows).every((w) => (w.total ?? 0) === 0 && w.stops === 0))
    assert.equal(existsSync(s.at('gap-apply.batch-edge.hit.json')), false)
  })

  it('앞 배치가 exit 1 이면 다음 라운드로 이어 가는 경계 줄에서 잡아 세운다 · 앞 배치의 차단기 기록은 남는다', async () => {
    const s = await scene({ opt: { code: 1 } })
    s.go(1)
    assert.equal(await s.gapDone, 0, s.log() + s.text('slots.log').slice(-2500))
    await s.runner.done
    assert.match(s.log(), /2-2-b 를 되물림[\s\S]*라운드 경계 도달 — 러너 정지[\s\S]*러너 프로세스 0 확인[\s\S]*보상 — 편성 기록 1[\s\S]*정지 완료/)
    assert.ok(s.text('slots.log').includes(MARK)); assert.deepEqual(s.calls().slice(0, 2).map((c) => c.story), [A, B])
    assert.deepEqual(Object.keys(sigs(s)).map((k) => k.split('|')[0]), ['1'])
  })

  function injected(name, answer, at = '', action = '') {
    const ops = join(ROOT, 'ops-' + name); cpSync(OPS, ops, { recursive: true })
    const ps1 = join(ops, 'batch-edge.ps1'), text = readFileSync(ps1, 'utf8'), changed = text.replace(/^"left .*$/m, answer)
    assert.notEqual(changed, text); writeFileSync(ps1, changed)
    if (at) {
      const sh = join(ops, 'gap-apply.sh'), src = readFileSync(sh, 'utf8')
      assert.ok(src.includes(at)); writeFileSync(sh, src.replace(at, action))
    }
    return ops
  }
  const survivor = `"left ${process.pid}:$(Stamp (Get-Process -Id ${process.pid}).StartTime)"`
  it('되물린 배치의 자손이 남으면 러너가 스스로 끝났어도 정지 확인을 거치고, 살아 있으면 🔴 로 멈춘다(재개·환불 안 함)', async () => {
    const ops = injected('left', survivor)
    const s = await scene({ ops, args: ['--hold', '--batch-edge'] })
    s.go(1); await s.runner.done
    assert.equal(await s.gapDone, 3, s.log())
    assert.match(s.log(), /⚠ 되물린 배치의 자손이 남았거나[\s\S]*lock 없음\(러너 종료\)[\s\S]*remaining=0[\s\S]*🔴 되물린 배치의 자손이 남아 있음[\s\S]*러너를 재개하지 않는다/)
    assert.doesNotMatch(s.log(), /보상|정지 완료/); assert.equal(s.text('task').trim(), 'False'); assert.deepEqual(planned(s), [A, B, C].slice(0, 2))
    assert.equal(json(s.at('gap-apply.batch-edge.hit.json'))[0].phase, 'killed', '기록은 다음 요청이 잇게 남는다')
  })

  for (const [why, at, action, re] of [
    ['취소', 'sleep 8', 'sleep 8; touch "$CANCEL"', /취소 —/],
    ['시한 초과', 'sleep $poll', 'sleep $poll; [ "$EDGE_LEFT" -eq 0 ] || SECONDS=$((t0 + WAIT_MIN * 60))', /분 경과/],
    ['표식 실패', 'write_mark applying ||', 'false ||', /적용 표식/],
  ]) it(`자손 남음 + ${why} → 재개하지 않는다`, async () => {
    const s = await scene({ ops: injected(why, survivor, at, action) })
    s.go(1); await s.runner.done
    assert.equal(await s.gapDone, 3, s.log()); assert.match(s.log(), re)
    assert.equal(s.text('task').trim(), 'False'); assert.equal(json(s.at('gap-apply.disabled.json')).phase, 'human')
    assert.doesNotMatch(s.log(), /보상|예약 다시 켬/)
  })
  it('종료 뒤 hold → 적용·재개·환불 금지', async () => {
    const ops = injected('hold', '"left "\n"hold"'), script = join(ops, 'apply.sh')
    writeFileSync(script, 'touch "$AUTO_BATCH_STATE_DIR/applied"\n')
    const s = await scene({ ops, args: [fwd(script), 'test', '--batch-edge'] })
    s.go(1); await s.runner.done
    assert.equal(await s.gapDone, 3, s.log()); assert.equal(existsSync(s.at('applied')), false)
    assert.equal(await s.launch(), 3, s.log()); assert.equal(existsSync(s.at('applied')), false, '예약이 꺼져 있어도 hold 확인을 건너뛰지 않는다')
    assert.equal(s.text('task').trim(), 'False'); assert.equal(json(s.at('gap-apply.disabled.json')).phase, 'human')
    assert.doesNotMatch(s.log(), /보상|예약 다시 켬/)
  })

  it('병렬 배치와 이미 파일을 바꾼 배치는 되물리지 않는다 — 이유를 남기고 계속 돈다', async () => {
    const cases = [[{ keys: [A, B, C, '2-4-d'], files: true, first: 2 }, 4, /되물리지 않음 — 순차로 도는 1스토리/], [{ opt: { dirty: B } }, 2, /되물리지 않음 — 다음 배치가 이미 일을 시작/]]
    for (const [o, n, re] of cases) {
      const s = await scene(o)
      for (let k = 1; k <= (o.first ?? 1); k++) s.go(k)
      await until(() => s.calls().length === n, () => `다음 배치 — ${s.text('slots.log').slice(-1500)}`); await until(() => re.test(s.log()), () => `이유 — ${s.log()}`)
      assert.ok(s.calls().slice(o.first ?? 1).every((c) => alive(c.pid)))
      assert.equal(await finish(s), 0); assert.doesNotMatch(s.log(), /를 되물림/)
    }
  })

  for (const why of ['종료 직전 추적 파일 변경', '만료 시각 지남', 'git 실패']) it(`batch-edge.ps1 — ${why} → 끝내지 않음`, async () => {
    const fx = stubRunner({ engineStub: '', stories: {} }), lock = join(fx.state, 'lock'), run = join(fx.state, 'run')
    writeFileSync(lock, MINE); writeFileSync(run, JSON.stringify({ pid: process.pid, token: 'T' }))
    const env = { ...process.env, EDGE_CANCEL: join(fx.state, 'cancel'), EDGE_MLOCK: lock, EDGE_LOCKLINE: MINE, EDGE_HOLD: fx.tmp, EDGE_RUNLOCK: run, EDGE_TOKEN: 'T',
      EDGE_RUNNER: why === 'git 실패' ? fx.state : fx.proj, EDGE_DEADLINE: String(Date.now() + (why === '만료 시각 지남' ? -1 : 60000)) }
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
    try {
      const ps = (...a) => spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(OPS, 'batch-edge.ps1'), '-Parent', String(process.pid), ...a], { env, encoding: 'utf8' }).stdout.trim()
      const start = ps().split(/\r?\n/).find((l) => l.startsWith(`row ${child.pid} `)).split(' ')[3]
      if (why === '종료 직전 추적 파일 변경') appendFileSync(join(fx.proj, 'package.json'), '\n')
      assert.equal(ps('-Kill', String(child.pid), '-Start', start, '-MaxAge', '45'), why === '만료 시각 지남' ? 'stop deadline' : 'stop worked')
      assert.ok(alive(child.pid))
    } finally { child.kill() }
  })

  it('batch-edge.ps1 — 취소·남의 잠금·바뀐 러너·깃 명령·옮겨 둔 민감 파일·나이·시작 시각이 걸리면 끝내지 않고 · 끝낼 때는 75 로', async () => {
    const dir = join(ROOT, 'ps'), hold = join(dir, 'hold'); mkdirSync(hold, { recursive: true })
    const env = { ...process.env, EDGE_CANCEL: join(dir, 'cancel'), EDGE_MLOCK: join(dir, 'lock'), EDGE_LOCKLINE: '1 a st=2', EDGE_HOLD: hold, EDGE_RUNLOCK: join(dir, 'runner.lock'), EDGE_TOKEN: 'T' }
    env.EDGE_RUNNER = stubRunner({ engineStub: '', stories: {} }).proj; env.EDGE_DEADLINE = String(Date.now() + 600_000)
    const runLock = (token) => writeFileSync(env.EDGE_RUNLOCK, JSON.stringify({ pid: process.pid, token }))
    writeFileSync(env.EDGE_MLOCK, '1 a st=2\n'); runLock('T')
    const ps = (...a) => spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(OPS, 'batch-edge.ps1'), '-Parent', String(process.pid), ...a], { env, encoding: 'utf8' }).stdout.trim().split(/\r?\n/)
    // 자식이 진짜 깃 명령을 하나 띄운다(표준 입력을 기다리며 멈춰 있다) — 한 글자를 받으면 끈다
    const child = spawn(process.execPath, ['-e', `const g = require('child_process').spawn('git', ['cat-file', '--batch'], { stdio: ['pipe', 'ignore', 'ignore'] }); g.on('exit', () => console.log('quiet')); console.log('up'); process.stdin.once('data', () => g.stdin.end()); setTimeout(() => {}, 300000)`], { cwd: HERE, stdio: ['pipe', 'pipe', 'ignore'] })
    spawned.push(child)
    let said = ''; child.stdout.on('data', (d) => { said += d }); await until(() => said.includes('up'), '자식')
    const rows = ps(), at = rows.find((l) => l.startsWith(`row ${child.pid} ${process.pid} `)).split(' ')[3]
    const parentStart = rows.find((l) => l.startsWith(`row ${process.pid} `)).split(' ')[3]
    const check = (...args) => ps('-Check', String(child.pid), '-Start', at, ...args)[0]
    assert.equal(check('-RunStart', parentStart), 'running')
    assert.ok(check().includes(`${child.pid}:${at}`))
    let tree
    const kill = (start = at, age = 600) => { const l = ps('-Kill', String(child.pid), '-Start', start, '-MaxAge', String(age)); tree = l.find((x) => x.startsWith('tree ')); return l.filter((x) => x !== tree)[0] }
    assert.equal(kill('20200101000000000'), 'gone')
    writeFileSync(env.EDGE_CANCEL, ''); assert.equal(kill(), 'stop cancel'); rmSync(env.EDGE_CANCEL)
    writeFileSync(env.EDGE_MLOCK, '9 b st=3\n'); assert.equal(kill(), 'stop lock'); writeFileSync(env.EDGE_MLOCK, '1 a st=2\n')
    runLock('U'); assert.equal(kill(), 'stop runner'); runLock('T')
    assert.equal(kill(), 'busy git'); child.stdin.write('x'); await until(() => said.includes('quiet'), '깃 끝')
    const index = join(env.EDGE_RUNNER, '.git', 'index.lock'); writeFileSync(index, ''); assert.equal(kill(), 'busy git'); rmSync(index)
    mkdirSync(join(hold, `${child.pid}-1`)); assert.equal(kill(), 'busy hold'); rmSync(join(hold, `${child.pid}-1`), { recursive: true })
    assert.equal(kill(at, 1), 'stop age'); assert.equal(child.exitCode, null); assert.equal(tree, undefined, '끝내기로 정하기 전에는 찍지 않는다')
    const end = new Promise((r) => child.on('exit', r))
    assert.equal(kill(), `killed ${child.pid} node.exe`); assert.equal(await end, 75); assert.ok(tree.includes(`${child.pid}:${at}`))
    assert.equal(check('-RunStart', '20200101000000000'), 'left')
    assert.equal(check('-LeftIds', `${process.pid}:20200101000000000`), 'left', '재사용된 pid는 남은 자손이 아니다')
  })

  it('--batch-edge 의 대기 상한은 바퀴 수가 아니라 경과 시간이다', async () => {
    const t = Date.now(), s = await scene({ args: ['--hold', '--batch-edge', '--wait-min', '1'] })
    assert.equal(await s.gapDone, 1, s.log()); assert.ok(Date.now() - t >= 60_000, '짧은 바퀴(시험은 0.3초)로도 일찍 끝나지 않는다')
    assert.match(s.log(), /1분 경과 — 적용 생략/); await finish(s)
  })

  it('수동 큐 라운드는 끊지 않는다 —이유를 남기고 다음 배치가 계속 돈다', async () => {
    const s = await scene({ queue: { planned: 'manual', defaults: { commit: false, push: false }, batches: [A, B, C].map((k) => ({ label: k, stories: [k], stages: ['dev'] })) } })
    s.go(1); await until(() => s.calls().length === 2, '둘째 배치'); await until(() => /되물리지 않음 — 수동 큐/.test(s.log()), '이유')
    assert.ok(alive(s.calls()[1].pid)); s.go(2); await until(() => s.calls().length === 3, '셋째 배치')
    assert.equal(await finish(s), 0); assert.doesNotMatch(s.log(), /를 되물림/); assert.equal(s.text('task').trim(), 'True')
  })

  it('취소했으면 · 옵션이 없으면 · 예약이 원래 꺼져 있었으면 다음 배치를 건드리지 않는다', async () => {
    for (const [why, o] of [['취소', {}], ['옵션 없음', { args: ['--hold'] }], ['원래 꺼짐', { task: 'False' }]]) {
      const s = await scene(o)
      if (why === '취소') { writeFileSync(s.at('gap-apply.cancel'), ''); assert.equal(await s.gapDone, 0); assert.match(s.log(), /예약 다시 켬/) }
      s.go(1); await until(() => s.calls().length === 2, `${why}: 둘째 배치`)
      await new Promise((r) => setTimeout(r, 5000))
      assert.ok(alive(s.calls()[1].pid), why); assert.doesNotMatch(s.log(), /를 되물림|⚠/, why)
      if (why !== '취소') assert.equal(existsSync(s.at('gap-apply.batch-edge.json')), false, why)
      await finish(s)
      assert.equal(s.text('task').trim(), why === '원래 꺼짐' ? 'False' : 'True', why)
    }
  })
})
