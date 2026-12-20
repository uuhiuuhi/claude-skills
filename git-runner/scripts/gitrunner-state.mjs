// 깃러너 단계 기록·고아 복구·held 재투입·반영 증거(E1 · 총괄 관리자 계획 PLAN 5절 E1 + 10~12절).
// 사용(부르는 쪽 = gitrunner.sh · 모두 <G> = 깃러너 상태 폴더):
//   node gitrunner-state.mjs phase <G> <id> <mode> <단계> [요청.json]  → running/<id>.phase.json 을 원자적으로 씀(단계 「직전」) · 실패 exit 1
//   node gitrunner-state.mjs side-effect <G> <id> <무엇>              → running/<id>.side-effect(단조 · 한 번 쓰면 안 지움) · 실패 exit 1
//   node gitrunner-state.mjs recover <G> [작업폴더]                    → running/ 고아 판정(복구 · 격리 · held) — 잠금 안에서만
//   node gitrunner-state.mjs retry <G>                                 → held 의 E_FETCH 1회 자동 재투입 — 잠금 안에서만
//   node gitrunner-state.mjs gate <G> <id> <요청.json>                  → 실제 배포로 집기 전 부작용 이력 검사 · 0 통과 · 1 멈춤(이유 출력) · 3 원장 깨짐
//   node gitrunner-state.mjs evidence <G> [작업폴더]                    → 반영 증거 JSON(총괄·사람이 읽기 · 쓰기 0)
// 원칙: 애매하면 자동으로 움직이지 않는다(격리·held). 실제 배포(mode=real)·부작용 표식 없음·단계 < pushing 만 대기열로 돌린다.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const PHASES = ['claimed', 'fetched', 'merged', 'checked', 'pushing', 'db', 'ef', 'web', 'verify', 'recorded']
export const PUSHING = PHASES.indexOf('pushing')
export const MODES = ['real', 'pre', 'dry']
// 승인·재확인·판정 통과 칸(신·구 이름 · PLAN 2절 불변식 4) — 하나라도 있으면 자동 재투입 안 함
export const APPROVAL_KEYS = ['humanRequested', 'humanConfirmed', 'businessApproved', 'businessApprovedKey', 'techChecked', 'techCheckedKey', 'efApproved', 'dbApproved', 'uniqueChecked', 'sideEffectAck']
export const RELEASE_LOG = '_bmad-output/implementation-artifacts/RELEASE-LOG.md'
const SHA = /^[0-9a-f]{40}$/

const stripBom = (s) => s.replace(/^\uFEFF/, '')
export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const now = () => new Date().toISOString()
const stamp = () => now().replace(/[-:]/g, '').replace(/\..*/, '')

/** 파일 통째 쓰기 + 디스크 반영(fsync) */
function writeDurable(path, text) {
  const fd = openSync(path, 'w')
  try { writeSync(fd, text); fsyncSync(fd) } finally { closeSync(fd) }
}
/** 임시 파일 → 이름 바꾸기(원자적) */
export function writeAtomic(path, text) {
  const tmp = `${path}.tmp-${process.pid}`
  writeDurable(tmp, text)
  renameSync(tmp, path)
}
/** 한 줄 덧붙이기 + fsync */
function appendDurable(path, line) {
  const fd = openSync(path, 'a')
  try { writeSync(fd, line.endsWith('\n') ? line : `${line}\n`); fsyncSync(fd) } finally { closeSync(fd) }
}
const readJson = (p) => JSON.parse(stripBom(readFileSync(p, 'utf8')))
function tryJson(p) { try { return readJson(p) } catch { return null } }
const ls = (d) => { try { return readdirSync(d) } catch { return [] } }

/** 단계 기록 — 단계 이름·모드 검사 · claimed 때 요청 지문(reqHash)을 박고 이후엔 그대로 둔다 · 이력 누적 */
export function writePhase(G, id, mode, phase, reqPath) {
  if (!MODES.includes(mode)) throw new Error(`모드 이상: ${mode}`)
  if (!PHASES.includes(phase)) throw new Error(`단계 이상: ${phase}`)
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error(`id 이상: ${id}`)
  const p = join(G, 'running', `${id}.phase.json`)
  let rec = phase === 'claimed' ? null : tryJson(p)
  if (phase !== 'claimed' && (!rec || rec.id !== id || rec.mode !== mode)) throw new Error('앞 단계 기록 없음/불일치')
  if (!rec) {
    if (!reqPath) throw new Error('claimed 에는 요청 파일이 필요')
    rec = { id, mode, reqHash: sha256(readFileSync(reqPath)), startedAt: now(), pid: process.ppid, history: [] }
  }
  rec.phase = phase; rec.at = now(); rec.history.push({ phase, at: rec.at })
  writeAtomic(p, JSON.stringify(rec, null, 2) + '\n')
  return rec
}

/**
 * 부작용 진입 표식 — 이미 있으면 그대로(단조) · 처음이면 무엇·시각을 적는다.
 * 같은 id 의 부작용 이력도 따로 남긴다(side-effect-ledger.jsonl · 원장 먼저 = 표식 쓰기가 실패해도 이력은 닫힌 쪽) — held 재투입이 본다(sol E1 #1)
 */
export function writeSideEffect(G, id, what) {
  const p = join(G, 'running', `${id}.side-effect`)
  if (existsSync(p)) return false
  const reqHash = tryJson(join(G, 'running', `${id}.phase.json`))?.reqHash ?? null
  appendDurable(join(G, 'side-effect-ledger.jsonl'), JSON.stringify({ id, reqHash, what, at: now() }))
  writeDurable(p, JSON.stringify({ id, what, at: now() }) + '\n')
  return true
}
/** 같은 id 의 부작용 이력이 있나 — 원장이 깨졌으면 있다고 본다(닫힌 쪽) */
export function hadSideEffect(G, id) {
  const p = join(G, 'side-effect-ledger.jsonl')
  if (!existsSync(p)) return false
  for (const l of readFileSync(p, 'utf8').split('\n')) {
    if (!l.trim()) continue
    try { if (JSON.parse(l).id === id) return true } catch { return true }
  }
  return false
}

/**
 * 실제 배포로 집기 전 검사(astra E1 #1) — 이 id 의 부작용 이력(main 푸시·운영 변경 진입)이 있으면 자동으로 다시 배포하지 않는다.
 * 통과 = 이력 없음 · 또는 깃러너 창이 확인한 뒤 요청서 "sideEffectAck" 칸에 그 id 의 마지막 원장 시각(at)을 그대로 적은 요청(손 재시도).
 * 반환 null = 통과 · { why } = 멈춤 · { broken: true, why } = 원장 깨짐(아무것도 집지 않음)
 */
export function sideEffectGate(G, id, req) {
  const p = join(G, 'side-effect-ledger.jsonl')
  if (!existsSync(p)) return null
  let last = null
  for (const l of readFileSync(p, 'utf8').split('\n')) {
    if (!l.trim()) continue
    let e; try { e = JSON.parse(l) } catch { return { broken: true, why: '부작용 원장(side-effect-ledger.jsonl)에 깨진 줄 — 깃러너 창이 원장을 고치기 전까지 아무것도 집지 않음' } }
    if (e?.id === id) last = e
  }
  if (!last) return null
  if (last.at && req?.sideEffectAck === last.at) return null
  return { why: `이 id 는 앞서 부작용 이력이 있음(${last.what ?? '?'} · ${last.at ?? '?'}) — 자동으로 다시 배포하지 않음 · 깃러너 창이 원격 main·운영 상태를 확인한 뒤 요청서에 "sideEffectAck": "${last.at ?? ''}" 를 적어 다시 넣으면 진행` }
}

/**
 * running/ 고아 판정(순수 함수) — entries = { [id]: { req, reqHash, phase, sideEffect, result } } (없는 것은 undefined)
 * conflicts(id) = queue/done/held 에 같은 id 가 있나. 반환 = [{ id, action: 'queue'|'quarantine'|'held', why }]
 */
export function classifyRunning(entries, conflicts) {
  const out = []
  for (const [id, e] of Object.entries(entries)) {
    const ph = e.phase
    const idx = ph ? PHASES.indexOf(ph.phase) : -1
    if (e.sideEffect) { out.push({ id, action: e.req && !conflicts(id) ? 'held' : 'quarantine', why: `부작용 진입 뒤 중단(${e.sideEffect.what ?? '?'} · 단계 ${ph?.phase ?? '모름'}) — 자동 복구 안 함` }); continue }
    if (!e.req) { out.push({ id, action: 'quarantine', why: '요청서 없이 남은 기록 파일' }); continue }
    if (e.result) { out.push({ id, action: 'quarantine', why: '결과 기록 도중 중단(결과 파일 있음)' }); continue }
    if (!ph) { out.push({ id, action: 'quarantine', why: '단계 기록 없음(출처 불명)' }); continue }
    if (ph.id !== id || ph.reqHash !== e.reqHash) { out.push({ id, action: 'quarantine', why: '단계 기록과 요청서 지문이 다름(출처 불명)' }); continue }
    if (ph.mode !== 'real') { out.push({ id, action: 'quarantine', why: `실제 배포가 아님(mode=${ph.mode})` }); continue }
    if (idx < 0) { out.push({ id, action: 'quarantine', why: `단계 이름 모름(${ph.phase})` }); continue }
    if (idx >= PUSHING) { out.push({ id, action: e.req && !conflicts(id) ? 'held' : 'quarantine', why: `단계 ${ph.phase} 에서 중단(부작용 뒤) — 자동 복구 안 함` }); continue }
    if (conflicts(id)) { out.push({ id, action: 'quarantine', why: '같은 id 가 queue/done/held 에 이미 있음(덮어쓰지 않음)' }); continue }
    out.push({ id, action: 'queue', why: `부작용 전(${ph.phase}) 중단 — 대기열로 복구` })
  }
  return out
}

/** running/ 을 읽어 id 별로 묶는다 */
function scanRunning(G) {
  const R = join(G, 'running'); const entries = {}; const files = {}
  const add = (id, k, f) => { (entries[id] ??= {}); (files[id] ??= {})[k] = f }
  for (const f of ls(R)) {
    let m
    if ((m = /^(.+)\.json\.result\.json$/.exec(f))) add(m[1], 'result', f)
    else if ((m = /^(.+)\.phase\.json$/.exec(f))) add(m[1], 'phase', f)
    else if ((m = /^(.+)\.side-effect$/.exec(f))) add(m[1], 'sideEffect', f)
    else if ((m = /^(.+)\.json$/.exec(f))) add(m[1], 'req', f)
    else if (/\.tmp-\d+$/.test(f)) add(f, 'stray', f)
  }
  for (const [id, fs] of Object.entries(files)) {
    const e = entries[id]
    if (fs.req) { const buf = readFileSync(join(R, fs.req)); e.req = true; e.reqHash = sha256(buf) }
    if (fs.phase) e.phase = tryJson(join(R, fs.phase)) ?? { phase: '깨짐' }
    if (fs.sideEffect) e.sideEffect = tryJson(join(R, fs.sideEffect)) ?? { what: '깨진 표식' }
    if (fs.result) e.result = true
  }
  return { entries, files }
}

function remoteMain(W) {
  if (!W) return null
  try { return execFileSync('git', ['-C', W, 'ls-remote', 'origin', 'refs/heads/main'], { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'ignore'] }).split(/\s/)[0] || null } catch { return null }
}
const pad = (n) => String(n).padStart(2, '0')
function localTime() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` }
function statusLine(G, id, st, line) {
  appendDurable(join(G, 'STATUS.log'), `${localTime()} · ${id} · ${st} · ${line}`)
}
const conflictFn = (G) => (id) => ['queue', 'done', 'held'].some((d) => existsSync(join(G, d, `${id}.json`)))

/**
 * 고아 복구(잠금 안 · gitrunner.sh 가 잠금 직후 매번 부름) — hooks.after(단계) = 시험용(중간 종료 흉내)
 * 순서: 요청서 이동(원자적) 먼저 → 딸린 기록 파일 이동. 중간에 죽어도 다음 회차가 같은 규칙으로 다시 판정한다.
 */
export function recover(G, W, hooks = {}) {
  const R = join(G, 'running'); const Q = join(G, 'quarantine'); const done = []
  const { entries, files } = scanRunning(G)
  const decisions = classifyRunning(entries, conflictFn(G))
  let rm = undefined
  for (const d of decisions) {
    const fs = files[d.id]; const ts = stamp()
    if (d.action === 'queue') {
      renameSync(join(R, fs.req), join(G, 'queue', `${d.id}.json`)); hooks.after?.('moved', d.id)
      mkdirSync(join(G, 'recovered'), { recursive: true })
      if (fs.phase) renameSync(join(R, fs.phase), join(G, 'recovered', `${d.id}.${ts}.phase.json`))
      statusLine(G, d.id, 'recovered', d.why)
    } else if (d.action === 'held') {
      if (rm === undefined) rm = remoteMain(W)
      const H = join(G, 'held'); const req = tryJson(join(R, fs.req)) ?? {}
      const result = { ...req, result: { status: 'held', code: 'E_ORPHAN', line: d.why, at: now(), phase: entries[d.id].phase ?? null, sideEffect: entries[d.id].sideEffect ?? null, remoteMain: rm ?? '원격 확인 실패' } }
      writeAtomic(join(H, `${d.id}.result.json`), JSON.stringify(result, null, 2) + '\n'); hooks.after?.('result', d.id)
      renameSync(join(R, fs.req), join(H, `${d.id}.json`)); hooks.after?.('moved', d.id)
      if (fs.phase) renameSync(join(R, fs.phase), join(H, `${d.id}.phase`))
      if (fs.sideEffect) renameSync(join(R, fs.sideEffect), join(H, `${d.id}.side-effect`))
      if (fs.result) renameSync(join(R, fs.result), join(H, `${d.id}.orphan-result`))
      statusLine(G, d.id, 'held', `${d.why} · 원격 main ${rm ?? '확인 실패'}`)
    } else {
      mkdirSync(Q, { recursive: true })
      for (const f of Object.values(fs)) renameSync(join(R, f), join(Q, `${ts}.${f}`))
      // 부작용 뒤 중단인데 같은 id 가 대기열에도 있으면 그 사본도 격리 — 이번 회차가 집어 다시 배포하지 않게(sol E1 #1)
      const e = entries[d.id]; let why = d.why
      if ((e.sideEffect || PHASES.indexOf(e.phase?.phase) >= PUSHING) && existsSync(join(G, 'queue', `${d.id}.json`))) {
        renameSync(join(G, 'queue', `${d.id}.json`), join(Q, `${ts}.${d.id}.queue-copy.json`)); why = `${d.why} · 대기열의 같은 id 사본도 격리`
      }
      writeAtomic(join(Q, `${ts}.${d.id}.why.txt`), `${why}\n`)
      statusLine(G, d.id, 'quarantine', why)
    }
    done.push(d)
  }
  return done
}

/** 재투입 원장 읽기 — 깨진 줄이 하나라도 있으면 null(누가 소비했는지 모름 = 전부 재투입 안 함) */
export function readLedger(G) {
  const p = join(G, 'retry-ledger.jsonl')
  if (!existsSync(p)) return []
  const out = []
  for (const l of readFileSync(p, 'utf8').split('\n')) {
    if (!l.trim()) continue
    try { out.push(JSON.parse(l)) } catch { return null }
  }
  return out
}

/** held 재투입 자격(순수 함수) — 하나라도 어긋나면 이유 문장 · 자격이면 null */
export function retryRefusal({ id, reqBuf, req, result, phase, sideEffect, history = false, ledger, conflict }) {
  if (!req || !reqBuf) return '요청서 없음/깨짐'
  if (!result?.result) return '결과 파일 없음/깨짐'
  const r = result.result
  if (r.status !== 'held') return `결과 상태가 held 아님(${r.status})`
  if (r.code !== 'E_FETCH') return `구조화 오류가 E_FETCH 아님(${r.code ?? '없음'})`
  if (r.mode !== 'real') return `결과의 실행 모드가 real 아님(${r.mode ?? '없음'})`
  if (!phase) return '단계 기록 없음(실제 배포 증거 없음)'
  if (phase.id !== id || phase.mode !== 'real') return `단계 기록 모드가 real 아님(${phase.mode})`
  if (phase.reqHash !== sha256(reqBuf)) return '요청서 지문이 단계 기록과 다름'
  const pi = PHASES.indexOf(phase.phase)
  if (pi < 0 || pi > PHASES.indexOf('fetched')) return `가져오기 단계 뒤의 멈춤(${phase.phase})`
  if (sideEffect) return '부작용 진입 표식 있음'
  if (history) return '이 id 는 앞서 부작용(main 푸시·운영 변경) 이력이 있음 — 깃러너 창 몫'
  const { result: _r, ...copy } = result
  if (JSON.stringify(copy) !== JSON.stringify(req)) return '결과 파일의 요청 사본과 요청서가 다름'
  const hit = APPROVAL_KEYS.filter((k) => req[k] != null && req[k] !== false && req[k] !== '')
  if (hit.length) return `승인·기술 확인 기록 있음(${hit.join(',')}) — 깃러너 창 몫`
  if (ledger === null) return '재투입 원장에 깨진 줄 — 원장 확인 전까지 자동 재투입 안 함'
  const h = sha256(reqBuf)
  if (ledger.some((e) => e.id === id && e.commit === req.commit && e.hash === h)) return '이미 한 번 자동 재투입함(1회 한도)'
  if (conflict) return '같은 id 가 queue/running 에 있음'
  return null
}

/**
 * held 재투입(잠금 안) — 후보 = held/<id>.retry 표식(깃러너가 E_FETCH·real 로 멈출 때 남긴 힌트 · 그 자체는 믿지 않고 전부 다시 검사)
 * 순서: 원장 기록(fsync) → 요청서를 retrying/(대기열 밖 · 잠금 안에서만 쓰는 칸)로 이동 → 지문 재확인 → 결과·단계 정리 → 대기열로 공개(astra E1 #2).
 * 원장 뒤에 죽으면 「이미 소비」로 남아 두 번 넣지 않는다 · retrying/ 에 남은 것은 다음 회차가 원장 지문과 대조해 공개하거나 격리한다.
 */
export function retryHeld(G, hooks = {}) {
  const H = join(G, 'held'); const RT = join(G, 'retrying'); const Q = join(G, 'quarantine'); const out = []
  const quarantine = (from, id, name, why) => {
    const ts = stamp(); mkdirSync(Q, { recursive: true })
    renameSync(from, join(Q, `${ts}.${name}`)); writeAtomic(join(Q, `${ts}.${id}.why.txt`), `${why}\n`); statusLine(G, id, 'quarantine', why)
  }
  const cleanHeld = (id) => {  // 재투입된 요청의 held 결과·단계·힌트 정리(증거는 retried/ 로)
    const A = join(G, 'retried'); mkdirSync(A, { recursive: true }); const ts = stamp()
    for (const s of ['result.json', 'phase']) if (existsSync(join(H, `${id}.${s}`))) renameSync(join(H, `${id}.${s}`), join(A, `${id}.${ts}.${s}`))
    if (existsSync(join(H, `${id}.retry`))) unlinkSync(join(H, `${id}.retry`))
  }
  const busy = (id) => ['queue', 'running', 'done'].some((d) => existsSync(join(G, d, `${id}.json`)))
  // ① 앞 회차가 retrying/ 에 두고 죽은 것 — 원장에 같은 id·지문이 있고 겹치는 것이 없으면 공개 · 아니면 격리
  const stuck = new Set()
  for (const f of ls(RT)) {
    const m = /^(.+)\.json$/.exec(f); const id = m?.[1] ?? f; stuck.add(id)
    const ledger = readLedger(G); const h = sha256(readFileSync(join(RT, f)))
    if (m && ledger && ledger.some((e) => e.id === id && e.hash === h) && !busy(id) && !existsSync(join(H, `${id}.json`))) {
      cleanHeld(id); renameSync(join(RT, f), join(G, 'queue', f))
      statusLine(G, id, 'retried', '앞 회차가 확인 도중 멈춘 재투입 — 원장 지문 일치로 대기열에 넣음'); out.push({ id, retried: true })
    } else {
      quarantine(join(RT, f), id, f, '재투입 확인 칸(retrying/)에 남은 요청 — 원장 지문 불일치·겹침·원장 깨짐 — 격리(깃러너 창 몫)'); out.push({ id, retried: false, why: '확인 칸 잔여 격리' })
    }
  }
  // ② 이동 직후 중단으로 남은 결과·단계 파일 정리(요청서는 이미 대기열로 감)
  for (const e of readLedger(G) ?? []) {
    if (stuck.has(e.id) || existsSync(join(H, `${e.id}.json`)) || !existsSync(join(H, `${e.id}.result.json`)) || !busy(e.id)) continue
    cleanHeld(e.id)
  }
  // ③ 새 후보
  for (const f of ls(H)) {
    const m = /^(.+)\.retry$/.exec(f); if (!m) continue
    const id = m[1]
    let reqBuf = null; let req = null
    try { reqBuf = readFileSync(join(H, `${id}.json`)); req = JSON.parse(stripBom(reqBuf.toString('utf8'))) } catch { /* 아래에서 거절 */ }
    const result = tryJson(join(H, `${id}.result.json`))
    const phase = tryJson(join(H, `${id}.phase`))
    const sideEffect = existsSync(join(H, `${id}.side-effect`))
    const ledger = readLedger(G)
    const conflict = ['queue', 'running', 'retrying'].some((d) => existsSync(join(G, d, `${id}.json`)))
    const why = retryRefusal({ id, reqBuf, req, result, phase, sideEffect, history: hadSideEffect(G, id), ledger, conflict })
    if (why) {
      unlinkSync(join(H, f))
      statusLine(G, id, 'held', `자동 재투입 안 함 — ${why}`)
      out.push({ id, retried: false, why }); continue
    }
    appendDurable(join(G, 'retry-ledger.jsonl'), JSON.stringify({ id, commit: req.commit, hash: sha256(reqBuf), at: now(), code: 'E_FETCH', from: 'held' }))
    hooks.after?.('ledger', id)
    mkdirSync(RT, { recursive: true })
    renameSync(join(H, `${id}.json`), join(RT, `${id}.json`)); hooks.after?.('moved', id)
    // 검사한 내용과 옮긴 내용이 같은지 대기열 밖에서 한 번 더(검사와 이동 사이에 누가 held 파일을 바꿨으면 격리 · sol E1 medium · astra E1 #2)
    if (sha256(readFileSync(join(RT, `${id}.json`))) !== sha256(reqBuf)) {
      unlinkSync(join(H, f)); quarantine(join(RT, `${id}.json`), id, `${id}.json`, '재투입 도중 요청서 내용이 바뀜 — 격리')
      out.push({ id, retried: false, why: '내용 바뀜' }); continue
    }
    cleanHeld(id); hooks.after?.('cleaned', id)
    renameSync(join(RT, `${id}.json`), join(G, 'queue', `${id}.json`))
    statusLine(G, id, 'retried', '일시 실패(E_FETCH) 자동 재투입 1회 — 판정 절차를 처음부터 다시 거침')
    out.push({ id, retried: true })
  }
  return out
}

/**
 * 반영 증거 판정(순수 함수 · PLAN 11절 R3-2 · 12절 R4-1 · 10절 #24)
 * last = 가장 최근 done 결과의 result 칸 { main(H), logHead(LH), logPushed, logParent, logFiles } · remote = 원격 main SHA
 * open = running/ 에 남은 요청 수 + 부작용 표식 수 · 반환 { verdict: 'match'|'undetermined'|'in-progress'|'unknown', reason }
 */
export function judgeEvidence({ last, remote, open = 0, statusOk = true }) {
  if (open === null) return { verdict: 'undetermined', reason: 'running/ 읽기 실패' }
  if (open > 0) return { verdict: 'in-progress', reason: `반영 진행 중(running/ 미완료 ${open})` }
  if (!last) return { verdict: 'unknown', reason: '성공 기록 없음' }
  if (!statusOk) return { verdict: 'undetermined', reason: '결과 파일과 STATUS.log 성공 줄이 맞지 않음(H·LH 전체 번호)' }
  if (last.logPushed !== 'yes' && last.logPushed !== 'no') return { verdict: 'undetermined', reason: `기록 푸시 성공 여부 없음(${last.logPushed ?? '칸 없음'})` }
  if (!SHA.test(remote ?? '')) return { verdict: 'undetermined', reason: '원격 main 확인 실패' }
  const H = last.main; const LH = last.logHead
  if (!SHA.test(H ?? '')) return { verdict: 'undetermined', reason: '성공 기록에 배포 커밋 H 전체 번호 없음(옛 기록)' }
  if (last.logPushed === 'yes') {
    if (!SHA.test(LH ?? '')) return { verdict: 'undetermined', reason: '기록 푸시 성공인데 LH 전체 번호 없음' }
    if (last.logParent !== H) return { verdict: 'undetermined', reason: 'LH 의 부모가 정확히 H 하나가 아님(기록 푸시 중 다른 커밋이 끼어듦 · 병합 · 기록 커밋 실패 — 배포 증거 없음)' }
    const files = String(last.logFiles ?? '').split(',').filter(Boolean)
    if (!files.length || files.some((f) => f !== RELEASE_LOG)) return { verdict: 'undetermined', reason: `LH 가 RELEASE-LOG 밖 파일을 바꿈(${files.join(' ') || '목록 없음'})` }
    return remote === LH ? { verdict: 'match', reason: '원격 main = LH(기록 푸시 성공) · LH 부모 = H · 기록 파일만' } : { verdict: 'undetermined', reason: '원격 main ≠ LH(다른 경로가 main 을 움직임)' }
  }
  return remote === H ? { verdict: 'match', reason: '원격 main = H(기록 푸시 실패)' } : { verdict: 'undetermined', reason: '원격 main ≠ H(기록 푸시 실패 · 다른 경로가 main 을 움직임)' }
}

export function evidence(G, W) {
  let last = null; let lastAt = ''; let lastId = null
  for (const f of ls(join(G, 'done'))) {
    if (!f.endsWith('.result.json')) continue
    const x = tryJson(join(G, 'done', f)); const r = x?.result
    if (r?.status === 'done' && String(r.at) > lastAt) { last = r; lastAt = String(r.at); lastId = x.id }
  }
  let open = null
  try { const run = readdirSync(join(G, 'running')); open = run.filter((f) => /\.json$/.test(f) && !/\.(phase|result)\.json$/.test(f)).length + run.filter((f) => f.endsWith('.side-effect')).length } catch { /* 읽기 실패 = 판정 불가 */ }
  // STATUS.log 의 「전체」 마지막 성공 줄이 결과 파일과 같은 요청·H·LH 전체 번호·기록 푸시 여부를 담고 있어야(astra E1 medium)
  //   결과만 있고 기록 전에 죽은 경우 · 최신 결과 파일이 깨져 옛 결과를 고른 경우 · 푸시 여부가 다른 경우를 거른다
  let statusOk = true
  if (last) {
    let st = ''; try { st = readFileSync(join(G, 'STATUS.log'), 'utf8') } catch { /* 없음 */ }
    const line = st.split('\n').filter((l) => / · done · /.test(l)).pop() ?? ''
    const lh = last.logHead ? `기록 ${last.logHead}(푸시 ${last.logPushed}` : `(푸시 ${last.logPushed}`
    statusOk = Boolean(line) && line.includes(` · ${lastId} · done · `) && line.includes(`main ${last.main} `) && line.includes(lh)
  }
  const remote = remoteMain(W)
  return { ...judgeEvidence({ last, remote, open, statusOk }), remoteMain: remote, H: last?.main ?? null, LH: last?.logHead ?? null, logPushed: last?.logPushed ?? null, lastAt: lastAt || null, lastId }
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const [cmd, ...a] = process.argv.slice(2)
  try {
    if (cmd === 'phase') { writePhase(a[0], a[1], a[2], a[3], a[4]); process.exit(0) }
    if (cmd === 'side-effect') { writeSideEffect(a[0], a[1], a[2] ?? '?'); process.exit(0) }
    if (cmd === 'recover') { for (const d of recover(a[0], a[1])) console.log(`${d.action}\t${d.id}\t${d.why}`); process.exit(0) }
    if (cmd === 'retry') { for (const d of retryHeld(a[0])) console.log(`${d.retried ? 'retried' : 'kept'}\t${d.id}\t${d.why ?? ''}`); process.exit(0) }
    if (cmd === 'gate') { const g = sideEffectGate(a[0], a[1], tryJson(a[2])); if (g) console.log(g.why); process.exit(g ? (g.broken ? 3 : 1) : 0) }
    if (cmd === 'evidence') { console.log(JSON.stringify(evidence(a[0], a[1]), null, 2)); process.exit(0) }
    console.error(`모르는 명령: ${cmd}`); process.exit(2)
  } catch (e) { console.error(String(e?.message ?? e)); process.exit(1) }
}
