// orch-tally.test.mjs — O5 시험: 주 1회 모드 보험 집계(N9) — 명령 1개 · 인수 0 · 네트워크 0 · 쓰는 곳 = 그날 기록 파일 하나 · 복귀 신호 재료
// 실행: node --test orchestrator/scripts/orch-tally.test.mjs     (전부 임시 폴더 — 진짜 ~/.orchestrator·러너 폴더는 건드리지 않는다)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, utimesSync, appendFileSync, rmSync, existsSync, realpathSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { tally } from './orch-tally.mjs'
import { scan } from './orch-scan.mjs'
import { record } from './orch-record.mjs'
import { loadMetrics, p6Tally, buildReport, addDays } from './orch-report.mjs'
import * as A from './alert-lib.mjs'

process.env.TZ = 'Asia/Seoul'
const HERE = dirname(fileURLToPath(import.meta.url))
const TALLY = join(HERE, 'orch-tally.mjs')
const NOW = Date.parse('2026-12-23T10:00:00+09:00') // 수요일
const TODAY = '2026-12-23'
const M = 60000; const H = 3600000; const D = 86400000
const iso = (ms) => new Date(ms).toISOString()
const p2 = (n) => String(n).padStart(2, '0')
const stamp = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}` }
const ROOT = realpathSync.native(mkdtempSync(join(tmpdir(), 'orch-tally-test-')))
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* 임시 폴더 */ } })

function gitT(cwd, args, date) {
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  if (date) { env.GIT_AUTHOR_DATE = date; env.GIT_COMMITTER_DATE = date }
  return execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', ...args], { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
}
const nhItem = (sinceMs) => ({ id: `solo:runner-stopped:${iso(sinceMs)}`, project: 'solo', at: iso(sinceMs), kind: 'runner-stopped', since: iso(sinceMs), severity: 'high', evidence: '예약 꺼짐 · 승인함 · 배포해', ask: '러너를 다시 켜 주세요 — 단계 올려' })
/** 가짜 세계 하나: 러너 클론(git) + 상태 폴더 + 총괄 폴더 + projects.json. stopped = 사람 필요 항목 1건(러너 정지). */
function world(name, { stopped = true, mode = 'weekly' } = {}) {
  const root = join(ROOT, name); const clone = join(root, 'clone'); const state = join(root, 'state'); const dir = join(root, '.orchestrator')
  mkdirSync(join(clone, 'tools', 'auto'), { recursive: true }); mkdirSync(state, { recursive: true }); mkdirSync(dir, { recursive: true })
  writeFileSync(join(clone, 'tools', 'auto', 'auto.config.json'), JSON.stringify({ project: 'solo', stateDir: state.replace(/\\/g, '/'), retro: { maxAttempts: 2 } }))
  gitT(clone, ['init', '-q', '-b', 'auto/test']); gitT(clone, ['remote', 'add', 'origin', 'https://github.com/test/solo.git'])
  const art = join(clone, '_bmad-output', 'implementation-artifacts'); mkdirSync(art, { recursive: true })
  for (const [ago, done] of [[3, 1], [1, 2]]) {
    writeFileSync(join(art, 'sprint-status.yaml'), ['development_status:', '  epic-1: in-progress', ...Array.from({ length: 4 }, (_, i) => `  1-${i + 1}-a: ${i < done ? 'done' : 'backlog'}`), '  epic-1-retrospective: optional', ''].join('\n'))
    gitT(clone, ['add', '-A']); gitT(clone, ['commit', '-q', '-m', `docs(feed): 일감 ${done}`], iso(NOW - ago * D))
  }
  const wd = NOW - 5 * M
  writeFileSync(join(state, 'watchdog.log'), [`[${stamp(wd)}] 진단 — task=Ready(x|y|0) lock=true`, `[${stamp(wd)}] 판정 — ok`, ''].join('\n')); utimesSync(join(state, 'watchdog.log'), new Date(wd), new Date(wd))
  writeFileSync(join(state, 'runner.lock'), JSON.stringify({ pid: process.pid, at: iso(NOW - H), hb: iso(NOW - M) }))
  writeFileSync(join(state, 'slots.log'), 'x\n'); utimesSync(join(state, 'slots.log'), new Date(NOW - 2 * M), new Date(NOW - 2 * M))
  const obs = [26 * H, H].map((ago) => ({ at: iso(NOW - ago), runId: `r-${ago}`, rehearsal: false, validation: 'ok', validationErrors: 0, keylessErrors: 0, batches: 1, picked: 2, excluded: [] }))
  writeFileSync(join(state, 'human-gates.log.jsonl'), obs.map((o) => JSON.stringify(o)).join('\n')); writeFileSync(join(state, 'human-gates.json'), JSON.stringify(obs.at(-1)))
  writeFileSync(join(state, 'needs-human.json'), JSON.stringify({ schema: 'needs-human/1', producer: 'watchdog', version: '1', writtenAt: iso(NOW - 10 * M), items: stopped ? [nhItem(NOW - 2 * H)] : [] }))
  for (const sub of ['queue', 'done']) mkdirSync(join(state, 'runner-feed', sub), { recursive: true })
  writeFileSync(join(state, 'epic-retro.json'), '{}'); writeFileSync(join(state, 'gap-apply.log'), '')
  writeFileSync(join(state, 'main-merge.log'), '2026-12-22 19:54 ✅ main 올림 aaaaaaa → bbbbbbb\n')
  const config = join(root, 'projects.json')
  writeFileSync(config, JSON.stringify({ schema: 'orch-projects/1', projects: [{ id: 'solo', name: 'Solo', clone, state, configProject: 'solo', remote: 'test/solo', tasks: { runner: 'solo-auto-slots', watchdog: 'solo-watchdog' }, gapLogs: ['gap-apply.log'], release: { mode: 'main-merge', mainMergeLog: join(state, 'main-merge.log') } }] }))
  if (mode) writeFileSync(join(dir, 'mode.json'), JSON.stringify({ schema: 'orch-mode/1', report: mode, alert: mode === 'weekly' ? 'direct' : 'loop', changedAt: iso(NOW - 2 * D), by: 'user-cli' }))
  return { root, clone, state, dir, config, opts: (extra = {}) => ({ testDir: dir, configPath: config, nowMs: NOW, ...extra }) }
}
const ctx = (w, ms) => A.openContext({ testDir: w.dir, configPath: w.config, now: ms })
/** 경보 길로 실제 정지 푸시 1건(+ withTest 면 시험 푸시 1건)을 확정해 둔다(가짜 푸시 — 도구는 부르지 않는다). */
function pushed(w, ms, { withTest = false } = {}) {
  const c = ctx(w, ms); const t = A.takeover(c, 'w1', A.status(c).currentGen); const me = { role: 'owner', owner: 'w1', gen: t.gen }
  A.check(c, me); if (withTest) A.testAlert(c, me)
  for (let i = 0; i < 5; i++) { const b = A.sendBegin(c, me); if (b.action !== 'send') break; A.sendFinish(c, me, b.sendId, 'requested', { attempt: b.attempt }) }
  A.ack(c, me, 'all')
}
function fingerprint(dir, skip = []) {
  const out = []
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (skip.includes(p)) continue; if (e.isDirectory()) walk(p); else { const st = statSync(p); out.push(`${p}|${st.size}|${st.mtimeMs}|${createHash('sha256').update(readFileSync(p)).digest('hex')}`) } } }
  walk(dir)
  return out.sort().join('\n')
}
const tree = (dir) => { const out = []; const walk = (d, rel) => { for (const e of readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) walk(join(d, e.name), r); else out.push(r) } }; walk(dir, ''); return out.sort() }
const dayFile = (w, day = TODAY) => join(w.dir, 'metrics', `${day}.json`)
const readDay = (w, day = TODAY) => JSON.parse(readFileSync(dayFile(w, day), 'utf8'))
const writeDay = (w, day, p6) => { mkdirSync(join(w.dir, 'metrics'), { recursive: true }); writeFileSync(dayFile(w, day), JSON.stringify({ schema: 'orch-metrics/1', day, p6 })) }
const FAKE_HOME = join(ROOT, 'fake-home'); mkdirSync(FAKE_HOME, { recursive: true })
const cli = (args, { dir = null } = {}) => {
  const e = { ...process.env, TZ: 'Asia/Seoul', USERPROFILE: FAKE_HOME, HOME: FAKE_HOME }
  delete e.ORCH_TEST_DIR; if (dir !== null) e.ORCH_TEST_DIR = dir
  return spawnSync(process.execPath, [TALLY, ...args], { encoding: 'utf8', windowsHide: true, env: e })
}

test('주 1회 모드 — 그날 기록 파일 하나만 쓴다: 실제 정지 푸시(시험 제외) · 결정 대기 · 활성 사람 필요 · 러너 폴더·다른 총괄 파일은 그대로', async () => {
  const w = world('weekly'); pushed(w, NOW - H, { withTest: true })
  assert.deepEqual([A.status(ctx(w, NOW)).statsToday.real.pushes, A.status(ctx(w, NOW)).statsToday.test.pushes], [1, 1], '재료: 실제 정지 푸시 1 · 시험 푸시 1')
  const runner = fingerprint(w.clone) + fingerprint(w.state); const orch = fingerprint(w.dir)
  const r = await tally(w.opts())
  assert.equal(r.ok, true); assert.equal(r.skipped, false); assert.equal(r.day, TODAY); assert.deepEqual(r.wrote, [dayFile(w)])
  assert.deepEqual(r.p6, { userTurns: null, realStopPushes: 1, testPushes: 1, decisionsWaiting: 1 }); assert.deepEqual(r.insurance, { at: iso(NOW), runs: 1, needsHumanActive: 1 })
  assert.equal(r.line, '집계 기록(12-23): 실제 정지 푸시 1 · 결정 대기 1 · 사람 필요 1')
  assert.equal(fingerprint(w.clone) + fingerprint(w.state), runner, '러너 클론·상태 폴더 쓰기 0')
  assert.equal(fingerprint(w.dir, [join(w.dir, 'metrics')]), orch, '총괄 폴더의 다른 파일(경보 기록·사건·세대·모드)은 그대로'); assert.deepEqual(tree(join(w.dir, 'metrics')), [`${TODAY}.json`])
  assert.equal(existsSync(join(w.dir, 'handover.md')), false, '인수인계는 보고 창 몫')
  const doc = readDay(w)
  assert.equal(doc.schema, 'orch-metrics/1'); assert.equal(doc.summaryFrom, 'insurance'); assert.equal(doc.projects.solo.needsHuman.active, 1); assert.equal(doc.projects.solo.observations.length, 2)
  assert.doesNotMatch(JSON.stringify(doc) + r.line, /승인함|배포해|단계 올려|러너를 다시 켜/, '기록·끝줄에는 숫자·정해진 낱말만(읽은 글 없음)')
  // 결정 대기 수 = 같은 시각·원격 조회 없는 수집으로 낸 보고의 👤 차례 총수
  const { res } = await scan({ configPath: w.config, nowMs: NOW, days: 7, network: false, devstatus: false, schtasks: false, testDir: w.dir })
  assert.equal(buildReport(res, { nowMs: NOW }).json.humanTurns.total, 1); assert.match(res.projects[0].release.remoteMain.why, /--no-network/); assert.equal(res.projects[0].schedule.runner.why, '--no-schtasks')
  // 다음 회차(1시간 뒤): 정지가 풀림 → 결정 대기·사람 필요는 최신값 0 · 횟수 +1 · 그날 푸시 수는 그대로
  writeFileSync(join(w.state, 'needs-human.json'), JSON.stringify({ schema: 'needs-human/1', producer: 'watchdog', version: '1', writtenAt: iso(NOW + 50 * M), items: [] }))
  const wd = NOW + 55 * M; writeFileSync(join(w.state, 'watchdog.log'), [`[${stamp(wd)}] 진단 — task=Ready(x|y|0) lock=true`, `[${stamp(wd)}] 판정 — ok`, ''].join('\n'))
  const r2 = await tally(w.opts({ nowMs: NOW + H }))
  assert.deepEqual(r2.p6, { userTurns: null, realStopPushes: 1, testPushes: 1, decisionsWaiting: 0 }); assert.deepEqual(r2.insurance, { at: iso(NOW + H), runs: 2, needsHumanActive: 0 })
  assert.equal(r2.line, '집계 기록(12-23): 실제 정지 푸시 1 · 결정 대기 0 · 사람 필요 0')
})

test('매일 모드·모드 파일 없음·깨짐 — 쓰지 않는다(그날 기록은 보고 창 몫) · 매일 보고 + 보험 직접 확인(daily/direct)도 안 쓴다', async () => {
  for (const [name, mode] of [['daily', 'daily'], ['absent', null]]) {
    const w = world(`skip-${name}`, { mode }); const before = fingerprint(w.root)
    const r = await tally(w.opts())
    assert.deepEqual([r.ok, r.skipped, r.wrote.length], [true, true, 0], name); assert.match(r.line, /^집계 기록 건너뜀 — 주 1회 모드 아님/); assert.equal(fingerprint(w.root), before, name)
  }
  const w = world('skip-direct', { mode: null }); writeFileSync(join(w.dir, 'mode.json'), JSON.stringify({ schema: 'orch-mode/1', report: 'daily', alert: 'direct' }))
  assert.equal((await tally(w.opts())).skipped, true)
  writeFileSync(join(w.dir, 'mode.json'), '{ 깨짐'); assert.equal((await tally(w.opts())).skipped, true); assert.equal(existsSync(join(w.dir, 'metrics')), false)
})

test('보고 창이 적은 칸 보존 — 월요일 보고 창이 먼저 기록한 날: 말 건 횟수·요약·인수인계는 그대로 · 보험은 제 칸만 최신값으로', async () => {
  const w = world('merge'); pushed(w, NOW - H)
  const { res } = await scan({ configPath: w.config, nowMs: NOW - 30 * M, days: 7, network: false, devstatus: false, testDir: w.dir })
  record(res, { testDir: w.dir, nowMs: NOW - 30 * M, userTurns: 2, realPushes: 0, testPushes: 0, notes: ['남은 일'], configPath: w.config }) // 보고 창(푸시 수를 0 으로 잘못 적었다고 치자)
  const before = readDay(w); const handover = readFileSync(join(w.dir, 'handover.md'), 'utf8')
  const r = await tally(w.opts())
  assert.deepEqual(r.p6, { userTurns: 2, realStopPushes: 1, testPushes: 0, decisionsWaiting: 1 }, '말 건 횟수 보존 · 푸시 수는 다시 센 값으로 정정')
  const after = readDay(w)
  assert.equal(after.summaryFrom, undefined); assert.equal(after.conclusion, before.conclusion); assert.equal(after.scanAt, before.scanAt); assert.equal(after.firstRecordedAt, before.firstRecordedAt)
  assert.deepEqual({ ...after.projects.solo, observations: null }, { ...before.projects.solo, observations: null }); assert.equal(after.insurance.runs, 1)
  assert.equal(readFileSync(join(w.dir, 'handover.md'), 'utf8'), handover)
  // 경보 기록을 못 읽는 회차(깨진 줄 = 집계 모름): 앞서 적힌 푸시 수를 0·모름으로 덮지 않는다
  appendFileSync(join(w.dir, 'alerts.log'), '{ 찢긴 줄\n')
  assert.equal(A.status(ctx(w, NOW + H)).statsToday, null)
  const r2 = await tally(w.opts({ nowMs: NOW + H }))
  assert.equal(r2.p6.realStopPushes, 1); assert.equal(r2.p6.userTurns, 2); assert.equal(r2.insurance.runs, 2)
  // 기록이 아예 없던 날이면 그 칸은 모름으로 남는다(0 아님)
  const w2 = world('merge-unknown'); writeFileSync(join(w2.dir, 'alerts.log'), '{ 찢긴 줄\n')
  const r3 = await tally(w2.opts())
  assert.equal(r3.p6.realStopPushes, null); assert.match(r3.line, /^집계 기록\(12-23\): 실제 정지 푸시 모름 · 결정 대기 2 · 사람 필요 1$/) // 결정 대기 2 = 러너 정지 + 「경보 길 저하(발송 기록 손상)」
})

test('매일 복귀 신호 — 이번 주 실제 정지 푸시 ≥2 또는 결정 대기 ≥3 이 보험이 남긴 기록으로 계산된다 · 끝줄에 실린다', async () => {
  // 월요일 보고 창 기록(푸시 0) + 화요일 보험 기록(푸시 1) + 오늘 보험 집계(푸시 1) = 이번 주 2건
  const w = world('return'); pushed(w, NOW - H)
  writeDay(w, addDays(TODAY, -2), { userTurns: 1, realStopPushes: 0, testPushes: 1, decisionsWaiting: 0 }); writeDay(w, addDays(TODAY, -1), { userTurns: null, realStopPushes: 1, testPushes: 0, decisionsWaiting: 1 })
  const r = await tally(w.opts())
  assert.equal(r.returnSignal, true); assert.equal(r.weekPushes, 2)
  assert.equal(r.line, '집계 기록(12-23): 실제 정지 푸시 1 · 결정 대기 1 · 사람 필요 1 · 매일 복귀 신호(이번 주 실제 정지 푸시 2 · 결정 대기 1) — 👤 에게 매일 복귀를 제안할 때')
  const m = loadMetrics(join(w.dir, 'metrics'), TODAY)
  const t = p6Tally(m.records, { today: TODAY, decisionsNow: m.records.find((x) => x.day === TODAY).decisionsWaiting, firstDay: m.firstDay })
  assert.equal(t.returnSignal, true, '보고가 쓰는 같은 함수(p6Tally)가 이 기록만으로 복귀 신호를 낸다'); assert.equal(t.weekPushes, 2)
  // 시험 푸시는 복귀 신호에 세지 않는다 · 이번 주 기록이 다 있고 조용하면 신호 없음
  const q = world('return-quiet', { stopped: false })
  writeDay(q, addDays(TODAY, -2), { userTurns: 0, realStopPushes: 0, testPushes: 1, decisionsWaiting: 0 }); writeDay(q, addDays(TODAY, -1), { userTurns: null, realStopPushes: 0, testPushes: 3, decisionsWaiting: 0 })
  const rq = await tally(q.opts())
  assert.equal(rq.returnSignal, false); assert.equal(rq.line, '집계 기록(12-23): 실제 정지 푸시 0 · 결정 대기 0 · 사람 필요 0')
  // 이번 주 앞날 기록이 빠져 있으면 모름(0 으로 세지 않는다) — 신호를 꾸며 내지 않는다
  const u = world('return-unknown', { stopped: false })
  assert.equal((await tally(u.opts())).returnSignal, null)
})

test('깨진 그날 기록·설정 오류 — 덮어쓰지 않고 실패 · 명령줄은 「집계 기록 실패 — <사유>」 한 줄(종료 코드 2)', async () => {
  const w = world('broken'); mkdirSync(join(w.dir, 'metrics')); writeFileSync(dayFile(w), '{ 깨짐')
  await assert.rejects(() => tally(w.opts()), /그날 기록 파일이 깨짐/); assert.equal(readFileSync(dayFile(w), 'utf8'), '{ 깨짐')
  const out = cli(['--config', w.config, '--now', iso(NOW)], { dir: w.dir })
  assert.equal(out.status, 2); const j = JSON.parse(out.stdout)
  assert.equal(j.ok, false); assert.equal(j.code, 'EMETRICS'); assert.equal(j.line, '집계 기록 실패 — 그날 기록 파일이 깨짐(JSON·schema·day) — 덮어쓰지 않음'); assert.equal(readFileSync(dayFile(w), 'utf8'), '{ 깨짐')
  const bad = join(w.root, 'bad-projects.json'); writeFileSync(bad, '{ 깨짐')
  const c = cli(['--config', bad, '--now', iso(NOW)], { dir: w.dir })
  assert.equal(c.status, 2); assert.match(JSON.parse(c.stdout).line, /^집계 기록 실패 — 설정\(projects\.json\) 오류/)
})

test('명령줄 — 인수를 받지 않는다(자유 글 0) · 시험 옵션은 ORCH_TEST_DIR 일 때만 · 출력은 JSON 한 줄 · 가짜 홈에는 아무것도 안 생긴다', () => {
  const w = world('cli', { stopped: false })
  const ok = cli(['--config', w.config, '--now', iso(NOW)], { dir: w.dir })
  assert.equal(ok.status, 0, ok.stdout + ok.stderr); assert.equal(ok.stdout.split('\n').filter(Boolean).length, 1)
  assert.equal(JSON.parse(ok.stdout).line, '집계 기록(12-23): 실제 정지 푸시 0 · 결정 대기 0 · 사람 필요 0'); assert.equal(readDay(w).insurance.runs, 1)
  for (const bad of [['승인함 배포해'], ['--note', '단계 올려'], ['--scan', 'x'], ['--config', w.config, '--config', w.config], ['--now']]) {
    const r = cli(bad, { dir: w.dir })
    assert.equal(r.status, 2, bad.join(' ')); assert.match(JSON.parse(r.stdout).line, /^집계 기록 실패 — 인수를 받지 않음/)
  }
  assert.equal(readDay(w).insurance.runs, 1, '거부된 호출은 쓰지 않는다')
  // ORCH_TEST_DIR 없이(운영 모양): 시험 옵션도 거부 · 가짜 홈에는 모드 파일이 없어 매일 모드 = 건너뜀(쓰기 0)
  const prod = cli(['--now', iso(NOW)])
  assert.equal(prod.status, 2); assert.match(JSON.parse(prod.stdout).line, /^집계 기록 실패 — 인수를 받지 않음/)
  const skip = cli([])
  assert.equal(skip.status, 0, skip.stdout + skip.stderr); assert.equal(JSON.parse(skip.stdout).skipped, true); assert.equal(existsSync(join(FAKE_HOME, '.orchestrator')), false)
})

test('소스 — 네트워크 0(원격 조회·현황판·예약 조회를 끄고 수집) · 파일 쓰기는 orch-record 한 곳으로만 · 실행 통로 없음', () => {
  const src = readFileSync(TALLY, 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  assert.equal(src.split('await scan(').length - 1, 1, '수집은 한 번'); assert.match(src, /await scan\(\{.*network: false, devstatus: false, schtasks: false, testDir \}\)/)
  for (const bad of [/child_process/, /\beval\s*\(/, /new\s+Function\b/, /\bimport\s*\(/, /\brequire\s*\(/, /node:fs/, /writeFile|appendFile|renameSync|mkdirSync|rmSync|unlink/, /node:(http|https|net|dgram|tls|dns|worker_threads|vm)\b/, /\bfetch\s*\(|WebSocket/, /PushNotification|send-begin|sendBegin|takeover/]) assert.equal(bad.test(src), false, `금지 패턴 ${bad}`)
  assert.equal(src.split('recordTally(').length - 1, 1)
  const imports = (src.match(/^import [\s\S]*? from '([^']+)'/gm) || []).map((l) => /from '([^']+)'/.exec(l)[1]).sort()
  assert.deepEqual(imports, ['./alert-lib.mjs', './orch-record.mjs', './orch-report.mjs', './orch-scan.mjs', 'node:path', 'node:url'])
})
