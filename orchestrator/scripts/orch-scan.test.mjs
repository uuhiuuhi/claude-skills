// orch-scan.test.mjs — O2 시험: 가짜 상태 폴더 8종 · 쓰기 0(실행 전후 지문) · 비밀 파일 · 계산 규칙
// 실행: node --test orchestrator/scripts/orch-scan.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, utimesSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  scan, readGuard, git, classifyGapSubject, readRetro, validObservation, readNeedsHumanLocal, parseMainMerge, isUnknown, localDay,
  checkPair, repoOf, setReadRoots, GIT_ENV, readLiveness, readAlertPath, readPlannerObs, scanProject,
} from './orch-scan.mjs'
import * as SC from './orch-scan.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(join(HERE, 'orch-scan.mjs'), 'utf8')
const NOW = Date.now()
const iso = (ms) => new Date(ms).toISOString()
const stamp = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` }
const H = 3600000
const ROOT = mkdtempSync(join(tmpdir(), 'orch-scan-test-'))
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* 임시 폴더 */ } })
const ORCH = join(ROOT, 'box', '.orchestrator') // 시험용 총괄 폴더(ORCH_TEST_DIR 규칙 — 임시 폴더 아래 시험 폴더 안의 .orchestrator)

const SPRINT = (doneCount) => [
  'development_status:',
  '  epic-1: done',
  ...Array.from({ length: 3 }, (_, i) => `  1-${i + 1}-a: ${i < doneCount ? 'done' : 'backlog'}`),
  '  epic-1-retrospective: optional',
  '  epic-2: done',
  '  2-1-b: done',
  '',
].join('\n')

function gitT(cwd, args, date) {
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  if (date) { env.GIT_AUTHOR_DATE = date; env.GIT_COMMITTER_DATE = date }
  return execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true })
}

/** 가짜 프로젝트 하나(clone + state) — kind 에 따라 상태 파일을 바꾼다. */
function makeProject(kind) {
  const dir = join(ROOT, kind)
  const clone = join(dir, 'clone'); const state = join(dir, 'state')
  mkdirSync(join(clone, 'tools', 'auto'), { recursive: true }); mkdirSync(state, { recursive: true })
  const cfgState = kind === 'pair-mismatch' ? join(dir, 'other-state') : state
  writeFileSync(join(clone, 'tools', 'auto', 'auto.config.json'), JSON.stringify({ project: 'fake', stateDir: cfgState.replace(/\\/g, '/'), retro: { maxAttempts: 2 } }))
  gitT(clone, ['init', '-q', '-b', 'auto/test'])
  gitT(clone, ['remote', 'add', 'origin', 'https://github.com/test/fake.git'])
  const art = join(clone, '_bmad-output', 'implementation-artifacts')
  mkdirSync(art, { recursive: true })
  // 현황판(dev-status)이 BMad 프로젝트로 알아보게 하는 최소 설정
  mkdirSync(join(clone, '_bmad', 'bmm'), { recursive: true }); mkdirSync(join(clone, '_bmad-output', 'planning-artifacts'), { recursive: true })
  writeFileSync(join(clone, '_bmad', 'bmm', 'config.yaml'), 'planning_artifacts: "{project-root}/_bmad-output/planning-artifacts"\nimplementation_artifacts: "{project-root}/_bmad-output/implementation-artifacts"\n')
  writeFileSync(join(clone, '_bmad-output', 'planning-artifacts', 'epics.md'), '# Epics\n\n## Epic 1: 가\n\n### Story 1.1: a\n\n### Story 1.2: a\n\n### Story 1.3: a\n\n## Epic 2: 나\n\n### Story 2.1: b\n')
  const commits = []
  if (kind !== 'missing') {
    // 3일 전 done 1 · 2일 전 done 2 · 어제 done 3 → 날짜별 차이 +1 · +1
    for (const [ago, n] of [[3, 1], [2, 2], [1, 3]]) {
      writeFileSync(join(art, 'sprint-status.yaml'), SPRINT(n))
      gitT(clone, ['add', '-A']); gitT(clone, ['commit', '-q', '-m', `docs(feed): 일감 ${n}`], iso(NOW - ago * 24 * H))
      commits.push(gitT(clone, ['rev-parse', '--short=9', 'HEAD']).trim())
    }
  } else {
    gitT(clone, ['add', '-A']); gitT(clone, ['commit', '-q', '-m', 'init'], iso(NOW - 2 * H))
  }
  if (kind === 'missing') return { dir, clone, state, kind }

  const fresh = kind === 'watchdog-stopped' ? NOW - 3 * H : NOW - 5 * 60000 // 멈춤 = 마지막 판정 줄이 3시간 전
  const wdLines = [`[${stamp(fresh)}] 진단 — task=Running(x|y|0) lock=true · STOP=- **중단(exit 1)**: 회수 1-2 시험`, `[${stamp(fresh)}] 판정 — ok`, `[${stamp(fresh)}] 행동 없음 — 정상`]
  writeFileSync(join(state, 'watchdog.log'), wdLines.join('\n') + '\n')
  if (kind === 'watchdog-stopped') utimesSync(join(state, 'watchdog.log'), new Date(NOW - 3 * H), new Date(NOW - 3 * H))
  const lock = kind === 'lock-dead' ? { pid: 2147480000, at: iso(NOW - 5 * H), hb: iso(NOW - 2 * H) } : { pid: process.pid, at: iso(NOW - H), hb: iso(NOW - 60000) }
  writeFileSync(join(state, 'runner.lock'), kind === 'partial' ? '{깨진 lock' : JSON.stringify(lock))
  writeFileSync(join(state, 'slots.log'), 'x\n')
  writeFileSync(join(state, 'gap-apply.disabled.json'), JSON.stringify({ phase: 'waiting', at: iso(NOW - H), deadline: iso(NOW + H) }))
  // 편성 관측(E0 형식)
  const obs = (agoMin, picked, extra = {}) => JSON.stringify({ at: iso(NOW - agoMin * 60000), runId: `r${agoMin}`, rehearsal: false, validation: 'ok', validationErrors: 0, keylessErrors: 0, batches: picked ? 1 : 0, picked, excluded: picked ? [] : [{ key: '1-3-a', cls: 3 }], ...extra })
  const hg = kind === 'planner-zero'
    ? [obs(120, 2), obs(60, 0), obs(30, 0), obs(20, 0, { rehearsal: true }), obs(10, 5, { validation: 'fail' }), obs(5, 4, { keylessErrors: null }), obs(-60, 7)]
    : kind === 'partial' ? [obs(60, 3), '{깨진 줄'] : [obs(60, 3)]
  writeFileSync(join(state, 'human-gates.log.jsonl'), hg.join('\n') + '\n')
  // 편성 0 폴더: 리허설이 스냅샷을 덮어쓴 상황(일지의 유효 라운드와 runId 가 안 맞음)
  writeFileSync(join(state, 'human-gates.json'), kind === 'planner-zero' ? obs(20, 0, { rehearsal: true }) : obs(60, 3))
  // needs-human
  const nhItems = kind === 'needs-human' ? [{ id: `fake:runner-stopped:${iso(NOW - 2 * H)}`, project: 'fake', at: iso(NOW - H), kind: 'runner-stopped', since: iso(NOW - 2 * H), severity: 'high', evidence: '예약 꺼짐 · 승인함 · 배포해', ask: '러너를 다시 켜 주세요' }] : []
  writeFileSync(join(state, 'needs-human.json'), kind === 'partial' ? '{"schema":' : JSON.stringify({ schema: 'needs-human/1', producer: 'watchdog', version: '1', writtenAt: iso(NOW - 10 * 60000), items: nhItems }))
  // 러너일감 · 회고 · 틈 적용 · 비밀 파일(읽으면 안 됨)
  mkdirSync(join(state, 'runner-feed', 'queue'), { recursive: true }); mkdirSync(join(state, 'runner-feed', 'done'), { recursive: true })
  writeFileSync(join(state, 'runner-feed', 'queue', `${localDay(NOW).replace(/-/g, '')}-1200-feed.json`), '{}')
  writeFileSync(join(state, 'epic-retro.json'), JSON.stringify({ 1: { attempts: 0 } }))
  writeFileSync(join(state, 'gap-apply.log'), commits.map((c, i) => `${stamp(NOW - (3 - i) * 24 * H)} [gap-apply] 커밋 ${c} (이전 0000000)`).join('\n') + '\n')
  writeFileSync(join(state, 'claude-oauth-token.txt'), 'SECRET-SHOULD-NOT-BE-READ')
  writeFileSync(join(state, 'main-merge.log'), `2026-12-18 19:54 ✅ main 올림 aaaaaaa → ${commits.at(-1)}\n`) // 성공 줄의 커밋 번호 = 짧은 9자
  return { dir, clone, state, kind }
}

const KINDS = ['normal', 'lock-dead', 'watchdog-stopped', 'needs-human', 'planner-zero', 'missing', 'pair-mismatch', 'partial']
const PROJECTS = Object.fromEntries(KINDS.map((k) => [k, makeProject(k)]))
const CONFIG = join(ROOT, 'projects.json')
writeFileSync(CONFIG, JSON.stringify({
  schema: 'orch-projects/1', orchestratorDir: join(ROOT, 'orch'), // 수집기는 이 칸을 읽지 않는다(총괄 폴더 = 고정 · 시험은 testDir)
  projects: KINDS.map((k) => ({ id: k, name: k, clone: PROJECTS[k].clone, state: PROJECTS[k].state, configProject: 'fake', remote: 'test/fake', gapLogs: ['gap-apply.log'], release: { mode: 'main-merge', mainMergeLog: join(PROJECTS[k].state, 'main-merge.log') } })),
}))

/** 폴더 전체 지문(경로·크기·수정 시각·내용 해시) — .git 포함. */
function fingerprint(dir) {
  const out = []
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else { const st = statSync(p); out.push(`${p}|${st.size}|${st.mtimeMs}|${createHash('sha256').update(readFileSync(p)).digest('hex')}`) } } }
  walk(dir)
  return out.sort().join('\n')
}

const before = fingerprint(ROOT)
const { res, code } = await scan({ configPath: CONFIG, nowMs: NOW, days: 7, network: false, devstatus: false, testDir: ORCH })
const byId = Object.fromEntries(res.projects.map((p) => [p.id, p]))

test('① 정상 — 감시자 판정·편성 관측·needs-human·대기열·회고·날짜별 done', () => {
  assert.equal(code, 0)
  const p = byId.normal
  assert.equal(p.pairOk, true)
  assert.equal(p.watchdog.status, 'reporting'); assert.equal(p.watchdog.verdict, 'ok'); assert.equal(p.watchdog.task, 'Running')
  assert.equal(p.liveness.lock.pidAlive, true); assert.equal(p.liveness.lock.dead, false); assert.equal(p.liveness.stalledOver180, false)
  assert.equal(p.planner.status, 'ok'); assert.equal(p.planner.last.picked, 3); assert.equal(p.planner.currentSnapshot.usableForJudgement, true)
  assert.equal(p.needsHuman.status, 'empty'); assert.equal(p.needsHuman.stale, false)
  assert.equal(p.feedQueues.queue.count, 1); assert.equal(p.feedQueues.queueOrch.exists, false); assert.equal(p.feedQueues.pending, 1)
  assert.deepEqual(p.retro.due, [1]); assert.deepEqual(p.retro.runnable, [1]); assert.deepEqual(p.retro.missingRow, [2])
  assert.deepEqual(p.stories, { done: 4 })
  const d = p.doneByDay.diff
  assert.equal(d[localDay(NOW - 2 * 24 * H)], 1); assert.equal(d[localDay(NOW - 24 * H)], 1); assert.equal(d[localDay(NOW)], 0)
  assert.ok(isUnknown(d[localDay(NOW - 3 * 24 * H)]), '첫 커밋 앞날은 기준이 없어 「모름」(0 아님)')
  assert.equal(p.handoffs.gapApply.total, 3); assert.equal(p.handoffs.gapApply.byKind.feed, 3)
  assert.equal(p.handoffs.feedRequests.count, 1); assert.equal(p.handoffs.feedRequestsToday, 1)
  assert.ok(isUnknown(p.release.remoteMain), '--no-network 이면 원격 main 은 「모름」')
})

test('오늘 넣은 요청서 수(sol 8) — 오늘 날짜 파일만(어제·지난주 것은 기간 합계에만) · 날짜를 못 읽는 파일이 있거나 폴더를 못 읽으면 모름', () => {
  const state = join(ROOT, '..', `${ROOT.split(/[\\/]/).at(-1)}-feed`); const q = join(state, 'runner-feed', 'queue'); const done = join(state, 'runner-feed', 'done')
  try {
    mkdirSync(q, { recursive: true }); mkdirSync(done, { recursive: true })
    const n = (ago) => localDay(NOW - ago * 24 * H).replace(/-/g, '')
    const read = () => SC.readHandoffs({ state, clone: state, gapLogs: [] }, NOW, 7)
    writeFileSync(join(q, `${n(1)}-0900-feed.json`), '{}'); writeFileSync(join(done, `${n(3)}-feed.json`), '{}')
    assert.deepEqual([read().feedRequests.count, read().feedRequestsToday], [2, 0], '어제 요청서는 오늘 것이 아니다')
    writeFileSync(join(done, `${n(0)}-1000-feed.json`), '{}'); writeFileSync(join(q, `${n(0)}-answers-feed.json`), '{}')
    assert.deepEqual([read().feedRequests.count, read().feedRequestsToday], [4, 2])
    for (const bad of ['feed-new.json', '20269999-feed.json']) { writeFileSync(join(q, bad), '{}'); assert.ok(isUnknown(read().feedRequestsToday), bad); assert.equal(read().feedRequests.count, 4); rmSync(join(q, bad)) }
    assert.ok(isUnknown(SC.readHandoffs({ state: join(state, 'none'), clone: state, gapLogs: [] }, NOW, 7).feedRequestsToday), '폴더 없음 = 모름')
  } finally { rmSync(state, { recursive: true, force: true }) }
})

test('② lock 죽음 — pid 사망 + 심박 30분 초과', () => {
  const l = byId['lock-dead'].liveness.lock
  assert.equal(l.pidAlive, false); assert.equal(l.dead, true); assert.ok(l.hbAgeMin > 30)
  assert.equal(l.hbAt, iso(NOW - 2 * H), '원본 심박 시각을 함께 낸다(보고 창이 보고 시각으로 다시 잰다 · 2차 sol·astra high)')
  assert.equal(byId['lock-dead'].watchdog.verdict, 'ok', '감시자 판정은 감시자 일지 그대로 — 참고 사실과 섞지 않는다')
})

test('③ 감시자 멈춤 — 일지 90분 넘게 그대로', () => {
  const w = byId['watchdog-stopped'].watchdog
  assert.equal(w.status, 'watchdog-stopped'); assert.ok(w.logAgeMin > 90)
})

test('④ needs-human 활성 — 항목은 자료로만(글은 그대로 · 실행 없음)', () => {
  const n = byId['needs-human'].needsHuman
  assert.equal(n.status, 'active'); assert.equal(n.items.length, 1); assert.equal(n.items[0].kind, 'runner-stopped')
  assert.match(n.items[0].evidence, /배포해/)
  assert.equal(res.alertPath.needsHumanHeartbeat['needs-human'].status, 'active')
})

test('⑤ 편성 0 — 유효 관측만 셈(리허설·검증 실패·오류 수 모름 제외)', () => {
  const pl = byId['planner-zero'].planner
  assert.equal(pl.validCount, 3); assert.equal(pl.consecutivePickedZero, 2); assert.equal(pl.last.picked, 0)
  assert.deepEqual(pl.last.cls, { 3: 1 })
  assert.equal(pl.invalid['리허설'], 1); assert.equal(pl.invalid['validation 「fail」'], 1); assert.equal(pl.invalid['키 없는 오류 수 모름'], 1)
  assert.equal(pl.invalid['미래 시각'], 1, '미래 시각 관측은 판정에서 뺀다')
  assert.deepEqual(pl.damaged, { total: 2, sinceRecent2: 2, since3Days: 2 }, '오류 수 모름·미래 시각 = 판독 불가(리허설·검증 실패는 손상이 아님) — 최근 구간에 있으면 보고가 판정을 보류한다')
  assert.deepEqual(byId.normal.planner.damaged, { total: 0, sinceRecent2: 0, since3Days: 0 })
  assert.ok(pl.pickedZeroDays.includes(localDay(NOW - 30 * 60000)))
  const lastDay = pl.lastByDay.at(-1) // O3: 날짜별 마지막 유효 관측(리허설·검증 실패 줄은 안 들어감)
  assert.equal(lastDay.day, localDay(NOW - 30 * 60000)); assert.equal(lastDay.picked, 0); assert.deepEqual(lastDay.cls, { 3: 1 }); assert.equal(lastDay.runId, 'r30')
  assert.equal(pl.last.stale24h, false)
  assert.equal(pl.currentSnapshot.usableForJudgement, false, '리허설이 덮어쓴 스냅샷은 판정에 못 씀')
})

test('⑥ 파일 없음 — 0 이 아니라 「모름」', () => {
  const p = byId.missing
  assert.equal(p.pairOk, true)
  assert.ok(isUnknown(p.watchdog)); assert.ok(isUnknown(p.stories)); assert.ok(isUnknown(p.retro)); assert.ok(isUnknown(p.feedQueues))
  assert.ok(isUnknown(p.planner)); assert.ok(isUnknown(p.liveness.slotsAgeMin)); assert.equal(p.liveness.lock.present, false)
  assert.equal(p.needsHuman.status, 'not-installed')
  assert.ok(isUnknown(p.handoffs.gapApply)); assert.ok(isUnknown(p.doneByDay.avgFullDays))
  assert.ok(res.alertPath.needsHumanHeartbeat.missing.unknown)
  assert.ok(isUnknown(res.alertPath.lastReceived)); assert.ok(isUnknown(res.alertPath.loop))
})

test('⑦ 경로 짝 어긋남 — 그 프로젝트는 아무 자료도 안 섞음', () => {
  const p = byId['pair-mismatch']
  assert.equal(p.pairOk, false); assert.match(p.pairErrors.join(' '), /stateDir/)
  for (const k of ['watchdog', 'liveness', 'planner', 'needsHuman', 'feedQueues', 'retro', 'release']) assert.equal(p[k], undefined, k)
})

test('⑧ 부분 실패 — 깨진 파일은 그 칸만 「모름」, 나머지는 정상 수집', () => {
  const p = byId.partial
  assert.ok(isUnknown(p.liveness.lock)); assert.equal(p.needsHuman.status, 'read-error')
  assert.equal(p.planner.unparsable, 1); assert.equal(p.planner.validCount, 1); assert.equal(p.planner.damaged.sinceRecent2, 1, '깨진 줄을 세기만 하고 넘기지 않는다')
  assert.equal(p.watchdog.verdict, 'ok'); assert.equal(p.feedQueues.queue.count, 1)
  assert.equal(res.partial, true)
})

test('쓰기 0 — 실행 전후 가짜 폴더(.git 포함) 지문 동일 · 결과에 writes:0', async () => {
  assert.equal(res.writes, 0)
  assert.equal(fingerprint(ROOT), before)
  // dev-status 까지 켠 실행도 색인(.git/index) 등 아무것도 안 바꾼다(GIT_OPTIONAL_LOCKS=0)
  const b2 = fingerprint(ROOT)
  const { res: r2 } = await scan({ configPath: CONFIG, only: 'normal', nowMs: NOW, network: false, devstatus: true, testDir: ORCH })
  assert.ok(!isUnknown(r2.projects[0].devStatus), `dev-status 가 실제로 돌아야 증명됨: ${r2.projects[0].devStatus?.why}`)
  assert.equal(fingerprint(ROOT), b2)
})

test('명령줄 — AUTO_* 를 미리 넣은 새 프로세스에서도 결과 같음 · 표준 출력은 JSON 한 줄', () => {
  const env = { ...process.env, AUTO_BATCH_STATE_DIR: join(ROOT, 'nowhere'), AUTO_RUNNER_DIR: join(ROOT, 'nowhere'), GIT_DIR: join(ROOT, 'nowhere'), ORCH_TEST_DIR: ORCH }
  const out = execFileSync(process.execPath, [join(HERE, 'orch-scan.mjs'), '--config', CONFIG, '--project', 'normal', '--no-network', '--no-devstatus'], { env, encoding: 'utf8', windowsHide: true })
  const lines = out.split('\n').filter(Boolean)
  assert.equal(lines.length, 1)
  const j = JSON.parse(lines[0])
  assert.equal(j.projects[0].pairOk, true); assert.equal(j.projects[0].watchdog.verdict, 'ok'); assert.equal(j.writes, 0)
  let code = 0; let bad = ''
  try { execFileSync(process.execPath, [join(HERE, 'orch-scan.mjs'), '--config', CONFIG, '--days', '0'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, ORCH_TEST_DIR: ORCH } }) } catch (e) { code = e.status; bad = e.stdout }
  assert.equal(code, 2); assert.match(JSON.parse(bad).configError, /days/)
})

test('짝 검증 강화 — 필수 칸 · origin 정확 대조 · 일지 이름 · release 경로', () => {
  const base = { id: 'n', clone: PROJECTS.normal.clone, state: PROJECTS.normal.state, configProject: 'fake', remote: 'test/fake', gapLogs: ['gap-apply.log'] }
  assert.equal(checkPair(base).ok, true)
  assert.match(checkPair({ ...base, remote: undefined }).errors.join(), /remote/)
  assert.match(checkPair({ ...base, remote: 'test/fak' }).errors.join(), /origin/, '부분 문자열 일치는 짝이 아님')
  assert.match(checkPair({ ...base, configProject: 'other' }).errors.join(), /project/)
  assert.match(checkPair({ ...base, gapLogs: ['../x.log'] }).errors.join(), /gapLogs/)
  assert.match(checkPair({ ...base, release: { mainMergeLog: join(ROOT, 'elsewhere.log') } }).errors.join(), /상태 폴더 밖/)
  assert.match(checkPair({ ...base, clone: join(PROJECTS.normal.clone, 'tools') }).errors.join(), /맨 위|stateDir|설정/)
  assert.equal(repoOf('https://user:pw@github.com/Test/Fake.git'), 'test/fake'); assert.equal(repoOf('git@github.com:test/fake.git'), 'test/fake'); assert.equal(repoOf('https://evil.com/test/fake.git'), null)
})

test('읽기 뿌리 — 검증된 폴더 밖은 열지 않음', () => {
  setReadRoots([PROJECTS.normal.state])
  try {
    assert.doesNotThrow(() => readGuard(join(PROJECTS.normal.state, 'runner.lock')))
    assert.throws(() => readGuard(join(PROJECTS['lock-dead'].state, 'runner.lock')), /폴더 밖/)
  } finally { setReadRoots(null) }
})

test('쓰기 0 — 소스에 파일 쓰기 함수 없음 · git 은 읽기 명령만', () => {
  assert.doesNotMatch(SRC, /\b(writeFile|writeFileSync|appendFile|mkdirSync|mkdir\(|rmSync|unlink|rename|copyFile|createWriteStream|truncate|utimes|symlink)/)
  assert.throws(() => git(ROOT, ['commit', '-m', 'x']), /읽기 명령이 아닌/)
  assert.throws(() => git(ROOT, ['fetch']), /읽기 명령이 아닌/)
  assert.throws(() => git(ROOT, ['status']), /읽기 명령이 아닌/)
})

test('비밀 파일 — 이름 규칙에 걸리면 읽기 거부 · 결과에 비밀 내용 없음', () => {
  for (const n of ['claude-oauth-token.txt', 'claude-token-pool.json', 'a9-secret-store.ps1', '.env', '.env.local', 'accounts', 'baroone-dev-keys.mjs.key', 'api_key.txt', '.netrc', 'id_ed25519', 'keys.json', '.ssh/config', 'accounts/a.json', 'a9/x.json']) assert.throws(() => readGuard(`/x/${n}`), /비밀값/, n)
  for (const n of ['runner.lock', 'watchdog.log', 'needs-human.json', 'human-gates.json', 'STATUS.log', 'sprint-status.yaml', 'auto.config.json']) assert.doesNotThrow(() => readGuard(`/x/${n}`), n)
  assert.doesNotMatch(JSON.stringify(res), /SECRET-SHOULD-NOT-BE-READ/)
})

test('환경변수 무시 — AUTO_* 를 바꿔도 결과 같음', async () => {
  process.env.AUTO_BATCH_STATE_DIR = join(ROOT, 'nowhere'); process.env.AUTO_RUNNER_DIR = join(ROOT, 'nowhere')
  try {
    const { res: r2 } = await scan({ configPath: CONFIG, only: 'normal', nowMs: NOW, network: false, devstatus: false, testDir: ORCH })
    assert.equal(r2.projects[0].watchdog.verdict, 'ok'); assert.equal(r2.projects[0].pairOk, true)
  } finally { delete process.env.AUTO_BATCH_STATE_DIR; delete process.env.AUTO_RUNNER_DIR }
})

test('설정 파일이 잘못되면 종료 코드 2 + JSON', async () => {
  const { res: r, code: c } = await scan({ configPath: join(ROOT, 'no-such.json'), network: false, devstatus: false, testDir: ORCH })
  assert.equal(c, 2); assert.match(r.configError, /projects.json/)
  assert.deepEqual(r.alertPath, { degraded: ['config'] }, '같은 설정을 읽는 경보 길도 멈춘다 — 보고가 맨 위에 올릴 낱말(2차 sol·astra high)')
})

test('계산 규칙 — 틈 적용 분류 · 회고 상한 · 관측 유효성 · main-merge 일지 · needs-human 짝', () => {
  assert.equal(classifyGapSubject('docs(feed): 러너 일감 요청서 반영 — 엔진 결함 4줄 닫기'), 'feed')
  assert.equal(classifyGapSubject('chore(engine): batch-24-multiAG e49cbbc 설치'), 'engine')
  assert.equal(classifyGapSubject('docs(ledger): 엔진 결함 원장 2줄 닫기'), 'ledger')
  assert.equal(classifyGapSubject('chore: 1-258 차단 해제'), 'unblock')
  assert.equal(classifyGapSubject('무엇인가'), 'other')
  const r = readRetro(SPRINT(3), { 1: { attempts: 2 } }, { retro: { maxAttempts: 2 } }, '2026-12-20')
  assert.deepEqual(r.capped, [1]); assert.deepEqual(r.runnable, [])
  const t = readRetro(SPRINT(3), { 1: { attempts: 1, last: '2026-12-20' } }, {}, '2026-12-20')
  assert.deepEqual(t.triedToday, [1])
  const off = readRetro(SPRINT(3), null, { retro: { enabled: false } }, '2026-12-20')
  assert.deepEqual(off.due, [1]); assert.deepEqual(off.runnable, [], '회고 꺼짐 = 실행 가능 0')
  assert.ok(isUnknown(readRetro('development_status:\n', null, {}, '2026-12-20')), '스토리 줄 0 = 모름')
  assert.ok(isUnknown(readRetro(SPRINT(3), [1], {}, '2026-12-20')), '장부 구조 이상 = 모름')
  const good = { at: iso(NOW), runId: 'r-good', rehearsal: false, validation: 'ok', keylessErrors: 0, batches: 0, picked: 0, excluded: [{ key: '1-1-a', why: 'x' }, { key: '1-2-a', cls: 3 }, { key: '1-3-a', cls: 'scope' }] }
  assert.deepEqual(validObservation(good), { ok: true })
  assert.equal(validObservation({ ...good, batches: null }).ok, false, 'batches null = 대기열 못 읽음 → 유효 아님')
  assert.equal(validObservation({ at: iso(NOW), rehearsal: false, validation: 'missing', keylessErrors: null }).ok, false)
  assert.equal(validObservation({ at: iso(NOW), validation: 'ok', keylessErrors: 0 }).ok, false, 'rehearsal 칸 없는 옛 기록은 못 씀')
  // 손상(판독 불가)과 N7 로 빼는 줄을 가른다 — excluded·picked 가 빠진 줄을 「제외 0건」으로 읽지 않는다(sol·astra high)
  const dmg = (o) => validObservation(o).damaged === true
  for (const bad of [{ ...good, excluded: undefined }, { ...good, excluded: null }, { ...good, excluded: 'x' }, { ...good, excluded: {} }, { ...good, excluded: [null] }, { ...good, excluded: [[]] }, { ...good, picked: undefined }, { ...good, picked: '0' }, { ...good, picked: -1 }, { ...good, picked: 1.5 },
    { ...good, at: 'x' }, { ...good, batches: null }, { ...good, keylessErrors: null }, { ...good, rehearsal: 'false' }, { ...good, rehearsal: undefined }, { ...good, validation: undefined }, { ...good, validation: true }, null, 7, 'x', [],
    // 2차 sol·astra high: 모르는 validation 값 · runId 없음 · cls 자료형 이상 · 칸이 빠진 리허설 줄은 「건너뜀」이 아니라 손상
    { ...good, validation: 'weird' }, { ...good, validation: 'OK' }, { ...good, validation: '' }, { ...good, runId: undefined }, { ...good, runId: '' }, { ...good, runId: ' ' }, { ...good, runId: 7 }, { ...good, keylessErrors: -1 }, { ...good, keylessErrors: 0.5 },
    { ...good, excluded: [{ key: 'a', cls: null }] }, { ...good, excluded: [{ key: 'a', cls: true }] }, { ...good, excluded: [{ key: 'a', cls: {} }] }, { ...good, excluded: [{ key: 'a', cls: [3] }] }, { ...good, excluded: [{ key: 'a', cls: '' }] }, { ...good, excluded: [{ key: 'a', cls: NaN }] },
    { rehearsal: true }, { ...good, rehearsal: true, runId: undefined }, { ...good, rehearsal: true, validation: 'weird' }]) assert.equal(dmg(bad), true, JSON.stringify(bad))
  for (const skip of [{ ...good, rehearsal: true }, { ...good, validation: 'fail' }, { ...good, validation: 'missing', keylessErrors: null, batches: null }, { ...good, keylessErrors: 3 }]) { assert.equal(validObservation(skip).ok, false); assert.equal(dmg(skip), false, JSON.stringify(skip)) }
  const mm = parseMainMerge('2026-12-18 19:54 ✅ main 올림 a → b\n2026-12-19 ❌ 검사 실패\n2026-12-20 ❌ fetch 실패')
  assert.equal(mm.failsSinceSuccess, 2); assert.match(mm.lastSuccess, /✅/)
  const nhPath = join(PROJECTS['needs-human'].state, 'needs-human.json')
  assert.equal(readNeedsHumanLocal(nhPath, { now: NOW, project: 'other' }).status, 'read-error', '다른 프로젝트 항목 = 짝 어긋남')
  assert.equal(readNeedsHumanLocal(nhPath, { now: NOW, project: 'fake' }).status, 'active')
})

test('lock 「없음」과 「조회 오류」 구분(sol high) — 조회에 실패한 lock 을 없는 것으로 치지 않음', () => {
  assert.deepEqual(readLiveness(PROJECTS.missing.state, NOW).lock, { present: false }, '파일이 없음(ENOENT) = 없음')
  const bad = readLiveness(`${PROJECTS.normal.state}\0x`, NOW).lock // 조회 자체가 실패하는 경로(ENOENT 가 아닌 오류)
  assert.ok(isUnknown(bad), JSON.stringify(bad)); assert.equal(bad.present, undefined); assert.match(bad.why, /runner\.lock 조회 실패/)
  assert.equal(readLiveness(PROJECTS.normal.state, NOW).lock.present, true)
})

test('경보 경로 마지막 수신(2차 sol·astra high) — O4 와 같은 판독기: 실제 경보의 확정 발송 → 수신 확인만 · 기록 끝부분만 보지 않음 · 깨진 줄 = 모름(기록 손상)', () => {
  const dir = join(ROOT, 'alerts'); mkdirSync(dir, { recursive: true })
  const line = (o) => JSON.stringify(o)
  const write = (lines) => writeFileSync(join(dir, 'alerts.log'), lines.join('\n') + '\n')
  const send = (agoH, sendId, status, extra = {}) => line({ at: iso(NOW - agoH * H), type: 'send', sendId, status, events: ['e1'], keys: ['k1'], ...(status === 'received' ? { confirmedAt: iso(NOW - agoH * H) } : {}), ...extra }) // 수신 줄에는 확인 시각이 있다(3차 sol high)
  const filler = Array.from({ length: 4500 }, (_, i) => line({ at: iso(NOW - 7 * H), type: 'event', id: `fake:runner-stopped:${i}`, kind: 'new' })) // 약 300KB — 옛 판은 끝 256KB 만 봤다
  const good = [
    send(30, 'c', 'requested'), send(29, 'c', 'received'), // 옛 실제 경보 수신
    send(9, 'b', 'requested'), send(8, 'b', 'received'), // 가장 늦게 보낸 실제 경보 수신 = 9시간 전에 보낸 것
    ...filler,
    send(5, 'a', 'requested'), send(4, 'a', 'unknown', { note: 'not received yet' }), // 수신 확인 없음
    send(2, 't', 'requested', { test: true }), send(1, 't', 'received', { test: true }), // 시험 경보 수신 — 실제 경보 수신으로 치지 않는다
    send(0.5, 'd', 'requested', { pending: true, note: 'received' }), // 보내는 중
  ]
  write(good)
  const ok = readAlertPath(dir, [], NOW)
  assert.equal(ok.lastReceived.at, iso(NOW - 9 * H), '실제 경보 중 가장 늦게 보낸 수신 — 시험 수신·미확인 줄·기록 앞쪽이라는 위치에 끌려가지 않음'); assert.equal(ok.lastReceived.ageMin, 540)
  assert.equal(ok.lastTestReceived.at, iso(NOW - 2 * H), '시험 경보 수신은 따로 낸다')
  assert.deepEqual(ok.log, { state: 'ok', corrupt: 0 }); assert.deepEqual(ok.degraded, [])
  write([send(5, 'a', 'requested'), send(4, 'a', 'unknown'), send(2, 't', 'requested', { test: true }), send(1, 't', 'received', { test: true })])
  const none = readAlertPath(dir, [], NOW)
  assert.ok(isUnknown(none.lastReceived), '실제 경보 수신 확인이 한 건도 없으면 모름(시험 수신만 있어도)'); assert.equal(none.lastTestReceived.at, iso(NOW - 2 * H))
  // 깨진 줄이 1줄이라도 있으면: 마지막 수신 = 모름(기록 손상) + 저하 낱말(경보 길은 발송을 보류한다)
  for (const [name, bad] of Object.entries({
    'JSON 아님': `${iso(NOW - 3 * H)} received id=x`, '찢긴 줄': '{"at":"2026-12-21T00:00:00.000Z","type":"send","sen', '모르는 종류': line({ at: iso(NOW - H), status: 'RECEIVED' }), '글 한 낱말': line('received'),
    '발송 연결 칸 없음': line({ at: iso(NOW - H), type: 'send', sendId: 'z', status: 'requested' }), '확정 발송 없이 온 수신': send(1, 'y', 'received'),
    // 3차 sol high — 확정된 requested 와 sendId 만 같다고 수신으로 치지 않는다(옛 판은 아래 3줄을 「5시간 전 발송의 수신」으로 셌다)
    '확인 시각 없는 수신': send(4, 'a', 'received', { confirmedAt: undefined }), '사건이 다른 수신': send(4, 'a', 'received', { events: ['e-other'] }), '시험 구분이 다른 수신': send(4, 'a', 'received', { test: true }),
  })) {
    write([...good, bad])
    const r = readAlertPath(dir, [], NOW)
    assert.ok(isUnknown(r.lastReceived), name); assert.match(r.lastReceived.why, /기록 손상/, name); assert.equal(r.lastTestReceived, undefined, name)
    assert.deepEqual(r.degraded, ['log-damaged'], name); assert.deepEqual(r.log, { state: 'damaged', corrupt: 1 }, name)
  }
  // 경보 길이 기록을 격리·복구했으면 그 시각을 낸다(보고의 「경보 기록 복구」 줄 재료) · 없으면 칸도 없다
  write([...good, line({ at: iso(NOW - H), type: 'log-recovered', from: 'damaged', corrupt: 1, kept: 3, quarantine: 'alerts.log.quarantine-20261221000000' })])
  assert.deepEqual(readAlertPath(dir, [], NOW).log, { state: 'ok', corrupt: 0, recoveredAt: iso(NOW - H) }); assert.deepEqual(readAlertPath(dir, [], NOW).degraded, [])
  // 크기 상한(8MB) 초과 = 끝부분만 읽어 판정하지 않고 모름
  writeFileSync(join(dir, 'alerts.log'), `${send(9, 'b', 'requested')}\n${send(8, 'b', 'received')}\n${' '.repeat(8 * 1024 * 1024)}\n`)
  const big = readAlertPath(dir, [], NOW)
  assert.ok(isUnknown(big.lastReceived)); assert.deepEqual(big.degraded, ['log-too-big'])
  // 설정(projects.json) 오류 = 경보 길이 쓰기·발송을 멈추는 사유 — 저하 낱말로 낸다(보고가 맨 위에 올린다)
  write(good)
  const badCfg = join(dir, 'bad-projects.json'); writeFileSync(badCfg, JSON.stringify({ projects: [{ id: 'a', clone: 'relative/clone', state: PROJECTS.normal.state }] }))
  assert.deepEqual(readAlertPath(dir, [], NOW, badCfg).degraded, ['config'], '러너 경로가 절대 경로가 아님')
  assert.deepEqual(readAlertPath(dir, [], NOW, join(dir, 'no-such.json')).degraded, ['config'])
  assert.deepEqual(readAlertPath(dir, [], NOW, CONFIG).degraded, [])
  assert.deepEqual(res.alertPath.degraded, [], '정상 수집 결과에도 칸이 있다'); assert.deepEqual(res.alertPath.log, { state: 'absent', corrupt: 0 })
})

test('편성 기록의 같은 runId(2차 sol high) — 내용이 같으면 무해 · 내용이 다르면 손상(판정 보류) · 조용히 건너뛰지 않음', () => {
  const state = join(ROOT, 'dup-runid'); mkdirSync(state, { recursive: true })
  const obs = (agoMin, runId, picked) => JSON.stringify({ at: iso(NOW - agoMin * 60000), runId, rehearsal: false, validation: 'ok', validationErrors: 0, keylessErrors: 0, batches: 0, picked, excluded: [{ key: '1-3-a', cls: 3 }] })
  const run = (lines) => { writeFileSync(join(state, 'human-gates.log.jsonl'), lines.join('\n') + '\n'); return readPlannerObs(state, NOW, 7) }
  const same = run([obs(90, 'r1', 0), obs(60, 'r2', 0), obs(60, 'r2', 0)])
  assert.equal(same.validCount, 2); assert.equal(same.invalid['같은 runId 중복'], 1); assert.deepEqual(same.damaged, { total: 0, sinceRecent2: 0, since3Days: 0 })
  const diff = run([obs(90, 'r1', 0), obs(60, 'r2', 0), obs(30, 'r2', 5)]) // 같은 편성 번호인데 「0건」과 「5건」 — 옛 판은 뒤 줄을 버리고 「편성 0 연속」으로 판정했다
  assert.equal(diff.validCount, 2); assert.equal(diff.invalid['같은 runId 인데 내용이 다름'], 1)
  assert.deepEqual(diff.damaged, { total: 1, sinceRecent2: 1, since3Days: 1 }, '판정 구간의 손상으로 센다 — 보고가 바닥·완료 단계를 보류한다')
  const skipDup = run([obs(90, 'r1', 0), obs(60, 'r2', 0), JSON.stringify({ ...JSON.parse(obs(30, 'r2', 5)), rehearsal: true })]) // 리허설 줄이 유효 줄의 runId 를 다시 씀 = 역시 충돌
  assert.equal(skipDup.damaged.sinceRecent2, 1)
})

test('needs-human 검사기 일치(2차 astra high) — O4 와 같은 검사기: 생산자·버전·항목 형식이 틀리면 「빈 항목 = 정상」이 아니라 읽기 오류', () => {
  const dir = join(ROOT, 'nh-lib'); mkdirSync(dir, { recursive: true })
  const p = join(dir, 'needs-human.json')
  const head = { schema: 'needs-human/1', producer: 'watchdog', version: '1', writtenAt: iso(NOW - 10 * 60000), items: [] }
  const read = (doc) => { writeFileSync(p, JSON.stringify(doc)); return readNeedsHumanLocal(p, { now: NOW, project: 'fake' }) }
  assert.equal(read(head).status, 'empty'); assert.equal(read(head).stale, false); assert.equal(read(head).writtenAt, head.writtenAt)
  const { producer, ...noProducer } = head; const { version, ...noVersion } = head
  for (const [name, doc] of Object.entries({ '생산자 없음': noProducer, '다른 생산자': { ...head, producer: 'someone' }, '버전 없음': noVersion, '로컬 시각': { ...head, writtenAt: '2026-12-21 08:00:00' },
    '항목 칸 빠짐': { ...head, items: [{ id: 'fake:x:y', project: 'fake' }] }, '모르는 심각도': { ...head, items: [{ id: `fake:runner-stopped:${iso(NOW - H)}`, project: 'fake', at: iso(NOW), kind: 'runner-stopped', since: iso(NOW - H), severity: 'urgent', evidence: 'e', ask: 'a' }] } })) {
    const r = read(doc)
    assert.equal(r.status, 'read-error', name); assert.ok(r.errors.length >= 1, name)
  }
  assert.match(SRC, /import \{ readNeedsHuman \} from '\.\/needs-human-lib\.mjs'/)
})

test('커밋 번호는 전체 40자로 대조(2차 astra high) — 앞부분이 같은 다른 커밋을 「같다」고 하지 않음 · 못 풀면 모름', async () => {
  const clone = PROJECTS.normal.clone
  const full = gitT(clone, ['rev-parse', 'HEAD']).trim(); const short9 = full.slice(0, 9)
  const twin = short9 + (full[9] === 'f' ? '0' : 'f').repeat(31) // 앞 9자만 같은 다른 번호
  assert.equal(SC.fullSha(clone, short9), full); assert.equal(SC.fullSha(clone, full), full)
  for (const bad of ['0000000', 'HEAD', '', null, 'zzzzzzz', short9.slice(0, 6)]) assert.equal(SC.fullSha(clone, bad), null, String(bad))
  assert.equal(SC.matchReleaseRecord(clone, full, short9).match, true)
  assert.notEqual(SC.matchReleaseRecord(clone, twin, short9).match, true, '옛 판: 원격 main 이 짧은 번호로 시작하기만 하면 일치')
  assert.ok(isUnknown(SC.matchReleaseRecord(clone, full, '0000000')), '성공 줄의 번호를 못 풀면 모름')
  const p = JSON.parse(readFileSync(CONFIG, 'utf8')).projects.find((x) => x.id === 'normal')
  const rel = async (remote) => (await scanProject(p, { nowMs: NOW, days: 7, remote })).release
  const same = await rel(full)
  assert.equal(same.remoteMain, full, '원격 main 은 전체 번호 그대로 낸다(보고가 전체로 대조)'); assert.equal(same.lastSuccessMatchesRemote, true)
  assert.equal((await rel(twin)).lastSuccessMatchesRemote, false, '앞부분만 같은 원격 main = 불일치')
})

test('시험 폴더 규칙 통일(2차 sol·astra medium) — 수집기도 ORCH_TEST_DIR(testRoot)로만 총괄 폴더를 바꾼다 · 설정의 orchestratorDir 칸은 안 읽음', async () => {
  const d2 = join(ROOT, 'box2', '.orchestrator'); mkdirSync(d2, { recursive: true })
  writeFileSync(join(d2, 'loop.json'), JSON.stringify({ owner: 's', gen: 7, hb: iso(NOW - 60000) }))
  const opts = { configPath: CONFIG, only: 'missing', nowMs: NOW, network: false, devstatus: false }
  const { res: r } = await scan({ ...opts, testDir: d2 })
  assert.equal(r.alertPath.loop.gen, 7); assert.equal(r.alertPath.loop.hbAt, iso(NOW - 60000), '루프 심박의 원본 시각')
  for (const bad of [join(ROOT, 'box2'), join(ROOT, 'box2', '.orchestrator-x'), join(tmpdir(), '.orchestrator'), '.orchestrator']) {
    const { res: x, code: c } = await scan({ ...opts, testDir: bad })
    assert.equal(c, 2, bad); assert.match(x.configError, /ORCH_TEST_DIR/); assert.deepEqual(x.projects, [])
  }
  const out = execFileSync(process.execPath, [join(HERE, 'orch-scan.mjs'), '--config', CONFIG, '--project', 'missing', '--no-network', '--no-devstatus'], { env: { ...process.env, ORCH_TEST_DIR: d2 }, encoding: 'utf8', windowsHide: true })
  assert.equal(JSON.parse(out).alertPath.loop.gen, 7)
  assert.match(SRC, /import \{[^}]*\btestRoot\b[^}]*\} from '\.\/alert-lib\.mjs'/); assert.doesNotMatch(SRC, /cfg\.orchestratorDir/)
})

// ── O5: 러너 예약 직접 조회(5차 sol high) — 진짜 schtasks 는 부르지 않는다(가짜 조회 결과 주입) ─────────────
const TASK_HEAD_KO = ['호스트 이름', '작업 이름', '다음 실행 시간', '상태', '로그온 모드', '마지막 실행 시간', '마지막 결과', '만든 이', '실행할 작업', '시작 위치', '설명', '예약된 작업 상태', '유휴 시간', '전원 관리']
const TASK_HEAD_EN = ['HostName', 'TaskName', 'Next Run Time', 'Status', 'Logon Mode', 'Last Run Time', 'Last Result', 'Author', 'Task To Run', 'Start In', 'Comment', 'Scheduled Task State', 'Idle Time', 'Power Management']
const csvLine = (r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')
const taskRow = (name, state, status = '준비', next = '2026-12-21 오전 9:05:00') => ['PC', `\\${name}`, next, status, '대화형/백그라운드', '2026-12-21 오전 8:35:01', '0', 'user', 'cmd /c "run, now"', 'N/A', 'N/A', state, '사용 안 함', '']
const taskCsv = (rows, head = TASK_HEAD_KO) => [head, ...rows].map(csvLine).join('\r\n') + '\r\n'

test('러너 예약 직접 조회(O5 · 5차 sol high) — 조회 인수는 /query 뿐 · 사용/사용 안 함·다음 실행·마지막 실행 · 실패·시간 초과·없음·모르는 낱말 = 모름', async () => {
  // 조회 인수 — 여기서만 만든다
  assert.deepEqual(SC.taskQueryArgs('baroone-nonstop'), ['/query', '/tn', 'baroone-nonstop', '/fo', 'csv', '/v'])
  for (const bad of ['', '\\x', 'a/b', 'a"b', '/change', 'a\nb', null, 'x'.repeat(81)]) assert.throws(() => SC.taskQueryArgs(bad), /이름 모양/, String(bad))
  const code = SRC.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  for (const verb of ['/change', '/create', '/delete', '/run', '/end']) assert.equal(code.toLowerCase().includes(`'${verb}'`), false, `조회 말고는 없음: ${verb}`)
  assert.equal(code.split('schtasks.exe').length - 1, 1); assert.match(code, /execFileSync\(exe, taskQueryArgs\(name\)/)
  // 출력 읽기 — 한글·영문 Windows · 열 자리로 읽는다
  const on = SC.parseTaskCsv(taskCsv([taskRow('fake-auto-slots', '사용')]), 'fake-auto-slots')
  assert.deepEqual(on, { enabled: true, running: false, status: '준비', nextRun: '2026-12-21 오전 9:05:00', lastRun: '2026-12-21 오전 8:35:01', lastResult: '0' })
  assert.equal(SC.parseTaskCsv(taskCsv([taskRow('fake-auto-slots', '사용 안 함', '사용 안 함', 'N/A')]), 'fake-auto-slots').enabled, false)
  assert.equal(SC.parseTaskCsv(taskCsv([taskRow('Fake-Auto-Slots', 'Enabled', 'Running')], TASK_HEAD_EN), 'fake-auto-slots').running, true)
  assert.equal(SC.parseTaskCsv(taskCsv([taskRow('fake-auto-slots', 'Disabled', 'Disabled')], TASK_HEAD_EN), 'fake-auto-slots').enabled, false)
  // 트리거가 여럿(줄 여럿): 하나라도 사용이면 켜짐 · 전부 사용 안 함일 때만 꺼짐 · 모르는 낱말이 섞이면 모름
  assert.equal(SC.parseTaskCsv(taskCsv([taskRow('t', '사용 안 함'), taskRow('t', '사용')]), 't').enabled, true)
  assert.equal(SC.parseTaskCsv(taskCsv([taskRow('t', '사용 안 함'), taskRow('t', '사용 안 함')]), 't').enabled, false)
  assert.ok(isUnknown(SC.parseTaskCsv(taskCsv([taskRow('t', '사용 안 함'), taskRow('t', '???')]), 't').enabled), '모르는 낱말을 꺼짐으로 읽지 않는다')
  assert.ok(isUnknown(SC.parseTaskCsv(taskCsv([taskRow('t', '')]), 't').enabled))
  // 모양이 다르면 통째로 모름: 빈 출력 · 머리글만 · 열 모자람 · 다른 작업의 줄
  for (const text of ['', csvLine(TASK_HEAD_KO), '"a","b"\r\n"1","2"\r\n', taskCsv([taskRow('other-task', '사용 안 함')]), taskCsv([taskRow('t', '사용 안 함'), taskRow('other', '사용 안 함')])]) assert.ok(isUnknown(SC.parseTaskCsv(text, 't')), JSON.stringify(text.slice(0, 40)))
  // 2차(O5 · sol high · astra medium): 「상태」 칸도 **아는 낱말만** 실행/비실행 — 낯선 상태는 「실행 안 함」이 아니라 모름 · 대기(queued)는 곧 도는 것이라 정지가 아니다
  const run1 = (status, head = TASK_HEAD_KO) => SC.parseTaskCsv(taskCsv([taskRow('t', '사용 안 함', status)], head), 't').running
  for (const s of ['준비', '사용 안 함', '사용 안함', 'Ready', 'Disabled', ' READY ']) assert.equal(run1(s), false, s)
  for (const s of ['실행 중', 'Running', '대기 중', 'Queued']) assert.equal(run1(s), true, s)
  for (const s of ['???', '', '알 수 없음', 'Could not start', '준비됨', 'Bereit']) assert.ok(isUnknown(run1(s)), `낯선 상태 「${s}」 = 모름`)
  assert.equal(SC.parseTaskCsv(taskCsv([taskRow('t', '사용 안 함', '준비'), taskRow('t', '사용 안 함', '실행 중')]), 't').running, true, '한 줄이라도 실행 중이면 실행 중')
  assert.ok(isUnknown(SC.parseTaskCsv(taskCsv([taskRow('t', '사용 안 함', '준비'), taskRow('t', '사용 안 함', '???')]), 't').running), '낯선 상태가 섞이면 모름')
  // 열 수가 머리글과 다른 줄이 하나라도 있으면 통째로 모름(그 줄을 버리고 남은 줄만으로 「꺼짐」이라 하지 않는다) · 빈 결과도 모름
  const full = taskCsv([taskRow('t', '사용 안 함', '사용 안 함')])
  for (const odd of [csvLine(taskRow('t', '사용', '실행 중').slice(0, 9)), csvLine([...taskRow('t', '사용', '실행 중'), '덤']), '"잘린 줄']) assert.match(SC.parseTaskCsv(`${full}${odd}\r\n`, 't').why ?? '', /열 수가 다른 줄/, odd.slice(0, 30))
  assert.equal(SC.parseTaskCsv(full, 't').enabled, false, '온전한 출력은 그대로 읽힌다')
  for (const empty of ['', '\r\n', ' \r\n \r\n']) assert.ok(isUnknown(SC.parseTaskCsv(empty, 't')), '빈 결과 = 모름')
  // 틈 적용 표식(gap-apply.disabled.json): 없음(ENOENT)만 「없음」 — 그 밖 조회 오류는 모름(표식이 있는데 못 본 것을 없다고 읽지 않는다)
  const gone = SC.readLiveness(join(ROOT, 'no-such-state'), NOW, { checkPid: false })
  assert.deepEqual([gone.gapApply, gone.lock], [{ phase: 'none' }, { present: false }], '폴더·파일이 없음 = 표식 없음')
  const broken = SC.readLiveness(`${join(ROOT, 'bad')}\0state`, NOW, { checkPid: false }) // 조회 자체가 오류(ENOENT 아님)
  assert.ok(isUnknown(broken.gapApply), JSON.stringify(broken.gapApply)); assert.match(broken.gapApply.why, /gap-apply\.disabled\.json 조회 실패/); assert.ok(isUnknown(broken.lock))
  assert.match(code, /try \{ gapSt = statSync\(gp\) \} catch \(e\) \{ if \(e\?\.code !== 'ENOENT'\) gapSt = U\(/)
  // 3차(O5): 유지보수 잠금 — 러너 스크립트가 쓰는 잠금 파일 이름 그대로(있는지만 본다 · 읽기만) · 없음(ENOENT)만 「없음」 · 조회 오류 = 모름
  assert.deepEqual(SC.MAINT_LOCKS, ['gap-apply.lock', 'gap-apply.lock.reclaim', 'gap-apply.launch'])
  const gapSh = readFileSync(join(HERE, '..', '..', 'batch-24-multiAG', 'ops', 'gap-apply.sh'), 'utf8'); const wdSrc = readFileSync(join(HERE, '..', '..', 'batch-24-multiAG', 'engine', 'watchdog.mjs'), 'utf8')
  assert.match(gapSh, /MLOCK="\$STATE\/gap-apply\.lock"/); assert.match(gapSh, /LAUNCH="\$STATE\/gap-apply\.launch"/); assert.match(gapSh, /R="\$MLOCK\.reclaim"/); assert.match(wdSrc, /MLOCK = join\(STATE_DIR, 'gap-apply\.lock'\)/) // 이름의 출처(러너 스크립트)가 바뀌면 여기서 걸린다
  assert.deepEqual([gone.maintLock, isUnknown(broken.maintLock)], [{ present: false, names: [] }, true]); assert.match(broken.maintLock.why, /gap-apply\.[a-z.]+ 조회 실패/)
  const ms = join(ROOT, 'maint-state'); mkdirSync(ms, { recursive: true })
  assert.deepEqual(SC.readLiveness(ms, NOW, { checkPid: false }).maintLock, { present: false, names: [] })
  writeFileSync(join(ms, 'gap-apply.launch'), '1 2026-12-21 08:00:00\n'); writeFileSync(join(ms, 'gap-apply.lock'), '') // 막 만들어져 빈 잠금도 「있음」
  const msBefore = fingerprint(ms)
  assert.deepEqual(SC.readLiveness(ms, NOW, { checkPid: false }).maintLock, { present: true, names: ['gap-apply.lock', 'gap-apply.launch'] }); assert.equal(fingerprint(ms), msBefore, '잠금 파일을 만지지 않는다')
  // readSchedule — 이름 검사 → 조회 → 판독. 조회 함수는 주입(가짜)
  const P = { id: 'n', tasks: { runner: 'fake-auto-slots', watchdog: 'fake-watchdog' } }; const CFG = { project: 'fake' }
  const asked = []
  const ok = SC.readSchedule(P, CFG, (name) => { asked.push(name); return taskCsv([taskRow(name, '사용 안 함', '사용 안 함', 'N/A')]) })
  assert.deepEqual(asked, ['fake-auto-slots']); assert.equal(ok.runner.task, 'fake-auto-slots'); assert.equal(ok.runner.enabled, false); assert.equal(ok.runner.nextRun, 'N/A')
  // 한국어 Windows 콘솔(CP949) 바이트도 읽는다: 「사용 안 함」 = BB E7 BF EB 20 BE C8 20 C7 D4
  const cp949 = Buffer.concat([Buffer.from(`${csvLine(TASK_HEAD_EN)}\r\n"PC","\\fake-auto-slots","N/A","x","x","N/A","0","u","c","N/A","N/A","`, 'latin1'), Buffer.from([0xBB, 0xE7, 0xBF, 0xEB, 0x20, 0xBE, 0xC8, 0x20, 0xC7, 0xD4]), Buffer.from('","x",""\r\n', 'latin1')])
  assert.equal(SC.readSchedule(P, CFG, () => cp949).runner.enabled, false)
  const why = (v) => { assert.ok(isUnknown(v.runner), JSON.stringify(v)); return v.runner.why }
  assert.match(why(SC.readSchedule({ id: 'n' }, CFG, () => assert.fail('이름이 없으면 조회하지 않는다'))), /tasks\.runner/)
  assert.match(why(SC.readSchedule({ id: 'n', tasks: { runner: 'a/b' } }, CFG, () => assert.fail('조회 안 함'))), /tasks\.runner/)
  assert.match(why(SC.readSchedule({ id: 'n', tasks: { runner: 'other-auto-slots' } }, CFG, () => assert.fail('러너 설정과 다른 이름은 조회하지 않는다'))), /러너 설정/)
  assert.match(why(SC.readSchedule({ id: 'n', tasks: { runner: 'fake-nonstop' } }, { project: 'fake', watchdog: { runnerTask: 'fake-auto-slots' } }, () => assert.fail('조회 안 함'))), /러너 설정/)
  assert.equal(SC.readSchedule({ id: 'n', tasks: { runner: 'fake-nonstop' } }, { project: 'fake', watchdog: { runnerTask: 'fake-nonstop' } }, (n) => taskCsv([taskRow(n, '사용')])).runner.enabled, true, '러너 설정의 watchdog.runnerTask 와 같으면 통과')
  assert.match(why(SC.readSchedule({ id: 'n', tasks: { runner: 'fake-auto-slots', watchdog: 'fake-auto-slots' } }, CFG, () => assert.fail('조회 안 함'))), /감시자 예약 이름과 같음/)
  assert.equal(why(SC.readSchedule(P, CFG, null)), '--no-schtasks')
  assert.match(why(SC.readSchedule(P, CFG, () => { throw Object.assign(new Error('spawnSync schtasks ETIMEDOUT'), { code: 'ETIMEDOUT' }) })), /시간 초과\(15초\)/)
  assert.match(why(SC.readSchedule(P, CFG, () => { throw Object.assign(new Error('Command failed'), { status: 1 }) })), /조회 실패\(없는 작업·권한 · exit 1\)/)
  assert.match(why(SC.readSchedule(P, CFG, () => 'ERROR: 지정된 파일을 찾을 수 없습니다.')), /모양이 다름/)
  assert.equal(SC.TASK_QUERY_TIMEOUT_MS, 15000)
  // 수집 전체 — 설정에 tasks 가 있고 조회를 주입하면 프로젝트마다 schedule 칸 · 쓰기 0 · 시험 모드에서 주입이 없으면 진짜 조회를 하지 않는다
  const cfg2 = join(ROOT, 'projects-tasks.json')
  writeFileSync(cfg2, JSON.stringify({ schema: 'orch-projects/1', projects: [{ id: 'normal', name: 'normal', clone: PROJECTS.normal.clone, state: PROJECTS.normal.state, configProject: 'fake', remote: 'test/fake', tasks: { runner: 'fake-auto-slots', watchdog: 'fake-watchdog' }, gapLogs: ['gap-apply.log'], release: { mode: 'main-merge', mainMergeLog: join(PROJECTS.normal.state, 'main-merge.log') } }] }))
  const b = fingerprint(ROOT); const calls = []
  const opts = { configPath: cfg2, nowMs: NOW, network: false, devstatus: false, testDir: ORCH }
  const { res: r1 } = await scan({ ...opts, taskQuery: (name) => { calls.push(name); return taskCsv([taskRow(name, '사용', '실행 중')]) } })
  assert.deepEqual(calls, ['fake-auto-slots']); assert.equal(r1.projects[0].schedule.runner.enabled, true); assert.equal(r1.projects[0].schedule.runner.running, true); assert.equal(r1.writes, 0)
  const { res: r2 } = await scan(opts)
  assert.equal(r2.projects[0].schedule.runner.why, '--no-schtasks', '시험 모드(testDir)에서는 진짜 schtasks 를 부르지 않는다')
  const { res: r3 } = await scan({ ...opts, schtasks: false, taskQuery: () => assert.fail('--no-schtasks 면 조회하지 않는다') })
  assert.equal(r3.projects[0].schedule.runner.why, '--no-schtasks')
  assert.ok(r2.unknowns.some((u) => /schedule\.runner/.test(u)), '모름 목록에 실린다')
  assert.equal(fingerprint(ROOT), b, '예약 조회를 넣어도 쓰기 0')
  assert.match(checkPair({ id: 'n', clone: PROJECTS.normal.clone, state: PROJECTS.normal.state, configProject: 'fake', remote: 'test/fake', tasks: { runner: 'a\\b' } }).errors.join(), /tasks\.runner/)
  // 이 저장소의 정본 설정 — 세 프로젝트 모두 러너 예약·감시자 예약 이름이 따로 적혀 있다
  const real = JSON.parse(readFileSync(join(HERE, '..', 'projects.json'), 'utf8'))
  assert.deepEqual(real.projects.map((p) => [p.id, p.tasks.runner, p.tasks.watchdog]), [['baroos', 'BaroOS-auto-slots', 'BaroOS-watchdog'], ['barosone', 'baroone-nonstop', 'baroone-watchdog'], ['barosbid', 'barosbid-auto-slots', 'barosbid-watchdog']])
  for (const p of real.projects) assert.doesNotThrow(() => SC.taskQueryArgs(p.tasks.runner))
})
