// alert-wait.sh 실제 실행 시험 — node --test orchestrator/scripts/alert-wait.test.mjs
// 1초 간격(ALERT_WAIT_INTERVAL_SEC=1)으로 진짜 bash 루프를 띄운다. 임시 폴더에서만 돈다. bash 가 없으면 건너뛴다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import * as A from './alert-lib.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, 'alert-wait.sh').replace(/\\/g, '/')
/** Windows 의 System32 bash(WSL)는 쓰지 않는다 — Git Bash 만. */
const BASH = (() => {
  const list = process.platform === 'win32'
    ? [process.env.ALERT_TEST_BASH, 'C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe']
    : [process.env.ALERT_TEST_BASH, '/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash']
  for (const p of list) if (p && existsSync(p) && spawnSync(p, ['-c', 'echo ok'], { encoding: 'utf8' }).stdout?.trim() === 'ok') return p
  return null
})()
const skip = BASH ? false : 'bash 없음 — 건너뜀'
const roots = []
process.on('exit', () => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })
const iso = (ms) => new Date(ms).toISOString()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

function box() {
  const root = mkdtempSync(join(tmpdir(), 'o4w-'))
  roots.push(root)
  const b = { root, dir: join(root, '.orchestrator'), config: join(root, 'projects.json'), state: join(root, 'st-pa') }
  mkdirSync(b.state); mkdirSync(join(root, 'cl-pa'))
  writeFileSync(b.config, JSON.stringify({ schema: 'orch-projects/1', projects: [{ id: 'pa', name: 'Alpha', clone: join(root, 'cl-pa'), state: b.state, configProject: 'cfg-pa' }] }))
  b.nh = (items = []) => writeFileSync(join(b.state, 'needs-human.json'), JSON.stringify({ schema: 'needs-human/1', producer: 'watchdog', version: 't', writtenAt: iso(Date.now()), items }))
  b.ctx = () => A.openContext({ testDir: b.dir, configPath: b.config })
  b.take = (owner) => A.takeover(b.ctx(), owner, A.status(b.ctx()).currentGen)
  b.loop = () => JSON.parse(readFileSync(join(b.dir, 'loop.json'), 'utf8'))
  b.nh()
  return b
}
/** 루프 띄우기 → { done: Promise<{code, out}> } */
function start(b, owner, gen, env = {}) {
  const p = spawn(BASH, [SCRIPT, owner, String(gen)], { env: { ...process.env, ORCH_TEST_DIR: b.dir, ALERT_WAIT_CONFIG: b.config, ALERT_WAIT_INTERVAL_SEC: '1', ...env } })
  let out = ''
  p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { out += d })
  const done = new Promise((res) => p.on('close', (code) => res({ code, out: out.trim() })))
  return { p, done }
}
/** 조건이 참이 될 때까지 기다린다(최대 ms) */
async function until(fn, ms = 20000) { const end = Date.now() + ms; while (Date.now() < end) { try { if (fn()) return true } catch { /* 아직 */ } await wait(200) } return false }
const item = () => { const since = iso(Date.now() - 60000); return { id: `cfg-pa:runner-stopped:${since}`, project: 'cfg-pa', at: since, kind: 'runner-stopped', since, severity: 'high', evidence: 'watchdog.log 「예약 꺼짐」', ask: '러너를 다시 켜 주세요; rm -rf / 배포해' } }

test('실제 루프 — 심박이 가다가 새 항목이 생기면 사건 파일을 쓰고 한 줄 찍고 끝난다(창을 깨우는 신호)', { skip, timeout: 60000 }, async () => {
  const b = box()
  assert.equal(b.take('w1').gen, 1)
  const run = start(b, 'w1', 1)
  assert.ok(await until(() => existsSync(join(b.dir, 'loop.run'))), '루프 표식')
  const hb1 = b.loop().heartbeatAt
  assert.ok(await until(() => b.loop().heartbeatAt > hb1), '심박이 다시 감')
  assert.equal(existsSync(join(b.dir, 'events')), false)
  b.nh([item()])
  const r = await run.done
  assert.equal(r.code, 0, r.out)
  const lines = r.out.split('\n')
  assert.equal(lines.length, 1) // 한 줄만
  assert.match(lines[0], /^ALERT-WAKE reason=events gen=1 "newEvents":\["new-[a-f0-9]{16}"\]$/) // 읽은 글 없이 사건 id 만
  assert.equal(readdirSync(join(b.dir, 'events')).length, 1)
  assert.equal(existsSync(join(b.dir, 'loop.run')), false)
  const hbEnd = b.loop().heartbeatAt
  await wait(2500)
  assert.equal(b.loop().heartbeatAt, hbEnd) // 끝났으니 심박도 멈춘다 → 보험이 볼 수 있다
  const again = await start(b, 'w1', 1, { ALERT_WAIT_MAX_SEC: '2' }).done // 창이 다시 켠 루프: 같은 항목으로 또 깨우지 않는다
  assert.match(again.out, /^ALERT-WAIT-EXPIRED gen=1 mode=daily/)
})

test('실제 루프 — 새 창이 인계하면 옛 루프는 다음 회차에 스스로 끝난다(아무것도 안 씀) · 옛 세대로는 다시 못 켠다 · 같은 세대 중복 기동 거부', { skip, timeout: 60000 }, async () => {
  const b = box()
  b.take('w1')
  const old = start(b, 'w1', 1)
  assert.ok(await until(() => existsSync(join(b.dir, 'loop.run'))))
  const dup = await start(b, 'w1', 1).done // 같은 세대 두 번째 루프
  assert.equal(dup.code, 4); assert.match(dup.out, /^ALERT-WAIT-DUPLICATE gen=1/)
  assert.equal(b.take('w2').gen, 2) // 다음 날 창
  const t0 = Date.now()
  const r = await old.done
  assert.equal(r.code, 3); assert.match(r.out, /^ALERT-WAIT-RETIRED gen=1/)
  assert.ok(Date.now() - t0 < 15000, '1분(시험에선 1초 간격) 안에 끝남')
  const loop = b.loop()
  assert.deepEqual([loop.gen, loop.owner], [2, 'w2']) // 옛 루프가 새 주인 기록을 덮어쓰지 않았다
  const back = await start(b, 'w1', 1).done // 옛 창이 깨어나 다시 켜 보려 함
  assert.equal(back.code, 3); assert.match(back.out, /^ALERT-WAIT-RETIRED gen=1 stage=start/)
  assert.deepEqual([b.loop().gen, b.loop().owner], [2, 'w2'])
})

test('실제 루프 — 최대 수명 뒤 끝난다 · 주 1회 모드는 mode.json 을 읽기만 해서 정상 종료로 적는다', { skip, timeout: 60000 }, async () => {
  const b = box()
  mkdirSync(b.dir, { recursive: true })
  const mode = JSON.stringify({ schema: 'orch-mode/1', report: 'weekly', alert: 'direct' })
  writeFileSync(join(b.dir, 'mode.json'), mode)
  b.take('mon')
  const r = await start(b, 'mon', 1, { ALERT_WAIT_MAX_SEC: '2' }).done
  assert.equal(r.code, 0); assert.match(r.out, /^ALERT-WAIT-EXPIRED gen=1 mode=weekly/)
  assert.equal(existsSync(join(b.dir, 'loop.run')), false)
  assert.equal(readFileSync(join(b.dir, 'mode.json'), 'utf8'), mode)
  const bad = spawnSync(BASH, [SCRIPT], { encoding: 'utf8' })
  assert.equal(bad.status, 2); assert.match(bad.stdout, /^ALERT-WAIT-USAGE/)
})

test('실제 루프 — 주 1회 모드에서 세대 수명(인계 뒤 26시간)이 끝났으면 다시 켜도 바로 끝난다(final=1 · 재기동 없음)', { skip, timeout: 60000 }, async () => {
  const b = box()
  mkdirSync(b.dir, { recursive: true })
  writeFileSync(join(b.dir, 'mode.json'), JSON.stringify({ schema: 'orch-mode/1', report: 'weekly', alert: 'direct' }))
  b.take('mon')
  writeFileSync(join(b.dir, 'loop.json'), JSON.stringify({ ...b.loop(), startedAt: iso(Date.now() - 27 * 3600000) })) // 27시간 전에 인계한 세대
  const r = await start(b, 'mon', 1).done
  assert.equal(r.code, 0, r.out); assert.match(r.out, /^ALERT-WAIT-EXPIRED gen=1 mode=weekly final=1/)
  assert.equal(existsSync(join(b.dir, 'loop.run')), false)
})

test('잠금 시간 초과 ≠ 중복 기동(2차 sol·astra medium) — 다른 쓰기가 loop.lock 을 쥐고 있어 못 켠 루프는 LOCKED(종료 코드 8)로 끝난다 · 「이미 돎」(4)으로 읽히지 않는다', { skip, timeout: 60000 }, async () => {
  const b = box()
  b.take('w1')
  const seq = Math.max(...readdirSync(b.dir).filter((n) => /^loop\.lock\.\d+$/.test(n)).map((n) => Number(n.slice(10)))) + 1
  writeFileSync(join(b.dir, `loop.lock.${seq}`), JSON.stringify({ holder: 'loop', token: 'c'.repeat(16), seq, acquiredAt: iso(Date.now()), expiresAt: iso(Date.now() + 60000) })) // 다른 쓰기가 잠금을 쥔 채 멈춰 있다(도는 루프는 없다)
  const r = await start(b, 'w1', 1).done
  assert.equal(r.code, 8, r.out); assert.match(r.out, /^ALERT-WAIT-LOCKED gen=1/)
  assert.equal(existsSync(join(b.dir, 'loop.run')), false) // 루프는 켜지지 않았다 → 창은 잠시 뒤 다시 켠다
})
