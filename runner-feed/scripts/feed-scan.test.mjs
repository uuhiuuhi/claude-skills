// node --test runner-feed/scripts/feed-scan.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  parseLedger, newOpenSince, statusMap, queuedCount, epicsAwaitingRetro, openRetroActions,
  humanHeldStories, pickCandidates, fileListOf, buildRequest, scan, gateCheck, requestedLines,
} from './feed-scan.mjs'
import { validate, retroFingerprint, recheckRetroRef } from './request-lib.mjs'

const LEDGER_BASE = [
  '# Deferred Work',
  '## Deferred from: Story 2.62 dev — 범위 밖 관찰',
  '- [2.62][관찰][low · 5범주 · 배포 안전장치] **설정 파일이 바뀐 라운드는 검사가 얹히지 않는다** [`tools/qa/test-affected.mjs`]',
  '- ~~[2.62][관찰][low] **닫힌 줄**~~',
  '## Deferred from: Story 2.65 dev — 범위 밖 관찰 (소유 = 사람 확인)',
  '- [2.65][Defer][low] **공개 가입 OFF 를 사람이 확인한 날짜 행이 없다** [`supabase/CLOUD-SETTINGS.md`]',
].join('\n')
const LEDGER_NOW = LEDGER_BASE + '\n' + [
  '## Deferred from: Story 2.64 dev — 범위 밖 관찰',
  '- [2.64][Defer][low] **형제 목은 수신자를 남기지 않는다** [`tests/tickets/alertApi.test.ts`]',
  '- [2.64][Defer][low] **다른 스토리 파일과 겹치는 줄** [`src/shared/x.ts`]',
].join('\n')
const SPRINT = (s62, s64) => [
  'development_status:',
  '  epic-2: in-progress',
  `  2-62-래퍼-꼬리-3: ${s62}`,
  `  2-64-수신자-기록: ${s64}`,
  '  2-70-다른-일: backlog',
  '  11-5-렌탈: backlog  # ⏸ 이연 확정(👤 범위 판단)',
  '  epic-16: done',
  '  epic-16-retrospective: optional',
  '  epic-6: done',
  '  epic-6-retrospective: done',
].join('\n')

test('원장: 열린 줄 · 닫힌 줄 · 출처 스토리 · 5범주 · 파일 · 사람 몫', () => {
  const items = parseLedger(LEDGER_BASE)
  assert.equal(items.length, 3)
  assert.deepEqual(items.map((x) => x.open), [true, false, true])
  assert.equal(items[0].story, '2-62')
  assert.equal(items[0].fiveCat, true)
  assert.deepEqual(items[0].files, ['tools/qa/test-affected.mjs'])
  assert.equal(items[2].humanOwned, true)
})

test('지난번 뒤로 새로 열린 줄만 고른다', () => {
  const fresh = newOpenSince(parseLedger(LEDGER_BASE), parseLedger(LEDGER_NOW))
  assert.deepEqual(fresh.map((x) => x.story), ['2-64', '2-64'])
})

test('상태표: 대기 수 · 회고 대기 에픽 · 사람 몫 스토리', () => {
  const t = SPRINT('in-progress', 'done')
  assert.equal(queuedCount(t), 2)
  assert.deepEqual(epicsAwaitingRetro(t), [16])
  assert.deepEqual(humanHeldStories(t).map((x) => x.key), ['11-5-렌탈'])
})

test('후보: 새 줄 · 막 끝난 출처 · 돌고 있는 출처(조건부) · 겹침 보류 · 사람 몫은 정리표로', () => {
  const r = pickCandidates({
    items: parseLedger(LEDGER_NOW), baseItems: parseLedger(LEDGER_BASE),
    now: statusMap(SPRINT('in-progress', 'done')), base: statusMap(SPRINT('in-progress', 'review')),
    active: [{ key: '2-70-다른-일', files: ['src/shared/x.ts'] }],
  })
  const by = Object.fromEntries(r.candidates.map((c) => [c.head.slice(0, 6), c]))
  assert.deepEqual(by['설정 파일이'].doneGate, ['2-62'])
  assert.deepEqual(by['설정 파일이'].why, ['source-active'])
  assert.deepEqual(by['형제 목은 '].doneGate, ['2-64']) // 출처가 기준 판에 done 이어도 조건은 남긴다 — 받는 쪽이 지금 상태표로 다시 본다(astra H4)
  assert.deepEqual(by['형제 목은 '].why, ['new-open', 'source-just-done'])
  assert.deepEqual(by['다른 스토리'].doneGate, ['2-64', '2-70']) // 출처(2.64) + 같은 파일 스토리
  assert.equal(r.human.length, 0) // 사람 몫 줄(2.65)은 새 줄도 출처 변화도 아니라 후보에 오르지 않는다
})

test('지난번 「다음 후보」(이월) 는 머리 문장 또는 L번호로 다시 잡고, 사람 몫이면 정리표로 보낸다', () => {
  const items = parseLedger(LEDGER_BASE)
  const r = pickCandidates({ items, now: statusMap(SPRINT('done', 'done')), carry: ['L6', '설정 파일이 바뀐'] })
  assert.deepEqual(r.candidates.map((c) => c.line), [3])
  assert.equal(r.human.length, 1)
  assert.equal(r.human[0].item.line, 6)
})

test('닫힌 줄은 이월 목록에 있어도 후보가 아니다', () => {
  const r = pickCandidates({ items: parseLedger(LEDGER_BASE), now: new Map(), carry: ['닫힌 줄'] })
  assert.equal(r.candidates.length, 0)
})

test('회고 조치: action_items 중 open 만', () => {
  const t = 'x: 1\naction_items:\n  - epic: 16\n    action: "고아 객체 확인"\n    owner: "개발"\n    status: open\n  - epic: 16\n    action: "끝난 것"\n    status: done\n'
  assert.deepEqual(openRetroActions(t).map((a) => a.action), ['고아 객체 확인'])
  assert.deepEqual(openRetroActions('```yaml\naction_items:\n  - epic: 3\n    action: "a"\n    status: open\n```\n뒤').length, 1)
})

test('File List 읽기', () => {
  assert.deepEqual(fileListOf('## Dev\n### File List\n- `src/a/b.ts`\n- tests/c.test.ts\n## Change Log\n- `src/z.ts`'), ['src/a/b.ts', 'tests/c.test.ts'])
})

test('요청서 v2 초안: 출처·목적·기준 커밋 · 후보는 참고 칸 · 승인 칸 없음', () => {
  const at = 'a'.repeat(40)
  const req = buildRequest({ basis: { repo: 'R', at, since: null, gatesAt: '2026-12-20T00:00:00.000Z' }, candidates: [{ line: 3 }], human: [], gates: [], pending: [], retro: { openActions: [] } }, { project: 'Baroos', id: 'feed-1', now: new Date('2026-12-10T00:00:00Z') })
  assert.equal(req.schema, 'runner-feed/request/2')
  assert.equal(req.origin, 'runner-feed')
  assert.equal(req.purpose, 'feed')
  assert.equal(req.basis.at, at)
  assert.equal(req.basis.since, undefined)
  assert.deepEqual(req.stories, [])
  assert.deepEqual(req.reference.candidates, [{ line: 3 }])
  assert.equal('applyBy' in req || 'requester' in req, false)
  assert.equal(validate(req).ok, false) // 스토리·질문 없는 초안은 그대로 내면 「빈 요청」
  // 창이 스토리를 채우면 받는 쪽 검사기를 통과한다
  req.stories.push({ title: '설정 파일 라운드 검사', ledgerLines: [3], evidence: '원장 L3', doneGate: ['2-62'], expectedFiles: ['tools/qa/test-affected.mjs'], size: 'S' })
  const v = validate(req, { channel: 'feed', project: 'Baroos' })
  assert.deepEqual(v.errors, [])
})

test('git 커밋 판 읽기 · 지난번 비교 · 대기 상한이면 쉼 · 저장소 안 출력 거부', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-'))
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' })
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't')
  mkdirSync(join(dir, 'a'))
  writeFileSync(join(dir, 'a/dw.md'), LEDGER_BASE); writeFileSync(join(dir, 'a/ss.yaml'), SPRINT('in-progress', 'review'))
  g('add', '.'); g('commit', '-qm', 'base')
  const base = g('rev-parse', 'HEAD').trim()
  writeFileSync(join(dir, 'a/dw.md'), LEDGER_NOW); writeFileSync(join(dir, 'a/ss.yaml'), SPRINT('in-progress', 'done'))
  g('add', '.'); g('commit', '-qm', 'now')
  const adapter = { repo: dir, sprintStatus: 'a/ss.yaml', deferredWork: 'a/dw.md', storiesDir: 'a', maxQueued: 1 }
  const r = scan({ adapter, at: 'HEAD', since: base })
  assert.match(r.basis.at, /^[0-9a-f]{40}$/) // HEAD 를 40자리로 확정(작업 트리 기준 금지)
  assert.equal(r.basis.since, base)
  assert.equal(r.candidates.length, 3)
  assert.equal(r.idle, true) // 대기 2건 > 상한 1
  assert.deepEqual(r.pending.map((p) => p.key), ['11-5-렌탈'])

  const cli = fileURLToPath(new URL('./feed-scan.mjs', import.meta.url))
  const ad = join(dir, '..', `rf-adapter-${Date.now()}.json`)
  writeFileSync(ad, JSON.stringify(adapter))
  let code = 0
  try { execFileSync('node', [cli, '--adapter', ad, '--out', join(dir, 'out')], { stdio: 'ignore' }) } catch (e) { code = e.status }
  assert.equal(code, 3)
  assert.equal(existsSync(join(dir, 'out')), false)
})

test('N10: 기준 커밋 판 후보와 「지금」 사람 게이트를 따로 읽어 대조 — --at 을 줘도 게이트를 놓치지 않는다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-n10-'))
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' })
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't')
  mkdirSync(join(dir, 'a'))
  writeFileSync(join(dir, 'a/dw.md'), LEDGER_NOW); writeFileSync(join(dir, 'a/ss.yaml'), SPRINT('in-progress', 'done'))
  g('add', '.'); g('commit', '-qm', 'basis')
  const at = g('rev-parse', 'HEAD').trim()
  // 기준 커밋 뒤(작업 트리 · 아직 커밋 전): 2-62 가 사람 몫으로 멈췄고 2-70 도 사람 게이트(human-gates.json)
  writeFileSync(join(dir, 'a/ss.yaml'), SPRINT('in-progress  # ⏸사람(대표 결정)', 'done'))
  const hg = join(dir, '..', `rf-hg-${Date.now()}.json`)
  writeFileSync(hg, JSON.stringify({ humanGates: [{ key: '2-70-다른-일', type: 'gate', cls: 3 }, { key: '2-64-수신자-기록', type: 'gate', cls: 2 }] }))
  const adapter = { repo: dir, sprintStatus: 'a/ss.yaml', deferredWork: 'a/dw.md', storiesDir: 'a', humanGates: hg }
  const r = scan({ adapter, at, since: null })
  assert.equal(r.basis.at, at)
  assert.ok(r.basis.gatesAt)
  const c62 = r.candidates.find((c) => c.story === '2-62')
  assert.deepEqual(c62.waitsOnHuman, ['2-62']) // 출처가 지금 사람 몫 → 빼지 않고 표시(후보를 놓치지 않게)
  assert.deepEqual(r.gateCheck.blocked, [c62.line])
  assert.deepEqual(r.gateCheck.newGates, ['2-62', '2-70']) // ② 단계 B(cls 2)는 사람 몫으로 세지 않는다
  assert.match(r.warnings[0], /미커밋 변경/)
  // doneGate 선행이 지금 사람 몫이면 후보는 두고 표시만
  const g0 = gateCheck({ candidates: [{ line: 1, story: '2-62', doneGate: ['2-70'] }], basisSprint: SPRINT('in-progress', 'done'), nowSprint: SPRINT('in-progress', 'done'), gateKeys: ['2-70-다른-일'] })
  assert.deepEqual(g0.candidates[0].waitsOnHuman, ['2-70'])
})

test('기준 커밋을 못 정하면 멈춘다(작업 트리로 대신하지 않는다)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-nogit-'))
  assert.throws(() => scan({ adapter: { repo: dir, sprintStatus: 'x', deferredWork: 'y', storiesDir: 'z' } }), /기준 커밋을 못 정함/)
})

test('회고 조치: 재검사 조건(문서·조치 번호·담당·지문) — 내용이 바뀌거나 담당이 사람이면 통과 못 함', () => {
  const t = 'action_items:\n  - epic: 16\n    action: "끝난 것"\n    owner: "runner"\n    status: done\n  - epic: 16\n    action: "고아 객체 확인"\n    owner: "runner"\n    status: open\n'
  const [a] = openRetroActions(t)
  assert.equal(a.actionNo, 2) // 닫힌 것 포함 순번
  const ref = { doc: 'ss.yaml', epic: 16, actionNo: 2, owner: 'runner', fingerprint: retroFingerprint(a) }
  const o = { doc: 'ss.yaml', requested: new Set() }
  assert.equal(recheckRetroRef(ref, [a], o).ok, true)
  assert.equal(recheckRetroRef(ref, [a]).ok, false) // 문서·처리 이력 없이 통과 못 함(astra H8)
  assert.equal(recheckRetroRef(ref, [{ ...a, action: '바뀐 조치' }], o).ok, false)
  assert.equal(recheckRetroRef(ref, [{ ...a, owner: '사람' }], o).ok, false)
  assert.equal(recheckRetroRef(ref, [], o).ok, false)
  assert.equal(recheckRetroRef(ref, [a], { doc: 'ss.yaml', requested: new Set(['ss.yaml#16#2#' + ref.fingerprint]) }).ok, false)
})

test('게이트 대조는 편성기와 같은 사람 몫 판정 — 옛 「⏸ 러너 편성 제외」·⏸사람(…)·열린 결정 키(sol M4)', () => {
  const now = 'development_status:\n  2-62-a: in-progress  # ⏸ 러너 편성 제외\n  2-70-b: backlog  # ⏸사람(대표)\n  2-71-c: backlog\n'
  const g = gateCheck({ candidates: [{ line: 1, story: '2-62', doneGate: [] }, { line: 2, story: null, doneGate: ['2-70'] }, { line: 3, story: '2-71', doneGate: [] }], basisSprint: '', nowSprint: now, gateKeys: ['2-71-c'] })
  assert.deepEqual(g.candidates.map((c) => c.waitsOnHuman ?? []), [['2-62'], ['2-70'], ['2-71']])
  assert.deepEqual(g.newGates, ['2-62', '2-70', '2-71'])
})

test('어댑터 기준 입력이 절대 경로면 멈춘다 · 기준 커밋에 원장이 없으면 멈춘다(sol M5)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-m5-'))
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' })
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't')
  writeFileSync(join(dir, 'ss.yaml'), SPRINT('done', 'done')); g('add', '.'); g('commit', '-qm', 'x')
  assert.throws(() => scan({ adapter: { repo: dir, sprintStatus: join(dir, 'ss.yaml'), deferredWork: 'dw.md', storiesDir: 'a' } }), /저장소 상대 경로/)
  assert.throws(() => scan({ adapter: { repo: dir, sprintStatus: 'ss.yaml', deferredWork: 'dw.md', storiesDir: 'a' } }), /원장\(dw\.md\)이 없다/)
})

// ── astra 6.3 지적 시험 ──
test('astra H4: 출처가 done-pending(편성기는 done 으로 읽음)이면 겹침 검사 대상에서도 빠지지 않는다', () => {
  const sprint = 'development_status:\n  2-62-a: done-pending\n'
  const r = pickCandidates({ items: parseLedger(LEDGER_NOW), baseItems: [], now: statusMap(sprint), carry: ['L3'], active: [] })
  for (const c of r.candidates.filter((c) => c.story === '2-62')) assert.deepEqual(c.doneGate, ['2-62'])
})
test('astra M7: CRLF 상태표도 사람 몫 판정 · ⏸단계B(👤) 는 사람 몫 아님', () => {
  assert.deepEqual(humanHeldStories('development_status:\r\n  1-1-a: review  # 👤 결정\r\n').map((x) => x.key), ['1-1-a'])
  assert.deepEqual(humanHeldStories('development_status:\n  1-1-a: backlog  # ⏸단계B(👤 화면 확인)\n'), [])
})
test('astra M10: 대기열·보류에 이미 낸 원장 줄을 읽는다(읽기만)', () => {
  const root = mkdtempSync(join(tmpdir(), 'rf-q-'))
  const q = join(root, 'queue'); mkdirSync(q); mkdirSync(join(root, 'held'))
  writeFileSync(join(q, 'a.json'), JSON.stringify({ stories: [{ ledgerLines: [35, 36] }] }))
  writeFileSync(join(root, 'held', 'b.json'), JSON.stringify({ stories: [{ ledgerLines: [40] }] }))
  assert.deepEqual([...requestedLines(q).lines].sort(), [35, 36, 40])
  writeFileSync(join(q, 'bad.json'), '{')
  assert.match(requestedLines(q).error, /못 읽었다/)
})
