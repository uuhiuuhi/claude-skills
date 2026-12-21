#!/usr/bin/env node
/**
 * install-orch.mjs — 총괄(orchestrator) 스킬 설치 · 「바꿔치기」(덮어쓰기 금지 — 불변식 9) (O5 · 2026-12-21)
 *
 * LLM 0 · 외부 의존성 0 · Node 20.6 이상(가져오기 확인의 module.register — 낮으면 미리 보기에서 거부로 알린다). 자식 프로세스 = git 읽기 명령(rev-parse · status · ls-files)과 node(문법 확인·가져오기 확인)뿐.
 * 계획 = docs/briefs/orchestrator-2026-12-20/PLAN.md 2절 불변식 9 · 5절 O5. 👤·지휘 창이 터미널에서 돌린다(총괄 창·보험은 부르지 않는다).
 *
 * 원본 = 이 스크립트가 든 저장소의 `orchestrator/`(스크립트 자기 위치 기준 · git 이 추적하는 파일만)
 * 대상 = `~/.claude/skills/orchestrator` **고정**(명령줄로 못 바꾼다). 시험만 환경변수 ORCH_INSTALL_TEST_HOME(이 PC 임시 폴더 아래 가짜 홈)으로 바꾼다.
 *
 * 사용: node install-orch.mjs                      미리 보기(쓰기 0 — 무엇을 어디로 · 원본 커밋 · 대상 상태 · 경보 루프 상태)
 *       node install-orch.mjs --apply              설치(바꿔치기)
 *       node install-orch.mjs --rollback <백업 경로> [--apply]   지정 백업을 제자리로(--apply 없으면 미리 보기)
 *
 * --apply 순서(하나라도 걸리면 그 자리에서 멈춘다):
 *   ① 원본 `orchestrator/` 에 미커밋 변경(추적 안 된 파일 포함)이 있으면 거부
 *   ② 총괄 창의 경보 루프가 도는 중이면 거부 — `~/.orchestrator/loop.json` 심박 5분 이내 ∧ `loop.run` 있음(읽기만).
 *      Windows 에서는 열린 스크립트가 든 폴더의 이름 바꾸기가 실패하고, 돌던 bash 가 바뀐 스크립트를 이어 읽으면 위험하다.
 *   ③ 대상·스킬 폴더가 링크(심볼릭·정션)면 거부
 *   ④ **설치·되돌리기 공용 잠금**(O5 2차) — 대상 옆 `~/.claude/skills/.orchestrator.install.lock` 을 없을 때만 만든다(이미 있으면 거부 · 끝나면 지움).
 *      낡은 잠금 = 적힌 PID 가 죽었거나 만든 지 30분 초과 → 회수하고 잇는다.
 *   ⑤ 새 판을 **스킬 폴더 밖** 임시 폴더 `~/.claude/.orchestrator-install-new-<시각>-<난수>`(실행마다 다른 이름 · 대상과 같은 드라이브라 이름 바꾸기 한 번으로 놓인다)에 통째로 복사
 *      (12-21 고침: 전에는 스킬 폴더 안 `.orchestrator.new-…` 였는데, 점으로 시작해도 설치 몇 초 동안 앱 스킬 목록에 잡혔다 — 덜 복사된 판이 스킬로 보이지 않게 밖으로)
 *      — 그 폴더를 **새로 만들지 못하면 지우지 않고 끝낸다**(이미 있는 폴더는 남의 것) · 정리는 이번 실행이 만든 폴더만.
 *      → 파일 목록·크기·내용 지문 대조 · 링크·특수 파일 없음 · 필수 파일 있음 · `.sh` 줄바꿈(LF) 확인 · 각 `.mjs` `node --check` · 시험 파일이 아닌 `.mjs` 는 가져오기(import) 확인
 *      (임시 폴더가 스킬 폴더 밖이라 `../../이웃스킬/…` 같은 상대 경로는 **설치될 자리에 있는 것처럼** 풀어서 본다 — asIfAt · Node 20.6 이상 · 이웃 스킬 `batch-24-multiAG` 가 설치돼 있지 않으면 여기서 걸린다) → `INSTALLED.json { schema, commit, at, from }`
 *   ⑥ **바꿔치기 직전에 다시 확인**: 경보 루프가 그 사이 켜졌는가 · 대상 부모(스킬 폴더)·임시 폴더·백업 자리의 실제 경로가 적힌 경로 그대로인가(링크·정션으로 바뀌었으면 중단) · 대상 상태가 계획 때와 같은가
 *      **실제 경로 확인은 쓰기마다 직전에 한다**(O5 3차 · placeProblem): ④ 잠금 파일을 만들기 전 · ⑤ 임시 폴더를 만들기 전·복사를 시작하기 전 · ⑦⑧ 이름 바꾸기 직전마다 ·
 *      실패 복구(옛 판을 제자리로)의 이동 직전 · 잠금을 지우기 전. 복구 중에 걸리면 **옮기지 않고** 옛 판이 있는 곳만 알린다(코드 5).
 *   ⑦ 대상이 있으면 **스킬 폴더 밖** 백업 `~/.claude/skills.bak-<YYYY-MM-DD>-orchestrator-<짧은커밋>/orchestrator` 로 이름 바꾸기(같은 이름이 있으면 -2 … -9)
 *   ⑧ 임시 폴더를 대상 이름으로 이름 바꾸기(직전에 ⑥ 의 경로 확인을 한 번 더) · 실패하면 백업을 제자리로 되돌린다
 * --rollback 은 같은 잠금·같은 ⑥~⑧ 을 쓴다. 지정 백업은 **옮기지 않고** 스킬 폴더 밖 준비 폴더(`~/.claude/.orchestrator-install-rollback-<시각>-<난수>`)에 복사한 뒤 거기서 확인한다:
 *   모든 항목이 일반 파일·폴더(링크 거부) · 필수 파일(SKILL.md · projects.json · scripts/alert-lib.mjs · alert-wait.sh · orch-scan.mjs · orch-report.mjs · orch-record.mjs
 *   · orch-tally.mjs · orch-mode.mjs · install-orch.mjs · references/schedules.md · insurance-prompt.md — 새 판·되돌릴 백업 둘 다) · 문법 · 가져오기.
 * 한계(받아들인 위험 · O5 3차): 설치와 매일 보고 창의 루프 기동은 코드로 한 줄로 세우지 않는다 — 루프 재확인과 이름 바꾸기 사이의 아주 짧은 틈에 루프가 켜지는 경우는 막지 못한다
 *   (Windows 는 열린 파일이 있으면 이름 바꾸기가 실패 → 되돌림). 대신 **운영 절차로 피한다**: 설치·되돌리기 전에 앱에서 「총괄 매일 보고」 예약을 끄고 오늘 창을 닫는다(미리 보기 출력에 안내 · schedules.md 「설치」).
 * 종료 코드: 0 = 미리 보기·설치 끝 · 2 = 사용법 · 3 = 거부(아무것도 안 바뀜) · 4 = 도중 실패(되돌림 — 대상은 전과 같다) · 5 = 도중 실패 + 되돌리기도 실패(손으로 복구 — 출력에 백업 위치)
 */
import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, rmdirSync, copyFileSync, lstatSync, readdirSync, realpathSync, constants } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { join, resolve, dirname, basename, isAbsolute, sep } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const INSTALL_SCHEMA = 'orch-install/1'
export const LOOP_LIVE_MIN = 5 // 루프 심박(1분마다)이 이 안이면 「도는 중」
const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = resolve(HERE, '..') // 이 저장소의 orchestrator/
const TEST_HOME_ENV = 'ORCH_INSTALL_TEST_HOME'
const TEST_FAIL_ENV = 'ORCH_INSTALL_TEST_FAIL' // 시험 전용(가짜 홈일 때만 본다): copy · check · swap
const SUFFIXES = ['', '-2', '-3', '-4', '-5', '-6', '-7', '-8', '-9']
const LOCK_NAME = '.orchestrator.install.lock' // 설치·되돌리기 공용 잠금(대상 옆 · 폴더가 아닌 파일 하나라 스킬로 잡히지 않는다)
export const LOCK_STALE_MS = 30 * 60000 // 이보다 오래된 잠금(또는 적힌 PID 가 죽은 잠금) = 낡은 것 → 회수
/** 설치본에 꼭 있어야 하는 파일 — 새 판·되돌릴 백업 둘 다 이 목록으로 확인한다(빠지면 총괄 창·보험이 첫 명령에서 선다). */
export const REQUIRED = ['SKILL.md', 'projects.json', 'scripts/alert-lib.mjs', 'scripts/alert-wait.sh', 'scripts/orch-scan.mjs', 'scripts/orch-report.mjs', 'scripts/orch-record.mjs',
  'scripts/orch-tally.mjs', 'scripts/orch-mode.mjs', 'scripts/install-orch.mjs', 'references/schedules.md', 'references/insurance-prompt.md'] // 뒤 다섯 = O5 3차(보험 집계·모드·설치 자신·예약 지시문 두 장 — 예약이 읽고 부르는 파일)

class InstallError extends Error { constructor(exit, why) { super(why); this.exit = exit } }
const refuse = (why) => { throw new InstallError(3, why) }
const norm = (p) => { const s = resolve(p).replace(/[\\/]+$/, ''); return process.platform === 'win32' ? s.toLowerCase() : s }
const within = (child, parent) => { const c = norm(child); const p = norm(parent); return c === p || c.startsWith(p + sep) }
const slash = (p) => String(p).replace(/\\/g, '/')
const pad = (n) => String(n).padStart(2, '0')
const dayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const stampOf = (d) => `${dayOf(d).replace(/-/g, '')}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const lst = (p) => { try { return lstatSync(p) } catch (e) { if (e?.code === 'ENOENT') return null; throw e } }
const sleep = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }
/** 적힌 경로가 곧 실제 경로인 보통 폴더인가(링크·정션이 끼었으면 false). */
const plainDir = (p) => { const st = lst(p); if (!st || st.isSymbolicLink() || !st.isDirectory()) return false; try { return norm(realpathSync.native(p)) === norm(p) } catch { return false } }

/**
 * 홈 폴더 — 운영 = 진짜 홈(os.homedir) · 시험 = **시험 전용 환경변수** ORCH_INSTALL_TEST_HOME(이 PC 임시 폴더 아래 · 임시 폴더 자신은 안 됨).
 * 규칙에 안 맞는 시험 값이면 진짜 홈으로 떨어지지 않고 거부한다.
 * 운영 경로 계산에는 임시 폴더(TEMP·TMP 환경변수 = os.tmpdir)를 쓰지 않는다 — os.tmpdir 비교는 **시험 값이 받아들일 만한지 판정**하는 데만 쓴다(O5 2차).
 *   그 판정이 환경변수로 속지 않게: 시험 홈이 **진짜 홈 자신이거나 진짜 홈을 품는 폴더**면 거부한다(TEMP 를 홈의 윗폴더로 바꿔 「시험」이라며 진짜 홈을 가리키는 길을 막는다).
 */
export function homeOf(env = process.env) {
  const injected = env[TEST_HOME_ENV]
  if (!injected) return { home: realpathSync.native(homedir()), test: false }
  if (!isAbsolute(injected)) refuse(`${TEST_HOME_ENV} 는 절대 경로여야 함`)
  let real; let tmp; let mine
  try { real = realpathSync.native(injected); tmp = realpathSync.native(tmpdir()) } catch { refuse(`${TEST_HOME_ENV} 폴더가 없음`) }
  if (!within(real, tmp) || norm(real) === norm(tmp)) refuse(`${TEST_HOME_ENV} 는 이 PC 임시 폴더 아래 폴더여야 함`)
  try { mine = realpathSync.native(homedir()) } catch { refuse(`${TEST_HOME_ENV}: 진짜 홈을 확인하지 못함`) }
  if (within(mine, real)) refuse(`${TEST_HOME_ENV} 가 진짜 홈(또는 그 윗폴더)을 가리킴 — 시험용 홈으로 받지 않는다`)
  return { home: real, test: true }
}
const pathsOf = (home) => ({ claude: join(home, '.claude'), skills: join(home, '.claude', 'skills'), target: join(home, '.claude', 'skills', 'orchestrator'), orchDir: join(home, '.orchestrator') })

// ── 원본(git 읽기 명령만) ─────────────────────────────────────────────────────
const GIT_READ = new Set(['rev-parse', 'status', 'ls-files'])
function git(args) {
  if (!GIT_READ.has(args[0])) throw new Error(`읽기 명령이 아닌 git 호출 거부: ${args[0]}`)
  return execFileSync('git', args, { cwd: SRC, encoding: 'utf8', windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 64 * 1024 * 1024 })
}
/** 원본 정보 — { ok, why?, top, commit, branch, dirty:[줄], files:[orchestrator/ 기준 상대 경로], bytes }. git 저장소가 아니면 ok:false. */
export function sourceInfo() {
  try {
    const top = git(['rev-parse', '--show-toplevel']).trim()
    if (basename(SRC) !== 'orchestrator' || norm(dirname(SRC)) !== norm(top)) return { ok: false, why: '이 스크립트가 저장소의 orchestrator/scripts/ 안에 있지 않음(설치본에서는 못 돌린다 — 저장소에서 돌린다)' }
    const commit = git(['rev-parse', 'HEAD']).trim()
    if (!/^[0-9a-f]{40}$/.test(commit)) return { ok: false, why: '원본 커밋 번호를 못 읽음' }
    let branch = ''
    try { branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).trim() } catch { branch = '' }
    const dirty = git(['status', '--porcelain', '--untracked-files=all', '--', '.']).split('\n').filter((l) => l.trim())
    const files = git(['ls-files', '-z', '--', '.']).split('\0').filter(Boolean).map(slash).sort()
    if (!files.length) return { ok: false, why: '원본에 추적 중인 파일이 없음' }
    let bytes = 0
    for (const rel of files) { const st = lst(join(SRC, rel)); if (!st || !st.isFile() || st.isSymbolicLink()) return { ok: false, why: `원본 파일이 보통 파일이 아님(없음·링크): ${rel}` }; bytes += st.size }
    return { ok: true, top, commit, branch, dirty, files, bytes }
  } catch (e) { return { ok: false, why: `원본이 git 저장소가 아니거나 git 을 못 돌림: ${String(e?.message ?? e).split('\n')[0].slice(0, 120)}` } }
}

// ── 경보 루프·대상 상태(읽기만) ───────────────────────────────────────────────
/** 총괄 창의 경보 루프가 도는 중인가 — loop.run 이 있고 심박(loop.json heartbeatAt)이 5분 이내. 세대 파일을 못 읽으면 두 파일의 수정 시각으로 본다(모르면 도는 중으로 친다). */
export function loopState(orchDir, nowMs = Date.now()) {
  const run = lst(join(orchDir, 'loop.run')); const loopP = join(orchDir, 'loop.json'); const loopSt = lst(loopP)
  if (!run) return { running: false, why: '루프 표식(loop.run) 없음' }
  let hb = NaN
  try { const l = JSON.parse(readFileSync(loopP, 'utf8').replace(/^\uFEFF/, '')); hb = Date.parse(l?.heartbeatAt ?? l?.hb) } catch { hb = NaN }
  if (!Number.isFinite(hb)) hb = Math.max(run.mtimeMs, loopSt?.mtimeMs ?? 0) // 심박을 못 읽음 — 파일이 방금 바뀌었으면 도는 중으로
  const ageMin = Math.round(((nowMs - hb) / 60000) * 10) / 10
  return ageMin <= LOOP_LIVE_MIN ? { running: true, ageMin, why: `루프 심박 ${Math.max(0, ageMin)}분 전` } : { running: false, ageMin, why: `루프 표식은 남았지만 심박이 ${ageMin}분 전(죽은 루프)` }
}
/** 대상 상태 — absent / dir / link / other · installed = 그 안 INSTALLED.json(없으면 null). */
export function targetState(target) {
  const st = lst(target)
  if (!st) return { kind: 'absent', installed: null }
  if (st.isSymbolicLink() || !plainDir(target)) return { kind: st.isDirectory() || st.isSymbolicLink() ? 'link' : 'other', installed: null }
  let installed = null
  try { const j = JSON.parse(readFileSync(join(target, 'INSTALLED.json'), 'utf8')); if (j && typeof j === 'object' && typeof j.commit === 'string' && /^[0-9a-f]{7,40}$/.test(j.commit)) installed = { commit: j.commit, at: typeof j.at === 'string' ? j.at : null } } catch { installed = null }
  return { kind: 'dir', installed }
}
/** 스킬 폴더 밖 백업 자리 — `~/.claude/skills.bak-<날짜>-orchestrator-<꼬리표>[-n]/orchestrator`(아직 없는 이름). */
export function backupPlace(claudeDir, day, tag) {
  for (const s of SUFFIXES) { const dir = join(claudeDir, `skills.bak-${day}-orchestrator-${tag}${s}`); if (!lst(dir)) return { dir, path: join(dir, 'orchestrator') } }
  refuse('같은 날짜·같은 커밋의 백업 폴더가 이미 9개 — 옛 백업을 정리한 뒤 다시')
}

// ── 파일 일 ───────────────────────────────────────────────────────────────────
/** 폴더 훑기 → { files:[상대 경로], odd:[일반 파일·폴더가 아닌 것(링크·정션·특수 파일)] }. 링크는 따라가지 않는다. */
function walk(dir, rel = '', out = { files: [], odd: [] }) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name); const r = rel ? `${rel}/${name}` : name; const st = lstatSync(p)
    if (st.isSymbolicLink()) out.odd.push(r)
    else if (st.isDirectory()) { if (plainDir(p)) walk(p, r, out); else out.odd.push(r) } else if (st.isFile()) out.files.push(r)
    else out.odd.push(r)
  }
  return out
}
/**
 * 실제 경로 확인(O5 3차) — `.claude`·스킬 폴더(대상의 부모)(+ 임시 폴더 · 백업 자리 — 둘 다 `.claude` 바로 아래)가 **적힌 경로 그대로의 진짜 폴더**인가. 문제면 까닭(글) · 아니면 null.
 * 쓰기 하나하나의 직전에 부른다: 잠금 파일 만들기 전 · 임시 폴더 만들기 전 · 복사 시작 전 · 이름 바꾸기 직전마다 · 실패 복구의 이동 직전 · 잠금 지우기 전.
 * (계획 때 한 번 본 것으로 믿지 않는다 — 그 사이 폴더가 링크·정션으로 바뀌면 링크 너머에 쓰게 된다.)
 */
function placeProblem(pl, { staging = null, backup = false } = {}) {
  if (!plainDir(pl.claude) || !plainDir(pl.skills) || norm(dirname(pl.skills)) !== norm(pl.claude)) return '스킬 폴더(또는 .claude)가 링크·정션으로 바뀜'
  if (staging !== null && (!plainDir(staging) || norm(dirname(staging)) !== norm(pl.claude) || !mine(staging))) return '임시 폴더가 링크·정션으로 바뀌었거나 없어짐(또는 다른 폴더로 바뀜)'
  if (backup && (!pl.backup || !plainDir(pl.backup.dir) || norm(dirname(pl.backup.dir)) !== norm(pl.claude))) return '백업 자리가 링크·정션으로 바뀌었거나 없어짐'
  return null
}
const pidAlive = (pid) => { if (!Number.isInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return true } catch (e) { return e?.code === 'EPERM' } }
/**
 * 설치·되돌리기 공용 잠금 — 대상 옆 잠금 파일을 **없을 때만 만든다**(이미 있으면 거부 = 코드 3 · 아무것도 안 바뀜).
 * 낡은 잠금(적힌 PID 가 죽음 · 또는 만든 지 30분 초과)은 한 번 회수하고 다시 잡는다. 잠금 자리에 링크·폴더가 있으면 건드리지 않고 거부.
 */
function acquireLock(pl) {
  const path = join(pl.skills, LOCK_NAME); const token = randomBytes(8).toString('hex')
  const body = `${JSON.stringify({ schema: 'orch-install-lock/1', pid: process.pid, at: new Date().toISOString(), token })}\n`
  for (let i = 0; i < 2; i++) {
    const bad = placeProblem(pl) // 잠금 파일을 만들기 직전에 실제 경로 확인 — 스킬 폴더가 링크·정션이면 그 너머에 잠금도 만들지 않는다(O5 3차)
    if (bad) refuse(`${bad} — 아무것도 안 바꿈(잠금도 만들지 않음)`)
    try { writeFileSync(path, body, { flag: 'wx' }); return { path, token } } catch (e) { if (e?.code !== 'EEXIST') throw new InstallError(4, `설치 잠금을 만들지 못함 — 아무것도 안 바꿈: ${String(e?.code ?? e?.message ?? e).slice(0, 80)}`) }
    const st = lst(path)
    if (!st) continue // 그 사이 풀렸다 — 한 번 더
    if (st.isSymbolicLink() || !st.isFile()) refuse(`설치 잠금 자리에 파일이 아닌 것(링크·폴더)이 있음 — 손으로 확인: ${slash(path)}`)
    let doc = null
    try { doc = JSON.parse(readFileSync(path, 'utf8')) } catch { doc = null }
    const ageMin = Math.round((Date.now() - st.mtimeMs) / 60000)
    const stale = Date.now() - st.mtimeMs > LOCK_STALE_MS || (Number.isInteger(doc?.pid) && !pidAlive(doc.pid))
    if (!stale || i > 0) refuse(`다른 설치·되돌리기가 진행 중(잠금 ${slash(path)} · ${ageMin}분 전${Number.isInteger(doc?.pid) ? ` · pid ${doc.pid}` : ''}) — 끝난 뒤 다시(죽은 잠금은 30분 뒤 스스로 풀린다)`)
    try { rmSync(path, { force: true }) } catch { /* 다음 시도에서 다시 본다 */ }
  }
  refuse('설치 잠금을 잡지 못함 — 잠시 뒤 다시')
}
function releaseLock(pl, lock) { if (placeProblem(pl)) return /* 스킬 폴더가 링크로 바뀌었으면 그 너머의 파일을 지우지 않는다(남은 잠금은 30분 뒤 낡음) */; try { if (JSON.parse(readFileSync(lock.path, 'utf8')).token === lock.token) rmSync(lock.path, { force: true }) } catch { /* 회수돼 없어졌거나 남의 잠금 — 건드리지 않는다 */ } }
/** 임시(준비) 폴더 이름 — 시각 + 난수(같은 초에 두 실행이 겹쳐도 이름이 다르다). */
const stagingName = (prefix, d) => `${prefix}${stampOf(d)}-${randomBytes(4).toString('hex')}`
/** 임시 폴더를 **새로** 만든다 — 못 만들면(이미 있음 포함) 그 경로를 지우지 않고 끝낸다(남의 폴더일 수 있다). */
const madeIds = new Map() // 이번 실행이 만든 임시 폴더 → 만든 순간의 폴더 번호(ino). 같은 이름에 다른 폴더가 들어오면 번호가 다르다(12-21 sol high)
const dirId = (p) => { try { return lstatSync(p, { bigint: true }).ino } catch { return null } }
const mine = (p) => madeIds.has(p) && dirId(p) === madeIds.get(p)
function makeStaging(path) { try { mkdirSync(path, { recursive: false }); madeIds.set(path, dirId(path)) } catch (e) { throw new InstallError(4, `임시 폴더를 새로 만들지 못함 — 아무것도 안 바꿈(이미 있는 폴더는 건드리지 않는다): ${String(e?.code ?? e?.message ?? e).slice(0, 80)}`) } }
/** 이번 실행이 만든 임시 폴더 정리 — 그 자리가 여전히 **이번 실행이 만든 그 진짜 폴더**일 때만(링크·정션·다른 폴더로 바뀌었으면 건드리지 않는다). */
function dropStaging(path) { try { if (plainDir(path) && mine(path)) rmSync(path, { recursive: true, force: true }) } catch { /* 남은 임시 폴더는 스킬 폴더 밖이라 무해 */ } }
/** 폴더 이름 바꾸기 — Windows 에서 잠깐 잡힌 파일(백신·색인) 때문에 나는 일시 오류는 몇 번 다시 한다. check = 재시도마다 그 직전에 다시 부르는 실제 경로 확인(O5 3차 확인 sol — 기다리는 사이 링크·정션으로 바뀌면 던진다). */
function move(from, to, check = null) {
  for (let i = 0; ; i++) { if (i > 0) check?.(); try { return renameSync(from, to) } catch (e) { if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e; sleep(200 * (i + 1)) } }
}
/**
 * 가져오기 확인용 node 인수 — 임시 폴더(dir · 스킬 폴더 밖)의 파일이 하는 상대 경로 가져오기를 **설치될 자리(as)에 있는 것처럼** 푼다.
 * (`../../batch-24-multiAG/…` 는 스킬 폴더의 이웃을 가리켜야 한다 · 임시 폴더 안끼리의 가져오기는 임시 폴더의 파일 그대로.)
 * 보장 범위 = 임시 폴더의 파일이 쓰는 `./`·`../` 가져오기만. 주소를 손수 만들어 가져오는 것(`import(new URL(…, import.meta.url))`)과 이웃 스킬이 거꾸로 총괄을 가져오는 것(지금 깔린 옛 판을 읽는다 — 임시 폴더가 스킬 폴더 안이던 때도 같았다)은 바꾸지 않는다 — 지금 원본에는 둘 다 없다.
 */
function asIfAt(dir, as) {
  const S = `${pathToFileURL(dir).href}/`; const T = `${pathToFileURL(as).href}/`
  const hooks = `const S=${JSON.stringify(S)},T=${JSON.stringify(T)};export function resolve(s,c,n){const p=c.parentURL;if(!p||!p.startsWith(S)||!/^\\.\\.?\\//.test(s))return n(s,c);const u=new URL(s,T+p.slice(S.length)).href;return n(u.startsWith(T)?S+u.slice(T.length):u,c)}`
  const boot = `import{register}from'node:module';register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(hooks)}`)})`
  return ['--import', `data:text/javascript,${encodeURIComponent(boot)}`]
}
const nodeRun = (args) => execFileSync(process.execPath, args, { encoding: 'utf8', windowsHide: true, timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] })
/** 새 판·되돌릴 판 확인 — 링크·특수 파일 없음 · 필수 파일 · 파일 목록·크기·내용 지문 · `.sh` 줄바꿈 · `.mjs` 문법 · (imports 면) 시험 아닌 `.mjs` 가져오기(as = 설치될 자리 — 주면 그 자리에 있는 것처럼 푼다). 문제 목록을 돌려준다(빈 배열 = 통과). */
export function verifyTree(dir, { files = null, from = null, imports = false, as = null, required = REQUIRED } = {}) {
  const bad = []
  const seen = walk(dir); const have = seen.files.sort()
  if (seen.odd.length) { bad.push(`일반 파일·폴더가 아닌 것(링크·정션)이 있음: ${seen.odd.slice(0, 3).join(', ')}`); return bad } // 링크 너머는 읽지도 않는다
  const lack = required.filter((rel) => !have.includes(rel))
  if (lack.length) bad.push(`필수 파일 없음: ${lack.join(', ')}`)
  if (files) {
    const want = [...files].sort()
    if (JSON.stringify(have) !== JSON.stringify(want)) bad.push(`파일 목록이 원본과 다름(원본 ${want.length}개 · 복사본 ${have.length}개)`)
    else for (const rel of want) { const a = readFileSync(join(from, rel)); const b = readFileSync(join(dir, rel)); if (a.length !== b.length || sha256(a) !== sha256(b)) bad.push(`내용이 원본과 다름: ${rel}`) }
  }
  for (const rel of have) {
    if (rel.endsWith('.sh') && readFileSync(join(dir, rel)).includes(13)) bad.push(`셸 스크립트 줄바꿈이 LF 가 아님(Git Bash 에서 안 돈다): ${rel}`)
    if (!rel.endsWith('.mjs')) continue
    try { nodeRun(['--check', join(dir, rel)]) } catch (e) { bad.push(`문법 확인(node --check) 실패: ${rel} — ${String(e?.stderr ?? e?.message ?? e).split('\n').find((l) => /Error/.test(l))?.slice(0, 120) ?? '오류'}`); continue }
    if (imports && !rel.endsWith('.test.mjs')) {
      try { nodeRun([...(as ? asIfAt(dir, as) : []), '--input-type=module', '-e', 'await import(process.argv[1])', pathToFileURL(join(dir, rel)).href]) } catch (e) { bad.push(`가져오기(import) 실패: ${rel} — ${String(e?.stderr ?? e?.message ?? e).split('\n').find((l) => /Error|Cannot find/.test(l))?.slice(0, 160) ?? '오류'}(이웃 스킬 batch-24-multiAG 설치 여부 확인)`) }
    }
  }
  return bad
}

/** Node 가 낮으면(20.6 미만 — module.register 없음) 가져오기 확인을 못 한다 → 쓰기 전에 거부로 알린다. */
const nodeTooOld = () => { const [a, b] = process.versions.node.split('.').map(Number); return a < 20 || (a === 20 && b < 6) ? `Node ${process.versions.node} — 20.6 이상이 필요(가져오기 확인)` : null }
/** 남은 임시 폴더(쓰기 0 · 알리기만) — 옛 위치(스킬 폴더 안 `.orchestrator.new-`·`.orchestrator.rollback-` = 스킬 목록에 잡힌다)와 새 위치(`.claude` 아래 `.orchestrator-install-`). 중단된 옛 실행이 남긴 것 — 지우지 않는다(남의 것일 수 있다). */
function leftovers(p) {
  const ls = (dir, ok) => { try { return readdirSync(dir).filter(ok).map((n) => slash(join(dir, n))) } catch { return [] } }
  return [...ls(p.skills, (n) => n.startsWith('.orchestrator.new-') || n.startsWith('.orchestrator.rollback-')), ...ls(p.claude, (n) => n.startsWith('.orchestrator-install-'))]
}

// ── 계획·실행 ─────────────────────────────────────────────────────────────────
/** 미리 보기 재료(쓰기 0). */
export function plan({ env = process.env, now = new Date() } = {}) {
  const { home, test } = homeOf(env); const p = pathsOf(home)
  const src = sourceInfo()
  const tgt = targetState(p.target)
  const loop = loopState(p.orchDir, now.getTime())
  const blockers = []
  if (!src.ok) blockers.push(src.why)
  else if (src.dirty.length) blockers.push(`원본 orchestrator/ 에 미커밋 변경 ${src.dirty.length}건 — 커밋한 뒤 다시(커밋된 판만 설치한다)`)
  if (norm(SRC) === norm(p.target) || within(SRC, p.target)) blockers.push('설치본 자신을 원본으로 쓸 수 없음 — 저장소의 orchestrator/scripts/install-orch.mjs 를 돌린다')
  if (!plainDir(p.skills)) blockers.push(`스킬 폴더가 없거나 링크임: ${slash(p.skills)}`)
  if (tgt.kind === 'link') blockers.push('대상(~/.claude/skills/orchestrator)이 링크·정션임 — 링크 너머를 바꾸지 않는다')
  if (tgt.kind === 'other') blockers.push('대상 자리에 폴더가 아닌 것이 있음')
  if (loop.running) blockers.push(`총괄 창 경보 루프가 도는 중(${loop.why}) — 창이 끝난 뒤(또는 다음 날 창 시작 전) 다시`)
  if (nodeTooOld()) blockers.push(nodeTooOld())
  const short = src.ok ? src.commit.slice(0, 9) : 'unknown'
  return { home, test, ...p, src, tgt, loop, blockers, short, staging: join(p.claude, stagingName('.orchestrator-install-new-', now)), backup: tgt.kind === 'dir' && plainDir(p.claude) ? backupPlace(p.claude, dayOf(now), short) : null, now }
}

function failPoint(pl, stage) { if (pl.test && process.env[TEST_FAIL_ENV] === stage) throw new Error(`시험용 실패 주입(${stage})`) }
/**
 * 대상 바꿔치기 — staging(준비 끝난 새 판)을 대상 자리에 놓는다. 대상이 있으면 먼저 backup.path 로 옮긴다. 설치·되돌리기가 같이 쓴다.
 * **이름을 바꾸기 직전마다 다시 확인한다**(O5 2차): 경보 루프가 그 사이 켜졌으면 거부(코드 3) ·
 *   대상 부모(스킬 폴더)·`.claude`·임시 폴더·백업 자리의 실제 경로가 적힌 경로 그대로가 아니면(링크·정션으로 바뀜) 중단(코드 4) · 대상 상태가 계획 때와 다르면 중단.
 * 실패하면 옮겼던 것을 제자리로 되돌린다(코드 4) · 되돌리기도 실패하면 코드 5(출력에 백업 위치).
 * hook(stage) = 시험이 확인 지점 직전에 끼어드는 자리('before-check' · 'before-backup' · 'before-swap-in' · 'before-restore' — 운영에서는 안 준다).
 */
function swap(pl, staging, hook = null) {
  hook?.('before-check')
  const loop = loopState(pl.orchDir) // 복사·확인하는 사이에 루프가 켜졌으면 바꾸지 않는다(설치·되돌리기 둘 다)
  if (loop.running) refuse(`총괄 창 경보 루프가 도는 중(${loop.why}) — 창이 끝난 뒤(또는 다음 날 창 시작 전) 다시`)
  const stop = (why) => { throw new Error(`바꾸기 직전 확인 — ${why}`) }
  const places = (opts = {}) => { const bad = placeProblem(pl, { staging, ...opts }); if (bad) stop(bad) }
  let moved = false; let madeBak = false
  try {
    places()
    if (targetState(pl.target).kind !== pl.tgt.kind) stop('대상 상태가 계획 때와 달라짐(그 사이 다른 설치·손 작업)')
    if (pl.tgt.kind === 'dir') {
      mkdirSync(pl.backup.dir, { recursive: false }); madeBak = true
      hook?.('before-backup')
      places({ backup: true }) // 옛 판을 옮기기 직전 — 스킬 폴더·임시 폴더·백업 자리를 한 번 더(O5 3차)
      if (lst(pl.backup.path)) stop('백업 자리가 이미 차 있음')
      move(pl.target, pl.backup.path, () => places({ backup: true })); moved = true
    }
    failPoint(pl, 'swap')
    hook?.('before-swap-in')
    places()
    if (lst(pl.target)) stop('대상 자리가 비어 있지 않음')
    move(staging, pl.target, () => places())
  } catch (e) {
    const why = String(e?.message ?? e).split('\n')[0].slice(0, 160)
    if (!moved) { if (madeBak && plainDir(pl.backup.dir)) { try { rmdirSync(pl.backup.dir) } catch { /* 비어 있지 않음 — 그대로 둔다 */ } } throw new InstallError(4, `바꿔치기 실패 — 대상은 그대로: ${why}`) } // 이번 실행이 만든 빈 백업 폴더만 치운다
    // 실패 복구(O5 3차) — 옛 판을 제자리로 옮기기 **직전에도** 실제 경로를 확인한다. 스킬 폴더·백업 자리가 링크·정션으로 바뀌었으면 **옮기지 않고**(링크 너머에 놓지 않는다) 옛 판이 있는 곳만 알린다(코드 5)
    hook?.('before-restore')
    const lost = placeProblem(pl, { backup: true }) ?? (lst(pl.target) ? '대상 자리가 비어 있지 않음' : !plainDir(pl.backup.path) ? '백업으로 옮긴 옛 판이 진짜 폴더가 아님(링크·없음)' : null)
    if (lost) throw new InstallError(5, `바꿔치기 실패 + 되돌리지 않음(${lost} — 옮기지 않았다) — 옛 판은 ${slash(pl.backup.path)} 에 그대로 있다(경로를 확인한 뒤 손으로 ${slash(pl.target)} 로 되돌린다): ${why}`)
    try { move(pl.backup.path, pl.target, () => { const b = placeProblem(pl, { backup: true }); if (b) throw new Error(`${b} — 재시도 중 옮기지 않음`) }); try { rmdirSync(pl.backup.dir) } catch { /* 빈 폴더가 남아도 무해 */ } } catch (e2) { throw new InstallError(5, `바꿔치기 실패 + 되돌리기도 실패 — 옛 판은 ${slash(pl.backup.path)} 에 있다(손으로 ${slash(pl.target)} 로 되돌린다): ${why} / ${String(e2?.message ?? e2).split('\n')[0].slice(0, 120)}`) }
    throw new InstallError(4, `바꿔치기 실패 — 옛 판을 제자리로 되돌림: ${why}`)
  }
}

/** 쓰기 직전 실제 경로 확인 — 문제면 그 자리에서 멈춘다(코드 4 · 대상은 그대로). staging 을 주면 임시 폴더도 본다. */
function guardPlaces(pl, staging = null) { const bad = placeProblem(pl, { staging }); if (bad) throw new InstallError(4, `쓰기 직전 확인 — ${bad} — 대상은 그대로(링크 너머에 쓰지 않는다)`) }
/** 폴더 통째 복사(목록대로 · 이미 있는 파일은 덮어쓰지 않는다). */
function copyTree(from, to, files, each = null) {
  files.forEach((rel, i) => { each?.(i); mkdirSync(dirname(join(to, rel)), { recursive: true }); copyFileSync(join(from, rel), join(to, rel), constants.COPYFILE_EXCL) })
}
/** 설치(--apply). 반환 = { commit, target, backup, files } — 거부·실패는 InstallError. hook = swap 의 시험 자리. */
export function apply(pl, { hook = null } = {}) {
  if (pl.blockers.length) refuse(pl.blockers.join(' / '))
  const { src } = pl
  hook?.('before-lock')
  const lock = acquireLock(pl) // 다른 설치·되돌리기와 겹치지 않게(이미 있으면 여기서 거부 — 아무것도 안 바뀜) · 잠금을 만들기 직전에 실제 경로 확인
  let made = false
  try {
    guardPlaces(pl) // 임시 폴더를 만들기 전
    makeStaging(pl.staging); made = true // 못 만들면 그 경로를 지우지 않고 끝난다
    hook?.('before-copy')
    guardPlaces(pl, pl.staging) // 복사를 시작하기 전 — 스킬 폴더·임시 폴더가 그 사이 링크·정션으로 바뀌었으면 링크 너머에 복사하지 않는다
    copyTree(SRC, pl.staging, src.files, (i) => { if (i === 1) failPoint(pl, 'copy') })
    failPoint(pl, 'check')
    guardPlaces(pl, pl.staging) // 가져오기 확인이 스킬 폴더의 이웃을 읽기 전에도(12-21 sol)
    const bad = verifyTree(pl.staging, { files: src.files, from: SRC, imports: true, as: pl.target })
    if (bad.length) throw new InstallError(4, `새 판 확인 실패 — 대상은 그대로: ${bad.slice(0, 5).join(' / ')}`)
    guardPlaces(pl, pl.staging) // 설치 기록 파일을 쓰기 직전에도(O5 3차 확인 sol)
    writeFileSync(join(pl.staging, 'INSTALLED.json'), `${JSON.stringify({ schema: INSTALL_SCHEMA, commit: src.commit, at: pl.now.toISOString(), from: slash(SRC) }, null, 2)}\n`, { flag: 'wx' })
    swap(pl, pl.staging, hook) // 직전에 루프·실제 경로를 다시 확인한다
  } catch (e) {
    if (made) dropStaging(pl.staging) // 이번 실행이 만든 폴더만 치운다
    throw e instanceof InstallError ? e : new InstallError(4, `설치 도중 실패 — 대상은 그대로: ${String(e?.message ?? e).split('\n')[0].slice(0, 160)}`)
  } finally { releaseLock(pl, lock) }
  return { commit: src.commit, target: pl.target, backup: pl.tgt.kind === 'dir' ? pl.backup.path : null, files: src.files.length + 1 }
}

/** 되돌리기 재료(쓰기 0) — 백업 경로는 `~/.claude/skills.bak-…/orchestrator` 모양의 진짜 폴더만. */
export function planRollback(arg, { env = process.env, now = new Date() } = {}) {
  const { home, test } = homeOf(env); const p = pathsOf(home)
  if (typeof arg !== 'string' || !arg.trim()) throw new InstallError(2, '--rollback <백업 경로> 가 필요')
  const from = resolve(arg)
  const tgt = targetState(p.target); const loop = loopState(p.orchDir, now.getTime())
  const blockers = []
  if (basename(from) !== 'orchestrator' || !/^skills\.bak-/.test(basename(dirname(from))) || norm(dirname(dirname(from))) !== norm(p.claude)) blockers.push('백업 경로는 ~/.claude/skills.bak-…/orchestrator 모양이어야 함')
  else if (!plainDir(from)) blockers.push('백업 폴더가 없거나 링크임')
  else if (!lst(join(from, 'SKILL.md')) || !plainDir(join(from, 'scripts'))) blockers.push('백업 폴더가 총괄 스킬 모양이 아님(SKILL.md · scripts/ 없음)')
  if (!plainDir(p.skills)) blockers.push(`스킬 폴더가 없거나 링크임: ${slash(p.skills)}`)
  if (tgt.kind === 'link') blockers.push('대상(~/.claude/skills/orchestrator)이 링크·정션임 — 링크 너머를 바꾸지 않는다')
  if (tgt.kind === 'other') blockers.push('대상 자리에 폴더가 아닌 것이 있음')
  if (loop.running) blockers.push(`총괄 창 경보 루프가 도는 중(${loop.why}) — 창이 끝난 뒤(또는 다음 날 창 시작 전) 다시`)
  if (nodeTooOld()) blockers.push(nodeTooOld())
  const tag = `rollback-${tgt.installed ? tgt.installed.commit.slice(0, 9) : 'unknown'}`
  return { home, test, ...p, from, tgt, loop, blockers, staging: join(p.claude, stagingName('.orchestrator-install-rollback-', now)), backup: tgt.kind === 'dir' && plainDir(p.claude) ? backupPlace(p.claude, dayOf(now), tag) : null, now }
}
/**
 * 되돌리기(--rollback … --apply) — 지금 대상을 새 백업으로 빼고 **지정 백업의 사본**을 제자리로(지정 백업은 그대로 남는다).
 * 설치와 같은 잠금 · 같은 바꿔치기(직전 루프·실제 경로 재확인). 백업은 옮기지 않고 **스킬 폴더 밖 준비 폴더에 복사한 뒤 거기서** 확인한다(O5 2차 · 위치는 12-21 고침):
 *   모든 항목이 일반 파일·폴더(링크·정션 거부 — 링크 너머는 읽지 않는다) · 필수 파일 · 사본 = 백업(목록·내용 지문) · `.sh` 줄바꿈 · 문법 · 가져오기(설치될 자리에 있는 것처럼 풀어 이웃 스킬까지 확인된다).
 * 확인에서 걸리면 거부(코드 3 · 아무것도 안 바뀜 · 준비 폴더는 치운다).
 */
export function applyRollback(pl, { hook = null } = {}) {
  if (pl.blockers.length) refuse(pl.blockers.join(' / '))
  hook?.('before-lock')
  const lock = acquireLock(pl)
  let made = false
  try {
    const seen = walk(pl.from)
    if (seen.odd.length) refuse(`백업 확인 실패 — 아무것도 안 바꿈: 일반 파일·폴더가 아닌 것(링크·정션)이 있음: ${seen.odd.slice(0, 3).join(', ')}`)
    const files = seen.files.sort()
    guardPlaces(pl)
    makeStaging(pl.staging); made = true
    hook?.('before-copy')
    guardPlaces(pl, pl.staging) // 복사를 시작하기 전(설치와 같은 확인) + 되돌릴 백업도 여전히 진짜 폴더인가
    if (!plainDir(pl.from)) throw new InstallError(4, '되돌릴 백업 폴더가 링크·정션으로 바뀌었거나 없어짐 — 아무것도 안 바꿈')
    copyTree(pl.from, pl.staging, files)
    guardPlaces(pl, pl.staging) // 가져오기 확인이 스킬 폴더의 이웃을 읽기 전에도
    const bad = verifyTree(pl.staging, { files, from: pl.from, imports: true, as: pl.target })
    if (bad.length) refuse(`백업 확인 실패 — 아무것도 안 바꿈: ${bad.slice(0, 5).join(' / ')}`)
    swap(pl, pl.staging, hook)
  } catch (e) {
    if (made) dropStaging(pl.staging)
    throw e instanceof InstallError ? e : new InstallError(4, `되돌리기 도중 실패 — 대상은 그대로: ${String(e?.message ?? e).split('\n')[0].slice(0, 160)}`)
  } finally { releaseLock(pl, lock) }
  return { target: pl.target, backup: pl.tgt.kind === 'dir' ? pl.backup.path : null, from: pl.from }
}

// ── 명령줄 ────────────────────────────────────────────────────────────────────
const mb = (n) => `${(n / 1024).toFixed(0)}KB`
/** 설치·되돌리기 전에 👤 이 할 일(O5 3차 — 설치와 매일 보고 창의 루프 기동이 겹치는 것은 코드로 막지 않고 이 절차로 피한다 · 정본 = references/schedules.md 「설치」) */
export const BEFORE_NOTE = '먼저 할 일: 앱에서 「총괄 매일 보고」 예약을 끄고, 오늘 총괄 창이 열려 있으면 그 창을 닫은 뒤 설치(되돌리기)한다 → 끝나면 예약을 다시 켠다'
function describe(pl) {
  const s = pl.src; const t = pl.tgt
  return [
    `원본: ${slash(SRC)}${s.ok ? ` · 커밋 ${s.commit}${s.branch ? `(${s.branch})` : ''} · 파일 ${s.files.length}개 ${mb(s.bytes)}${s.dirty.length ? ` · ⚠ 미커밋 변경 ${s.dirty.length}건` : ''}` : ` · ⚠ ${s.why}`}`,
    `대상: ${slash(pl.target)} — ${t.kind === 'absent' ? '없음(첫 설치)' : t.kind === 'dir' ? `있음(${t.installed ? `설치된 커밋 ${t.installed.commit.slice(0, 9)} · ${t.installed.at ?? '시각 모름'}` : '설치 기록 INSTALLED.json 없음'})` : '⚠ 링크·폴더 아님'}${pl.test ? ' [시험용 가짜 홈]' : ''}`,
    `경보 루프: ${pl.loop.running ? `⚠ 도는 중(${pl.loop.why})` : `안 돎(${pl.loop.why})`}`,
    BEFORE_NOTE,
    ...(leftovers(pl).length ? [`⚠ 전에 중단된 설치가 남긴 임시 폴더 ${leftovers(pl).length}개(스킬 폴더 안의 것은 앱 스킬 목록에 잡힌다 — 다른 설치가 돌고 있지 않은지 본 뒤 손으로 지운다): ${leftovers(pl).join(' · ')}`] : []),
    `할 일(--apply 일 때만): 새 판 → ${slash(pl.staging)} 에 복사·확인${pl.backup ? ` → 옛 판을 ${slash(pl.backup.path)} 로 옮김` : ''} → 새 판을 대상 이름으로`,
  ]
}
export function main(argv, env = process.env) {
  const known = new Set(['--apply', '--rollback'])
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!known.has(a)) throw new InstallError(2, `모르는 인수: ${String(a).slice(0, 40)} — 사용: install-orch.mjs [--apply] | --rollback <백업 경로> [--apply] (대상은 못 바꾼다)`)
    if (Object.hasOwn(flags, a)) throw new InstallError(2, `${a} 를 두 번 줌`)
    if (a === '--rollback') { if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new InstallError(2, '--rollback <백업 경로> 가 필요'); flags[a] = argv[++i] } else flags[a] = true
  }
  const out = []
  if (flags['--rollback'] !== undefined) {
    const pl = planRollback(flags['--rollback'], { env })
    out.push(`되돌릴 백업: ${slash(pl.from)}`, `대상: ${slash(pl.target)} — ${pl.tgt.kind === 'absent' ? '없음' : pl.tgt.kind === 'dir' ? '있음' : '⚠ 링크·폴더 아님'}${pl.test ? ' [시험용 가짜 홈]' : ''}`, `경보 루프: ${pl.loop.running ? `⚠ 도는 중(${pl.loop.why})` : `안 돎(${pl.loop.why})`}`)
    if (!flags['--apply']) { out.push(BEFORE_NOTE, `할 일(--apply 를 붙일 때만): 백업을 ${slash(pl.staging)} 에 복사·확인 →${pl.backup ? ` 지금 대상 → ${slash(pl.backup.path)} ·` : ''} 사본을 대상 이름으로(지정 백업은 그대로 남는다)`, pl.blockers.length ? `⚠ 지금은 거부됨: ${pl.blockers.join(' / ')}` : '미리 보기 — 아무것도 바꾸지 않았다'); return { exit: 0, lines: out } }
    const r = applyRollback(pl)
    out.push(`✅ 되돌림 — ${slash(r.from)} 의 사본 → ${slash(r.target)}${r.backup ? ` · 직전 판은 ${slash(r.backup)}` : ''} · 지정 백업은 그대로 남아 있다`)
    return { exit: 0, lines: out }
  }
  const pl = plan({ env })
  out.push(...describe(pl))
  if (!flags['--apply']) { out.push(pl.blockers.length ? `⚠ 지금은 거부됨: ${pl.blockers.join(' / ')}` : '미리 보기 — 아무것도 바꾸지 않았다(설치하려면 --apply)'); return { exit: 0, lines: out } }
  const r = apply(pl)
  out.push(`✅ 설치 끝 — 커밋 ${r.commit.slice(0, 9)} · 파일 ${r.files}개 → ${slash(r.target)}`, r.backup ? `옛 판 백업: ${slash(r.backup)}  (되돌리기: node install-orch.mjs --rollback "${slash(r.backup)}" --apply)` : '옛 판 없음(첫 설치) — 되돌리기 = 대상 폴더를 스킬 폴더 밖으로 옮기기')
  return { exit: 0, lines: out }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let r
  try { r = main(process.argv.slice(2)) } catch (e) { r = { exit: e instanceof InstallError ? e.exit : 1, lines: [`${e instanceof InstallError && e.exit === 3 ? '거부' : '실패'} — ${e?.message ?? e}`] } }
  process.stdout.write(`${r.lines.join('\n')}\n`)
  process.exitCode = r.exit
}
