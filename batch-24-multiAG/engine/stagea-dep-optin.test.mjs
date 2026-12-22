// 단계 A 완료 선행 인정 — 선택 기능(👤 2026-12-23 BarosBid 「인정 — 러너 다시 돌리기」 · 기본 꺼짐).
// BarosBid 기반 스토리(2-5·2-6·3-1·5-1·5-2·1-8)는 단계 A(로컬 구현·시험)를 끝냈지만 단계 B(사람 시험) 전이라
// in-progress 에 머물고, 거기 묶인 58건이 unresolved-dep 로 빠져 편성 0건이 됐다.
// 설정 `stageADoneSatisfiesDeps: true` + 지휘 창이 붙인 `⏸단계A완료(YYYY-MM-DD)` 표식만 근거로 선행 충족 처리한다.
// `⏸단계B(…)` 는 「단계 B 몫이 있다」일 뿐 단계 A 완료가 아니다(미착수 스토리에도 붙는다).
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { plan } from './plan-queue.mjs'
import { buildDag, validatePlan } from './plan-dag.mjs'
import { depSatisfaction, parseSprint, parseStageADone } from './story-ledger.mjs'

const BASE = Object.freeze({
  epicOrder: [1, 2],
  parallelAllow: {},
  dailyCap: 0,
  mockupGate: { marker: '새 화면', ruleId: 'UX-DR-27', mockupsDir: 'mockups', verdictsPath: 'tools/dev-status/mockup-verdicts.json' },
  autonomy: { mode: 'full', maxReplansPerStory: 2, epicScope: 'all', mockups: 'ai-draft' },
})
const ON = Object.freeze({ ...BASE, stageADoneSatisfiesDeps: true })

// 선행 2-5 = 단계 B 대기(BLOCKED-ON-HUMAN) · 후속 2-6 = 스토리 md 의 선행 줄 · 후속 2-7 = 상태표 ⏸선행 표식
const PRED_MD = '# Story 2.5\n\nStatus: in-progress\n\nBLOCKED-ON-HUMAN: 단계 B 사람 시험 대기(지휘 창)\n\n## Tasks\n\n- [x] 단계 A 구현\n\n### File List\n\n- `src/a.ts`\n\n## Dev Notes\n'
const SUCC_MD = '# Story 2.6\n\nStatus: ready-for-dev\n\n- **선행**: 2.5\n\n## Tasks\n\n- [ ] 구현\n\n### File List\n\n- `src/b.ts`\n\n## Dev Notes\n'

const run = (sprint, config = ON, stories = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'stagea-'))
  const art = join(root, '_bmad-output', 'implementation-artifacts')
  const planDir = join(root, '_bmad-output', 'planning-artifacts')
  const devDir = join(root, 'tools', 'dev-status')
  for (const d of [art, planDir, devDir]) mkdirSync(d, { recursive: true })
  writeFileSync(join(art, 'sprint-status.yaml'), 'development_status:\n' + Object.entries(sprint).map(([k, v]) => `  ${k}: ${v}`).join('\n') + '\n', 'utf8')
  for (const [k, md] of Object.entries(stories)) writeFileSync(join(art, k + '.md'), md, 'utf8')
  writeFileSync(join(planDir, 'epics.md'), '', 'utf8')
  writeFileSync(join(art, 'DECISIONS-INBOX.md'), '# 결정 인박스\n', 'utf8')
  writeFileSync(join(devDir, 'mockup-verdicts.json'), JSON.stringify({ items: {} }), 'utf8')
  const stateDir = mkdtempSync(join(tmpdir(), 'stagea-state-'))
  const q = plan({ root, stateDir, today: '2026-12-23', config }).queue
  const info = q._편성
  return {
    q,
    info,
    pick: (k) => info.picked.find((p) => p.key === k),
    ex: (k) => info.excluded.find((e) => e.key === k),
  }
}
const runWithEpics = (sprint, config, stories, epics) => {
  const root = mkdtempSync(join(tmpdir(), 'stagea-'))
  const art = join(root, '_bmad-output', 'implementation-artifacts')
  const planDir = join(root, '_bmad-output', 'planning-artifacts')
  const devDir = join(root, 'tools', 'dev-status')
  for (const d of [art, planDir, devDir]) mkdirSync(d, { recursive: true })
  writeFileSync(join(art, 'sprint-status.yaml'), 'development_status:\n' + Object.entries(sprint).map(([k, v]) => `  ${k}: ${v}`).join('\n') + '\n', 'utf8')
  for (const [k, md] of Object.entries(stories)) writeFileSync(join(art, k + '.md'), md, 'utf8')
  writeFileSync(join(planDir, 'epics.md'), epics, 'utf8')
  writeFileSync(join(art, 'DECISIONS-INBOX.md'), '# 결정 인박스\n', 'utf8')
  writeFileSync(join(devDir, 'mockup-verdicts.json'), JSON.stringify({ items: {} }), 'utf8')
  const q = plan({ root, stateDir: mkdtempSync(join(tmpdir(), 'stagea-state-')), today: '2026-12-23', config }).queue
  const info = q._편성
  return { q, info, pick: (k) => info.picked.find((p) => p.key === k), ex: (k) => info.excluded.find((e) => e.key === k) }
}
const STORIES = { '2-5-a': PRED_MD, '2-6-b': SUCC_MD }
const sprintWith = (predStatusAndMark) => ({
  '2-5-a': predStatusAndMark,
  '2-6-b': 'ready-for-dev',
  '2-7-c': 'backlog  # ⏸선행(2.5)',
})

describe('[단계A완료] 표식 읽기', () => {
  it('날짜가 든 표식만 읽고, 취소선·날짜 없음·⏸단계B 는 무효', () => {
    assert.equal(parseStageADone('# ⏸단계A완료~~취소~~(2026-12-23)'), null) // 취소선을 지워 붙인 가짜 표식
    assert.equal(parseStageADone('# ⏸단계B(예시 ⏸단계A완료(2026-12-23))'), null) // 다른 표식 괄호 안 인용
    assert.equal(parseStageADone('# ⏸단계A완료(2026-02-30)'), null) // 달력에 없는 날짜
    assert.equal(parseStageADone('# ~~⏸단계A완료(2026-12-23)'), null) // 닫히지 않은 취소선
    assert.equal(parseStageADone('# ~~⏸단계A완료(2026-12-20)~~ · ⏸단계A완료(2026-12-23)'), '2026-12-23') // 취소된 옛 표식 옆에 새 표식
    assert.equal(parseStageADone('# ~~옛 메모 )~~ (예시 ⏸단계A완료(2026-12-23))'), null) // 취소선 안 괄호가 인용 괄호를 상쇄하지 않는다
    assert.equal(parseStageADone('# ⏸단계B(사람 시험) · ⏸단계A완료(2026-12-23)'), '2026-12-23')
    assert.equal(parseStageADone('# ⏸ 단계A완료( 2026-12-23 )'), '2026-12-23')
    assert.equal(parseStageADone('# ~~⏸단계A완료(2026-12-23)~~'), null)
    assert.equal(parseStageADone('# ⏸단계A완료(지휘 창 확인)'), null)
    assert.equal(parseStageADone('# ⏸단계B(사람 시험)'), null)
  })
  it('켠 호출만 읽고, 표식이 없거나 꺼지면 종전 모양 그대로(stageADone 필드 없음)', () => {
    const on = { stageADone: true }
    assert.deepEqual(parseSprint('  2-5-a: in-progress # ⏸단계B(사람 시험)\n', on)[0].stageADone, undefined)
    assert.equal(parseSprint('  2-5-a: in-progress # ⏸단계A완료(2026-12-23)\n', on)[0].stageADone, '2026-12-23')
    assert.deepEqual(parseSprint('  2-5-a: in-progress # ⏸단계A완료(2026-12-23)\n'), [{ key: '2-5-a', status: 'in-progress', epic: 2 }]) // 꺼짐 = 진단 스냅숏도 종전 모양
  })
  it('CRLF 상태표도 LF 와 같은 결과', () => {
    const on = { stageADone: true }
    assert.equal(parseSprint('  2-5-a: in-progress # ⏸단계A완료(2026-12-23)\r\n  2-6-b: backlog\r\n', on)[0].stageADone, '2026-12-23')
  })
  it('같은 키의 마지막 줄이 읽지 못하는 상태값이면 앞 줄 표식을 쓰지 않는다', () => {
    const rows = parseSprint('  2-5-a: in-progress # ⏸단계A완료(2026-12-23)\n  2-5-a: deferred\n', { stageADone: true })
    assert.equal(rows[0].stageADone, undefined)
    assert.equal(parseSprint('  2-5-a: in-progress # ⏸단계A완료(2026-12-23)\n  2-5-a : deferred\n', { stageADone: true })[0].stageADone, undefined) // 쌍점 앞 공백도 같은 키
    const rows2 = parseSprint('  2-5-a: in-progress # ⏸단계A완료(2026-12-23)\n  2-5-a : ready-for-dev\n', { stageADone: true })
    assert.deepEqual(rows2.map((r) => [r.key, r.status, r.stageADone]), [['2-5-a', 'ready-for-dev', undefined]]) // 마지막 유효 행이 앞 표식을 덮는다
    assert.equal(parseSprint('  2-5-a : in-progress # ⏸단계A완료(2026-12-23)\n', { stageADone: true })[0].stageADone, '2026-12-23') // 쌍점 앞 공백 행의 표식도 읽는다
  })
  it('상태값 전체와 주석 경계를 본다 — in-progress-paused · in-progress# 은 무효', () => {
    const on = { stageADone: true }
    assert.equal(parseSprint('  2-5-a: in-progress-paused # ⏸단계A완료(2026-12-23)\n', on)[0].stageADone, undefined)
    assert.equal(parseSprint('  2-5-a: in-progress# ⏸단계A완료(2026-12-23)\n', on)[0].stageADone, undefined)
  })
  it('공용 판정 — 꺼짐이면 stageA 가 비고, 켜짐이면 in-progress·review 만', () => {
    const rows = parseSprint([
      '  1-1-a: in-progress # ⏸단계A완료(2026-12-23)',
      '  1-2-b: review # ⏸단계A완료(2026-12-23)',
      '  1-3-c: ready-for-dev # ⏸단계A완료(2026-12-23)',
      '  1-4-d: backlog # ⏸단계A완료(2026-12-23)',
      '  1-5-e: done',
    ].join('\n'), { stageADone: true })
    assert.deepEqual(depSatisfaction(rows, { auto: true }).stageA, [])
    assert.deepEqual(depSatisfaction(rows, { auto: true, stageADone: true }).stageA.map((s) => s.key), ['1-1-a', '1-2-b']) // full 의 review 는 base 와 겹쳐도 표식 근거로 남는다
    assert.deepEqual(depSatisfaction(rows, { auto: false, stageADone: true }).stageA.map((s) => s.key), ['1-1-a', '1-2-b'])
    assert.deepEqual(depSatisfaction(rows, { auto: false, stageADone: true }).base, ['1-5-e'])
  })
})

describe('[단계A완료] 편성기 — (가)~(마)', () => {
  it('(가) 표식 + 선행에 BLOCKED-ON-HUMAN → 뒤 스토리 충족 · 선행 자신은 편성 제외 · 편성 기록 한 줄', () => {
    const r = run(sprintWith('in-progress  # ⏸단계B(사람 시험) · ⏸단계A완료(2026-12-23)'), ON, STORIES)
    assert.ok(r.pick('2-6-b'), JSON.stringify(r.info.excluded)) // 스토리 md 선행 줄 → 검증기 경로
    assert.ok(r.pick('2-7-c'), JSON.stringify(r.info.excluded)) // 상태표 ⏸선행 표식 → 후보 선정 경로
    assert.equal(r.pick('2-5-a'), undefined)
    assert.match(r.ex('2-5-a').why, /사람 질문 대기: BLOCKED-ON-HUMAN/)
    assert.ok(r.info.notes.includes('선행 2-5 는 단계A 완료 표식(2026-12-23) — 선택 기능으로 충족 처리(stageADoneSatisfiesDeps · 뒤 스토리 2-6·2-7)'), JSON.stringify(r.info.notes))
    assert.deepEqual(r.info.stageADone, [{ key: '2-5-a', date: '2026-12-23', usedBy: ['2-6-b', '2-7-c'] }])
    assert.ok(r.q.validation.warnings.some((w) => w.code === 'dep-stage-a' && w.key === '2-6-b'), JSON.stringify(r.q.validation))
    assert.ok(!r.q.validation.errors.some((e) => e.code === 'unresolved-dep'), JSON.stringify(r.q.validation.errors))
  })
  it('(나) 표식 없음 + ⏸단계B 만 → 미충족', () => {
    const r = run(sprintWith('in-progress  # ⏸단계B(사람 시험)'), ON, STORIES)
    assert.equal(r.pick('2-6-b'), undefined)
    assert.match(r.ex('2-6-b').why, /선행 2-5 이 done 이 아닌데/)
    assert.equal(r.pick('2-7-c'), undefined)
    assert.match(r.ex('2-7-c').why, /① 선행 대기: 2-5/)
    assert.ok(!r.info.notes.some((n) => /단계A 완료 표식/.test(n)))
  })
  it('(다) 표식이 취소선 → 미충족', () => {
    const r = run(sprintWith('in-progress  # ⏸단계B(사람 시험) · ~~⏸단계A완료(2026-12-23)~~'), ON, STORIES)
    assert.equal(r.pick('2-6-b'), undefined)
    assert.equal(r.pick('2-7-c'), undefined)
    assert.equal(r.ex('2-7-c').cls, 1)
  })
  it('(라) 미착수(ready-for-dev·backlog) + 표식 → 미충족', () => {
    for (const st of ['ready-for-dev', 'backlog']) {
      // 선행 자신은 BLOCKED 로 빠진다(같은 계획에서 먼저 돌아 풀리는 종전 경로와 섞이지 않게)
      const r = run(sprintWith(st + '  # ⏸단계B(사람 시험) · ⏸단계A완료(2026-12-23)'), ON, STORIES)
      assert.equal(r.pick('2-5-a'), undefined, st)
      assert.equal(r.pick('2-6-b'), undefined, st)
      assert.equal(r.pick('2-7-c'), undefined, st)
      assert.match(r.ex('2-7-c').why, /① 선행 대기: 2-5/, st)
      assert.ok(!r.info.notes.some((n) => /단계A 완료 표식/.test(n)), st)
    }
  })
  it('(마) 설정 꺼짐 → 표식이 있어도 지금과 완전히 같다', () => {
    const marked = run(sprintWith('in-progress  # ⏸단계B(사람 시험) · ⏸단계A완료(2026-12-23)'), BASE, STORIES)
    const plain = run(sprintWith('in-progress  # ⏸단계B(사람 시험)'), BASE, STORIES)
    assert.equal(marked.pick('2-6-b'), undefined)
    assert.equal(marked.pick('2-7-c'), undefined)
    assert.deepEqual(marked.info.picked, plain.info.picked)
    assert.deepEqual(marked.info.excluded, plain.info.excluded)
    assert.deepEqual(marked.info.notes, plain.info.notes)
    assert.deepEqual(marked.q.validation, plain.q.validation)
    assert.deepEqual(marked.q.batches, plain.q.batches)
    assert.equal('stageADone' in marked.info, false)
    // 설정 값이 true 가 아니면(문자열 'true' 등) 꺼짐과 같다
    const typo = run(sprintWith('in-progress  # ⏸단계B(사람 시험) · ⏸단계A완료(2026-12-23)'), { ...BASE, stageADoneSatisfiesDeps: 'true' }, STORIES)
    assert.deepEqual(typo.info.excluded, plain.info.excluded)
  })
  it('guarded 모드에서는 review + 표식도 충족(full 은 review 가 원래 충족)', () => {
    const guarded = { ...ON, dailyCap: 30, autonomy: undefined }
    const r = run({ '2-5-a': 'review  # ⏸단계A완료(2026-12-23)', '2-7-c': 'backlog  # ⏸선행(2.5)' }, guarded)
    assert.equal(r.ex('2-7-c'), undefined, JSON.stringify(r.info.excluded))
  })
})

describe('[단계A완료] 검증기 — 같은 잣대', () => {
  const dagOf = () => buildDag({ stories: [{ key: '2-6-b', epic: 2, kind: 'new', files: [], deps: ['2-5'] }] })
  const planOf = { batches: [{ stories: ['2-6-b'], stages: ['create', 'dev', 'review'] }] }
  it('stageADoneKeys 에 든 선행은 충족 + 경고 dep-stage-a', () => {
    const v = validatePlan(planOf, dagOf(), { stageADoneKeys: ['2-5-a'] })
    assert.equal(v.ok, true, JSON.stringify(v.errors))
    assert.deepEqual(v.warnings.map((w) => w.code), ['dep-stage-a'])
  })
  it('넘기지 않으면 종전대로 unresolved-dep', () => {
    const v = validatePlan(planOf, dagOf(), {})
    assert.deepEqual(v.errors.map((e) => e.code), ['unresolved-dep'])
  })
})

describe('[단계A완료] sol 6.2 지적 회귀', () => {
  it('guarded + 켜짐: BLOCKED-ON-HUMAN 선행(review·표식)은 마감 재검수로 돌지 않고, 뒤 스토리는 풀린다', () => {
    const guarded = { ...ON, dailyCap: 30, autonomy: undefined }
    const pred = PRED_MD.replace('Status: in-progress', 'Status: review')
    const r = run({ '2-5-a': 'review  # ⏸단계B(사람 시험) · ⏸단계A완료(2026-12-23)', '2-7-c': 'backlog  # ⏸선행(2.5)' }, guarded, { '2-5-a': pred })
    assert.equal(r.pick('2-5-a'), undefined)
    assert.match(r.ex('2-5-a').why, /사람 질문 대기/)
    assert.ok(r.pick('2-7-c'), JSON.stringify(r.info.excluded))
  })
  it('guarded + 켜짐이라도 표식 없는 BLOCKED 스토리는 종전 그대로(새 제외는 표식 붙은 스토리만)', () => {
    const guarded = { ...ON, dailyCap: 30, autonomy: undefined }
    const pred = PRED_MD.replace('Status: in-progress', 'Status: review')
    const r = run({ '2-5-a': 'review' }, guarded, { '2-5-a': pred })
    assert.ok(r.pick('2-5-a'), JSON.stringify(r.info.excluded))
  })
  it('CRLF 상태표로도 (가)가 그대로', () => {
    const r = run({ '2-5-a': 'in-progress  # ⏸단계A완료(2026-12-23)\r', '2-7-c': 'backlog  # ⏸선행(2.5)\r' }, ON, { '2-5-a': PRED_MD })
    assert.ok(r.pick('2-7-c'), JSON.stringify(r.info.excluded))
  })
  it('full 의 review + 표식 선행이 같은 계획에 있어도 md 선행 후속이 dep-order 로 빠지지 않는다', () => {
    const pred = '# Story 2.5\n\nStatus: review\n\n## Tasks\n\n- [x] 단계 A\n\n### File List\n\n- `src/a.ts`\n\n## Dev Notes\n'
    const r = run({ '2-5-a': 'review  # ⏸단계A완료(2026-12-23)', '2-6-b': 'ready-for-dev' }, ON, { '2-5-a': pred, '2-6-b': SUCC_MD })
    assert.ok(r.pick('2-5-a'))
    assert.ok(r.pick('2-6-b'), JSON.stringify(r.q.validation.errors))
  })
  it('guarded + 켜짐이라도 미착수(ready-for-dev) + 표식 + BLOCKED 는 새 제외 대상이 아니다', () => {
    const guarded = { ...ON, dailyCap: 30, autonomy: undefined }
    const r = run({ '2-5-a': 'ready-for-dev  # ⏸단계A완료(2026-12-23)' }, guarded, { '2-5-a': PRED_MD.replace('Status: in-progress', 'Status: ready-for-dev') })
    assert.ok(!/사람 질문 대기/.test(r.ex('2-5-a')?.why ?? ''), JSON.stringify(r.info.excluded))
  })
  it('표식 선행 간선은 DAG 에서 빠진다 — 반대 방향 파일 순서와 맞물린 가짜 사이클로 둘 다 빠지지 않는다', () => {
    // 2-5(review) 가 표식 붙은 2-6(review) 을 선행으로 적고, 둘이 같은 파일 — 선행 간선 2-6→2-5 · 파일 간선 2-5→2-6
    const md = (n, dep) => '# Story 2.' + n + '\n\nStatus: review\n\n' + (dep ? '- **선행**: ' + dep + '\n\n' : '') + '## Tasks\n\n- [x] 끝\n\n### File List\n\n- `src/same.ts`\n\n## Dev Notes\n'
    const sprint = { '2-5-a': 'review', '2-6-b': 'review  # ⏸단계A완료(2026-12-23)' }
    const r = run(sprint, ON, { '2-5-a': md(5, '2.6'), '2-6-b': md(6) })
    assert.ok(!r.q.validation.errors.some((e) => e.code === 'cycle'), JSON.stringify(r.q.validation.errors))
    assert.ok(r.pick('2-5-a') && r.pick('2-6-b'), JSON.stringify(r.info.excluded))
    const dag = buildDag({ stories: [{ key: '2-5-a', epic: 2, deps: ['2-6'], files: ['src/same.ts'] }, { key: '2-6-b', epic: 2, files: ['src/same.ts'] }], satisfiedDeps: ['2-6-b'] })
    assert.deepEqual(dag.cycles, [])
    assert.deepEqual(dag.byKey.get('2-5-a').deps, ['2-6']) // 검증기용 선행 목록은 그대로
  })
  it('guarded + 꺼짐: 종전 그대로(BLOCKED 검사를 새로 하지 않는다)', () => {
    const guarded = { ...BASE, dailyCap: 30, autonomy: undefined }
    const pred = PRED_MD.replace('Status: in-progress', 'Status: review')
    const r = run({ '2-5-a': 'review  # ⏸단계A완료(2026-12-23)' }, guarded, { '2-5-a': pred })
    assert.ok(r.pick('2-5-a'), JSON.stringify(r.info.excluded))
  })
  it('검증 재시도에서 표식 선행이 빠져도 세 표기 경로가 같은 결과(md 선행 · ⏸선행 · 같은 파일 대기)', () => {
    const pred = '# Story 2.5\n\nStatus: review\n\n- **선행**: 9.9\n\n## Tasks\n\n- [x] 단계 A\n\n### File List\n\n- `src/a.ts`\n\n## Dev Notes\n'
    const epics = '### Story 2.8: 같은 파일\n\n기다림 = 2.5 done(⏸ 같은 파일)\n'
    const root = { '2-5-a': 'review  # ⏸단계A완료(2026-12-23)', '2-6-b': 'ready-for-dev', '2-7-c': 'backlog  # ⏸선행(2.5)', '2-8-d': 'backlog', '9-9-z': 'backlog  # ⏸사람(대표 결정)' }
    const r = runWithEpics(root, ON, { '2-5-a': pred, '2-6-b': SUCC_MD }, epics)
    assert.equal(r.pick('2-5-a'), undefined) // 자기 선행 9-9 미충족으로 검증에서 빠진다
    for (const k of ['2-6-b', '2-7-c', '2-8-d']) assert.ok(r.pick(k), k + ' ' + JSON.stringify(r.info.excluded))
  })
  it('표식 선행이 같은 계획에 들어와도(회수) dep-order 로 막지 않는다', () => {
    const pred = '# Story 2.5\n\nStatus: in-progress\n\n## Tasks\n\n- [ ] 단계 A 보강\n\n### File List\n\n- `src/a.ts`\n\n## Dev Notes\n'
    const r = run({ '2-5-a': 'in-progress  # ⏸단계A완료(2026-12-23)', '2-6-b': 'ready-for-dev' }, ON, { '2-5-a': pred, '2-6-b': SUCC_MD })
    assert.ok(r.pick('2-5-a'))
    assert.ok(r.pick('2-6-b'), JSON.stringify(r.q.validation.errors))
    assert.ok(!r.q.validation.errors.some((e) => e.code === 'dep-order'))
  })
  it('뒤 스토리가 없으면 편성 기록에 충족 줄을 남기지 않는다', () => {
    const r = run({ '2-5-a': 'in-progress  # ⏸단계A완료(2026-12-23)' }, ON, { '2-5-a': PRED_MD })
    assert.ok(!r.info.notes.some((n) => /단계A 완료 표식/.test(n)), JSON.stringify(r.info.notes))
    assert.deepEqual(r.info.stageADone, [{ key: '2-5-a', date: '2026-12-23', usedBy: [] }])
  })
})
