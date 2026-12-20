// 2026-12-20 총괄 E0: 편성 관측 기록 — writeHumanGates 가 기록마다 runId·rehearsal·at·validation·batches·keylessErrors 를 쓰고
// 같은 줄을 추가 전용 human-gates.log.jsonl 에 남긴다. 기록 실패는 경고만(편성 계속 · 불변식 1).
// 근거 = docs/briefs/orchestrator-2026-12-20/PLAN.md 11절 N7·R3-3 · 12절 N7 · 「구현 시험 항목(r5)」.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync, existsSync, statSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { writeJsonAtomic } from './metrics.mjs'
import { requestPlan } from './orchestrate.mjs'
import { readRecord, writeFileAtomic } from './runtime/schema-migration.mjs'

const RUNNER = readFileSync(new URL('./run-night.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
function runnerFunction(name) {
  const start = RUNNER.indexOf('function ' + name + '(')
  const end = RUNNER.indexOf('\n}\n', start)
  assert.ok(start > 0 && end > start, `${name} 를 찾지 못함`)
  return RUNNER.slice(start, end + 2)
}

/** writeHumanGates 를 vm 에서 돌린다 — 파일은 실제 임시 폴더 · git 은 가짜. */
function run({ dir = mkdtempSync(join(tmpdir(), 'hg-log-')), meta = { mode: 'full', picked: [{ key: '1-1' }], excluded: [], humanGates: [] },
  queue = { batches: [{ stories: ['1-1'] }, { stories: ['1-2'] }] }, validation = { ok: true, errors: [] }, dryRun = false, overrides = {}, max = 10 * 1024 * 1024 } = {}) {
  const queueFile = join(dir, 'auto-queue.json')
  if (queue !== undefined) writeFileSync(queueFile, typeof queue === 'string' ? queue : JSON.stringify(queue))
  const logs = []
  const ctx = {
    STATE_DIR: dir, PROJECT: 'p', PLAN_SOURCE: 'deterministic', PLAN_VALIDATION: validation, dryRun, HUMAN_GATES_LOG_MAX: max,
    join, readFileSync, statSync, renameSync, randomUUID, readRecord, writeJsonAtomic, appendFileSync, Buffer,
    spawnSync: () => ({ status: 0, stdout: '' }),
    console: { log: (s) => logs.push(String(s)) },
    ...overrides,
  }
  runInNewContext(runnerFunction('writeHumanGates') + `\nwriteHumanGates(${JSON.stringify(meta)}, ${JSON.stringify(queueFile)})`, ctx)
  const jsonPath = join(dir, 'human-gates.json')
  const logPath = join(dir, 'human-gates.log.jsonl')
  const json = existsSync(jsonPath) ? JSON.parse(readFileSync(jsonPath, 'utf8')) : null
  const lines = existsSync(logPath) ? readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } }) : [] // 읽는 쪽처럼 깨진 줄은 건너뜀
  return { dir, json, lines, logs, queueFile }
}

describe('E0 편성 관측 기록', () => {
  test('정상 라운드 — 관측 칸이 다 있고 추가 기록에 같은 줄 · 편성마다 runId 가 다르다', () => {
    const a = run()
    assert.equal(a.json.rehearsal, false)
    assert.equal(a.json.validation, 'ok')
    assert.equal(a.json.validationErrors, 0)
    assert.equal(a.json.keylessErrors, 0)
    assert.equal(a.json.batches, 2)
    assert.equal(a.json.picked, 1)
    assert.ok(a.json.runId && !Number.isNaN(Date.parse(a.json.at)))
    assert.equal(a.lines.length, 1)
    assert.deepEqual(a.lines[0], a.json, '추가 기록 줄 = human-gates.json 과 같은 내용')
    const b = run({ dir: a.dir })
    assert.equal(b.lines.length, 2, '덮어쓰지 않고 덧붙인다')
    assert.notEqual(b.lines[0].runId, b.lines[1].runId)
    assert.equal(b.json.runId, b.lines[1].runId)
    assert.deepEqual(a.logs, [])
  })

  test('꺼진 배치(enabled:false)는 runQueue 처럼 세지 않는다', () => {
    const r = run({ queue: { batches: [{ stories: ['1-1'] }, { stories: ['1-2'], enabled: false }] } })
    assert.equal(r.json.batches, 1)
  })

  test('리허설 라운드(--dry-run) — rehearsal:true 로 남아 유효 관측에서 빠진다', () => {
    const r = run({ dryRun: true })
    assert.equal(r.json.rehearsal, true)
    assert.equal(r.lines[0].rehearsal, true)
  })

  test('편성 0 라운드 — batches 0 으로 남고, selectQueue 는 0건 반환 전에 기록한다', () => {
    const r = run({ queue: { batches: [] }, meta: { mode: 'full', picked: [], excluded: [{ key: '2-1', why: '③ 사람 몫', cls: 3 }], humanGates: [] } })
    assert.equal(r.json.batches, 0)
    assert.equal(r.lines[0].batches, 0)
    assert.equal(r.lines[0].excluded[0].cls, 3)
    const body = runnerFunction('selectQueue')
    const orch = body.indexOf('await applyOrchestrator(q, autoOut)')
    const write = body.indexOf('writeHumanGates(meta, autoOut)')
    const zero = body.indexOf('if ((q.batches ?? []).length === 0)')
    const ret = body.indexOf('return null', zero)
    assert.ok(orch > 0 && write > orch, '지휘 재편성 뒤(최종 출처·대기열)에 기록')
    assert.ok(zero > write && ret > zero, '0건 분기의 반환보다 먼저 기록')
  })

  test('검증 실패 라운드 — validation:fail · 오류 수 · 키 없는 오류 수', () => {
    const r = run({ validation: { ok: false, errors: [{ code: 'DEP', key: '1-1', msg: 'x' }, { code: 'CYCLE', msg: 'y' }, { code: 'OTHER', msg: 'z' }] } })
    assert.equal(r.json.validation, 'fail')
    assert.equal(r.json.validationErrors, 3)
    assert.equal(r.json.keylessErrors, 2)
    const none = run({ validation: null })
    assert.equal(none.json.validation, 'missing', '검증 결과가 없으면 ok 로 치지 않는다')
    assert.equal(none.json.keylessErrors, null)
  })

  test('기록 쓰기 실패 — 경고만 남기고 함수는 정상 반환(편성 계속) · 두 기록은 서로 독립', () => {
    const jsonFail = run({ overrides: { writeJsonAtomic: () => { throw new Error('디스크 참') } } })
    assert.equal(jsonFail.json, null)
    assert.equal(jsonFail.lines.length, 1, 'human-gates.json 이 실패해도 추가 기록은 남는다')
    assert.ok(jsonFail.logs.some((l) => l.includes('human-gates.json 기록 실패')))

    const logFail = run({ overrides: { appendFileSync: () => { throw new Error('잠김') } } })
    assert.equal(logFail.json.validation, 'ok', '추가 기록이 실패해도 human-gates.json 은 쓴다')
    assert.ok(logFail.logs.some((l) => l.includes('human-gates.log.jsonl 기록 실패')))

    // 실제 실패: 상태 폴더 자리에 파일이 있어 둘 다 못 쓴다 — 예외가 밖으로 새지 않는다
    const base = mkdtempSync(join(tmpdir(), 'hg-log-bad-'))
    const notDir = join(base, 'state')
    writeFileSync(notDir, 'x')
    const queueFile = join(base, 'q.json')
    writeFileSync(queueFile, JSON.stringify({ batches: [{ stories: ['1-1'] }] }))
    const logs = []
    assert.doesNotThrow(() => runInNewContext(runnerFunction('writeHumanGates') + `\nwriteHumanGates({}, ${JSON.stringify(queueFile)})`, {
      STATE_DIR: notDir, PROJECT: 'p', PLAN_SOURCE: 's', PLAN_VALIDATION: { ok: true, errors: [] }, dryRun: false, HUMAN_GATES_LOG_MAX: 1,
      join, readFileSync, statSync, renameSync, randomUUID, readRecord, writeJsonAtomic, appendFileSync, Buffer,
      spawnSync: () => ({ status: 0, stdout: '' }), console: { log: (s) => logs.push(String(s)) },
    }))
    assert.equal(logs.length, 2, '두 기록 모두 경고 한 줄씩')
  })

  test('파일이 반쪽(깨짐)이면 batches 는 지어낸 수 대신 null(모름 · 유효 관측 아님)', () => {
    const broken = run({ queue: '{"batches":[{"stor' })
    assert.equal(broken.json.batches, null)
  })

  test('앞 회차가 줄 중간에서 끊겨도 이번 줄은 따로 읽힌다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hg-log-frag-'))
    writeFileSync(join(dir, 'human-gates.log.jsonl'), '{"at":"2026-12-20T00:00:00Z","runId":"old"}\n{"at":"2026-12-20T00:30:00Z","ru')
    const r = run({ dir })
    const raw = readFileSync(join(dir, 'human-gates.log.jsonl'), 'utf8').split('\n')
    assert.equal(raw.length, 3)
    assert.equal(JSON.parse(raw[2]).runId, r.json.runId, '조각 뒤에 붙지 않고 새 줄')
  })

  test('크기 상한을 넘으면 한 세대(.1)로 넘기고 새로 시작', () => {
    const a = run({ max: 10 })
    assert.equal(a.lines.length, 1)
    const b = run({ dir: a.dir, max: 10 })
    assert.equal(b.lines.length, 1, '넘긴 뒤 새 파일에 한 줄')
    const old = readFileSync(join(a.dir, 'human-gates.log.1.jsonl'), 'utf8').trim().split('\n')
    assert.equal(old.length, 1)
    assert.equal(JSON.parse(old[0]).runId, a.json.runId)
  })

  test('넘기기(이름 바꾸기)가 실패하면 경고하고 그대로 덧붙인다', () => {
    const a = run({ max: 10 })
    const b = run({ dir: a.dir, max: 10, overrides: { renameSync: () => { throw new Error('잠김') } } })
    assert.equal(b.lines.length, 2)
    assert.ok(b.logs.some((l) => l.includes('넘기기 실패')))
  })
})

// ── 실제 호출 경로: selectQueue → applyOrchestrator(채택) → writeHumanGates (sol 지적 · r5 「편성 변경 기록 실패 때
//    기록된 최종 batches 수가 실제 실행 대기열과 일치」) — 편성기·지휘 실행기·git 은 가짜, 파일은 실제 임시 폴더.
async function runSelect({ queue, planned = null, adoptWriteFails = false }) {
  const dir = mkdtempSync(join(tmpdir(), 'hg-sel-'))
  const logs = [], notes = []
  const ctx = {
    STATE_DIR: dir, PROJECT: 'p', PLAN_SOURCE: 'deterministic', PLAN_VALIDATION: null, PLAN_MODEL: null, PLAN_CACHE_NOTE: null,
    dryRun: false, HUMAN_GATES_LOG_MAX: 10 * 1024 * 1024, NTFY_BRIEF: '', manualQueuePath: join(dir, 'night-queue.json'),
    ORCH: { enabled: planned !== null, model: 'stub', cacheHours: 6 }, ORCH_RUNNER_ERROR_RE: /^$/, ART: dir, CFG: {},
    PCFG: { workers: { batchSize: 4 }, providers: { codex: { enabled: false } } },
    process: { execPath: 'node', env: { AUTO_PLAN_RUNNER_STUB: '1' } },
    join, resolve: (p) => p, today: () => '2026-12-20', existsSync: () => false, readdirSync: () => [], readFileSync, writeFileSync,
    statSync, renameSync, appendFileSync, Buffer, randomUUID, readRecord, requestPlan,
    writeJsonAtomic,
    writeFileAtomic: (p, t) => { if (adoptWriteFails && p.includes('auto-queue-')) throw new Error('ENOSPC'); return writeFileAtomic(p, t) },
    spawnSync: (cmd, args) => { if (cmd === 'node') writeFileSync(args[2], JSON.stringify(queue)); return { status: 0, stdout: '' } },
    loadState: () => ({ s: { consumed: {}, days: {} }, day: { notified: {} }, save() {} }),
    fail: (m) => { throw new Error(m) }, notify: (t) => notes.push(t),
    batchKindOf: () => 'new', parseFileList: () => [], storyRisk: () => ({ score: 0 }), storyDifficulty: () => ({ score: 0 }),
    parseDependsOn: () => [], buildDag: () => null, orchFingerprint: () => 'fp', readOrchCache: () => null, writeOrchCache: () => {},
    makePlanRunner: () => () => JSON.stringify(planned), shouldLadderOn: () => false, accountSaveBackQuiet: async () => {},
    console: { log: (s) => logs.push(String(s)) },
  }
  const src = ['async ' + runnerFunction('selectQueue'), 'async ' + runnerFunction('applyOrchestrator'), runnerFunction('writeHumanGates'), 'selectQueue()'].join('\n')
  const sel = await runInNewContext(src, ctx)
  const lines = readFileSync(join(dir, 'human-gates.log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const queueFile = lines[0].queueFile
  const fileBatches = existsSync(queueFile) ? readRecord(readFileSync(queueFile, 'utf8')).batches.length : null // runQueue 와 같은 읽기
  return { sel, lines, logs, notes, fileBatches, queueFile }
}

describe('E0 편성 관측 — 실제 selectQueue 경로', () => {
  const rule = { batches: [{ label: 'R1', enabled: true, stories: ['1-1'], stages: ['dev'] }], validation: { ok: true, errors: [] }, _편성: { mode: 'guarded', picked: [{ key: '1-1' }], excluded: [], humanGates: [] } }

  test('정상 0건 라운드 — null 을 돌려주기 전에 batches:0 한 줄', async () => {
    const r = await runSelect({ queue: { ...rule, batches: [] } })
    assert.equal(r.sel, null)
    assert.equal(r.lines.length, 1)
    assert.equal(r.lines[0].batches, 0)
    assert.equal(r.lines[0].validation, 'ok')
  })

  test('r5 — 지휘안(빈 배치) 채택 기록이 실패하면 규칙 큐로 계속 실행하고, 기록 batches = 실행 대기열', async () => {
    const r = await runSelect({ queue: rule, planned: { batches: [], rationale: 'x' }, adoptWriteFails: true })
    assert.ok(r.sel && r.sel.path === r.queueFile, '0건 종료가 아니라 규칙 큐 경로를 돌려준다(종전 결함: 메모리만 비어 0건 종료)')
    assert.equal(r.fileBatches, 1)
    assert.equal(r.lines[0].batches, r.fileBatches)
    assert.equal(r.lines[0].planSource, 'deterministic-fallback(write-error)')
    assert.ok(r.logs.some((l) => l.includes('채택 계획 기록 실패')))
    assert.deepEqual(r.notes, [], '0건 알림 없음')
  })

  test('지휘안 채택 성공 — 파일·메모리·기록이 같은 배치 수', async () => {
    const two = { ...rule, batches: [...rule.batches, { label: 'R2', enabled: true, stories: ['1-2'], stages: ['dev'] }] }
    const r = await runSelect({ queue: two, planned: { batches: [{ label: 'P1', stories: ['1-1', '1-2'] }], rationale: '묶음' } })
    assert.ok(r.sel)
    assert.equal(r.fileBatches, 1)
    assert.equal(r.lines[0].batches, 1)
    assert.equal(r.lines[0].planSource, 'stub')
    assert.equal(JSON.parse(readFileSync(r.queueFile, 'utf8'))._orchestrator.source, 'stub')
  })
})
