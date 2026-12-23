#!/usr/bin/env node
/**
 * orch-scan.mjs — 총괄(orchestrator) 상태 수집기 (O2 · 2026-12-20)
 *
 * LLM 0 · 외부 의존성 0 · Node 20 이상 · **파일 쓰기 0** — 결과 JSON 한 덩어리를 표준 출력으로만 낸다
 * (PLAN 10절 N9: 날짜별 metrics·관측 누적은 보고 창과 보험이 `~/.orchestrator/` 에 쓴다 · 이 스크립트는 쓰지 않는다).
 * 계획 = docs/briefs/orchestrator-2026-12-20/PLAN.md 5절 O2 · 10절 N7/N9/N11 · 12절 N7.
 *
 * 지키는 것
 *  - 경로는 orchestrator/projects.json 만 믿는다(환경변수 AUTO_* 무시) · clone ↔ state 짝을 매번 검증 · 어긋나면 그 프로젝트 전부 「모름」.
 *  - 총괄 폴더 = `~/.orchestrator` 고정. 시험만 환경변수 ORCH_TEST_DIR(alert-lib testRoot — alert-lib·orch-record 와 같은 규칙 하나)로 바꾼다.
 *  - 경보 기록(alerts.log)·needs-human.json 은 O4 와 **같은 판독기·검사기**(alert-lib readAlertLog · needs-human-lib readNeedsHuman)로 읽는다(두 곳의 판정이 달라지지 않게).
 *  - 러너·깃러너·클론·상태 폴더는 읽기만. git 은 읽기 명령만(GIT_ALLOWED) + GIT_OPTIONAL_LOCKS=0(색인 새로 쓰기 막음).
 *  - 러너 예약 작업(Windows 작업 스케줄러)은 **조회만**(`schtasks /query /tn <이름> /fo csv /v` · 15초 기한) — 켜기·끄기·만들기·지우기·실행 인수는 이 파일에 없다(O5).
 *    이름은 projects.json 의 `tasks.runner` · 조회 실패·시간 초과·없음·모르는 낱말은 전부 「모름」(꺼짐으로 치지 않는다).
 *  - 토큰·비밀값 파일은 열지 않는다(readGuard — 이름 규칙에 걸리면 읽기 자체를 거부).
 *  - 자료가 없거나 못 읽으면 0 이 아니라 { unknown: true, why } (「모름」).
 *  - 읽은 글(needs-human evidence·ask, 커밋 제목, STATUS.log 등)은 자료일 뿐 — 이 스크립트는 그 글로 아무것도 실행하지 않는다.
 *
 * 사용: node orch-scan.mjs [--config <projects.json>] [--project <id>] [--now <ISO>] [--days 7]
 *                          [--no-network] [--no-devstatus] [--no-schtasks] [--pretty]
 *   종료 코드: 0 = JSON 출력(일부 「모름」 포함 가능 · partial 칸) · 2 = 설정 파일 자체가 잘못됨(그래도 JSON 출력)
 */
import { readFileSync, statSync, readdirSync, openSync, readSync, closeSync, realpathSync } from 'node:fs'
import { execFile, execFileSync } from 'node:child_process'
import { join, resolve, dirname, basename, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { epicsDueForRetro, retroConfig } from '../../batch-24-multiAG/engine/epic-retro.mjs'
import { readNeedsHuman } from './needs-human-lib.mjs'
import { testRoot, loadConfig, readAlertLog, replaySends, receivedOf, pushesByDay } from './alert-lib.mjs'
import { IDLE } from './orch-report.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..')
const DEV_STATUS_SCAN = join(REPO, 'dev-status', 'scan.mjs')
export const SCHEMA = 'orch-scan/1'
export const WATCHDOG_STALE_MIN = 90 // 감시자는 30분마다 — 90분 넘게 새 줄이 없으면 「감시자 멈춤」
export const STALL_MIN = 180 // 감시자 lock-stale 기준(watchdog.mjs LOCK_STALE_MIN)과 같은 값 — 참고 사실로만 낸다
export const LOCK_DEAD_HB_MIN = 30 // 죽은 lock = pid 사망 + 심박 30분(watchdog.mjs:67)
export const NEEDS_HUMAN_STALE_MIN = 90
const H_MS = 3600000
const DEV_STATUS_TIMEOUT_MS = 300000 // 현황판 수집은 프로젝트당 수십 초~몇 분(Baroos 가 가장 큼 · 12-20 실측) — 급한 경보 판정엔 --no-devstatus
const SPRINT_REL = '_bmad-output/implementation-artifacts/sprint-status.yaml'
const ART_REL = '_bmad-output/implementation-artifacts'
const GIT_ALLOWED = new Set(['log', 'show', 'rev-list', 'rev-parse', 'ls-remote', 'merge-base', 'cat-file', 'config'])

export const U = (why) => ({ unknown: true, why })
export const isUnknown = (v) => !!v && typeof v === 'object' && v.unknown === true

// ── 비밀 파일 보호 ────────────────────────────────────────────────────────────
const SECRET_NAME = /(token|secret|oauth|credential|password|passwd|netrc|^id_(rsa|dsa|ecdsa|ed25519)|^keys?\.(json|txt)$|\.env($|\.)|\.(pem|key|p12|pfx|kdbx)$|api[-_]?key|^accounts?($|\.))/i
const SECRET_DIR = /^(\.ssh|\.gnupg|\.aws|\.azure|\.kube|accounts?|secrets?|a9(-copy)?)$/i
const realOr = (p) => { try { return realpathSync.native(p) } catch { return resolve(p) } }
let READ_ROOTS = null // scan() 이 정한다: 짝 검증을 통과한 clone·state + 총괄 폴더 — 그 밖(링크로 빠져나간 곳 포함)은 열지 않는다
export function setReadRoots(roots) { READ_ROOTS = roots ? roots.filter(Boolean).map((r) => norm(realOr(r))) : null }
/** 비밀값으로 보이는 이름·폴더, 허용 뿌리 밖 경로(실제 경로 기준)는 열기 전에 거부한다. */
export function readGuard(path) {
  const segs = norm(path).split('/')
  if (SECRET_NAME.test(basename(String(path))) || segs.slice(0, -1).some((x) => SECRET_DIR.test(x))) throw Object.assign(new Error(`비밀값 파일로 보이는 이름이라 읽지 않음: ${basename(path)}`), { code: 'ESECRET' })
  if (READ_ROOTS) {
    const real = norm(realOr(path))
    if (!READ_ROOTS.some((r) => real === r || real.startsWith(`${r}/`))) throw Object.assign(new Error(`검증된 폴더 밖이라 읽지 않음: ${basename(path)}`), { code: 'ESCOPE' })
  }
}
const readText = (p) => { readGuard(p); return readFileSync(p, 'utf8').replace(/^\uFEFF/, '') }
const readJson = (p) => JSON.parse(readText(p))
const statOrNull = (p) => { try { return statSync(p) } catch { return null } }
/** 큰 일지의 끝만 읽는다(읽기 전용 핸들). */
function tailText(p, bytes = 65536) {
  readGuard(p)
  const st = statSync(p)
  const len = Math.min(bytes, st.size)
  const fd = openSync(p, 'r')
  try {
    const buf = Buffer.alloc(len)
    readSync(fd, buf, 0, len, st.size - len)
    let s = buf.toString('utf8')
    if (len < st.size) s = s.slice(s.indexOf('\n') + 1) // 잘린 첫 줄 버림
    return s
  } finally { closeSync(fd) }
}
/** 폴더 읽기 — 없음(absent)과 못 읽음(error)을 가른다(못 읽은 대기열을 0건으로 보이지 않게). */
function listDirStrict(p) {
  try { readGuard(p); return { entries: readdirSync(p, { withFileTypes: true }) } } catch (e) { return e?.code === 'ENOENT' ? { absent: true } : { error: `${e?.code ?? ''} ${e?.message ?? e}`.trim().slice(0, 120) } }
}
/** 일지 끝에서부터 fromDay 이전 줄이 나올 때까지 거슬러 읽는다(최대 maxBytes) — covered = 기간 전체를 덮었나. */
export function tailSince(p, fromDay, lineDay, maxBytes = 32 * 1024 * 1024) {
  readGuard(p)
  const size = statSync(p).size
  let bytes = Math.min(256 * 1024, size)
  for (;;) {
    const text = tailText(p, bytes)
    const first = text.split('\n').map(lineDay).find((d) => d)
    if (bytes >= size) return { text, covered: true }
    if (first && first < fromDay) return { text, covered: true }
    if (bytes >= maxBytes) return { text, covered: false }
    bytes = Math.min(bytes * 4, size, maxBytes)
  }
}
const dayAtStart = (l) => /^\[?(\d{4}-\d{2}-\d{2})/.exec(l)?.[1] ?? null
const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
const ageMin = (ms, now) => Math.round(((now - ms) / 60000) * 10) / 10

// ── git (읽기 명령만) ──────────────────────────────────────────────────────────
// 자식 프로세스(git · dev-status) 환경 = 허용 목록만(AUTO_*·GIT_TRACE*·GIT_DIR 같은 상속 차단) + 쓰기를 막는 git 설정을 환경으로 주입
// (GIT_CONFIG_COUNT 는 dev-status 가 부르는 git 에도 걸린다 · GIT_NO_LAZY_FETCH = 부분 클론의 자동 객체 가져오기 끔).
const ENV_KEEP = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMW6432|COMMONPROGRAMFILES(\(X86\))?|COMMONPROGRAMW6432|NUMBER_OF_PROCESSORS|PROCESSOR_[A-Z_]+|OS|USERNAME|USERDOMAIN|COMPUTERNAME|LANG|TERM|GH_CONFIG_DIR|XDG_CONFIG_HOME)$/i
const GIT_SAFE_CONFIG = [
  ['core.fsmonitor', 'false'], ['core.untrackedCache', 'false'], ['gc.auto', '0'], ['maintenance.auto', 'false'], ['credential.interactive', 'never'],
  ['trace2.normalTarget', '0'], ['trace2.eventTarget', '0'], ['trace2.perfTarget', '0'],
]
export const GIT_ENV = (() => {
  const e = {}
  for (const [k, v] of Object.entries(process.env)) if (ENV_KEEP.test(k)) e[k] = v
  Object.assign(e, { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C.UTF-8', GIT_CONFIG_COUNT: String(GIT_SAFE_CONFIG.length) })
  GIT_SAFE_CONFIG.forEach(([k, v], i) => { e[`GIT_CONFIG_KEY_${i}`] = k; e[`GIT_CONFIG_VALUE_${i}`] = v })
  return e
})()
const noCreds = (s) => String(s ?? '').replace(/(https?:\/\/)[^/@\s]+@/gi, '$1***@')
export function git(cwd, args, { timeout = 15000, input } = {}) {
  if (!GIT_ALLOWED.has(args[0])) throw new Error(`읽기 명령이 아닌 git 호출 거부: ${args[0]}`)
  const o = { cwd, env: GIT_ENV, timeout, windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 }
  return input === undefined ? execFileSync('git', args, { ...o, encoding: 'utf8' }) : execFileSync('git', args, { ...o, input }) // input 이 있으면 Buffer 로 받는다
}
/** 여러 「커밋:경로」 내용을 git 한 번에(cat-file --batch · 읽기 전용) — 없으면 null. */
export function gitBlobs(cwd, specs) {
  if (!specs.length) return []
  const buf = git(cwd, ['cat-file', '--batch'], { input: specs.join('\n') + '\n', timeout: 60000 })
  const out = []; let pos = 0
  for (let i = 0; i < specs.length; i++) {
    const nl = buf.indexOf(10, pos); const head = buf.subarray(pos, nl).toString('utf8'); pos = nl + 1
    const m = /^[0-9a-f]+ \w+ (\d+)$/.exec(head)
    if (!m) { out.push(null); continue } // 「… missing」
    const size = Number(m[1]); out.push(buf.subarray(pos, pos + size).toString('utf8')); pos += size + 1
  }
  return out
}
function gitAsync(cwd, args, { timeout = 20000 } = {}) {
  if (!GIT_ALLOWED.has(args[0])) return Promise.reject(new Error(`읽기 명령이 아닌 git 호출 거부: ${args[0]}`))
  return new Promise((res, rej) => execFile('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', timeout, windowsHide: true }, (err, out) => (err ? rej(err) : res(out))))
}
const short = (s) => (typeof s === 'string' ? s.slice(0, 9) : s)

// ── 날짜(이 PC 지역 시각 기준) ─────────────────────────────────────────────────
const pad = (n) => String(n).padStart(2, '0')
export const localDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
const endOfLocalDay = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, 23, 59, 59, 999) }
const daysBack = (nowMs, n) => { const out = []; const base = new Date(nowMs); for (let i = n; i >= 0; i--) out.push(localDay(new Date(base.getFullYear(), base.getMonth(), base.getDate() - i).getTime())); return out }

// ── 상태표 ────────────────────────────────────────────────────────────────────
/** 스토리 줄 → 키별 마지막 상태(epic-retro.epicsDueForRetro 와 같은 줄 규칙). */
export function parseSprint(text) {
  const stories = new Map(); const retro = new Map()
  for (const line of String(text).split('\n')) {
    const s = /^ {2}((\d+)-\d+[^:]*): *([^\s#]+)/.exec(line)
    if (s) { stories.set(s[1], { epic: Number(s[2]), status: s[3] }); continue }
    const r = /^ {2}epic-(\d+)-retrospective: *([^\s#]+)/.exec(line)
    if (r) retro.set(Number(r[1]), r[2])
  }
  return { stories, retro }
}
export function statusCounts(text) {
  const c = {}
  for (const { status } of parseSprint(text).stories.values()) c[status] = (c[status] ?? 0) + 1
  return c
}

/**
 * 날짜별 완료 수(diff) = **그날 안에 done 으로 바뀐 스토리 키 수** — 이웃한 두 상태표 커밋을 차례로 견줘 센다(하루 끝 값끼리만 견주면 done→review→done 이 0 으로 사라진다). 같은 키는 하루에 한 번만 · 되돌아간 스토리는 완료를 깎지 않는다.
 * 커밋 = HEAD 의 **첫 부모 줄기**(--first-parent)뿐. 합쳐진 옆 갈래의 옛 상태표는 보지 않는다(👤 12-23 — Baroos 12-21 이 637 로 읽혀 -298·+298 이 나온 결함).
 * 사이에 못 읽는 상태표가 끼면 건너뛰고 **그 앞뒤의 읽을 수 있는 것끼리** 견준다. 새로 끝난 것이 있는데 어느 날 것인지 가릴 수 없으면(못 읽은 것이 다른 날에 걸침 · 커밋 시계가 거꾸로 감)
 *   걸친 날을 모두 「모름」으로 둔다 — 완료가 없던 날을 +1 로 만들지 않는다. 앞에 읽을 수 있는 상태표가 없거나, 뒤에 읽을 수 있는 것이 없는 못 읽은 날도 「모름」.
 */
export function doneByDay(clone, nowMs, days) {
  const list = daysBack(nowMs, days + 1) // 첫날 = 기준값 · 그다음 완결 days 일 + 오늘
  const sinceMs = endOfLocalDay(list[0]).getTime() - 30 * 86400000
  let hist = []
  try {
    hist = git(clone, ['log', '--first-parent', '--format=%H %ct', `--since=${new Date(sinceMs).toISOString()}`, 'HEAD', '--', SPRINT_REL]).split('\n').filter(Boolean).map((l) => { const [sha, ct] = l.split(' '); return { sha, at: Number(ct) * 1000 } }).filter((h) => h.at <= nowMs)
  } catch (e) {
    // 목록을 못 읽었는데 창 밖 옛 커밋으로 채우면 차이가 0 으로 보인다 — 전부 「모름」
    const why = U(`git log 실패: ${String(e.message).split('\n')[0].slice(0, 100)}`)
    return { diff: Object.fromEntries(list.slice(1).map((d) => [d, why])), avgFullDays: why, daysKnown: 0 }
  }
  const doneOf = (blob) => {
    if (blob === null) return U('그 커밋에 상태표 없음')
    const { stories } = parseSprint(blob)
    return stories.size ? new Set([...stories].filter(([, s]) => s.status === 'done').map(([k]) => k)) : U('그 커밋의 상태표에 스토리 줄 0(구조 이상)') // 빈·깨진 상태표를 done 0 으로 읽지 않는다
  }
  const readDone = (part) => { try { return gitBlobs(clone, part.map((h) => `${h.sha}:${SPRINT_REL}`)).map(doneOf) } catch (e) { return part.map(() => U(`cat-file 실패: ${e.message.split('\n')[0]}`)) } }
  let base = hist.findIndex((h) => h.at <= endOfLocalDay(list[0]).getTime()) // 기준값 = 첫날 끝 이전 마지막 커밋(못 읽으면 그 앞의 읽을 수 있는 것)
  while (base >= 0 && base < hist.length - 1 && isUnknown(readDone([hist[base]])[0])) base++
  const chain = (base < 0 ? hist : hist.slice(0, base + 1)).reverse() // 옛 것 → 새 것
  if (base < 0) { // 창(30일) 안에 기준값이 없으면 그보다 앞의 마지막 커밋
    let older = ''
    try { older = git(clone, ['rev-list', '--first-parent', '-1', `--before=${new Date(sinceMs).toISOString()}`, 'HEAD', '--', SPRINT_REL]).trim() } catch { older = '' }
    if (older) chain.unshift({ sha: older, at: sinceMs })
  }
  const finished = {}; const unsure = new Set() // 날짜 → 그날 done 으로 바뀐 키(Set) · 가릴 수 없는 날
  let prev = null; let gap = []; let top = 0 // 마지막으로 읽은 done 키 · 그 뒤 못 읽은 상태표의 날들 · 지금까지 가장 늦은 커밋 시각
  for (let i = 0; i < chain.length; i += 50) { // 상태표가 커서 50개씩 읽는다
    const part = chain.slice(i, i + 50); const sets = readDone(part)
    part.forEach((h, j) => {
      const cur = sets[j]; const days2 = [...new Set([...gap, localDay(h.at), ...(h.at < top ? [localDay(top)] : [])])] // 이 바뀜이 걸칠 수 있는 날
      top = Math.max(top, h.at); h.bad = isUnknown(cur)
      if (h.bad) { gap = days2; return }
      const added = prev && [...cur].filter((k) => !prev.has(k))
      if (added && days2.length === 1) { finished[days2[0]] ??= new Set(); for (const k of added) finished[days2[0]].add(k) } else if (!added || added.length) for (const d of days2) unsure.add(d)
      prev = cur; gap = []
    })
  }
  for (const d of gap) unsure.add(d)
  const diff = {}
  for (let i = 1; i < list.length; i++) {
    const day = list[i]
    diff[day] = !chain.some((h) => !h.bad && h.at <= endOfLocalDay(list[i - 1]).getTime()) ? U('그날 이전에 읽을 수 있는 상태표 없음') : unsure.has(day) ? U('못 읽는 상태표나 거꾸로 간 커밋 시각 때문에 그날 완료를 가릴 수 없음') : finished[day]?.size ?? 0
  }
  const nums = Object.values(diff).filter((v) => typeof v === 'number')
  const full = list.slice(1, -1).map((d) => diff[d]).filter((v) => typeof v === 'number') // 오늘(진행 중) 뺀 완결 일
  return { diff, avgFullDays: full.length ? Math.round((full.reduce((s, v) => s + v, 0) / full.length) * 10) / 10 : U('완결된 날 자료 없음'), daysKnown: nums.length }
}

// ── 감시자 판정(감시자 자신의 일지) ─────────────────────────────────────────────
export function readWatchdog(state, nowMs) {
  const p = join(state, 'watchdog.log')
  const st = statOrNull(p)
  if (!st) return { status: 'unknown', ...U('watchdog.log 없음') }
  const lines = tailText(p, 256 * 1024).split('\n')
  // 마지막 「판정」 줄과 같은 회차(같은 시각 · 바로 앞)의 「진단」 줄만 짝짓는다
  let verdict = null; let verdictAt = null; let diag = null; let diagAt = null
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\] (판정|진단) — (.*)$/.exec(lines[i])
    if (!m) continue
    if (!verdict) { if (m[2] === '판정') { verdict = m[3].trim(); verdictAt = m[1] } continue }
    if (m[2] === '진단' && m[1] === verdictAt) { diag = m[3]; diagAt = m[1] }
    break
  }
  const logAge = ageMin(st.mtimeMs, nowMs)
  const vMs = verdictAt ? new Date(verdictAt.replace(' ', 'T')).getTime() : NaN // 감시자 일지 시각 = 이 PC 지역 시각
  const verdictAge = Number.isFinite(vMs) ? ageMin(vMs, nowMs) : null
  const task = diag ? (/task=([^(\s]+)/.exec(diag)?.[1] ?? null) : null
  return {
    // 판정 줄 자체가 90분 넘게 새로 안 생기면 「감시자 멈춤」(일지에 다른 줄만 계속 쌓여도)
    status: verdictAge === null ? (logAge > WATCHDOG_STALE_MIN ? 'watchdog-stopped' : 'no-verdict') : verdictAge > WATCHDOG_STALE_MIN ? 'watchdog-stopped' : 'reporting',
    verdict: verdict ?? U('판정 줄 없음'), verdictAt: verdictAt ?? null, verdictAgeMin: verdictAge ?? U('판정 시각 모름'), logAgeMin: logAge,
    task: task ?? U('같은 회차 진단 줄에 task 없음'),
    stopNote: diag ? (/\*\*중단\(exit \d+\)\*\*: (.*)$/.exec(diag)?.[1]?.slice(0, 160) ?? null) : null,
    diagAt,
  }
}

// ── 살아 있음 재료(참고 사실 · 판정은 감시자 몫) ─────────────────────────────────
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return 'unknown'
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'ESRCH' ? false : 'unknown' }
}
export function readLiveness(state, nowMs, { checkPid = true } = {}) {
  const out = {}
  const lockP = join(state, 'runner.lock')
  let lockSt = null // 없음(ENOENT)만 「lock 없음」 — 그 밖 조회 오류는 「모름」(정지로 치지 않는다)
  try { lockSt = statSync(lockP) } catch (e) { if (e?.code !== 'ENOENT') lockSt = U(`runner.lock 조회 실패: ${e?.code ?? '오류'}`) }
  if (lockSt === null) out.lock = { present: false }
  else if (isUnknown(lockSt)) out.lock = lockSt
  else {
    try {
      const l = readJson(lockP)
      const hb = Date.parse(l.hb ?? l.at)
      const alive = checkPid ? pidAlive(Number(l.pid)) : 'unknown'
      const hbAge = Number.isFinite(hb) ? ageMin(hb, nowMs) : null
      out.lock = { present: true, pid: l.pid ?? null, pidAlive: alive, hbAt: Number.isFinite(hb) ? new Date(hb).toISOString() : null, hbAgeMin: hbAge ?? U('심박 시각 없음'), dead: alive === false && hbAge !== null && hbAge > LOCK_DEAD_HB_MIN } // hbAt = 원본 시각(보고 창이 보고 시각으로 다시 잰다)
    } catch (e) { out.lock = { present: true, ...U(`runner.lock 읽기 실패: ${e.message}`) } }
  }
  const sl = statOrNull(join(state, 'slots.log'))
  out.slotsAgeMin = sl ? ageMin(sl.mtimeMs, nowMs) : U('slots.log 없음')
  out.stalledOver180 = sl ? out.slotsAgeMin > STALL_MIN : U('slots.log 없음')
  const gp = join(state, 'gap-apply.disabled.json')
  let gapSt = null // 없음(ENOENT)만 「틈 적용 표식 없음」 — 그 밖 조회 오류는 「모름」(표식이 있는데 못 본 것을 「없음」으로 읽어 정지 조건 ③ 이 통과하지 않게 · O5 2차)
  try { gapSt = statSync(gp) } catch (e) { if (e?.code !== 'ENOENT') gapSt = U(`gap-apply.disabled.json 조회 실패: ${e?.code ?? '오류'}`) }
  if (isUnknown(gapSt)) out.gapApply = gapSt
  else if (gapSt) {
    try { const g = readJson(gp); const dl = Date.parse(g.deadline); out.gapApply = { phase: g.phase ?? null, at: g.at ?? null, deadline: g.deadline ?? null, overdue: Number.isFinite(dl) ? dl < nowMs : U('deadline 모름') } } catch (e) { out.gapApply = U(`gap-apply.disabled.json 읽기 실패: ${e.message}`) }
  } else out.gapApply = { phase: 'none' }
  // 유지보수 잠금(O5 3차) — 러너 쪽 도구(틈 적용 gap-apply.sh · 감시자의 예약 되살리기)가 **예약·끔 표식을 만지는 동안** 쥐는 잠금 파일들.
  //   이름은 러너 스크립트에서 읽었다(batch-24-multiAG/ops/gap-apply.sh `MLOCK`·`LAUNCH`·`$MLOCK.reclaim` · engine/watchdog.mjs `MLOCK`).
  //   하나라도 있으면 「누가 예약을 만지는 중」 — 주인이 살았는지는 여기서 가리지 않는다(죽은 잠금이 남아 있어도 정지로 단정하지 않는 안전한 쪽 · 정리는 러너 쪽 몫).
  //   없음(ENOENT)만 「없음」 · 그 밖 조회 오류는 「모름」.
  const held = []; let maintErr = null
  for (const name of MAINT_LOCKS) { try { statSync(join(state, name)); held.push(name) } catch (e) { if (e?.code !== 'ENOENT') maintErr = `${name} 조회 실패: ${e?.code ?? '오류'}` } }
  out.maintLock = held.length ? { present: true, names: held } : maintErr ? U(maintErr) : { present: false, names: [] }
  return out
}
/** 러너 상태 폴더의 유지보수 잠금 파일 이름(읽기만 — 있는지만 본다). */
export const MAINT_LOCKS = ['gap-apply.lock', 'gap-apply.lock.reclaim', 'gap-apply.launch']

// ── 러너 예약 작업(Windows 작업 스케줄러 · 조회만 · O5) ─────────────────────────
// 감시자 진단 줄의 task=… 는 감시자가 마지막으로 돈 때의 값이다 — 예약을 다시 켠 직후(runner.lock 이 아직 없을 때)에는 옛 「Disabled」가 남는다(5차 sol high).
// 그래서 「러너 정지」 판정 재료로 예약 상태를 **지금 직접** 읽는다. 읽는 것은 projects.json 의 tasks.runner(러너 예약) 하나 — 감시자 예약(tasks.watchdog)은 구분용 이름일 뿐 조회하지 않는다.
export const TASK_QUERY_TIMEOUT_MS = 15000
const TASK_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/ // 폴더 구분·따옴표·옵션 글자 없음(인수 하나로만 넘긴다 · 셸 없음)
const TASK_ON = new Set(['enabled', '사용']); const TASK_OFF = new Set(['disabled', '사용 안 함', '사용 안함']) // 「예약된 작업 상태」 칸(영문·한글 Windows)
// 「상태」 칸 — **아는 낱말만** 실행/비실행으로 인정한다(O5 2차). 대기(queued)는 곧 도는 것이라 실행 쪽(= 정지 아님)으로 둔다 · 그 밖 낯선 낱말은 모름.
const TASK_RUNNING = new Set(['running', '실행 중', 'queued', '대기 중'])
const TASK_IDLE = new Set(['ready', '준비', 'disabled', '사용 안 함', '사용 안함'])
/** 조회 인수 — 여기서만 만든다(/query 뿐). 이름 모양이 틀리면 예외. */
export function taskQueryArgs(name) {
  if (typeof name !== 'string' || !TASK_NAME.test(name)) throw new Error('예약 작업 이름 모양이 아님')
  return ['/query', '/tn', name, '/fo', 'csv', '/v']
}
/** 실제 조회(읽기 전용) → 표준 출력(Buffer). 없는 작업·권한 문제 = 종료 코드≠0 예외 · 15초를 넘기면 끊는다. */
function schtasksQuery(name) {
  if (process.platform !== 'win32') throw Object.assign(new Error('Windows 가 아님(예약 작업 없음)'), { code: 'ENOTWIN' })
  const exe = join(process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows', 'System32', 'schtasks.exe')
  return execFileSync(exe, taskQueryArgs(name), { env: Object.fromEntries(Object.entries(process.env).filter(([k]) => ENV_KEEP.test(k))), timeout: TASK_QUERY_TIMEOUT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 4 * 1024 * 1024 })
}
/** 콘솔 출력 → 글. UTF-8 로 안 읽히면 한국어 Windows 콘솔(CP949)로 읽는다. */
function decodeConsole(buf) {
  if (typeof buf === 'string') return buf
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf) } catch { /* CP949 */ }
  try { return new TextDecoder('euc-kr').decode(buf) } catch { return Buffer.from(buf).toString('latin1') }
}
function csvRow(line) {
  const out = []; let cur = ''; let q = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (q) { if (c !== '"') cur += c; else if (line[i + 1] === '"') { cur += '"'; i++ } else q = false } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = '' } else cur += c
  }
  out.push(cur)
  return out
}
/**
 * `schtasks /query /tn <이름> /fo csv /v` 출력 → { enabled, running, status, nextRun, lastRun, lastResult } 또는 「모름」.
 * 열 **자리**로 읽는다(머리글은 Windows 언어마다 다르다): 1 작업 이름 · 2 다음 실행 · 3 상태 · 5 마지막 실행 · 6 마지막 결과 · 11 예약된 작업 상태(사용/사용 안 함).
 * 트리거가 여럿이면 줄도 여럿이다 — 한 줄이라도 「사용」이면 켜짐 · 전부 「사용 안 함」일 때만 꺼짐 · 모르는 낱말이 섞이면 모름.
 * 실행 여부(running)도 같다(O5 2차): 한 줄이라도 아는 「실행」 낱말이면 실행 중 · 전부 아는 「비실행」 낱말일 때만 실행 안 함 · **낯선 상태 낱말이 섞이면 모름**.
 * 빈 결과 · 머리글만 있음 · **열 수가 머리글과 다른 줄이 하나라도 있음** = 통째로 모름(그 줄을 버리고 남은 줄만으로 「꺼짐」이라 하지 않는다).
 * 시각·상태 글은 운영체제가 낸 표시용 글이다(판정에는 enabled·running 만 쓴다).
 */
export function parseTaskCsv(text, name) {
  const rows = String(text ?? '').split(/\r?\n/).filter((l) => l.trim()).map(csvRow)
  if (rows.length < 2 || rows[0].length < 12) return U('예약 조회 결과 모양이 다름(줄·열 수)')
  const head = rows[0]; const word = (v) => String(v ?? '').trim().toLowerCase()
  if (rows.slice(1).some((r) => r.length !== head.length)) return U('예약 조회 결과에 열 수가 다른 줄이 있음')
  const mine = rows.slice(1).filter((r) => r[1] !== head[1])
  if (!mine.length || mine.some((r) => word(r[1]).replace(/^\\+/, '') !== name.toLowerCase())) return U('예약 조회 결과가 그 작업의 것이 아님')
  const on = mine.map((r) => (TASK_ON.has(word(r[11])) ? true : TASK_OFF.has(word(r[11])) ? false : null))
  const run = mine.map((r) => (TASK_RUNNING.has(word(r[3])) ? true : TASK_IDLE.has(word(r[3])) ? false : null))
  const show = (v) => String(v ?? '').replace(/[^\p{L}\p{N} :./-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40)
  return {
    enabled: on.includes(true) ? true : on.every((x) => x === false) ? false : U('「예약된 작업 상태」 칸이 모르는 낱말'),
    running: run.includes(true) ? true : run.every((x) => x === false) ? false : U('「상태」 칸이 모르는 낱말'),
    status: show(mine[0][3]), nextRun: show(mine[0][2]), lastRun: show(mine[0][5]), lastResult: show(mine[0][6]),
  }
}
/**
 * 러너 예약 상태. cfg = clone 의 auto.config.json(짝 검증이 읽은 것) · query = 조회 함수(시험은 가짜를 넣는다 · null = 조회 끔).
 * 이름은 러너 설정이 가리키는 이름(감시자가 보는 이름 = watchdog.runnerTask 또는 <project>-auto-slots)과 같아야 한다 — 다른 프로젝트의 꺼진 예약을 이 러너의 것으로 읽지 않게.
 */
export function readSchedule(p, cfg, query) {
  const name = p?.tasks?.runner
  const one = (v) => ({ runner: v })
  if (typeof name !== 'string' || !TASK_NAME.test(name)) return one(U('projects.json 에 러너 예약 이름(tasks.runner) 없음·모양 다름'))
  if (name === p.tasks.watchdog) return one(U('projects.json 의 러너 예약 이름이 감시자 예약 이름과 같음'))
  const want = typeof cfg?.watchdog?.runnerTask === 'string' ? cfg.watchdog.runnerTask : `${cfg?.project}-auto-slots`
  if (want !== name) return one(U('projects.json 의 러너 예약 이름 ≠ 러너 설정이 가리키는 예약 이름'))
  if (!query) return one(U('--no-schtasks')) // 일부러 끈 조회(옵션 · 시험 모드 · 보험 집계) — 보고의 「모름」 수에는 안 센다(그래도 정지 판정에는 모름이다)
  let raw
  try { raw = query(name) } catch (e) { return one(U(e?.code === 'ETIMEDOUT' || e?.killed ? `예약 조회 시간 초과(${TASK_QUERY_TIMEOUT_MS / 1000}초)` : `예약 조회 실패(없는 작업·권한 · ${e?.code === 'ENOTWIN' ? 'Windows 아님' : `exit ${e?.status ?? '?'}`})`)) }
  const r = parseTaskCsv(decodeConsole(raw), name)
  return one(isUnknown(r) ? r : { task: name, ...r })
}

// ── needs-human 읽기 ─────────────────────────────────────────────────────────
// O4(alert-lib)와 **같은 검사기**(needs-human-lib readNeedsHuman — 생산자·버전·형식·항목 규칙)로 읽는다:
//   O4 가 「읽기 오류」로 보는 파일을 여기서 「빈 항목 = 정상」으로 읽어 소진 판정이 나가지 않게(2차 astra high).
//   prev(비교 기준)는 넘기지 않는다 — orch-scan 은 상태를 저장하지 않는다. 반환은 그 결과의 부분집합(status·stale·ageMin·writtenAt·items·errors).
export function readNeedsHumanLocal(path, { now = Date.now(), project = null } = {}) {
  readGuard(path) // 비밀 이름·검증된 폴더 밖이면 열지 않는다(검사기는 파일을 직접 연다)
  const r = readNeedsHuman(path, { now, project })
  return { status: r.status, stale: r.stale, ageMin: r.ageMin, writtenAt: r.writtenAt, items: r.items.map((x) => ({ ...x, evidence: x.evidence.slice(0, 300), ask: x.ask.slice(0, 300) })), errors: r.errors }
}

// ── 편성기 관측(E0 의 human-gates.log.jsonl) ───────────────────────────────────
/** 유효 관측 = rehearsal:false ∧ validation 'ok' ∧ keylessErrors 0 ∧ batches 숫자 (PLAN 12절 N7 · E0 형식 메모).
 *  칸 이름 = E0 의 writeHumanGates 기록(at·runId·rehearsal·validation('ok'|'fail'|'missing')·validationErrors·keylessErrors·batches·picked·excluded).
 *  건너뛰는 것은 **명시적 N7 제외 사유 셋뿐**(리허설 · validation 이 정해진 실패값 fail/missing · 키 없는 오류 > 0). 그 밖의 형식 이상
 *  (runId 없음 · 모르는 validation 값 · 필수 칸 자료형 이상)은 전부 「손상」 = 판정 보류(2차 sol·astra high). 칸 모양 검사가 제외 사유보다 먼저다. */
const VALIDATION_VALUES = new Set(['ok', 'fail', 'missing']) // E0 writeHumanGates 가 쓰는 값 전부
const clsOk = (v) => v === undefined || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.trim() !== '') // 엔진 값 = 1·2·3·'scope'·'other' 또는 생략
export function validObservation(o) {
  const skip = (why) => ({ ok: false, why }) // N7 로 빼는 줄(리허설·검증 실패·키 없는 오류) — 판정에서 그냥 뺀다
  const dmg = (why) => ({ ok: false, why, damaged: true }) // 판독 불가 — 판정에 필요한 구간에 있으면 「바닥」·완료 단계를 보류한다
  if (!o || typeof o !== 'object' || Array.isArray(o)) return dmg('줄이 객체가 아님')
  if (typeof o.rehearsal !== 'boolean') return dmg('rehearsal 칸 없음')
  if (typeof o.runId !== 'string' || !o.runId.trim()) return dmg('runId 없음') // 어느 편성의 기록인지 모르는 줄은 관측으로 치지 않는다
  if (typeof o.validation !== 'string') return dmg('validation 칸 없음')
  if (!VALIDATION_VALUES.has(o.validation)) return dmg('모르는 validation 값') // 모르는 값을 「검증 실패」로 여겨 조용히 건너뛰지 않는다
  if (o.rehearsal) return skip('리허설')
  if (o.validation !== 'ok') return skip(`validation 「${o.validation}」`)
  if (!Number.isInteger(o.keylessErrors) || o.keylessErrors < 0) return dmg('키 없는 오류 수 모름') // null 을 0 으로 읽지 않는다
  if (o.keylessErrors !== 0) return skip(`키 없는 오류 ${o.keylessErrors}`)
  if (typeof o.batches !== 'number') return dmg('배치 수 모름(대기열 파일 못 읽음)') // E0 형식 메모: batches null = 유효 관측 아님
  if (!Number.isFinite(Date.parse(o.at))) return dmg('at 없음')
  if (!Number.isInteger(o.picked) || o.picked < 0) return dmg('picked 칸 없음·숫자 아님')
  if (!Array.isArray(o.excluded) || o.excluded.some((e) => !e || typeof e !== 'object' || Array.isArray(e))) return dmg('excluded 칸 없음·배열 아님') // 빠진 칸을 「제외 0건」으로 읽지 않는다
  if (o.excluded.some((e) => !clsOk(e.cls))) return dmg('excluded 의 cls 칸 자료형 이상') // null·참거짓·객체를 글자로 바꿔 세지 않는다
  return { ok: true }
}
/**
 * 「할 일 없음」 재료(👤 12-23) — 최근 IDLE.windowH 시간에 뽑은 수·배치 수가 모두 0 인 편성이 이어진 최대 횟수. 유효 관측(N7 · 바닥·완료 단계 재료)과 **따로** 센다:
 *   검증에서 뺀 스토리가 있는 편성(validation 'fail')도 뽑은 수는 사실이라 쓴다. 리허설 · 'missing' · 키 없는 오류 > 0 은 건너뛴다(연속을 끊지도 잇지도 않는다) · 똑같이 겹쳐 적힌 줄은 한 번만.
 *   읽지 못하는 줄(깨진 JSON·칸 이상·미래 시각·같은 runId 인데 다른 내용)은 연속을 끊는다 — 그 뒤에 읽히는 편성이 없으면 마지막 편성도 모름(lastPicked null).
 * → { zeroRun, from, to, lastPicked, lastAt, runs } 또는 「모름」(24시간 안에 쓸 줄이 없음). runs = 편성 0 이 이어진 묶음별 시각 — 보고기가 **보고 시각**의 24시간 창으로 다시 센다(수집 뒤 창 밖으로 나간 편성은 빠진다).
 */
export function idleRun(text, nowMs) {
  const seen = new Map(); let run = null; let best = null; let last = null; const runs = []
  const broken = () => { run = null; if (last) last = { ...last, picked: null } }
  for (const raw of String(text).split('\n')) {
    const line = raw.trim(); if (!line) continue
    let o; try { o = JSON.parse(line) } catch { broken(); continue }
    const at = Date.parse(o?.at)
    if (Number.isFinite(at) && at < nowMs - IDLE.windowH * H_MS) continue
    if (o?.rehearsal === true || o?.validation === 'missing') continue
    if (typeof o?.runId === 'string' && o.runId) { const was = seen.get(o.runId); if (was === line) continue; if (was !== undefined) { broken(); continue } seen.set(o.runId, line) }
    const count = (v) => Number.isInteger(v) && v >= 0
    if (o?.rehearsal !== false || !VALIDATION_VALUES.has(o.validation) || !o.runId || typeof o.runId !== 'string' || !count(o.keylessErrors) || !Number.isFinite(at) || at > nowMs + 10 * 60000) { broken(); continue }
    if (o.keylessErrors > 0) continue
    if (!count(o.picked) || !count(o.batches)) { broken(); continue }
    last = { at: o.at, picked: o.picked }
    if (o.picked || o.batches) { run = null; continue }
    if (!run) runs.push([])
    runs.at(-1).push(new Date(at).toISOString())
    run = run ? { ...run, zeroRun: run.zeroRun + 1, to: o.at } : { zeroRun: 1, from: o.at, to: o.at }
    if (!best || run.zeroRun >= best.zeroRun) best = run
  }
  return last ? { ...(best ?? { zeroRun: 0, from: null, to: null }), lastPicked: last.picked, lastAt: last.at, runs } : U(`최근 ${IDLE.windowH}시간 쓸 수 있는 편성 기록 없음`)
}
const clsCounts = (excluded) => { const c = {}; for (const e of Array.isArray(excluded) ? excluded : []) { const k = e?.cls === undefined ? '(생략)' : String(e.cls); c[k] = (c[k] ?? 0) + 1 } return c }
export function readPlannerObs(state, nowMs, days) {
  const logP = join(state, 'human-gates.log.jsonl')
  const out = {}
  if (!statOrNull(logP)) {
    Object.assign(out, U('human-gates.log.jsonl 없음(E0 기록 전) — 편성 관측 「모름」')); out.status = 'unknown'; out.idle = U('편성 기록 없음')
  } else {
    const since = nowMs - days * 86400000
    const valid = []; const invalid = {}; let bad = 0
    const fromDay = localDay(since)
    const jsonDay = (l) => { const m = /"at":"([^"]+)"/.exec(l); const t = m ? Date.parse(m[1]) : NaN; return Number.isFinite(t) ? localDay(t) : null }
    const rotated = join(state, 'human-gates.log.1.jsonl') // E0 가 크기 상한에서 한 번 돌려 둔 앞 기록
    const cur = tailSince(logP, fromDay, jsonDay)
    let covered = cur.covered; let text = cur.text
    const curFirst = cur.text.split('\n').map(jsonDay).find(Boolean)
    if (statOrNull(rotated) && (!curFirst || curFirst >= fromDay)) { const r = tailSince(rotated, fromDay, jsonDay); text = `${r.text}\n${text}`; covered = r.covered }
    out.idle = idleRun(text, nowMs)
    const seen = new Map() // runId → 그 줄 원문(리허설·검증 실패 줄 포함) · validIds = 유효 관측의 runId
    const validIds = new Set()
    let lineNo = 0; const damagedAt = []; const lineOf = new Map() // 판독 불가 줄의 순번 · 유효 관측 → 줄 순번(추가 전용 일지라 순번 = 시간 순서)
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      lineNo++
      let o; try { o = JSON.parse(line) } catch { bad++; damagedAt.push(lineNo); continue }
      const at = Date.parse(o?.at)
      if (Number.isFinite(at) && at < since) continue
      if (Number.isFinite(at) && at > nowMs + 10 * 60000) { invalid['미래 시각'] = (invalid['미래 시각'] ?? 0) + 1; damagedAt.push(lineNo); continue }
      // 같은 runId 가 또 나옴: 원문이 같으면 그냥 겹쳐 적힌 줄(무해) · 다르면 어느 쪽이 맞는지 모른다 = 손상(조용히 건너뛰지 않는다 · 2차 sol high)
      if (typeof o?.runId === 'string' && o.runId) {
        const first = seen.get(o.runId)
        if (first !== undefined) { const why = first === line.trim() ? '같은 runId 중복' : '같은 runId 인데 내용이 다름'; invalid[why] = (invalid[why] ?? 0) + 1; if (first !== line.trim()) damagedAt.push(lineNo); continue }
        seen.set(o.runId, line.trim())
      }
      const v = validObservation(o)
      if (!v.ok) { invalid[v.why] = (invalid[v.why] ?? 0) + 1; if (v.damaged) damagedAt.push(lineNo); continue }
      validIds.add(o.runId)
      const x = { at: o.at, runId: o.runId, picked: o.picked, batches: o.batches, cls: clsCounts(o.excluded) }
      lineOf.set(x, lineNo); valid.push(x)
    }
    valid.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    const last = valid.at(-1) ?? null
    let zeroRun = 0
    for (let i = valid.length - 1; i >= 0 && valid[i].picked === 0; i--) zeroRun++
    out.status = valid.length ? 'ok' : 'unknown'
    if (!valid.length) Object.assign(out, U(`최근 ${days}일 유효 관측 0건`))
    if (!covered) out.coverage = U(`일지가 커서 ${days}일 전체를 못 덮음 — 연속·날짜 집계는 앞부분 누락 가능`)
    out.validCount = valid.length; out.invalid = invalid; out.unparsable = bad
    out.last = last ? { ...last, ageMin: ageMin(Date.parse(last.at), nowMs), stale24h: nowMs - Date.parse(last.at) > 24 * H_MS } : null
    out.consecutivePickedZero = valid.length ? zeroRun : U('유효 관측 없음')
    // 날짜별 「그날 마지막 유효 관측」이 picked 0 인 날만(같은 날 뒤에 편성이 다시 생겼으면 빼기)
    const lastOfDay = new Map(); for (const x of valid) lastOfDay.set(localDay(Date.parse(x.at)), x)
    out.pickedZeroDays = [...lastOfDay].filter(([, x]) => x.picked === 0).map(([d]) => d)
    // 판독 불가 줄이 판정 구간에 몇 개 있나 — 「최근 2라운드」(바닥)·「최근 3일」(완료 단계)의 첫 유효 관측보다 뒤에 놓인 것(유효 관측이 모자라면 전부)
    const damagedAfter = (x) => (x ? damagedAt.filter((n) => n > lineOf.get(x)).length : damagedAt.length)
    const day3 = [...lastOfDay.keys()].sort().at(-3)
    out.damaged = { total: damagedAt.length, sinceRecent2: damagedAfter(valid.at(-2)), since3Days: damagedAfter(day3 ? lastOfDay.get(day3) : null) }
    out.lastByDay = [...lastOfDay].map(([day, x]) => ({ day, ...x })) // O3 추가: 6절 「서로 다른 3일의 최신 편성 기록」 판정 재료(날짜별 마지막 유효 관측의 picked·cls)
    out.recent = valid.slice(-6)
    out._runIds = validIds
  }
  // 현재 human-gates.json 은 참고만(rehearsal·validation 칸이 없으면 완료·보충 판정에 못 씀 — N7)
  const hgP = join(state, 'human-gates.json')
  if (statOrNull(hgP)) {
    try {
      const h = readJson(hgP)
      // 판정에 쓸 수 있는 스냅샷 = 유효 관측 조건 ∧ 같은 runId 가 유효 일지에 있음(리허설이 덮어쓴 스냅샷·일지에 없는 라운드 제외)
      const inLog = !!(h.runId && out._runIds?.has(h.runId))
      out.currentSnapshot = { at: h.at ?? null, runId: h.runId ?? null, picked: h.picked ?? null, cls: clsCounts(h.excluded), humanGates: Array.isArray(h.humanGates) ? h.humanGates.length : null, rehearsal: h.rehearsal ?? U('칸 없음'), usableForJudgement: validObservation(h).ok && inLog }
    } catch (e) { out.currentSnapshot = U(`human-gates.json 읽기 실패: ${e.message}`) }
  } else out.currentSnapshot = U('human-gates.json 없음')
  delete out._runIds
  return out
}

// ── 회고 대기(엔진 계산 하나로) ─────────────────────────────────────────────────
export function readRetro(sprintText, retroState, cfg, today) {
  const { stories, retro } = parseSprint(sprintText)
  if (!stories.size) return U('상태표에서 스토리 줄 0 — 회고 대기 판정 불가')
  if (retroState != null && (typeof retroState !== 'object' || Array.isArray(retroState))) return U('epic-retro.json 구조 이상')
  const due = epicsDueForRetro(sprintText)
  const { maxAttempts, enabled } = retroConfig(cfg ?? {})
  const runnable = []; const capped = []; const triedToday = []; const badState = []
  for (const n of due) {
    const s = retroState?.[String(n)] ?? {}
    if (s.attempts !== undefined && !Number.isFinite(s.attempts)) { badState.push(n); continue }
    if (!enabled) continue // 엔진 설정 retro.enabled=false 면 실행 가능 0(대기 목록 due 에는 남긴다)
    if ((s.attempts ?? 0) >= maxAttempts) capped.push(n)
    else if (s.last === today) triedToday.push(n)
    else runnable.push(n)
  }
  const epics = new Map()
  for (const { epic, status } of stories.values()) { const a = epics.get(epic) ?? []; a.push(status); epics.set(epic, a) }
  const missingRow = [...epics].filter(([n, st]) => st.length && st.every((x) => x === 'done') && !retro.has(n)).map(([n]) => n).sort((a, b) => a - b)
  const done = [...retro].filter(([, v]) => v === 'done').map(([n]) => n).sort((a, b) => a - b)
  const r = { enabled, maxAttempts, due, runnable, capped, triedToday, missingRow, done, waitingTotal: due.length + missingRow.length }
  if (badState.length) { r.badState = badState; r.runnableNote = U(`에픽 ${badState.join(',')} 의 시도 횟수 기록 이상`) }
  return r
}

// ── 러너일감 대기열 ────────────────────────────────────────────────────────────
/** 폴더의 .json 이름들 — 없음 = { absent } · 못 읽음 = 「모름」 */
function jsonFilesStrict(dir) {
  const r = listDirStrict(dir)
  if (r.absent) return { absent: true, files: [] }
  if (r.error) return U(`폴더 못 읽음: ${r.error}`)
  return { files: r.entries.filter((d) => d.isFile() && d.name.endsWith('.json')).map((d) => d.name) }
}
export function readFeedQueues(state) {
  const base = join(state, 'runner-feed')
  const b = listDirStrict(base)
  if (b.absent) return U('runner-feed 폴더 없음')
  if (b.error) return U(`runner-feed 폴더 못 읽음: ${b.error}`)
  const all = {}
  for (const [k, rel] of [['queue', 'queue'], ['queueOrch', 'queue-orch'], ['rejected', 'rejected'], ['frozen', 'frozen'], ['done', 'done'], ['queueDone', join('queue', 'done')]]) all[k] = jsonFilesStrict(join(base, rel))
  const view = (x) => (isUnknown(x) ? x : x.absent ? { exists: false, count: 0 } : { exists: true, count: x.files.length, files: x.files.slice(0, 10) })
  const sum = (...xs) => (xs.some(isUnknown) ? U('대기열 폴더 중 못 읽은 곳 있음') : xs.reduce((n, x) => n + x.files.length, 0))
  const out = { queue: view(all.queue), queueOrch: view(all.queueOrch), rejected: view(all.rejected), frozen: view(all.frozen), doneCount: sum(all.done, all.queueDone), pending: sum(all.queue, all.queueOrch) }
  Object.defineProperty(out, 'all', { value: all, enumerable: false }) // 손 넘김 집계용(출력 JSON 에는 안 나감)
  return out
}

// ── 깃러너 · 반영 상태 ──────────────────────────────────────────────────────────
export function readGitrunnerDirs(dir, names) {
  const d = listDirStrict(dir)
  if (d.absent || d.error) return U(`깃러너 폴더 ${d.absent ? '없음' : `못 읽음(${d.error})`}`)
  const o = {}
  for (const n of names) { const f = jsonFilesStrict(join(dir, n)); o[n] = isUnknown(f) ? f : f.absent ? U('폴더 없음') : f.files.filter((x) => !/\.result\.json$/.test(x)).length }
  const st = statOrNull(join(dir, 'STATUS.log'))
  if (st) {
    const lines = tailText(join(dir, 'STATUS.log'), 1024 * 1024).split('\n').filter((l) => l.trim())
    o.statusLast = lines.at(-1)?.slice(0, 200) ?? null
    const doneLine = [...lines].reverse().find((l) => / · done · main [0-9a-f]{7,}/.test(l) || /✅ .*main 반영/.test(l))
    o.lastSuccess = doneLine ? { line: doneLine.slice(0, 200), mainShort: / main ([0-9a-f]{7,})/.exec(doneLine)?.[1] ?? /([0-9a-f]{7,})\.\.([0-9a-f]{7,})/.exec(doneLine)?.[2] ?? null } : U('최근 STATUS.log 에 성공 줄 없음')
  } else { o.statusLast = U('STATUS.log 없음'); o.lastSuccess = U('STATUS.log 없음') }
  return o
}
export function parseMainMerge(text) {
  const lines = String(text).split('\n').filter((l) => l.trim())
  let lastOk = null; let failsSince = 0
  for (const l of lines) { if (/✅/.test(l)) { lastOk = l; failsSince = 0 } else if (/❌/.test(l)) failsSince++ }
  return { lastSuccess: lastOk ? lastOk.slice(0, 200) : U('성공 줄 없음'), failsSinceSuccess: failsSince, last: lines.at(-1)?.slice(0, 200) ?? null }
}

// ── 종류별 손 넘김 ─────────────────────────────────────────────────────────────
export function classifyGapSubject(s) {
  const t = String(s ?? '')
  if (/^docs\(feed\)|^\S*\(feed/i.test(t)) return 'feed'
  if (/^chore\(engine\)|^\S*\(engine/i.test(t)) return 'engine'
  if (/^docs\(ledger\)/i.test(t)) return 'ledger'
  if (/일감|feed|등재|register/i.test(t)) return 'feed'
  if (/차단|해제|unblock|reopen|cap.?reset|보류/i.test(t)) return 'unblock'
  if (/engine|엔진.*설치|install/i.test(t)) return 'engine'
  if (/원장|ledger/i.test(t)) return 'ledger'
  return 'other'
}
const GAP_COMMIT = /^(\d{4}-\d{2}-\d{2}) [\d:]+ \[gap-apply[^\]]*\] 커밋 ([0-9a-f]{7,})/
export function readHandoffs(p, nowMs, days) {
  const from = daysBack(nowMs, days)[0] // 완결 days 일 + 오늘(research-inside D 의 7일과 같은 창)
  const out = { windowFrom: from, gapApply: null, feedRequests: null, feedRequestsToday: null, gitrunnerManual: null }
  // 틈 적용 커밋(엔진 장부 자동 커밋 제외) — 종류는 커밋 제목으로
  const today = localDay(nowMs)
  const shas = []; const missing = []; let uncovered = false
  for (const name of p.gapLogs ?? []) {
    const lp = join(p.state, name)
    if (!statOrNull(lp)) { missing.push(name); continue }
    const t = tailSince(lp, from, dayAtStart)
    if (!t.covered) uncovered = true
    for (const l of t.text.split('\n')) { const m = GAP_COMMIT.exec(l); if (m && m[1] >= from && m[1] <= today) shas.push({ day: m[1], sha: m[2] }) }
  }
  if (!(p.gapLogs ?? []).length) out.gapApply = U('projects.json 에 gapLogs 없음')
  else if (missing.length) out.gapApply = U(`설정한 틈 적용 일지 없음: ${missing.join(', ')}`)
  else if (uncovered) out.gapApply = U('틈 적용 일지가 커서 기간 전체를 못 덮음')
  else {
    const byKind = {}; const byDay = {}
    const subjects = new Map() // 전체 해시 → 제목
    const uniq = [...new Set(shas.map((x) => x.sha))]
    for (let i = 0; i < uniq.length; i += 40) { // 명령줄 길이 한도 대비 묶음 조회 · 실패한 묶음은 제목 모름(unknown-subject)
      try {
        const txt = git(p.clone, ['log', '--no-walk=unsorted', '--format=%H %s', ...uniq.slice(i, i + 40)])
        for (const l of txt.split('\n')) { const k = l.indexOf(' '); if (k > 0) subjects.set(l.slice(0, k), l.slice(k + 1)) }
      } catch { /* 이 묶음만 모름 */ }
    }
    const subjOf = (sha) => { for (const [h, s2] of subjects) if (h.startsWith(sha)) return s2; return undefined }
    for (const { day, sha } of shas) {
      const subj = subjOf(sha)
      const k = subj === undefined ? 'unknown-subject' : classifyGapSubject(subj)
      byKind[k] = (byKind[k] ?? 0) + 1; byDay[day] = (byDay[day] ?? 0) + 1
    }
    out.gapApply = { total: shas.length, byKind, byDay }
  }
  // 러너일감 요청서(파일 이름 앞 YYYYMMDD) — feedRequests = 기간 전체 합계 · feedRequestsToday = 오늘 날짜 파일만(「오늘 넣었다」는 답과 맞춰 볼 값 · 날짜를 못 읽는 파일이 있으면 모름)
  const f = readFeedQueues(p.state)
  if (isUnknown(f)) out.feedRequests = out.feedRequestsToday = f
  else if (Object.values(f.all).some(isUnknown)) out.feedRequests = out.feedRequestsToday = U('대기열 폴더 중 못 읽은 곳 있음')
  else {
    const names = Object.values(f.all).flatMap((x) => x.files)
    const fromN = from.replace(/-/g, ''); const toN = today.replace(/-/g, '')
    out.feedRequests = { count: names.filter((n) => /^(\d{8})/.test(n) && n.slice(0, 8) >= fromN && n.slice(0, 8) <= toN).length }
    const undated = names.filter((n) => !/^\d{4}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/.test(n)).length
    out.feedRequestsToday = undated ? U(`파일 이름에서 날짜를 못 읽는 요청서 ${undated}개`) : names.filter((n) => n.startsWith(toN)).length
  }
  // 깃러너 STATUS.log 의 손 기록(재투입·창 기록 — 자동 done 줄 제외)
  const gd = p.release?.gitrunnerDir
  if (!gd) out.gitrunnerManual = U('이 프로젝트는 깃러너 기록 없음')
  else if (!statOrNull(join(gd, 'STATUS.log'))) out.gitrunnerManual = U('STATUS.log 없음')
  else {
    const t = tailSince(join(gd, 'STATUS.log'), from, dayAtStart)
    const lines = t.text.split('\n').filter((l) => /^\d{4}-\d{2}-\d{2}/.test(l) && l.slice(0, 10) >= from && l.slice(0, 10) <= today)
    const manual = lines.filter((l) => /재투입|다시 넣|손으로|창 ·|창 교체|이어받/.test(l))
    out.gitrunnerManual = t.covered ? { count: manual.length, requeue: manual.filter((l) => /재투입|다시 넣/.test(l)).length } : U('STATUS.log 가 커서 기간 전체를 못 덮음')
  }
  return out
}

// ── 경로 짝 검증 ───────────────────────────────────────────────────────────────
/** origin 주소 → 「owner/repo」(github.com 만 · 자격 증명 부분 무시) */
export function repoOf(url) {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(String(url ?? '').trim())
  return m ? m[1].toLowerCase() : null
}
const inside = (child, parent) => { const c = norm(realOr(child)); const pp = norm(realOr(parent)); return c === pp || c.startsWith(`${pp}/`) }
export function checkPair(p) {
  const errs = []
  for (const k of ['id', 'clone', 'state', 'configProject', 'remote']) if (typeof p?.[k] !== 'string' || !p[k].trim()) errs.push(`projects.json 필수 칸 「${k}」 없음`)
  if (errs.length) return { ok: false, errors: errs }
  for (const k of ['clone', 'state']) if (!isAbsolute(p[k])) errs.push(`「${k}」 는 절대 경로여야 함: ${p[k]}`)
  for (const n of p.gapLogs ?? []) if (typeof n !== 'string' || /[\\/]|\.\./.test(n)) errs.push(`gapLogs 「${n}」 는 상태 폴더 안 파일 이름만`)
  for (const k of ['runner', 'watchdog']) if (p.tasks?.[k] !== undefined && (typeof p.tasks[k] !== 'string' || !TASK_NAME.test(p.tasks[k]))) errs.push(`tasks.${k} 는 예약 작업 이름만(영문·숫자·빈칸·._-)`)
  for (const k of ['gitrunnerDir', 'mainMergeLog']) if (p.release?.[k] && !inside(p.release[k], p.state)) errs.push(`release.${k} 가 상태 폴더 밖: ${p.release[k]}`)
  if (!statOrNull(p.clone)?.isDirectory()) errs.push(`clone 폴더 없음: ${p.clone}`)
  if (!statOrNull(p.state)?.isDirectory()) errs.push(`state 폴더 없음: ${p.state}`)
  if (errs.length) return { ok: false, errors: errs }
  try { const top = git(p.clone, ['rev-parse', '--show-toplevel']).trim(); if (norm(realOr(top)) !== norm(realOr(p.clone))) errs.push(`clone 이 저장소 맨 위가 아님(실제 맨 위 ${top})`) } catch { errs.push('clone 이 git 저장소가 아님') }
  let cfg = null
  try { cfg = readJson(join(p.clone, 'tools', 'auto', 'auto.config.json')) } catch (e) { return { ok: false, errors: [...errs, `clone 설정 읽기 실패: ${e.message}`] } }
  const cfgState = String(cfg.stateDir ?? '').replace(/^~(?=$|[\\/])/, process.env.USERPROFILE ?? process.env.HOME ?? '~')
  if (!cfg.stateDir || norm(realOr(cfgState)) !== norm(realOr(p.state))) errs.push(`clone 설정 stateDir 「${cfg.stateDir}」 ≠ projects.json state 「${p.state}」`)
  if (cfg.project !== p.configProject) errs.push(`clone 설정 project 「${cfg.project}」 ≠ 「${p.configProject}」`)
  try { const url = git(p.clone, ['config', '--get', 'remote.origin.url']).trim(); if (repoOf(url) !== p.remote.toLowerCase()) errs.push(`origin 「${noCreds(url)}」 ≠ github.com/${p.remote}`) } catch { errs.push('origin 주소 읽기 실패') }
  return { ok: errs.length === 0, errors: errs, cfg }
}

// ── 비동기 조각(네트워크·현황판) ────────────────────────────────────────────────
async function remoteMain(clone, network) {
  if (!network) return U('--no-network')
  let last = ''
  for (let i = 0; i < 2; i++) { // 일시 실패(인증 도우미 경합 등) 대비 1회 다시
    try { const out = await gitAsync(clone, ['ls-remote', 'origin', 'refs/heads/main'], { timeout: 20000 }); const sha = out.split(/\s/)[0]; if (/^[0-9a-f]{40}$/.test(sha)) return sha; last = `결과에 main 없음(「${out.trim().slice(0, 60)}」)` } catch (e) { last = `실패: ${noCreds(String(e.message).split('\n')[0]).slice(0, 120)}` }
  }
  return U(`ls-remote ${last}`)
}
function devStatus(clone, enabled, state) {
  if (!enabled) return Promise.resolve(U('--no-devstatus'))
  return new Promise((res) => {
    execFile(process.execPath, [DEV_STATUS_SCAN, '--root', clone], { env: GIT_ENV, encoding: 'utf8', timeout: DEV_STATUS_TIMEOUT_MS, windowsHide: true, maxBuffer: 256 * 1024 * 1024 }, (err, out) => {
      if (err) return res(U(err.killed ? `dev-status scan 시간 초과(${DEV_STATUS_TIMEOUT_MS / 1000}초)` : `dev-status scan 실패(exit ${err.code}): ${String(err.message).split('\n').slice(1).join(' ').trim().slice(0, 160)}`))
      try {
        const j = JSON.parse(out)
        // 현황판이 다른 상태 폴더를 읽었으면 이 프로젝트 수치로 쓰지 않는다
        if (!j.batch?.stateDir || norm(realOr(j.batch.stateDir)) !== norm(realOr(state))) return res(U(`dev-status 가 읽은 상태 폴더 「${j.batch?.stateDir ?? '모름'}」 ≠ 검증된 state`))
        const r = j.runner ?? {}; const g = j.freshness?.git ?? {}
        res({
          note: '현황판 참고 지표(dev-status) — 감시자 판정이 아님',
          runner: { lock: r.lock ?? null, running: r.running ?? null, stale: r.stale ?? null, ageMin: r.ageMin ?? null, queueSize: r.queueSize ?? null, today: r.today ?? null, batch: r.batch?.label ?? null },
          git: { branch: g.branch ?? null, head: short(g.head), originMain: g.originMain, /* 전체 40자 그대로 — 원격 main 과 접두사가 아니라 전체로 대조한다 */ ahead: g.ahead ?? null, behind: g.behind ?? null, dirty: g.dirty ?? null },
          drift: Array.isArray(j.drift) ? j.drift.length : null, warnings: Array.isArray(j.warnings) ? j.warnings.length : null,
          stateDir: j.batch?.stateDir ?? null, error: j.error ?? null,
        })
      } catch (e) { res(U(`dev-status JSON 해석 실패: ${e.message}`)) }
    })
  })
}

/** 깃러너 마지막 성공(배포 커밋 H)이 원격 main 과 맞나 — 원격 main = H, 또는 원격 main 이 RELEASE-LOG 기록 커밋(LH)이고
 *  그 부모 = H ∧ 바꾼 파일이 RELEASE-LOG 뿐(PLAN 11절 R3-2 · 12절 R4-1). 아니면 다른 경로가 main 을 움직인 것 = 「판정 불가」. */
export function matchReleaseRecord(clone, remote, hShort) {
  const h = fullSha(clone, hShort)
  if (!h) return U('성공 줄의 커밋 번호를 전체 번호로 못 풂(클론에 없음·여럿과 겹침) — 앞부분만으로 대조하지 않는다')
  if (remote === h) return { match: true, how: '원격 main = 배포 커밋' }
  try {
    const [, parent] = git(clone, ['log', '-1', '--format=%H %P', remote]).trim().split(' ')
    const files = git(clone, ['show', '--name-only', '--format=', remote]).split('\n').filter(Boolean)
    if (parent === h && files.length && files.every((f) => /RELEASE-LOG/i.test(f))) return { match: true, how: '원격 main = 기록 커밋(부모 = 배포 커밋 · RELEASE-LOG 만 바꿈)' }
    return { match: false, how: `판정 불가 — 원격 main ${short(remote)} 의 부모 ${short(parent)} ≠ 배포 ${short(h)} 또는 기록 밖 파일 변경(다른 경로가 main 을 움직임)` }
  } catch { return U('원격 main 커밋이 클론에 없어 비교 못 함') }
}
/** 일지에 적힌 커밋 번호(짧을 수 있음) → 전체 40자. 클론에서 풀어 본다(읽기 명령) — 못 풀면 null(없음·여럿과 겹침). 원격 main 과는 **전체 번호끼리만** 대조한다(2차 astra high). */
export function fullSha(clone, s) {
  if (typeof s !== 'string' || !/^[0-9a-f]{7,40}$/.test(s)) return null
  if (s.length === 40) return s
  try { const out = git(clone, ['rev-parse', '--verify', '--quiet', `${s}^{commit}`]).trim(); return /^[0-9a-f]{40}$/.test(out) ? out : null } catch { return null }
}

/** 반영 상태 — 프로젝트별 방식이 다르다(research-inside A1·B). */
function readRelease(p, remote) {
  const r = p.release ?? {}
  let tip = null
  try { tip = git(p.clone, ['rev-parse', 'HEAD']).trim() } catch { tip = null }
  const base = { mode: r.mode ?? U('release.mode 없음'), remoteMain: remote, runnerTip: tip ? short(tip) : U('HEAD 읽기 실패') } // remoteMain = 전체 40자(또는 「모름」)
  // 러너 끝이 원격 main 에 들어 있나 — 원격 main 커밋이 로컬에 없으면 「모름」(fetch 는 쓰기라 하지 않음)
  if (!isUnknown(remote) && tip) {
    let have = true
    try { git(p.clone, ['cat-file', '-e', `${remote}^{commit}`]) } catch { have = false }
    if (!have) base.tipInRemoteMain = U('원격 main 커밋이 클론에 없음(fetch 안 함)')
    else {
      try { git(p.clone, ['merge-base', '--is-ancestor', tip, remote]); base.tipInRemoteMain = true } catch (e) { base.tipInRemoteMain = e.status === 1 ? false : U('merge-base 실패') }
      try { base.tipAheadOfRemoteMain = Number(git(p.clone, ['rev-list', '--count', `${remote}..${tip}`]).trim()) } catch { base.tipAheadOfRemoteMain = U('rev-list 실패') }
    }
  } else base.tipInRemoteMain = U('원격 main 또는 러너 끝 모름')
  if (r.mode === 'main-merge') {
    try { base.mainMerge = parseMainMerge(readText(r.mainMergeLog)) } catch (e) { base.mainMerge = U(`main-merge.log 읽기 실패: ${e.message}`) }
    const to = isUnknown(base.mainMerge?.lastSuccess) ? null : /→ ([0-9a-f]{7,})/.exec(base.mainMerge?.lastSuccess ?? '')?.[1]
    const toFull = to ? fullSha(p.clone, to) : null
    base.lastSuccessMatchesRemote = !to || isUnknown(remote) ? U('비교 재료 모름') : toFull ? remote === toFull : U('성공 줄의 커밋 번호를 전체 번호로 못 풂(클론에 없음·여럿과 겹침)')
  } else if (r.mode === 'ops-line') {
    base.note = '개발선은 main 에 자동으로 합치지 않음(정상 · RELEASE-LINES §0) — 운영선 반영만 본다'
    base.gitrunner = readGitrunnerDirs(r.gitrunnerDir, r.gitrunnerDirs ?? ['queue', 'running', 'held'])
    const ls = base.gitrunner?.lastSuccess?.mainShort
    base.lastSuccessMatchesRemote = ls && !isUnknown(remote) ? matchReleaseRecord(p.clone, remote, ls) : U('비교 재료 모름')
    delete base.tipInRemoteMain; delete base.tipAheadOfRemoteMain
  } else if (r.mode === 'gitrunner-window') {
    base.gitrunner = readGitrunnerDirs(r.gitrunnerDir, r.gitrunnerDirs ?? ['queue', 'waiting', 'held'])
  }
  return base
}

// ── 프로젝트 하나 ──────────────────────────────────────────────────────────────
const safe = (fn) => { try { return fn() } catch (e) { return U(`수집 실패: ${String(e.message).split('\n')[0].slice(0, 160)}`) } }
/** remote = 미리 읽은 원격 main(문자열 또는 「모름」) · dev = dev-status 약속(Promise) — scan() 이 순서를 정한다. */
export async function scanProject(p, { nowMs, days, checkPid = true, remote = U('원격 main 안 읽음'), dev = Promise.resolve(U('dev-status 안 돌림')), pair = null, taskQuery = null }) {
  pair = pair ?? safe(() => checkPair(p))
  if (isUnknown(pair) || !pair.ok) return { id: p.id, name: p.name, pairOk: false, pairErrors: isUnknown(pair) ? [pair.why] : pair.errors, note: '경로 짝 어긋남 — 다른 프로젝트 자료가 섞이지 않게 이 프로젝트는 전부 「모름」' }
  const today = localDay(nowMs)
  const release = safe(() => readRelease(p, remote))
  const sprintText = safe(() => readText(join(p.clone, SPRINT_REL)))
  const out = {
    id: p.id, name: p.name, pairOk: true, clone: p.clone, state: p.state,
    runnerWindow: p.runnerWindow ?? null, feedWindow: p.feedWindow ?? null, // projects.json 의 러너 창·러너일감 창 찾는 규칙 그대로(보고기가 「완료 없음」 질문·일감 부탁을 보낼 창을 고를 때 쓴다)
    watchdog: safe(() => readWatchdog(p.state, nowMs)),
    liveness: safe(() => readLiveness(p.state, nowMs, { checkPid })),
    schedule: safe(() => readSchedule(p, pair.cfg, taskQuery)),
    devStatus: null,
    stories: isUnknown(sprintText) ? sprintText : statusCounts(sprintText),
    doneByDay: safe(() => doneByDay(p.clone, nowMs, days)),
    handoffs: safe(() => readHandoffs(p, nowMs, days)),
    planner: safe(() => readPlannerObs(p.state, nowMs, days)),
    needsHuman: safe(() => readNeedsHumanLocal(join(p.state, 'needs-human.json'), { now: nowMs, project: p.configProject ?? null })),
    feedQueues: safe(() => readFeedQueues(p.state)),
    retro: isUnknown(sprintText) ? sprintText : safe(() => {
      let st = null
      const sp = join(p.state, 'epic-retro.json')
      if (statOrNull(sp)) st = readJson(sp)
      return readRetro(sprintText, st, pair.cfg, today)
    }),
    release,
  }
  out.devStatus = await dev
  return out
}

/**
 * 경보 경로 상태(전역). configPath = 총괄 설정(projects.json) — 경보 길(alert-lib)과 같은 검사기(loadConfig)로 본다.
 * degraded = 경보 길이 **발송을 멈추는 사유**의 정해진 낱말 목록(보고가 맨 위에 「경보 길 저하」로 올린다 · 글이 아니라 이 낱말로 판정):
 *   'config'(설정 오류 = 쓰기·발송 중단) · 'log-damaged'(깨진 줄 ≥1 — 경보 길의 다음 쓰는 명령이 격리·복구한다 · 수집 때까지 남아 있으면 복구가 안 된 것) · 'log-too-big'(같음) · 'log-unreadable'.
 */
export function readAlertPath(orchDir, projects, nowMs, configPath = null) {
  const out = { needsHumanHeartbeat: {}, degraded: [] }
  if (configPath !== null && loadConfig(configPath).error) out.degraded.push('config')
  for (const p of projects) {
    if (!p.pairOk) { out.needsHumanHeartbeat[p.id] = U('경로 짝 어긋남'); continue }
    const n = p.needsHuman
    out.needsHumanHeartbeat[p.id] = isUnknown(n) ? n : n.status === 'not-installed' ? U('needs-human.json 없음(생산자 미설치)') : { status: n.status, stale: n.stale, ageMin: n.ageMin }
  }
  const alerts = join(orchDir, 'alerts.log')
  // alerts.log = O4 와 같은 판독기·재생기(alert-lib)로 통째로 읽는다 — 끝부분만 보지 않는다. 마지막 수신 = 실제 경보(시험 아님)의
  // 발송 중 👤 이 받았다고 확인한 것(확정된 requested → received)의 **보낸 시각** 최댓값. 깨진 줄이 1줄이라도 있으면 「모름(기록 손상)」
  // — 수집기는 읽기만 하므로 고치지 않는다(경보 길의 다음 쓰는 명령이 격리·복구한다 · alert-lib status 도 같은 상태를 같은 낱말로 낸다).
  readGuard(alerts)
  const log = readAlertLog(alerts)
  const recovered = log.lines.filter((l) => l.type === 'log-recovered').at(-1) // 경보 길이 기록을 격리·복구한 마지막 시각(보고에 「경보 기록 복구」 1줄)
  out.log = { state: log.state, corrupt: log.corrupt, ...(recovered ? { recoveredAt: recovered.at } : {}) }
  // 날짜별 확정 푸시 수(오늘-7 … 오늘) — 보고 주기(P6)가 아침 기록값 대신 쓰는 재료. 기록이 그 날을 덮지 못하면 null(모름 — 0 이 아니다 · alert-lib pushesByDay 규칙 그대로).
  const dayAt = (back) => { const d = new Date(nowMs); return localDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime()) }
  out.pushesByDay = pushesByDay(log, dayAt(7), dayAt(0), nowMs)
  if (log.state === 'absent') out.lastReceived = U('alerts.log 없음(O4 전)')
  else if (log.state !== 'ok') { out.degraded.push(`log-${log.state}`); out.lastReceived = U(`기록 손상 — ${log.why}`) }
  else {
    const got = receivedOf(replaySends(log.lines), nowMs)
    out.lastReceived = got.real ? { at: got.real.at, ageMin: ageMin(Date.parse(got.real.at), nowMs) } : U('received 기록 없음')
    if (got.test) out.lastTestReceived = { at: got.test.at, ageMin: ageMin(Date.parse(got.test.at), nowMs) } // 시험 경보 수신은 따로(실제 경보 수신으로 치지 않는다)
  }
  const loopP = join(orchDir, 'loop.json')
  if (!statOrNull(loopP)) out.loop = U('loop.json 없음(O4 전)')
  else { try { const l = readJson(loopP); const hb = Date.parse(l.hb ?? l.at); out.loop = { owner: l.owner ?? null, gen: l.gen ?? null, hbAt: Number.isFinite(hb) ? new Date(hb).toISOString() : null, hbAgeMin: Number.isFinite(hb) ? ageMin(hb, nowMs) : U('심박 모름') } } catch (e) { out.loop = U(`loop.json 읽기 실패: ${e.message}`) } }
  return out
}

/** 결과 안의 「모름」 위치 목록(보고 창이 빠르게 훑게). */
export function listUnknowns(obj, path = '', acc = []) {
  if (isUnknown(obj)) { acc.push(`${path}: ${obj.why}`); return acc }
  if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) listUnknowns(v, path ? `${path}.${k}` : k, acc)
  return acc
}

/** testDir = 시험 전용 총괄 폴더(ORCH_TEST_DIR · alert-lib testRoot 규칙) — 안 주면 `~/.orchestrator` 고정(설정 파일의 orchestratorDir 칸은 읽지 않는다 — orch-record 가 고정 폴더와 같은지 검사한다).
 *  taskQuery = 예약 조회 함수(시험 주입) · 안 주면 진짜 조회 — 단 schtasks:false 이거나 시험 모드(testDir)면 조회하지 않는다(시험이 진짜 예약을 읽지 않게). */
export async function scan({ configPath = join(HERE, '..', 'projects.json'), only = null, nowMs = Date.now(), days = 7, network = true, devstatus = true, checkPid = true, testDir = null, schtasks = true, taskQuery = undefined } = {}) {
  const res = { schema: SCHEMA, generatedAt: new Date().toISOString(), now: Number.isFinite(nowMs) ? new Date(nowMs).toISOString() : null, days, config: configPath, writes: 0, projects: [], partial: false }
  if (!Number.isFinite(nowMs)) { res.configError = '--now 시각을 읽지 못함'; res.partial = true; return { res, code: 2 } }
  if (!Number.isInteger(days) || days < 1 || days > 60) { res.configError = '--days 는 1~60 정수'; res.partial = true; return { res, code: 2 } }
  let cfg
  try { setReadRoots(null); cfg = readJson(configPath); if (!Array.isArray(cfg.projects) || !cfg.projects.length) throw new Error('projects 배열이 비었음') } catch (e) {
    res.configError = `projects.json 읽기 실패: ${e.message}`; res.partial = true
    res.alertPath = { degraded: ['config'] } // 같은 설정을 읽는 경보 길도 쓰기·발송을 멈춘다 — 보고가 맨 위에 올린다
    return { res, code: 2 }
  }
  const list = cfg.projects.filter((p) => !only || p.id === only)
  if (only && !list.length) { res.configError = `프로젝트 「${only}」 없음`; res.partial = true; return { res, code: 2 } }
  // 순서: ① 짝 검증 ② 원격 main 을 한 곳씩 차례로(동시에 부르면 인증 도우미가 빈 결과를 낸 실측 · 12-20) ③ dev-status 는 자식 프로세스로 동시에 ④ 나머지 읽기
  const orchDir = testDir === null ? join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.orchestrator') : testRoot(testDir)
  if (!orchDir) { res.configError = 'ORCH_TEST_DIR 가 시험 폴더 규칙(임시 폴더 아래 시험 폴더 안의 .orchestrator)에 안 맞음'; res.partial = true; return { res, code: 2 } }
  setReadRoots(list.map((p) => (typeof p?.clone === 'string' ? p.clone : null))) // 짝 검증 중엔 clone 설정 파일만 읽는다
  const pairs = list.map((p) => safe(() => checkPair(p)))
  setReadRoots([...list.filter((_, i) => !isUnknown(pairs[i]) && pairs[i].ok).flatMap((p) => [p.clone, p.state]), orchDir])
  const remotes = []
  for (let i = 0; i < list.length; i++) remotes.push(!isUnknown(pairs[i]) && pairs[i].ok ? await remoteMain(list[i].clone, network) : U('경로 짝 어긋남'))
  const query = !schtasks ? null : taskQuery !== undefined ? taskQuery : testDir !== null ? null : schtasksQuery
  const devs = list.map((p, i) => (!isUnknown(pairs[i]) && pairs[i].ok ? devStatus(p.clone, devstatus, p.state) : Promise.resolve(U('경로 짝 어긋남'))))
  res.projects = []
  for (let i = 0; i < list.length; i++) {
    const p = list[i]
    res.projects.push(await scanProject(p, { nowMs, days, checkPid, remote: remotes[i], dev: devs[i], pair: pairs[i], taskQuery: query }).catch((e) => ({ id: p.id, name: p.name, ...U(`프로젝트 수집 실패: ${e.message}`) })))
  }
  res.alertPath = safe(() => readAlertPath(orchDir, res.projects, nowMs, configPath))
  setReadRoots(null)
  res.unknowns = listUnknowns({ projects: Object.fromEntries(res.projects.map((p) => [p.id, p])), alertPath: res.alertPath })
  res.partial = res.unknowns.length > 0 || res.projects.some((p) => p.pairOk === false)
  return { res, code: 0 }
}

// ── 명령줄 ────────────────────────────────────────────────────────────────────
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2)
  const val = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined }
  const nowArg = val('--now')
  const opts = {
    configPath: val('--config') ? resolve(val('--config')) : undefined,
    only: val('--project') ?? null,
    nowMs: nowArg ? Date.parse(nowArg) : Date.now(),
    days: val('--days') === undefined ? 7 : Number(val('--days')),
    network: !a.includes('--no-network'),
    devstatus: !a.includes('--no-devstatus'),
    schtasks: !a.includes('--no-schtasks'),
    testDir: process.env.ORCH_TEST_DIR || null, // 시험 전용 — testRoot 를 통과해야 한다
  }
  if (opts.configPath === undefined) delete opts.configPath
  const { res, code } = await scan(opts)
  process.stdout.write(JSON.stringify(res, null, a.includes('--pretty') ? 2 : 0) + '\n')
  process.exitCode = code
}
