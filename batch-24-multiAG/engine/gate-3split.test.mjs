// 사람 게이트 3분류(2026-12-15 BarosBid 실사고 — 남은 스토리 약 70건인데 편성 0건).
// 「⏸ 러너 편성 제외」 하나에 ① 선행 · ② 단계 B · ③ 진짜 사람 몫이 뭉쳐 전부 빠졌다.
// ① 선행이 끝나면 편성 · ② 단계 A 만 편성(단계 B = human-gates) · ③ 제외 + human-gates · 옛 표식 = ③ ·
// 0건이면 이유를 ①②③ 별로 · epicScope 'listed-next' 는 앞 에픽에 사람 몫만 남으면 다음 에픽으로.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { plan } from './plan-queue.mjs'
import { expandShortKeys, parseGateMarks, parseSprint } from './story-ledger.mjs'

const FULL = Object.freeze({
  epicOrder: [1, 2],
  parallelAllow: {},
  dailyCap: 0,
  mockupGate: { marker: '새 화면', ruleId: 'UX-DR-27', mockupsDir: 'mockups', verdictsPath: 'tools/dev-status/mockup-verdicts.json' },
  autonomy: { mode: 'full', maxReplansPerStory: 2, epicScope: 'all', mockups: 'ai-draft' },
})

const run = (sprint, config = FULL, epics = '') => {
  const root = mkdtempSync(join(tmpdir(), 'gate3-'))
  const art = join(root, '_bmad-output', 'implementation-artifacts')
  const planDir = join(root, '_bmad-output', 'planning-artifacts')
  const devDir = join(root, 'tools', 'dev-status')
  for (const d of [art, planDir, devDir]) mkdirSync(d, { recursive: true })
  writeFileSync(join(art, 'sprint-status.yaml'), 'development_status:\n' + Object.entries(sprint).map(([k, v]) => `  ${k}: ${v}`).join('\n') + '\n', 'utf8')
  writeFileSync(join(planDir, 'epics.md'), epics, 'utf8')
  writeFileSync(join(art, 'DECISIONS-INBOX.md'), '# 결정 인박스\n', 'utf8')
  writeFileSync(join(devDir, 'mockup-verdicts.json'), JSON.stringify({ items: {} }), 'utf8')
  const stateDir = mkdtempSync(join(tmpdir(), 'gate3-state-'))
  const info = plan({ root, stateDir, today: '2026-12-15', config }).queue._편성
  return {
    info,
    pick: (k) => info.picked.find((p) => p.key === k),
    ex: (k) => info.excluded.find((e) => e.key === k),
    gate: (k) => info.humanGates.filter((g) => g.key === k),
  }
}

describe('[게이트 3분류] 표식 해석', () => {
  it('선행 번호를 점·대시·범위로 펼친다', () => {
    assert.deepEqual(expandShortKeys('1.3·2.1~2.4'), ['1-3', '2-1', '2-2', '2-3', '2-4'])
    assert.deepEqual(expandShortKeys('3-2, 4.1~4-2'), ['3-2', '4-1', '4-2'])
  })
  it('괄호가 붙은 세 낱말만 표식 — 자유 문장 ⏸ 는 표식이 아니다', () => {
    assert.deepEqual(parseGateMarks('# ⏸선행(1.3) · ⏸ 단계B(원 9 켜기) · ⏸사람(대표 결정)'), { deps: ['1-3'], stageB: ['원 9 켜기'], human: ['대표 결정'] })
    assert.deepEqual(parseGateMarks('# ⏸ 착수 승인 대기(UX 명세·2.2) · ⏸ BaroOS 창 구현 선행'), { deps: [], stageB: [], human: [] })
  })
  it('선행 괄호에서 번호를 못 읽으면 ③ 으로 본다(오타로 풀리지 않게)', () => {
    assert.deepEqual(parseGateMarks('# ⏸선행(앞 에픽 전부)').human, ['선행 표식 해석 불가: 앞 에픽 전부'])
  })
  it('옛 표식만 있는 줄은 종전 모양 그대로(gates 필드 없음)', () => {
    assert.deepEqual(parseSprint('  1-1-a: backlog # ⏸ 러너 편성 제외\n'), [{ key: '1-1-a', status: 'backlog', epic: 1, optOut: true }])
  })
})

describe('[게이트 3분류] 편성기', () => {
  it('① 선행이 전부 끝났으면 편성한다', () => {
    const r = run({ '2-1-a': 'done', '2-2-b': 'done', '2-3-c': 'backlog  # ⏸선행(2.1~2.2)' })
    assert.ok(r.pick('2-3-c'), JSON.stringify(r.info.excluded))
  })
  it('① 선행이 남았으면 그 스토리만 기다리고 선행 쪽을 편성한다(사람 몫 아님)', () => {
    const r = run({ '2-1-a': 'done', '2-2-b': 'backlog', '2-3-c': 'backlog  # ⏸선행(2.1~2.2)' })
    assert.ok(r.pick('2-2-b'))
    assert.equal(r.ex('2-3-c').cls, 1)
    assert.match(r.ex('2-3-c').why, /① 선행 대기: 2-2/)
    assert.deepEqual(r.gate('2-3-c'), [])
  })
  it('② 단계 B 표식은 단계 A 를 편성하고 단계 B 를 human-gates 에 올린다', () => {
    const r = run({ '1-1-a': 'ready-for-dev  # ⏸단계B(원 9 켜기·비밀 등록)' })
    assert.match(r.pick('1-1-a')?.why ?? '', /② 단계 A 만/)
    assert.deepEqual(r.gate('1-1-a').map((g) => [g.cls, g.text]), [[2, '② 단계 B 사람 몫: 원 9 켜기·비밀 등록']])
  })
  it('③ 사람 표식은 제외하고 human-gates 에 한 줄', () => {
    const r = run({ '1-1-a': 'backlog  # ⏸사람(대표 결정)', '1-2-b': 'backlog' })
    assert.equal(r.ex('1-1-a').cls, 3)
    assert.equal(r.gate('1-1-a').length, 1)
    assert.ok(r.pick('1-2-b'))
  })
  it('옛 「⏸ 러너 편성 제외」 = ③ (문구 그대로 · human-gates 에도)', () => {
    const r = run({ '1-1-a': 'backlog  # ⏸ 러너 편성 제외(지휘 창)' })
    assert.equal(r.ex('1-1-a').why, 'sprint-status ⏸ 러너 편성 제외 주석 — 대화형 창 전담')
    assert.equal(r.ex('1-1-a').cls, 3)
    assert.equal(r.gate('1-1-a')[0]?.cls, 3)
  })
  it('자유 문장 ⏸(착수 승인 대기 등)는 종전대로 편성에 영향 없음', () => {
    const r = run({ '1-1-a': 'ready-for-dev  # ⏸ 착수 승인 대기(UX 명세)' })
    assert.ok(r.pick('1-1-a'))
  })
  it('guarded 모드에도 같은 ① 판정', () => {
    const r = run({ '1-1-a': 'backlog', '1-2-b': 'backlog  # ⏸선행(1.1)' }, { ...FULL, dailyCap: 30, autonomy: undefined })
    assert.ok(r.pick('1-1-a'))
    assert.equal(r.ex('1-2-b').cls, 1)
  })
})

describe('[게이트 3분류] 무정지 — 0건 이유', () => {
  it('③ 과 ③ 에 막힌 ① 만 남으면 「사람 대기 정지」', () => {
    const r = run({ '1-1-a': 'backlog  # ⏸사람(원자료 원 5)', '1-2-b': 'backlog  # ⏸선행(1.1)' })
    assert.equal(r.info.picked.length, 0)
    assert.equal(r.info.zero.humanStop, true)
    assert.equal(r.info.zero.depHuman, 1)
    assert.match(r.info.zero.line, /①선행 1\(사람 몫에 막힘 1\) · ②단계B 0 · ③사람 1 → 사람 대기 정지/)
  })
  it('① 이 사람 몫이 아닌 것을 기다리면 정지가 아니다', () => {
    const r = run({ '1-2-b': 'backlog  # ⏸선행(1.9)' })
    assert.equal(r.info.zero.humanStop, false)
    assert.match(r.info.zero.line, /사람 불필요 일이 남음/)
  })
  it('편성이 있으면 zero 칸이 없다', () => {
    assert.equal(run({ '1-1-a': 'backlog' }).info.zero, undefined)
  })
})

describe('[게이트 3분류] epicScope listed-next', () => {
  const sprint = { '1-1-a': 'backlog  # ⏸사람(대표 결정)', '3-1-c': 'backlog' }
  it('listed 는 종전대로 자르고 0건 이유에 범위 밖을 보인다', () => {
    const r = run(sprint, { ...FULL, epicOrder: [1], autonomy: { ...FULL.autonomy, epicScope: 'listed' } })
    assert.equal(r.info.picked.length, 0)
    assert.match(r.ex('3-1-c').why, /목표 범위 밖/)
    assert.match(r.info.zero.line, /에픽 범위 밖 1/)
  })
  it('listed-next 는 앞 에픽에 사람 몫만 남으면 다음 에픽을 편성한다', () => {
    const r = run(sprint, { ...FULL, epicOrder: [1], autonomy: { ...FULL.autonomy, epicScope: 'listed-next' } })
    assert.ok(r.pick('3-1-c'), JSON.stringify(r.info.excluded))
    assert.ok(r.info.notes.some((n) => /에픽 3 로 넘어감/.test(n)))
  })
  it('listed-next 라도 앞 에픽에 할 일이 있으면 넘어가지 않는다', () => {
    const r = run({ ...sprint, '1-2-b': 'backlog' }, { ...FULL, epicOrder: [1], autonomy: { ...FULL.autonomy, epicScope: 'listed-next' } })
    assert.ok(r.pick('1-2-b'))
    assert.match(r.ex('3-1-c').why, /목표 범위 밖/)
  })
})

// (2026-12-17 BarosOne 22.7~22.9) epics 「기다림 = N.M done(⏸ 같은 파일)」 = 선행 대기 — 이연(⏸) 으로 영구 제외하지 않는다.
describe('epics 「(⏸ 같은 파일)」 기다림 글귀', () => {
  const EP = (wait) => ['## Epic 2', '### Story 2.1: 앞', '앞 일', '### Story 2.2: 뒤', '사람 조건: 없음 · 기다림 = ' + wait + '. 5범주 해당 없음.', '## 끝'].join('\n') + '\n'
  it('선행이 done 이면 편성한다', () => {
    const r = run({ '2-1-a': 'done', '2-2-b': 'backlog' }, FULL, EP('2.1 done(⏸ 같은 파일)'))
    assert.ok(r.pick('2-2-b'), JSON.stringify(r.ex('2-2-b')))
  })
  it('선행이 남았으면 ① 선행 대기로 뺀다(이연 아님)', () => {
    const r = run({ '2-1-a': 'backlog', '2-2-b': 'backlog' }, FULL, EP('2.1 done(⏸ 같은 파일)'))
    assert.equal(r.pick('2-2-b'), undefined)
    assert.match(r.ex('2-2-b').why, /① 선행 대기\(같은 파일\): 2-1/)
  })
  it('그 밖의 ⏸ 는 종전대로 이연 제외', () => {
    const r = run({ '2-1-a': 'done', '2-2-b': 'backlog' }, FULL, EP('2.1 done(⏸ 같은 파일) · ⏸ 러너 편성 제외'))
    assert.match(r.ex('2-2-b').why, /이연 확정 문언/)
  })
})

// (2026-12-20 BarosBid 실사고) 스토리 md 가 아직 없는 신규(backlog)는 epics 「**선행**」 줄을 아무도 안 읽어
// 3-1(선행 2.5·2.9 미완) · 2-20(선행 2.6 BLOCKED) · 2-21(선행 2.14) 이 편성됐다. BarosBid epics 는 쌍점 없는 굵은 라벨.
describe('신규 착수는 epics 선행 줄을 지킨다', () => {
  const EP = (dep) => ['## Epic 2', '### Story 2.1: 앞', '앞 일', '### Story 2.6: 다른 앞', '일', '## Epic 3', '### Story 3.1: 뒤', dep + ' **FR** 16', '## 끝'].join('\n') + '\n'
  const S = (s21, s26) => ({ '2-1-a': s21, '2-6-f': s26, '3-1-c': 'backlog' })
  // 선행이 같은 계획 앞 배치에서 회수되면 검증기가 종전대로 허용한다(dep-same-plan) — 여기선 선행이 사람 몫에 막혀 못 도는 경우.
  it('쌍점 없는 굵은 라벨 — 선행이 안 끝났으면 뺀다', () => {
    const r = run(S('done', 'in-progress  # ⏸사람(단계 B 실측)'), FULL, EP('**선행** 2.1, 2.6 · 👤 원 8 회사 PC.'))
    assert.equal(r.pick('3-1-c'), undefined)
    assert.match(r.ex('3-1-c').why, /선행 2-6/)
  })
  it('쌍점 라벨도 · 선행이 review/done 이면 편성한다(full)', () => {
    const r = run(S('done', 'review'), FULL, EP('**선행**: 2.1 · 2.6.'))
    assert.ok(r.pick('3-1-c'), JSON.stringify(r.ex('3-1-c')))
  })
  it('상태표에 없는 번호·「없음」은 막지 않는다', () => {
    assert.ok(run(S('done', 'done'), FULL, EP('**선행** 9.9 · D2 원격 생성 완료.')).pick('3-1-c'))
    assert.ok(run(S('done', 'done'), FULL, EP('**선행** 없음.')).pick('3-1-c'))
  })
})
describe('선행 줄의 「없음」 은 첫머리일 때만', async () => {
  const { parseDependsOn } = await import('./plan-dag.mjs')
  it('줄 중간의 「없음」 이 선행 번호를 지우지 않는다(BarosBid 3.4)', () => {
    assert.deepEqual(parseDependsOn('- **선행**: 1.4(qa) · 2.8(민간 · D3 바로 SSO · 다리 방식 없음) · 👤 원 6'), ['1-4', '2-8'])
    assert.deepEqual(parseDependsOn('선행: 없음'), [])
    assert.deepEqual(parseDependsOn('**선행**: **없음**(독립)'), [])
    assert.deepEqual(parseDependsOn('**선행** 없음.', { epics: true }), [])
  })
})
describe('epics 제목은 쌍점 없이 공백이어도 절을 찾는다(BarosBid 「### Story 2.21 제목」)', async () => {
  const { epicSection } = await import('./story-ledger.mjs')
  const ep = '## Epic 2\n### Story 2.2 짧은\n가\n### Story 2.21 꼬리\n**선행** 2.14.\n### Story 2.3: 쌍점\n나\n'
  it('공백 제목 · 쌍점 제목 · 2.2 가 2.21 에 걸리지 않음', () => {
    assert.equal(epicSection(ep, '2-21-a').trim(), '**선행** 2.14.')
    assert.equal(epicSection(ep, '2-2-a').trim(), '가')
    assert.equal(epicSection(ep, '2-3-a').trim(), '나')
  })
  it('편성기: 공백 제목의 선행도 지킨다', () => {
    const r = run({ '2-14-n': 'in-progress  # ⏸사람(단계 B)', '2-21-a': 'backlog' }, FULL, ep)
    assert.equal(r.pick('2-21-a'), undefined)
    assert.match(r.ex('2-21-a').why, /선행 2-14/)
  })
})
