// 2026-12-23 회귀 시험 — ① 다른 스토리로 넘긴 high·5범주 지적의 유실(BarosOne 22-7) ② 구현자 기록 누락을 한도로 다뤄 반복(BarosOne 21-1).
// 실제 두 검토 경로는 runtime/engine-e2e.test.mjs 「이관 보호」·「구현자 기록」이 증명하고, 여기서는 판정·원장·편성 규칙을 문다.
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { plan } from './plan-queue.mjs'
import { foreignWait, openFindings, openGuardedForeign } from './story-ledger.mjs'
import { BREAKER_ENV_TOTAL, ENV_STOP, implementerRecord, limitNoWorkKeys, provenanceStopFromSlots, recordRound, shouldArchiveEvidence, stopBlocked, stopRecord, unmaskHeldStop } from './runner-rules.mjs'
import { foreignJudge, isGuardedFinding, setNoDeferPaths, violatesOwnAc } from './runtime/review-scope.mjs'
import { routeForeignFindings, settleForeignFindings } from './runtime/review-tail.mjs'
import { appendForeignDeferred, countOpenFindings, foreignReceipts, hasForeignReceipt, refreshFindings } from './runtime/story-writes.mjs'
import { renderReviewFindings } from './runtime/providers/codex.mjs'
import { bmadStateAgreesWithCode } from './runtime/completion-rules.mjs'

const temps = []
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }) })

const MD = (files, { status = 'in-progress', findings = '', tasks = '- [x] T1' } = {}) =>
  `# 스토리\n\nStatus: ${status}\n\n## Tasks / Subtasks\n\n${tasks}\n\n### Review Findings — 5차 (2026-12-17 · bmad-code-review)\n\n${findings}\n\n### File List\n\n${files.map((f) => `- \`${f}\``).join('\n')}\n\n## Dev Notes\n\n없음\n`
const HIGH = (path, detail = '이 스토리 변경이 아니다') => `- [ ] [Review][Patch][high] [다른 스토리 소관: ${path}] 결함 [${path}:47] — ${detail}`
const STORIES = {
  '21-1-mute': MD(['console/alerts.py', 'console/shared.py']),
  '20-4-old': MD(['console/old.py']),
  '20-8-site': MD(['console/site.py', 'console/shared.py']),
  '23-1-dropped': MD(['console/dropped.py']),
}
const SPRINT = 'development_status:\n  22-7-lock: in-progress\n  21-1-mute: in-progress\n  20-4-old: done\n  20-8-site: review\n  23-1-dropped: cancelled\n'
const judgeWith = (o = {}) => foreignJudge({ story: '22-7-lock', ownKey: '22-7-lock', ownText: MD(['console/lock.py']), sprintText: SPRINT, readStory: (k) => (STORIES[k] ? { key: k, text: STORIES[k] } : null), ...o })
const verdict = (path, full = HIGH(path), o) => judgeWith(o)({ path, full })

describe('[이관 판정] 담당이 하나로 확인되고 아직 안 끝났을 때만 ready', () => {
  it('정상 — 미완 스토리 하나가 소유하면 ready', () => {
    const v = verdict('console/alerts.py')
    assert.deepEqual([v.kind, v.owner], ['ready', '21-1-mute'])
    assert.equal(verdict('`console/alerts.py:47`').owner, '21-1-mute', '백틱·줄 번호가 붙은 경로')
  })
  it('실패 — 소유 미상 · done · 취소 · 여럿 · 파일마다 다른 담당 · 경로 없음 · 상태표 없음은 전부 wait', () => {
    for (const [path, why] of [['console/none.py', /찾지 못함/], ['console/old.py', /이미 끝남\(20-4-old=done\)/], ['console/dropped.py', /이미 끝남\(23-1-dropped=cancelled\)/], ['console/shared.py', /여럿\(21-1-mute, 20-8-site\)/], ['console/alerts.py · console/site.py', /담당이 다름/], ['', /경로가 없어/]]) {
      const v = verdict(path)
      assert.equal(v.kind, 'wait', path)
      assert.match(v.why, why)
    }
    assert.equal(verdict('console/alerts.py', undefined, { sprintText: null }).kind, 'wait')
    assert.equal(verdict('console/alerts.py', undefined, { readStory: () => { throw new Error('EACCES') } }).kind, 'wait')
  })
  it('22-7 실물 모양 — 이 스토리 File List·키 경로의 파일은 표식이 있어도 이 스토리 몫(own)', () => {
    assert.equal(verdict('console/alerts.py', undefined, { ownText: MD(['console/alerts.py']) }).kind, 'own')
    assert.equal(verdict('tests/test_22_7_ticket_lock.py').kind, 'own')
  })
  it('합격 조건(AC) 위반으로 적힌 지적은 담당이 확인돼도 own · 다른 스토리의 AC·AC 언급만 있는 문장은 아니다', () => {
    for (const t of ['결과 저장 전에 다시 켠 경우만 허용한 AC-8의 최종 상태 기준을 충족하지 못한다.', 'AC-1과 AC-7의 최초 발송 잠금 해제 요구까지 충족하지 못하게 된다', '이 스토리 AC 위반', 'AC-2=fail', '합격 조건 3 을 어긋나게 한다', 'violates AC-3', '22-7 의 AC-5 위반']) {
      assert.equal(violatesOwnAc(t, '22-7-lock'), true, t)
      assert.equal(verdict('console/alerts.py', HIGH('console/alerts.py', t)).kind, 'own', t)
    }
    for (const t of ['21-1 의 AC-2 를 위반한다', '이 스토리 AC 위반은 아니다', 'AC-4 와 무관한 기존 문제다. 응답이 깨진다', '표시가 어긋난다', 'BACKUP 규칙 위반']) assert.equal(violatesOwnAc(t, '22-7-lock'), false, t)
  })
})

describe('[이관 접수] 원장에 쓴 뒤 다시 읽어 확인한 것만 닫는다', () => {
  const settle = (md, { ledger = '# 원장\n', write = null, ...o } = {}) => {
    const box = { text: ledger }
    const r = settleForeignFindings(md, { storyKey: '22-7-lock', source: 't', date: '2026-12-23', judge: judgeWith(), readLedger: () => box.text, writeLedger: write ?? ((t) => { box.text = t }), ...o })
    return { ...r, ledger: box.text }
  }
  it('정상 — 닫히고 원장에 담당 몫의 열린 줄이 있다', () => {
    const r = settle(HIGH('console/alerts.py'))
    assert.match(r.text, /^- \[x\] ~~.*소유 21-1-mute · 2026-12-23\)$/)
    assert.equal(hasForeignReceipt(r.ledger, r.closed[0]), true)
    assert.equal(countOpenFindings(r.text, 'Patch'), 0)
  })
  it('실패 — 쓰기 오류 · 오류 없이 사라진 쓰기 · 판정기 없음 · 판정 오류는 모두 열린 채 남고 센다', () => {
    const lost = settle(HIGH('console/alerts.py'), { write: () => {} })
    assert.deepEqual([lost.closed.length, lost.held.length], [0, 1])
    assert.match(lost.held[0].why, /다시 확인하지 못함/)
    const thrown = settle(HIGH('console/alerts.py'), { write: () => { throw Object.assign(new Error('x'), { code: 'EPERM' }) } })
    assert.equal(thrown.error.code, 'EPERM')
    for (const r of [lost, thrown, routeForeignFindings(HIGH('console/alerts.py')), routeForeignFindings(HIGH('console/alerts.py'), { judge: () => { throw new Error('boom') } })]) {
      assert.equal(r.text, HIGH('console/alerts.py'))
      assert.equal(countOpenFindings(r.text, 'Patch'), 1)
      assert.equal(r.held.length, 1)
    }
  })
  it('접수는 원장 한 건 실패가 다른 지적을 되돌리지 않는다 · guarded 아닌 줄은 종전대로(소유 미상이어도 닫힘)', () => {
    const low = '- [ ] [Review][Patch][medium] [다른 스토리 소관: console/none.py] 사소한 것'
    const r = settle([HIGH('console/alerts.py'), HIGH('console/none.py'), low].join('\n'))
    assert.deepEqual(r.closed.map((c) => [c.owner, c.guarded]), [['21-1-mute', true], ['소유 미상', false]])
    assert.equal(r.held.length, 1)
    assert.equal(countOpenFindings(r.text, 'Patch'), 1)
    assert.equal(countOpenFindings(low, 'Patch'), 0, 'guarded 아닌 표식 줄은 열려 있어도 세지 않는다')
  })
  it('경계 — 옛 「소유 미상」·다른 담당·해결(✅) 줄은 접수가 아니다: 담당 몫의 줄을 새로 적는다 · 이미 있으면 다시 적지 않는다', () => {
    const text = HIGH('console/alerts.py').replace('- [ ] ', '')
    const item = { text, owner: '21-1-mute', path: 'console/alerts.py', guarded: true }
    const line = (owner, head = '') => `# 원장\n\n- ${head}${text} — ⏭️ 다른 스토리 소관(소유 = ${owner} · 출처 22-7-lock · 2026-12-17 · 대상 console/alerts.py) ⚠ high/이월 금지 5범주 — 소유 스토리가 반드시 회수\n`
    for (const old of [line('소유 미상'), line('20-8-site'), line('21-1-mute', '✅ 2026-12-18 해결 · ')]) {
      assert.equal(hasForeignReceipt(old, item), false)
      assert.equal(hasForeignReceipt(appendForeignDeferred(old, { storyKey: '22-7-lock', date: '2026-12-23', items: [item] }), item), true)
    }
    assert.equal(appendForeignDeferred(line('21-1-mute'), { storyKey: '22-7-lock', date: '2026-12-23', items: [item] }), line('21-1-mute'))
  })
  it('이 스토리 AC 위반은 medium·low 여도 이관으로 닫히지 않고 센다 · 다른 스토리의 AC 이거나 AC 위반이 아니면 종전대로 닫힌다', () => {
    const med = (detail, sev = 'medium') => `- [ ] [Review][Patch][${sev}] [다른 스토리 소관: console/alerts.py] 결함 — ${detail}`
    for (const sev of ['medium', 'low']) {
      const line = med('AC-3 을 충족하지 못한다', sev), r = settle(line, { ownerOf: () => '21-1-mute' })
      assert.equal(r.text, line)
      assert.deepEqual(r.held.map((h) => [h.kind, h.high]), [['own', false]])
      assert.doesNotMatch(r.ledger, /결함/)
      assert.equal(countOpenFindings(r.text, 'Patch'), 1)
      assert.equal(foreignWait(MD(['a'], { findings: line }), judgeWith()), null, '대기가 아니라 이 스토리의 회수 대상이다')
    }
    for (const t of ['정렬이 어긋난다', '21-1 의 AC-2 를 위반한다']) {
      const r = settle(med(t), { ownerOf: () => '21-1-mute' })
      assert.match(r.text, /^- \[x\] ~~/, t)
      assert.equal(countOpenFindings(r.text, 'Patch'), 0)
    }
    // 이 스토리 파일이라는 까닭만으로는 medium 을 붙잡지 않는다(종전 그대로)
    assert.equal(settle(med('정렬이 어긋난다'), { judge: judgeWith({ ownText: MD(['console/alerts.py']) }) }).closed.length, 1)
  })
  it('담당 쪽 연결 — 원장의 열린 줄이 담당의 열린 지적으로 세어지고 내용이 그대로 들어온다 · 멱등 · 닫으면 끝 · 같은 문장이 다시 나오면 새 접수', () => {
    const key = '21-1-mute', md = STORIES[key]
    const { ledger } = settle(HIGH('console/alerts.py', '두 번 발송된다'))
    assert.deepEqual([refreshFindings(md, { key, ledger }).received.length, refreshFindings(md, { key: '20-8-site', ledger }).received.length], [1, 0])
    const got = refreshFindings(md, { key, ledger }).text
    assert.equal(countOpenFindings(got, 'Patch'), 1)
    assert.match(got, /## Tasks[\s\S]*- \[ \] \[Review\]\[Patch\]\[high\] \[이관 #\w{10}: console\/alerts\.py\] 결함 .*두 번 발송된다.*출처 22-7-lock[\s\S]*## Dev Notes/, 'Tasks 절 안이어야 개발이 일감으로 읽는다')
    assert.equal(refreshFindings(got, { key, ledger }).text, got)
    assert.equal(foreignWait(got, judgeWith({ story: key, ownKey: key, ownText: got })), null, '다시 남의 몫으로 넘어가지 않는다')
    const closed = got.replace(/^- \[ \] (\[Review\].*)$/m, '- [x] ~~$1~~ — ✅ 해소(2026-12-24 · T1)')
    assert.equal(countOpenFindings(refreshFindings(closed, { key, ledger }).text, 'Patch'), 0)
    // 담당이 닫은 뒤 같은 문장이 또 나왔다 — 옛 줄을 접수로 치면 지적이 사라진다
    const again = settle(HIGH('console/alerts.py', '두 번 발송된다'), { ledger, judge: judgeWith({ readStory: (k) => (k === key ? { key, text: closed } : null) }) })
    assert.equal(again.closed.length, 1)
    assert.equal(countOpenFindings(refreshFindings(closed, { key, ledger: again.ledger }).text, 'Patch'), 1)
  })
  it('원장에서 해결로 표시된 줄(머리·꼬리 ✅)과 중요하지 않은 이월 줄은 담당에게 들이지 않는다', () => {
    const { ledger } = settle(HIGH('console/alerts.py'))
    for (const t of [ledger.replace('- [Review]', '- ✅ 2026-12-24 해결 · [Review]'), ledger.replace(/반드시 회수$/m, '반드시 회수 — ✅ 21.1 에서 회수(2026-12-24)'), ledger.replace(/ ⚠ high.*$/m, '')]) assert.equal(foreignReceipts(t, '21-1-mute').length, 0, t)
  })
  it('옛 「소유 미상」 — high·심각도 미상은 다시 열고, medium · 사람이 덧붙인 줄 · 원장에 해결로 적힌 것은 둔다', () => {
    const old = (sev, tail = '') => `- [x] ~~[Review][Patch]${sev} [다른 스토리 소관: console/(b)/none.py] 결함${sev}~~ — ⏭️ 다른 스토리 소관: console/(b)/none.py(이관 · 소유 소유 미상 · 2026-12-17)${tail}`
    const run = (l, ledger = '') => refreshFindings(MD(['a'], { findings: l }), { key: '22-7-lock', ledger })
    for (const sev of ['[high]', '']) { const r = run(old(sev)); assert.equal(r.reopened, 1, sev); assert.equal(countOpenFindings(r.text, 'Patch'), 1); assert.equal(refreshFindings(r.text, { key: '22-7-lock' }).text, r.text) }
    assert.equal(run(old('[medium]')).reopened, 0)
    assert.equal(run(old('[high]', ' — ✅ 22.7 에서 해소')).reopened, 0)
    assert.equal(run(old('[high]'), '- [Review][Patch][high] [다른 스토리 소관: console/(b)/none.py] 결함[high] — ⏭️ 다른 스토리 소관(소유 = 소유 미상 · 출처 22-7-lock · 2026-12-17 · 대상 x) ⚠ … — ✅ 회수').reopened, 0)
  })
  it('중요도 — 모르면 중요한 쪽 · 5범주 경로는 medium 도 지킨다(프로젝트 경로 설정 포함) · codex 결정의 심각도가 줄에 남는다', () => {
    const l = (tag, path = 'src/x.ts') => `- [ ] [Review]${tag} [다른 스토리 소관: ${path}] 결함`
    assert.deepEqual([l('[Patch]'), l('[Decision]'), l('[Decision][high]'), l('[Patch][medium]', 'src/auth/access.ts'), l('[Patch][medium]'), l('[Decision][low]')].map((x) => isGuardedFinding(x)), [true, true, true, true, false, false])
    try { setNoDeferPaths(['^src/x']); assert.equal(isGuardedFinding(l('[Patch][medium]')), true) } finally { setNoDeferPaths([]) }
    const f = (o) => ({ kind: 'patch', title: '[다른 스토리 소관: src/x.ts] 결함', detail: 'd', file: 'src/x.ts', line: 1, ...o })
    const block = renderReviewFindings({ date: 'd', result: { findings: [f({ kind: 'decision', severity: 'high' }), f({}), f({ title: '내 결함' })] } }).block
    assert.match(block, /\[Review\]\[Decision\]\[high\] \[다른/)
    assert.match(block, /\[Review\]\[Patch\] \[다른/, '넘길 지적의 빈 심각도를 medium 으로 채우면 중요도가 사라진다')
    assert.match(block, /\[Review\]\[Patch\]\[medium\] 내 결함/)
  })
  it('동적 경로 — 대괄호가 든 경로를 끝까지 읽어 담당을 찾는다', () => {
    for (const path of ['src/app/items/[id]/route.ts', 'src/app/docs/[[...slug]]/page.tsx']) {
      const judge = judgeWith({ readStory: (k) => (k === '21-1-mute' ? { key: k, text: MD([path]) } : null) })
      const line = HIGH(path)
      assert.equal(openGuardedForeign(line)[0].path, path)
      const r = settle(line, { judge })
      assert.deepEqual([r.closed[0]?.path, r.closed[0]?.owner], [path, '21-1-mute'])
      assert.match(refreshFindings(MD([path]), { key: '21-1-mute', ledger: r.ledger }).received[0].line, /^- \[ \] \[Review\]\[Patch\]\[high\] \[이관 #\w+: src\/app\/.*\] 결함/)
    }
  })
  it('CRLF 원장·스토리에서도 접수를 확인한다', () => {
    const r = settle(`${HIGH('console/alerts.py')}\r\n\r\n끝\r\n`, { ledger: '# 원장\r\n' })
    assert.equal(r.closed.length, 1)
    assert.ok(r.text.includes('\r\n'))
  })
})

describe('[계수·완주 게이트] 열린 high·5범주 표식 줄은 done 을 막는다', () => {
  it('심각도 표기 없이 5범주 어휘가 이어지는 줄에만 있어도 센다 · 펜스 안 예시는 세지 않는다 · 덜 닫힌 표식도 센다', () => {
    assert.equal(openFindings('- [ ] [Review][Decision] [다른 스토리 소관: a.ts] 문구\n  개인정보가 보인다\n', 'Decision'), 1)
    assert.equal(openFindings(`\`\`\`\n${HIGH('a.ts')}\n\`\`\`\n`, 'Patch'), 0)
    assert.equal(openFindings('- [ ] [Review][Patch][high] [다른 스토리 소관: a.ts 결함', 'Patch'), 1)
    assert.equal(openGuardedForeign(HIGH('a.ts').replace('[ ]', '[x]')).length, 0)
  })
  it('문서가 done 이어도 완주 게이트가 막는다', () => {
    const manifest = { checks: { qa: 'pass' }, workers: { dev: { provider: 'claude', model: 'opus' } }, review: { provider: 'codex', model: 'gpt-6-astra', counts: { high: 0 }, readEvidence: ['a'] } }
    const done = (findings) => bmadStateAgreesWithCode({ storyText: MD(['a.ts'], { status: 'done' }) + `\n## 리뷰\n\n${findings}\n`, manifest })
    assert.equal(done('- 없음').ok, true)
    const r = done(HIGH('console/none.py'))
    assert.equal(r.ok, false)
    assert.match(r.why, /열린 지적 1건/)
  })
  it('foreignWait — 이 스토리 몫이 함께 열려 있으면 only=false(회수는 계속) · own 판정은 대기가 아니다', () => {
    const judge = judgeWith()
    assert.equal(foreignWait(MD(['a']), judge), null)
    assert.equal(foreignWait(MD(['a'], { findings: HIGH('console/none.py') }), judge).only, true)
    const mixed = foreignWait(MD(['a'], { findings: `${HIGH('console/none.py')}\n- [ ] [Review][Patch][high] 내 결함` }), judge)
    assert.deepEqual([mixed.only, mixed.signals.openPatches], [false, 1])
    assert.equal(foreignWait(MD(['a'], { findings: HIGH('console/alerts.py', 'AC-1 위반') }), judge), null)
  })
})

// ── 편성기 ──
const FULL = { epicOrder: [20, 21, 22], autonomy: { mode: 'full', epicScope: 'listed' }, modelPolicy: { enabled: true } }
const GUARDED = { epicOrder: [20, 21, 22], modelPolicy: { enabled: true } }
const ledgerOf = (...keys) => ({ done: Object.fromEntries(keys.map((k) => [`${k}::dev`, '2026-12-16T00:00:00.000Z'])), workers: Object.fromEntries(keys.map((k) => [`${k}::dev`, { model: 'opus', provider: 'claude' }])) })
function planWith({ sprint, stories, config = FULL, engineState = ledgerOf('22-7-lock', '21-1-mute', '20-8-site'), logs = {}, state = null, deferred = null }) {
  const root = mkdtempSync(join(tmpdir(), 'foreign-guard-')); temps.push(root)
  const art = join(root, '_bmad-output', 'implementation-artifacts'), stateDir = join(root, 'state')
  for (const d of [join(art, 'auto-pipeline-logs'), join(root, '_bmad-output', 'planning-artifacts'), stateDir]) mkdirSync(d, { recursive: true })
  writeFileSync(join(art, 'sprint-status.yaml'), `development_status:\n${Object.entries(sprint).map(([k, v]) => `  ${k}: ${v}`).join('\n')}\n`)
  for (const [k, t] of Object.entries(stories)) writeFileSync(join(art, `${k}.md`), t)
  if (engineState) writeFileSync(join(art, 'auto-pipeline-logs', 'state.json'), JSON.stringify(engineState))
  for (const [n, body] of Object.entries(logs)) writeFileSync(join(art, 'auto-pipeline-logs', n), body)
  if (deferred) writeFileSync(join(art, 'deferred-work.md'), deferred)
  if (state) writeFileSync(join(stateDir, 'auto-plan-state.json'), JSON.stringify(state))
  const { queue } = plan({ root, stateDir, today: '2026-12-23', config })
  return { queue, ex: (k) => queue._편성.excluded.find((e) => e.key === k), batch: (k) => queue.batches.find((b) => b.stories.includes(k)) }
}

for (const [mode, config] of [['full', FULL], ['guarded', GUARDED]]) {
  describe(`[편성 · ${mode}] 이관 확인 대기뿐인 스토리는 까닭과 함께 빠지고, 담당이 확인되면 다시 이어진다`, () => {
    const waiting = { '22-7-lock': MD(['console/lock.py'], { findings: HIGH('console/alerts.py') }), '21-1-mute': MD(['console/alerts.py'], { tasks: '- [ ] T1' }) }
    it('담당이 done → 제외(③ 사람 몫 cls 3) + 사람 확인 자리에 1건 · 다른 스토리는 계속 편성', () => {
      const r = planWith({ config, sprint: { '22-7-lock': 'in-progress', '21-1-mute': 'done', '20-8-site': 'in-progress' }, stories: { ...waiting, '20-8-site': MD(['console/site.py'], { tasks: '- [ ] T1' }) } })
      const e = r.ex('22-7-lock')
      assert.match(e.why, /담당을 못 찾아 완료가 막힌 지적 1건\(이관 확인 대기\): console\/alerts\.py — 담당 스토리가 이미 끝남\(21-1-mute=done\)/)
      assert.deepEqual([e.cls, e.waitOn], [3, undefined], '총괄은 제외 사유의 cls 로 「사람 몫만 남음」을 가린다')
      const gate = r.queue._편성.humanGates.filter((g) => g.key === '22-7-lock')
      assert.equal(gate.length, 1, '사람 확인 자리에 드러나지 않으면 조용히 오래 남는다')
      assert.match(gate[0].text, /담당을 못 찾아 완료가 막힌 지적 1건.*File List 에 적기/)
      assert.ok(r.batch('20-8-site'))
    })
    it('담당이 확인되면(미완) 같은 파일 그대로 마감 재검수로 편성 — 개발 회수·재계획이 아니다', () => {
      for (const status of ['in-progress', 'review']) {
        const r = planWith({ config, sprint: { '22-7-lock': status, '21-1-mute': 'in-progress' }, stories: waiting })
        assert.deepEqual(r.batch('22-7-lock')?.stages, ['review'], JSON.stringify(r.ex('22-7-lock')))
        assert.ok(!r.queue._편성.humanGates.some((g) => g.key === '22-7-lock'), '담당이 확인되면 사람 확인 항목도 사라진다')
      }
    })
    it('담당이 있는 지적이 하나라도 있으면 담당 미상과 섞여도 먼저 편성한다', () => {
      const r = planWith({ config, sprint: { '22-7-lock': 'in-progress', '21-1-mute': 'in-progress' }, stories: { ...waiting, '22-7-lock': MD(['console/lock.py'], { findings: `${HIGH('console/alerts.py')}\n${HIGH('console/none.py')}` }) } })
      assert.deepEqual(r.batch('22-7-lock')?.stages, ['review'], JSON.stringify(r.ex('22-7-lock')))
    })
    it('원장에서 넘어온 지적이 있는 담당은 마감 재검수가 아니라 회수(dev)로 편성된다 · 문서는 편성기가 고치지 않는다', () => {
      const text = HIGH('console/alerts.py').replace('- [ ] ', '')
      const deferred = appendForeignDeferred('# 원장\n', { storyKey: '22-7-lock', date: '2026-12-23', items: [{ text, owner: '21-1-mute', path: 'console/alerts.py', guarded: true }] })
      const base = { config, sprint: { '21-1-mute': 'review' }, stories: { '21-1-mute': MD(['console/alerts.py'], { status: 'review' }) } }
      assert.deepEqual(planWith(base).batch('21-1-mute').stages, ['review'])
      assert.deepEqual(planWith({ ...base, deferred }).batch('21-1-mute').stages, ['dev'])
    })
    it('옛 「소유 미상」으로 닫힌 high 도 센다 — 완료 후보로 다시 열지 않고 사람 확인에 올린다', () => {
      const line = '- [x] ~~[Review][Patch][high] [다른 스토리 소관: console/none.py] 결함~~ — ⏭️ 다른 스토리 소관: console/none.py(이관 · 소유 소유 미상 · 2026-12-17)'
      const r = planWith({ config, sprint: { '22-7-lock': 'review' }, stories: { '22-7-lock': MD(['console/lock.py'], { status: 'review', findings: line }) } })
      assert.equal(r.batch('22-7-lock'), undefined)
      assert.match(r.ex('22-7-lock').why, /담당을 못 찾아 완료가 막힌 지적 1건/)
    })
    it('이 스토리 몫이 함께 열려 있으면 종전대로 회수(dev)', () => {
      const r = planWith({ config, sprint: { '22-7-lock': 'in-progress', '21-1-mute': 'done' }, stories: { ...waiting, '22-7-lock': MD(['console/lock.py'], { findings: `${HIGH('console/alerts.py')}\n- [ ] [Review][Patch][high] 내 결함` }) } })
      assert.deepEqual(r.batch('22-7-lock')?.stages, ['dev'])
    })
    it('AC 위반으로 적힌 것은 기다리지 않고 회수한다', () => {
      const r = planWith({ config, sprint: { '22-7-lock': 'in-progress', '21-1-mute': 'done' }, stories: { ...waiting, '22-7-lock': MD(['console/lock.py'], { findings: HIGH('console/alerts.py', 'AC-8 을 충족하지 못한다') }) } })
      assert.deepEqual(r.batch('22-7-lock')?.stages, ['dev'])
    })
  })
}
it('[편성] 담당 후보가 여럿이면 그 이름을 까닭에 싣는다(사람이 하나로 정한다)', () => {
  const r = planWith({ sprint: { '22-7-lock': 'in-progress', '21-1-mute': 'in-progress', '20-8-site': 'in-progress' }, stories: { '22-7-lock': MD(['console/lock.py'], { findings: HIGH('console/shared.py') }), '21-1-mute': STORIES['21-1-mute'], '20-8-site': STORIES['20-8-site'] } })
  assert.match(r.ex('22-7-lock').why, /여럿\(.*21-1-mute.*\)/)
})

// ── 구현자 기록 ──
const K = '21-1-mute'
const withDev = (o) => { const s = ledgerOf(K); Object.assign(s.workers[`${K}::dev`], o); return s }

describe('[구현자 기록] 구현이 성공한 직후 엔진이 직접 적은 기록만 증거다', () => {
  it('정상 — 엔진 기록 · 사람이 확인해 적은 복원(conductor-restore)', () => {
    assert.equal(implementerRecord(ledgerOf(K), K).model, 'opus')
    assert.equal(implementerRecord(withDev({ provenance: 'conductor-restore' }), K).model, 'opus')
  })
  it('실패·경계 — 감시자가 채운 기록 · 일지에서 되살린 기록 · done 이나 모델이 빈 기록 · 다른 스토리 · 빈 원장은 증거가 아니다', () => {
    for (const s of [withDev({ provenance: 'watchdog-restore' }), withDev({ provenance: 'run-log' }), withDev({ model: '' }), { workers: ledgerOf(K).workers }, ledgerOf('21-10-x'), {}, null]) assert.equal(implementerRecord(s, K), null, JSON.stringify(s))
  })
})

describe('[구현자 기록] 같은 스토리만 보류 · 반복을 센다 · 진짜 한도는 그대로', () => {
  const base = { sprint: { [K]: 'review', '20-8-site': 'review' }, stories: { [K]: MD(['console/alerts.py'], { status: 'review' }), '20-8-site': MD(['console/site.py'], { status: 'review' }) }, engineState: ledgerOf('20-8-site') }
  it('full — 검토만으로 다시 편성하지 않고 replan→dev→review 로 구현 기록을 새로 만든다 · 다른 스토리는 그대로 마감 재검수', () => {
    const r = planWith(base)
    assert.deepEqual(r.batch(K).stages, ['replan', 'dev', 'review'])
    assert.match(r.batch(K).replanHint, /구현자 기록이 없어 독립 검토를 증명할 수 없다/)
    assert.deepEqual(r.batch('20-8-site').stages, ['review'])
  })
  it('full — 무진전 + replan 상한이면 되풀이하지 않고 자율 한계로 빠진다', () => {
    const r = planWith({ ...base, state: { days: { '2026-12-22': { planned: [K, K] } }, replans: { [K]: 2 } } })
    assert.match(r.ex(K).why, /자율 한계/)
  })
  it('guarded — 그 스토리만 까닭과 함께 보류', () => {
    const r = planWith({ ...base, config: GUARDED })
    assert.match(r.ex(K).why, /구현자 기록 없음/)
    assert.deepEqual(r.batch('20-8-site').stages, ['review'])
  })
  it('감시자가 채운 기록 · 실행 일지 · 옛 매니페스트만 있으면 기록이 없는 것과 같다 — 검토만으로 편성하지 않는다', () => {
    const logs = { 'run-summary.log': `[2026-12-16T22:41:29.600Z] [${K}][CLAUDE][DEV] start model=opus cwd=C:\\x\n[2026-12-16T23:42:39.183Z]    exit=0 log=C:\\x\\${K}-dev.log\n`, [`${K}-verification.json`]: JSON.stringify({ workers: { dev: { provider: 'claude', model: 'opus' } } }) }
    for (const o of [{ logs }, { engineState: withDev({ provenance: 'watchdog-restore' }) }]) assert.deepEqual(planWith({ ...base, ...o }).batch(K).stages, ['replan', 'dev', 'review'])
  })
  it('기록이 있거나 라우팅을 안 쓰면 종전 편성 그대로', () => {
    assert.deepEqual(planWith({ ...base, engineState: ledgerOf(K, '20-8-site') }).batch(K).stages, ['review'])
    assert.deepEqual(planWith({ ...base, config: { ...FULL, modelPolicy: undefined } }).batch(K).stages, ['review'])
    assert.deepEqual(planWith({ ...base, engineState: null }).batch(K).stages, ['review'], '엔진을 한 번도 안 돌린 저장소는 판단하지 않는다')
  })
  it('차단기 — 기록 누락(exit 1)은 반복을 세고, 한도(exit 5)는 종전대로 세지 않는다 · 한도 환불·증거 규칙 불변', () => {
    const twice = (code) => stopRecord(stopRecord(null, code, '마감 재검수 21-1'), code, '마감 재검수 21-1')
    assert.equal(stopBlocked(twice(1)), true)
    assert.equal(stopBlocked(twice(5)), false)
    const results = [{ code: 1, stories: [K], batchBase: null }, { code: 5, stories: ['20-8-site'], batchBase: null }]
    assert.deepEqual(limitNoWorkKeys(results, () => []), ['20-8-site'])
    assert.equal(shouldArchiveEvidence({ code: 5, hasWork: false }), false)
  })
  it('감시자 — 정지 줄에서 원인을 알아보고(뒤 스토리가 한도로 끝나도 같은 배치면) 구현자를 채우지 않는다', () => {
    const slot = ['워크트리 기준: auto/2026-12-23', `──────── STORY ${K} ────────`, `⏸ [${K}] review: 실제 구현자 모델 기록이 없어 교차 제공자 리뷰를 증명할 수 없다 — 이 스토리만 보류`]
    for (const code of [1, 5]) assert.deepEqual(provenanceStopFromSlots([...slot, `- **중단(exit ${code})**: 마감 재검수`]), { story: K })
    assert.deepEqual(provenanceStopFromSlots([...slot, '──────── STORY 20-8-site ────────', '- **중단(exit 5)**: 마감 재검수']), { story: K })
    assert.equal(provenanceStopFromSlots([...slot, '- 완주: 앞 배치', '──────── STORY 20-8-site ────────', '- **중단(exit 5)**: 마감 재검수']), null, '앞 배치의 일이다')
    assert.equal(provenanceStopFromSlots([...slot, '- **중단(exit 6)**: 마감 재검수']), null)
    const wd = readFileSync(new URL('./watchdog.mjs', import.meta.url), 'utf8')
    assert.doesNotMatch(wd, /workers\[[^\]]*\] = |implementerFrom|restoreDevProvenance/)
    assert.match(wd, /unmaskHeldStop\(readJson\(join\(LOGS, 'exit-info\.json'\)\)\)/)
  })
  it('뒤 스토리의 한도가 앞 스토리의 멈춤을 덮지 않는다 — 차단기는 앞의 정지를 세고, 그 스토리는 환불하지 않으며, 감시자도 앞의 원인을 본다', () => {
    const held = [{ story: K, kind: 'provenance-missing', stage: 'review', why: 'missing implementation provenance' }]
    const r = { code: 5, kind: 'limit', held, label: '재검수', stories: [K, '20-8-site'], batchBase: null }
    assert.equal(stopBlocked(recordRound(recordRound(null, [r]), [r])), true)
    assert.equal(stopBlocked(recordRound(recordRound(null, [{ ...r, held: [] }]), [{ ...r, held: [] }])), false)
    assert.deepEqual(limitNoWorkKeys([r], () => []), ['20-8-site'])
    assert.deepEqual(unmaskHeldStop({ code: 5, kind: 'limit', story: '20-8-site', at: 't', held }), { code: 1, ...held[0], at: 't' })
    for (const info of [null, { code: 5, kind: 'limit' }, { code: 1, kind: 'qa', held }]) assert.equal(unmaskHeldStop(info), info)
  })
  it('환경 정지 — 코드 실패 횟수를 쓰지 않고 다른 고장도 가리지 않는다 · 상한에 닿으면 그 창을 쉰다 · 무진전으로 쌓지 않는다', () => {
    const env = { code: 1, kind: ENV_STOP, held: [{ story: K, kind: ENV_STOP }], label: 'A', stories: [K], batchBase: null }
    let w = null
    for (let i = 1; i < BREAKER_ENV_TOTAL; i++) { w = recordRound(w, [env, { ...env, label: 'B' }]); assert.equal(stopBlocked(w), false, `${i}회`) }
    assert.deepEqual([w.total, w.stops], [0, 0])
    assert.equal(stopBlocked(recordRound(w, [env])), true, '끝없이 되풀이한다')
    const mixed = recordRound(null, [env, { code: 1, kind: 'qa', label: 'C' }])
    assert.deepEqual([mixed.total, mixed.sigs], [1, { '1|C': 1, [ENV_STOP]: 1 }])
    assert.deepEqual(recordRound(w, [{ code: 0, label: 'A' }]).sigs, {})
    assert.deepEqual(limitNoWorkKeys([env], () => []), [K])
  })
})
