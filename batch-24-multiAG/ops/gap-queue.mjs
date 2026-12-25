// ops/gap-queue.mjs — 반영 줄 본체(껍데기 = gap-queue.sh · 사용법도 그쪽). 러너 틈에 넣을 반영을 앞에서부터 한 건씩 gap-apply.sh 로 건다.
// 왜(2026-12-24 사용자 결정): 반영마다 대기를 따로 띄우니 백그라운드 칸이 대기로 가득 차 「러너가 지금 하는 일」이 안 보였다 → 반영은 한 줄로.
// 최우선 = **같은 반영을 두 번 넣지 않는다.** 다시 거는 것은 아무것도 안 바뀐 것이 확실할 때뿐이고, 확실하지 않으면 사람 확인(exit 3)으로 멈춘다.
// 한 틈에 여러 건(2026-12-25): 첫 건을 넣은 gap-apply 본체가 같은 멈춤에서 다음 건을 `claim` 으로 받아 넣고 결과를 `settle` 로 적는다 — 줄에는 running + chained(그 본체의 요청 번호)로 남고, run 은 그 항목을 로그로 판정하지 않는다.
// 끝 코드: 0 = 전부 끝남 · 시한 끝   1 = 반영 실패·취소   2 = 인자·환경 오류 · run 이 이미 돎   3 = 사람 확인 필요
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

class Stop extends Error { constructor(code, msg) { super(msg); this.code = code } }

const STATE = process.env.AUTO_BATCH_STATE_DIR ?? ''
const at = (name) => join(STATE, name)
const QUEUE = at('gap-queue.json'), QLOCK = at('gap-queue.lock'), RUNLOCK = at('gap-queue.run.lock')
const CHAIN = at('gap-queue.run.chain')   // 이어 받기를 아는 run 이 자기 잠금 내용을 적어 둔다 — run 잠금과 같을 때만 claim 이 준다(메모리에 떠 있는 옛 run 은 chained 항목을 다시 걸어 두 번 넣을 수 있다)
const CHAIN_MSG = at('gap-queue.chain-msg')
const GAPLOG = at('gap-apply.log'), OUT = at('gap-apply-detached.out'), MLOCK = at('gap-apply.lock'), MARK = at('gap-apply.disabled.json')
const APPLY = process.env.GAP_QUEUE_APPLY || join(dirname(fileURLToPath(import.meta.url)), 'gap-apply.sh')
const POLL_MS = Number(process.env.GAP_QUEUE_POLL_MS) || 30_000
const RUN_QUIET_MS = 10 * 60_000   // run 심박 · 줄/회수 잠금이 이보다 낡았을 때만 주인의 시작 시각을 조회한다(나이만으로 죽었다고 보지 않는다)
const LOCK_QUIET_MS = 30_000
const LAUNCH_FRESH_MS = 5 * 60_000 // gap-apply 의 띄우기 잠금 기준과 같다
const LAUNCH_TIMEOUT_MS = Number(process.env.GAP_QUEUE_LAUNCH_MS) || 5 * 60_000   // 환경변수 = 시험 전용
const LOG_QUIET_MS = 15 * 60_000   // 산 본체는 10분마다 「대기 N분째」를 찍는다 — 이보다 조용할 때만 잠금 주인의 시작 시각까지 본다
const GONE_POLLS = 3

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const firstLine = (s) => String(s ?? '').split(/\r?\n/)[0]
const pidGone = (pid) => { const n = Number(pid); if (!Number.isInteger(n) || n <= 0) return false; try { process.kill(n, 0); return false } catch (e) { return e?.code === 'ESRCH' } }
/** 파일 나이(ms) — 없으면 null, 그 밖의 읽기 오류는 0(산 것으로 본다). */
const ageMs = (p) => { try { return Date.now() - statSync(p).mtimeMs } catch (e) { return e?.code === 'ENOENT' ? null : 0 } }
const sizeOf = (p) => { try { return statSync(p).size } catch (e) { if (e?.code === 'ENOENT') return 0; throw e } }

/** 프로세스 시작 시각(UTC · yyyyMMddHHmmssfff · gap-apply.sh 의 proc_start 와 같은 식) — 'none' = 그 pid 없음 · '' = 조회 실패. */
function procStart(pid) {
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `$p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; if ($p) { try { $p.StartTime.ToUniversalTime().ToString('yyyyMMddHHmmssfff') } catch { '' } } else { 'none' }`], { encoding: 'utf8', timeout: 30_000, windowsHide: true })
  return r.status === 0 ? r.stdout.trim() : ''
}

// ── 잠금(줄 파일 · run · 각각의 .reclaim) — 내용 = 「pid 시각(ms)」. 산 주인의 잠금은 아무리 낡아도(절전 등으로 멈췄다 깨어나도) 뺏지 않는다 ──
const TOKEN = `${process.pid} ${Date.now()}`
/** 잠금 내용 — null = 없음 · undefined = 못 읽음. */
const holder = (path) => { try { return readFileSync(path, 'utf8') } catch (e) { return e?.code === 'ENOENT' ? null : undefined } }
const release = (path) => { if (holder(path) === TOKEN) rmSync(path, { force: true }) }
/** 주인이 죽었나 = pid 가 없거나, 그 pid 의 프로세스가 잠금보다 나중에 떴다(번호를 다른 프로그램이 이어받음). 모르면 산 것으로. */
function lockDead(path, quietMs) {
  const text = holder(path), age = ageMs(path) ?? 0
  if (text === '') return age > LOCK_QUIET_MS   // 만들고 내용을 쓰기 전에 죽음
  const m = /^(\d+) (\d{1,15})$/.exec(text ?? '')
  if (!m) return false
  return pidGone(m[1]) || (age > quietMs && procStart(m[1]) > new Date(Number(m[2])).toISOString().replace(/\D/g, ''))   // 'none' 은 숫자보다 크고 '' 은 작다
}
/** 한 번 시도 → 잡았나. 죽은 잠금은 <잠금>.reclaim 을 (같은 규칙으로) 쥔 쪽만 다시 확인하고 지운다 — 잡는 것은 다음 시도에서. */
function tryLock(path, quietMs) {
  try { writeFileSync(path, TOKEN, { flag: 'wx' }) } catch (e) { if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(e?.code)) throw e }
  if (holder(path) === TOKEN) return true   // 만든 뒤 되읽는다 — 내용을 쓰기 전에 오래 멈춰 회수됐으면 잡은 것이 아니다
  if (lockDead(path, quietMs) && tryLock(`${path}.reclaim`, LOCK_QUIET_MS)) {
    try { if (lockDead(path, quietMs)) rmSync(path, { force: true }) } finally { release(`${path}.reclaim`) }
  }
  return false
}

/** 줄 파일을 잠그고 읽어 fn 에 넘긴다. fn 이 false 를 돌려주지 않으면 다시 쓴다(임시 파일 → 이름 바꾸기). */
function withQueue(fn) {
  const until = Date.now() + 60_000
  while (!tryLock(QLOCK, LOCK_QUIET_MS)) {
    if (Date.now() > until) throw new Stop(2, `줄 파일 잠금을 잡지 못함(${QLOCK})`)
    sleepSync(20)
  }
  try {
    let q = { schema: 'gap-queue/1', items: [] }
    if (existsSync(QUEUE)) {
      try { q = JSON.parse(readFileSync(QUEUE, 'utf8')) } catch (e) { throw new Stop(2, `줄 파일을 읽지 못함(${QUEUE}) — ${e.message}`) }
      if (!Array.isArray(q?.items)) throw new Stop(2, `줄 파일 모양이 다름(${QUEUE})`)
    }
    const r = fn(q.items)
    if (r !== false) {
      writeFileSync(`${QUEUE}.tmp`, JSON.stringify(q, null, 2) + '\n')
      for (let k = 0; ; k++) { try { renameSync(`${QUEUE}.tmp`, QUEUE); break } catch (e) { if (k >= 20) throw e; sleepSync(50) } }   // 백신 등이 잠깐 쥔 경우
    }
    return r
  } finally { release(QLOCK) }
}
const readQueue = () => { let all; withQueue((items) => { all = items; return false }); return all }
/** 도는 항목 고치기(running 은 이 run 만 고친다 — 본체가 이어 받은 chained 항목은 settle 몫). */
const update = (id, patch) => { withQueue((items) => { Object.assign(items.find((x) => x.id === id && x.status === 'running' && !x.chained) ?? {}, patch) }) }

// ── gap-apply 기록 읽기 ──────────────────────────────────────────────────────────────
function readFrom(path, from) {
  let fd
  try { fd = openSync(path, 'r') } catch (e) { if (e?.code === 'ENOENT') return ''; throw e }
  try {
    const size = fstatSync(fd).size, start = size < from ? 0 : from   // 줄어들었으면 새로 만든 파일이다 — 전부가 이 요청 뒤의 기록
    const buf = Buffer.alloc(size - start)
    return buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, start))
  } finally { closeSync(fd) }
}
/** 이 요청을 건 뒤의 로그 줄(다 쓰이지 않은 마지막 줄은 뺀다). */
const logLines = (item) => readFrom(GAPLOG, item.logFrom).split('\n').slice(0, -1).map((l) => l.replace(/\r$/, ''))
// 도구 줄 = 줄 안의 **마지막** 「날짜 시각 [gap-apply] 」 뒤(적용 스크립트가 줄바꿈 없이 끝나면 도구 줄이 그 글 뒤에 붙는다) · 내용은 앞머리로 가른다(「엔진 장부 커밋 <sha>」 등과 구별)
const toolText = (line) => /^.*\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \[gap-apply\] (.*)$/.exec(line)?.[1] ?? ''
const says = (lines, re) => { for (const l of lines) { const r = re.exec(toolText(l)); if (r) return r } return null }
const endOf = (line) => { const m = /^분리 실행 본체 끝 req=(\S+) exit=(\d*)/.exec(toolText(line)); return m && { req: m[1], code: m[2] === '' ? null : Number(m[2]) } }
/** 이 요청만의 구간 — 앞에 섞인 다른 요청의 끝 줄 뒤부터 이 요청의 끝 줄까지. */
function ownSection(lines, req) {
  const e = lines.findIndex((l) => endOf(l)?.req === req)
  const upto = e < 0 ? lines : lines.slice(0, e + 1)
  const other = upto.findLastIndex((l) => { const x = endOf(l); return x && x.req !== req })
  return { end: e < 0 ? null : endOf(lines[e]), lines: upto.slice(other + 1) }
}
/** 이 요청이 직접 건 반영의 줄 — 본체가 이어 받은 건(「이어 받음 id=… req=<이 요청>」 뒤)의 커밋·변경 0 을 첫 건의 결과로 세지 않게. */
const firstOnly = (lines, req) => { const k = lines.findIndex((l) => /^이어 받음 id=\S+ req=(\S+)/.exec(toolText(l))?.[1] === req); return k < 0 ? lines : lines.slice(0, k) }
/** 본체가 이어 받은 건의 줄 — 「이어 받음 id=<이 건>」 뒤부터 다음 건·본체 끝·다른 본체의 시작 앞까지(뒤에 따로 들어간 남의 커밋을 이 건의 것으로 적지 않게). */
const chainedOnly = (lines, id) => { const k = lines.findIndex((l) => toolText(l).startsWith(`이어 받음 id=${id} `)), rest = k < 0 ? [] : lines.slice(k + 1), e = rest.findIndex((l) => endOf(l) || /^(이어 받음 id=|예약 끔\(확인\))/.test(toolText(l))); return e < 0 ? rest : rest.slice(0, e) }
const COMMIT = /^커밋 ([0-9a-f]{4,40})\b/, NO_CHANGE = /^변경 0/, CANCELLED = /^취소/, SKIPPED = /^\d+분 경과 — 적용 생략/, TOUCHED = /^(라운드 경계 도달|lock 없음\(러너 종료\))/
const NO_RESTART = /^재기동 1회 — lock 없음/
const BUSY = /이미 대기 중|띄우는 중|잠금을 쥐고/
const tailOf = (lines, n = 4) => lines.filter((l) => l.trim()).slice(-n).map((l) => `   ${l}`).join('\n')

/** 유지보수 잠금 — null = 없음 · unknown = 읽기 오류(산 것으로 본다). */
function gapLock() {
  try {
    const line = readFileSync(MLOCK, 'utf8').trim()
    return { pid: line.split(/\s+/)[0], req: /(?:^|\s)req=(\S+)/.exec(line)?.[1] ?? null, st: /(?:^|\s)st=(\d+)/.exec(line)?.[1] }
  } catch (e) { return e?.code === 'ENOENT' ? null : { unknown: true } }
}
/** 유지보수 잠금의 주인이 죽었나(PC 가 꺼지면 잠금 파일은 남는다) — pid 를 다른 프로그램이 이어받았으면 시작 시각이 다르다(조회 실패는 산 것으로). */
function ownerGone({ pid, st }) {
  if (pidGone(pid)) return true
  if (!st || (ageMs(GAPLOG) ?? Infinity) < LOG_QUIET_MS) return false
  const now = procStart(pid)
  return now !== '' && now !== st
}
/** 산 것이 확실한 유지보수 잠금 — 애매하면(못 읽음 · st 없는 옛 줄) 아니라고 보고 종전대로 불러서 gap-apply 가 가리게 한다. */
const heldByOther = () => { const l = gapLock(); return Boolean(l?.st && !ownerGone(l)) }

// ── 판정: { to: 'done'|'again'|'failed', … } 또는 null(아직) ─────────────────────────────
const human = (note) => ({ to: 'failed', exit: 3, note })
const failed = (note) => ({ to: 'failed', exit: 1, note })
const WAIT_OTHER = { to: 'again', busy: true, note: '다른 gap-apply 를 기다리는 중' }

function judgeEnd(item, end, lines) {
  const first = firstOnly(lines, item.req), commit = says(first, COMMIT)?.[1], tail = tailOf(lines)
  if (end.code === 0) {
    const warn = says(lines, NO_RESTART) ? '⚠ 러너가 바로 다시 뜨지 않음(할 일 없음 또는 기동 실패 — 다음 예약 때 뜨는지 볼 것)' : ''
    if (commit) return { to: 'done', commit, note: warn }
    if (says(first, NO_CHANGE)) return { to: 'done', note: ['변경 없음', warn].filter(Boolean).join(' · ') }
    if (says(first, CANCELLED)) return { ...failed('취소됨'), tail }
    return { ...human('끝 코드 0 인데 결과 줄이 없음'), tail }
  }
  if (end.code === 1) return says(lines, SKIPPED) && !says(lines, TOUCHED) ? { to: 'again', note: '대기 시간 초과(적용 생략)' } : { ...failed('적용 실패'), tail }
  if (end.code === 2) {   // 본체의 exit 2 사유는 로그가 아니라 화면 출력 파일에 남는다
    const out = readFrom(OUT, item.outFrom)
    return BUSY.test(out) ? WAIT_OTHER : { ...failed('본체가 시작하지 못함(exit 2)'), tail: [tail, tailOf(out.split(/\r?\n/), 2)].filter(Boolean).join('\n') }
  }
  return { ...human(`gap-apply exit ${end.code ?? '?'}`), commit, tail }
}

/** 끝 줄 없이 본체가 사라졌다. */
function judgeGone(item, lines) {
  const own = ownSection(lines, item.req).lines, tail = tailOf(lines), commit = says(firstOnly(lines, item.req), COMMIT)?.[1]   // 뒤이어 끝난 다른 요청이 있어도 커밋 기록을 놓치지 않게 전체를 본다
  if (commit) return { ...human('커밋 뒤 본체가 끝 줄 없이 사라짐(러너 재개를 확인하지 못함)'), commit, tail }
  let phase = null
  if (existsSync(MARK)) { try { phase = JSON.parse(readFileSync(MARK, 'utf8')).phase ?? '?' } catch { phase = '?' } }
  if (['applying', 'human', '?'].includes(phase) || says(lines, TOUCHED)) return { ...human('러너 폴더를 만지던 중 본체가 사라짐'), tail }
  if (says(own, CANCELLED)) return { ...failed('취소됨'), tail }
  return { to: 'again', note: '경계 대기 중 본체가 사라짐' }
}

/** 요청 번호는 없지만 부른 흔적이 있나 — 있으면 본체가 떴거나 늦게 뜰 수 있다(부르기 전부터 잠금을 쥐던 요청은 흔적이 아니다). */
const launchTrace = (item, lines, lock) => lock?.unknown || [...lines.map((l) => endOf(l)?.req), lock?.req].some((r) => r && r !== item.foreignReq) || (ageMs(at('gap-apply.launch')) ?? Infinity) < LAUNCH_FRESH_MS
  || readdirSync(STATE).some((f) => /^gap-apply-detached-.*\.sh(\.tmp)?$/.test(f) && ageMs(at(f)) <= Date.now() - item.calledAt + 2000)

// ── run ─────────────────────────────────────────────────────────────────────────
async function run(maxMin) {
  if (![0, 1, 2, 3].some(() => { if (tryLock(RUNLOCK, RUN_QUIET_MS)) return true; sleepSync(50); return false })) throw new Stop(2, `run 이 이미 돌고 있습니다(${RUNLOCK}) — 하나만 띄운다. 새 반영은 add 로 넣으면 도는 run 이 집어 간다`)
  try { writeFileSync(CHAIN, TOKEN) } catch { /* 못 적으면 이어 받기만 안 된다(한 틈에 1건) */ }
  const deadline = Date.now() + maxMin * 60_000, ended = []
  const report = (item, v) => {
    const line = `✅ ${item.id} — ${v.commit ? `커밋 ${v.commit}` : ''}${v.commit && v.note ? ' · ' : ''}${v.note ?? ''} · ${firstLine(item.msg)}`
    ended.push(line); console.log(line)
  }
  const mustOwn = () => { if (![TOKEN, undefined].includes(holder(RUNLOCK))) throw new Stop(2, '다른 run 이 줄을 이어받음 — 이 run 은 끝낸다') }
  const beat = () => {
    mustOwn()
    try { utimesSync(RUNLOCK, new Date(), new Date()) } catch { /* 다음 심박에 다시 */ }
    if (Date.now() >= deadline) throw new Stop(0, `시한 끝(${maxMin}분) — 다시 띄울 것(도는 본체는 그대로 둔다)\n${listText()}`)
  }
  const pause = async () => { await new Promise((r) => setTimeout(r, POLL_MS)); beat() }

  /** gap-apply 를 부른다 → 바로 정해진 판정 또는 null(끝을 기다릴 것). */
  const launch = (item) => {
    // 값은 환경변수로 넘긴다 — 윈도우 명령줄을 거치며 따옴표·별표가 바뀌지 않게
    const env = { ...process.env, GQ_APPLY: APPLY, GQ_SCRIPT: item.script, GQ_MSG: item.msg, GQ_WAIT: String(item.waitMin), GQ_ADD: item.add ?? '', GQ_EDGE: item.batchEdge ? '1' : '' }
    delete env.MSYS2_ARG_CONV_EXCL; delete env.ENGINE_CANONICAL
    if (item.engineCanonical) env.ENGINE_CANONICAL = item.engineCanonical
    mustOwn()
    const r = spawnSync('bash', ['-c', 'exec bash "$GQ_APPLY" --go "$GQ_SCRIPT" "$GQ_MSG" --wait-min "$GQ_WAIT" ${GQ_ADD:+--add "$GQ_ADD"} ${GQ_EDGE:+--batch-edge}'], { encoding: 'utf8', env, timeout: LAUNCH_TIMEOUT_MS, windowsHide: true })
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`, tail = tailOf(out.split(/\r?\n/))
    if (r.error?.code === 'ENOENT') return { ...failed('bash 를 찾지 못함'), tail }
    if (r.status === null) return { ...human('gap-apply 를 부르다 시한 초과로 끊음 — 본체가 떴는지 확실하지 않음'), tail }
    let req = /분리 실행 시작.*요청 ([^\s)]+)/.exec(out)?.[1]
    if (/본체가 이미 끝남/.test(out)) {   // 함께 찍힌 로그 끝 줄들 가운데 부른 뒤에 생긴 것이 정확히 하나면 이 요청이다(앞 요청의 끝 줄이 같이 보일 수 있다)
      const fresh = logLines(item).map((l) => endOf(l)?.req), shown = out.split(/\r?\n/).map((l) => endOf(l)?.req).filter((x) => x && fresh.includes(x))
      if (shown.length !== 1) return { ...human('부르자마자 끝났는데 이 요청의 번호를 확인하지 못함'), tail }
      req = shown[0]
    }
    if (req) { item.req = req; update(item.id, { req }); return null }
    if (r.status === 2 && BUSY.test(out)) return WAIT_OTHER
    if (r.status === 2 && !/확인하지 못함/.test(out)) return { ...failed('gap-apply 를 걸지 못함(exit 2)'), tail }
    return { ...human(`gap-apply 가 걸렸는지 확실하지 않음(exit ${r.status})`), tail }
  }

  const follow = async (item) => {
    for (let gone = 0; ;) {
      const lock = gapLock()   // 잠금을 먼저 읽고 로그를 읽는다(그 사이 끝나면 끝 줄로 잡힌다)
      const lines = logLines(item)
      if (item.req) { const s = ownSection(lines, item.req); if (s.end) return judgeEnd(item, s.end, s.lines) }
      // 앞선 run 이 요청 번호를 저장하기 전에 죽었다 — 부른 흔적이 하나라도 있으면 짐작으로 이어 받지 않는다
      else if (launchTrace(item, lines, lock)) return { ...human('앞선 run 이 부르던 중 죽어 본체가 떴는지 확실하지 않음'), tail: tailOf(lines) }
      const held = item.req && (lock?.unknown || (lock?.req === item.req && !ownerGone(lock)))
      gone = held ? 0 : gone + 1
      if (gone >= GONE_POLLS) return item.req ? judgeGone(item, lines) : { to: 'again', note: '앞선 run 이 부르기 전에 죽음' }
      await pause()
    }
  }

  /** 본체가 이어 받은 항목 — settle 이 적은 결과로만 끝난다. 그 본체가 사라졌는데 아직 running 이면 사람 확인(다시 걸지 않는다). */
  const followChained = async ({ id, chained }) => {
    for (let gone = 0; ;) {
      const lock = gapLock()   // 잠금을 먼저 읽고 줄을 읽는다(그 사이 끝나면 settle 결과로 잡힌다)
      if (readQueue().find((i) => i.id === id)?.status !== 'running') return
      gone = lock?.unknown || (lock?.req === chained && !ownerGone(lock)) ? 0 : gone + 1
      if (gone >= GONE_POLLS) break
      await pause()
    }
    withQueue((items) => {
      const i = items.find((x) => x.id === id && x.status === 'running' && x.chained === chained)
      return Boolean(i) && Object.assign(i, { status: 'failed', exit: 3, commit: says(chainedOnly(logLines(i), i.id), COMMIT)?.[1] ?? null, note: '이어 받은 본체가 결과를 적지 않고 끝남', endedAt: new Date().toISOString() })
    })
  }

  /** 직접 건 본체의 끝 번호(null = 끝 줄 없이 사라짐) — 그 본체는 줄에 항목이 없어, 이어 받은 건만 보고 끝내면 러너를 다시 켜지 못한 것을 놓친다. */
  const bodyEnd = async (item) => {
    for (let gone = 0; ;) {
      const lock = gapLock()
      const end = logLines(item).map(endOf).find((e) => e?.req === item.chained)
      if (end) return end.code
      gone = lock?.unknown || (lock?.req === item.chained && !ownerGone(lock)) ? 0 : gone + 1
      if (gone >= GONE_POLLS) return null
      await pause()
    }
  }

  const advice = (commit) => commit ? '러너 예약이 켜졌는지·런타임 핀을 확인한 뒤 remove 하면 다음으로 넘어감' : `이미 들어갔는지 ${GAPLOG} 와 러너 폴더를 먼저 본 뒤 retry 또는 remove`
  try {
    for (;;) {
      beat()
      const other = heldByOther()
      let item = null, total = 0, fresh = false, byChain = [], direct = null
      withQueue((items) => {
        total = items.length; item = items.find((i) => i.status !== 'done') ?? null
        byChain = items.filter((i) => i.chained && i.status === 'done' && !i.seen)   // seen = 알리고 본체의 끝까지 본 것(줄에 남겨 run 이 죽었다 떠도 재개 실패를 놓치지 않게)
        direct = byChain.find((i) => !i.seen && !items.some((x) => x.req === i.chained)) ?? null
        if (direct) return false   // 직접 건 본체의 끝을 먼저 본다(run 잠금을 쥔 채)
        // 「더 없음」 판정과 run 잠금 해제를 줄 잠금 안에서 함께 한다 — 그 사이 들어온 add 가 아무도 집지 않는 채 남지 않게
        if (!item) release(RUNLOCK)
        fresh = item?.status === 'waiting'
        // 직접 건 gap-apply 가 기다리는 중이면 running 으로 바꾸지 않는다(2026-12-25) — 부르고 BUSY 를 받는 몇 초에 그 본체의 claim 이 걸리면 이어 받지 못한다
        if (fresh && other) return item.note !== WAIT_OTHER.note && Object.assign(item, { note: WAIT_OTHER.note })
        // 고르기와 running 표시도 한 번에(그 사이 바뀐 옛 내용을 부르지 않게) · 부르기 **전에** 저장해야 부르는 사이 죽어도 다음 run 이 모르고 새로 걸지 않는다
        return fresh && Object.assign(item, { status: 'running', req: null, logFrom: sizeOf(GAPLOG), outFrom: sizeOf(OUT), foreignReq: gapLock()?.req ?? null, calledAt: Date.now(), note: null })
      })
      const seen = () => withQueue((items) => { for (const b of byChain) Object.assign(items.find((x) => x.id === b.id) ?? {}, { seen: true }) })
      if (byChain.length && !direct) { seen(); for (const i of byChain) report(i, i) }
      if (direct) {
        const code = await bodyEnd(direct)
        seen(); for (const i of byChain) report(i, i)
        if (code !== 0) throw new Stop(3, `🔴 사람 확인 필요 — 이어 받은 ${direct.id} 은 들어갔지만 그 본체(요청 ${direct.chained})가 러너 재개를 확인하지 못하고 끝남(끝 번호 ${code ?? '없음'}) — 예약이 켜졌는지·런타임 핀을 확인한 뒤 run 을 다시 띄울 것`)
        continue
      }
      if (!item) { console.log(ended.length ? `=== 반영 줄 끝 — ${ended.length}건 ===\n${ended.join('\n')}` : `넣을 반영이 없습니다(줄 ${total}건 전부 끝남)`); return 0 }
      if (item.status === 'failed') throw new Stop(item.exit ?? 1, `${item.exit === 3 ? '🔴 사람 확인 필요 —' : '⚠'} 앞 항목 ${item.id} 이 실패한 채라 뒤로 넘어가지 않음(${item.note ?? '?'}) — ${advice(item.commit)}`)
      if (fresh && other) { await pause(); continue }
      if (item.status === 'running' && item.chained) { await followChained(item); continue }
      const v = (fresh ? launch(item) : null) ?? await follow(item)
      if (v.to === 'again') {
        update(item.id, { status: 'waiting', req: null, note: v.note, retries: (item.retries ?? 0) + (v.busy ? 0 : 1) })
        if (v.busy) await pause()
        continue
      }
      const endedAt = new Date().toISOString()
      if (v.to === 'done') {
        update(item.id, { status: 'done', commit: v.commit ?? null, note: v.note ?? null, endedAt })
        report(item, v)
        continue
      }
      update(item.id, { status: 'failed', exit: v.exit, commit: v.commit ?? null, note: v.note, endedAt })
      const what = `${item.id} — ${v.note}${v.commit ? ` · 커밋 ${v.commit} 은 이미 들어감` : ''} · 뒤 항목은 걸지 않음\n${v.tail || '   (로그 없음)'}`
      throw new Stop(v.exit, v.exit === 3 ? `🔴 사람 확인 필요 — ${what}\n   ${advice(v.commit)}` : `⚠ ${what}`)
    }
  } finally { release(RUNLOCK) }
}

// ── 명령 ─────────────────────────────────────────────────────────────────────────
function listText() {
  const items = readQueue()
  return items.length ? items.map((i, k) => `${k + 1}. ${i.id} [${i.status}] ${firstLine(i.msg)}${i.commit ? ` · 커밋 ${i.commit}` : ''}${i.note ? ` · ${i.note}` : ''}${i.retries ? ` · 다시 건 횟수 ${i.retries}` : ''}`).join('\n') : '줄이 비어 있음'
}

function options(argv, allowed, switches = []) {   // switches = 값이 없는 것
  const o = {}
  for (let k = 0; k < argv.length; k += 2) {
    const name = argv[k], v = argv[k + 1]
    if (switches.includes(name)) { o[name.slice(2)] = true; k--; continue }
    if (!allowed.includes(name)) throw new Stop(2, `모르는 인자: ${name} (쓸 수 있는 것: ${allowed.join(' ') || '없음'})`)
    if (v === undefined || v.trim() === '' || v.startsWith('--')) throw new Stop(2, `${name} 의 값이 없습니다`)
    o[name.slice(2)] = v
  }
  return o
}
const pathOf = (p) => resolve(p).replace(/\\/g, '/')
const needId = (o) => { if (!/^[A-Za-z0-9._-]+$/.test(o.id ?? '')) throw new Stop(2, `--id 는 영문·숫자·「._-」 만 씁니다: '${o.id ?? ''}'`); return o.id }
const pick = (items, id) => { const i = items.find((x) => x.id === id); if (!i) throw new Stop(2, `줄에 없는 id: ${id}`); return i }

const COMMANDS = {
  add(argv) {
    const o = options(argv, ['--id', '--script', '--msg', '--add', '--wait-min', '--engine-canonical'], ['--batch-edge']), id = needId(o)
    if (!o.script || !o.msg) throw new Stop(2, '--script 와 --msg 가 필요합니다')
    const script = pathOf(o.script), waitMin = o['wait-min'] ?? '1440', engineCanonical = o['engine-canonical'] ? pathOf(o['engine-canonical']) : null
    if (!statSync(script, { throwIfNoEntry: false })?.isFile()) throw new Stop(2, `적용 스크립트 없음: ${script}`)
    if (!/^[1-9][0-9]{0,4}$/.test(waitMin)) throw new Stop(2, `--wait-min 은 1~99999 의 정수(분)여야 합니다: '${waitMin}'`)
    if (engineCanonical && !statSync(engineCanonical, { throwIfNoEntry: false })?.isDirectory()) throw new Stop(2, `--engine-canonical 폴더 없음: ${engineCanonical}`)
    let running = false, n = 0
    withQueue((items) => {
      if (items.some((i) => i.id === id)) throw new Stop(2, `같은 id 가 이미 있습니다: ${id}`)
      n = items.push({ id, script, msg: o.msg, add: o.add ?? null, waitMin: Number(waitMin), engineCanonical, ...(o['batch-edge'] && { batchEdge: true }), status: 'waiting', addedAt: new Date().toISOString() })
      running = existsSync(RUNLOCK) && !lockDead(RUNLOCK, RUN_QUIET_MS)
    })
    console.log(`줄 ${n}번째에 넣음 — ${id} · ${running ? '도는 run 이 차례대로 집어 간다' : 'run 이 돌고 있지 않다 — gap-queue.sh run 을 백그라운드로 띄울 것'}`)
  },
  list(argv) { options(argv, []); console.log(listText()) },
  remove(argv) {
    const id = needId(options(argv, ['--id']))
    withQueue((items) => {
      const i = pick(items, id)
      if (i.status === 'running') throw new Stop(2, `${id} 은 도는 중이라 빼지 않습니다 — 멈추려면 취소 파일을 만들 것: ${at('gap-apply.cancel')}`)
      if (i.status === 'done') throw new Stop(2, `${id} 은 이미 끝난 항목입니다(waiting·failed 만 뺀다)`)
      items.splice(items.indexOf(i), 1)
    })
    console.log(`뺌 — ${id}`)
  },
  retry(argv) {
    const id = needId(options(argv, ['--id']))
    withQueue((items) => {
      const i = pick(items, id)
      if (i.status !== 'failed') throw new Stop(2, `${id} 은 failed 가 아닙니다(${i.status})`)
      if (i.commit) throw new Stop(2, `${id} 은 커밋 ${i.commit} 으로 이미 들어갔습니다 — 다시 걸면 두 번 들어간다. 정리했으면 remove 할 것`)
      Object.assign(i, { status: 'waiting', req: null, note: null, exit: null, endedAt: null, chained: null })
    })
    console.log(`다시 줄에 섬 — ${id}`)
  },
  /** gap-apply 본체 전용 — 줄 맨 앞의 waiting 1건을 이 본체 몫으로 바꾸고 JSON 한 줄로 준다. 줄 것이 없으면 아무것도 찍지 않는다. */
  claim(argv) {
    const { req } = options(argv, ['--req'])
    if (!req) throw new Stop(2, '--req 가 필요합니다')
    const got = withQueue((items) => {
      const owner = holder(RUNLOCK)
      if (!owner || owner !== holder(CHAIN) || lockDead(RUNLOCK, RUN_QUIET_MS)) return false
      const i = items.find((x) => x.status !== 'done' && !(x.status === 'running' && x.req === req))
      if (i?.status !== 'waiting' || i.engineCanonical) return false   // 엔진 폴더 지정은 부를 때의 환경이라 자기 틈에서 넣는다
      writeFileSync(CHAIN_MSG, i.msg)
      return Object.assign(i, { status: 'running', req: null, chained: req, foreignReq: null, logFrom: sizeOf(GAPLOG), calledAt: Date.now(), note: null })   // foreignReq 를 비운다 — 남아 있으면 옛 판 run 이 이 본체의 잠금을 남의 것으로 보고 다시 건다
    })
    if (got) console.log(JSON.stringify({ id: got.id, script: got.script, msgFile: pathOf(CHAIN_MSG), add: got.add ?? null }))
  },
  /** gap-apply 본체 전용 — 이어 받은 건의 결과. 아직 그 본체 몫으로 도는 항목에만 적는다(run 이 이미 사람 확인으로 돌린 뒤의 늦은 결과는 거부). */
  settle(argv) {
    const o = options(argv, ['--id', '--req', '--exit', '--commit', '--note']), id = needId(o)
    if (!/^[0-3]$/.test(o.exit ?? '')) throw new Stop(2, `--exit 는 0~3 입니다: '${o.exit ?? ''}'`)
    withQueue((items) => {
      const i = pick(items, id), done = o.exit === '0'
      if (i.status !== 'running' || !i.chained || i.chained !== o.req) throw new Stop(2, `${id} 은 요청 ${o.req} 이 넣는 중인 항목이 아닙니다(${i.status})`)
      Object.assign(i, { status: done ? 'done' : 'failed', commit: o.commit ?? null, note: o.note ?? (done && !o.commit ? '변경 없음' : null), endedAt: new Date().toISOString() }, done ? {} : { exit: Number(o.exit) })
    })
  },
  run(argv) {
    const o = options(argv, ['--max-min']), max = Number(o['max-min'] ?? 2880)
    if (!(max > 0)) throw new Stop(2, `--max-min 은 0보다 큰 수(분)여야 합니다: '${o['max-min']}'`)
    return run(max)
  },
}

try {
  if (!STATE) throw new Stop(2, 'AUTO_BATCH_STATE_DIR 없음 — gap-queue.sh 로 부를 것')
  const [cmd, ...rest] = process.argv.slice(2)
  if (!Object.hasOwn(COMMANDS, cmd ?? '')) throw new Stop(2, '사용: gap-queue.sh add|list|remove|retry|run (자세한 것은 gap-queue.sh 머리말)')
  process.exitCode = (await COMMANDS[cmd](rest)) ?? 0
} catch (e) {
  const known = e instanceof Stop
  console.log(known ? e.message : `gap-queue 오류 — ${e?.stack ?? e}`)
  process.exitCode = known ? e.code : 2
}
