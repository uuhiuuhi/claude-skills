// 에픽 회고 러너 이관(👤 2026-12-11) — 고르기·지시문·바뀐 파일 판정·실행 흐름(실제 프로세스 없음).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildRetroPrompt, epicsDueForRetro, judgeRetroChanges, pickRetro, retroConfig, runEpicRetro } from './epic-retro.mjs'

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
  '  epic-16: done',
  '  16-1-a: done  # ⏸ 러너 편성 제외(대화형 창 전담)',
  '  epic-16-retrospective: optional',
].join('\n')

describe('epicsDueForRetro', () => {
  it('전부 done 이고 회고가 done 이 아닌 에픽만 — 스토리 0건·진행 중·이미 회고는 뺀다', () => {
    assert.deepEqual(epicsDueForRetro(SPRINT), [1, 16])
  })
})

describe('pickRetro', () => {
  it('시도 상한·오늘 이미 시도한 에픽은 건너뛴다', () => {
    assert.equal(pickRetro([1, 16], {}, { today: '2026-12-11' }), 1)
    assert.equal(pickRetro([1, 16], { 1: { attempts: 1, last: '2026-12-11' } }, { today: '2026-12-11' }), 16)
    assert.equal(pickRetro([1, 16], { 1: { attempts: 2, last: '2026-12-01' }, 16: { attempts: 2 } }, { today: '2026-12-11' }), null)
  })
})

describe('retroConfig', () => {
  it('기본 켜짐 · enabled:false 로 끈다', () => {
    assert.equal(retroConfig({}).enabled, true)
    assert.equal(retroConfig({ retro: { enabled: false } }).enabled, false)
    assert.equal(retroConfig({ retro: { model: 'sonnet' } }).model, 'sonnet')
  })
})

describe('buildRetroPrompt', () => {
  it('비대화형 · 커밋 금지 · 쓰는 세 곳 · 스토리 등재 금지가 들어 있다', () => {
    const p = buildRetroPrompt(16, { today: '2026-12-11' })
    assert.match(p, /^\/bmad-retrospective 16/)
    assert.match(p, /\[비대화형\]/)
    assert.match(p, /commit·push 절대 금지/)
    assert.match(p, /epic-16-retro-2026-12-11\.md/)
    assert.match(p, /epic-16-retrospective:/)
    assert.match(p, /DECISIONS-INBOX\.md/)
    assert.match(p, /스토리·에픽 등재는 하지 않는다/)
  })
})

describe('judgeRetroChanges', () => {
  const opt = { n: 16, today: '2026-12-11' }
  const doc = `${ART}/epic-16-retro-2026-12-11.md`
  it('허용 셋 안 + 문서·상태표 있으면 통과', () => {
    assert.equal(judgeRetroChanges([doc, `${ART}/sprint-status.yaml`, `${ART}/DECISIONS-INBOX.md`], opt).ok, true)
  })
  it('허용 밖 파일(코드)이 있으면 거부', () => {
    const j = judgeRetroChanges([doc, `${ART}/sprint-status.yaml`, 'src/app.ts'], opt)
    assert.equal(j.ok, false); assert.deepEqual(j.outside, ['src/app.ts'])
  })
  it('다른 날짜·다른 에픽 문서도 허용 밖', () => {
    assert.equal(judgeRetroChanges([`${ART}/epic-15-retro-2026-12-11.md`, `${ART}/sprint-status.yaml`], opt).reason, 'outside-allowed')
  })
  it('회고 문서 없음 · 상태표 안 바뀜은 실패', () => {
    assert.equal(judgeRetroChanges([`${ART}/sprint-status.yaml`], opt).reason, 'no-retro-doc')
    assert.equal(judgeRetroChanges([doc], opt).reason, 'sprint-not-updated')
  })
})

function fakeDeps({ dirtyBefore = [], after = [], code = 0, commitOk = true } = {}) {
  const log = { prompts: [], commits: [], discarded: [], state: null }
  let ran = false
  return {
    log,
    deps: {
      readSprint: () => SPRINT,
      readState: () => ({}),
      writeState: (s) => { log.state = JSON.parse(JSON.stringify(s)) },
      runWorker: (p) => { ran = true; log.prompts.push(p); return { code, timedOut: false } },
      changedFiles: () => (ran ? (log.discarded.length ? [] : after) : dirtyBefore),
      discard: (f) => { log.discarded.push(...f) },
      commit: (files, msg) => { log.commits.push({ files, msg }); return commitOk ? { ok: true, sha: 'abc123' } : { ok: false, error: 'x' } },
    },
  }
}

describe('runEpicRetro', () => {
  const today = '2026-12-11'
  const good = [`${ART}/epic-1-retro-${today}.md`, `${ART}/sprint-status.yaml`]
  it('정상 — 가장 앞 에픽 1건 · 허용 파일만 커밋 · 상태에 doneAt', () => {
    const { deps, log } = fakeDeps({ after: good })
    const r = runEpicRetro({ today, deps })
    assert.deepEqual([r.ran, r.ok, r.epic, r.sha], [true, true, 1, 'abc123'])
    assert.equal(log.prompts.length, 1)
    assert.deepEqual(log.commits[0].files, good)
    assert.equal(log.state['1'].doneAt, today)
  })
  it('시작 전 트리가 지저분하면 돌지 않는다', () => {
    const { deps, log } = fakeDeps({ dirtyBefore: ['src/x.ts'] })
    assert.equal(runEpicRetro({ today, deps }).why, 'dirty-tree')
    assert.equal(log.prompts.length, 0)
  })
  it('허용 밖을 건드리면 커밋 없이 되돌린다', () => {
    const { deps, log } = fakeDeps({ after: [...good, 'src/x.ts'] })
    const r = runEpicRetro({ today, deps })
    assert.equal(r.ok, false); assert.equal(r.reason, 'outside-allowed')
    assert.equal(log.commits.length, 0); assert.equal(log.discarded.length, 3)
    assert.equal(log.state['1'].attempts, 1)
  })
  it('작업자 실패도 되돌리고 시도 1회로 센다', () => {
    const { deps, log } = fakeDeps({ after: good, code: 1 })
    const r = runEpicRetro({ today, deps })
    assert.equal(r.reason, 'worker-exit-1'); assert.equal(log.commits.length, 0); assert.equal(log.discarded.length, 2)
  })
  it('꺼져 있거나 dry-run 이면 아무것도 안 한다', () => {
    const { deps, log } = fakeDeps({ after: good })
    assert.equal(runEpicRetro({ today, deps, cfg: { retro: { enabled: false } } }).why, 'disabled')
    assert.equal(runEpicRetro({ today, deps, dryRun: true }).why, 'dry-run')
    assert.equal(log.prompts.length, 0)
  })
})
