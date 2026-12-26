// node --test runner-feed/scripts/request-lib.test.mjs
// 러너일감 요청서 v2 받는 쪽 검사기 · v1 변환 · 처분 · doneGate/dependsOn 등재(엔진 편성기 full/guarded 실제 실행)
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  validate, migrateV1, dispose, disposeText, channelOf, recheckRetroRef, retroFingerprint, sprintStatuses, gateDecision, absorbPlan, renderStatusRow, renderEpicSection, assignKeys,
  APPROVAL_FIELDS, SCHEMA_V2, SCHEMA_V1,
} from './request-lib.mjs'
import { plan } from '../../batch-24-multiAG/engine/plan-queue.mjs'
import { parseSprint, epicSection, mockupGateOk } from '../../batch-24-multiAG/engine/story-ledger.mjs'
import { parseDependsOn } from '../../batch-24-multiAG/engine/plan-dag.mjs'

const SHA = 'b'.repeat(40)
const story = (o = {}) => ({ title: '설정 파일 라운드 검사', ledgerLines: [35], evidence: '원장 L35', expectedFiles: ['tools/qa/x.mjs'], size: 'S', ...o })
const OTHER = ['important-work', 'role-test-together', 'last-check'] // 다른 창 — id 규칙 <YYYYMMDD>-<HHMM>-<origin>
const feed = (o = {}) => ({ schema: SCHEMA_V2, id: OTHER.includes(o.origin) ? `20261226-1010-${o.origin}` : 'feed-2026-12-20', project: 'Baroos', origin: 'runner-feed', purpose: 'feed', createdAt: '2026-12-20T05:00:00.000Z', basis: { repo: 'C:/r', at: SHA }, stories: [story()], ...o })
const orch = (o = {}) => feed({ origin: 'orchestrator', sessionId: 'local_abc123', levelGen: 3, basis: { at: SHA, fingerprint: 'c'.repeat(16) }, ...o })
const errs = (r, opts) => validate(r, opts).errors.join('\n')

// ── 허용 ──
test('허용: 일반 대기열 v2 · 총괄 대기열 v2 · 답·질문만(수동)', () => {
  assert.deepEqual(validate(feed()).errors, [])
  assert.deepEqual(validate(orch(), { channel: 'orch' }).errors, [])
  const m = validate(feed({ stories: [], answers: [{ id: 'a1', topic: 'Q11', answer: '8시간' }] }))
  assert.equal(m.ok, true)
  assert.equal(m.manual, true) // 자동 흡수 대상 아님
  assert.deepEqual(validate(feed({ stories: [story({ doneGate: ['2-62'], dependsOn: ['1-3'] })] })).errors, [])
  assert.deepEqual(validate(feed({ reference: { candidates: [{ line: 1 }], note: '자료' } })).errors, [])
})

// ── 거부: 허용 목록 밖 ──
test('거부: 모르는 칸(최상위·basis·스토리·답·참고)', () => {
  assert.match(errs(feed({ extra: 1 })), /요청서: 모르는 칸 extra/)
  assert.match(errs(feed({ basis: { at: SHA, branch: 'x' } })), /basis: 모르는 칸 branch/)
  assert.match(errs(feed({ stories: [story({ priority: 1 })] })), /stories\[0\]: 모르는 칸 priority/)
  assert.match(errs(feed({ answers: [{ id: 'a1', topic: 't', answer: 'x', approved: true }] })), /answers\[0\]: 모르는 칸 approved/)
  assert.match(errs(feed({ reference: { anything: 1 } })), /reference: 모르는 칸 anything/)
  assert.match(errs(feed({ sessionId: 'local_abc123' })), /모르는 칸 sessionId/) // 총괄 칸은 총괄 대기열에서만
})

test('거부: 승인·재확인·판정 칸 — 신·구 이름 9개 · 어느 깊이든 · 표기 변형(snake·대문자)도', () => {
  for (const k of APPROVAL_FIELDS) {
    assert.match(errs(feed({ [k]: true })), new RegExp(`승인·판정 칸 금지: \\$\\.${k}`), k)
    assert.match(errs(feed({ stories: [story({ [k]: 'yes' })] })), /승인·판정 칸 금지: \$\.stories\[0\]/, k)
    assert.match(errs(feed({ reference: { crossReview: { [k]: 1 } } })), /승인·판정 칸 금지: \$\.reference\.crossReview/, k)
    assert.match(errs(orch({ [k]: true }), { channel: 'orch' }), /승인·판정 칸 금지/, k)
  }
  assert.match(errs(feed({ business_approved: true })), /승인·판정 칸 금지: \$\.business_approved/)
  assert.match(errs(feed({ TECH_CHECKED_KEY: 'k' })), /승인·판정 칸 금지/)
  assert.match(errs(JSON.parse(JSON.stringify(feed()).replace('"stories"', '"__proto__":{"x":1},"stories"'))), /승인·판정 칸 금지: \$\.__proto__/)
})

test('거부: purpose 이상 · 목적 섞임(혼합)', () => {
  assert.match(errs(feed({ purpose: 'deploy' })), /purpose 는 feed\/refill\/retro/)
  assert.match(errs(feed({ purpose: undefined })), /purpose/)
  const ref = { doc: 'r.md', epic: 3, actionNo: 1, owner: 'runner', fingerprint: 'd'.repeat(16) }
  assert.match(errs(feed({ stories: [story({ retroRef: ref })] })), /retroRef 는 retro 목적 요청에만/)
  assert.match(errs(feed({ purpose: 'retro', stories: [story()] })), /retroRef 필수\(목적 섞임\)/)
  assert.deepEqual(validate(feed({ purpose: 'retro', stories: [story({ ledgerLines: [], retroRef: ref })] })).errors, [])
  assert.match(errs(feed({ purpose: 'retro', stories: [story({ ledgerLines: [], retroRef: { ...ref, owner: '사람' } })] })), /owner 는 runner 만/)
})

test('거부: 총괄 대기열 — 출처(폴더) 불일치 · 세션·세대·지문 누락 · retro · 사람 답 · 원장 줄 없는 스토리', () => {
  assert.match(errs(feed(), { channel: 'orch' }), /origin:"orchestrator" 필수/)
  assert.match(errs(orch({ sessionId: undefined }), { channel: 'orch' }), /sessionId/)
  assert.match(errs(orch({ levelGen: -1 }), { channel: 'orch' }), /levelGen/)
  assert.match(errs(orch({ basis: { at: SHA } }), { channel: 'orch' }), /basis\.fingerprint/)
  assert.match(errs(orch({ purpose: 'retro' }), { channel: 'orch' }), /retro 목적 요청을 낼 수 없다/)
  assert.match(errs(orch({ answers: [{ id: 'a1', topic: 't', answer: '승인' }] }), { channel: 'orch' }), /answers\(사람 답\)를 낼 수 없다/)
  assert.match(errs(orch({ stories: [] , humanQuestions: [{ title: 'q' }] }), { channel: 'orch' }), /총괄 요청은 스토리 1건 이상/)
  assert.match(errs(orch({ stories: [story({ ledgerLines: [] })] }), { channel: 'orch' }), /근거 원장 줄 필수/)
  assert.match(errs(orch()), /일반 대기열 요청의 origin 은 runner-feed\/important-work\/role-test-together\/last-check 중 하나만/) // 총괄 요청이 일반 대기열에 들어오면 거부
})

test('거부: 기준 불명(작업 트리·짧은 번호·없음) · 형식', () => {
  assert.match(errs(feed({ basis: { at: 'working-tree' } })), /basis\.at 은 40자리/)
  assert.match(errs(feed({ basis: { at: `${SHA} (+working-tree)` } })), /basis\.at 은 40자리/)
  assert.match(errs(feed({ basis: { at: 'b73b32d9' } })), /basis\.at 은 40자리/)
  assert.match(errs(feed({ basis: undefined })), /basis 필수/)
  assert.match(errs(feed({ basis: { at: SHA, since: 'abc' } })), /basis\.since/)
  assert.match(errs(feed({ basis: { at: SHA, gatesAt: '어제' } })), /gatesAt/)
  assert.match(errs(feed({ createdAt: '2026-12-20' })), /createdAt/)
  assert.match(errs(feed({ id: '../x' })), /id 는/)
  assert.match(errs(feed(), { project: 'BarosOne' }), /project 불일치/)
})

test('거부: 일반 ⏸ 문구 · 「이연 확정」 · 제목 줄바꿈 · 선행 칸 형식·겹침', () => {
  assert.match(errs(feed({ stories: [story({ title: '⏸ 선행 done 뒤 할 일' })] })), /title: 「⏸」/)
  assert.match(errs(feed({ stories: [story({ notes: '⏸ 21-1 done 뒤' })] })), /notes: 「⏸」/)
  assert.match(errs(feed({ stories: [story({ evidence: '이연 확정 줄' })] })), /이연 확정/)
  assert.match(errs(feed({ stories: [story({ title: '두\n줄' })] })), /title: 줄바꿈/)
  assert.match(errs(feed({ stories: [story({ doneGate: ['2.62'] })] })), /doneGate: 짧은 스토리 키/)
  assert.match(errs(feed({ stories: [story({ dependsOn: '2-62' })] })), /dependsOn: 짧은 스토리 키/)
  assert.match(errs(feed({ stories: [story({ doneGate: ['2-62'], dependsOn: ['2-62'] })] })), /함께 적었다/)
  assert.match(errs(feed({ stories: [story({ ledgerLines: Array.from({ length: 16 }, (_, i) => i + 1) })] })), /15줄까지/)
})

test('거부: 빈 요청 · 근거 없는 스토리 · 없는 답을 가리킴', () => {
  assert.match(errs(feed({ stories: [] })), /빈 요청/)
  assert.match(errs(feed({ stories: undefined })), /stories 는 배열/)
  assert.match(errs(feed({ stories: [story({ ledgerLines: [] })] })), /근거 원장 줄\(ledgerLines\) 또는 answerRef 필수/)
  assert.match(errs(feed({ stories: [story({ ledgerLines: [], answerRef: 'a9' })] })), /answerRef 가 answers\[\]\.id 에 없다/)
  assert.deepEqual(validate(feed({ stories: [story({ ledgerLines: [], answerRef: 'a1' })], answers: [{ id: 'a1', topic: 'Q10', answer: '계약대로' }] })).errors, [])
})

// ── v1 이전 · 혼합 ──
const V1 = (o = {}) => ({
  schema: SCHEMA_V1, id: 'feed-2026-12-19-answers', project: 'BarosOne', requester: 'runner-feed',
  basis: { repo: 'C:/Projects/baros-runner', at: SHA, since: SHA, answersTo: '지난 질문 9건' },
  note: '👤 전부 추천대로',
  humanAnswers: [{ line: 158, answer: '추천안', result: 'story' }, { key: 'Q10 기준 통일', fingerprint: 'f6913e35f8', answer: 'ⓐ', result: 'story', applyNote: '문서만' }],
  stories: [
    { title: '첫 복구 메모 안 보내기', ledgerLines: [158], evidence: '원장 158', holdUntilDone: ['21-1', '22-7'], expectedFiles: ['console/alerts.py'], fiveCat: '외부 발송·배포', size: 'S', effortNote: '노력 high', note: '⏸ 21-1 · 22-7 done 뒤' },
    { title: '복구 문구 통일', ledgerLines: [], evidence: 'DECISIONS Q10 지문 f6913e35f8', holdUntilDone: [], expectedFiles: ['docs/28.md'], fiveCat: null, size: 'S' },
  ],
  techNotes: ['참고 ⏸ 그대로'],
  applyBy: 'runner-window',
  ...o,
})

test('v1 이전: holdUntilDone → doneGate · humanAnswers → answers · 양식 밖 칸 → 참고 · ⏸ 제거 · 결과가 v2 검사 통과', () => {
  const m = migrateV1(V1(), { fileTime: '2026-12-19T04:11:00.000Z' })
  assert.equal(m.status, 'converted', m.reasons.join(' · '))
  const r = m.request
  assert.equal(r.schema, SCHEMA_V2)
  assert.equal(r.origin, 'runner-feed')
  assert.equal(r.createdAt, '2026-12-19T04:11:00.000Z')
  assert.deepEqual(r.stories[0].doneGate, ['21-1', '22-7'])
  assert.equal('holdUntilDone' in r.stories[0], false)
  assert.doesNotMatch(r.stories[0].notes, /⏸/)
  assert.equal(r.stories[1].answerRef, 'a2') // 원장 줄 없는 스토리 → 지문이 맞는 사람 답에 이음
  assert.equal(r.answers.length, 2)
  assert.equal(r.answers[1].ref.fingerprint, 'f6913e35f8')
  assert.equal(r.reference.note, '👤 전부 추천대로')
  assert.equal(r.reference.answersTo, '지난 질문 9건')
  assert.deepEqual(r.reference.techNotes, ['참고 ⏸ 그대로']) // 참고 칸은 등재 글이 아니라 그대로
  assert.equal('applyBy' in r, false)
  assert.deepEqual(validate(r, { project: 'BarosOne' }).errors, [])
  const d = dispose(V1(), { fileTime: '2026-12-19T04:11:00.000Z' })
  assert.equal(d.disposition, 'accept')
  assert.equal(d.converted, true)
})

test('v1 이전: 짧은 기준 번호는 확인되면 변환 · 안 되면 보류 · 작업 트리 섞임·basis 없음 = 보류(기준 불명)', () => {
  const short = V1({ basis: { repo: 'C:/r', at: 'b73b32d9' } })
  assert.equal(migrateV1(short, { fileTime: '2026-12-19T00:00:00.000Z' }).status, 'hold')
  const ok = migrateV1(short, { fileTime: '2026-12-19T00:00:00.000Z', resolveCommit: (repo, s) => (s === 'b73b32d9' ? SHA : null) })
  assert.equal(ok.status, 'converted')
  assert.equal(ok.request.basis.at, SHA)
  const wt = migrateV1(V1({ basis: { repo: 'C:/r', at: `${SHA} (+working-tree)` } }), { fileTime: '2026-12-19T00:00:00.000Z' })
  assert.equal(wt.status, 'hold')
  assert.match(wt.reasons[0], /기준 불명: 작업 트리/)
  const none = { form: SCHEMA_V1, id: 'x', project: 'barosbid', createdAt: '2026-12-20T11:10+09:00', applyBy: 'runner-window', stories: [], note: 'n', humanAnswers: [{ topic: 't', answer: '승인' }] }
  const h = dispose(none)
  assert.equal(h.disposition, 'hold')
  assert.match(h.reasons.join(), /basis 칸 없음/)
})

test('v1 거부·보류: 승인 칸 · v1/v2 혼합 · 양식 밖 칸 · 근거 없는 스토리 · requester 다름 · 모르는 양식', () => {
  assert.equal(migrateV1(V1({ businessApproved: true })).status, 'reject')
  assert.equal(migrateV1(V1({ stories: [{ ...V1().stories[0], techCheckedKey: 'k' }] })).status, 'reject')
  assert.match(migrateV1(V1({ purpose: 'feed' })).reasons[0], /혼합/)
  assert.match(migrateV1(V1({ stories: [{ ...V1().stories[0], doneGate: ['1-1'] }] })).reasons[0], /혼합/)
  assert.equal(migrateV1(V1({ mystery: 1 })).status, 'hold')
  assert.equal(migrateV1(V1({ stories: [{ title: 't', ledgerLines: [], evidence: '근거 글만', holdUntilDone: [] }] }), { fileTime: '2026-12-19T00:00:00.000Z' }).status, 'hold')
  assert.equal(migrateV1(V1({ requester: 'orchestrator' })).status, 'reject')
  assert.equal(dispose({ schema: 'runner-feed/request/9' }).disposition, 'reject')
  // v2 에 v1 칸이 섞여도 거부(혼합)
  const mixed = dispose(feed({ requester: 'runner-feed' }))
  assert.equal(mixed.disposition, 'reject')
  assert.match(mixed.reasons.join(), /v1 칸 섞임/)
  assert.match(dispose(feed({ stories: [story({ holdUntilDone: ['1-1'] })] })).reasons.join(), /v1 칸 섞임/)
  // 총괄 대기열엔 v1 자체가 안 들어온다
  assert.equal(dispose(V1(), { channel: 'orch' }).disposition, 'reject')
})

test('처분: v2 받음 · 수동(답만) · 거부', () => {
  assert.equal(dispose(feed()).disposition, 'accept')
  assert.equal(dispose(feed({ stories: [], humanQuestions: [{ title: '켤까요?' }] })).disposition, 'manual')
  assert.equal(dispose(feed({ stories: [] })).disposition, 'reject')
})

// ── 등재 표기 고정 ──
test('등재 표기: dependsOn 만 `⏸선행(…)` · doneGate 는 상태표에 ⏸ 없음 · epics 절엔 ⏸·이연 확정 없음 · 엔진이 같은 뜻으로 읽음', () => {
  const s = story({ dependsOn: ['1-3', '2-1'], doneGate: ['1-2'], notes: '메모' })
  const row = renderStatusRow('1-9-새-일', s, 'feed-x')
  assert.match(row, /^  1-9-새-일: backlog  # ⏸선행\(1\.3·2\.1\) · 러너일감 feed-x#1:[0-9a-f]{8}$/)
  const [parsed] = parseSprint(row)
  assert.deepEqual(parsed.gates, { deps: ['1-3', '2-1'], stageB: [], human: [] }) // 사람 몫(③)으로 읽히지 않는다
  const row2 = renderStatusRow('1-9-새-일', story({ doneGate: ['1-2'] }), 'feed-x')
  assert.doesNotMatch(row2, /⏸/)
  assert.equal(parseSprint(row2)[0].gates, undefined)
  const sec = renderEpicSection('1-9-새-일', s, 'feed-x')
  assert.match(sec, /^### Story 1\.9: 설정 파일 라운드 검사\n/)
  assert.doesNotMatch(sec, /⏸|이연\s*확정/)
  assert.match(sec, /^- 선행: 1\.3, 2\.1$/m)
})

test('키 배정: 에픽 안 다음 번호 · 지정 키 우선 · 에픽 없으면 키 없음', () => {
  const sprint = 'development_status:\n  1-7-a: done\n  1-8-b: backlog\n  2-3-c: done\n'
  assert.deepEqual(assignKeys([{ title: '가 나 다', epic: 1 }, { title: 'x', epic: 1 }, { title: 'y' }], sprint, [null, null, '3-1-z']), ['1-9-가-나-다', '1-10-x', '3-1-z'])
  assert.deepEqual(assignKeys([{ title: 'y' }], sprint), [null])
})

// ── doneGate · dependsOn — 엔진 편성기(plan-queue)를 full/guarded 두 모드로 실제로 돌린다 ──
const FULL = Object.freeze({
  epicOrder: [1, 2], parallelAllow: {}, dailyCap: 0,
  mockupGate: { marker: '새 화면', ruleId: 'UX-DR-27', mockupsDir: 'mockups', verdictsPath: 'tools/dev-status/mockup-verdicts.json' },
  autonomy: { mode: 'full', maxReplansPerStory: 2, epicScope: 'all', mockups: 'ai-draft' },
})
const GUARDED = Object.freeze({ ...FULL, dailyCap: 30, autonomy: undefined })
function runPlan(sprintRows, epics, config) {
  const root = mkdtempSync(join(tmpdir(), 'rl-plan-'))
  const art = join(root, '_bmad-output', 'implementation-artifacts')
  const planDir = join(root, '_bmad-output', 'planning-artifacts')
  const devDir = join(root, 'tools', 'dev-status')
  for (const d of [art, planDir, devDir]) mkdirSync(d, { recursive: true })
  writeFileSync(join(art, 'sprint-status.yaml'), 'development_status:\n' + sprintRows.join('\n') + '\n', 'utf8')
  writeFileSync(join(planDir, 'epics.md'), '# Epics\n\n## Epic 1\n\n' + epics, 'utf8')
  writeFileSync(join(art, 'DECISIONS-INBOX.md'), '# 결정 인박스\n', 'utf8')
  writeFileSync(join(devDir, 'mockup-verdicts.json'), JSON.stringify({ items: {} }), 'utf8')
  const info = plan({ root, stateDir: mkdtempSync(join(tmpdir(), 'rl-state-')), today: '2026-12-20', config }).queue._편성
  return { picked: (k) => !!info.picked.find((p) => p.key === k), ex: (k) => info.excluded.find((e) => e.key === k) }
}

for (const [modeName, config] of [['full', FULL], ['guarded', GUARDED]]) {
  test(`doneGate·dependsOn — ${modeName} 모드 · 선행 1-1 in-progress → review → done`, () => {
    const req = feed({
      id: 'feed-t',
      stories: [
        story({ title: '완료 선행 일감', epic: 1, doneGate: ['1-1'] }),
        story({ title: '편성 선행 일감', epic: 1, dependsOn: ['1-1'] }),
      ],
    })
    assert.deepEqual(validate(req).errors, [])
    const expectDep = { 'in-progress': false, review: modeName === 'full', done: true } // 편성기 ① 규칙 그대로
    for (const st of ['in-progress', 'review', 'done']) {
      const base = [`  1-1-앞-일: ${st}`]
      const p = absorbPlan(req, 'development_status:\n' + base.join('\n') + '\n')
      const [dg, dp] = p.stories
      // doneGate: 실제 done 전엔 두 모드 모두 등재 안 함(대기) — full 모드의 review 충족과 무관
      assert.equal(dg.action, st === 'done' ? 'register' : 'wait', `${modeName}/${st} doneGate`)
      if (st !== 'done') assert.deepEqual(dg.waitOn, ['1-1'])
      // dependsOn: 언제나 등재 + ⏸선행(1.1) → 편성 여부는 편성기가 모드대로
      assert.equal(dp.action, 'register')
      assert.match(dp.row, /# ⏸선행\(1\.1\) · 러너일감 feed-t#2:[0-9a-f]{8}$/)
      const regs = p.stories.filter((s) => s.action === 'register')
      const r = runPlan([...base, ...regs.map((s) => s.row)], regs.map((s) => s.section).join('\n'), config)
      assert.equal(r.picked(dp.key), expectDep[st], `${modeName}/${st} dependsOn 편성`)
      if (!expectDep[st]) assert.equal(r.ex(dp.key)?.cls, 1, `${modeName}/${st} ① 선행 대기로 뺌`)
      if (st === 'done') assert.equal(r.picked(dg.key), true, `${modeName}/done doneGate 등재 뒤 편성`)
    }
  })
}

test('doneGate·dependsOn: 상태표에 없는 선행 키 = 등재 불가(영원히 안 풀리는 선행을 만들지 않음) · 답은 등재 안 함', () => {
  const req = feed({ stories: [story({ epic: 1, dependsOn: ['9-9'] })], answers: [{ id: 'a1', topic: 't', answer: '승인' }] })
  const p = absorbPlan(req, 'development_status:\n  1-1-a: done\n')
  assert.equal(p.stories[0].action, 'invalid')
  assert.deepEqual(p.stories[0].unknown, ['9-9'])
  assert.deepEqual(p.answers, [{ id: 'a1', topic: 't', action: 'manual' }])
  const g = gateDecision({ doneGate: ['1-1'] }, 'development_status:\n  1-1-a: review\n')
  assert.equal(g.action, 'wait')
  const manual = absorbPlan(feed({ stories: [story({ epic: 1, ledgerLines: [], answerRef: 'a1' })], answers: [{ id: 'a1', topic: 't', answer: 'x' }] }), 'development_status:\n  1-1-a: done\n')
  assert.equal(manual.stories[0].manual, true) // 사람 답 근거 스토리 = 러너 창 손 반영
})

test('멱등: 일부만 대기로 남은 요청을 다시 처리해도 이미 등재한 스토리는 「already」 — 두 번 등재 안 함', () => {
  const req = feed({ id: 'feed-r', stories: [story({ title: '먼저', epic: 1 }), story({ title: '나중', epic: 1, doneGate: ['1-1'] })] })
  const s1 = 'development_status:\n  1-1-a: review\n'
  const p1 = absorbPlan(req, s1)
  assert.deepEqual(p1.stories.map((s) => s.action), ['register', 'wait'])
  const s2 = s1.replace('review', 'done') + p1.stories[0].row + '\n'
  const p2 = absorbPlan(req, s2)
  assert.equal(p2.stories[0].action, 'already')
  assert.equal(p2.stories[0].key, p1.stories[0].key)
  assert.equal(p2.stories[1].action, 'register')
  assert.notEqual(p2.stories[1].key, p1.stories[0].key)
  // 다른 요청의 같은 순번·비슷한 id 는 가리지 않는다
  assert.equal(absorbPlan(feed({ id: 'feed', stories: [story({ epic: 1 })] }), s2).stories[0].action, 'register')
})

// ── sol 6.2 지적 반영 시험 ──
test('sol H1: 검사 경로 = 파일이 든 폴더 — queue-orch/ 는 총괄 검사 · 옵션이 폴더와 다르면 거부(CLI)', () => {
  assert.deepEqual(channelOf('/s/runner-feed/queue-orch/a.json'), { channel: 'orch' })
  assert.deepEqual(channelOf('/s/runner-feed/queue/a.json'), { channel: 'feed' })
  assert.match(channelOf('/s/runner-feed/queue-orch/a.json', 'feed').error, /폴더/)
  assert.deepEqual(channelOf('/tmp/draft/a.json'), { channel: 'feed' })
  const root = mkdtempSync(join(tmpdir(), 'rl-cli-'))
  const qo = join(root, 'queue-orch'); mkdirSync(qo)
  const cli = fileURLToPath(new URL('./request-lib.mjs', import.meta.url))
  const run = (...a) => { try { execFileSync('node', [cli, ...a], { encoding: 'utf8' }); return 0 } catch (e) { return e.status } }
  writeFileSync(join(qo, 'feed.json'), JSON.stringify(feed())) // 일반 요청이 총괄 폴더에 — --channel 없이도 총괄 규칙으로 거부
  writeFileSync(join(qo, 'orch.json'), JSON.stringify(orch()))
  assert.equal(run('validate', join(qo, 'feed.json')), 1)
  assert.equal(run('validate', join(qo, 'orch.json')), 0)
  assert.equal(run('validate', join(qo, 'orch.json'), '--channel', 'feed'), 1)
})

test('sol H2: v1 holdUntilDone 이 배열이 아니거나 키 모양이 다르면 보류(완료 조건을 잃지 않음)', () => {
  const s0 = V1().stories[0]
  assert.equal(migrateV1(V1({ stories: [{ ...s0, holdUntilDone: '21-1' }] }), { fileTime: '2026-12-19T00:00:00.000Z' }).status, 'hold')
  assert.equal(migrateV1(V1({ stories: [{ ...s0, holdUntilDone: ['21.1'] }] }), { fileTime: '2026-12-19T00:00:00.000Z' }).status, 'hold')
  assert.equal(migrateV1(V1({ stories: ['문자열'] }), { fileTime: '2026-12-19T00:00:00.000Z' }).status, 'hold')
})

test('sol H3: doneGate 는 상태가 정확히 done 일 때만 — done-pending · 짧은 키 중복(review+done) 은 대기', () => {
  assert.deepEqual(sprintStatuses('development_status:\n  1-1-a: done-pending\n  1-1-b: done  # x\n').get('1-1'), ['?', 'done']) // 편성기가 모르는 값 = '?'(모호 · done 아님)
  assert.equal(gateDecision({ doneGate: ['1-1'] }, 'development_status:\n  1-1-a: done-pending\n').action, 'wait')
  assert.equal(gateDecision({ doneGate: ['1-1'] }, 'development_status:\n  1-1-a: review\n  1-1-b: done\n').action, 'wait')
  assert.equal(gateDecision({ doneGate: ['1-1'] }, 'development_status:\n  1-1-a: done  # 끝\n').action, 'register')
})

test('sol H4: 등재 글로 들어가는 값 — retroRef.doc 의 ⏸ · 근거 줄바꿈 거부 · 검사를 우회해도 등재 글 확인이 막음', () => {
  const ref = { doc: '⏸ r.md', epic: 1, actionNo: 1, owner: 'runner', fingerprint: 'd'.repeat(16) }
  assert.match(errs(feed({ purpose: 'retro', stories: [story({ ledgerLines: [], retroRef: ref })] })), /retroRef: doc/)
  assert.match(errs(feed({ stories: [story({ evidence: '한 줄\n### Story 9.9: 가짜' })] })), /evidence: 줄바꿈/)
  // validate 를 건너뛰고 바로 absorbPlan 에 넣어도 한 줄로 만들고 마지막 모양 확인을 거친다
  const p = absorbPlan(feed({ stories: [story({ epic: 1, evidence: 'a\n### Story 9.9: 가짜\n## Epic 9', fiveCat: '⏸ 이연 확정' })] }), 'development_status:\n  1-1-a: done\n')
  assert.equal(p.stories[0].action, 'register')
  assert.equal(p.stories[0].section.split('\n').filter((l) => /^#/.test(l)).length, 1)
  assert.doesNotMatch(p.stories[0].section, /⏸|이연\s*확정/)
})

test('sol H5: 지정 키 — 이미 쓰인 번호 · 모양 다름 거부 · 자동 배정은 지정 키 번호를 피한다', () => {
  const sprint = 'development_status:\n  1-1-a: done\n'
  assert.deepEqual(assignKeys([{ title: 'a', epic: 1 }, { title: 'b', epic: 1 }], sprint, ['1-2-지정', null]), ['1-2-지정', '1-3-b'])
  assert.match(assignKeys([{ title: 'a', epic: 1 }], sprint, ['1-1-다른'])[0].error, /이미 쓰였다/)
  assert.match(assignKeys([{ title: 'a', epic: 1 }], sprint, ['1.2'])[0].error, /모양/)
  const p = absorbPlan(feed({ stories: [story({ epic: 1 })] }), sprint, { keys: ['1-1-겹침'] })
  assert.equal(p.stories[0].action, 'invalid')
})

test('sol H6: 같은 요청 id·순번인데 내용이 다르면 already 가 아니라 conflict', () => {
  const sprint0 = 'development_status:\n  1-1-a: done\n'
  const a = feed({ id: 'feed-same', stories: [story({ epic: 1, title: '첫 내용' })] })
  const row = absorbPlan(a, sprint0).stories[0].row
  const b = feed({ id: 'feed-same', stories: [story({ epic: 1, title: '다른 내용' })] })
  const p = absorbPlan(b, sprint0 + row + '\n')
  assert.equal(p.stories[0].action, 'conflict')
  assert.equal(absorbPlan(a, sprint0 + row + '\n').stories[0].action, 'already')
})

test('sol M1: 전각 이름 · escape 이름 · 중복 칸(앞 값이 검사를 피함) 거부', () => {
  assert.match(errs(feed({ 'ｂｕｓｉｎｅｓｓＡｐｐｒｏｖｅｄ': true })), /승인·판정 칸 금지/)
  const good = JSON.stringify(feed())
  assert.equal(disposeText(good).disposition, 'accept')
  assert.equal(disposeText(good.replace('"stories"', '"\\u0062usinessApproved":true,"stories"')).disposition, 'reject')
  const dup = good.replace('"stories":[{', '"stories":[{"title":"⏸ 숨김","businessApproved":1},{').replace('"origin":"runner-feed"', '"origin":"orchestrator","origin":"runner-feed"')
  const d = disposeText(dup)
  assert.equal(d.disposition, 'reject')
  assert.match(d.reasons.join(), /중복\(원문\): origin|승인·판정 칸 금지\(원문\)/)
  assert.match(disposeText(good.replace('"purpose":"feed"', '"purpose":"retro","purpose":"feed"')).reasons.join(), /중복\(원문\): purpose/)
})

test('sol M2·M3: id·basis.at 은 글자 타입 · v1 40자리는 확인 수단이 있으면 실제 존재 확인 · schema/form 충돌 = 모르는 양식', () => {
  assert.match(errs(feed({ id: ['feed-1'] })), /id 는/)
  assert.match(errs(feed({ basis: { at: [SHA] } })), /basis\.at 은 40자리/)
  assert.equal(migrateV1(V1(), { fileTime: '2026-12-19T00:00:00.000Z', resolveCommit: () => null }).status, 'hold')
  assert.equal(migrateV1(V1(), { fileTime: '2026-12-19T00:00:00.000Z', resolveCommit: (r, s) => s }).status, 'converted')
  assert.equal(dispose({ ...V1(), schema: 'other/1', form: SCHEMA_V1 }).disposition, 'reject')
  assert.equal(dispose({ ...V1(), form: 'runner-feed/request/2' }).disposition, 'reject')
})

test('sol M6: 회고 재검사 — 에픽+조치 번호로 식별 · 다른 문서 거부 · 재검사 자료 없으면 등재 안 함', () => {
  const acts = [{ epic: 1, actionNo: 1, action: '가', owner: 'runner' }, { epic: 2, actionNo: 1, action: '나', owner: 'runner' }]
  const ref = { doc: 'e2-retro.md', epic: 2, actionNo: 1, owner: 'runner', fingerprint: retroFingerprint(acts[1]) }
  assert.equal(recheckRetroRef(ref, acts, { doc: 'e2-retro.md', requested: new Set() }).ok, true) // 두 번째 에픽의 1번도 찾는다
  assert.equal(recheckRetroRef(ref, acts, { doc: 'other.md', requested: new Set() }).ok, false)
  const req = feed({ purpose: 'retro', stories: [story({ epic: 1, ledgerLines: [], retroRef: ref })] })
  assert.deepEqual(validate(req).errors, [])
  const sprint = 'development_status:\n  1-1-a: done\n'
  assert.equal(absorbPlan(req, sprint).stories[0].action, 'need-recheck')
  assert.equal(absorbPlan(req, sprint, { retro: { doc: 'e2-retro.md', actions: acts } }).stories[0].action, 'need-recheck') // 처리 이력 없음(astra H8)
  assert.equal(absorbPlan(req, sprint, { retro: { doc: 'e2-retro.md', actions: acts, requested: new Set() } }).stories[0].action, 'register')
  assert.equal(absorbPlan(req, sprint, { retro: { doc: 'e2-retro.md', actions: acts, requested: new Set([`e2-retro.md#2#1#${ref.fingerprint}`]) } }).stories[0].action, 'invalid')
})

test('sol L1: 선행 키는 엔진 두 파서가 함께 읽는 1~3자리만', () => {
  assert.match(errs(feed({ stories: [story({ dependsOn: ['1-1234'] })] })), /dependsOn: 짧은 스토리 키/)
  assert.deepEqual(validate(feed({ stories: [story({ dependsOn: ['123-999'] })] })).errors, [])
})

test('실제 대기열 4건과 같은 모양(sol M9 · 12-20 읽기만으로 확인한 칸 모양 재현)', () => {
  const ft = { fileTime: '2026-12-20T02:28:00.000Z' }
  // ① Baroos 20261218-1330 — 기준에 작업 트리가 섞임(`<40자리> (+working-tree)`) · 양식 밖 칸 notForRunner·carry·retroPending·crossReview
  const baroos = { schema: SCHEMA_V1, id: 'feed-2026-12-18', project: 'Baroos', createdAt: '2026-12-18T04:13:07.771Z', requester: 'runner-feed', basis: { repo: 'C:/Projects/jng-os-runner', at: `${SHA} (+working-tree)`, since: SHA }, stories: [{ title: 't', ledgerLines: [11207], evidence: 'e', holdUntilDone: ['1-263'], expectedFiles: ['a.ts'], fiveCat: null, size: 'S', notes: 'n' }], candidates: [], notForRunner: [{ what: 'x' }], carry: [], retroActions: [], retroPending: { epics: [1] }, humanQuestions: [{ title: 'q', category: 'data-deletion', ledgerLine: 11211, fingerprint: 'f', recommend: 'ⓐ' }], applyBy: 'runner-window', crossReview: { model: 'sol 6.2' } }
  assert.equal(dispose(baroos, ft).disposition, 'hold')
  // ② BarosOne 20261219-answers — 짧은 기준 번호 · createdAt 없음 · humanAnswers(line/story) · techSurveys·engineItems·carryUpdate · 스토리 note 에 ⏸
  const one1 = { ...V1({ basis: { repo: 'C:/Projects/baros-runner', at: 'b73b32d9', since: 'b73b32d9', answersTo: 'x' } }), techSurveys: [{ line: 479 }], engineItems: [{ line: 403 }], carryUpdate: 'c' }
  delete one1.techNotes
  assert.equal(dispose(one1, ft).disposition, 'hold') // 확인 수단 없이는 짧은 번호 = 기준 불명
  assert.equal(dispose(one1, { ...ft, resolveCommit: (r, s) => (s === 'b73b32d9' ? SHA : null) }).disposition, 'accept')
  // ③ BarosOne 20261220-1128 — 원장 줄 없는 스토리가 답 지문(f6913e35f8)에 이어짐 · techNotes
  const one2 = V1({ basis: { repo: 'C:/Projects/baros-runner', at: '274e2da1', since: 'b73b32d9' }, stories: [V1().stories[1]] })
  const d2 = dispose(one2, { ...ft, resolveCommit: () => SHA })
  assert.equal(d2.disposition, 'accept')
  assert.equal(d2.request.stories[0].answerRef, 'a2')
  // ④ BarosBid 20261220-1110 — schema 대신 form · basis·requester 없음 · stories [] · humanAnswers(topic/by/on/left)
  const bid = { form: SCHEMA_V1, id: 'feed-2026-12-20-answers', createdAt: '2026-12-20T11:10+09:00', project: 'barosbid', applyBy: 'runner-window', stories: [], note: 'n', humanAnswers: [{ topic: '①', answer: '승인', by: '박장훈', on: '2026-12-20', left: 'l' }] }
  const d4 = dispose(bid, ft)
  assert.equal(d4.disposition, 'hold')
  assert.match(d4.reasons.join(), /basis 칸 없음/)
})

// ── astra 6.3 지적 시험 ──
test('astra H1: 대기열 폴더 이름 대소문자 변형도 같은 출처(Windows)', () => {
  assert.deepEqual(channelOf('C:/state/runner-feed/QUEUE/r.json', 'orch'), { error: channelOf('C:/state/runner-feed/QUEUE/r.json', 'orch').error })
  assert.match(channelOf('C:/state/runner-feed/QUEUE/r.json', 'orch').error, /폴더/)
  assert.equal(channelOf('C:/state/runner-feed/Queue-Orch/r.json').channel, 'orch')
})
test('astra H2: CRLF 상태표 · 꼬리표 뒤에 주석이 붙어도 already · 같은 꼬리표 두 줄 = conflict', () => {
  const req = feed({ id: 'feed-c', stories: [story({ epic: 1 })] })
  const first = absorbPlan(req, 'development_status:\r\n  1-1-a: done\r\n').stories[0]
  assert.equal(first.action, 'register')
  const crlf = 'development_status:\r\n  1-1-a: done\r\n' + first.row + '\r\n'
  assert.equal(absorbPlan(req, crlf).stories[0].action, 'already')
  assert.equal(absorbPlan(req, 'development_status:\n  1-1-a: done\n' + first.row + ' ⏸사람(결정)\n').stories[0].action, 'already')
  assert.equal(absorbPlan(req, 'development_status:\n' + first.row + '\n' + first.row.replace(/ {2}1-2-/, '  1-3-') + '\n').stories[0].action, 'conflict')
})
test('astra H3: done 값 변형(done pending · done#x · 콜론 앞 공백 줄)은 done 아님', () => {
  const dg = { doneGate: ['1-1'] }
  assert.equal(gateDecision(dg, 'development_status:\n  1-1-a: done pending\n').action, 'wait')
  assert.equal(gateDecision(dg, 'development_status:\n  1-1-a: done#pending\n').action, 'wait')
  assert.equal(gateDecision(dg, 'development_status:\n  1-1-a: done\n  1-1-b : review\n').action, 'wait')
  assert.equal(gateDecision(dg, 'development_status:\r\n  1-1-a: done\r\n').action, 'register')
})
test('astra H5: 유니코드 줄바꿈(U+2028·U+2029)은 검사에서 거부 · 등재 글에도 안 남음 · 실제 편성기 파서로 확인', () => {
  assert.match(errs(feed({ stories: [story({ evidence: '근거\u2028### Story 3.2: 가짜' })] })), /줄바꿈/)
  assert.match(errs(feed({ stories: [story({ notes: '메모\u2029depends-on: 8.9' })] })), /줄바꿈/)
  const s = story({ evidence: '근거\u2028### Story 3.2: 가짜', notes: '메모\u2029depends-on: 8.9' })
  const sec = renderEpicSection('1-9-x', s, 'feed-u')
  assert.equal(epicSection('# E\n\n' + sec, '3-2'), '')
  assert.deepEqual(parseDependsOn(sec), [])
})
test('astra H6: 제목에만 있는 목업 표식도 편성기가 본문에서 본다', () => {
  const sec = renderEpicSection('1-9-x', story({ title: '새 화면 UX-DR-27 견적 목록', evidence: '원장 L35' }), 'feed-m')
  const body = epicSection('# E\n\n' + sec, '1-9')
  assert.match(body, /새 화면 UX-DR-27/)
  const r = mockupGateOk(body, '1-9-x', { items: {} }, { marker: '새 화면', ruleId: 'UX-DR-27', mockupsDir: 'mockups' })
  assert.equal(r.ok, false)
})
test('astra H7: 등록 안 된 프로젝트 이름 거부 · 기대 프로젝트와 다르면 거부', () => {
  assert.match(errs(feed({ project: 'P' })), /project 는/)
  assert.match(errs(feed({ project: 'BarosBid' }), { project: 'Baroos' }), /불일치/)
})
test('astra H8: 같은 회고 조치 두 번 · 닫힌 조치 · 자료 모자람은 등재 안 함', () => {
  const act = { epic: 1, actionNo: 1, action: 'x', owner: 'runner' }
  const ref = { doc: 'r.md', epic: 1, actionNo: 1, owner: 'runner', fingerprint: retroFingerprint(act) }
  const req = feed({ purpose: 'retro', stories: [story({ epic: 1, ledgerLines: [], retroRef: ref }), story({ title: '둘째', epic: 1, ledgerLines: [], retroRef: ref })] })
  const sprint = 'development_status:\n  1-1-a: done\n'
  const p = absorbPlan(req, sprint, { retro: { doc: 'r.md', actions: [act], requested: new Set() } })
  assert.deepEqual(p.stories.map((s) => s.action), ['register', 'invalid'])
  assert.equal(absorbPlan(req, sprint, { retro: { actions: [act], requested: new Set() } }).stories[0].action, 'need-recheck')
  assert.equal(absorbPlan(req, sprint, { retro: { doc: 'r.md', actions: [{ ...act, status: 'done' }], requested: new Set() } }).stories[0].action, 'invalid')
})
test('astra M1: 승인 칸의 경로·배열·결합문자 변형도 거부', () => {
  for (const k of ['humanConfirmed[0]', 'approval.businessApproved', 'humanConfirme\u0301d']) {
    assert.equal(disposeText(JSON.stringify(feed({ reference: { note: { [k]: true } } }))).disposition, 'reject', k)
  }
})
test('astra M2: dependsOn 선행 줄이 여럿이거나 편성기가 모르는 상태면 등재 안 함', () => {
  assert.equal(gateDecision({ dependsOn: ['1-1'] }, 'development_status:\n  1-1-a: done\n  1-1-b: in-progress\n').action, 'invalid')
  assert.equal(gateDecision({ dependsOn: ['1-1'] }, 'development_status:\n  1-1-a: closed\n').action, 'invalid')
  assert.equal(gateDecision({ dependsOn: ['1-1'] }, 'development_status:\n  1-1-a: in-progress\n').action, 'register')
})
test('astra M3: 메모·5범주·예상 파일만 바뀌어도 같은 꼬리표가 아니다(conflict)', () => {
  const req = feed({ id: 'feed-f', stories: [story({ epic: 1 })] })
  const r = absorbPlan(req, 'development_status:\n  1-1-a: done\n').stories[0]
  const s2 = 'development_status:\n  1-1-a: done\n' + r.row + '\n'
  for (const o of [{ notes: '배포 안전장치 메모' }, { fiveCat: '외부 발송' }, { expectedFiles: ['a/b.mjs'] }]) {
    assert.equal(absorbPlan(feed({ id: 'feed-f', stories: [story({ epic: 1, ...o })] }), s2).stories[0].action, 'conflict', JSON.stringify(o))
  }
})
test('astra M4: epics 에만 있는 번호는 다시 쓰지 않음 · 꼬리표만 있고 절 없으면 conflict', () => {
  const req = feed({ id: 'feed-e', stories: [story({ epic: 1 })] })
  const sprint = 'development_status:\n  1-8-a: done\n'
  assert.match(absorbPlan(req, sprint, { epicsText: '### Story 1.9: 기존 작업\n' }).stories[0].key, /^1-10-/)
  const r = absorbPlan(req, sprint).stories[0]
  assert.equal(absorbPlan(req, sprint + r.row + '\n', { epicsText: '' }).stories[0].action, 'conflict')
  assert.equal(absorbPlan(req, sprint + r.row + '\n', { epicsText: r.section }).stories[0].action, 'already')
})
test('astra M5·M6: v1 답 연결은 완전한 토큰만 · 잘못된 배열은 보류', () => {
  const v1 = { schema: SCHEMA_V1, id: 'v', project: 'BarosOne', createdAt: '2026-12-19T00:00:00.000Z', basis: { at: SHA }, stories: [{ title: 'X', evidence: 'Q11 답', ledgerLines: [] }], humanAnswers: [{ key: 'Q1', answer: 'x' }, { key: 'Q11', answer: 'y' }] }
  const m = migrateV1(v1)
  assert.equal(m.request.stories[0].answerRef, 'a2')
  assert.equal(migrateV1({ ...v1, stories: { title: 'X', evidence: 'Q11' } }).status, 'hold')
  assert.equal(migrateV1({ ...v1, humanAnswers: { key: 'Q1' } }).status, 'hold')
})
test('astra M8: 확인 수단이 있으면 v2 기준 커밋도 러너 클론에서 확인', () => {
  assert.equal(dispose(feed(), { resolveCommit: () => null }).disposition, 'hold')
  assert.equal(dispose(feed(), { resolveCommit: (r, s) => s }).disposition, 'accept')
})
// ── 다른 창(중요작업·역할별테스트·라스트점검)이 낸 요청서(👤 2026-12-26) ──
const REPORT = { file: '_bmad-output/implementation-artifacts/LAST-CHECK-2026-12-26/REPORT.md', item: '찾은 것 3번' }
const reported = (o = {}) => story({ ledgerLines: [], reportRef: REPORT, epic: 1, ...o })
const SPRINT1 = 'development_status:\n  1-1-a: done\n'

test('출처: 일반 대기열은 허용 목록 4개만 · 총괄 대기열은 orchestrator 만 · retro 는 러너일감만', () => {
  for (const origin of ['important-work', 'role-test-together', 'last-check']) {
    assert.deepEqual(validate(feed({ origin })).errors, [], origin)
    assert.equal(dispose(feed({ origin })).disposition, 'accept', origin)
    assert.match(errs(orch({ origin }), { channel: 'orch' }), /origin:"orchestrator" 필수/, origin)
    const ref = { doc: 'r.md', epic: 3, actionNo: 1, owner: 'runner', fingerprint: 'd'.repeat(16) }
    assert.match(errs(feed({ origin, purpose: 'retro', stories: [story({ ledgerLines: [], retroRef: ref })] })), /retro 목적 요청은 origin:"runner-feed" 만/, origin)
  }
  for (const origin of ['foo', undefined, ['last-check']]) assert.match(errs(feed({ origin })), /일반 대기열 요청의 origin 은/)
  for (const origin of ['important-work', 'role-test-together', 'last-check']) assert.match(errs(feed({ origin, purpose: 'refill' })), /refill 목적 요청은 origin:"runner-feed" 만/) // 다른 창은 feed 만(sol 12-26)
})

test('reportRef: 다른 창 요청만 근거로 인정 · 러너일감·총괄은 거부 · 근거 셋 다 없으면 거부', () => {
  for (const origin of ['important-work', 'role-test-together', 'last-check']) assert.deepEqual(validate(feed({ origin, stories: [reported()] })).errors, [], origin)
  const rf = errs(feed({ stories: [reported()] }))
  assert.match(rf, /reportRef 는 origin 이 .* 요청에만/)
  assert.match(rf, /근거 원장 줄\(ledgerLines\) 또는 answerRef 필수/) // 러너일감의 근거로 세지 않는다
  assert.match(errs(feed({ stories: [reported({ ledgerLines: [35] })] })), /reportRef 는 origin 이/)
  assert.match(errs(orch({ stories: [reported({ ledgerLines: [35] })] }), { channel: 'orch' }), /reportRef 는 origin 이/)
  assert.match(errs(feed({ origin: 'last-check', stories: [story({ ledgerLines: [] })] })), /근거 원장 줄\(ledgerLines\) 또는 answerRef 또는 reportRef 필수/)
})

test('reportRef: 모양 오류 거부 · retro 목적 금지 · v1 에 섞이면 혼합', () => {
  const e = (reportRef) => errs(feed({ origin: 'last-check', stories: [reported({ reportRef })] }))
  for (const file of ['', '  ', undefined, '../x.md', 'docs/../../x.md', 'docs/ .. /x.md', '/etc/x.md', 'C:/x.md', 'docs\\x.md', './x.md', 'docs/⏸.md', 'a\nb.md']) assert.match(e({ ...REPORT, file }), /reportRef: file/, String(file))
  for (const item of ['', ' ', undefined, 3, '⏸ 3번', '3번\n### Story 9.9: 가짜']) assert.match(e({ ...REPORT, item }), /reportRef: item/, String(item))
  assert.match(e('REPORT.md#3'), /reportRef 는 객체/)
  assert.match(e(null), /reportRef 는 객체/)
  assert.match(e({ ...REPORT, line: 3 }), /reportRef: 모르는 칸 line/)
  const ref = { doc: 'r.md', epic: 3, actionNo: 1, owner: 'runner', fingerprint: 'd'.repeat(16) }
  assert.match(errs(feed({ purpose: 'retro', stories: [reported({ retroRef: ref })] })), /retro 목적 스토리에 reportRef 금지/)
  assert.match(migrateV1(V1({ stories: [{ ...V1().stories[0], reportRef: REPORT }] })).reasons[0], /혼합/)
})

test('runnerOptOut: 중요작업만 · true 만 · 상태표 주석을 편성기가 편성 제외로 읽는다(두 모드) · 다시 처리하면 already', () => {
  const req = feed({ id: '20261226-1010-important-work-crm', origin: 'important-work', stories: [reported({ runnerOptOut: true, dependsOn: ['1-1'] }), reported({ title: '러너 몫', reportRef: { ...REPORT, item: '찾은 것 4번' } })] })
  assert.deepEqual(validate(req).errors, [])
  for (const origin of ['runner-feed', 'role-test-together', 'last-check']) assert.match(errs(feed({ origin, stories: [story({ runnerOptOut: true })] })), /runnerOptOut 은 origin:"important-work" 요청에만/, origin)
  assert.match(errs(orch({ stories: [story({ runnerOptOut: true })] }), { channel: 'orch' }), /runnerOptOut 은 origin/)
  for (const v of [false, 'true', 1, null]) assert.match(errs(feed({ origin: 'important-work', stories: [story({ runnerOptOut: v })] })), /runnerOptOut 은 true 만/)
  const [out, normal] = absorbPlan(req, SPRINT1).stories
  assert.equal(out.action, 'register')
  assert.match(out.row, /# ⏸선행\(1\.1\) · ⏸ 러너 편성 제외\(대화형 창 전담\) · 러너일감 20261226-1010-important-work-crm#1:[0-9a-f]{8}$/)
  assert.equal(parseSprint(out.row)[0].optOut, true)
  assert.doesNotMatch(out.section, /⏸/)
  assert.doesNotMatch(normal.row, /⏸/)
  for (const config of [FULL, GUARDED]) {
    const r = runPlan(['  1-1-a: done', out.row, normal.row], out.section + '\n' + normal.section, config)
    assert.equal(r.picked(out.key), false)
    assert.equal(r.picked(normal.key), true)
  }
  assert.equal(absorbPlan(req, SPRINT1 + out.row + '\n').stories[0].action, 'already')
  // 러너 창이 편성 제외 주석만 지운 줄 — 편성 대상이 되고, 다시 plan 하면 여전히 already
  const released = out.row.replace('⏸ 러너 편성 제외(대화형 창 전담) · ', '')
  assert.ok(!parseSprint(released)[0].optOut)
  assert.equal(absorbPlan(req, SPRINT1 + released + '\n', { epicsText: out.section }).stories[0].action, 'already')
})

test('plan: 보고서 근거 = 러너 창 손 반영 · epics 절에 보고서 줄 · 명령줄 출력에 출처', () => {
  const req = feed({ origin: 'last-check', stories: [reported()] })
  const [s] = absorbPlan(req, SPRINT1).stories
  assert.equal(s.manual, true)
  assert.ok(s.section.includes(`\n- 보고서 근거: ${REPORT.file} — ${REPORT.item}\n`))
  assert.equal(absorbPlan(feed({ origin: 'last-check', stories: [reported({ ledgerLines: [35] })] }), SPRINT1).stories[0].manual, false)
  const root = mkdtempSync(join(tmpdir(), 'rl-origin-'))
  const at = (n, t) => { const f = join(root, n); writeFileSync(f, t, 'utf8'); return f }
  const cli = fileURLToPath(new URL('./request-lib.mjs', import.meta.url))
  const out = execFileSync('node', [cli, 'plan', at('r.json', JSON.stringify(req)), '--project', 'Baroos', '--sprint', at('s.yaml', SPRINT1), '--epics', at('e.md', '# Epics\n')], { encoding: 'utf8' })
  assert.match(out, /출처 last-check/)
  assert.match(out, /register · 보고서 근거\(러너 창 손 반영\)/)
})

test('다른 창 요청 id: <YYYYMMDD>-<HHMM>-<origin>[-꼬리] 만 · 러너일감·총괄은 기존 규칙 그대로', () => {
  for (const origin of OTHER) {
    for (const id of [`20261226-1010-${origin}`, `20261226-2359-${origin}-crm-2`]) assert.deepEqual(validate(feed({ origin, id })).errors, [], id)
    const other = OTHER.find((o) => o !== origin)
    for (const id of [`20261226-1010-${other}`, `2026-12-26-1010-${origin}`, `20261326-1010-${origin}`, `20261232-1010-${origin}`, `20261226-2460-${origin}`, `20261226-101-${origin}`, `20261226-${origin}`, origin, `x20261226-1010-${origin}`, `20261226-1010-${origin}-`, `20261226-1010-${origin}-CRM`, `20261226-1010-${origin}-a_b`, `20261226-1010-${origin}crm`, 'feed-2026-12-20']) {
      assert.match(errs(feed({ origin, id })), /id 는 <YYYYMMDD>-<HHMM>-/, id)
    }
    assert.match(errs(feed({ origin, id: `20261226-1010-${origin}-${'a'.repeat(80)}` })), /1~80자/)
  }
  for (const id of ['feed-2026-12-20', 'feed-t', '20261226-1010-last-check']) assert.deepEqual(validate(feed({ id })).errors, [], id)
  assert.deepEqual(validate(orch({ id: 'orch-1' }), { channel: 'orch' }).errors, [])
})

test('reportRef 중복: 한 요청서 안 같은 항목 두 번 거부(앞뒤 공백 무시) · item·file 이 다르면 통과', () => {
  const two = (reportRef) => errs(feed({ origin: 'last-check', stories: [reported(), reported({ title: '둘째', reportRef })] }))
  assert.match(two({ ...REPORT }), /stories\[1\]: 같은 보고서 항목\(reportRef\)을 stories\[0\]/)
  assert.match(two({ file: ` ${REPORT.file}`, item: `${REPORT.item} ` }), /같은 보고서 항목/)
  assert.equal(two({ ...REPORT, item: '찾은 것 4번' }), '')
  assert.equal(two({ ...REPORT, file: 'docs/other.md' }), '')
})

test('plan: 같은 보고서 항목이 다른 요청 id 로 이미 epics 에 있으면 conflict · 접두만 같으면 register · 자기 재처리는 already', () => {
  const first = feed({ origin: 'last-check', stories: [reported()] })
  const r = absorbPlan(first, SPRINT1, { epicsText: '# Epics\n' }).stories[0]
  assert.equal(r.action, 'register')
  const sprint = SPRINT1 + r.row + '\n'
  const epicsText = '# Epics\n\n' + r.section
  const again = (o = {}, epics = epicsText) => absorbPlan(feed({ origin: 'role-test-together', stories: [reported({ title: '다른 제목', ...o })] }), sprint, { epicsText: epics }).stories[0]
  const c = again()
  assert.equal(c.action, 'conflict')
  assert.equal(c.why, '같은 보고서 항목이 이미 등재됨 — 중복(스토리 1.2)')
  assert.equal(c.row, undefined)
  assert.equal(again({}, epicsText.replace(/\n/g, '\r\n')).action, 'conflict')
  assert.equal(again({ reportRef: { file: REPORT.file, item: ` ${REPORT.item} ` } }).action, 'conflict')
  assert.equal(again({ doneGate: ['1-2'] }).action, 'conflict') // 선행을 기다려도 풀리지 않는 중복
  assert.equal(again({}, `# Epics\n\n### Story 1.2: x\n\n## 부록\n- 보고서 근거: ${REPORT.file} — ${REPORT.item}\n`).why, '같은 보고서 항목이 이미 등재됨 — 중복') // 스토리 절 밖이면 번호 없이
  for (const item of ['찾은 것 3번 추가', '찾은 것 3', '찾은 것']) assert.equal(again({ reportRef: { ...REPORT, item } }).action, 'register', item)
  assert.equal(absorbPlan(first, sprint, { epicsText }).stories[0].action, 'already')
  assert.equal(absorbPlan(first, SPRINT1, { epicsText }).stories[0].why, 'epics 절은 있는데 상태표 줄이 없다 — 복구 대상(스토리 1.2)') // 반만 등재(sol 12-26)
  assert.equal(again({}, '\uFEFF' + `- 보고서 근거: ${REPORT.file} — ${REPORT.item}\n`).action, 'conflict') // 선두 BOM
  assert.match(errs(feed({ origin: 'last-check', stories: [reported({ reportRef: { file: 'a.md — b', item: 'c' } })] })), /reportRef: file\(/) // 줄표가 든 file 은 file·item 경계를 흐린다
  assert.equal(absorbPlan(feed({ id: 'feed-x', stories: [story({ epic: 1 })] }), sprint, { epicsText }).stories[0].action, 'register') // 보고서 근거 없는 러너일감은 그대로
})

test('파일 이름(CLI): queue/ 안 다른 창 요청은 <id>.json 만 · 러너일감 파일과 다른 폴더 초안은 이름을 안 본다', () => {
  const root = mkdtempSync(join(tmpdir(), 'rl-name-'))
  const at = (dir, name, body) => { mkdirSync(join(root, dir), { recursive: true }); const f = join(root, dir, name); writeFileSync(f, body, 'utf8'); return f }
  const cli = fileURLToPath(new URL('./request-lib.mjs', import.meta.url))
  const run = (...a) => { try { return { code: 0, out: execFileSync('node', [cli, ...a], { encoding: 'utf8' }) } } catch (e) { return { code: e.status, out: e.stdout } } }
  const req = feed({ origin: 'last-check', stories: [reported()] })
  const body = JSON.stringify(req)
  const good = at('queue', `${req.id}.json`, body)
  const wrong = at('queue', '20261226-1011-last-check.json', body)
  const draft = at('draft', 'request.json', body)
  const planArgs = ['--project', 'Baroos', '--sprint', at('p', 's.yaml', SPRINT1), '--epics', at('p', 'e.md', '# Epics\n')]
  for (const f of [good, draft]) {
    assert.equal(run('validate', f).code, 0, f)
    assert.match(run('dispose', f).out, /받음\(등재 대상\)/, f)
    assert.equal(run('plan', f, ...planArgs).code, 0, f)
  }
  assert.equal(run('validate', wrong).code, 1)
  assert.match(run('validate', wrong).out, /대기열 파일 이름은 <id>\.json/)
  assert.match(run('dispose', wrong).out, /거부 → rejected\/.*대기열 파일 이름은/)
  assert.match(run('dispose', wrong, '--resolve').out, /거부 → rejected\/.*대기열 파일 이름은/) // 기준 커밋 보류보다 먼저
  const p = run('plan', wrong, ...planArgs)
  assert.equal(p.code, 1)
  assert.doesNotMatch(p.out, /register/)
  assert.equal(run('validate', at('queue', '20261226-1010-feed.json', JSON.stringify(feed()))).code, 0)
})

test('astra L1: 자동 배정이 3자리를 넘으면 오류', () => {
  assert.ok(assignKeys([story({ epic: 2 })], 'development_status:\n  2-999-x: done\n')[0].error)
})
