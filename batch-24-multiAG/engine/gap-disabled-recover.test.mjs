// 2026-12-19 재현 시험 — 12-18 실사고 2건(Baroos 약 24시간 · BarosBid 약 23시간 정지):
// gap-apply 가 예약을 끄고 경계를 기다리던 중 강제 종료(대화 창·PC 종료 · trap 미실행) → 예약이 꺼진 채 남고 감시자는 「ok」.
// 완료 조건: 「예약 끈 채 gap-apply 강제 종료 → 다음 감시자 주기에 예약 복구 또는 경보」.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { disabledTaskAction } from './runner-rules.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const GAP = join(HERE, '..', 'ops', 'gap-apply.sh').replace(/\\/g, '/')
const posix = (p) => p.replace(/\\/g, '/')

describe('disabledTaskAction — 예약 꺼짐 판정', () => {
  const m = (phase, orig = 'True') => ({ winpid: 4242, orig, phase })
  it('켜져 있으면 · 사람 정지 표식 · 주인 생존 · 잠금 주인 생존이면 아무것도 안 한다', () => {
    assert.equal(disabledTaskAction({ taskState: 'Ready' }).action, 'none')
    assert.equal(disabledTaskAction({ taskState: 'Disabled', humanPause: true, disabledForMin: 999 }).action, 'none')
    assert.equal(disabledTaskAction({ taskState: 'Disabled', marker: m('waiting'), ownerAlive: true, disabledForMin: 999 }).action, 'none')
    assert.equal(disabledTaskAction({ taskState: 'Disabled', gapLockAlive: true, disabledForMin: 999 }).action, 'none')
    assert.equal(disabledTaskAction({ taskState: 'Disabled', marker: m('hold'), disabledForMin: 999 }).action, 'none')
  })
  it('경계 대기 중 죽은 gap-apply(원래 켜짐) → 바로 되살린다', () => {
    assert.equal(disabledTaskAction({ taskState: 'Disabled', marker: m('waiting'), disabledForMin: 0 }).action, 'restore')
    // 예약을 되살리다 죽은 것(restoring)도 같다 — 원래 꺼져 있었으면 여전히 되살리지 않는다
    assert.equal(disabledTaskAction({ taskState: 'Disabled', marker: { ...m('waiting'), restoring: true }, disabledForMin: 0 }).action, 'restore')
    assert.equal(disabledTaskAction({ taskState: 'Disabled', marker: { ...m('waiting', 'False'), restoring: true }, disabledForMin: 60 }).action, 'alert')
  })
  it('적용 중·사람 확인 필요·원래 꺼짐·표식 없음 → 60분 뒤 경보(되살리지 않음)', () => {
    for (const marker of [m('applying'), m('human'), m('waiting', 'False'), null]) {
      assert.equal(disabledTaskAction({ taskState: 'Disabled', marker, disabledForMin: 59 }).action, 'none')
      assert.equal(disabledTaskAction({ taskState: 'Disabled', marker, disabledForMin: 60 }).action, 'alert')
    }
  })
})

describe('gap-apply 강제 종료 재현(가짜 예약 스케줄러)', { skip: spawnSync('bash', ['-c', 'true']).status !== 0 && 'bash 없음' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'gap-kill-'))
  const runner = join(root, 'runner'), state = join(root, 'state'), stub = join(root, 'stub')
  for (const d of [join(runner, 'tools', 'auto'), state, stub]) mkdirSync(d, { recursive: true })
  writeFileSync(join(runner, 'tools', 'auto', 'auto.config.json'), JSON.stringify({ project: 't', stateDir: posix(state), watchdog: { runnerTask: 't-task' } }))
  const taskFile = posix(join(root, 'task-enabled'))
  writeFileSync(taskFile, 'True\n')
  writeFileSync(join(state, 'runner.lock'), '{"pid":1}') // 러너가 도는 중 → gap-apply 는 경계를 기다린다
  // 가짜 powershell — 예약 Enabled 값은 파일 하나 · Get-Process 는 MSYS 의 winpid 목록으로 답한다
  const ps = join(stub, 'powershell')
  writeFileSync(ps, [
    '#!/usr/bin/env bash',
    'c="${*: -1}"',
    `f='${taskFile}'`,
    'case "$c" in',
    '  *Disable-ScheduledTask*) echo False > "$f" ;;',
    '  *Enable-ScheduledTask*) echo True > "$f" ;;',
    '  *Settings.Enabled*) cat "$f" ;;',
    '  *Get-Process*) id=$(echo "$c" | sed -n "s/.*-Id \\([0-9]*\\).*/\\1/p"); if grep -qx "$id" /proc/[0-9]*/winpid 2>/dev/null; then echo 1; else echo 0; fi ;;',
    'esac',
  ].join('\n') + '\n')
  chmodSync(ps, 0o755)
  const env = { ...process.env, AUTO_RUNNER_DIR: posix(runner), AUTO_BATCH_STATE_DIR: posix(state), STUB: posix(stub) }
  const run = (args) => spawn('bash', ['-c', `PATH="$(cygpath -u "$STUB"):$PATH" exec bash "${GAP}" --go --foreground --hold ${args}`], { env, windowsHide: true, stdio: 'ignore' }) // 강제 종료된 본체의 고아 자식이 출력 관을 쥐어 시험 프로세스가 안 끝나지 않게
  const mark = join(state, 'gap-apply.disabled.json')
  const safe = (f) => { try { return f() } catch { return false } }
  const waitFor = async (cond, ms = 30000) => { const t = Date.now(); while (!safe(cond)) { if (Date.now() - t > ms) throw new Error('시간 초과'); await new Promise((r) => setTimeout(r, 200)) } }

  it('끈 뒤 표식(waiting · 원래 True)을 남기고, 강제 종료되면 예약은 꺼진 채 · 감시자 판정은 restore', async () => {
    const c = run('')
    await waitFor(() => existsSync(mark) && readFileSync(taskFile, 'utf8').trim() === 'False')
    const mk = JSON.parse(readFileSync(mark, 'utf8'))
    assert.equal(mk.phase, 'waiting'); assert.equal(mk.orig, 'True')
    // 표식의 winpid(= gap-apply 본체 · Windows 의 exec 는 새 프로세스라 c.pid 와 다르다)를 TerminateProcess — trap 이 돌지 않는다(대화 창·PC 종료와 같은 꼴)
    process.kill(Number(mk.winpid), 'SIGKILL')
    c.kill('SIGKILL')
    await new Promise((r) => (c.exitCode !== null || c.signalCode !== null) ? r() : c.once('exit', r))
    await new Promise((r) => setTimeout(r, 500))
    assert.equal(readFileSync(taskFile, 'utf8').trim(), 'False', '강제 종료라 되돌리지 못한 상태가 재현돼야 한다')
    let ownerAlive; try { process.kill(Number(mk.winpid), 0); ownerAlive = true } catch (e) { ownerAlive = e?.code !== 'ESRCH' }
    assert.equal(ownerAlive, false)
    const d = disabledTaskAction({ taskState: 'Disabled', marker: JSON.parse(readFileSync(mark, 'utf8')), ownerAlive, gapLockAlive: false })
    assert.equal(d.action, 'restore', d.reason)
  })

  it('다음 gap-apply 는 죽은 잠금을 정리하고 원래 상태 True 를 이어받는다(종전: 「원래 꺼져 있었다 — 끈 채로 둔다」)', async () => {
    writeFileSync(join(state, 'gap-apply.cancel'), '') // 대기 루프 첫 바퀴에서 취소 → trap 이 원래 상태로 되돌린다
    const c = run('')
    // gap-apply 는 시작 때 cancel 파일을 지우므로, 끈 것이 확인되면 다시 만든다
    await waitFor(() => readFileSync(join(state, 'gap-apply.log'), 'utf8').includes('이어받는다'))
    await waitFor(() => readFileSync(join(state, 'gap-apply.log'), 'utf8').includes('예약 끔(확인)'))
    writeFileSync(join(state, 'gap-apply.cancel'), '')
    const code = await new Promise((r) => c.once('exit', r))
    assert.equal(code, 0)
    const log = readFileSync(join(state, 'gap-apply.log'), 'utf8')
    assert.match(log, /주인이 죽은 유지보수 잠금 정리/)
    assert.match(log, /원래 상태 True 를 이어받는다/)
    assert.equal(readFileSync(taskFile, 'utf8').trim(), 'True', '예약이 다시 켜져야 한다')
    assert.equal(existsSync(mark), false, '정상 종료면 표식을 지운다')
  })
})
