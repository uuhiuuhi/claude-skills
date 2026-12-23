// 2026-12-23 실사고 — 복원하려 할 때 보관함에 파일이 없었고, 무엇이 없어졌는지 적힌 곳도 없었다.
// 옮기기 전에 남기는 목록 표식(`.hold-files`)과 그 목록으로 빠진 파일을 찾는 함수를 문다. 보관함은 전부 이 시험의 임시 폴더다.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import * as codex from './codex.mjs'

const { hideSensitiveFiles, recoverOrphanedHolds, restoreEnvFiles } = codex
const DEAD_PID = 4000000 // Windows·리눅스 모두 존재하지 않는 PID
const LIST = '.hold-files'

function fixture(t, files = { '.env.local': 'VITE_A=1' }) {
  const root = mkdtempSync(join(tmpdir(), 'hold-files-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'proj'), holdRoot = join(root, 'hold')
  mkdirSync(cwd); mkdirSync(holdRoot)
  for (const [rel, body] of Object.entries(files)) { mkdirSync(join(cwd, rel, '..'), { recursive: true }); writeFileSync(join(cwd, rel), body) }
  return { cwd, holdRoot }
}
/** 격리한 채 워커가 죽은 상태 — 보관 폴더 이름의 PID 만 죽은 것으로 바꾼다. */
function orphan({ cwd, holdRoot }, n = 1) {
  const { holdDir } = hideSensitiveFiles(cwd, { holdRoot })
  const dead = join(holdRoot, `${DEAD_PID}-${n}`)
  renameSync(holdDir, dead)
  return dead
}

describe('[codex] 보관 목록 표식(.hold-files)', () => {
  it('첫 파일을 옮기기 전에 이미 전체 목록이 있다', (t) => {
    const fx = fixture(t, { '.env': 'A=1', '.env.local': 'VITE_A=1' })
    // 옮기는 차례가 온 이름에 `split('/')` 이 불리는 순간 = 그 파일의 rename 직전. 그때 보관 폴더를 들여다본다.
    const at = []
    const probe = (name) => Object.assign(Object(name), { split(sep) {
      if (existsSync(join(fx.cwd, name))) {
        const list = join(fx.holdRoot, readdirSync(fx.holdRoot)[0], LIST)
        at.push(existsSync(list) ? JSON.parse(readFileSync(list, 'utf8')) : null)
      }
      return name.split(sep)
    } })
    hideSensitiveFiles(fx.cwd, { holdRoot: fx.holdRoot, files: [probe('.env'), probe('.env.local')] })
    assert.ok(at.length >= 2, '전제: 옮기기 직전에 들여다봤다')
    for (const list of at) assert.deepEqual(list, ['.env', '.env.local'])
  })
  it('상대 경로만 적는다 — 값은 없다', (t) => {
    const fx = fixture(t, { '.env.local': 'VITE_A=SECRETVALUE', 'apps/web/.env': 'B=OTHERVALUE' })
    const hold = hideSensitiveFiles(fx.cwd, { holdRoot: fx.holdRoot })
    const text = readFileSync(join(hold.holdDir, LIST), 'utf8')
    assert.deepEqual(JSON.parse(text), ['.env.local', 'apps/web/.env'])
    assert.doesNotMatch(text, /VALUE|VITE_A/)
  })
  it('정상 복원 뒤 보관 폴더가 표식째 사라지고 표식은 프로젝트로 옮겨지지 않는다', (t) => {
    const fx = fixture(t)
    const hold = hideSensitiveFiles(fx.cwd, { holdRoot: fx.holdRoot })
    assert.ok(existsSync(join(hold.holdDir, LIST)))
    restoreEnvFiles(fx.cwd, hold)
    assert.deepEqual(readdirSync(fx.holdRoot), [])
    assert.deepEqual(readdirSync(fx.cwd), ['.env.local'])
  })
})

describe('[codex] 고아 회수 — 목록 표식 취급', () => {
  it('하위 폴더 파일까지 되돌린 뒤 보관 폴더가 표식째 사라진다 · 표식은 프로젝트로 옮겨지지 않는다', (t) => {
    const fx = fixture(t, { '.env.local': 'VITE_A=1', 'apps/web/.env': 'B=2' })
    const dead = orphan(fx)
    assert.ok(existsSync(join(dead, LIST)))
    assert.deepEqual(recoverOrphanedHolds(fx.cwd, { holdRoot: fx.holdRoot }).recovered.sort(), ['.env.local', 'apps/web/.env'])
    assert.equal(existsSync(dead), false)
    assert.deepEqual(readdirSync(fx.cwd).sort(), ['.env.local', 'apps'])
    assert.equal(readFileSync(join(fx.cwd, 'apps/web/.env'), 'utf8'), 'B=2')
  })
  it('목록에 있는 파일이 양쪽 어디에도 없으면 보관 폴더를 지우지 않는다 · 사람이 되돌려 놓으면 다음 회수 때 지운다', (t) => {
    const fx = fixture(t)
    const dead = orphan(fx)
    rmSync(join(dead, '.env.local'))
    recoverOrphanedHolds(fx.cwd, { holdRoot: fx.holdRoot })
    assert.ok(existsSync(join(dead, LIST)), '증거와 멈춤 근거가 사라졌다')
    writeFileSync(join(fx.cwd, '.env.local'), 'VITE_A=1')
    recoverOrphanedHolds(fx.cwd, { holdRoot: fx.holdRoot })
    assert.equal(existsSync(dead), false)
  })
})

describe('[codex] findMissingHeldFiles — 되돌리지 못한 파일 찾기(읽기만)', () => {
  const find = (fx) => codex.findMissingHeldFiles(fx.cwd, { holdRoot: fx.holdRoot })
  it('없어진 파일과 보관함에 남은 파일을 상대 경로로 돌려주고 아무것도 옮기지 않는다', (t) => {
    const fx = fixture(t, { '.env.local': 'VITE_A=1', 'apps/web/.env': 'B=2' })
    const dead = orphan(fx)
    rmSync(join(dead, '.env.local'))
    assert.deepEqual(find(fx), [{ holdDir: dead, missing: ['.env.local', 'apps/web/.env'], inHold: ['apps/web/.env'] }])
    assert.ok(existsSync(join(dead, 'apps/web/.env')) && !existsSync(join(fx.cwd, 'apps/web/.env')))
  })
  it('프로젝트 폴더에 있으면 빠진 것이 아니다', (t) => {
    const fx = fixture(t)
    const dead = orphan(fx)
    rmSync(join(dead, '.env.local'))
    writeFileSync(join(fx.cwd, '.env.local'), 'VITE_A=1')
    assert.deepEqual(find(fx), [])
  })
  it('다른 폴더 출처 · 목록 없는 옛 보관본 · 깨진 목록 · 보관함 없음은 세지 않는다', (t) => {
    const fx = fixture(t, {})
    const put = (n, origin, list) => {
      const d = join(fx.holdRoot, `${DEAD_PID}-${n}`); mkdirSync(d)
      writeFileSync(join(d, '.hold-origin'), origin)
      if (list !== undefined) writeFileSync(join(d, LIST), list)
    }
    put(1, resolve(fx.cwd, '..', 'other'), '[".env.local"]')
    put(2, resolve(fx.cwd))
    put(3, resolve(fx.cwd), '[".env')
    assert.deepEqual(find(fx), [])
    assert.deepEqual(codex.findMissingHeldFiles(fx.cwd, { holdRoot: join(fx.holdRoot, 'none') }), [])
  })
  it('보관함 안을 조회하다 권한 오류가 나도 누락은 결과에 남는다 — 조회 못 한 파일만 inHold 에서 빠진다', (t) => {
    const fx = fixture(t, { '.env.local': 'VITE_A=1', 'web/.env': 'B=2' })
    const dead = orphan(fx)
    const sub = join(dead, 'web'), file = join(sub, '.env')
    // Windows 는 파일의 속성 읽기와 상위 폴더의 목록 읽기를 함께 막아야 lstat 이 실패한다. 이 시험의 임시 폴더에만 건다.
    const acl = (...args) => assert.equal(spawnSync('icacls', args, { encoding: 'utf8', windowsHide: true }).status, 0, `icacls ${args.join(' ')}`)
    const win = process.platform === 'win32'
    try {
      if (win) { acl(file, '/deny', '*S-1-1-0:(RA)'); acl(sub, '/deny', '*S-1-1-0:(RD)') } else chmodSync(sub, 0)
      let code = null
      try { lstatSync(file) } catch (e) { code = e.code }
      if (code !== 'EPERM' && code !== 'EACCES') return t.skip(`권한 오류를 만들지 못하는 환경(${code})`)
      assert.deepEqual(find(fx), [{ holdDir: dead, missing: ['.env.local', 'web/.env'], inHold: ['.env.local'] }])
      assert.throws(() => codex.countHeldFiles(dead), { code }, '셀 수 없는데 수를 돌려줬다')
    } finally {
      if (win) { acl(sub, '/remove:d', '*S-1-1-0'); acl(file, '/remove:d', '*S-1-1-0') } else chmodSync(sub, 0o700)
    }
  })
  it('보관함을 읽지 못하면(없는 것이 아니라 오류) 던진다 — 러너가 경고로 남길 수 있게', (t) => {
    const fx = fixture(t)
    assert.throws(() => codex.findMissingHeldFiles(fx.cwd, { holdRoot: join(fx.cwd, '.env.local') }), { code: 'ENOTDIR' })
  })
})
