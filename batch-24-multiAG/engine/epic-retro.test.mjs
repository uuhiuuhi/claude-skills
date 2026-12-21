// 에픽 회고 러너 이관(👤 2026-12-11) — 고르기·마감·지시문·판정·실행 순서 + 임시 저장소로 임시 워크트리 흐름 실측.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GIT_TIMEOUT_MS, buildRetroPrompt, dailyRuns, deadlineOk, epicsDueForRetro, judgeRetroChanges, pickRetro, readRetroState, retroConfig, retroInWorktree, retroSkillReady, runEpicRetro, runRetroWorker, sprintOnlyRetroChanged, writeRetroState } from './epic-retro.mjs'

const ART = '_bmad-output/implementation-artifacts'
const SPRINT = [
  'development_status:',
  '  epic-1: done',
  '  1-1-a: done',
  '  1-2-b: done',
  '  epic-1-retrospective: optional',
  '  epic-2: in-progress',
  '  2-1-a: done',
  '  2-2-b: review',
  '  epic-2-retrospective: optional',
  '  epic-3: done',
  '  3-1-a: done',
  '  epic-3-retrospective: done',
  '  epic-4: backlog',
  '  epic-4-retrospective: optional',
  '  epic-5: done',
  '  5-1-a: done',
  '  5-2-b: deferred  # 미룸',
  '  epic-5-retrospective: optional',
  '  epic-16: done',
  '  16-1-a: done  # ⏸ 러너 편성 제외(대화형 창 전담)',
  '  epic-16-retrospective: optional',
  '',
].join('\n')

describe('epicsDueForRetro', () => {
  it('전부 정확히 done 이고 회고가 done 이 아닌 에픽만 — 진행 중·스토리 0건·deferred 섞임·이미 회고는 뺀다', async () => {
    assert.deepEqual(epicsDueForRetro(SPRINT), [1, 16])
  })
})

describe('pickRetro · deadlineOk · retroConfig', () => {
  it('시도 상한·오늘 이미 시도한 에픽은 건너뛴다', async () => {
    assert.equal(pickRetro([1, 16], {}, { today: '2026-12-11' }), 1)
    assert.equal(pickRetro([1, 16], { 1: { attempts: 1, last: '2026-12-11' } }, { today: '2026-12-11' }), 16)
    assert.equal(pickRetro([1, 16], { 1: { attempts: 2 }, 16: { attempts: 2 } }, { today: '2026-12-11' }), null)
  })
  it('자정까지 상한+10분이 안 남으면 시작하지 않는다', async () => {
    assert.equal(deadlineOk(new Date(2026, 11, 11, 23, 30), 25), false)
    assert.equal(deadlineOk(new Date(2026, 11, 11, 23, 20), 25), true)
  })
  it('기본 켜짐 · enabled:false 로 끈다', async () => {
    assert.equal(retroConfig({}).enabled, true)
    assert.equal(retroConfig({ retro: { enabled: false } }).enabled, false)
    assert.equal(retroConfig({ retro: { model: 'sonnet' } }).model, 'sonnet')
  })
})

describe('buildRetroPrompt', () => {
  it('비대화형 · git 금지 · 쓰는 세 곳 · 회고 줄 하나만 · 스토리 등재 금지', async () => {
    const p = buildRetroPrompt(16, { today: '2026-12-11' })
    assert.match(p, /^\/bmad-retrospective 16/)
    assert.match(p, /\[비대화형\]/)
    assert.match(p, /git commit·push/)
    assert.match(p, /epic-16-retro-2026-12-11\.md/)
    assert.match(p, /`epic-16-retrospective:` 줄 하나만/)
    assert.match(p, /DECISIONS-INBOX\.md/)
    assert.match(p, /스토리·에픽 등재는 하지 않는다/)
  })
})

describe('sprintOnlyRetroChanged', () => {
  const after = SPRINT.replace('  epic-16-retrospective: optional', '  epic-16-retrospective: done  # 2026-12-11 러너 회고 · 조치 2건(사람 1건)')
  it('그 에픽 회고 줄 하나가 done 으로만 바뀌면 통과', () => assert.equal(sprintOnlyRetroChanged(SPRINT, after, 16), true))
  it('다른 스토리 줄도 바뀌면 거부', () => assert.equal(sprintOnlyRetroChanged(SPRINT, after.replace('  2-2-b: review', '  2-2-b: done'), 16), false))
  it('다른 에픽 회고 줄·done 아닌 값·줄 추가는 거부', async () => {
    assert.equal(sprintOnlyRetroChanged(SPRINT, SPRINT.replace('epic-1-retrospective: optional', 'epic-1-retrospective: done'), 16), false)
    assert.equal(sprintOnlyRetroChanged(SPRINT, SPRINT.replace('epic-16-retrospective: optional', 'epic-16-retrospective: in-progress'), 16), false)
    assert.equal(sprintOnlyRetroChanged(SPRINT, after + '  action_items: x\n', 16), false)
  })
})

describe('judgeRetroChanges', () => {
  const doc = `${ART}/epic-16-retro-2026-12-11.md`
  const sprintAfter = SPRINT.replace('  epic-16-retrospective: optional', '  epic-16-retrospective: done')
  const opt = { n: 16, today: '2026-12-11', sprintBefore: SPRINT, sprintAfter }
  const ok = [{ status: 'A', path: doc }, { status: 'M', path: `${ART}/sprint-status.yaml` }, { status: 'M', path: `${ART}/DECISIONS-INBOX.md` }]
  it('허용 셋 · 허용 상태면 통과', () => assert.equal(judgeRetroChanges(ok, opt).ok, true))
  it('허용 밖 파일 · 삭제는 거부', async () => {
    assert.deepEqual(judgeRetroChanges([...ok, { status: 'M', path: 'src/app.ts' }], opt).outside, ['M src/app.ts'])
    assert.equal(judgeRetroChanges([{ status: 'A', path: doc }, { status: 'D', path: `${ART}/sprint-status.yaml` }], opt).reason, 'outside-allowed')
    assert.equal(judgeRetroChanges([...ok, { status: 'D', path: `${ART}/DECISIONS-INBOX.md` }].slice(1), opt).reason, 'outside-allowed')
  })
  it('다른 날짜·다른 에픽 문서도 허용 밖', async () => {
    assert.equal(judgeRetroChanges([{ status: 'A', path: `${ART}/epic-15-retro-2026-12-11.md` }, ok[1]], opt).reason, 'outside-allowed')
  })
  it('문서 없음 · 상태표 안 바뀜 · 상태표 다른 줄 변경은 실패', async () => {
    assert.equal(judgeRetroChanges([ok[1]], opt).reason, 'no-retro-doc')
    assert.equal(judgeRetroChanges([ok[0]], opt).reason, 'sprint-not-updated')
    assert.equal(judgeRetroChanges(ok, { ...opt, sprintAfter: sprintAfter.replace('2-2-b: review', '2-2-b: done') }).reason, 'sprint-other-lines-changed')
  })
})

describe('runEpicRetro — 순서', () => {
  const today = '2026-12-11'
  const mk = (over = {}) => {
    const log = { runs: [], state: null }
    return {
      log,
      deps: {
        readSprint: () => SPRINT, readState: () => ({}), now: () => new Date(2026, 11, 11, 10, 0),
        writeState: (s) => { log.state = JSON.parse(JSON.stringify(s)) },
        run: (n, p) => { log.runs.push({ n, p }); return { ok: true, sha: 'abc' } },
        ...over,
      },
    }
  }
  it('정상 — 앞 에픽 1건 · 성공이면 doneAt', async () => {
    const { deps, log } = mk()
    const r = await runEpicRetro({ today, deps })
    assert.deepEqual([r.ran, r.ok, r.epic, r.sha], [true, true, 1, 'abc'])
    assert.equal(log.state['1'].doneAt, today)
  })
  it('사전 점검(고정판)이 막으면 시도를 소모하지 않는다', async () => {
    const { deps, log } = mk({ preflight: () => { throw new Error('pin differs') } })
    assert.match((await runEpicRetro({ today, deps })).why, /^preflight/)
    assert.equal(log.state, null); assert.equal(log.runs.length, 0)
  })
  it('자정 근처·꺼짐·dry-run 은 아무것도 안 한다', async () => {
    const { deps, log } = mk({ now: () => new Date(2026, 11, 11, 23, 40) })
    assert.equal((await runEpicRetro({ today, deps })).why, 'near-midnight')
    assert.equal((await runEpicRetro({ today, deps, cfg: { retro: { enabled: false } } })).why, 'disabled')
    assert.equal((await runEpicRetro({ today, deps, dryRun: true })).why, 'dry-run')
    assert.equal(log.runs.length, 0)
  })
  it('실패도 시도 1회로 센다', async () => {
    const { deps, log } = mk({ run: () => ({ ok: false, reason: 'worker-exit-1' }) })
    assert.equal((await runEpicRetro({ today, deps })).reason, 'worker-exit-1')
    assert.equal(log.state['1'].attempts, 1); assert.equal(log.state['1'].doneAt, undefined)
  })
})

// ── 실제 git 으로 임시 워크트리 흐름 ──────────────────────────────────────────
const git = (cwd, ...a) => spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8' })
function repo(t) {
  const root = mkdtempSync(join(tmpdir(), 'retro-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'r')
  mkdirSync(join(cwd, ART, 'auto-pipeline-logs'), { recursive: true })
  git(root, 'init', '-q', '-b', 'auto/2026-12-11', cwd)
  git(cwd, 'config', 'user.email', 't@t'); git(cwd, 'config', 'user.name', 't'); git(cwd, 'config', 'core.autocrlf', 'false')
  writeFileSync(join(cwd, ART, 'sprint-status.yaml'), SPRINT)
  writeFileSync(join(cwd, ART, 'DECISIONS-INBOX.md'), '# 결정 인박스\n')
  writeFileSync(join(cwd, 'app.ts'), 'x\n')
  git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'base')
  return { cwd, wtRoot: join(root, 'wt') }
}
const good = (dir) => {
  writeFileSync(join(dir, ART, 'epic-16-retro-2026-12-11.md'), '# 회고\n')
  const p = join(dir, ART, 'sprint-status.yaml')
  writeFileSync(p, readFileSync(p, 'utf8').replace('epic-16-retrospective: optional', 'epic-16-retrospective: done  # 러너 회고'))
  mkdirSync(join(dir, ART, 'auto-pipeline-logs'), { recursive: true })
  writeFileSync(join(dir, ART, 'auto-pipeline-logs', 'tmp.log'), 'scratch')
  return { code: 0 }
}
const args = (r, runWorker) => ({ cwd: r.cwd, n: 16, today: '2026-12-11', prompt: 'p', wtRoot: r.wtRoot, message: 'chore(retro): t', runWorker })

describe('retroInWorktree — 실제 git', () => {
  it('정상 — 허용 파일만 커밋 · 새 로그는 빠짐 · 러너 갈래 fast-forward · 임시 워크트리 정리', async (t) => {
    const r = repo(t)
    writeFileSync(join(r.cwd, 'app.ts'), 'someone else\n') // 본 트리의 남의 변경은 그대로 남아야 한다
    const res = await retroInWorktree(args(r, good))
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(git(r.cwd, 'rev-parse', 'HEAD').stdout.trim(), res.sha)
    assert.deepEqual(git(r.cwd, 'show', '--name-only', '--format=', 'HEAD').stdout.trim().split('\n').sort(), [`${ART}/epic-16-retro-2026-12-11.md`, `${ART}/sprint-status.yaml`])
    assert.equal(readFileSync(join(r.cwd, 'app.ts'), 'utf8'), 'someone else\n')
    assert.equal(git(r.cwd, 'worktree', 'list').stdout.trim().split('\n').length, 1)
  })
  it('허용 밖을 건드리면 커밋 없이 버림 · 본 트리·HEAD 그대로', async (t) => {
    const r = repo(t)
    const head = git(r.cwd, 'rev-parse', 'HEAD').stdout.trim()
    const res = await retroInWorktree(args(r, (dir) => { good(dir); writeFileSync(join(dir, 'app.ts'), 'hacked\n'); return { code: 0 } }))
    assert.equal(res.reason, 'outside-allowed')
    assert.equal(git(r.cwd, 'rev-parse', 'HEAD').stdout.trim(), head)
    assert.equal(readFileSync(join(r.cwd, 'app.ts'), 'utf8'), 'x\n')
    assert.equal(existsSync(r.wtRoot) ? git(r.cwd, 'worktree', 'list').stdout.trim().split('\n').length : 1, 1)
  })
  it('작업자가 git 으로 커밋하면 거부', async (t) => {
    const r = repo(t)
    const res = await retroInWorktree(args(r, (dir) => { good(dir); git(dir, 'add', '-A'); git(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'sneak'); return { code: 0 } }))
    assert.equal(res.reason, 'worker-touched-git')
  })
  it('작업자 실패 · 러너 갈래 아님은 거부', async (t) => {
    const r = repo(t)
    assert.equal((await retroInWorktree(args(r, () => ({ code: 1 })))).reason, 'worker-exit-1')
    git(r.cwd, 'switch', '-q', '-c', 'main')
    assert.match((await retroInWorktree(args(r, good))).reason, /^not-on-runner-branch/)
  })
})

// ── E6(2026-12-21) 하루 1회 틈 회고 — 편성이 있어도 · 유휴 경로와 같은 일일 기록 ──────────────
// 러너 라운드 루프를 흉내 낸다: 라운드마다 'daily' 를 먼저 부르고, 편성 0 이면 'idle' 도 부른다(run-night 와 같은 순서).
describe('E6 하루 1회 틈 회고 — retro.daily', () => {
  const D1 = '2026-12-21'; const D2 = '2026-12-22'
  const ON = { retro: { daily: { enabled: true } } }
  // 회고 대기 에픽 5개(1·2·3·4·5) — 상한이 없으면 라운드마다 다른 에픽이 돈다.
  const MANY = ['development_status:', ...[1, 2, 3, 4, 5].flatMap((n) => [`  epic-${n}: done`, `  ${n}-1-a: done`, `  epic-${n}-retrospective: optional`]), ''].join('\n')
  const sim = (over = {}) => {
    const w = { state: {}, writes: 0, runs: [], hour: 10, done: new Set() }
    w.deps = {
      // 성공한 회고는 실제처럼 상태표의 그 에픽 회고 줄이 done 이 된다
      readSprint: () => MANY.replace(/epic-(\d+)-retrospective: optional/g, (m, n) => (w.done.has(Number(n)) ? `epic-${n}-retrospective: done` : m)), readState: () => JSON.parse(JSON.stringify(w.state)), now: () => new Date(2026, 11, 21, w.hour, 0),
      writeState: (s) => { w.state = JSON.parse(JSON.stringify(s)); w.writes++ },
      run: (n) => { w.runs.push(n); w.done.add(n); return { ok: true, sha: `sha${n}` } },
      ...over,
    }
    w.call = (trigger, today = D1, extra = {}) => runEpicRetro({ cfg: ON, today, trigger, deps: w.deps, ...extra })
    return w
  }

  it('설정 — 기본 꺼짐 · enabled:true 만 켬 · 상한 기본 1 · 잘못된 상한은 1', async () => {
    assert.deepEqual(retroConfig({}).daily, { enabled: false, max: 1 })
    assert.deepEqual(retroConfig({ retro: { daily: {} } }).daily, { enabled: false, max: 1 })
    assert.deepEqual(retroConfig({ retro: { daily: { enabled: 'yes' } } }).daily, { enabled: false, max: 1 })
    assert.deepEqual(retroConfig({ retro: { daily: { enabled: true, max: 3 } } }).daily, { enabled: true, max: 3 })
    assert.equal(retroConfig({ retro: { daily: { enabled: true, max: 0 } } }).daily.max, 1)
    assert.equal(retroConfig({ retro: { daily: { enabled: true, max: 'x' } } }).daily.max, 1)
  })

  it('꺼짐 = 종전 그대로 — 편성 있는 라운드(daily)는 아무것도 읽지도 쓰지도 않고, 유휴 경로는 일일 기록 없이 슬롯마다 1건', async () => {
    const w = sim({ readSprint: () => { w.reads = (w.reads ?? 0) + 1; return MANY } })
    for (const cfg of [{}, { retro: { daily: { enabled: false } } }]) {
      const r = await runEpicRetro({ cfg, today: D1, trigger: 'daily', deps: w.deps })
      assert.deepEqual(r, { ran: false, why: 'daily-off' })
    }
    assert.deepEqual([w.reads ?? 0, w.writes, w.runs.length], [0, 0, 0])
    // 유휴 경로 — 같은 날 세 번 불러도 세 에픽이 돈다(종전: 하루 상한 없음) · 기록 파일에 daily 칸이 생기지 않는다
    for (let i = 0; i < 3; i++) assert.equal((await runEpicRetro({ cfg: {}, today: D1, deps: w.deps })).ran, true)
    assert.deepEqual(w.runs, [1, 2, 3])
    assert.equal('daily' in w.state, false)
    assert.deepEqual(Object.keys(w.state), ['1', '2', '3'])
  })

  it('켜짐 + 편성 있음 = 하루 1건 · 같은 날 여러 라운드(같은 프로세스·다른 슬롯)에서도 상한 준수', async () => {
    const w = sim()
    const first = await w.call('daily')
    assert.deepEqual([first.ran, first.ok, first.epic], [true, true, 1])
    assert.deepEqual(w.state.daily, { date: D1, runs: 1 })
    for (let round = 2; round <= 6; round++) assert.deepEqual(await w.call('daily'), { ran: false, why: 'daily-cap' })
    assert.deepEqual(w.runs, [1])
    assert.equal(w.state['2'], undefined) // 상한에 걸린 라운드는 다른 에픽의 시도를 소모하지 않는다
  })

  it('두 경로가 같은 기록을 쓴다 — 하루 1회 경로가 돌았으면 유휴 경로는 안 돌고, 그 반대도', async () => {
    const a = sim()
    assert.equal((await a.call('daily')).ran, true)
    assert.deepEqual(await a.call('idle'), { ran: false, why: 'daily-cap' })
    const b = sim()
    assert.equal((await b.call('idle')).ran, true)
    assert.deepEqual(b.state.daily, { date: D1, runs: 1 })
    assert.deepEqual(await b.call('daily'), { ran: false, why: 'daily-cap' })
    assert.deepEqual(await b.call('idle'), { ran: false, why: 'daily-cap' })
    assert.deepEqual([a.runs, b.runs], [[1], [1]])
  })

  it('날짜가 바뀌면 다시 1건 — 다음 에픽으로', async () => {
    const w = sim()
    await w.call('daily', D1); await w.call('daily', D1)
    const r = await w.call('daily', D2)
    assert.deepEqual([r.ran, r.epic], [true, 2])
    assert.deepEqual(w.state.daily, { date: D2, runs: 1 })
    assert.deepEqual(await w.call('idle', D2), { ran: false, why: 'daily-cap' })
    assert.deepEqual(w.runs, [1, 2])
  })

  it('상한은 설정으로 늘린다(max 2) — 두 경로 합쳐 2건', async () => {
    const w = sim()
    const cfg = { retro: { daily: { enabled: true, max: 2 } } }
    assert.equal((await runEpicRetro({ cfg, today: D1, trigger: 'daily', deps: w.deps })).epic, 1)
    assert.equal((await runEpicRetro({ cfg, today: D1, trigger: 'idle', deps: w.deps })).epic, 2)
    assert.equal((await runEpicRetro({ cfg, today: D1, trigger: 'daily', deps: w.deps })).why, 'daily-cap')
    assert.deepEqual(w.state.daily, { date: D1, runs: 2 })
  })

  it('실패한 실행도 오늘 몫 1건 — 같은 날 다른 에픽으로 넘어가 작업자를 또 띄우지 않는다', async () => {
    const w = sim({ run: (n) => { w.runs.push(n); return { ok: false, reason: 'worker-exit-1' } } })
    assert.equal((await w.call('daily')).reason, 'worker-exit-1')
    assert.equal((await w.call('daily')).why, 'daily-cap')
    assert.equal((await w.call('idle')).why, 'daily-cap')
    assert.deepEqual(w.runs, [1])
  })

  it('자정 제한 — 하루 1회 경로도 자정 근처엔 안 돌고 기록·시도를 쓰지 않는다', async () => {
    const w = sim({ now: () => new Date(2026, 11, 21, 23, 40) })
    assert.deepEqual(await w.call('daily'), { ran: false, why: 'near-midnight' })
    assert.deepEqual([w.writes, w.runs.length], [0, 0])
  })

  it('시도 상한·같은 날 같은 에픽 재시도 금지 유지', async () => {
    const w = sim()
    w.state = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, { attempts: 2, last: '2026-12-01' }]))
    assert.deepEqual(await w.call('daily'), { ran: false, why: 'all-attempted' })
    // 에픽 1 을 오늘 이미 시도(일일 기록은 어제 것) → 같은 에픽을 다시 고르지 않고 2 로(오늘 1건으로 세므로 상한 2 에서 확인)
    const v = sim()
    v.state = { 1: { attempts: 1, last: D1 }, daily: { date: '2026-12-20', runs: 1 } }
    assert.equal((await runEpicRetro({ cfg: { retro: { daily: { enabled: true, max: 2 } } }, today: D1, trigger: 'daily', deps: v.deps })).epic, 2)
    assert.equal(v.state['1'].attempts, 1)
    assert.deepEqual(v.state.daily, { date: D1, runs: 2 })
  })

  it('리허설(dry-run) 제외 — 기록도 쓰지 않는다 · retro.enabled:false 가 우선', async () => {
    const w = sim()
    assert.deepEqual(await w.call('daily', D1, { dryRun: true }), { ran: false, why: 'dry-run' })
    assert.deepEqual(await w.call('idle', D1, { dryRun: true }), { ran: false, why: 'dry-run' })
    assert.deepEqual(await runEpicRetro({ cfg: { retro: { enabled: false, daily: { enabled: true } } }, today: D1, trigger: 'daily', deps: w.deps }), { ran: false, why: 'disabled' })
    assert.deepEqual([w.writes, w.runs.length], [0, 0])
  })

  it('고정판 확인(preflight)이 막으면 시도·일일 기록 모두 소모하지 않는다', async () => {
    const w = sim({ preflight: () => { throw new Error('pin differs') } })
    assert.match((await w.call('daily')).why, /^preflight/)
    assert.deepEqual([w.writes, w.runs.length], [0, 0])
  })

  it('스킬 없음 = 시도·일일 기록 비소모 · 스킬이 생기면 그날 바로 돈다 · 확인이 던지면 막지 않는다', async () => {
    let ready = false
    const w = sim({ skillReady: () => ready })
    for (let i = 0; i < 5; i++) assert.deepEqual(await w.call(i % 2 ? 'idle' : 'daily'), { ran: false, why: 'skill-missing' })
    assert.deepEqual([w.writes, w.runs.length, Object.keys(w.state).length], [0, 0, 0])
    ready = true
    assert.deepEqual([(await w.call('daily')).epic, w.state['1'].attempts], [1, 1])
    const t = sim({ skillReady: () => { throw new Error('git 없음') } })
    assert.equal((await t.call('daily')).ran, true)
  })

  it('검토 medium — 옵션을 끈 프로젝트의 유휴 회고에는 스킬 확인이 붙지 않는다(종전 동작 · 확인 함수를 부르지도 않는다)', async () => {
    let asked = 0
    const off = sim({ skillReady: () => { asked++; return false } })
    for (const cfg of [{}, { retro: { daily: { enabled: false } } }]) assert.equal((await runEpicRetro({ cfg, today: D1, deps: off.deps })).ran, true)
    assert.deepEqual([asked, off.runs], [0, [1, 2]])
  })

  it('깨진 일일 기록은 0건으로 본다', async () => {
    assert.equal(dailyRuns({ daily: { date: D1, runs: 1 } }, D1), 1)
    assert.equal(dailyRuns({ daily: { date: D1, runs: 1 } }, D2), 0)
    for (const bad of [undefined, null, 'x', 3, { date: D1 }, { date: D1, runs: 'x' }, { date: D1, runs: -1 }]) assert.equal(dailyRuns({ daily: bad }, D1), 0)
  })

  it('작업자·실행부 예외는 호출부(runRetroStep)가 삼킨다 — 라운드를 멈추지 않는 배선(소스 대조)', async () => {
    const src = readFileSync(new URL('./run-night.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    // 하루 1회 호출은 try 안 · accountBoundary 뒤 · selectQueue 앞(스토리 작업자가 아직 없는 틈) · 유휴 호출은 그대로
    assert.match(src, /await accountBoundary\(\)[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*try \{ await runRetroStep\('daily'\) \} catch \(e\) \{[^\n]*\}\n\s*const sel = await selectQueue\(\)\n(?:\s*\/\/[^\n]*\n)*\s*if \(!sel\) try \{ await runRetroStep\(\) \} catch \(e\) \{/)
    const step = src.slice(src.indexOf('async function runRetroStep('), src.indexOf('// ⑥ 실행'))
    assert.match(step, /try \{\n\s*res = await runEpicRetro\(\{\n\s*cfg: CFG, today: day, dryRun, trigger,/)
    // 검토 medium 「날짜를 한 번 전달」 — today() 는 단계 안에서 한 번만 읽고 기록·판정·커밋 문구가 그 값을 쓴다
    assert.equal(step.split('today()').length - 1, 1)
    assert.match(step, /retroInWorktree\(\{\n\s*cwd: process\.cwd\(\), n, today: day,/)
    // 검토 high — 기록은 원자 교체·오류 구분 읽기 · 작업자는 기한 실행기 + lock 심박 · 동기 실행기(spawnSafe)는 안 쓴다
    assert.match(step, /readState: \(\) => readRetroState\(stateFile\)/)
    assert.match(step, /writeState: \(st\) => \{ writeRetroState\(stateFile, st\) \}/)
    assert.match(step, /runRetroWorker\(\{[^\n]*timeoutMs: rc\.timeoutMin \* 60_000[^\n]*heartbeat: autoPlan \? touchLock : null/)
    assert.equal(/spawnSafe\(|JSON\.parse\(|writeFileSync\(/.test(step), false)
    // 검토 medium 「준비 실패」 — 깃 차단막·명령 준비 실패는 작업자를 못 띄운 것(notStarted)
    assert.match(step, /catch \(e\) \{ guard\?\.cleanup\(\); return \{ ok: false, notStarted: true,/)
    assert.match(step, /\} catch \(e\) \{\n\s*console\.log\(`⚠ 에픽 회고 단계 예외[^\n]*\n\s*return\n/)
    assert.match(step, /skillReady: \(\) => retroSkillReady\(/)
    assert.match(step, /res\.why === 'daily-off'/) // 꺼진 프로젝트는 라운드마다 한 글자도 더 찍지 않는다
    // 실행부(run)가 던져도 runEpicRetro 밖으로 나온 예외는 위 catch 가 받는다 — 시도는 이미 1회 기록
    const w = sim({ run: () => { throw new Error('boom') } })
    await assert.rejects(() => w.call('daily'), /boom/)
    assert.deepEqual([w.state['1'].attempts, w.state.daily.runs], [1, 1])
    assert.equal((await w.call('daily')).why, 'daily-cap')
  })
})

describe('E6 검토 수리(sol high 2 · medium) — 재현 시험', () => {
  const D1 = '2026-12-21'
  const ON = { retro: { daily: { enabled: true } } }
  const SP = ['development_status:', ...[1, 2, 3].flatMap((n) => [`  epic-${n}: done`, `  ${n}-1-a: done`, `  epic-${n}-retrospective: optional`]), ''].join('\n')
  const tmp = (t) => { const d = mkdtempSync(join(tmpdir(), 'retro-st-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d }
  const fileDeps = (file, runs, over = {}) => ({
    readSprint: () => SP, now: () => new Date(2026, 11, 21, 10, 0),
    readState: () => readRetroState(file), writeState: (st) => { writeRetroState(file, st) },
    run: (n) => { runs.push(n); return { ok: true, sha: `sha${n}` } }, ...over,
  })

  it('high 1 — 기록 파일: 없으면 빈 기록 · 잘린 JSON·객체 아님은 던진다 · 쓰기는 원자 교체(임시 파일 안 남음)', async (t) => {
    const file = join(tmp(t), 'state', 'epic-retro.json')
    assert.deepEqual(readRetroState(file), {})
    writeRetroState(file, { 1: { attempts: 1, last: D1 }, daily: { date: D1, runs: 1 } })
    assert.deepEqual(readRetroState(file), { 1: { attempts: 1, last: D1 }, daily: { date: D1, runs: 1 } })
    assert.deepEqual(readdirSync(join(file, '..')), ['epic-retro.json'])
    for (const bad of ['{"1": {"attempts": 1, "la', '', '[]', 'null', '3']) { writeFileSync(file, bad); assert.throws(() => readRetroState(file)) }
  })

  it('high 1 — 기록 파일이 깨지면 회고만 건너뛴다(다른 에픽을 또 띄우지 않는다 · 기록을 덮어쓰지 않는다)', async (t) => {
    const file = join(tmp(t), 'epic-retro.json'); const runs = []
    const deps = fileDeps(file, runs)
    assert.equal((await runEpicRetro({ cfg: ON, today: D1, trigger: 'daily', deps })).epic, 1)
    writeFileSync(file, readFileSync(file, 'utf8').slice(0, 20)) // 완료 기록을 쓰다 죽어 잘린 파일
    for (const trigger of ['daily', 'idle']) {
      const r = await runEpicRetro({ cfg: ON, today: D1, trigger, deps })
      assert.equal(r.ran, false); assert.match(r.why, /^state-unreadable/)
    }
    assert.match((await runEpicRetro({ cfg: {}, today: D1, deps })).why, /^state-unreadable/) // 끈 프로젝트도 시도 상한이 풀리지 않게
    assert.deepEqual(runs, [1])
    assert.equal(readFileSync(file, 'utf8').length, 20)
  })

  it('high 1 — 당일에 옵션을 켠 경우: 오늘 이미 돈 에픽별 last 기록도 하루 상한에 합산 · 같은 실행은 두 번 세지 않는다', async () => {
    assert.equal(dailyRuns({ 1: { attempts: 1, last: D1 }, 2: { attempts: 1, last: D1 }, 3: { attempts: 1, last: '2026-12-20' } }, D1), 2)
    assert.equal(dailyRuns({ 1: { attempts: 1, last: D1 }, daily: { date: D1, runs: 1 } }, D1), 1)
    assert.equal(dailyRuns({ 1: { attempts: 1, last: D1 }, daily: { date: D1, runs: 3 } }, D1), 3)
    const runs = []; let state = { 1: { attempts: 1, last: D1, doneAt: D1, sha: 'x' } } // 켜기 전 유휴 경로가 오늘 1건 돌았다
    const deps = { readSprint: () => SP.replace('epic-1-retrospective: optional', 'epic-1-retrospective: done'), now: () => new Date(2026, 11, 21, 10, 0), readState: () => state, writeState: (s) => { state = s }, run: (n) => { runs.push(n); return { ok: true, sha: 's' } } }
    for (const trigger of ['daily', 'idle']) assert.deepEqual(await runEpicRetro({ cfg: ON, today: D1, trigger, deps }), { ran: false, why: 'daily-cap' })
    assert.deepEqual(runs, [])
  })

  it('high 2 — 작업자 기한: 기한이 지나면 바로 돌아온다(실제 프로세스) · 기다리는 동안 심박을 부른다', async (t) => {
    const hang = join(tmp(t), 'hang.mjs'); writeFileSync(hang, 'setInterval(() => {}, 1000)\n')
    let beats = 0
    const t0 = Date.now()
    const r = await runRetroWorker({ file: process.execPath, argv: [hang], dir: tmpdir(), prompt: 'p', timeoutMs: 700, heartbeat: () => { beats++; throw new Error('심박 실패는 무시') }, heartbeatMs: 100 })
    assert.deepEqual(r, { code: 1, timedOut: true })
    assert.ok(Date.now() - t0 < 20_000, `기한 뒤 반환이 늦다: ${Date.now() - t0}ms`)
    assert.ok(beats >= 2, `심박 ${beats}회`)
    const after = beats
    await new Promise((res) => setTimeout(res, 300))
    assert.equal(beats, after, '끝난 뒤에는 심박을 멈춘다')
  })

  it('high 2 — 작업자 실행 계획: 기한·입력·환경을 기한 실행기에 넘기고 .cmd 심은 cmd.exe 경유 · 종료 코드 그대로', async () => {
    const calls = []
    const exec = async (file, argv, o) => { calls.push({ file, argv, o }); return { status: 3, timedOut: false, error: null } }
    const plan = (file, argv) => ({ file: 'cmd.exe', argv: ['/d', '/s', '/c', `"${file}" ${argv.join(' ')}`], verbatim: true })
    const r = await runRetroWorker({ file: 'C:/x/claude.cmd', argv: ['-p'], dir: 'D', prompt: 'P', timeoutMs: 1234, env: { A: '1' }, exec, plan })
    assert.deepEqual(r, { code: 3, timedOut: false })
    assert.deepEqual([calls[0].file, calls[0].argv[0], calls[0].o.cwd, calls[0].o.input, calls[0].o.timeout, calls[0].o.env], ['cmd.exe', '/d', 'D', 'P', 1234, { A: '1' }])
    assert.equal(typeof calls[0].o.spawn, 'function')
    assert.deepEqual(await runRetroWorker({ file: 'x', dir: 'D', prompt: 'P', timeoutMs: 1, exec: async () => ({ status: null, error: { code: 'ETIMEDOUT' } }), plan: (f, a) => ({ file: f, argv: a }) }), { code: 1, timedOut: true })
  })

  it('high 2 — git 호출 기한: 스킬 조회·워크트리 준비·정리 git 전부에 기한이 걸린다 · 스킬 조회가 기한에 걸리면 막지 않는다', async (t) => {
    const seen = []
    assert.equal(retroSkillReady({ cwd: 'x', git: (c, a, o) => { seen.push(o.timeout); return { status: null, stdout: '', error: { code: 'ETIMEDOUT' } } } }), true)
    const r = repo(t)
    const spy = (c, a, o) => { seen.push(o?.timeout); return spawnSync(c, a, o) }
    assert.equal((await retroInWorktree({ ...args(r, good), git: spy })).ok, true)
    assert.ok(seen.length > 10)
    assert.ok(seen.every((ms) => ms === GIT_TIMEOUT_MS), JSON.stringify(seen))
  })

  it('high 2 — 워크트리 만들기가 기한에 걸려도(반쯤 만들어진 폴더) 정리하고 작업자를 띄우지 않는다', async (t) => {
    const r = repo(t)
    let started = 0; let worker = 0
    const slow = (c, a, o) => {
      if (!a.includes('add') || !a.includes('worktree')) return spawnSync(c, a, o)
      mkdirSync(a[a.indexOf('-q') + 1], { recursive: true }) // 반쯤 만들어진 폴더
      return { status: null, stdout: '', stderr: '', error: { code: 'ETIMEDOUT' } }
    }
    const res = await retroInWorktree({ ...args(r, () => { worker++; return { code: 0 } }), git: slow, onStart: () => { started++ } })
    assert.deepEqual([res.ok, res.notStarted, started, worker], [false, true, 0, 0])
    assert.match(res.reason, /^worktree-add-failed/)
    assert.deepEqual(readdirSync(r.wtRoot), [])
  })

  it('medium — 준비 실패(작업자를 못 띄움)는 시도·일일 몫을 쓰지 않는다 · 작업자를 띄우기 직전에 기록한다', async (t) => {
    let state = {}; let writes = 0; let fail = true; const seenAtStart = []
    const deps = {
      readSprint: () => SP, now: () => new Date(2026, 11, 21, 10, 0), readState: () => JSON.parse(JSON.stringify(state)), writeState: (s) => { state = JSON.parse(JSON.stringify(s)); writes++ },
      run: (n, p, rc, onStart) => {
        if (fail) return { ok: false, notStarted: true, reason: 'worktree-add-failed: x' }
        onStart(); seenAtStart.push(JSON.parse(JSON.stringify(state))) // 작업자가 도는 동안 러너가 죽어도 기록은 이미 남아 있다
        return { ok: false, reason: 'worker-timeout' }
      },
    }
    for (const cfg of [ON, {}]) assert.deepEqual(await runEpicRetro({ cfg, today: D1, trigger: 'idle', deps }), { ran: false, why: 'prep: worktree-add-failed: x' })
    assert.deepEqual([writes, state], [0, {}])
    fail = false
    assert.equal((await runEpicRetro({ cfg: ON, today: D1, trigger: 'daily', deps })).reason, 'worker-timeout')
    assert.deepEqual(seenAtStart, [{ 1: { attempts: 1, last: D1 }, daily: { date: D1, runs: 1 } }])
    assert.equal(writes, 1) // 직전 기록 1회뿐 — 돌아온 뒤 한 번 더 세지 않는다
    // 실제 git: 러너 갈래가 아니면 onStart 를 부르지 않고 notStarted · 정상 흐름은 작업자 직전에 정확히 1회
    const r = repo(t); const order = []
    assert.equal((await retroInWorktree({ ...args(r, (dir) => { order.push('worker'); return good(dir) }), onStart: () => order.push('start') })).ok, true)
    assert.deepEqual(order, ['start', 'worker'])
    git(r.cwd, 'switch', '-q', '-c', 'main')
    const res = await retroInWorktree({ ...args(r, good), onStart: () => order.push('start') })
    assert.deepEqual([res.notStarted, order.length], [true, 2])
  })
})

describe('E6 2차 검토 수리(sol high 1 · medium 1) — 재현 시험', () => {
  it('high — 변경 목록 git diff 가 실패·기한 초과면 부분 출력으로 판정하지 않는다(diff-failed · 커밋·감기 없음)', async (t) => {
    const partial = `A\0${ART}/epic-16-retro-2026-12-11.md\0M\0${ART}/sprint-status.yaml\0` // 허용 파일만 담긴 잘린 출력
    const worker = (dir) => { writeFileSync(join(dir, 'app.ts'), 'hacked\n'); return good(dir) } // 허용 밖 변경도 함께
    for (const broken of [{ status: null, error: { code: 'ETIMEDOUT' } }, { status: 1 }, { status: 0, error: new Error('x') }]) {
      const r = repo(t)
      const head = git(r.cwd, 'rev-parse', 'HEAD').stdout.trim()
      const bad = (c, a, o) => (a.includes('diff') ? { stdout: partial, stderr: '', ...broken } : spawnSync(c, a, o))
      const res = await retroInWorktree({ ...args(r, worker), git: bad })
      assert.deepEqual(res, { ok: false, reason: 'diff-failed' })
      assert.equal(git(r.cwd, 'rev-parse', 'HEAD').stdout.trim(), head)
      assert.equal(readFileSync(join(r.cwd, 'app.ts'), 'utf8'), 'x\n')
      assert.deepEqual(readdirSync(r.wtRoot), [])
    }
  })

  it('medium — 기록 파일: ENOENT 만 빈 기록 · 그 밖 읽기 오류·필수 칸 형식 이상은 던진다(state-unreadable)', async (t) => {
    const d = mkdtempSync(join(tmpdir(), 'retro-st2-')); t.after(() => rmSync(d, { recursive: true, force: true }))
    const file = join(d, 'epic-retro.json')
    assert.deepEqual(readRetroState(file), {})
    assert.deepEqual(readRetroState(join(d, 'no-dir', 'epic-retro.json')), {})
    mkdirSync(file) // 있지만 읽을 수 없다(폴더) — 없음으로 읽으면 상한이 풀린다
    assert.throws(() => readRetroState(file))
    rmSync(file, { recursive: true })
    const D = '2026-12-21'
    for (const ok of [{}, { 1: { attempts: 0, last: D } }, { 16: { attempts: 2, last: D, doneAt: D, sha: 'abc' }, daily: { date: D, runs: 1 } }]) {
      writeFileSync(file, JSON.stringify(ok)); assert.deepEqual(readRetroState(file), ok)
    }
    const bads = [
      { daily: null }, { daily: [] }, { daily: { runs: 1 } }, { daily: { date: D } }, { daily: { date: 20261221, runs: 1 } },
      { daily: { date: D, runs: '1' } }, { daily: { date: D, runs: -1 } }, { daily: { date: D, runs: 1.5 } },
      { 1: null }, { 1: 3 }, { 1: [] }, { 1: {} }, { 1: { attempts: 1 } }, { 1: { last: D } },
      { 1: { attempts: '1', last: D } }, { 1: { attempts: -1, last: D } }, { 1: { attempts: 1, last: 5 } },
    ]
    for (const bad of bads) { writeFileSync(file, JSON.stringify(bad)); assert.throws(() => readRetroState(file), JSON.stringify(bad)) }
    // 형식이 이상한 기록이면 회고만 건너뛴다(작업자를 띄우지 않는다)
    writeFileSync(file, JSON.stringify({ daily: { date: D, runs: 'x' } }))
    let runs = 0
    const res = await runEpicRetro({ cfg: { retro: { daily: { enabled: true } } }, today: D, trigger: 'daily', deps: { readSprint: () => SPRINT, now: () => new Date(2026, 11, 21, 10, 0), readState: () => readRetroState(file), writeState: () => { throw new Error('쓰면 안 된다') }, run: () => { runs++; return { ok: true } } } })
    assert.equal(res.ran, false); assert.match(res.why, /^state-unreadable/); assert.equal(runs, 0)
  })
})

describe('retroSkillReady — 실제 git', () => {
  it('HEAD 에 실린 스킬만 인정(임시 워크트리는 추적 파일만 담는다) · 사용자 폴더 스킬 인정 · 확인 실패는 통과', async (t) => {
    const r = repo(t)
    assert.equal(retroSkillReady({ cwd: r.cwd }), false)
    const dir = join(r.cwd, '.claude', 'skills', 'bmad-retrospective')
    mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'SKILL.md'), '# s\n')
    assert.equal(retroSkillReady({ cwd: r.cwd }), false, '미추적 스킬은 작업자 워크트리에 안 보인다')
    git(r.cwd, 'add', '-A'); git(r.cwd, 'commit', '-q', '-m', 'skill')
    assert.equal(retroSkillReady({ cwd: r.cwd }), true)
    const s = repo(t)
    const home = join(s.cwd, '..', 'home-claude')
    mkdirSync(join(home, 'skills', 'bmad-retrospective'), { recursive: true }); writeFileSync(join(home, 'skills', 'bmad-retrospective', 'SKILL.md'), '# s\n')
    assert.equal(retroSkillReady({ cwd: s.cwd, userDirs: [undefined, home] }), true)
    assert.equal(retroSkillReady({ cwd: join(s.cwd, '..', 'no-such-repo') }), true, 'git 이 실패하면 모름 = 막지 않는다')
  })
})
