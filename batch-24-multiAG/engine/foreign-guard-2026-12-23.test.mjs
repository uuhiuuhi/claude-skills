// 2026-12-23 회귀 시험 — ① 다른 스토리로 넘긴 high·5범주 지적의 유실(BarosOne 22-7) ② 구현자 기록 누락을 한도로 다뤄 반복(BarosOne 21-1).
// 실제 두 검토 경로는 runtime/engine-e2e.test.mjs 「이관 보호」·「구현자 기록」이 증명하고, 여기서는 판정·원장·편성 규칙을 문다.
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { plan } from './plan-queue.mjs'
import { foreignWait, openFindings, openGuardedForeign } from './story-ledger.mjs'
import { implementerFromRunLog, implementerMissing, limitNoWorkKeys, provenanceStopFromSlots, shouldArchiveEvidence, stopBlocked, stopRecord } from './runner-rules.mjs'
import { foreignJudge, violatesOwnAc } from './runtime/review-scope.mjs'
import { routeForeignFindings, settleForeignFindings } from './runtime/review-tail.mjs'
import { appendForeignDeferred, countOpenFindings, hasForeignReceipt } from './runtime/story-writes.mjs'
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
    assert.deepEqual(verdict('console/shared.py').candidates, ['21-1-mute', '20-8-site'])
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
    const line = (owner, head = '') => `# 원장\n\n- ${head}${text} — ⏭️ 다른 스토리 소관(소유 = ${owner} · 출처 22-7-lock · 2026-12-17 · 대상 console/alerts.py)\n`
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
function planWith({ sprint, stories, config = FULL, engineState = ledgerOf('22-7-lock', '21-1-mute', '20-8-site'), runLog = null, state = null }) {
  const root = mkdtempSync(join(tmpdir(), 'foreign-guard-')); temps.push(root)
  const art = join(root, '_bmad-output', 'implementation-artifacts'), stateDir = join(root, 'state')
  for (const d of [join(art, 'auto-pipeline-logs'), join(root, '_bmad-output', 'planning-artifacts'), stateDir]) mkdirSync(d, { recursive: true })
  writeFileSync(join(art, 'sprint-status.yaml'), `development_status:\n${Object.entries(sprint).map(([k, v]) => `  ${k}: ${v}`).join('\n')}\n`)
  for (const [k, t] of Object.entries(stories)) writeFileSync(join(art, `${k}.md`), t)
  if (engineState) writeFileSync(join(art, 'auto-pipeline-logs', 'state.json'), JSON.stringify(engineState))
  if (runLog) writeFileSync(join(art, 'auto-pipeline-logs', 'run-summary.log'), runLog)
  if (state) writeFileSync(join(stateDir, 'auto-plan-state.json'), JSON.stringify(state))
  const { queue } = plan({ root, stateDir, today: '2026-12-23', config })
  return { queue, ex: (k) => queue._편성.excluded.find((e) => e.key === k), batch: (k) => queue.batches.find((b) => b.stories.includes(k)) }
}

for (const [mode, config] of [['full', FULL], ['guarded', GUARDED]]) {
  describe(`[편성 · ${mode}] 이관 확인 대기뿐인 스토리는 까닭과 함께 빠지고, 담당이 확인되면 다시 이어진다`, () => {
    const waiting = { '22-7-lock': MD(['console/lock.py'], { findings: HIGH('console/alerts.py') }), '21-1-mute': MD(['console/alerts.py'], { tasks: '- [ ] T1' }) }
    it('담당이 done → 제외(cls 1) + 사람 확인 자리에 1건 · 다른 스토리는 계속 편성', () => {
      const r = planWith({ config, sprint: { '22-7-lock': 'in-progress', '21-1-mute': 'done', '20-8-site': 'in-progress' }, stories: { ...waiting, '20-8-site': MD(['console/site.py'], { tasks: '- [ ] T1' }) } })
      const e = r.ex('22-7-lock')
      assert.match(e.why, /담당을 못 찾아 완료가 막힌 지적 1건\(이관 확인 대기\): console\/alerts\.py — 담당 스토리가 이미 끝남\(21-1-mute=done\)/)
      assert.deepEqual([e.cls, e.waitOn], [1, []])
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
it('[편성] 담당 후보가 여럿이면 waitOn 에 그 번호를 싣는다(선행 대기와 같은 모양)', () => {
  const r = planWith({ sprint: { '22-7-lock': 'in-progress', '21-1-mute': 'in-progress', '20-8-site': 'in-progress' }, stories: { '22-7-lock': MD(['console/lock.py'], { findings: HIGH('console/shared.py') }), '21-1-mute': STORIES['21-1-mute'], '20-8-site': STORIES['20-8-site'] } })
  assert.deepEqual(r.ex('22-7-lock').waitOn.sort(), ['20-8', '21-1'])
})

// ── 구현자 기록 ──
const K = '21-1-mute'
const START = (model, role = 'DEV', p = 'CLAUDE') => `[2026-12-16T22:41:29.600Z] [${K}][${p}][${role}] start model=${model} cwd=C:\\x`
const EXIT = (code = '0', file = `${K}-dev.log`, extra = '') => `[2026-12-16T23:42:39.183Z]    exit=${code}${extra} log=C:\\x\\auto-pipeline-logs\\${file}`
const log = (...l) => l.join('\n') + '\n'

describe('[구현자 기록] 실행 일지에서 확실할 때만 읽는다', () => {
  it('정상 — 구현 exit 0 뒤 커밋 가드 STOP(21-1) · 수리 실행 포함 · codex', () => {
    assert.deepEqual(implementerFromRunLog(log(START('opus'), EXIT(), `[2026-12-16T23:42:41.373Z] ✖ COMMIT GUARD STOP — [${K}] dev: 원격 ref`), K), { provider: 'claude', model: 'opus', at: '2026-12-16T23:42:39.183Z' })
    assert.equal(implementerFromRunLog(log(START('opus'), EXIT(), START('opus', 'REPAIR'), EXIT('0', `${K}-dev-repair-2.log`)), K).model, 'opus')
    assert.equal(implementerFromRunLog(log(START('codex:gpt-5.6-sol run=gpt-6.2-sol', 'DEV', 'CODEX'), EXIT()), K).model, 'codex:gpt-5.6-sol')
  })
  it('실패·경계 — 모델이 섞임 · 마지막 실행 실패/시간 초과/미종료/NO-OP · 기본 모델 이름 · 다른 스토리 · 인용 · 빈 일지는 null', () => {
    const noop = `[2026-12-16T23:42:41.373Z] ✖ NO-OP STOP — [${K}] dev: exit=0 이지만`
    for (const [why, t] of Object.entries({
      섞임: log(START('fable'), EXIT(), START('opus'), EXIT()), 실패: log(START('opus'), EXIT(), START('opus'), EXIT('1')), 시간초과: log(START('opus'), EXIT('0', undefined, ' (TIMEOUT)')),
      미종료: log(START('opus'), EXIT(), START('opus')), 'NO-OP': log(START('opus'), EXIT(), noop), 기본값: log(START('cli-default'), EXIT()), 'codex 기본값': log(START('codex:default', 'DEV', 'CODEX'), EXIT()),
      '다른 스토리': log(START('opus').replace(K, '21-10-x'), EXIT('0', '21-10-x-dev.log')), 인용: log('> ' + START('opus'), EXIT()), 빈: '',
    })) assert.equal(implementerFromRunLog(t, K), null, why)
  })
  it('편성기 판정은 엔진과 같은 순서(원장 → 매니페스트 → 일지)로 본다 — 앞의 근거가 있으면 일지를 읽지 않는다', () => {
    const boom = () => { throw new Error('읽으면 안 된다') }
    assert.equal(implementerMissing({ state: ledgerOf(K), runLog: boom, story: K }), false)
    assert.equal(implementerMissing({ manifest: { workers: { dev: { model: 'opus' } } }, runLog: boom, story: K }), false)
    assert.equal(implementerMissing({ runLog: () => log(START('opus'), EXIT()), story: K }), false)
    assert.equal(implementerMissing({ story: K }), true)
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
  it('기록이 있거나(일지 포함) 라우팅을 안 쓰면 종전 편성 그대로', () => {
    assert.deepEqual(planWith({ ...base, runLog: log(START('opus'), EXIT()) }).batch(K).stages, ['review'])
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
  it('감시자 — 새 종료 코드(1)의 정지 줄에서도 원인을 알아보고, 본문 낱말·기본값으로 구현자를 고르지 않는다', () => {
    const slot = ['워크트리 기준: auto/2026-12-23', `──────── STORY ${K} ────────`, `⏸ [${K}] review: 실제 구현자 모델 기록이 없어 교차 제공자 리뷰를 증명할 수 없다 — 이 스토리만 보류`, `✖ PROVENANCE STOP — 구현자 기록 누락 1건(${K})`]
    for (const code of [1, 5]) assert.deepEqual(provenanceStopFromSlots([...slot, `- **중단(exit ${code})**: 마감 재검수`]), { story: K })
    assert.equal(provenanceStopFromSlots([...slot, '- **중단(exit 6)**: 마감 재검수']), null)
    const wd = readFileSync(new URL('./watchdog.mjs', import.meta.url), 'utf8')
    assert.match(wd, /implementerFromRunLog\(runLog, story\)/)
    assert.doesNotMatch(wd, /implementerFromStory|\?\? \{ provider: 'claude', model: 'opus' \}/)
  })
})
