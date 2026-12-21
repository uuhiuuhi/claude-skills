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
  checkPair, repoOf, setReadRoots, GIT_ENV, readLiveness, readAlertPath,
} from './orch-scan.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(join(HERE, 'orch-scan.mjs'), 'utf8')
const NOW = Date.now()
const iso = (ms) => new Date(ms).toISOString()
const stamp = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` }
const H = 3600000
const ROOT = mkdtempSync(join(tmpdir(), 'orch-scan-test-'))
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* 임시 폴더 */ } })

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
  return { dir, clone, state, kind }
}

const KINDS = ['normal', 'lock-dead', 'watchdog-stopped', 'needs-human', 'planner-zero', 'missing', 'pair-mismatch', 'partial']
const PROJECTS = Object.fromEntries(KINDS.map((k) => [k, makeProject(k)]))
const CONFIG = join(ROOT, 'projects.json')
writeFileSync(CONFIG, JSON.stringify({
  schema: 'orch-projects/1', orchestratorDir: join(ROOT, 'orch'),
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
const { res, code } = await scan({ configPath: CONFIG, nowMs: NOW, days: 7, network: false, devstatus: false })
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
  assert.equal(p.handoffs.feedRequests.count, 1)
  assert.ok(isUnknown(p.release.remoteMain), '--no-network 이면 원격 main 은 「모름」')
})

test('② lock 죽음 — pid 사망 + 심박 30분 초과', () => {
  const l = byId['lock-dead'].liveness.lock
  assert.equal(l.pidAlive, false); assert.equal(l.dead, true); assert.ok(l.hbAgeMin > 30)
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
  const { res: r2 } = await scan({ configPath: CONFIG, only: 'normal', nowMs: NOW, network: false, devstatus: true })
  assert.ok(!isUnknown(r2.projects[0].devStatus), `dev-status 가 실제로 돌아야 증명됨: ${r2.projects[0].devStatus?.why}`)
  assert.equal(fingerprint(ROOT), b2)
})

test('명령줄 — AUTO_* 를 미리 넣은 새 프로세스에서도 결과 같음 · 표준 출력은 JSON 한 줄', () => {
  const env = { ...process.env, AUTO_BATCH_STATE_DIR: join(ROOT, 'nowhere'), AUTO_RUNNER_DIR: join(ROOT, 'nowhere'), GIT_DIR: join(ROOT, 'nowhere') }
  const out = execFileSync(process.execPath, [join(HERE, 'orch-scan.mjs'), '--config', CONFIG, '--project', 'normal', '--no-network', '--no-devstatus'], { env, encoding: 'utf8', windowsHide: true })
  const lines = out.split('\n').filter(Boolean)
  assert.equal(lines.length, 1)
  const j = JSON.parse(lines[0])
  assert.equal(j.projects[0].pairOk, true); assert.equal(j.projects[0].watchdog.verdict, 'ok'); assert.equal(j.writes, 0)
  let code = 0; let bad = ''
  try { execFileSync(process.execPath, [join(HERE, 'orch-scan.mjs'), '--config', CONFIG, '--days', '0'], { encoding: 'utf8', windowsHide: true }) } catch (e) { code = e.status; bad = e.stdout }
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
    const { res: r2 } = await scan({ configPath: CONFIG, only: 'normal', nowMs: NOW, network: false, devstatus: false })
    assert.equal(r2.projects[0].watchdog.verdict, 'ok'); assert.equal(r2.projects[0].pairOk, true)
  } finally { delete process.env.AUTO_BATCH_STATE_DIR; delete process.env.AUTO_RUNNER_DIR }
})

test('설정 파일이 잘못되면 종료 코드 2 + JSON', async () => {
  const { res: r, code: c } = await scan({ configPath: join(ROOT, 'no-such.json'), network: false, devstatus: false })
  assert.equal(c, 2); assert.match(r.configError, /projects.json/)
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
  const good = { at: iso(NOW), rehearsal: false, validation: 'ok', keylessErrors: 0, batches: 0, picked: 0, excluded: [] }
  assert.deepEqual(validObservation(good), { ok: true })
  assert.equal(validObservation({ ...good, batches: null }).ok, false, 'batches null = 대기열 못 읽음 → 유효 아님')
  assert.equal(validObservation({ at: iso(NOW), rehearsal: false, validation: 'missing', keylessErrors: null }).ok, false)
  assert.equal(validObservation({ at: iso(NOW), validation: 'ok', keylessErrors: 0 }).ok, false, 'rehearsal 칸 없는 옛 기록은 못 씀')
  // 손상(판독 불가)과 N7 로 빼는 줄을 가른다 — excluded·picked 가 빠진 줄을 「제외 0건」으로 읽지 않는다(sol·astra high)
  const dmg = (o) => validObservation(o).damaged === true
  for (const bad of [{ ...good, excluded: undefined }, { ...good, excluded: null }, { ...good, excluded: 'x' }, { ...good, excluded: {} }, { ...good, excluded: [null] }, { ...good, excluded: [[]] }, { ...good, picked: undefined }, { ...good, picked: '0' }, { ...good, picked: -1 }, { ...good, picked: 1.5 },
    { ...good, at: 'x' }, { ...good, batches: null }, { ...good, keylessErrors: null }, { ...good, rehearsal: 'false' }, { ...good, rehearsal: undefined }, { ...good, validation: undefined }, { ...good, validation: true }, null, 7, 'x', []]) assert.equal(dmg(bad), true, JSON.stringify(bad))
  for (const skip of [{ ...good, rehearsal: true }, { rehearsal: true }, { ...good, validation: 'fail' }, { ...good, validation: 'missing', keylessErrors: null, batches: null }, { ...good, keylessErrors: 3 }]) { assert.equal(validObservation(skip).ok, false); assert.equal(dmg(skip), false, JSON.stringify(skip)) }
  const mm = parseMainMerge('2026-12-18 19:54 ✅ main 올림 a → b\n2026-12-19 ❌ 검사 실패\n2026-12-20 ❌ fetch 실패')
  assert.equal(mm.failsSinceSuccess, 2); assert.match(mm.lastSuccess, /✅/)
  const nhPath = join(PROJECTS['needs-human'].state, 'needs-human.json')
  assert.equal(readNeedsHumanLocal(nhPath, { now: NOW, project: 'other' }).status, 'read-error', '다른 프로젝트 항목 = 짝 어긋남')
})

test('lock 「없음」과 「조회 오류」 구분(sol high) — 조회에 실패한 lock 을 없는 것으로 치지 않음', () => {
  assert.deepEqual(readLiveness(PROJECTS.missing.state, NOW).lock, { present: false }, '파일이 없음(ENOENT) = 없음')
  const bad = readLiveness(`${PROJECTS.normal.state}\0x`, NOW).lock // 조회 자체가 실패하는 경로(ENOENT 가 아닌 오류)
  assert.ok(isUnknown(bad), JSON.stringify(bad)); assert.equal(bad.present, undefined); assert.match(bad.why, /runner\.lock 조회 실패/)
  assert.equal(readLiveness(PROJECTS.normal.state, NOW).lock.present, true)
})

test('경보 경로 마지막 수신(astra high) — 상태 칸이 정확히 received 인 줄만 · 글 속 낱말은 안 셈', () => {
  const dir = join(ROOT, 'alerts'); mkdirSync(dir, { recursive: true })
  const line = (o) => JSON.stringify(o)
  const write = (lines) => writeFileSync(join(dir, 'alerts.log'), lines.join('\n') + '\n')
  write([line({ at: iso(NOW - 5 * H), type: 'send', sendId: 'a', status: 'requested' }), line({ at: iso(NOW - 4 * H), type: 'send', sendId: 'a', status: 'unknown', note: 'not received yet' }),
    `${iso(NOW - 3 * H)} received id=x`, line({ at: iso(NOW - 2 * H), type: 'event', status: 'undeliverable', evidence: 'received' }), line({ at: iso(NOW - H), status: 'RECEIVED' }), line({ at: iso(NOW - H), status: ['received'] }), line('received')])
  assert.ok(isUnknown(readAlertPath(dir, [], NOW).lastReceived), '수신 확인이 한 건도 없으면 모름')
  write([line({ at: iso(NOW - 9 * H), confirmedAt: iso(NOW - 8 * H), type: 'send', sendId: 'b', status: 'received' }), line({ at: iso(NOW - 30 * H), type: 'send', sendId: 'c', status: 'received' }), line({ at: iso(NOW - H), type: 'send', sendId: 'd', status: 'requested', note: 'received' })])
  const r = readAlertPath(dir, [], NOW).lastReceived
  assert.equal(r.at, iso(NOW - 9 * H), '가장 늦게 보낸 수신 확인 — 뒤에 적힌 옛 수신 줄·미확인 줄에 끌려가지 않음'); assert.equal(r.ageMin, 540)
})
