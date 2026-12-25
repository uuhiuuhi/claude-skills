// 2026-12-23 회귀 시험 — 구현자 기록 누락을 한도로 다뤄 반복(BarosOne 21-1) · 환경 정지와 섞인 정지의 집계 · 못 돈 시험 기록의 병합.
// 실제 엔진은 runtime/engine-e2e.test.mjs 「구현자 기록」·「환경 실패」가, 러너는 run-night-env-hold.test.mjs 가 증명하고, 여기서는 판정·편성·차단기 규칙과 감시자를 문다.
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { plan } from './plan-queue.mjs'
import { BREAKER_ENV_TOTAL, ENV_STOP, envOnlyStop, implementerRecord, limitNoWorkKeys, mergeStateJson, provenanceStopFromSlots, recordRound, shouldArchiveEvidence, stopBlocked, stopRecord, stopWindowId } from './runner-rules.mjs'

const temps = []
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }) })

const MD = (files, { status = 'in-progress' } = {}) =>
  `# 스토리\n\nStatus: ${status}\n\n## Tasks / Subtasks\n\n- [x] T1\n\n### File List\n\n${files.map((f) => `- \`${f}\``).join('\n')}\n\n## Dev Notes\n\n없음\n`

// ── 편성기 ──
const FULL = { epicOrder: [20, 21, 22], autonomy: { mode: 'full', epicScope: 'listed' }, modelPolicy: { enabled: true } }
const GUARDED = { epicOrder: [20, 21, 22], modelPolicy: { enabled: true } }
const ledgerOf = (...keys) => ({ done: Object.fromEntries(keys.map((k) => [`${k}::dev`, '2026-12-16T00:00:00.000Z'])), workers: Object.fromEntries(keys.map((k) => [`${k}::dev`, { model: 'opus', provider: 'claude' }])) })
function planWith({ sprint, stories, config = FULL, engineState, logs = {}, state = null }) {
  const root = mkdtempSync(join(tmpdir(), 'stop-accounting-')); temps.push(root)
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

// ── 구현자 기록 ──
const K = '21-1-mute'
const withDev = (o) => { const s = ledgerOf(K); Object.assign(s.workers[`${K}::dev`], o); return s }

describe('[구현자 기록] 구현이 성공한 직후 엔진이 직접 적은 기록만 증거다', () => {
  it('정상 — 엔진 기록 · 사람이 확인해 적은 복원(conductor-restore)', () => {
    assert.equal(implementerRecord(ledgerOf(K), K).model, 'opus')
    assert.equal(implementerRecord(withDev({ provenance: 'conductor-restore' }), K).model, 'opus')
    assert.equal(implementerRecord(withDev({ model: '' }), K)?.provider, 'claude', 'CLI 기본 모델로 구현하면 model 칸이 빈다')
  })
  it('실패·경계 — 감시자가 채운 기록(모델이 비어도) · 일지에서 되살린 기록 · done 이 없거나 모델·제공자가 모두 빈 기록 · 다른 스토리 · 빈 원장은 증거가 아니다', () => {
    for (const s of [withDev({ provenance: 'watchdog-restore' }), withDev({ provenance: 'watchdog-restore', model: '' }), withDev({ provenance: 'run-log' }), withDev({ model: '', provider: '' }), { workers: ledgerOf(K).workers }, ledgerOf('21-10-x'), {}, null]) assert.equal(implementerRecord(s, K), null, JSON.stringify(s))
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
  it('원장(state.json)이 없는 저장소도 똑같이 — 검토만으로 두 번 돌다 창이 잠기지 않게 full 은 다시 구현, guarded 는 보류', () => {
    assert.deepEqual(planWith({ ...base, engineState: null }).batch(K).stages, ['replan', 'dev', 'review'])
    assert.match(planWith({ ...base, engineState: null, config: GUARDED }).ex(K).why, /구현자 기록 없음/)
  })
  it('감시자가 채운 기록 · 실행 일지 · 옛 매니페스트만 있으면 기록이 없는 것과 같다 — 검토만으로 편성하지 않는다', () => {
    const logs = { 'run-summary.log': `[2026-12-16T22:41:29.600Z] [${K}][CLAUDE][DEV] start model=opus cwd=C:\\x\n[2026-12-16T23:42:39.183Z]    exit=0 log=C:\\x\\${K}-dev.log\n`, [`${K}-verification.json`]: JSON.stringify({ workers: { dev: { provider: 'claude', model: 'opus' } } }) }
    for (const o of [{ logs }, { engineState: withDev({ provenance: 'watchdog-restore' }) }]) assert.deepEqual(planWith({ ...base, ...o }).batch(K).stages, ['replan', 'dev', 'review'])
  })
  it('기록이 있거나 라우팅을 안 쓰면 종전 편성 그대로', () => {
    assert.deepEqual(planWith({ ...base, engineState: ledgerOf(K, '20-8-site') }).batch(K).stages, ['review'])
    assert.deepEqual(planWith({ ...base, config: { ...FULL, modelPolicy: undefined } }).batch(K).stages, ['review'])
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
  })
  it('감시자 — 기록 누락이 되풀이돼도 「고침」으로 적지 않고 차단기를 풀지도 러너를 다시 띄우지도 않는다', { skip: process.platform !== 'win32' && '감시자는 Windows 예약작업 전용' }, () => {
    const root = mkdtempSync(join(tmpdir(), 'wd-provenance-')); temps.push(root)
    const runner = join(root, 'runner'), state = join(root, 'state'), logs = join(runner, '_bmad-output', 'implementation-artifacts', 'auto-pipeline-logs')
    for (const d of [join(runner, 'tools', 'auto'), logs, state]) mkdirSync(d, { recursive: true })
    writeFileSync(join(runner, 'tools', 'auto', 'auto.config.json'), JSON.stringify({ project: 'wdtest', stateDir: state }))
    writeFileSync(join(logs, 'exit-info.json'), JSON.stringify({ code: 1, kind: 'provenance-missing', story: K, stage: 'review', why: 'missing implementation provenance', at: new Date().toISOString() }))
    const sig = `${K}|review|provenance-missing|missing implementation provenance`, sigs = { '1|마감 재검수 21-1': 2 }
    writeFileSync(join(state, 'watchdog-state.json'), JSON.stringify({ repeats: { [sig]: 1 }, fixed: {}, gated: {}, lastTick: '앞 슬롯' }))
    const windows = Object.fromEntries([-1, 0, 1].map((h) => [stopWindowId(new Date(Date.now() + h * 3600_000)), { sigs, total: 2, stops: 2 }])) // 창 경계에서 돌아도 같은 창
    writeFileSync(join(state, 'auto-plan-state.json'), JSON.stringify({ windows }))
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('./watchdog.mjs', import.meta.url)), '--no-claude'], {
      encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, AUTO_RUNNER_DIR: runner, AUTO_BATCH_STATE_DIR: state, AUTO_RUNNER_TASK: 'wd-provenance-test-no-such-task', BAROOS_RUNNER_DIR: '', BAROOS_STATE_DIR: '' },
    })
    assert.equal(r.status, 0, r.stderr)
    const read = (n) => readFileSync(join(state, n), 'utf8'), log = read('watchdog.log')
    assert.match(log, /판정 — repeat$/m, log)
    assert.match(log, /플레이북 — 구현자 기록 부재/, log)
    assert.equal(JSON.parse(read('watchdog-state.json')).fixed[sig].done, false, log)
    assert.deepEqual(JSON.parse(read('auto-plan-state.json')).windows, windows, log)
    assert.doesNotMatch(log, /러너 기동|자동 수리|차단기 리셋/)
  })
  it('감시자 — 작업자 시간 초과(exit 5 · worker-timeout)가 되풀이돼도 종전 exit 5 처럼 weather 로 본다(진단 세션·편성 제외 없음 · 2026-12-25)', { skip: process.platform !== 'win32' && '감시자는 Windows 예약작업 전용' }, () => {
    const root = mkdtempSync(join(tmpdir(), 'wd-worker-timeout-')); temps.push(root)
    const runner = join(root, 'runner'), state = join(root, 'state'), logs = join(runner, '_bmad-output', 'implementation-artifacts', 'auto-pipeline-logs')
    for (const d of [join(runner, 'tools', 'auto'), logs, state]) mkdirSync(d, { recursive: true })
    writeFileSync(join(runner, 'tools', 'auto', 'auto.config.json'), JSON.stringify({ project: 'wdtest', stateDir: state }))
    writeFileSync(join(logs, 'exit-info.json'), JSON.stringify({ code: 5, kind: 'worker-timeout', provider: 'claude', story: K, stage: 'dev', why: '작업자 시간 초과(150분)', at: new Date().toISOString() }))
    writeFileSync(join(state, 'watchdog-state.json'), JSON.stringify({ repeats: { [`${K}|dev|worker-timeout|작업자 시간 초과(150분)`]: 3 }, fixed: {}, gated: {}, lastTick: '앞 슬롯' }))
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('./watchdog.mjs', import.meta.url)), '--no-claude'], {
      encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, AUTO_RUNNER_DIR: runner, AUTO_BATCH_STATE_DIR: state, AUTO_RUNNER_TASK: 'wd-worker-timeout-test-no-such-task', BAROOS_RUNNER_DIR: '', BAROOS_STATE_DIR: '' },
    })
    assert.equal(r.status, 0, r.stderr)
    assert.match(readFileSync(join(state, 'watchdog.log'), 'utf8'), /판정 — weather$/m)
  })
})

describe('[차단기·환불] 전부 환경 정지인 배치만 따로 세고 환불한다 — 하나라도 섞이면 종전 계산 그대로', () => {
  const env = { code: 1, env: true, label: 'A', stories: [K], batchBase: null }
  it('배치 판정(순차·병렬 공용) — 한도 5 · 코드 실패 · 통합 검사 실패 · 구현자 누락 · 부기 없는 실패가 하나라도 있으면 거짓 · 완주(0)와 리뷰 대기(8)는 섞임이 아니다', () => {
    const e = { code: 1, kind: ENV_STOP }
    for (const s of [[e], [e, e], [e, { code: 0 }], [e, { code: 8 }]]) assert.equal(envOnlyStop(s), true, JSON.stringify(s))
    for (const x of [{ code: 5, kind: 'limit' }, { code: 1, kind: 'qa' }, { code: 1 }, { code: 7 }, { code: 1, kind: 'provenance-missing' }, { code: 5, kind: ENV_STOP }]) assert.equal(envOnlyStop([e, x]), false, JSON.stringify(x))
    for (const s of [[], [{ code: 0 }], [{ code: 8 }]]) assert.equal(envOnlyStop(s), false)
  })
  it('환경 정지 — 코드 실패 횟수를 쓰지 않는다 · 상한에 닿으면 그 창을 쉰다 · 무진전으로 쌓지 않는다', () => {
    let w = null
    for (let i = 1; i < BREAKER_ENV_TOTAL; i++) { w = recordRound(w, [env, { ...env, label: 'B' }]); assert.equal(stopBlocked(w), false, `${i}회`) }
    assert.deepEqual([w.total, w.stops], [0, 0])
    assert.equal(stopBlocked(recordRound(w, [env])), true, '끝없이 되풀이한다')
    assert.deepEqual(recordRound(w, [{ code: 0, label: 'A' }]).sigs, {})
    assert.deepEqual(limitNoWorkKeys([env], () => []), [K])
  })
  it('환경 정지뿐인 배치가 같은 라운드의 다른 배치 고장을 가리지 않는다 · 나머지 배치는 종전 계산(라운드당 첫 고장 1건 · 한도는 안 셈 · 완주면 스트릭 소거)', () => {
    assert.deepEqual(recordRound(null, [env, { code: 1, label: 'C' }]).sigs, { '1|C': 1, [ENV_STOP]: 1 })
    assert.deepEqual(recordRound(null, [env, { code: 5, label: 'C' }]).sigs, { [ENV_STOP]: 1 })
    const prev = { sigs: { '1|C': 1 }, total: 1, stops: 1 }
    for (const [results, code, label] of [[[{ code: 5, label: 'B' }], 5, 'B'], [[{ code: 8, label: 'B' }, { code: 1, label: 'C' }], 1, 'C'], [[{ code: 8, label: 'B' }], 8, 'B'], [[{ code: 0, label: 'B' }], null, 'B'], [[], null]]) assert.deepEqual(recordRound(prev, results), stopRecord(prev, code, label))
    assert.deepEqual(limitNoWorkKeys([env, { code: 1, stories: ['x'], batchBase: null }], () => []), [K])
  })
})

it('[못 돈 시험] 병렬 병합 — 그 스토리 자신의 작업 폴더 값만 쓴다: 이미 통과해 지운 목록을 남의 옛 사본이 되살리지 않는다', () => {
  const u = (...k) => ({ done: {}, unstarted: Object.fromEntries(k.map((x) => [x, { base: null, files: [{ gate: 'unit', file: `${x}.test.ts` }] }])) })
  const merge = (ours, theirs, story) => Object.keys(JSON.parse(mergeStateJson(JSON.stringify(ours), JSON.stringify(theirs), { preferKeys: [story] })).unstarted ?? {})
  assert.deepEqual(merge(u(), u('2-1-a', '2-2-b'), '2-2-b'), ['2-2-b'], 'A 의 옛 항목이 되살아났다')
  assert.deepEqual(merge({ done: {} }, u('2-1-a'), '2-2-b'), [])
  assert.deepEqual(merge(u('2-1-a', '2-2-b'), u('2-1-a'), '2-2-b'), ['2-1-a'], 'B 가 통과해 지운 것은 지워지고 A 것은 남는다')
})

it('[통과 못 한 범위] 병렬 병합 — unverified 도 착지 스토리 것만 받는다: 남의 옛 사본이 이미 통과해 지운 기록을 되살리지 않는다(2026-12-25)', () => {
  const u = (...k) => ({ done: {}, unverified: Object.fromEntries(k.map((x) => [x, { base: 'a'.repeat(40), files: ['src/a.ts'], live: null }])) })
  const merge = (ours, theirs, story) => Object.keys(JSON.parse(mergeStateJson(JSON.stringify(ours), JSON.stringify(theirs), { preferKeys: [story] })).unverified ?? {})
  assert.deepEqual(merge(u(), u('2-1-a', '2-2-b'), '2-2-b'), ['2-2-b'], 'A 의 옛 기록이 되살아났다')
  assert.deepEqual(merge({ done: {} }, u('2-1-a'), '2-2-b'), [])
  assert.deepEqual(merge(u('2-1-a', '2-2-b'), u('2-1-a'), '2-2-b'), ['2-1-a'], 'B 가 통과해 지운 것은 지워지고 A 것은 남는다')
})

it('[다시 볼 파일] 병렬 병합 — rereview 도 unverified 와 같은 규칙이다 · 칸이 아예 없는 쪽(옛 판과 가릴 수 없다)은 ours 기록을 지우지 않는다(2026-12-25)', () => {
  const s = (...k) => Object.fromEntries(['rereview', 'unverified'].map((n) => [n, Object.fromEntries(k.map((x) => [x, ['src/a.ts']]))]))
  const merge = (ours, theirs, story) => { const m = JSON.parse(mergeStateJson(JSON.stringify({ done: {}, ...ours }), JSON.stringify({ done: {}, ...theirs }), { preferKeys: [story] })); return [Object.keys(m.rereview ?? {}), Object.keys(m.unverified ?? {})] }
  const both = (...k) => [k, k]
  assert.deepEqual(merge(s(), s('2-1-a', '2-2-b'), '2-2-b'), both('2-2-b'), 'A 의 옛 기록이 되살아났다')
  assert.deepEqual(merge({}, s('2-1-a'), '2-2-b'), both())
  assert.deepEqual(merge(s('2-1-a', '2-2-b'), s(), '2-2-b'), both('2-1-a'), '새 판은 지운 뒤에도 빈 칸을 남긴다 — 그 스토리 것은 지워진다')
  assert.deepEqual(merge(s('2-1-a', '2-2-b'), {}, '2-2-b'), both('2-1-a', '2-2-b'), '칸을 모르는 옛 판이 기록을 지웠다')
})
