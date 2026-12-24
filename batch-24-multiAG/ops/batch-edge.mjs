// ops/batch-edge.mjs — gap-apply.sh --batch-edge 의 판단과 보상(프로세스 조회·종료는 batch-edge.ps1).
// 배치 사이에서 스스로 비키지 않는 옛 엔진 러너용: 배치 하나가 끝나고 다음 배치가 막 시작한 순간에 그 자식(auto-story-pipeline)을 종료 번호 75 로
// 끝내면 run-night 이 「남은 배치는 실행하지 않았다」로 라운드를 정상 마감한다. run-night 본체는 건드리지 않는다. 확실하지 않으면 되물리지 않고 기다린다.
// 대상 = 순차로 도는 1스토리 배치뿐 · 대기 1회에 많아야 1번. 병렬 배치 · 이미 일을 시작한 배치 · Codex 로 시작하는 배치는 일부러 건너뛴다.
// 부르는 법(gap-apply.sh 만): node batch-edge.mjs start|tick|refund|alive <상태 폴더> <러너 폴더> — 찍은 줄이 그대로 로그가 된다.
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

export const FRESH_S = 45   // 시작한 지 이보다 오래된 배치는 되물리지 않는다
const HEAD = /^==== (?!야간 배치 종료)(.+?)( \(병렬 \d+폭 시도\))? ====$/   // run-night 이 찍는 배치 머리줄
const MARK = /^ROUND_DONE_MARK="([^"]+)"/m.exec(readFileSync(new URL('./lib.sh', import.meta.url), 'utf8'))[1]

const readText = (p) => readFileSync(p, 'utf8')
const parse = (text) => JSON.parse(text.replace(/^\uFEFF/, ''))
const readJson = (p) => parse(readText(p))
const orNull = (fn) => { try { return fn() } catch { return null } }
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const put = (p, v) => { writeFileSync(`${p}.tmp`, JSON.stringify(v)); renameSync(`${p}.tmp`, p) }
const watchFile = (state) => join(state, 'gap-apply.batch-edge.json')     // 이번 대기에서 본 것
const hitFile = (state) => join(state, 'gap-apply.batch-edge.hit.json')   // 되물림 기록 [{phase: asking(답 받기 전) → killed(확정) → refunding(원장 고치는 중), …}] — 요청이 바뀌어도 남는다
const planFile = (state) => join(state, 'auto-plan-state.json')
const runLock = (state) => orNull(() => readJson(join(state, 'runner.lock')))
/** yyyyMMddHHmmssfff(UTC) → ms */
const msOf = (s) => Date.parse(s.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d{3})$/, '$1-$2-$3T$4:$5:$6.$7Z'))

/** batch-edge.ps1 부르기(그 파일은 ASCII 만 — PowerShell 5.1 이 BOM 없는 한글 주석을 잘못 읽어 줄이 깨진다).
 *  조회 -Parent <run-night pid> → 본체와 직계 자식을 「row pid ppid 시작(UTC) 이름 명령줄base64」 로, 끝에 end.
 *  종료 -Kill <pid> -Start <시작> -MaxAge <초> → 핸들을 쥔 채 마지막 확인을 하고 75 로 끝낸 뒤 자손을 치운다. 첫 줄 = killed(끝냄) · gone(이미 없음) · fail ·
 *    stop cancel/lock/runner/age/worked/deadline(하지 않음) · busy git(깃을 끊으면 index.lock 이 남는다) · busy hold(Codex 단계가 .env 류를 임시 폴더 <자식 pid>-* 로 옮겨 둔 동안 — 죽이면 돌아오지 않는다).
 *    끝내기 바로 앞에 「tree pid:시작,…」(그때의 자식과 자손 — 뒤 답을 못 받아도 이것으로 다시 찾는다) · 이어서 끝낸 자손마다 「killed pid 이름」 · 끝낸 뒤 옮긴 파일이 보이면 「hold」 · 「left pid:시작,…」. -Check 는 종료 없이 다시 조회한다. */
function callPs(state, args, token = '', runner = '') {
  const holds = [...new Set([tmpdir(), join(process.env.LOCALAPPDATA ?? tmpdir(), 'Temp')])].map((t) => join(t, 'auto-story-codex-env-hold'))
  const env = { ...process.env, EDGE_CANCEL: join(state, 'gap-apply.cancel'), EDGE_MLOCK: join(state, 'gap-apply.lock'), EDGE_RUNLOCK: join(state, 'runner.lock'), EDGE_TOKEN: token, EDGE_HOLD: holds.join('|'), EDGE_RUNNER: runner }
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('./batch-edge.ps1', import.meta.url)), ...args.map(String)], { encoding: 'utf8', env, timeout: 120_000, windowsHide: true })
  return r.stdout ?? ''
}

const argOf = (cmd, name) => { const m = new RegExp(`\\s${name}\\s+(?:"([^"]*)"|(\\S+))`).exec(cmd); return (m?.[1] ?? m?.[2] ?? '').split(',').filter(Boolean) }
/** lock 의 run-night 과 그 직계 auto-story-pipeline 자식들 — 조회 실패 = null · run-night 이 아니면 run 이 없다. */
function look(ps, state, pid) {
  const lines = ps(state, ['-Parent', pid]).split(/\r?\n/)
  if (!lines.includes('end')) return null
  const rows = lines.map((l) => /^row (\d+) (\d+) (\d{17}) (\S+) (\S*)$/.exec(l)).filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), start: m[3], name: m[4], cmd: Buffer.from(m[5], 'base64').toString('utf8') })).filter((r) => r.name === 'node.exe')
  const run = rows.find((r) => r.pid === pid && /run-night\.mjs/.test(r.cmd))
  return { run, kids: rows.filter((r) => run && r.ppid === pid && r.start >= run.start && /auto-story-pipeline\.mjs/.test(r.cmd)) }
}
const id = (r) => `${r.pid} ${r.start}`
// 빈 목록도 반드시 "left " 응답이 있어야 한다. 답이 없거나 형식이 다르면 불명(null).
function leftOf(lines, tag = 'left ') {
  const rows = lines.filter((l) => l.startsWith(tag))
  if (rows.length !== 1) return null
  if (rows[0] === tag) return []
  const pairs = rows[0].slice(tag.length).split(',')
  if (!pairs.every((p) => /^[1-9]\d*:\d{17}$/.test(p))) return null
  return pairs.map((p) => { const [pid, start] = p.split(':'); return { pid: Number(pid), start } })
}
// runStart 없는 앞 판은 답을 못 받은 때도 빈 배열을 썼다. 사람이 확인할 때까지 보존한다.
const pending = (h) => !h.runStart || h.hold || !Array.isArray(h.left) || h.left.length > 0

/** slots.log 에서 지난번 뒤로 늘어난 온전한 줄만 — 새 머리줄의 라벨들(병렬 시도는 빈 라벨) · 라운드 경계 줄이 있었나(그 앞의 머리줄은 버린다). */
function grow(st, path) {
  const heads = []; let mark = false
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    if (size < st.offset) st.offset = size
    const buf = Buffer.alloc(size - st.offset), end = buf.subarray(0, readSync(fd, buf, 0, buf.length, st.offset)).lastIndexOf(10) + 1
    st.offset += end
    for (const l of buf.toString('utf8', 0, end).replaceAll(String.fromCharCode(0), '').split(/\r?\n/)) {
      const m = HEAD.exec(l)
      if (l.includes(MARK)) { mark = true; heads.length = 0 } else if (m) heads.push(m[2] ? '' : m[1])
    }
  } finally { closeSync(fd) }
  return { heads, mark }
}

/** 이번 라운드가 도는 자동 편성 대기열의 배치들 — 수동 큐 라운드이거나 알 수 없으면 null.
 *  run-night 은 라운드를 열 때 수동 큐면 원장 consumed 에 시각을 적고, 자동이면 auto-queue-*.json 을 쓴다 → 늦은 쪽이 지금 라운드다. */
function autoBatches(state, plan) {
  const newest = readdirSync(state).filter((f) => /^auto-queue-.*\.json$/.test(f)).map((f) => ({ f, at: statSync(join(state, f)).mtimeMs })).sort((a, b) => b.at - a.at)[0]
  if (!newest || Object.values(plan.consumed ?? {}).some((t) => !(Date.parse(t) < newest.at))) return null
  const b = readJson(join(state, newest.f)).batches
  return Array.isArray(b) ? b : null
}

/** 자식이 뜬 뒤 HEAD 가 움직였거나 엔진 로그 밖의 추적 파일이 바뀌어 있나 — 모르면 그렇다고 본다. */
function worked(runner, start) {
  const git = (...a) => { const r = spawnSync('git', ['-C', runner, ...a], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, timeout: 20_000, windowsHide: true }); if (r.status !== 0) throw new Error('git'); return r.stdout }
  return orNull(() => statSync(git('rev-parse', '--path-format=absolute', '--git-path', 'logs/HEAD').trim()).mtimeMs >= msOf(start)
    || git('status', '--porcelain', '--untracked-files=no').split('\n').some((l) => l && !l.includes('auto-pipeline-logs/'))) ?? true
}

export function start({ state, ps = callPs }) {
  if (existsSync(hitFile(state))) confirm(state, ps)   // 사람이 치운 뒤의 재요청 — 풀리지 않으면 refund 가 경고하고 되물리기만 막힌다
  const out = refund({ state })   // 앞 요청이 남긴 되물림 기록 — 러너가 멈춰 있으면 지금 정리하고, 돌고 있으면 이어받는다
  const offset = orNull(() => statSync(join(state, 'slots.log')).size) ?? 0   // 자식 조회보다 먼저 — 그 사이의 머리줄을 놓치지 않게
  const lock = runLock(state), seen = lock ? look(ps, state, Number(lock.pid)) : { kids: [] }
  if (!seen) throw new Error('프로세스 조회 실패')
  put(watchFile(state), { offset, run: seen.run ? id(seen.run) : null, token: lock?.token ?? null, base: seen.kids.map(id), heads: [], since: 0, next: 0, done: false, said: [] })
  return out
}

/** 대기 고리 한 바퀴. base = 마지막으로 본 배치의 자식들(비었으면 이 라운드에서 끝난 배치를 아직 모른다) · heads = 아직 풀지 못한 새 머리줄. */
export function tick({ state, runner, ps = callPs, clock = Date.now, busy = worked }) {
  const st = readJson(watchFile(state)), out = []
  if (st.done) return out
  const once = (key, msg) => { if (!st.said.includes(key)) { st.said.push(key); out.push(msg) } }
  try { step() } finally { put(watchFile(state), st) }
  return out

  function step() {
    const now = clock(), g = orNull(() => grow(st, join(state, 'slots.log'))) ?? { heads: [] }
    if (g.mark) Object.assign(st, { base: [], heads: [] })
    if (g.heads.length) Object.assign(st, { heads: [...st.heads, ...g.heads].slice(-20), since: now, next: 0 })
    if (!st.heads.length || now < st.next) return   // 프로세스 조회는 비싸다 — 풀지 못한 머리줄이 있을 때만(오래 안 풀리면 30초에 한 번)
    if (now - st.since > 120_000) st.next = now + 30_000
    const lock = runLock(state)
    if (!lock) return
    const seen = look(ps, state, Number(lock.pid))
    if (!seen) return once('ps', '⚠ 프로세스를 조회하지 못해 배치 경계를 판단하지 못함 — 계속 기다린다')
    const { run, kids } = seen, [kid] = kids
    const settle = () => { st.base = kids.map(id); st.heads = [] }
    const skip = (key, why) => { once(key, `배치 경계지만 되물리지 않음 — ${why}`); settle() }
    if (!run || id(run) !== st.run || lock.token !== st.token) return skip('runner', '대기 시작 때의 러너가 아님')
    if (!kid) return   // 다음 배치를 준비 중(병렬 워크트리 등)이거나 통합 게이트 중
    // 진짜 머리줄은 앞 배치의 자식이 다 끝난 뒤에만 찍힌다 — 하나라도 살아 있으면 작업자 출력에 섞인 글이다. base 가 비었으면 이 라운드의 첫 배치일 수 있다
    if (!st.base.length || kids.some((k) => st.base.includes(id(k)))) return settle()
    if (!/\s--auto-plan(\s|$)/.test(run.cmd)) return skip('manual', '자동 편성 실행이 아님')
    const plan = orNull(() => readJson(planFile(state))), batches = plan && orNull(() => autoBatches(state, plan))
    if (!batches) return skip('manual', '수동 큐 라운드이거나 자동 편성인지 확인할 수 없음')
    const [story, ...more] = argOf(kid.cmd, '--stories')
    const batch = batches.find((b) => b?.label && st.heads.includes(b.label) && b.stories?.includes(story))
    if (kids.length > 1 || more.length || batch?.stories.length > 1 || !/\s--branch\s/.test(kid.cmd) || !st.heads.at(-1)) return skip('parallel', '순차로 도는 1스토리 배치가 아님')
    if (!batch) return skip('batch', '머리줄과 맞는 배치를 편성에서 찾지 못함')
    const norm = (s) => s.replace(/\//g, '\\').toLowerCase()
    if (!norm(kid.cmd).includes(`${norm(runner).replace(/\\+$/, '')}\\tools\\auto\\`)) return skip('folder', '이 러너 폴더의 작업이 아님')
    const hits = existsSync(hitFile(state)) ? orNull(() => readJson(hitFile(state))) : []
    if (!hits || hits.some((h) => pending(h) || h.story === story || h.label === batch.label)) return skip('hits', '지난 되물림 기록이 아직 정리되지 않음')
    const late = (s) => { once(`late${kid.pid}`, `배치 경계를 늦게 봄 — 다음 배치가 시작한 지 ${s}초가 넘어 되물리지 않고 다음 경계를 기다린다`); settle() }
    const age = Math.floor((clock() - msOf(kid.start)) / 1000)
    if (age > FRESH_S) return late(age)
    if (busy(runner, kid.start)) return skip(`worked${kid.pid}`, `다음 배치가 이미 일을 시작했거나 확인하지 못함(${story})`)
    const before = orNull(() => snapshot(plan, story, batch.label, argOf(kid.cmd, '--stages')))
    if (!before) return skip('plan', '편성 원장의 모양이 다름')

    const hit = { phase: 'asking', story, label: batch.label, pid: kid.pid, start: kid.start, before, parent: run.pid, runStart: run.start, left: null }
    put(hitFile(state), [...hits, hit])   // 끝내기 전에 의도를 남긴다 — 답을 받은 것만 확정으로 바꾼다
    const text = ps(state, ['-Parent', run.pid, '-Kill', kid.pid, '-Start', kid.start, '-MaxAge', FRESH_S], st.token ?? '', runner), said = text.split(/\r?\n/), got = said.filter((l) => !l.startsWith('tree '))
    hit.tree = leftOf(said, 'tree ') ?? []   // 이 줄이 없으면 끝내기까지 가지 않은 것
    const discard = () => hits.length ? put(hitFile(state), hits) : rmSync(hitFile(state), { force: true })
    if (/^(gone|fail|stop (cancel|lock|runner|age|worked|deadline)|busy (git|hold))$/.test(got[0])) {
      discard()
      if (got[0].startsWith('busy')) return once(`busy${kid.pid}`, `배치 경계 — ${got[0] === 'busy git' ? '깃 명령이 도는 중' : 'Codex 단계가 민감 파일을 옮겨 둔 중'}이라 되물리기를 미룸(pid ${kid.pid})`)   // 머리줄을 남겨 다음 바퀴에 다시
      if (got[0] === 'stop cancel' || got[0] === 'stop deadline') return
      if (got[0] === 'stop worked') return skip(`worked${kid.pid}`, `다음 배치가 이미 일을 시작했거나 확인하지 못함(${story})`)
      if (got[0] === 'stop age') return late(FRESH_S)
      return got[0] === 'gone' ? settle() : skip(got[0], { 'stop lock': '유지보수 잠금 주인이 내가 아님', 'stop runner': '러너 잠금이 바뀜' }[got[0]] ?? `다음 배치를 끝내지 못함(pid ${kid.pid})`)
    }
    st.done = true
    if (got[0] !== `killed ${kid.pid} node.exe`) {
      const again = look(ps, state, run.pid)
      if (again?.run && id(again.run) === st.run && again.kids.some((k) => id(k) === id(kid))) return discard()
      put(hitFile(state), [...hits, hit])
      return out.push(`⚠ 되물리기의 답을 받지 못함(${story} · pid ${kid.pid}) — 러너가 멈추면 남은 프로세스를 다시 확인한다`)
    }
    const left = leftOf(got), rest = got.slice(1).map((l) => /^killed (\d+ \S+)/.exec(l)?.[1]).filter(Boolean)
    put(hitFile(state), [...hits, { ...hit, phase: 'killed', left, hold: got.includes('hold') }])
    out.push(`배치 경계 — 막 시작한(${age}초) 다음 배치 「${batch.label}」 의 ${story} 를 되물림(pid ${kid.pid}${rest.length ? ` · 자손 ${rest.join(' · ')}` : ''}) — 러너가 라운드를 마감하기를 기다린다`)
    if (left?.length !== 0) out.push('⚠ 되물린 배치의 자손이 남았거나 확인하지 못함 — 러너가 멈추면 남은 프로세스를 다시 확인한다')
    if (got.includes('hold')) out.push(`⚠ 되물리는 순간 민감 파일(.env 류)이 옮겨져 있었다 — 임시 폴더 auto-story-codex-env-hold 의 ${kid.pid}-* 를 러너 폴더로 되돌릴 것`)
  }
}

/** 원장에서 이 스토리와 관련된 값 — 모양이 다르면 던진다. day = 그 스토리를 담은 가장 늦은 날짜 칸 · stops = 창마다 「75|라벨」 서명 수. */
function snapshot(s, story, label, stages, day) {
  const windows = s.windows ?? {}, count = (v) => { if (!Number.isInteger(v ?? 0)) throw new Error('모양이 다름'); return v ?? 0 }
  if (!isObj(s.days) || !isObj(windows) || !isObj(s.replans ?? {})) throw new Error('모양이 다름')
  day ??= Object.keys(s.days).filter((d) => s.days[d].planned?.includes(story)).sort().at(-1)
  if (!Array.isArray(s.days[day]?.planned)) throw new Error('모양이 다름')
  const stops = Object.fromEntries(Object.entries(windows).map(([w, v]) => { count(v.total); Object.values(v.sigs ?? {}).forEach(count); return [w, count(v.sigs?.[`75|${label}`])] }))
  return { day, stages, planned: s.days[day].planned.filter((x) => x === story).length, replans: count(s.replans?.[story]), stops }
}

/** 확정된 되물림의 스토리만 원장에서 되돌린다(러너가 멈춘 뒤에만) — 되물리기 직전 값과 비교해 run-night 이 이미 환불했거나 세지 않은 것은 그대로 둔다. */
export function refund({ state, read = readText }) {
  const path = hitFile(state)
  if (!existsSync(path)) return []
  const hits = readJson(path)
  if (hits.some(pending)) return ['⚠ 앞선 되물림 확인이 끝나지 않음 — 러너가 멈추면 남은 프로세스를 다시 확인한다']
  const todo = hits.filter((h) => h.phase === 'killed'), names = todo.map((h) => h.story).join('·')
  const out = hits.filter((h) => h.phase !== 'killed').map((h) => `⚠ ${h.phase === 'refunding' ? '되물린 스토리의 원장을 고치다 끊긴 기록' : '되물렸는지 확인 못 함'}(${h.story}) — 원장 안 고침`)
  const mayWrite = () => !existsSync(join(state, 'runner.lock')) && orNull(() => readText(join(state, 'gap-apply.lock')).trim()) === process.env.EDGE_LOCKLINE
  if (todo.length && !mayWrite()) { put(path, todo); return [...out, `⚠ 되물린 스토리(${names})의 원장 되돌리기를 미룸 — 러너가 아직 돌거나 유지보수 잠금이 내 것이 아님(다음 --batch-edge 요청이 이어받는다)`] }
  const tmp = `${planFile(state)}.batch-edge.tmp`
  let why = '그 사이 원장이나 러너가 움직임'
  if (todo.length) try {
    put(path, todo.map((h) => ({ ...h, phase: 'refunding' })))   // 여기서 끊기면 다음에는 고치지 않는다 — 두 번 빼지 않게
    for (let k = 0; k < 2 && why; k++) {
      const text = read(planFile(state)), s = parse(text), n = undo(s, todo)
      writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n', 'utf8')
      if (read(planFile(state)) !== text || !mayWrite()) continue
      renameSync(tmp, planFile(state)); why = ''
      out.push(`되물린 스토리(${names}) 보상 — 편성 기록 ${n.planned} · 차단기 ${n.stops} · 재계획 ${n.replans} 되돌림`)
    }
  } catch (e) { why = e?.code ?? (e instanceof SyntaxError ? 'JSON 깨짐' : e?.message) }
  if (todo.length && why) out.push(`⚠ 되물린 스토리(${names}) 보상 실패 — 편성 원장을 고치지 않았다(${why})`)
  rmSync(tmp, { force: true }); rmSync(path, { force: true })
  return out
}
function undo(s, hits) {
  const n = { planned: 0, stops: 0, replans: 0 }
  for (const { story, label, before } of hits) {
    const now = snapshot(s, story, label, before.stages, before.day), list = s.days[before.day].planned
    if (before.planned && now.planned >= before.planned) { list.splice(list.lastIndexOf(story), 1); n.planned++ }
    if (before.stages.includes('replan') && now.replans > before.replans) { if (--s.replans[story] === 0) delete s.replans[story]; n.replans++ }
    for (const [id, w] of Object.entries(s.windows ?? {})) {
      const sig = `75|${label}`, more = now.stops[id] - (before.stops[id] ?? 0)
      if (more <= 0) continue
      if (!(w.sigs[sig] -= more)) delete w.sigs[sig]
      w.total = Math.max(0, (w.total ?? 0) - more); n.stops += more
      w.stops = Math.max(0, ...Object.entries(w.sigs).filter(([k]) => k !== 'environment').map(([, v]) => v))
    }
  }
  return n
}

/** 부모가 죽은 자손은 stop-runner-tree.ps1 에서 놓칠 수 있다. 불명은 원래 러너까지 멈춘 뒤에만 해소한다. */
export function alive({ state, ps = callPs }) {
  const why = confirm(state, ps)
  if (!why) return []
  process.exitCode = 3
  return [`🔴 되물린 배치의 ${why} — lock 을 지우지 않고 멈춘다`]
}
/** 미확인 기록을 다시 조회해 푼다 — 다 풀리면 '' · 아니면 이유. */
function confirm(state, ps) {
  const path = hitFile(state), hits = orNull(() => readJson(path))
  if (!Array.isArray(hits) || !hits.length) return '기록 확인 불가'
  for (const h of hits.filter(pending)) {
    if (h.hold) return '민감 파일 복원 여부를 사람이 확인해야 함'
    if (!h.parent || !h.runStart || !h.pid || !h.start) return '프로세스 확인 불가'
    const args = ['-Parent', h.parent, '-Check', h.pid, '-Start', h.start]
    if (h.left === null) args.push('-RunStart', h.runStart)
    const ids = (h.left ?? h.tree ?? []).map((p) => `${p.pid}:${p.start}`).join(',')
    if (ids) args.push('-LeftIds', ids)
    const lines = ps(state, args).split(/\r?\n/)
    if (lines.includes('hold')) { h.hold = true; put(path, hits); return '민감 파일 복원 여부를 사람이 확인해야 함' }
    const left = leftOf(lines)
    if (!left) return '프로세스 확인 불가'
    h.left = left; put(path, hits)
    if (left.length) return `자손이 남아 있음(pid ${left.map((p) => p.pid).join(' ')})`
  }
  return ''
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, state, runner] = process.argv.slice(2)
  try { for (const l of { start, tick, refund, alive }[cmd]({ state, runner })) console.log(l) } catch (e) { console.log(String(e?.message ?? e).split('\n')[0]); process.exitCode = 1 }
}
