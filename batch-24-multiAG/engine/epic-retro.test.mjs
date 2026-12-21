// 에픽 회고 러너 이관(👤 2026-12-11) — 고르기·마감·지시문·판정·실행 순서 + 임시 저장소로 임시 워크트리 흐름 실측.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildRetroPrompt, dailyRuns, deadlineOk, epicsDueForRetro, judgeRetroChanges, pickRetro, retroConfig, retroInWorktree, retroSkillReady, runEpicRetro, sprintOnlyRetroChanged } from './epic-retro.mjs'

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
  it('전부 정확히 done 이고 회고가 done 이 아닌 에픽만 — 진행 중·스토리 0건·deferred 섞임·이미 회고는 뺀다', () => {
    assert.deepEqual(epicsDueForRetro(SPRINT), [1, 16])
  })
})

describe('pickRetro · deadlineOk · retroConfig', () => {
  it('시도 상한·오늘 이미 시도한 에픽은 건너뛴다', () => {
    assert.equal(pickRetro([1, 16], {}, { today: '2026-12-11' }), 1)
    assert.equal(pickRetro([1, 16], { 1: { attempts: 1, last: '2026-12-11' } }, { today: '2026-12-11' }), 16)
    assert.equal(pickRetro([1, 16], { 1: { attempts: 2 }, 16: { attempts: 2 } }, { today: '2026-12-11' }), null)
  })
  it('자정까지 상한+10분이 안 남으면 시작하지 않는다', () => {
    assert.equal(deadlineOk(new Date(2026, 11, 11, 23, 30), 25), false)
    assert.equal(deadlineOk(new Date(2026, 11, 11, 23, 20), 25), true)
  })
  it('기본 켜짐 · enabled:false 로 끈다', () => {
    assert.equal(retroConfig({}).enabled, true)
    assert.equal(retroConfig({ retro: { enabled: false } }).enabled, false)
    assert.equal(retroConfig({ retro: { model: 'sonnet' } }).model, 'sonnet')
  })
})

describe('buildRetroPrompt', () => {
  it('비대화형 · git 금지 · 쓰는 세 곳 · 회고 줄 하나만 · 스토리 등재 금지', () => {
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
  it('다른 에픽 회고 줄·done 아닌 값·줄 추가는 거부', () => {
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
  it('허용 밖 파일 · 삭제는 거부', () => {
    assert.deepEqual(judgeRetroChanges([...ok, { status: 'M', path: 'src/app.ts' }], opt).outside, ['M src/app.ts'])
    assert.equal(judgeRetroChanges([{ status: 'A', path: doc }, { status: 'D', path: `${ART}/sprint-status.yaml` }], opt).reason, 'outside-allowed')
    assert.equal(judgeRetroChanges([...ok, { status: 'D', path: `${ART}/DECISIONS-INBOX.md` }].slice(1), opt).reason, 'outside-allowed')
  })
  it('다른 날짜·다른 에픽 문서도 허용 밖', () => {
    assert.equal(judgeRetroChanges([{ status: 'A', path: `${ART}/epic-15-retro-2026-12-11.md` }, ok[1]], opt).reason, 'outside-allowed')
  })
  it('문서 없음 · 상태표 안 바뀜 · 상태표 다른 줄 변경은 실패', () => {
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
  it('정상 — 앞 에픽 1건 · 성공이면 doneAt', () => {
    const { deps, log } = mk()
    const r = runEpicRetro({ today, deps })
    assert.deepEqual([r.ran, r.ok, r.epic, r.sha], [true, true, 1, 'abc'])
    assert.equal(log.state['1'].doneAt, today)
  })
  it('사전 점검(고정판)이 막으면 시도를 소모하지 않는다', () => {
    const { deps, log } = mk({ preflight: () => { throw new Error('pin differs') } })
    assert.match(runEpicRetro({ today, deps }).why, /^preflight/)
    assert.equal(log.state, null); assert.equal(log.runs.length, 0)
  })
  it('자정 근처·꺼짐·dry-run 은 아무것도 안 한다', () => {
    const { deps, log } = mk({ now: () => new Date(2026, 11, 11, 23, 40) })
    assert.equal(runEpicRetro({ today, deps }).why, 'near-midnight')
    assert.equal(runEpicRetro({ today, deps, cfg: { retro: { enabled: false } } }).why, 'disabled')
    assert.equal(runEpicRetro({ today, deps, dryRun: true }).why, 'dry-run')
    assert.equal(log.runs.length, 0)
  })
  it('실패도 시도 1회로 센다', () => {
    const { deps, log } = mk({ run: () => ({ ok: false, reason: 'worker-exit-1' }) })
    assert.equal(runEpicRetro({ today, deps }).reason, 'worker-exit-1')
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
  it('정상 — 허용 파일만 커밋 · 새 로그는 빠짐 · 러너 갈래 fast-forward · 임시 워크트리 정리', (t) => {
    const r = repo(t)
    writeFileSync(join(r.cwd, 'app.ts'), 'someone else\n') // 본 트리의 남의 변경은 그대로 남아야 한다
    const res = retroInWorktree(args(r, good))
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(git(r.cwd, 'rev-parse', 'HEAD').stdout.trim(), res.sha)
    assert.deepEqual(git(r.cwd, 'show', '--name-only', '--format=', 'HEAD').stdout.trim().split('\n').sort(), [`${ART}/epic-16-retro-2026-12-11.md`, `${ART}/sprint-status.yaml`])
    assert.equal(readFileSync(join(r.cwd, 'app.ts'), 'utf8'), 'someone else\n')
    assert.equal(git(r.cwd, 'worktree', 'list').stdout.trim().split('\n').length, 1)
  })
  it('허용 밖을 건드리면 커밋 없이 버림 · 본 트리·HEAD 그대로', (t) => {
    const r = repo(t)
    const head = git(r.cwd, 'rev-parse', 'HEAD').stdout.trim()
    const res = retroInWorktree(args(r, (dir) => { good(dir); writeFileSync(join(dir, 'app.ts'), 'hacked\n'); return { code: 0 } }))
    assert.equal(res.reason, 'outside-allowed')
    assert.equal(git(r.cwd, 'rev-parse', 'HEAD').stdout.trim(), head)
    assert.equal(readFileSync(join(r.cwd, 'app.ts'), 'utf8'), 'x\n')
    assert.equal(existsSync(r.wtRoot) ? git(r.cwd, 'worktree', 'list').stdout.trim().split('\n').length : 1, 1)
  })
  it('작업자가 git 으로 커밋하면 거부', (t) => {
    const r = repo(t)
    const res = retroInWorktree(args(r, (dir) => { good(dir); git(dir, 'add', '-A'); git(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'sneak'); return { code: 0 } }))
    assert.equal(res.reason, 'worker-touched-git')
  })
  it('작업자 실패 · 러너 갈래 아님은 거부', (t) => {
    const r = repo(t)
    assert.equal(retroInWorktree(args(r, () => ({ code: 1 }))).reason, 'worker-exit-1')
    git(r.cwd, 'switch', '-q', '-c', 'main')
    assert.match(retroInWorktree(args(r, good)).reason, /^not-on-runner-branch/)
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

  it('설정 — 기본 꺼짐 · enabled:true 만 켬 · 상한 기본 1 · 잘못된 상한은 1', () => {
    assert.deepEqual(retroConfig({}).daily, { enabled: false, max: 1 })
    assert.deepEqual(retroConfig({ retro: { daily: {} } }).daily, { enabled: false, max: 1 })
    assert.deepEqual(retroConfig({ retro: { daily: { enabled: 'yes' } } }).daily, { enabled: false, max: 1 })
    assert.deepEqual(retroConfig({ retro: { daily: { enabled: true, max: 3 } } }).daily, { enabled: true, max: 3 })
    assert.equal(retroConfig({ retro: { daily: { enabled: true, max: 0 } } }).daily.max, 1)
    assert.equal(retroConfig({ retro: { daily: { enabled: true, max: 'x' } } }).daily.max, 1)
  })

  it('꺼짐 = 종전 그대로 — 편성 있는 라운드(daily)는 아무것도 읽지도 쓰지도 않고, 유휴 경로는 일일 기록 없이 슬롯마다 1건', () => {
    const w = sim({ readSprint: () => { w.reads = (w.reads ?? 0) + 1; return MANY } })
    for (const cfg of [{}, { retro: { daily: { enabled: false } } }]) {
      const r = runEpicRetro({ cfg, today: D1, trigger: 'daily', deps: w.deps })
      assert.deepEqual(r, { ran: false, why: 'daily-off' })
    }
    assert.deepEqual([w.reads ?? 0, w.writes, w.runs.length], [0, 0, 0])
    // 유휴 경로 — 같은 날 세 번 불러도 세 에픽이 돈다(종전: 하루 상한 없음) · 기록 파일에 daily 칸이 생기지 않는다
    for (let i = 0; i < 3; i++) assert.equal(runEpicRetro({ cfg: {}, today: D1, deps: w.deps }).ran, true)
    assert.deepEqual(w.runs, [1, 2, 3])
    assert.equal('daily' in w.state, false)
    assert.deepEqual(Object.keys(w.state), ['1', '2', '3'])
  })

  it('켜짐 + 편성 있음 = 하루 1건 · 같은 날 여러 라운드(같은 프로세스·다른 슬롯)에서도 상한 준수', () => {
    const w = sim()
    const first = w.call('daily')
    assert.deepEqual([first.ran, first.ok, first.epic], [true, true, 1])
    assert.deepEqual(w.state.daily, { date: D1, runs: 1 })
    for (let round = 2; round <= 6; round++) assert.deepEqual(w.call('daily'), { ran: false, why: 'daily-cap' })
    assert.deepEqual(w.runs, [1])
    assert.equal(w.state['2'], undefined) // 상한에 걸린 라운드는 다른 에픽의 시도를 소모하지 않는다
  })

  it('두 경로가 같은 기록을 쓴다 — 하루 1회 경로가 돌았으면 유휴 경로는 안 돌고, 그 반대도', () => {
    const a = sim()
    assert.equal(a.call('daily').ran, true)
    assert.deepEqual(a.call('idle'), { ran: false, why: 'daily-cap' })
    const b = sim()
    assert.equal(b.call('idle').ran, true)
    assert.deepEqual(b.state.daily, { date: D1, runs: 1 })
    assert.deepEqual(b.call('daily'), { ran: false, why: 'daily-cap' })
    assert.deepEqual(b.call('idle'), { ran: false, why: 'daily-cap' })
    assert.deepEqual([a.runs, b.runs], [[1], [1]])
  })

  it('날짜가 바뀌면 다시 1건 — 다음 에픽으로', () => {
    const w = sim()
    w.call('daily', D1); w.call('daily', D1)
    const r = w.call('daily', D2)
    assert.deepEqual([r.ran, r.epic], [true, 2])
    assert.deepEqual(w.state.daily, { date: D2, runs: 1 })
    assert.deepEqual(w.call('idle', D2), { ran: false, why: 'daily-cap' })
    assert.deepEqual(w.runs, [1, 2])
  })

  it('상한은 설정으로 늘린다(max 2) — 두 경로 합쳐 2건', () => {
    const w = sim()
    const cfg = { retro: { daily: { enabled: true, max: 2 } } }
    assert.equal(runEpicRetro({ cfg, today: D1, trigger: 'daily', deps: w.deps }).epic, 1)
    assert.equal(runEpicRetro({ cfg, today: D1, trigger: 'idle', deps: w.deps }).epic, 2)
    assert.equal(runEpicRetro({ cfg, today: D1, trigger: 'daily', deps: w.deps }).why, 'daily-cap')
    assert.deepEqual(w.state.daily, { date: D1, runs: 2 })
  })

  it('실패한 실행도 오늘 몫 1건 — 같은 날 다른 에픽으로 넘어가 작업자를 또 띄우지 않는다', () => {
    const w = sim({ run: (n) => { w.runs.push(n); return { ok: false, reason: 'worker-exit-1' } } })
    assert.equal(w.call('daily').reason, 'worker-exit-1')
    assert.equal(w.call('daily').why, 'daily-cap')
    assert.equal(w.call('idle').why, 'daily-cap')
    assert.deepEqual(w.runs, [1])
  })

  it('자정 제한 — 하루 1회 경로도 자정 근처엔 안 돌고 기록·시도를 쓰지 않는다', () => {
    const w = sim({ now: () => new Date(2026, 11, 21, 23, 40) })
    assert.deepEqual(w.call('daily'), { ran: false, why: 'near-midnight' })
    assert.deepEqual([w.writes, w.runs.length], [0, 0])
  })

  it('시도 상한·같은 날 같은 에픽 재시도 금지 유지', () => {
    const w = sim()
    w.state = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, { attempts: 2, last: '2026-12-01' }]))
    assert.deepEqual(w.call('daily'), { ran: false, why: 'all-attempted' })
    // 에픽 1 을 오늘 이미 시도(일일 기록은 어제 것) → 같은 에픽을 다시 고르지 않고 2 로
    const v = sim()
    v.state = { 1: { attempts: 1, last: D1 }, daily: { date: '2026-12-20', runs: 1 } }
    assert.equal(v.call('daily').epic, 2)
    assert.equal(v.state['1'].attempts, 1)
  })

  it('리허설(dry-run) 제외 — 기록도 쓰지 않는다 · retro.enabled:false 가 우선', () => {
    const w = sim()
    assert.deepEqual(w.call('daily', D1, { dryRun: true }), { ran: false, why: 'dry-run' })
    assert.deepEqual(w.call('idle', D1, { dryRun: true }), { ran: false, why: 'dry-run' })
    assert.deepEqual(runEpicRetro({ cfg: { retro: { enabled: false, daily: { enabled: true } } }, today: D1, trigger: 'daily', deps: w.deps }), { ran: false, why: 'disabled' })
    assert.deepEqual([w.writes, w.runs.length], [0, 0])
  })

  it('고정판 확인(preflight)이 막으면 시도·일일 기록 모두 소모하지 않는다', () => {
    const w = sim({ preflight: () => { throw new Error('pin differs') } })
    assert.match(w.call('daily').why, /^preflight/)
    assert.deepEqual([w.writes, w.runs.length], [0, 0])
  })

  it('스킬 없음 = 시도·일일 기록 비소모 · 스킬이 생기면 그날 바로 돈다 · 확인이 던지면 막지 않는다', () => {
    let ready = false
    const w = sim({ skillReady: () => ready })
    for (let i = 0; i < 5; i++) assert.deepEqual(w.call(i % 2 ? 'idle' : 'daily'), { ran: false, why: 'skill-missing' })
    assert.deepEqual([w.writes, w.runs.length, Object.keys(w.state).length], [0, 0, 0])
    ready = true
    assert.deepEqual([w.call('daily').epic, w.state['1'].attempts], [1, 1])
    const t = sim({ skillReady: () => { throw new Error('git 없음') } })
    assert.equal(t.call('daily').ran, true)
    // 꺼진 프로젝트의 유휴 경로도 같은 보호를 받는다(스킬 없이 시도만 소모하던 구조 수리)
    const off = sim({ skillReady: () => false })
    assert.deepEqual(runEpicRetro({ cfg: {}, today: D1, deps: off.deps }), { ran: false, why: 'skill-missing' })
    assert.equal(off.writes, 0)
  })

  it('깨진 일일 기록은 0건으로 본다', () => {
    assert.equal(dailyRuns({ daily: { date: D1, runs: 1 } }, D1), 1)
    assert.equal(dailyRuns({ daily: { date: D1, runs: 1 } }, D2), 0)
    for (const bad of [undefined, null, 'x', 3, { date: D1 }, { date: D1, runs: 'x' }, { date: D1, runs: -1 }]) assert.equal(dailyRuns({ daily: bad }, D1), 0)
  })

  it('작업자·실행부 예외는 호출부(runRetroStep)가 삼킨다 — 라운드를 멈추지 않는 배선(소스 대조)', () => {
    const src = readFileSync(new URL('./run-night.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
    // 하루 1회 호출은 try 안 · accountBoundary 뒤 · selectQueue 앞(스토리 작업자가 아직 없는 틈) · 유휴 호출은 그대로
    assert.match(src, /await accountBoundary\(\)[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*try \{ runRetroStep\('daily'\) \} catch \(e\) \{[^\n]*\}\n\s*const sel = await selectQueue\(\)\n\s*if \(!sel\) runRetroStep\(\) /)
    const step = src.slice(src.indexOf('function runRetroStep('), src.indexOf('// ⑥ 실행'))
    assert.match(step, /try \{\n\s*res = runEpicRetro\(\{\n\s*cfg: CFG, today: today\(\), dryRun, trigger,/)
    assert.match(step, /\} catch \(e\) \{\n\s*console\.log\(`⚠ 에픽 회고 단계 예외[^\n]*\n\s*return\n/)
    assert.match(step, /skillReady: \(\) => retroSkillReady\(/)
    assert.match(step, /res\.why === 'daily-off'/) // 꺼진 프로젝트는 라운드마다 한 글자도 더 찍지 않는다
    // 실행부(run)가 던져도 runEpicRetro 밖으로 나온 예외는 위 catch 가 받는다 — 시도는 이미 1회 기록
    const w = sim({ run: () => { throw new Error('boom') } })
    assert.throws(() => w.call('daily'), /boom/)
    assert.deepEqual([w.state['1'].attempts, w.state.daily.runs], [1, 1])
    assert.equal(w.call('daily').why, 'daily-cap')
  })
})

describe('retroSkillReady — 실제 git', () => {
  it('HEAD 에 실린 스킬만 인정(임시 워크트리는 추적 파일만 담는다) · 사용자 폴더 스킬 인정 · 확인 실패는 통과', (t) => {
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
