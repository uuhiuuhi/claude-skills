// 에픽 회고 러너 이관(👤 2026-12-11) — 고르기·마감·지시문·판정·실행 순서 + 임시 저장소로 임시 워크트리 흐름 실측.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildRetroPrompt, deadlineOk, epicsDueForRetro, judgeRetroChanges, pickRetro, retroConfig, retroInWorktree, runEpicRetro, sprintOnlyRetroChanged } from './epic-retro.mjs'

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
