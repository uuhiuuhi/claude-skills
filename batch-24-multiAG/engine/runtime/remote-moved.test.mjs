// 커밋 가드의 원격 ref 판정(remoteMoved) 동작 시험 — 2026-12-16 BarosBid 2-15 dev-repair exit 6 오탐.
// auto-story-pipeline.mjs 는 실행 즉시 배치를 도는 스크립트라 import 하지 않고, 함수 본문만 떼어 git 을 흉내 내 돌린다.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, 'auto-story-pipeline.mjs'), 'utf8').replace(/\r\n/g, '\n')
const body = src.match(/\nfunction remoteMoved\(before, after\) \{\n[\s\S]*?\n\}\n/)[0]

// local = 이 클론에 있는 커밋 · published = 실행 전 원격에 이미 있던 커밋에서 닿는 커밋(rev-list --not known 이 비는 것)
function judge(before, after, { local = [], published = [], own = 'auto/2026-12-16' } = {}) {
  const git = (args) => {
    if (args[0] === 'cat-file') return { code: local.includes(args[2].replace('^{commit}', '')) ? 0 : 1, out: '' }
    if (args[0] === 'rev-list') return { code: 0, out: published.includes(args[2]) ? '' : `${args[2]}\n` }
    throw new Error(`unexpected git ${args.join(' ')}`)
  }
  return new Function('git', 'currentBranch', 'branchName', `${body}\nreturn remoteMoved;`)(git, () => own, own)(before, after)
}
const snap = (...refs) => ['remotes origin', ...refs.map(([sha, ref]) => `origin ${sha} refs/heads/${ref}`)].join('\n')
const OLD = [['aaa', 'auto/2026-12-11'], ['bbb', 'auto/2026-12-15-decisions-runner-feed'], ['m1', 'main']]

describe('remoteMoved — 워커가 낸 원격 변화만 STOP', () => {
  it('실행 전 조회 실패(!unreachable) 뒤 정상 목록 — 옛 갈래가 「새 ref」로 잡히지 않는다(2-15 오탐)', () => {
    const before = 'remotes origin\norigin !unreachable'
    assert.equal(!!judge(before, snap(...OLD, ['m2', 'main']), { local: ['aaa', 'bbb', 'm1'], published: [] }), false)
  })
  it('다른 창이 main 을 올림(이 클론에 없는 커밋) — STOP 아님', () => {
    assert.equal(!!judge(snap(...OLD), snap(['aaa', 'auto/2026-12-11'], ['bbb', 'auto/2026-12-15-decisions-runner-feed'], ['m2', 'main']), { local: ['aaa', 'bbb', 'm1'] }), false)
  })
  it('새 갈래가 이 클론에만 있던 미공개 커밋을 가리킴 — STOP', () => {
    assert.equal(!!judge(snap(...OLD), snap(...OLD, ['w1', 'sneak']), { local: ['aaa', 'bbb', 'm1', 'w1'], published: ['aaa', 'bbb', 'm1'] }), true)
  })
  it('러너 자기 갈래가 바뀜 — STOP', () => {
    assert.equal(!!judge(snap(...OLD, ['o1', 'auto/2026-12-16']), snap(...OLD, ['o2', 'auto/2026-12-16'])), true)
  })
  it('원격 이름 목록이 바뀜(sneak remote) — STOP', () => {
    assert.equal(!!judge(snap(...OLD), snap(...OLD).replace('remotes origin', 'remotes origin,sneak')), true)
  })
  it('실행 뒤 조회만 실패 — 기준이 있으니 종전대로(자기 갈래가 사라지면 STOP)', () => {
    const after = 'remotes origin\norigin !unreachable'
    assert.equal(!!judge(snap(...OLD), after), false)
    assert.equal(!!judge(snap(...OLD, ['o1', 'auto/2026-12-16']), after), true)
  })
  it('STOP 이유에 어느 ref 가 어떤 값에서 어떤 값으로 바뀌었는지 적는다(1-8 exit 6 진단)', () => {
    assert.equal(judge(snap(...OLD, ['o1aaaaaaa', 'auto/2026-12-16']), snap(...OLD, ['o2bbbbbbb', 'auto/2026-12-16'])), '자기 갈래 origin refs/heads/auto/2026-12-16 o1aaaaa → o2bbbbb')
    assert.match(judge(snap(...OLD), snap(...OLD, ['w1', 'sneak']), { local: ['aaa', 'bbb', 'm1', 'w1'], published: ['aaa', 'bbb', 'm1'] }), /^새 ref origin refs\/heads\/sneak → w1\(.*실행 전 ref 3개\)$/)
    assert.equal(judge(snap(...OLD), snap(...OLD)), '')
  })
})
