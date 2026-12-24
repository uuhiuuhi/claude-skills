// 시험용 — 실제 run-night.mjs 를 임시 저장소에서 띄운다. 엔진은 넘겨받은 스텁, 알림은 파일에 적는 가짜, HOME·TEMP·상태 폴더는 전부 임시(진짜 예약작업·전역 상태 무접촉).
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ENGINE = join(dirname(fileURLToPath(import.meta.url)), '..')
const FETCH_STUB = `
import { appendFileSync } from 'node:fs'
globalThis.fetch = async (url, init) => { appendFileSync(process.env.E2E_STATE + '/notify.log', JSON.parse(init.body).text + '\\n---\\n'); return new Response('') }
`
const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '')
const roots = []
export const cleanRoots = () => { for (const r of roots) { try { rmSync(r, { recursive: true, force: true }) } catch { /* 잠긴 파일은 OS 가 정리 */ } } }
const git = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr) }

/** stories = { 키: 스토리 md } · queue = 수동 큐(없으면 편성기가 편성) · engine = 다른 판의 엔진 폴더(없으면 지금 엔진) */
export function stubRunner({ engineStub, stories, config = {}, queue = null, engine = ENGINE }) {
  const T = mkdtempSync(join(tmpdir(), 'stub-runner-')); roots.push(T)
  const home = join(T, 'home'), state = join(T, 'state'), tmp = join(T, 'tmp'), proj = join(T, 'proj'), auto = join(proj, 'tools', 'auto')
  const art = join(proj, '_bmad-output', 'implementation-artifacts'), planning = join(proj, '_bmad-output', 'planning-artifacts')
  for (const d of [home, state, tmp, auto, art, planning, join(proj, '.claude'), join(proj, 'node_modules')]) mkdirSync(d, { recursive: true })
  for (const f of readdirSync(engine).filter((n) => n.endsWith('.mjs') && !n.endsWith('.test.mjs'))) cpSync(join(engine, f), join(auto, f))
  cpSync(join(engine, 'runtime'), join(auto, 'runtime'), { recursive: true })
  writeFileSync(join(auto, 'runtime', 'auto-story-pipeline.mjs'), engineStub)
  writeFileSync(join(auto, 'auto.config.json'), JSON.stringify({ project: 'fx', epicOrder: [2], stateDir: state, qa: 'node -e 0', mockupGate: { marker: '' }, usageProbe: false, ...config }))
  if (queue) writeFileSync(join(auto, 'night-queue.json'), JSON.stringify(queue))
  writeFileSync(join(art, 'sprint-status.yaml'), `development_status:\n${Object.keys(stories).map((k) => `  ${k}: ready-for-dev\n`).join('')}`)
  for (const [k, md] of Object.entries(stories)) writeFileSync(join(art, `${k}.md`), md)
  writeFileSync(join(planning, 'epics.md'), '')
  writeFileSync(join(proj, 'package.json'), '{"name":"fx","type":"module","scripts":{"qa":"node -e 0"}}')
  writeFileSync(join(proj, '.gitignore'), 'node_modules\n')
  writeFileSync(join(proj, '.claude', 'pipeline-settings.json'), '{"permissions":{"deny":["Bash(git commit:*)","Bash(git push:*)"]}}')
  git(proj, 'init', '-q'); git(proj, 'config', 'user.name', 'fx'); git(proj, 'config', 'user.email', 'fx@test'); git(proj, 'config', 'core.autocrlf', 'false')
  git(proj, 'add', '-A'); git(proj, 'commit', '-qm', 'init')
  writeFileSync(join(state, 'telegram-token.txt'), 'stub-token'); writeFileSync(join(state, 'telegram-chat.json'), '{"chat_id":1}')
  const preload = join(T, 'fetch-stub.mjs'); writeFileSync(preload, FETCH_STUB)
  const command = (opt = {}, args = ['--auto-plan']) => {
    const env = { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, HOME: home, USERPROFILE: home, AUTO_BATCH_STATE_DIR: state, E2E_STATE: state, E2E_OPT: JSON.stringify(opt),
      CLAUDE_BIN: process.execPath, CODEX_BIN: process.execPath, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` }
    delete env.NODE_TEST_CONTEXT; delete env.AUTO_STORY_RUNTIME; delete env.PIPELINE_SETTINGS_PATH
    return { argv: [join(auto, 'run-night.mjs'), '--queue', join(auto, 'night-queue.json'), ...args], env }
  }
  /** opt = 엔진 스텁이 E2E_OPT 로 받는 것 */
  const run = (opt, args) => {
    const c = command(opt, args)
    const r = spawnSync(process.execPath, c.argv, { cwd: proj, encoding: 'utf8', timeout: 240_000, env: c.env })
    const st = JSON.parse(read(join(state, 'auto-plan-state.json')) || '{}')
    return {
      out: r.stdout, tail: `${r.stdout.slice(-3500)}\n${r.stderr.slice(-1500)}`, status: r.status,
      calls: read(join(state, 'calls.log')).split('\n').filter(Boolean),
      heads: (s) => (s.match(/^==== (?!야간 배치 종료).* ====$/gm) ?? []).length,
      plans: read(join(state, 'human-gates.log.jsonl')).split('\n').filter(Boolean).length, // 편성 1회 = 1줄
      planned: Object.values(st.days ?? {}).flatMap((d) => d.planned).sort(), windows: Object.values(st.windows ?? {}),
      notices: read(join(state, 'notify.log')), locked: existsSync(join(state, 'runner.lock')),
      report: read(join(art, 'auto-pipeline-logs', 'night-last-run.md')),
    }
  }
  /** 진짜 러너처럼 뒤에서 돌리고 출력은 slots.log 로 — 끝나면 done 이 종료 번호로 풀린다. */
  const start = (opt, args) => {
    const c = command(opt, args), fd = openSync(join(state, 'slots.log'), 'a')
    const child = spawn(process.execPath, c.argv, { cwd: proj, stdio: ['ignore', fd, fd], env: c.env, windowsHide: true })
    closeSync(fd)
    return { child, done: new Promise((res) => child.on('close', res)) }
  }
  return { state, run, start, proj, tmp }
}
