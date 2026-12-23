// 2026-12-23 회귀 시험 — ① 범위 밖 파일의 중요 지적이 다른 스토리로 넘어가며 유실(BarosOne 22-7) ② 구현자 기록 누락을 한도로 다뤄 반복(BarosOne 21-1).
// 실제 두 검토 경로는 runtime/engine-e2e.test.mjs 「중요 지적」·「구현자 기록」이 증명하고, 여기서는 판정·편성·차단기 규칙을 문다.
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { plan } from './plan-queue.mjs'
import { openFindings, readStorySignals } from './story-ledger.mjs'
import { BREAKER_ENV_TOTAL, ENV_STOP, fileListConflicts, implementerRecord, limitNoWorkKeys, mergeStateJson, notStartedStories, parseFileList, provenanceStopFromSlots, recordRound, shouldArchiveEvidence, stopBlocked, stopRecord, unmaskHeldStop } from './runner-rules.mjs'
import { addFileListPaths, computeReviewScope, violatesOwnAc } from './runtime/review-scope.mjs'
import { keepImportantFindings, keepImportantJson, routeForeignFindings } from './runtime/review-tail.mjs'

const temps = []
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }) })

const MD = (files, { status = 'in-progress', findings = '', tasks = '- [x] T1' } = {}) =>
  `# 스토리\n\nStatus: ${status}\n\n## Tasks / Subtasks\n\n${tasks}\n\n### Review Findings — 5차 (2026-12-17 · bmad-code-review)\n\n${findings}\n\n### File List\n\n${files.map((f) => `- \`${f}\``).join('\n')}\n\n## Dev Notes\n\n없음\n`
const HIGH = (path, detail = '이 스토리 변경이 아니다') => `- [ ] [Review][Patch][high] [다른 스토리 소관: ${path}] 결함 [${path}:47] — ${detail}`
const S = { story: '22-7-lock' }

describe('[중요 지적] 다른 스토리로 넘기지 않고 찾은 스토리의 보통 열린 지적으로 둔다', () => {
  const line = (tag, path = 'src/x.ts', detail = '설명') => `- [ ] [Review]${tag} [다른 스토리 소관: ${path}] 결함 — ${detail}`
  const kept = (l, o) => keepImportantFindings(l, { ...S, ...o }).kept
  it('정상 — high·5범주(낱말·표식·경로·프로젝트 경로)·이 스토리 AC 위반·심각도 없음은 표식을 떼고 센다', () => {
    for (const l of [line('[Patch][high]'), line('[Decision][high]'), line('[Patch]'), line('[Decision]'), line('[Patch][medium]', 'src/x.ts', '개인정보가 보인다'), line('[Patch][medium]', 'src/x.ts', '정렬 [5범주]'), line('[Patch][medium]', 'src/auth/access.ts'), line('[Patch][low]', 'src/x.ts', 'AC-3 을 충족하지 못한다')]) {
      const r = keepImportantFindings(l, S), tag = l.includes('[Decision]') ? 'Decision' : 'Patch'
      assert.deepEqual([openFindings(l, tag), r.kept, openFindings(r.text, tag)], [0, 1, 1], l)
      assert.match(r.text, /\[범위 밖 파일: /)
      assert.equal(routeForeignFindings(r.text).closed.length, 0)
      assert.equal(keepImportantFindings(r.text, S).text, r.text, '멱등')
    }
    assert.equal(kept(line('[Patch][medium]')), 0)
    assert.equal(kept(line('[Patch][medium]'), { noDeferPaths: ['^src/x'] }), 1)
  })
  it('medium·low 와 다른 스토리의 AC 는 손대지 않는다(종전 이관 길) · 펜스 안 예시·이어지는 줄·CRLF·덜 닫힌 표식', () => {
    for (const l of [line('[Patch][medium]'), line('[Decision][low]'), line('[Patch][medium]', 'src/x.ts', '21-1 의 AC-2 를 위반한다'), `\`\`\`\n${HIGH('a.ts')}\n\`\`\``]) assert.equal(keepImportantFindings(l, S).text, l)
    assert.equal(kept(`${line('[Patch][medium]')}\n  고객 연락처가 보인다`), 1)
    assert.ok(keepImportantFindings(`${HIGH('a.ts')}\r\n끝\r\n`, S).text.includes('\r\n끝'))
    assert.equal(openFindings(keepImportantFindings('- [ ] [Review][Patch][high] [다른 스토리 소관: a.ts 결함', S).text, 'Patch'), 1)
  })
  it('심각도 없는 Patch 는 high 로 적는다 — 꼬리 정책이 medium 으로 읽어 같은 라운드에 넘기지 않게', () => {
    assert.match(keepImportantFindings(line('[Patch]'), S).text, /\[Review\]\[Patch\]\[high\] \[범위 밖 파일: src\/x\.ts\]/)
    assert.match(keepImportantFindings('- [ ] **[Review][Patch]** [다른 스토리 소관: a.ts] 결함', S).text, /\*\*\[Review\]\[Patch\]\*\*\[high\] \[범위/)
  })
  it('같은 규칙이 Codex JSON 에도 — 결정의 high 가 사라지지 않고, medium 은 표식이 남아 종전대로 넘어간다 · 여러 지점을 묶은 지적도 통째로 남는다', () => {
    const f = (o) => ({ kind: 'patch', severity: 'high', title: '[다른 스토리 소관: src/x.ts] 결함', detail: 'd', evidence: '', file: 'src/x.ts', ...o })
    const r = keepImportantJson([f({ kind: 'decision' }), f({ severity: undefined }), f({ severity: 'medium' }), f({ detail: '같은 원인: src/mine.ts:9' })], S)
    assert.deepEqual(r.findings.map((x) => [x.severity, x.title.startsWith('[범위 밖 파일: src/x.ts]')]), [['high', true], ['high', true], ['medium', false], ['high', true]])
    assert.deepEqual([...new Set(r.paths)], ['src/x.ts'])
  })
  it('합격 조건(AC) 위반 문장 판정', () => {
    for (const t of ['허용한 AC-8의 최종 상태 기준을 충족하지 못한다.', '이 스토리 AC 위반', 'AC-2=fail', '합격 조건 3 을 어긋나게 한다', 'violates AC-3', '22-7 의 AC-5 위반']) assert.equal(violatesOwnAc(t, '22-7-lock'), true, t)
    for (const t of ['21-1 의 AC-2 를 위반한다', '이 스토리 AC 위반은 아니다', 'AC-4 와 무관한 기존 문제다. 응답이 깨진다', 'BACKUP 규칙 위반']) assert.equal(violatesOwnAc(t, '22-7-lock'), false, t)
  })
})

describe('[옛 기록] 「소유 미상」으로 닫힌 것 중 high 로 적혔거나 5범주가 분명한 것만 다시 연다', () => {
  const old = (tag, { detail = '설명', tail = '' } = {}) => `- [x] ~~[Review]${tag} [다른 스토리 소관: console/(b)/none.py] 결함 — ${detail}~~ — ⏭️ 다른 스토리 소관: console/(b)/none.py(이관 · 소유 소유 미상 · 2026-12-17)${tail}`
  const reopened = (l) => keepImportantFindings(MD(['a.py'], { findings: l }), S)
  it('연다 — high Patch·Decision · medium·무등급 Patch 라도 5범주 낱말이나 표식', () => {
    for (const l of [old('[Patch][high]'), old('[Decision][high]'), old('[Patch][medium]', { detail: '개인정보 노출' }), old('[Patch]', { detail: '정렬 [5범주]' })]) {
      const r = reopened(l)
      assert.equal(r.reopened, 1, l)
      assert.equal(openFindings(r.text, l.includes('Decision') ? 'Decision' : 'Patch'), 1)
      assert.equal(keepImportantFindings(r.text, S).text, r.text)
    }
  })
  it('이월 원장에 해결로 적힌 것은 다시 열지 않는다(다른 스토리가 이미 고친 실물 모양 · 줄 머리·꼬리 ✅ · 취소선) · 해결 표시가 없으면 연다', () => {
    const md = MD(['a.py'], { findings: old('[Patch][high]') }), item = '[Review][Patch][high] [다른 스토리 소관: console/(b)/none.py] 결함 — 설명'
    const at = (l) => keepImportantFindings(md, { ...S, ledger: `# 원장\n\n${l}\n` }).reopened
    for (const l of [`- ${item} — ⏭️ 다른 스토리 소관(소유 = 소유 미상) → ✅ 2.20 로 회수`, `- ✅ 2026-12-18 해결 · ${item}`, `- ~~${item}~~ 회수`]) assert.equal(at(l), 0, l)
    for (const l of [`- ${item} — ⏭️ 다른 스토리 소관(소유 = 소유 미상)`, '- ✅ 다른 지적']) assert.equal(at(l), 1, l)
  })
  it('열지 않는다 —등급 없는 결정(5범주 낱말이 있어도) · 등급 없는 보통 Patch · medium · 민감 경로뿐인 medium · 사람이 덧붙인 줄 · 담당에게 넘어간 줄', () => {
    for (const l of [old('[Decision]'), old('[Decision]', { detail: '개인정보 노출' }), old('[Patch]'), old('[Patch][medium]'), old('[Patch][medium]').replaceAll('console/(b)/none.py', 'src/auth/a.ts'), old('[Patch][high]', { tail: ' — ✅ 22.7 에서 해소' }), old('[Patch][high]').replace('소유 소유 미상', '소유 21-1-mute')]) assert.equal(reopened(l).reopened, 0, l)
  })
})

describe('[범위 밖 파일] 고칠 파일이 File List 에 들어가 겹침 판정·다음 검토 범위에 잡힌다', () => {
  it('경로가 File List 에 더해지고 편성기·러너의 두 해석기가 모두 읽는다 · 이미 있으면 그대로', () => {
    const md = MD(['src/a.ts'], { findings: HIGH('src/b.ts · src/c.ts:12') })
    const { text } = keepImportantFindings(md, S)
    assert.deepEqual(parseFileList(text).sort(), ['src/a.ts', 'src/b.ts', 'src/c.ts'])
    assert.deepEqual(readStorySignals(text).files.sort(), ['src/a.ts', 'src/b.ts', 'src/c.ts'])
    assert.equal(fileListConflicts([parseFileList(text), ['src/b.ts']]) !== null && fileListConflicts([parseFileList(text), ['src/b.ts']]) !== false, true)
    assert.equal(addFileListPaths(text, ['src/b.ts']), text)
  })
  it('대괄호 동적 경로를 끝까지 · 경로가 아닌 표식은 더하지 않는다 · File List 가 없거나 비면 그대로(모르는 스토리 = 병렬 금지 유지)', () => {
    for (const p of ['src/app/items/[id]/route.ts', 'src/app/docs/[[...slug]]/page.tsx']) assert.ok(parseFileList(keepImportantFindings(MD(['src/a.ts'], { findings: HIGH(p) }), S).text).includes(p))
    assert.deepEqual(parseFileList(keepImportantFindings(MD(['src/a.ts'], { findings: '- [ ] [Review][Patch][high] [다른 스토리 소관: <스토리 키>] 결함' }), S).text), ['src/a.ts'])
    assert.deepEqual(parseFileList(keepImportantFindings(MD([], { findings: HIGH('src/b.ts') }), S).text), [])
  })
  it('다른 활성 스토리가 가진 파일이라도 이 스토리의 다음 검토 diff 에 들어간다 — 고친 것을 검토자가 볼 수 있어야 끝난다', () => {
    const scope = (ownText) => computeReviewScope({ files: ['src/b.ts'], ownKey: '22-7-lock', ownText, sprintText: 'development_status:\n  21-1-mute: in-progress\n', readStory: (key) => ({ key, text: MD(['src/b.ts']) }) }).kept
    const md = MD(['src/a.ts'], { findings: HIGH('src/b.ts') })
    assert.deepEqual([scope(md), scope(keepImportantFindings(md, S).text)], [[], ['src/b.ts']])
  })
})

// ── 편성기 ──
const FULL = { epicOrder: [20, 21, 22], autonomy: { mode: 'full', epicScope: 'listed' }, modelPolicy: { enabled: true } }
const GUARDED = { epicOrder: [20, 21, 22], modelPolicy: { enabled: true } }
const ledgerOf = (...keys) => ({ done: Object.fromEntries(keys.map((k) => [`${k}::dev`, '2026-12-16T00:00:00.000Z'])), workers: Object.fromEntries(keys.map((k) => [`${k}::dev`, { model: 'opus', provider: 'claude' }])) })
function planWith({ sprint, stories, config = FULL, engineState = ledgerOf('22-7-lock', '21-1-mute', '20-8-site'), logs = {}, state = null }) {
  const root = mkdtempSync(join(tmpdir(), 'foreign-guard-')); temps.push(root)
  const art = join(root, '_bmad-output', 'implementation-artifacts'), stateDir = join(root, 'state')
  for (const d of [join(art, 'auto-pipeline-logs'), join(root, '_bmad-output', 'planning-artifacts'), stateDir]) mkdirSync(d, { recursive: true })
  writeFileSync(join(art, 'sprint-status.yaml'), `development_status:\n${Object.entries(sprint).map(([k, v]) => `  ${k}: ${v}`).join('\n')}\n`)
  for (const [k, t] of Object.entries(stories)) writeFileSync(join(art, `${k}.md`), t)
  if (engineState) writeFileSync(join(art, 'auto-pipeline-logs', 'state.json'), JSON.stringify(engineState))
  for (const [n, body] of Object.entries(logs)) writeFileSync(join(art, 'auto-pipeline-logs', n), body)
  if (state) writeFileSync(join(stateDir, 'auto-plan-state.json'), JSON.stringify(state))
  const { queue } = plan({ root, stateDir, today: '2026-12-23', config })
  return { queue, ex: (k) => queue._편성.excluded.find((e) => e.key === k), batch: (k) => queue.batches.find((b) => b.stories.includes(k)) }
}

for (const [mode, config] of [['full', FULL], ['guarded', GUARDED]]) {
  describe(`[편성 · ${mode}] 범위 밖 중요 지적은 찾은 스토리의 회수 개발로 이어진다`, () => {
    const neighbor = (o) => MD(['console/alerts.py'], { tasks: '- [ ] T1', ...o })
    it('표식이 붙은 채 남은 high·옛 「소유 미상」 high → 담당이 있든 끝났든 회수(dev) · 사람 질문을 만들지 않는다', () => {
      const OLD = '- [x] ~~[Review][Patch][high] [다른 스토리 소관: console/alerts.py] 결함~~ — ⏭️ 다른 스토리 소관: console/alerts.py(이관 · 소유 소유 미상 · 2026-12-17)'
      for (const findings of [HIGH('console/alerts.py'), OLD]) for (const status of ['in-progress', 'done']) {
        const r = planWith({ config, sprint: { '22-7-lock': 'in-progress', '21-1-mute': status }, stories: { '22-7-lock': MD(['console/lock.py'], { findings }), '21-1-mute': neighbor() } })
        assert.deepEqual(r.batch('22-7-lock')?.stages, ['dev'], JSON.stringify(r.ex('22-7-lock')))
        assert.ok(!r.queue._편성.humanGates.some((g) => g.key === '22-7-lock'))
      }
    })
    it('그 파일을 가진 스토리와 같은 회수 배치에 묶이지 않는다(대조군: 파일이 다르면 묶인다)', () => {
      const stories = (path) => ({ '22-7-lock': MD(['console/lock.py'], { tasks: '- [ ] T1', findings: HIGH(path) }), '21-1-mute': neighbor() })
      const together = (path) => planWith({ config, sprint: { '22-7-lock': 'in-progress', '21-1-mute': 'in-progress' }, stories: stories(path) }).batch('22-7-lock').stories.includes('21-1-mute')
      if (mode === 'full') assert.equal(together('console/other.py'), true)
      assert.equal(together('console/alerts.py'), false)
    })
    it('결정 항목은 기존 결정 길 그대로', () => {
      const r = planWith({ config, sprint: { '22-7-lock': 'in-progress' }, stories: { '22-7-lock': MD(['console/lock.py'], { findings: '- [ ] [Review][Decision][high] [다른 스토리 소관: console/alerts.py] 문구' }) } })
      if (mode === 'full') assert.deepEqual(r.batch('22-7-lock')?.stages, ['replan', 'dev'])
      else assert.match(r.ex('22-7-lock').why, /열린 \[Review\]\[Decision\] — 결정 대기/)
    })
  })
}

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
})

describe('[차단기·환불] 섞인 정지를 모두 세고, 시작도 못 한 스토리는 횟수를 쓰지 않는다', () => {
  const held = [{ story: K, kind: 'provenance-missing', stage: 'review', why: 'missing implementation provenance' }]
  const env = { code: 1, kind: ENV_STOP, held: [{ story: K, kind: ENV_STOP }], label: 'A', stories: [K], batchBase: null }
  it('뒤 스토리의 한도가 앞 스토리의 멈춤을 덮지 않는다 — 차단기는 앞의 정지를 세고, 그 스토리는 환불하지 않으며, 감시자도 앞의 원인을 본다', () => {
    const r = { code: 5, kind: 'limit', held, label: '재검수', stories: [K, '20-8-site'], batchBase: null }
    assert.equal(stopBlocked(recordRound(recordRound(null, [r]), [r])), true)
    assert.equal(stopBlocked(recordRound(recordRound(null, [{ ...r, held: [] }]), [{ ...r, held: [] }])), false)
    assert.deepEqual(limitNoWorkKeys([r], () => []), ['20-8-site'])
    assert.deepEqual(unmaskHeldStop({ code: 5, kind: 'limit', story: '20-8-site', at: 't', held }), { code: 1, ...held[0], at: 't' })
    for (const info of [null, { code: 5, kind: 'limit' }, { code: 1, kind: 'qa', held }]) assert.equal(unmaskHeldStop(info), info)
  })
  it('환경 정지 — 코드 실패 횟수를 쓰지 않는다 · 상한에 닿으면 그 창을 쉰다 · 무진전으로 쌓지 않는다', () => {
    let w = null
    for (let i = 1; i < BREAKER_ENV_TOTAL; i++) { w = recordRound(w, [env, { ...env, label: 'B' }]); assert.equal(stopBlocked(w), false, `${i}회`) }
    assert.deepEqual([w.total, w.stops], [0, 0])
    assert.equal(stopBlocked(recordRound(w, [env])), true, '끝없이 되풀이한다')
    assert.deepEqual(recordRound(w, [{ code: 0, label: 'A' }]).sigs, {})
    assert.deepEqual(limitNoWorkKeys([env], () => []), [K])
  })
  it('한 라운드·한 배치에 환경 정지와 다른 정지가 섞이면 둘 다 센다 · 환경으로 멈춘 스토리만 환불', () => {
    const both = { '1|C': 1, [ENV_STOP]: 1 }
    assert.deepEqual(recordRound(null, [env, { code: 1, kind: 'qa', label: 'C' }]).sigs, both)
    for (const kind of [null, 'provenance-missing', 'qa']) { // 병렬(kind 없음)·순차 배치 하나 안에서 섞임
      const mixed = { code: 1, kind, held: [{ story: 'x', kind: ENV_STOP }, ...held], label: 'C', stories: ['x', K], batchBase: null }
      const w = recordRound(null, [mixed])
      assert.deepEqual([w.total, w.sigs], [1, both], String(kind))
      assert.deepEqual(limitNoWorkKeys([mixed], () => []), ['x'])
    }
    assert.deepEqual(recordRound(null, [{ code: 5, held: [{ story: 'x', kind: ENV_STOP }], label: 'C' }]).sigs, { [ENV_STOP]: 1 }, '한도는 세지 않는다')
  })
  it('순차 배치가 앞 스토리에서 끊기면 시작도 못 한 뒤 스토리는 환불한다 — 이번 배치의 시작 줄로 가른다', () => {
    const at = (m) => `2026-12-23T01:${m}:00.000Z`, log = `[${at('00')}] ──────── STORY b ────────\n[${at('10')}] ──────── STORY a ────────\n[${at('11')}] ✖ STOP — [a] 본문에 STORY b 라고 적힘\n`
    assert.deepEqual(notStartedStories(log, ['a', 'b', 'c'], at('05')), ['b', 'c'])
    assert.deepEqual(notStartedStories(log, ['a', 'b'], at('00')), [])
    assert.deepEqual(notStartedStories(log, ['a', 'b'], at('30')), [], '하나도 시작 못 한 것은 종전대로 센다')
    for (const code of [1, 4]) assert.deepEqual(limitNoWorkKeys([{ code, kind: 'qa', stories: ['a', 'b'], notStarted: ['b'], batchBase: null }], () => []), ['b'])
  })
})

it('[못 돈 시험] 병렬 병합 — 그 스토리 자신의 작업 폴더 값만 쓴다: 이미 통과해 지운 목록을 남의 옛 사본이 되살리지 않는다', () => {
  const u = (...k) => ({ done: {}, unstarted: Object.fromEntries(k.map((x) => [x, { base: null, files: [{ gate: 'unit', file: `${x}.test.ts` }] }])) })
  const merge = (ours, theirs, story) => Object.keys(JSON.parse(mergeStateJson(JSON.stringify(ours), JSON.stringify(theirs), { preferKeys: [story] })).unstarted ?? {})
  assert.deepEqual(merge(u(), u('2-1-a', '2-2-b'), '2-2-b'), ['2-2-b'], 'A 의 옛 항목이 되살아났다')
  assert.deepEqual(merge({ done: {} }, u('2-1-a'), '2-2-b'), [])
  assert.deepEqual(merge(u('2-1-a', '2-2-b'), u('2-1-a'), '2-2-b'), ['2-1-a'], 'B 가 통과해 지운 것은 지워지고 A 것은 남는다')
})
