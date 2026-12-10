// 2026-12-09 BarosBid 러너 틈 사고 2건의 회귀 시험.
// (a) ops/lib.sh ROUND_DONE_MARK 가 run-night 의 라운드 구분 줄(「완주 — …」·「스토리 단위 STOP(…) — …」) 둘 다에 걸리는가
// (b) 회수 dev·qa 통과 뒤 열린 Patch 0 + in-progress 이면 review 로 올리고, 편성기가 「사람 게이트만 남음」으로 빼지 않는가
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { recoveryReviewPromotion } from './story-ledger.mjs'
import { plan } from './plan-queue.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

describe('(a) ROUND_DONE_MARK ↔ run-night 라운드 구분 줄', () => {
  const mark = /^ROUND_DONE_MARK="([^"]+)"/m.exec(readFileSync(join(HERE, '..', 'ops', 'lib.sh'), 'utf8'))?.[1]
  const src = readFileSync(join(HERE, 'run-night.mjs'), 'utf8')
  const line = src.split('\n').find((l) => l.includes('──── 라운드 ${round}'))
  it('lib.sh 에 표식이 있고 run-night 의 라운드 구분 줄이 하나 있다', () => {
    assert.ok(mark, 'ROUND_DONE_MARK 를 lib.sh 에서 못 읽었다')
    assert.ok(line, 'run-night.mjs 의 라운드 구분 console.log 를 못 찾았다')
  })
  it('완주·스토리 단위 STOP 두 갈래가 같은 줄에서 같은 꼬리(표식)로 끝난다', () => {
    assert.match(line, /스토리 단위 STOP/)
    assert.match(line, /'완주'/)
    assert.ok(line.includes('} — ' + mark), `표식 「${mark}」가 두 갈래 공통 꼬리가 아니다: ${line.trim()}`)
  })
  it('표식에 한쪽 갈래 낱말(완주·STOP)이 들어 있지 않다', () => {
    assert.doesNotMatch(mark, /완주|STOP/)
  })
})

const story = ({ status = 'in-progress', tasks = '- [x] T1 끝', findings = '', head = '' } = {}) =>
  ['# 스토리', head, `Status: ${status}`, '', '## Tasks / Subtasks', tasks, '', '### Review Findings', findings, '', '### File List', '- `src/a.ts`', '', '## Dev Notes', ''].join('\n')
const GATE = '- [ ] 👤 사람 게이트(단계 B · 러너 제외) B1. 개발 DB 적용'

describe('(b) recoveryReviewPromotion — 회수 dev 뒤 상태 승격 판정', () => {
  it('열린 Patch 0 + in-progress → review (사람 게이트 줄만 남은 실사고 모양 포함)', () => {
    assert.equal(recoveryReviewPromotion(story({ findings: '- [x] [Review][Patch][high] 고침' }), 'in-progress'), 'review')
    assert.equal(recoveryReviewPromotion(story({ tasks: '- [x] T1 끝\n' + GATE, findings: '- [x] [Review][Patch][high] 고침' }), 'in-progress'), 'review')
  })
  it('열린 Patch 가 남으면 그대로(굵게 표기 포함)', () => {
    assert.equal(recoveryReviewPromotion(story({ findings: '- [ ] [Review][Patch][high] 남음' }), 'in-progress'), null)
    assert.equal(recoveryReviewPromotion(story({ findings: '- [ ] **[Review][Patch][medium] 남음**' }), 'in-progress'), null)
  })
  it('BLOCKED-ON-HUMAN 표식 · 열린 Decision · 미완 기계 Task 가 있으면 그대로', () => {
    assert.equal(recoveryReviewPromotion(story({ head: 'BLOCKED-ON-HUMAN: 운영 키 필요', tasks: '- [x] T1\n' + GATE }), 'in-progress'), null)
    assert.equal(recoveryReviewPromotion(story({ findings: '- [ ] [Review][Decision] 문구 (가)/(나)' }), 'in-progress'), null)
    assert.equal(recoveryReviewPromotion(story({ tasks: '- [ ] T2 미완' }), 'in-progress'), null)
  })
  it('in-progress 가 아니면 손대지 않는다', () => {
    for (const s of ['review', 'done', 'ready-for-dev', 'backlog']) assert.equal(recoveryReviewPromotion(story({ status: s }), s), null)
  })
})

describe('(b) 편성기 — 승격 전후', () => {
  const run = (status) => {
    const root = mkdtempSync(join(tmpdir(), 'gap-fix-'))
    const art = join(root, '_bmad-output', 'implementation-artifacts')
    const planDir = join(root, '_bmad-output', 'planning-artifacts')
    const devDir = join(root, 'tools', 'dev-status')
    for (const d of [art, planDir, devDir]) mkdirSync(d, { recursive: true })
    writeFileSync(join(art, 'sprint-status.yaml'), `development_status:\n  2-1-a: ${status}\n`, 'utf8')
    writeFileSync(join(planDir, 'epics.md'), '', 'utf8')
    writeFileSync(join(art, 'DECISIONS-INBOX.md'), '# 결정 인박스\n', 'utf8')
    writeFileSync(join(devDir, 'mockup-verdicts.json'), JSON.stringify({ items: {} }), 'utf8')
    writeFileSync(join(art, '2-1-a.md'), story({ status, tasks: '- [x] T1 끝\n' + GATE, findings: '- [x] [Review][Patch][high] 고침' }), 'utf8')
    const config = { epicOrder: [2], parallelAllow: {}, dailyCap: 0, mockupGate: { marker: '새 화면', ruleId: 'UX-DR-27', mockupsDir: 'mockups', verdictsPath: 'tools/dev-status/mockup-verdicts.json' }, autonomy: { mode: 'full', maxReplansPerStory: 2, epicScope: 'all', mockups: 'ai-draft' } }
    return plan({ root, stateDir: mkdtempSync(join(tmpdir(), 'gap-fix-state-')), today: '2026-12-10', config }).queue
  }
  it('in-progress 로 남으면 「사람 게이트만 남음」으로 빠진다(사고 재현)', () => {
    assert.match(run('in-progress')._편성.excluded.find((e) => e.key === '2-1-a')?.why ?? '', /사람 게이트만 남음/)
  })
  it('review 로 올리면 마감 재검수로 편성된다', () => {
    const q = run('review')
    assert.deepEqual(q.batches.find((b) => b.stories.includes('2-1-a'))?.stages, ['review'], JSON.stringify(q._편성.excluded))
  })
})

describe('(b) promoteRecoveryToReview 보강(2026-12-10 sol 교차 검토)', () => {
  const src = readFileSync(join(HERE, 'runtime', 'auto-story-pipeline.mjs'), 'utf8')
  const body = src.slice(src.indexOf('function promoteRecoveryToReview'), src.indexOf('\n}\n', src.indexOf('function promoteRecoveryToReview')))
  it('전체 키 줄이 있으면 그 줄만 바꾼다 — 이웃 키 2-1-a-extra 보존', () => {
    const escaped = '2-1-a'
    const exactRe = new RegExp(`^(  ${escaped}:[ \\t]*)in-progress\\b`, 'm')
    const prefixRe = new RegExp(`^(  ${escaped}(?:-[^:\\r\\n]+)?:[ \\t]*)in-progress\\b`, 'm')
    const yaml = 'development_status:\n  2-1-a-extra: in-progress\n  2-1-a: in-progress\n'
    const re = exactRe.test(yaml) ? exactRe : prefixRe
    assert.equal(yaml.replace(re, (_, p) => `${p}review`), 'development_status:\n  2-1-a-extra: in-progress\n  2-1-a: review\n')
    assert.match(body, /exactRe\.test\(yaml\) \? exactRe : prefixRe/)
  })
  it('스토리 문서를 먼저 쓰고 sprint-status 를 나중에 쓴다', () => {
    assert.ok(body.indexOf('writeFileSync(sf') > 0 && body.indexOf('writeFileSync(sf') < body.indexOf('writeFileSync(sprint'))
  })
})
