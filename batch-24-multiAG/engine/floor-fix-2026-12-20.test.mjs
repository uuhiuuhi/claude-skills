// 2026-12-20 무정지 바닥 수리 재현 시험(fable 평가 「부족 5/10」 ④ 1~4번).
//   ① gap-apply 가 예약을 다시 켜지 못하면 표식을 지우지 않는다 · 표식 쓰기 실패면 진행하지 않는다
//   ② 감시자는 「켜짐」을 명시적으로(Enabled=True · Ready/Running) 확인한 뒤에만 표식을 지운다 · 발송 실패는 재알림 제한을 걸지 않는다
//   ③ 「사람 필요」 표시 파일(needs-human.json) 형식 — 총괄 관리자 읽기 계약(머리 + items[] · 매 회차 심박 · 지우지 않음)
//   ④ 엔진 반영 확인(지문 전수 비교 · 감시자 회차 줄)
//   ⑤ 분리 실행 — 부른 셸 트리를 강제 종료해도 gap-apply 본체가 산다(실제 작업 스케줄러 · GAP_DETACH_LIVE=1 일 때만)
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { needsHumanFile, taskRestored } from './runner-rules.mjs'
import { compareEngine, engineFileList, watchdogRanSince } from '../ops/engine-sync-check.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SKILL = join(HERE, '..')
const GAP = join(SKILL, 'ops', 'gap-apply.sh').replace(/\\/g, '/')
const posix = (p) => p.replace(/\\/g, '/')
const safe = (f) => { try { return f() } catch { return false } }
const waitFor = async (cond, ms = 30000) => { const t = Date.now(); while (!safe(cond)) { if (Date.now() - t > ms) throw new Error('시간 초과'); await new Promise((r) => setTimeout(r, 200)) } }
const HAS_BASH = spawnSync('bash', ['-c', 'true']).status === 0

describe('taskRestored — 되살린 뒤 켜짐 확인', () => {
  it('Enabled=True 이고 Ready/Running 일 때만 ok', () => {
    assert.equal(taskRestored('Ready|True\r\n').ok, true)
    assert.equal(taskRestored('Running|True').ok, true)
  })
  it('조회 실패(빈 값)·꺼짐·실행 중이지만 꺼짐은 ok 아님(종전 `!== Disabled` 는 빈 값을 켜짐으로 봤다)', () => {
    for (const out of ['', undefined, null, 'Disabled|False', 'Running|False', 'Queued|True', 'Ready']) assert.equal(taskRestored(out).ok, false, String(out))
  })
})

describe('needsHumanFile — 사람 필요 표시 파일(총괄 관리자 읽기 계약 O1)', () => {
  const base = { reason: '예약이 75분째 꺼져 있고 살아 있는 주체가 없음(끈 주체 표식 없음)', project: 'baroone', task: 'baroone-nonstop' }
  it('항목이 없어도 머리(schema·producer·version·writtenAt)를 쓴다 = 감시자 심박', () => {
    const f = needsHumanFile({ ...base, action: 'none', now: new Date('2026-12-20T02:00:00Z') })
    assert.deepEqual(Object.keys(f), ['schema', 'producer', 'version', 'writtenAt', 'items'])
    assert.equal(f.schema, 'needs-human/1'); assert.equal(f.producer, 'watchdog'); assert.equal(f.writtenAt, '2026-12-20T02:00:00.000Z')
    assert.deepEqual(f.items, [])
    assert.deepEqual(needsHumanFile({ ...base, action: 'restore' }).items, [], '되살리기 성공은 항목 없음')
  })
  it('경보 판정이면 항목 하나 — 계약 필드 · 같은 고장은 같은 id(since 고정)', () => {
    const a = needsHumanFile({ ...base, action: 'alert', since: '2026-12-20T01:00:00.000Z', now: new Date('2026-12-20T02:00:00Z') })
    const b = needsHumanFile({ ...base, action: 'alert', since: '2026-12-20T01:00:00.000Z', now: new Date('2026-12-20T02:30:00Z') })
    const it0 = a.items[0]
    assert.deepEqual(Object.keys(it0).sort(), ['ask', 'at', 'evidence', 'id', 'kind', 'project', 'severity', 'since'].sort())
    assert.equal(it0.kind, 'runner-stopped'); assert.equal(it0.severity, 'high'); assert.equal(it0.since, '2026-12-20T01:00:00.000Z')
    assert.equal(it0.id, b.items[0].id); assert.notEqual(it0.at, b.items[0].at)
    assert.match(it0.ask, /baroone 러너가 멈췄고 스스로 다시 켜지 못합니다/); assert.match(it0.ask, /Enable-ScheduledTask baroone-nonstop/)
    assert.match(it0.evidence, /watchdog\.log/)
  })
  it('시한 넘긴 살아 있는 gap-apply 면 예약부터 켜라고 하지 않고 그 프로세스 정리를 먼저 안내한다', () => {
    const f = needsHumanFile({ action: 'none', restoreFailed: true, reason: 'r', project: 'P', task: 'T', since: '2026-12-20T00:00:00.000Z', stalledOwner: 4242 })
    assert.equal(f.items.length, 1); assert.match(f.items[0].ask, /taskkill \/PID 4242 \/T \/F/); assert.ok(f.items[0].ask.indexOf('taskkill') < f.items[0].ask.indexOf('Enable-ScheduledTask'))
  })
  it('되살리기 실패도 항목 · since 없으면 지금', () => {
    const f = needsHumanFile({ ...base, action: 'restore', restoreFailed: true, now: new Date('2026-12-20T03:00:00Z') })
    assert.match(f.items[0].ask, /예약 되살리기 실패/); assert.equal(f.items[0].since, '2026-12-20T03:00:00.000Z')
  })
})

describe('watchdog.mjs — 수리 회귀 방지(소스 대조)', () => {
  const src = readFileSync(join(HERE, 'watchdog.mjs'), 'utf8')
  it('켜짐 확인은 taskRestored 로 — 종전 `!== Disabled` 판정이 남아 있지 않다', () => {
    assert.ok(!/\.State`\)\.stdout\?\.trim\(\) !== 'Disabled'/.test(src))
    assert.match(src, /taskRestored\(ps\(/)
  })
  it('재알림 제한(disabledAlertAt)은 발송 성공(notify 가 true)일 때만 기록', () => {
    const sets = src.split('\n').filter((l) => /wd\.disabledAlertAt = /.test(l))
    assert.equal(sets.length, 1); assert.match(sets[0], /if \(notify\(/)
  })
  it('예약 꺼짐 점검 줄은 매 회차 찍는다(반영 확인의 근거)', () => {
    assert.match(src, /log\(`예약 꺼짐 점검\(\$\{NEEDS_HUMAN_VERSION\}\) — \$\{d\.action\}/)
  })
  it('needs-human.json 을 매 회차 쓰고(심박) 지우지 않는다', () => {
    assert.match(src, /needs-human\.json/); assert.match(src, /needsHumanFile\(/); assert.ok(!/rmSync\(NH/.test(src))
  })
})

describe('engine-sync-check — 반영 확인', () => {
  const runner = mkdtempSync(join(tmpdir(), 'eng-sync-'))
  const dst = join(runner, 'tools', 'auto'); mkdirSync(dst, { recursive: true })
  for (const [f, src] of engineFileList(SKILL)) { mkdirSync(dirname(join(dst, f)), { recursive: true }); cpSync(src, join(dst, f)) }
  it('목록에 감시자 두 파일이 들어 있고, 같은 사본은 전부 같음', () => {
    const list = engineFileList(SKILL).map(([f]) => f)
    for (const f of ['watchdog.mjs', 'runner-rules.mjs', 'runtime/quality-gates.mjs', 'adapters/vitest-quality.mjs', 'fixtures/strict-quality-fixture.mjs']) assert.ok(list.includes(f), f)
    const r = compareEngine(SKILL, runner); assert.equal(r.diff.length + r.missing.length, 0)
  })
  it('줄바꿈만 다른 사본(CRLF 체크아웃)은 같다고 본다', () => {
    const p = join(dst, 'runner-rules.mjs'); writeFileSync(p, readFileSync(p, 'utf8').replace(/\r?\n/g, '\r\n'))
    assert.equal(compareEngine(SKILL, runner).diff.length, 0)
  })
  it('옛 감시자(12-19 사고)·빠진 파일을 잡는다', () => {
    writeFileSync(join(dst, 'watchdog.mjs'), '// 옛 판\n')
    const r = compareEngine(SKILL, runner); assert.deepEqual(r.diff, ['watchdog.mjs'])
    const res = spawnSync(process.execPath, [join(SKILL, 'ops', 'engine-sync-check.mjs'), '--runner', runner, '--files-only'], { encoding: 'utf8' })
    assert.equal(res.status, 1); assert.match(res.stdout, /🔴 다름: watchdog\.mjs/)
  })
  it('감시자 일지: 기준 시각 뒤 판 표시가 붙은 「예약 꺼짐 점검(판)」 줄이 있어야 반영으로 본다', () => {
    const log = '[2026-12-20 09:00:00] 진단 — x\n[2026-12-20 09:00:01] 예약 꺼짐 점검(2026-12-20) — none · 예약 켜짐\n'
    const V = '2026-12-20'
    assert.ok(watchdogRanSince(log, new Date('2026-12-20T08:59:00').getTime(), V))
    assert.equal(watchdogRanSince(log, new Date('2026-12-20T09:30:00').getTime(), V), null)
    assert.equal(watchdogRanSince('[2026-12-20 09:00:00] 판정 — ok\n', 0, V), null)
    assert.equal(watchdogRanSince('[2026-12-20 09:00:01] 예약 꺼짐 점검 — alert · 옛 감시자\n', 0, V), null, '판 표시 없는 옛 감시자 줄은 인정하지 않는다')
    assert.equal(watchdogRanSince('[2026-12-20 09:00:01] 예약 꺼짐 점검(2026-12-19) — none · 예약 켜짐\n', 0, V), null, '다른 판은 인정하지 않는다')
    assert.equal(watchdogRanSince('[2026-12-20 09:00:01] 예약 꺼짐 점검(2026-12-20) — 판정 보류 · 예약 상태를 읽지 못함\n', 0, V), null, '판정 보류 줄은 인정하지 않는다')
  })
})

/** 가짜 예약 스케줄러(powershell 대역) — 예약 Enabled 값은 파일 하나 · <root>/fail-enable 이 있으면 켜기가 듣지 않는다. */
function stubRunner(tag) {
  const root = mkdtempSync(join(tmpdir(), `${tag}-`))
  const runner = join(root, 'runner'), state = join(root, 'state'), stub = join(root, 'stub')
  for (const d of [join(runner, 'tools', 'auto'), state, stub]) mkdirSync(d, { recursive: true })
  writeFileSync(join(runner, 'tools', 'auto', 'auto.config.json'), JSON.stringify({ project: 't', stateDir: posix(state), watchdog: { runnerTask: 't-task' } }))
  const taskFile = posix(join(root, 'task-enabled')); writeFileSync(taskFile, 'True\n')
  writeFileSync(join(state, 'runner.lock'), '{"pid":1}')
  const ps = join(stub, 'powershell')
  writeFileSync(ps, [
    '#!/usr/bin/env bash', 'c="${*: -1}"', `f='${taskFile}'`, `ff='${posix(join(root, 'fail-enable'))}'`, `echo "$c" >> '${posix(join(root, 'calls'))}'`,
    'case "$c" in',
    '  *Disable-ScheduledTask*) echo False > "$f" ;;',
    '  *Enable-ScheduledTask*) [ -f "$ff" ] || echo True > "$f" ;;',
    '  *Settings.Enabled*) cat "$f" ;;',
    // 분리 실행 대역: 등록·시작 요청을 받으면 요청별 실행 스크립트를 뒤에서 직접 돌린다(작업 스케줄러 흉내)
    `  *Register-ScheduledTask*) n=$(echo "$c" | sed -n 's/.*\\(gap-apply-detached-[0-9-]*\\.sh\\).*/\\1/p'); ( bash '${posix(state)}'/"$n" > /dev/null 2>&1 & ); echo REGISTERED ;;`,
    '  *Get-Process*) id=$(echo "$c" | sed -n "s/.*-Id \\([0-9]*\\).*/\\1/p"); if grep -qx "$id" /proc/[0-9]*/winpid 2>/dev/null; then echo 1; else echo 0; fi ;;',
    'esac',
  ].join('\n') + '\n')
  chmodSync(ps, 0o755)
  const env = { ...process.env, AUTO_RUNNER_DIR: posix(runner), AUTO_BATCH_STATE_DIR: posix(state), STUB: posix(stub) }
  const run = (extra = '--foreground') => spawn('bash', ['-c', `PATH="$(cygpath -u "$STUB"):$PATH" exec bash "${GAP}" --go ${extra} --hold`], { env, windowsHide: true, stdio: 'ignore' })
  return { root, state, taskFile, run, calls: () => { try { return readFileSync(join(root, 'calls'), 'utf8') } catch { return '' } }, mark: join(state, 'gap-apply.disabled.json'), log: join(state, 'gap-apply.log') }
}

describe('gap-apply 복구 순서·표식 검증(가짜 스케줄러)', { skip: !HAS_BASH && 'bash 없음' }, () => {
  it('다시 켜기가 3회 실패하면 표식(waiting)을 지우지 않는다 → 감시자가 이어서 되살릴 수 있다(종전: 먼저 지워 「표식 없는 꺼짐」)', { timeout: 90000 }, async () => {
    const t = stubRunner('gap-enable-fail')
    writeFileSync(join(t.root, 'fail-enable'), '')
    const c = t.run()
    await waitFor(() => readFileSync(t.log, 'utf8').includes('예약 끔(확인)'))
    assert.ok(!('restoring' in JSON.parse(readFileSync(t.mark, 'utf8'))), '경계를 기다리는 표식에는 복구 칸이 없다')
    writeFileSync(join(t.state, 'gap-apply.cancel'), '')
    const code = await new Promise((r) => c.once('exit', r))
    assert.equal(code, 3, '재개를 확인하지 못하면 종료 코드 3')
    assert.match(readFileSync(t.log, 'utf8'), /다시 켜지 못함\(3회\) — 표식\(waiting\)을 남겨 둔다/)
    assert.equal(readFileSync(t.taskFile, 'utf8').trim(), 'False')
    const mk = JSON.parse(readFileSync(t.mark, 'utf8'))
    assert.equal(mk.phase, 'waiting'); assert.equal(mk.orig, 'True')
    assert.equal(mk.restoring, true, '복구 중 표식 — 새 러너가 틈을 내주지 않는다(gapApplyWaiting)')
  })
  it('켜기 성공이면 그때 표식을 지운다', { timeout: 60000 }, async () => {
    const t = stubRunner('gap-enable-ok')
    const c = t.run()
    await waitFor(() => readFileSync(t.log, 'utf8').includes('예약 끔(확인)'))
    writeFileSync(join(t.state, 'gap-apply.cancel'), '')
    assert.equal(await new Promise((r) => c.once('exit', r)), 0)
    assert.equal(readFileSync(t.taskFile, 'utf8').trim(), 'True'); assert.equal(existsSync(t.mark), false)
  })
  it('끔 표식을 쓰지 못하면 대기로 넘어가지 않고 예약을 되돌린다(종전: 반환값 미확인)', { timeout: 60000 }, async () => {
    const t = stubRunner('gap-mark-fail')
    mkdirSync(t.mark + '.tmp') // 임시 파일 자리를 폴더로 막아 표식 쓰기를 실패시킨다
    const code = await new Promise((r) => t.run().once('exit', r))
    assert.equal(code, 2)
    const log = readFileSync(t.log, 'utf8')
    assert.match(log, /끔 표식을 쓰지 못함/); assert.ok(!log.includes('라운드 경계 또는 lock 부재 대기'))
    assert.equal(readFileSync(t.taskFile, 'utf8').trim(), 'True')
    assert.ok(!t.calls().includes('Disable-ScheduledTask'), '표식을 못 쓰면 예약을 끄지도 않는다(표식 먼저 → 끄기)')
  })
  it('표식은 끄기 전에 쓴다 — 끄는 순간 이미 waiting 표식이 있다', { timeout: 60000 }, async () => {
    const t = stubRunner('gap-mark-first')
    // 끄기 명령이 들어올 때 표식이 있었는지를 가짜 스케줄러가 기록하게 한다
    const ps = join(t.root, 'stub', 'powershell')
    writeFileSync(ps, readFileSync(ps, 'utf8').replace('  *Disable-ScheduledTask*) echo False > "$f" ;;', `  *Disable-ScheduledTask*) [ -f '${posix(t.mark)}' ] && echo mark-before-disable >> '${posix(join(t.root, 'calls'))}'; echo False > "$f" ;;`))
    const c = t.run()
    await waitFor(() => readFileSync(t.log, 'utf8').includes('예약 끔(확인)'))
    writeFileSync(join(t.state, 'gap-apply.cancel'), '')
    assert.equal(await new Promise((r) => c.once('exit', r)), 0)
    assert.match(t.calls(), /mark-before-disable/)
  })
  it('분리 실행 본체의 종료 코드가 끝 줄에 그대로 남는다(종전: date 가 $? 를 덮어 늘 exit=0)', { timeout: 120000 }, async () => {
    const t = stubRunner('gap-detach-rc')
    writeFileSync(join(t.root, 'fail-enable'), '') // 켜기 실패 → 본체는 종료 코드 3
    const code = await new Promise((r) => t.run('').once('exit', r))
    assert.equal(code, 0, '띄우는 쪽은 본체 시작을 확인하면 0')
    await waitFor(() => readFileSync(t.log, 'utf8').includes('예약 끔(확인)'), 60000)
    writeFileSync(join(t.state, 'gap-apply.cancel'), '')
    await waitFor(() => /분리 실행 본체 끝 req=\S+ exit=/.test(readFileSync(t.log, 'utf8')), 90000)
    assert.match(readFileSync(t.log, 'utf8'), /분리 실행 본체 끝 req=\S+ exit=3/)
  })
  it('대기 중 유지보수 잠금을 잃으면(다른 쪽이 회수) 예약·표식·남의 잠금을 건드리지 않는다', { timeout: 60000 }, async () => {
    const t = stubRunner('gap-lock-lost')
    const c = t.run()
    await waitFor(() => readFileSync(t.log, 'utf8').includes('예약 끔(확인)'))
    const lk = join(t.state, 'gap-apply.lock')
    writeFileSync(lk, '99999 남의 잠금\n')
    writeFileSync(join(t.state, 'gap-apply.cancel'), '')
    assert.equal(await new Promise((r) => c.once('exit', r)), 3)
    assert.match(readFileSync(t.log, 'utf8'), /유지보수 잠금을 잃음/)
    assert.equal(readFileSync(t.taskFile, 'utf8').trim(), 'False', '예약을 켜지 않는다(이제 잠금 주인 몫)')
    assert.equal(JSON.parse(readFileSync(t.mark, 'utf8')).phase, 'waiting', '표식을 지우지 않는다')
    assert.equal(readFileSync(lk, 'utf8').trim(), '99999 남의 잠금', '남의 잠금을 지우지 않는다')
  })
  it('막 만들어져 빈 유지보수 잠금은 산 것으로 본다 — 회수하지 않고 물러난다', { timeout: 60000 }, async () => {
    const t = stubRunner('gap-lock-empty')
    const lk = join(t.state, 'gap-apply.lock'); writeFileSync(lk, '')
    assert.equal(await new Promise((r) => t.run().once('exit', r)), 2)
    assert.ok(existsSync(lk)); assert.ok(!t.calls().includes('Disable-ScheduledTask'))
  })
  it('잠금 규칙(소스 대조) — 10분 심박 기준 · 회수 표식 나이 삭제 없음 · 자기 잠금만 해제 · 신호 보호는 핀 재기록까지', () => {
    const g = readFileSync(GAP, 'utf8').replace(/\r\n/g, '\n'), w = readFileSync(join(HERE, 'watchdog.mjs'), 'utf8')
    assert.match(g, /find "\$MLOCK" -mmin \+10/); assert.match(g, /st=\$MYSTART"/); assert.match(g, /''\|none\) echo "자기 프로세스 시작 시각을 읽지 못함/); assert.match(g, /"start":"%s"/); assert.ok(!/-mmin \+2 /.test(g))
    assert.match(g, /SAFE=0; say "🔴 핀 재기록 실패 — 재개하지 않는다/)
    assert.ok(!/^\s*rm -f "\$MLOCK"/m.test(g), '잠금 해제는 drop_mlock(자기 잠금일 때만)으로만')
    assert.ok(g.indexOf('trap - TERM INT HUP') > g.indexOf('핀 재기록 →'), '신호 보호 해제는 핀 재기록 뒤')
    assert.ok(!/120000/.test(w), '감시자도 회수 표식을 나이로 지우지 않는다')
    assert.match(w, /LOCK_FRESH_MS = 10 \* 60000/); assert.match(w, /startAlive\(pid, st\)/); assert.match(w, /m\.start \? startAlive/); assert.match(w, /ENOENT' \? '' : null/); assert.match(w, /disabledForMin >= 180 && ownerUnknown\(\)/); assert.match(w, /ownerAlive && marker\?\.start && !beforeDeadline\(marker\.deadline\)/)
  })
  it('pid 가 살아 있어도 시작 시각(st=)이 다르면 남(재사용된 pid) — 죽은 잠금으로 회수하고 진행한다 · st= 없는 옛 줄은 pid 생존이면 물러난다', { timeout: 180000 }, async () => {
    const wpf = join(mkdtempSync(join(tmpdir(), 'gap-live-pid-')), 'winpid')
    // 끝의 true = bash 가 마지막 명령을 exec 로 바꿔 winpid 가 바뀌지 않게 · 파이프 없이(stdio ignore + unref) — 시험이 sleep 에 붙잡히지 않게
    const live = spawn('bash', ['-c', `cat /proc/$$/winpid > '${posix(wpf)}'; sleep 300; true`], { windowsHide: true, stdio: 'ignore' }); live.unref()
    let wp = ''
    try {
      await waitFor(() => (wp = readFileSync(wpf, 'utf8').trim()).length > 0)
      const t = stubRunner('gap-lock-reuse'), lk = join(t.state, 'gap-apply.lock')
      writeFileSync(lk, `${wp} 2026-01-01 00:00:00\n`) // 옛 판 줄 — 주인 pid 생존 → 산 것
      const c0 = t.run(); const k0 = setTimeout(() => { writeFileSync(join(t.state, 'gap-apply.cancel'), '') }, 60000)
      assert.equal(await new Promise((r) => c0.once('exit', r)), 2); clearTimeout(k0)
      assert.ok(!t.calls().includes('Disable-ScheduledTask'))
      writeFileSync(lk, `${wp} 2026-01-01 00:00:00 st=다른프로세스\n`) // 같은 pid · 다른 시작 시각 → 재사용된 pid
      const c = t.run()
      await waitFor(() => readFileSync(t.log, 'utf8').includes('예약 끔(확인)'))
      assert.match(readFileSync(t.log, 'utf8'), /주인이 죽은 유지보수 잠금 정리/)
      writeFileSync(join(t.state, 'gap-apply.cancel'), '')
      assert.equal(await new Promise((r) => c.once('exit', r)), 0)
    } finally { if (wp) spawnSync('taskkill', ['/PID', wp, '/T', '/F']) } // sleep 자식까지 정리
  })
  it('분리 실행 요청이 띄우는 중이면 두 번째 요청은 아무것도 하지 않는다', { timeout: 60000 }, async () => {
    const t = stubRunner('gap-launch-busy')
    writeFileSync(join(t.state, 'gap-apply.launch'), '1 지금')
    const code = await new Promise((r) => t.run('').once('exit', r))
    assert.equal(code, 2)
    assert.ok(!t.calls().includes('Register-ScheduledTask'))
    assert.equal(readFileSync(t.taskFile, 'utf8').trim(), 'True')
  })
})

// ⑤ 실제 작업 스케줄러로 증명한다 — 시험용 이름의 예약 작업 2개(가짜 러너 예약 · 분리 실행 본체)를 만들고 끝나면 지운다.
const LIVE = process.env.GAP_DETACH_LIVE === '1' && process.platform === 'win32' && HAS_BASH
describe('gap-apply 분리 실행 — 부른 셸 트리를 죽여도 본체가 산다(실제 스케줄러)', { skip: !LIVE && 'GAP_DETACH_LIVE=1 일 때만(실제 예약 작업을 만들고 지운다)' }, () => {
  const ps = (cmd) => spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8' })
  const id = `claude-skills-gaptest-${process.pid}`
  const TASK = `${id}-runner`, DTASK = `${TASK}-gap-apply`
  it('창 셸(부모) 트리 강제 종료 뒤에도 본체 생존 · 표식 waiting · 취소하면 예약을 원래대로 켜고 표식을 지운다', { timeout: 1500000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'gap-detach-'))
    const runner = join(root, 'runner'), state = join(root, 'state')
    mkdirSync(join(runner, 'tools', 'auto'), { recursive: true }); mkdirSync(state)
    writeFileSync(join(runner, 'tools', 'auto', 'auto.config.json'), JSON.stringify({ project: id, stateDir: posix(state), watchdog: { runnerTask: TASK } }))
    // 러너가 도는 중인 것처럼 — 살아 있는 pid 의 lock(본체는 경계를 기다린다)
    writeFileSync(join(state, 'runner.lock'), JSON.stringify({ pid: process.pid }))
    assert.equal(ps(`Register-ScheduledTask -TaskName '${TASK}' -Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument '/c exit 0') -Force | Out-Null; (Get-ScheduledTask -TaskName '${TASK}').Settings.Enabled`).stdout.trim(), 'True')
    try {
      // 대화 창 셸 대역: gap-apply 를 띄운 뒤 그 자리에 계속 살아 있는 셸
      const env = { ...process.env, AUTO_RUNNER_DIR: posix(runner), AUTO_BATCH_STATE_DIR: posix(state), AUTO_RUNNER_TASK: TASK }
      const shell = spawn('bash', ['-c', `bash "${GAP}" --go --hold > "${posix(join(root, 'launch.out'))}" 2>&1; sleep 600`], { env, windowsHide: true, stdio: 'ignore' })
      const mark = join(state, 'gap-apply.disabled.json')
      await waitFor(() => readFileSync(join(state, 'gap-apply.log'), 'utf8').includes('예약 끔(확인)') && JSON.parse(readFileSync(mark, 'utf8')).phase === 'waiting', 600000) // 바쁜 PC 에선 예약 작업 안 PowerShell 호출이 한 번에 1분 넘게 걸린다(12-20 실측) · 표식은 끄기 전에 쓰인다 — 끈 것이 확인된 줄을 기다린다
      const body = Number(JSON.parse(readFileSync(mark, 'utf8')).winpid)
      assert.match(readFileSync(join(root, 'launch.out'), 'utf8'), /분리 실행 시작/)
      // 창 종료 = 셸 트리 통째 강제 종료
      spawnSync('taskkill', ['/T', '/F', '/PID', String(shell.pid)])
      await new Promise((r) => setTimeout(r, 5000))
      let alive; try { process.kill(body, 0); alive = true } catch (e) { alive = e?.code !== 'ESRCH' }
      assert.equal(alive, true, '분리 실행 본체는 부른 셸 트리와 같이 죽지 않아야 한다')
      assert.equal(ps(`(Get-ScheduledTask -TaskName '${TASK}').Settings.Enabled`).stdout.trim(), 'False')
      // 정리 경로도 확인 — 취소하면 본체가 예약을 원래(True)로 되돌리고 표식을 지운다
      writeFileSync(join(state, 'gap-apply.cancel'), '')
      await waitFor(() => readFileSync(join(state, 'gap-apply.log'), 'utf8').includes('분리 실행 본체 끝'), 600000)
      assert.equal(ps(`(Get-ScheduledTask -TaskName '${TASK}').Settings.Enabled`).stdout.trim(), 'True')
      assert.equal(existsSync(mark), false)
    } finally {
      ps(`Unregister-ScheduledTask -TaskName '${TASK}' -Confirm:$false -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName '${DTASK}' -Confirm:$false -ErrorAction SilentlyContinue`)
    }
  })
})
