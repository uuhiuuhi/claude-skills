// 2026-12-23 실사고 — 민감 파일을 되돌리지 못한 뒤 다음 슬롯이 `.env.local` 없이 조용히 시작할 수 있었다.
// 실제 run-night.mjs 를 띄워 「빠진 파일이 있으면 배치 0건 · 알림 · exit 3」을 본다. 엔진은 부른 횟수만 적는 스텁이다.
// 격리: 자식의 HOME·TEMP 는 시험 폴더(진짜 보관함·알림 설정 무접촉), fetch 는 파일에 적는 가짜(네트워크 0).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const git = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout }

// E2E_LOSE=1 이면 엔진이 민감 파일을 격리한 채 끝나고 보관함의 파일까지 사라진다(12-23 실사고 꼴) — 실작업 커밋도 남겨 다음 라운드를 연다.
const ENGINE_STUB = `
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
appendFileSync(join(process.env.E2E_STATE, 'engine-calls.log'), 'run\\n')
if (process.env.E2E_LOSE === '1') {
  const { hideSensitiveFiles } = await import('./providers/codex.mjs')
  rmSync(join(hideSensitiveFiles(process.cwd()).holdDir, '.env.local'))
  writeFileSync('work.txt', 'x\\n')
  spawnSync('git', ['add', 'work.txt']); spawnSync('git', ['commit', '-qm', 'work'])
}
// E2E_STOP = 이번 실행이 할 일(JSON) — {code, info?: 남길 정지 부기, land?: 완료 커밋까지 간 스토리}. {스토리: 할 일} 모양이면 병렬 워커가 제 것을 고른다
if (process.env.E2E_STOP) {
  const all = JSON.parse(process.env.E2E_STOP), me = all[process.argv[process.argv.indexOf('--stories') + 1]] ?? all
  const dir = join('_bmad-output', 'implementation-artifacts', 'auto-pipeline-logs')
  mkdirSync(dir, { recursive: true })
  if (me.info) writeFileSync(join(dir, 'exit-info.json'), JSON.stringify({ code: me.code, ...me.info, at: new Date().toISOString() }))
  // 엔진이 남기는 커밋 제목·검증 매니페스트와 같은 모양(뒤이은 통합 검사는 이 시험 프로젝트에 시험 명령이 없어 실제로 실패한다)
  if (me.land) {
    mkdirSync('src', { recursive: true }); writeFileSync(join('src', me.land + '.ts'), 'export const f = (a: number) => (a > 1 ? 1 : 2)\\n')
    writeFileSync(join(dir, me.land + '-verification.json'), JSON.stringify({ completion: { verdict: 'ready' }, quality: { verdict: 'ready' } }))
    spawnSync('git', ['add', '-A']); spawnSync('git', ['commit', '-qm', 'auto(' + me.land + '): done'])
  }
  process.exit(me.code)
}
`
const FETCH_STUB = `
import { appendFileSync } from 'node:fs'
globalThis.fetch = async (url, init) => { appendFileSync(process.env.E2E_STATE + '/notify.log', JSON.parse(init.body).text + '\\n---\\n'); return new Response('') }
`

function fixture(t, { env = true } = {}) {
  const T = mkdtempSync(join(tmpdir(), 'env-hold-'))
  t.after(() => rmSync(T, { recursive: true, force: true }))
  const home = join(T, 'home'), state = join(T, 'state'), tmp = join(T, 'tmp'), proj = join(T, 'proj'), auto = join(proj, 'tools', 'auto')
  for (const d of [home, state, tmp, auto, join(proj, '.claude')]) mkdirSync(d, { recursive: true })
  for (const f of readdirSync(HERE).filter((n) => n.endsWith('.mjs') && !n.endsWith('.test.mjs'))) cpSync(join(HERE, f), join(auto, f))
  cpSync(join(HERE, 'runtime'), join(auto, 'runtime'), { recursive: true })
  writeFileSync(join(auto, 'runtime', 'auto-story-pipeline.mjs'), ENGINE_STUB)
  writeFileSync(join(auto, 'auto.config.json'), JSON.stringify({ project: 'fx', epicOrder: [2], stateDir: state, qa: 'node -e 0', mockupGate: { marker: '' }, usageProbe: false }))
  writeFileSync(join(auto, 'night-queue.json'), JSON.stringify({
    planned: 'manual', defaults: { commit: false, push: false, parallel: 1, stageTimeoutMin: 1, waitAuthMin: 0 },
    batches: [{ label: '짝', enabled: true, stories: ['2-1-a'], stages: ['dev'], models: { dev: 'fable' } }],
  }))
  const art = join(proj, '_bmad-output', 'implementation-artifacts'); mkdirSync(art, { recursive: true })
  writeFileSync(join(art, 'sprint-status.yaml'), 'development_status:\n  2-1-a: ready-for-dev\n')
  writeFileSync(join(art, '2-1-a.md'), '# Story 2-1-a\n\nStatus: ready-for-dev\n\n## Tasks / Subtasks\n\n- [ ] T1\n')
  writeFileSync(join(proj, 'package.json'), '{"name":"fx","type":"module","scripts":{"qa":"node -e 0"}}')
  writeFileSync(join(proj, '.gitignore'), '.env*\n')
  writeFileSync(join(proj, '.claude', 'pipeline-settings.json'), '{"permissions":{"deny":["Bash(git commit:*)","Bash(git push:*)"]}}')
  git(proj, 'init', '-q'); git(proj, 'config', 'user.name', 'fx'); git(proj, 'config', 'user.email', 'fx@test')
  git(proj, 'add', '-A'); git(proj, 'commit', '-qm', 'init')
  if (env) writeFileSync(join(proj, '.env.local'), 'VITE_A=SECRETVALUE\n')
  writeFileSync(join(state, 'telegram-token.txt'), 'stub-token'); writeFileSync(join(state, 'telegram-chat.json'), '{"chat_id":1}')
  const preload = join(T, 'fetch-stub.mjs'); writeFileSync(preload, FETCH_STUB)
  const childEnv = {
    ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, HOME: home, USERPROFILE: home, AUTO_BATCH_STATE_DIR: state, E2E_STATE: state, E2E_LOSE: '', E2E_STOP: '',
    CLAUDE_BIN: process.execPath, CODEX_BIN: process.execPath, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
  }
  delete childEnv.NODE_TEST_CONTEXT; delete childEnv.AUTO_STORY_RUNTIME; delete childEnv.PIPELINE_SETTINGS_PATH
  return { T, state, proj, auto, childEnv, holdRoot: join(tmp, 'auto-story-codex-env-hold') }
}
const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '')
function run(fx, { args = [], env = {} } = {}) {
  const before = read(join(fx.state, 'engine-calls.log')).length
  const r = spawnSync(process.execPath, [join(fx.auto, 'run-night.mjs'), '--queue', join(fx.auto, 'night-queue.json'), ...args], {
    cwd: fx.proj, encoding: 'utf8', timeout: 120_000, env: { ...fx.childEnv, ...env },
  })
  return {
    status: r.status, out: `${r.stdout}\n${r.stderr}`,
    engineRuns: (read(join(fx.state, 'engine-calls.log')).length - before) / 'run\n'.length,
    notices: read(join(fx.state, 'notify.log')).split('\n---\n').filter((n) => n.includes('민감 파일')),
  }
}
/** 격리한 채 죽은 워커를 실제 프로세스로 만든다. 반환 = 보관 폴더. `cwd` 를 바꾸면 다른 폴더 출처가 된다. */
function killedWhileHolding(fx, cwd = fx.proj) {
  const src = `const m = await import(${JSON.stringify(pathToFileURL(join(fx.auto, 'runtime', 'providers', 'codex.mjs')).href)}); console.log(m.hideSensitiveFiles(process.cwd()).holdDir)`
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd, env: fx.childEnv, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const dead = join(fx.holdRoot, `4000000-${Date.now()}`) // 존재하지 않는 PID — 방금 끝난 PID 의 재사용에 흔들리지 않게
  renameSync(r.stdout.trim(), dead)
  return dead
}

describe('[run-night] 엔진이 적은 정지 까닭으로 차단기·환불을 가른다(2026-12-23)', { timeout: 300_000 }, () => {
  const [A, B, C] = ['2-1-a', '2-2-b', '2-3-c'], ALL = [A, B, C]
  const env = (story) => ({ code: 1, info: { kind: 'environment', story } }), limit = (story) => ({ code: 5, info: { kind: 'limit', story } })
  /** 파일이 안 겹치는 스토리들 = 한 배치. parallel 1 = 순차(엔진 1번) · 그 밖은 스토리마다 워커 1개. stale = 앞 배치가 남긴 옛 부기 */
  const after = (t, stop, { stories = [A], parallel = 1, stale = null } = {}) => {
    const fx = fixture(t)
    const art = join(fx.proj, '_bmad-output', 'implementation-artifacts'), cfg = join(fx.auto, 'auto.config.json')
    writeFileSync(cfg, JSON.stringify({ ...JSON.parse(read(cfg)), parallel, workers: { batchSize: stories.length } }))
    writeFileSync(join(art, 'sprint-status.yaml'), `development_status:\n${stories.map((k) => `  ${k}: ready-for-dev\n`).join('')}`)
    for (const k of stories) writeFileSync(join(art, `${k}.md`), `# Story ${k}\n\nStatus: ready-for-dev\n\n## Tasks / Subtasks\n\n- [ ] T1\n\n### File List\n\n- \`src/${k}.ts\`\n\n## Dev Notes\n`)
    if (stale) { mkdirSync(join(art, 'auto-pipeline-logs')); writeFileSync(join(art, 'auto-pipeline-logs', 'exit-info.json'), JSON.stringify(stale)) }
    git(fx.proj, 'rm', '-q', 'tools/auto/night-queue.json') // 수동 큐가 없어야 편성기가 하루 기록(planned)을 남긴다
    git(fx.proj, 'add', '-A'); git(fx.proj, 'commit', '-qm', 'stories')
    const r = run(fx, { args: ['--auto-plan'], env: { E2E_STOP: JSON.stringify(stop) } })
    assert.equal(r.engineRuns, parallel === 1 ? 1 : stories.length, r.out.slice(-3000))
    const st = JSON.parse(read(join(fx.state, 'auto-plan-state.json')))
    const win = Object.values(st.windows)[0]
    return { out: r.out, sigs: Object.entries(win.sigs).map(([k, n]) => [k.split('|')[0], n]), total: win.total, planned: Object.values(st.days).flatMap((d) => d.planned).sort() }
  }
  const real = (r, planned, total = 1) => assert.deepEqual([r.sigs, r.total, r.planned], [total ? [['1', total]] : [], total, planned], r.out.slice(-3000)) // 기준판 계산: 실제 실패 1회 · 환불 없음
  const onlyEnv = (r) => assert.deepEqual([r.sigs, r.total, r.planned], [[['environment', 1]], 0, []], r.out.slice(-3000))
  it('전부 환경 정지면 코드 실패 횟수를 쓰지 않고 환불한다(순차 · 병렬)', (t) => {
    onlyEnv(after(t, env(A)))
    onlyEnv(after(t, { [A]: env(A), [B]: env(B) }, { stories: [A, B], parallel: 2 }))
  })
  it('단독 한도·코드 실패는 종전대로', (t) => {
    const r = after(t, limit(A))
    assert.deepEqual([r.total, r.planned], [0, []])
    real(after(t, { code: 1, info: { kind: 'qa', story: A } }), [A])
  })
  it('순차 — 환경 정지 뒤 통합 검사까지 실패하면 실제 실패로 센다', (t) => {
    const r = after(t, { ...env(B), land: A }, { stories: [A, B] })
    assert.match(r.out, /\[INTEGRATION\]\[FAIL\].*되돌림/, r.out.slice(-3000))
    real(r, [A, B])
  })
  it('병렬 — A 환경 · B 한도 5 · C 코드 실패: 실제 실패가 한도에 묻히지 않고 아무도 환불하지 않는다', (t) => {
    real(after(t, { [A]: env(A), [B]: limit(B), [C]: { code: 1, info: { kind: 'qa', story: C } } }, { stories: ALL, parallel: 3 }), ALL)
  })
  it('병렬 — A 환경 · B 한도 5 · C 완주인데 통합 검사 실패: 실제 실패로 센다', (t) => {
    const r = after(t, { [A]: env(A), [B]: limit(B), [C]: { code: 0, land: C } }, { stories: ALL, parallel: 3 })
    assert.match(r.out, /\[INTEGRATION\]\[FAIL\].*되돌림/, r.out.slice(-3000))
    real(r, ALL)
  })
  it('옛 부기 — 이번 실행이 쓰지 않은 환경 정지 부기는 없는 것으로 본다(순차 · 병렬)', (t) => {
    const stale = { code: 1, kind: 'environment', story: A, at: '2026-12-20T00:00:00.000Z' }
    real(after(t, { code: 1 }, { stale }), [A])
    real(after(t, { code: 1 }, { stories: [A, B], parallel: 2, stale }), [A, B])
  })
})

describe('[run-night] 되돌리지 못한 민감 파일이 있으면 배치를 돌리지 않는다', { timeout: 300_000 }, () => {
  for (const args of [[], ['--auto-plan']]) {
    it(`둘 다에서 사라지면 배치 0건 · 알림 · exit 3 → 되돌려 놓으면 다시 돈다 (${args[0] ?? '수동'})`, (t) => {
      const fx = fixture(t)
      const dead = killedWhileHolding(fx)
      rmSync(join(dead, '.env.local'))

      const r = run(fx, { args })
      assert.equal(r.status, 3, r.out.slice(-2000))
      assert.equal(r.engineRuns, 0, '배치를 돌렸다')
      assert.equal(r.notices.length, 1, r.out.slice(-2000))
      for (const text of [r.notices[0], r.out]) {
        assert.ok(text.includes('.env.local') && text.includes(dead), text)
        assert.match(text, /프로젝트 폴더에 되돌려 놓/)
        assert.match(text, /보관 폴더를 지운다/)
        assert.ok(!text.includes('SECRETVALUE'))
      }
      const st = JSON.parse(read(join(fx.state, 'auto-plan-state.json')))
      assert.deepEqual(Object.values(st.days).flatMap((d) => d.planned), [], '하루 시도 횟수를 썼다')
      assert.deepEqual(st.consumed, {}, '큐를 소비했다')
      assert.ok(existsSync(join(dead, '.hold-files')), '멈춤 근거를 지웠다')
      assert.equal(run(fx, { args }).notices.length, 1, '같은 창에서 같은 알림을 되풀이했다')

      writeFileSync(join(fx.proj, '.env.local'), 'VITE_A=SECRETVALUE\n')
      const again = run(fx, { args })
      assert.notEqual(again.status, 3, again.out.slice(-2000))
      assert.ok(again.engineRuns >= 1, again.out.slice(-2000))
      assert.equal(existsSync(dead), false)
    })
  }

  it('보관 폴더를 지우면(더는 필요 없는 파일) 다시 돈다', (t) => {
    const fx = fixture(t)
    const dead = killedWhileHolding(fx)
    rmSync(join(dead, '.env.local'))
    assert.equal(run(fx).status, 3)
    rmSync(dead, { recursive: true })
    assert.equal(run(fx).engineRuns, 1)
  })

  it('보관 폴더에 남은 파일이 없으면 남은 파일 안내를 붙이지 않는다', (t) => {
    const fx = fixture(t)
    const dead = killedWhileHolding(fx)
    rmSync(join(dead, '.env.local'))
    const [notice] = run(fx).notices
    assert.ok(notice.includes(`보관 폴더: ${dead}\n푸는 법: ① 그 파일을 프로젝트 폴더에 되돌려 놓는다(다음 시작 때 저절로 풀린다) ② 더는 필요 없는 파일이면 그 보관 폴더를 지운다.`), notice)
  })

  it('복원 충돌로 다른 파일의 원본이 남아 있으면 수를 보여 주고 먼저 꺼내라고 한다(그냥 지우라고 하지 않는다)', (t) => {
    const fx = fixture(t)
    mkdirSync(join(fx.proj, 'web')); writeFileSync(join(fx.proj, 'web', '.env.other'), 'B=ORIGINALVALUE\n')
    const dead = killedWhileHolding(fx)
    rmSync(join(dead, '.env.local'))
    mkdirSync(join(fx.proj, 'web'), { recursive: true }); writeFileSync(join(fx.proj, 'web', '.env.other'), 'B=NEWVALUE\n')
    const r = run(fx)
    assert.equal(r.status, 3, r.out.slice(-2000))
    assert.equal(r.notices.length, 1)
    for (const text of [r.notices[0], r.out]) {
      assert.ok(text.includes(`보관 폴더: ${dead} — ⚠ 남은 파일 1개`), text)
      assert.match(text, /지우기 전에 남은 파일을 먼저 꺼낸다/)
      assert.doesNotMatch(text, /더는 필요 없는 파일이면/)
      assert.doesNotMatch(text, /\.env\.other|VALUE/, '남은 파일의 이름·내용을 실었다')
    }
    assert.equal(read(join(dead, 'web', '.env.other')), 'B=ORIGINALVALUE\n')
  })

  it('빠졌다고 나온 파일이 보관 폴더에 있어도 먼저 꺼내라고 한다 · 빈 보관 폴더에만 지우라고 한다', (t) => {
    const fx = fixture(t)
    const alive = join(fx.holdRoot, `${process.pid}-1`) // 살아 있는 PID = 자동 회수가 손대지 않는다
    renameSync(killedWhileHolding(fx), alive)
    writeFileSync(join(fx.proj, '.env.local'), 'VITE_A=SECRETVALUE\n')
    const empty = killedWhileHolding(fx)
    rmSync(join(empty, '.env.local'))
    const r = run(fx)
    assert.equal(r.status, 3, r.out.slice(-2000))
    const [notice] = r.notices
    assert.ok(notice.includes('.env.local(보관 폴더에 있음)') && notice.includes(`보관 폴더: ${alive} — ⚠ 남은 파일 1개`), notice)
    assert.ok(notice.includes(`보관 폴더: ${empty}\n`), notice)
    assert.match(notice, /⚠ 표시가 없는 보관 폴더는 더는 필요 없는 파일이면 지운다/)
    assert.ok(existsSync(join(alive, '.env.local')))
  })

  it('남은 파일 수를 알 수 없어도 멈추고, 지워도 된다고 하지 않는다', (t) => {
    const fx = fixture(t, { env: false })
    mkdirSync(join(fx.proj, 'web')); writeFileSync(join(fx.proj, 'web', '.env.local'), 'B=1\n')
    const dead = killedWhileHolding(fx)
    const sub = join(dead, 'web'), win = process.platform === 'win32' // 이 시험의 임시 폴더에만 건다
    const acl = (...args) => assert.equal(spawnSync('icacls', [sub, ...args], { encoding: 'utf8', windowsHide: true }).status, 0, `icacls ${args.join(' ')}`)
    try {
      if (win) acl('/deny', '*S-1-1-0:(RD)'); else chmodSync(sub, 0)
      let code = null
      try { readdirSync(sub) } catch (e) { code = e.code }
      if (code !== 'EPERM' && code !== 'EACCES') return t.skip(`권한 오류를 만들지 못하는 환경(${code})`)
      const r = run(fx)
      assert.equal(r.status, 3, r.out.slice(-2000))
      assert.equal(r.engineRuns, 0)
      assert.ok(r.notices[0].includes(`보관 폴더: ${dead} — ⚠ 남은 파일 수를 확인하지 못했다`), r.notices[0])
      assert.match(r.notices[0], /지우기 전에 남은 파일을 먼저 꺼낸다/)
      assert.doesNotMatch(r.notices[0], /더는 필요 없는 파일이면/)
    } finally {
      if (win) acl('/remove:d', '*S-1-1-0'); else chmodSync(sub, 0o700)
    }
  })

  it('라운드 사이에 사라지면 다음 라운드를 열지 않는다', (t) => {
    const fx = fixture(t)
    const r = run(fx, { args: ['--auto-plan'], env: { E2E_LOSE: '1' } })
    assert.equal(r.engineRuns, 1, r.out.slice(-2000))
    assert.equal(r.status, 3, r.out.slice(-2000))
    assert.equal(r.notices.length, 1)
  })

  it('고아 보관본은 시작 때 저절로 되돌아오고 멈추지 않는다', (t) => {
    const fx = fixture(t)
    const dead = killedWhileHolding(fx)
    assert.equal(existsSync(join(fx.proj, '.env.local')), false, '전제')
    const r = run(fx)
    assert.equal(r.engineRuns, 1, r.out.slice(-2000))
    assert.equal(r.notices.length, 0)
    assert.equal(read(join(fx.proj, '.env.local')), 'VITE_A=SECRETVALUE\n')
    assert.equal(existsSync(join(fx.proj, '.hold-files')) || existsSync(join(fx.proj, '.hold-origin')), false, '표식이 프로젝트로 옮겨졌다')
    assert.equal(existsSync(dead), false)
  })

  it('다른 폴더 출처 · 목록 없는 옛 보관본 · 처음부터 파일이 없는 프로젝트는 멈추지 않는다', (t) => {
    const fx = fixture(t, { env: false })
    const other = join(fx.T, 'other'); mkdirSync(other); writeFileSync(join(other, '.env.local'), 'X=1')
    const foreign = killedWhileHolding(fx, other)
    rmSync(join(foreign, '.env.local'))
    const old = join(fx.holdRoot, '4000000-1'); mkdirSync(old); writeFileSync(join(old, '.hold-origin'), resolve(fx.proj))
    const r = run(fx)
    assert.equal(r.engineRuns, 1, r.out.slice(-2000))
    assert.equal(r.notices.length, 0)
    assert.ok(existsSync(foreign), '남의 보관본을 건드렸다')
  })

  it('dry-run 은 확인도 회수도 하지 않는다', (t) => {
    const fx = fixture(t)
    const dead = killedWhileHolding(fx)
    const r = run(fx, { args: ['--dry-run'] })
    assert.notEqual(r.status, 3, r.out.slice(-2000))
    assert.ok(existsSync(join(dead, '.env.local')))
  })

  it('확인 도중 오류가 나면 경고만 남기고 종전처럼 돈다', (t) => {
    const fx = fixture(t)
    writeFileSync(fx.holdRoot, '폴더가 아니다')
    const r = run(fx)
    assert.equal(r.engineRuns, 1, r.out.slice(-2000))
    assert.match(r.out, /⚠ 민감 파일 보관함 확인 실패/)
  })
})
