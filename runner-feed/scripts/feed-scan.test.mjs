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
  humanHeldStories, pickCandidates, fileListOf, buildRequest, scan,
} from './feed-scan.mjs'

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
  assert.deepEqual(by['설정 파일이'].holdUntilDone, ['2-62'])
  assert.deepEqual(by['설정 파일이'].why, ['source-active'])
  assert.deepEqual(by['형제 목은 '].holdUntilDone, [])
  assert.deepEqual(by['형제 목은 '].why, ['new-open', 'source-just-done'])
  assert.deepEqual(by['다른 스토리'].holdUntilDone, ['2-70'])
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

test('요청서: 러너 창이 반영 · 상태 파일 직접 쓰기 없음', () => {
  const req = buildRequest({ basis: {}, candidates: [], human: [], gates: [], pending: [], retro: { openActions: [] } }, { project: 'P', id: 'feed-1', now: new Date('2026-12-10T00:00:00Z') })
  assert.equal(req.schema, 'runner-feed/request/1')
  assert.equal(req.applyBy, 'runner-window')
  assert.deepEqual(req.stories, [])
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
