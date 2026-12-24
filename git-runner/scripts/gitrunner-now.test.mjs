// gitrunner-now.sh 시험 — 임시 폴더로만(실제 깃러너 폴더를 보지 않는다) · node --test git-runner/scripts/gitrunner-now.test.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SH = join(dirname(fileURLToPath(import.meta.url)), 'gitrunner-now.sh').replace(/\\/g, '/')
const GIT_BASH = 'C:/Program Files/Git/bin/bash.exe'
const BASH = existsSync(GIT_BASH) ? GIT_BASH : 'bash'
const ID = '20261224-1332-e26-2-confirm'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function setup(t) {
  const G = mkdtempSync(join(tmpdir(), 'watch-gr-'))
  t.after(() => rmSync(G, { recursive: true, force: true }))
  for (const d of ['queue', 'running', 'held', 'done', 'logs', 'precheck']) mkdirSync(join(G, d))
  const put = (p, v = {}) => writeFileSync(join(G, p), typeof v === 'string' ? v : JSON.stringify(v))
  return { G, put }
}
function watch(G, key, env = {}) {
  const p = spawn(BASH, [SH, key], { env: { ...process.env, GITRUNNER_DIR: G, WATCH_POLL_SEC: '0.2', WATCH_MAX_MIN: '0.5', WATCH_STALL_MIN: '40', ...env } })
  let out = ''; p.stdout.on('data', (b) => { out += b }); p.stderr.on('data', (b) => { out += b })
  return new Promise((res) => p.on('close', (code) => res({ code, out, key: /^KEY=(.*)$/m.exec(out)?.[1] })))
}
const stamp = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' ') }

test('쉼 — 대기열이 비었거나 미리 검사를 통과하고 배포 시간을 기다린다', async (t) => {
  const { G, put } = setup(t)
  let r = await watch(G, '')
  assert.equal(r.code, 0)
  assert.match(r.out, /대기 · - · 요청없음 · 대기열 0 · 멈춤함 0 · 제목 \[대기\/A\/-\/깃러너\] 요청없음/)
  put('queue/a.json', { commit: 'c1', summary: '비밀값-찍히면-안됨' }); put('precheck/a.ok', 'main1 c1 tree1\n')
  r = await watch(G, '')
  assert.match(r.out, /미리검사마침 · 대기열 1/)
  assert.doesNotMatch(r.out, /비밀값/)
  put('precheck/a.ok', 'main1 c0 tree1\n') // 커밋을 바꿔 다시 넣은 요청 = 옛 통과 기록을 믿지 않는다
  assert.match((await watch(G, '')).out, /처리차례기다림/)
})

test('처리 중 — 일지로 읽는 단계 · 단계 기록 파일은 열지 않음 · 옮긴 요청의 시작 시각 · 남은 파일은 작업 아님 · 끝나면 키가 바뀐다', async (t) => {
  const { G, put } = setup(t)
  put(`queue/${ID}.json`); utimesSync(join(G, `queue/${ID}.json`), new Date(0), new Date(0))
  await sleep(1500)
  renameSync(join(G, `queue/${ID}.json`), join(G, `running/${ID}.json`))
  assert.match((await watch(G, '')).out, /대기 · .*⚠ running\/ 에 남은 것 1/) // lock/ 도 phase 도 없음
  mkdirSync(join(G, 'lock'))
  // 앞 회차 같은 id 의 줄은 이번 단계로 세지 않는다
  const before = `2026-01-01 00:00:00 [깃러너] 요청 ${ID} 시작 (x)\n2026-01-01 00:01:00 [깃러너] 합치기 ff · main a → b\n`
  put('logs/gitrunner-20261224.log', before)
  let r = await watch(G, '', { WATCH_STALL_MIN: '0.5' })
  assert.match(r.out, /배포 처리 중\(0분째\)/); assert.doesNotMatch(r.out, /🔴/)
  put('logs/gitrunner-20261224.log', `${before}${stamp()} [깃러너] 요청 ${ID} 시작 (x)\n${stamp()} [깃러너] 합치기 ff · main a → b\n`)
  r = await watch(G, '')
  assert.match(r.out, /제목 \[작업\/A\/-\/깃러너\] 26\.2배포·검사/)
  put(`queue/${ID}.json`) // 요청서가 대기열에도 있음 = 미리 검사
  assert.match((await watch(G, '')).out, /미리검사 처리 중 — 검사 단계.* · 대기열 0/)
  rmSync(join(G, `queue/${ID}.json`)); rmSync(join(G, 'lock'), { recursive: true })
  mkdirSync(join(G, `running/${ID}.phase.json`)) // 새 판 — 이름만 보면 된다(폴더라 열어 읽으면 실패한다)
  const log = (s) => appendFileSync(join(G, 'logs/gitrunner-20261224.log'), `${stamp()} [깃러너] ${s}\n`)
  for (const [line, want] of [['검사 GREEN — 타입', 'main반영'], ['main = abc123456(실측)', '배포'], ['배포 dd3bed95 · 번들 x', '마무리']]) {
    log(line); r = await watch(G, ''); assert.match(r.out, new RegExp(`제목 \\[작업/A/-/깃러너\\] 26\\.2배포·${want}\n`))
  }
  put(`done/${ID}.json`) // 앞 회차가 남긴 결과 — 아직 처리 중이면 「끝남」이라고 하지 않는다
  const stale = await watch(G, r.key.replace('마무리', '배포'))
  assert.match(stale.out, /마무리/); assert.doesNotMatch(stale.out, /✅/)
  rmSync(join(G, `done/${ID}.json`))
  const w = watch(G, r.key); await sleep(1500)
  rmSync(join(G, `running/${ID}.phase.json`), { recursive: true }); renameSync(join(G, `running/${ID}.json`), join(G, `done/${ID}.json`))
  assert.match((await w).out, /대기 · .*✅ 끝남/)
})

test('새 held 가 생기면 끝나고, held 에서 빠진 것만으로는 끝나지 않는다', async (t) => {
  const { G, put } = setup(t)
  put('held/old.json'); put('held/old.result.json')
  const { key } = await watch(G, '')
  const w = watch(G, key); await sleep(1500); put('held/new.json')
  const r = await w
  assert.match(r.out, /멈춤함 2 .*⏸ 새 멈춤 new/); assert.doesNotMatch(r.out, /경과/)
  rmSync(join(G, 'held/old.json'))
  assert.match((await watch(G, r.key, { WATCH_MAX_MIN: '0.02' })).out, /변화 없음/)
})

test('시한이 지나면 변화 없음을 찍고 끝난다', async (t) => {
  const { G } = setup(t)
  const { key } = await watch(G, '')
  const r = await watch(G, key, { WATCH_MAX_MIN: '0.02' })
  assert.equal(r.code, 0); assert.match(r.out, /0\.02분 경과 · 변화 없음 — 다시 띄움/); assert.equal(r.key, key)
})

test('같은 요청을 시한 넘게 처리 중이면 🔴 찍고 끝난다 · 폴더에 아무것도 쓰지 않는다', async (t) => {
  const { G, put } = setup(t)
  mkdirSync(join(G, 'lock')); put(`running/${ID}.json`)
  const files = () => readdirSync(G, { recursive: true }).sort().join()
  const was = files(), { key } = await watch(G, '')
  const r = await watch(G, key, { WATCH_STALL_MIN: '0.05' })
  assert.equal(r.code, 0); assert.match(r.out, /🔴 .*멈춘 것으로 본다 — 사람 확인 필요/); assert.equal(files(), was)
})
