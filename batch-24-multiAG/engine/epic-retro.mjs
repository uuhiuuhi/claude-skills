// epic-retro.mjs — 에픽 회고를 러너가 맡는다(👤 2026-12-11 「러너로 옮겨줘」).
//
// 언제: 그 슬롯에 편성할 스토리가 0건일 때만(run-night `if (!sel)`) · 슬롯당 1건 · 자정 근처는 건너뜀.
// 무엇: 스토리가 전부 done 이고 `epic-N-retrospective` 가 done 이 아닌 에픽 하나를 골라
//       `claude -p` 작업자에게 /bmad-retrospective 를 비대화형으로 돌린다.
// 어디서: 러너 본 트리가 아니라 **임시 워크트리**(같은 HEAD · detached)에서 — 실패하면 워크트리만 지우니
//       본 트리의 다른 변경은 건드리지 않는다. 검증된 커밋만 러너 갈래(auto/*)에 fast-forward 한다.
// 허용 변경: ① 회고 문서 `epic-N-retro-YYYY-MM-DD.md`(새로 또는 수정) ② sprint-status.yaml 의 그 에픽 회고 줄 한 줄
//           ③ DECISIONS-INBOX.md(수정). 삭제·그 밖의 파일·다른 상태 줄 변경이 하나라도 있으면 커밋하지 않는다.
// 하지 않는 것: 스토리 만들기(조치 항목 → 일감 후보는 러너일감 몫) · 코드 · push.
// 끄기: auto.config.json `"retro": { "enabled": false }`.
//
// 하루 1회 틈 회고(E6 · 2026-12-21 · **기본 꺼짐**): `"retro": { "daily": { "enabled": true } }` 를 켜면 편성이 있는
//   라운드에서도(하향 동기 뒤 · 편성 전 = 스토리 작업자가 아직 없는 틈) 그날 회고를 아직 안 돌렸을 때 1건을 돌린다 —
//   편성 0 틈이 오지 않는 프로젝트(BarosOne)의 회고 막힘을 푼다. 유휴 경로(편성 0)와 이 경로는 **같은 일일 기록**
//   (epic-retro.json 의 `daily: { date, runs }` · 작업자를 띄운 횟수 — 실패도 1회)을 보고 써서 하루 상한
//   (`retro.daily.max` · 기본 1)을 함께 지킨다 — 켜면 유휴 경로도 이 상한을 따른다. 끄면 일일 기록을 읽지도 쓰지도
//   않는다(종전 동작 그대로). 자정 제한·에픽별 시도 상한·같은 날 같은 에픽 재시도 금지·리허설 제외·고정판 확인은 두 경로 공통.
// 스킬 없음(**retro.daily 를 켠 프로젝트만** · 끈 프로젝트는 확인하지 않는다 = 종전 동작): 작업자가 `bmad-retrospective`
//   스킬을 찾을 수 없으면(retroSkillReady) 시도·일일 기록을 소모하지 않고 경고 한 줄로 건너뛴다 — 스킬 없이 돌리면
//   실패만 쌓여 시도 상한(2)에 걸려 영영 안 돈다.
// 기록 파일(epic-retro.json): 쓰기는 원자 교체 · 없으면 빈 기록 · 읽기·형식 오류면 회고만 건너뛴다(상한이 풀리지 않게).
// 기한: 작업자는 spawnWithDeadline(기한 뒤 프로세스 트리 종료 · 대기 중 lock 심박) · git 호출은 GIT_TIMEOUT_MS.
import { spawn as nodeSpawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeJsonAtomic } from './metrics.mjs'
import { localGitFingerprintFor } from './runtime/providers/git-guard.mjs'
import { planSpawn } from './runtime/providers/spawn-safe.mjs'
import { spawnWithDeadline } from './spawn-deadline.mjs'

export const RETRO_DEFAULTS = Object.freeze({ enabled: true, model: 'opus', timeoutMin: 25, maxAttempts: 2 })
const ART_DEFAULT = '_bmad-output/implementation-artifacts'
const LOGS = 'auto-pipeline-logs/'

export function retroConfig(cfg = {}) {
  const r = cfg?.retro ?? {}
  return {
    enabled: r.enabled !== false,
    model: typeof r.model === 'string' && r.model ? r.model : RETRO_DEFAULTS.model,
    timeoutMin: Number(r.timeoutMin) > 0 ? Number(r.timeoutMin) : RETRO_DEFAULTS.timeoutMin,
    maxAttempts: Number(r.maxAttempts) > 0 ? Number(r.maxAttempts) : RETRO_DEFAULTS.maxAttempts,
    daily: { enabled: r.daily?.enabled === true, max: Number(r.daily?.max) >= 1 ? Math.floor(Number(r.daily.max)) : 1 },
  }
}

/** 오늘 회고 작업자를 띄운 횟수 — 일일 기록(state.daily)이 오늘 것이 아니거나 깨졌으면 0.
 *  당일에 옵션을 켠 경우를 위해 에픽별 `last` 가 오늘인 기록 수도 본다(같은 실행을 두 번 세지 않게 큰 쪽). */
export function dailyRuns(state = {}, today) {
  const d = state?.daily
  const counted = d && d.date === today && Number.isFinite(d.runs) && d.runs > 0 ? d.runs : 0
  const legacy = Object.entries(state ?? {}).filter(([k, v]) => k !== 'daily' && v?.last === today).length
  return Math.max(counted, legacy)
}

/** 기록 파일 읽기 — 없으면 빈 기록 · 읽기·형식 오류는 **던진다**(빈 기록으로 읽으면 하루 상한·시도 상한이 풀린다). */
export function readRetroState(file) {
  let text
  try { text = readFileSync(file, 'utf8') } catch (e) { if (e?.code === 'ENOENT') return {}; throw e } // 없음만 빈 기록 — 접근 실패는 던진다
  const st = JSON.parse(text)
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
  const count = (v) => Number.isInteger(v) && v >= 0
  if (!isObj(st)) throw new Error('epic-retro.json 형식 오류(객체 아님)')
  for (const [k, v] of Object.entries(st)) {
    const ok = k === 'daily' ? isObj(v) && typeof v.date === 'string' && count(v.runs) : isObj(v) && count(v.attempts) && typeof v.last === 'string'
    if (!ok) throw new Error(`epic-retro.json 형식 오류(${k})`)
  }
  return st
}
/** 기록 파일 쓰기 — 임시 파일에 다 쓴 뒤 rename(쓰다 죽어도 종전 파일이 온전히 남는다). */
export const writeRetroState = (file, st) => writeJsonAtomic(file, st)

export const GIT_TIMEOUT_MS = 120_000

export const RETRO_SKILL_REL = '.claude/skills/bmad-retrospective/SKILL.md'
/** 작업자가 /bmad-retrospective 를 찾을 수 있나. 작업자는 임시 워크트리(= HEAD 에 실린 파일만)에서 돌므로
 *  프로젝트 스킬은 **HEAD 에 커밋돼 있어야** 보인다(본 트리에만 있는 미추적 폴더는 안 보인다). 사용자 폴더 스킬도 인정.
 *  확인 자체가 실패하면 true — 모르면 막지 않는다(종전 동작). */
export function retroSkillReady({ cwd, userDirs = [], git = spawnSync } = {}) {
  if (userDirs.some((d) => d && existsSync(join(d, 'skills', 'bmad-retrospective', 'SKILL.md')))) return true
  const r = git('git', ['-C', cwd, 'ls-tree', '--name-only', 'HEAD', '--', RETRO_SKILL_REL], { encoding: 'utf8', timeout: GIT_TIMEOUT_MS })
  return r.status !== 0 || String(r.stdout ?? '').trim() !== ''
}

/** 회고 대기 에픽 번호(오름차순) — 그 에픽 스토리 줄이 1개 이상이고 **모든 줄의 값이 정확히 done**
 *  (deferred·blocked 등 어떤 다른 값이 섞여도 제외) · 회고 줄이 있고 done 이 아님. */
export function epicsDueForRetro(sprintText = '') {
  const stories = new Map() // 같은 키 중복은 마지막 줄이 이긴다(story-ledger.parseSprint 와 같은 규칙)
  const retro = new Map()
  for (const line of String(sprintText).split('\n')) {
    const s = /^ {2}((\d+)-\d+[^:]*): *([^\s#]+)/.exec(line)
    if (s) { stories.set(s[1], { epic: Number(s[2]), status: s[3] }); continue }
    const r = /^ {2}epic-(\d+)-retrospective: *([^\s#]+)/.exec(line)
    if (r) retro.set(Number(r[1]), r[2])
  }
  const due = []
  for (const [n, v] of retro) {
    if (v === 'done') continue
    const rows = [...stories.values()].filter((x) => x.epic === n)
    if (rows.length && rows.every((x) => x.status === 'done')) due.push(n)
  }
  return due.sort((a, b) => a - b)
}

/** 하나 고르기 — 시도 상한을 넘었거나 오늘 이미 시도한 에픽은 건너뛴다(같은 실패를 매 슬롯 반복하지 않는다). */
export function pickRetro(due = [], state = {}, { today, maxAttempts = RETRO_DEFAULTS.maxAttempts } = {}) {
  for (const n of due) {
    const s = state[String(n)] ?? {}
    if ((s.attempts ?? 0) >= maxAttempts) continue
    if (s.last === today) continue
    return n
  }
  return null
}

/** 자정(날짜 갈래가 바뀌는 때)까지 작업 상한 + 정리 10분이 남아 있어야 시작한다. */
export function deadlineOk(now = new Date(), timeoutMin = RETRO_DEFAULTS.timeoutMin) {
  const midnight = new Date(now); midnight.setHours(24, 0, 0, 0)
  return (midnight - now) / 60_000 >= timeoutMin + 10
}

export const retroDocPath = (art, n, today) => `${art}/epic-${n}-retro-${today}.md`

export function buildRetroPrompt(n, { today, art = ART_DEFAULT } = {}) {
  return [
    `/bmad-retrospective ${n}`,
    '',
    `[비대화형] 에픽 ${n} 회고를 사람 대화 없이 기록만으로 끝까지 진행하라. 승인/질문 없이 합리적 기본값으로. ⚠️ git commit·push·checkout·branch 절대 금지(git 은 차단돼 있다). 코드·테스트·설정 파일은 고치지 않는다. 임시 파일을 만들지 않는다.`,
    '',
    '절차:',
    `1) 에픽 ${n} 의 스토리 파일(${art}/${n}-*.md)·epics.md 해당 절·Review Findings·Dev Agent Record·미룬 작업 원장에서 그 에픽 관련 줄을 읽는다. 사람 발언이 필요한 단계(팀 토론·질문)는 기록에서 근거를 찾아 요약으로 대신한다.`,
    `2) 회고 문서를 ${retroDocPath(art, n, today)} 에 쓴다 — 잘된 점 · 막힌 점(근거 = 스토리 키·파일) · 교훈 · 다음 에픽 준비 · 조치 항목 표(번호 · 무엇 · 근거 · 담당 = runner | human · 권장 시점).`,
    `3) sprint-status.yaml 에서 \`epic-${n}-retrospective:\` 줄 하나만 값을 done 으로 바꾸고 줄 끝 주석에 「${today} 러너 회고 · 조치 N건(사람 M건)」을 적는다. 다른 줄은 한 글자도 건드리지 않는다(조치 항목 목록도 이 파일에 쓰지 않는다 — 회고 문서 표가 정본).`,
    `4) 담당 = human 인 조치(제품 범위·운영 판단·데이터 삭제·외부 발송·비밀값 등)가 있으면 ${art}/DECISIONS-INBOX.md 의 H1 바로 아래에 \`## 🟡 회고 질문 — 에픽 ${n} (${today})\` 절을 열고 항목마다 「질문(쉬운 말 한 문장) / 추천안 / 근거 / 안 정하면 어떻게 되나」를 적는다. 결정은 하지 않는다.`,
    '5) 스토리·에픽 등재는 하지 않는다 — 조치 항목을 일감으로 바꾸는 일은 러너일감(runner-feed) 몫이다. 위 세 파일 밖은 쓰지도 지우지도 않는다.',
    `6) 근거가 없는 조치는 지어내지 않는다. 조치가 0건이면 문서에 「조치 0건」이라고 적는다.`,
  ].join('\n')
}

/** 상태표 변경이 「에픽 N 회고 줄 하나가 done 으로」뿐인가 — 줄 수·다른 줄 전부 그대로여야 한다. */
export function sprintOnlyRetroChanged(before = '', after = '', n) {
  const a = String(before).replace(/\r\n/g, '\n').split('\n')
  const b = String(after).replace(/\r\n/g, '\n').split('\n')
  if (a.length !== b.length) return false
  const re = new RegExp(`^ {2}epic-${n}-retrospective: *`)
  let changed = 0
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue
    if (!re.test(a[i]) || !re.test(b[i])) return false
    if (!/^ {2}epic-\d+-retrospective: *done(\s|$)/.test(b[i])) return false
    changed++
  }
  return changed === 1
}

/** 바뀐 파일 판정 — entries = [{status:'A'|'M'|'D'|…, path}] (git diff --cached --no-renames --name-status). */
export function judgeRetroChanges(entries = [], { n, today, art = ART_DEFAULT, sprintBefore = '', sprintAfter = '' } = {}) {
  const doc = retroDocPath(art, n, today)
  const sprint = `${art}/sprint-status.yaml`
  const inbox = `${art}/DECISIONS-INBOX.md`
  const bad = entries.filter((e) => {
    if (e.path === doc) return !['A', 'M'].includes(e.status)
    if (e.path === sprint || e.path === inbox) return e.status !== 'M'
    return true
  })
  if (bad.length) return { ok: false, reason: 'outside-allowed', outside: bad.map((e) => `${e.status} ${e.path}`) }
  const paths = entries.map((e) => e.path)
  if (!paths.includes(doc)) return { ok: false, reason: 'no-retro-doc' }
  if (!paths.includes(sprint)) return { ok: false, reason: 'sprint-not-updated' }
  if (!sprintOnlyRetroChanged(sprintBefore, sprintAfter, n)) return { ok: false, reason: 'sprint-other-lines-changed' }
  return { ok: true, files: paths }
}

const lit = (p) => `:(literal)${p}`
const parseNameStatusZ = (out) => {
  const f = String(out ?? '').split('\0')
  const res = []
  for (let i = 0; i + 1 < f.length; i += 2) if (f[i]) res.push({ status: f[i][0], path: f[i + 1] })
  return res
}

/** 회고 작업자 1회 — 기한(timeoutMs)이 지나면 프로세스 트리째 끊고 바로 돌아온다(spawnWithDeadline · 동기 호출은
 *  Windows 에서 `claude.cmd` 의 손자가 파이프를 쥐면 기한 뒤에도 안 돌아왔다). 기다리는 동안 heartbeat 를 주기적으로 부른다. */
export async function runRetroWorker({ file, argv = [], dir, prompt, timeoutMs, env = process.env, heartbeat = null, heartbeatMs = 5 * 60_000, exec = spawnWithDeadline, plan = planSpawn }) {
  const p = plan(file, argv, { env }) // `.cmd` 심은 cmd.exe 경유(spawnSafe 와 같은 계획)
  const hb = heartbeat ? setInterval(() => { try { heartbeat() } catch { /* 심박 실패는 작업 결과가 아니다 */ } }, heartbeatMs) : null
  try {
    const r = await exec(p.file, p.argv, {
      cwd: dir, input: prompt, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs, env,
      spawn: (f, a, o) => nodeSpawn(f, a, { ...o, windowsVerbatimArguments: p.verbatim === true }),
    })
    return { code: r.status ?? 1, timedOut: r.timedOut === true || r.error?.code === 'ETIMEDOUT' }
  } finally { if (hb) clearInterval(hb) }
}

/** 임시 워크트리 안에서 실행·판정·커밋 → 러너 갈래 fast-forward. 실 git 을 쓴다(시험은 임시 저장소로).
 *  runWorker(dir, prompt) → {code, timedOut}(Promise 도 됨) — 깃 차단막·자격 제거는 호출부(run-night)가 씌운다.
 *  onStart() = 준비(갈래 확인·워크트리 생성)가 끝나 작업자를 띄우기 직전에 1회 — 그 전에 실패하면 `notStarted: true`. */
export async function retroInWorktree({ cwd, n, today, art = ART_DEFAULT, prompt, runWorker, wtRoot, branchPrefix = 'auto/', git = spawnSync, message, onStart = null }) {
  const g = (dir, args) => git('git', ['-C', dir, '-c', 'core.quotePath=false', ...args], { encoding: 'utf8', timeout: GIT_TIMEOUT_MS })
  const out = (r) => (r.stdout ?? '').trim()
  const branch = out(g(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']))
  if (!branch.startsWith(branchPrefix)) return { ok: false, notStarted: true, reason: `not-on-runner-branch(${branch || '?'})` }
  const base = out(g(cwd, ['rev-parse', 'HEAD']))
  if (!/^[0-9a-f]{40}$/.test(base)) return { ok: false, notStarted: true, reason: 'no-head' }
  mkdirSync(wtRoot, { recursive: true })
  const dir = join(wtRoot, `epic-${n}-${Date.now()}`)
  try {
    const add = g(cwd, ['worktree', 'add', '--detach', '-q', dir, base]) // try 안 — 기한에 걸려 반쯤 만들어진 폴더도 finally 가 치운다
    if (add.status !== 0) return { ok: false, notStarted: true, reason: `worktree-add-failed: ${(add.stderr ?? '').trim().split('\n')[0]}` }
    const sprintRel = `${art}/sprint-status.yaml`
    const sprintBefore = readFileSync(join(dir, sprintRel), 'utf8')
    const fpBefore = localGitFingerprintFor(dir)
    onStart?.()
    const w = await runWorker(dir, prompt)
    if (w.code !== 0) return { ok: false, reason: w.timedOut ? 'worker-timeout' : `worker-exit-${w.code}` }
    if (out(g(dir, ['rev-parse', 'HEAD'])) !== base || localGitFingerprintFor(dir) !== fpBefore) return { ok: false, reason: 'worker-touched-git' }
    if (g(dir, ['add', '-A']).status !== 0) return { ok: false, reason: 'stage-failed' }
    const diff = g(dir, ['diff', '--cached', '--no-renames', '--name-status', '-z', base])
    if (diff.status !== 0 || diff.error) return { ok: false, reason: 'diff-failed' } // 실패·기한 초과의 부분 출력으로 판정하지 않는다(커밋은 인덱스 전체를 담는다)
    let entries = parseNameStatusZ(diff.stdout)
    // 작업자가 남긴 새 로그(auto-pipeline-logs/ 아래 새 파일)는 싣지 않는다 — 워크트리와 함께 버려진다.
    // 이미 추적 중인 로그를 바꾼 것은 허용 밖으로 판정된다.
    const newLogs = entries.filter((e) => e.status === 'A' && e.path.includes(`/${LOGS}`)).map((e) => e.path)
    if (newLogs.length && g(dir, ['rm', '--cached', '-q', '--', ...newLogs.map(lit)]).status !== 0) return { ok: false, reason: 'stage-failed' }
    entries = entries.filter((e) => !newLogs.includes(e.path))
    const sprintAfter = existsSync(join(dir, sprintRel)) ? readFileSync(join(dir, sprintRel), 'utf8') : ''
    const j = judgeRetroChanges(entries, { n, today, art, sprintBefore, sprintAfter })
    if (!j.ok) return j
    const c = g(dir, ['-c', 'core.editor=true', 'commit', '-q', '-m', message])
    if (c.status !== 0) return { ok: false, reason: `commit-failed: ${(c.stderr ?? c.stdout ?? '').trim().split('\n')[0]}` }
    const sha = out(g(dir, ['rev-parse', 'HEAD']))
    // 러너 갈래가 그대로일 때만 앞으로 감기 — 본 트리의 다른 변경과 겹치면 merge 가 거부하고 아무것도 안 바뀐다.
    if (out(g(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])) !== branch || out(g(cwd, ['rev-parse', 'HEAD'])) !== base) return { ok: false, reason: 'runner-head-moved' }
    const ff = g(cwd, ['merge', '--ff-only', '-q', sha])
    if (ff.status !== 0) return { ok: false, reason: `ff-failed: ${(ff.stderr ?? '').trim().split('\n')[0]}` }
    return { ok: true, sha, files: j.files }
  } finally {
    g(cwd, ['worktree', 'remove', '--force', dir])
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
    g(cwd, ['worktree', 'prune'])
  }
}

/** 고르기 → 일일 상한 → 사전 점검 → 스킬 확인(daily 켠 프로젝트만) → 실행(작업자 직전에 시도·일일 기록). 부수효과는 deps 로 받는다.
 *  trigger: 'idle'(편성 0 라운드 · 종전 경로) | 'daily'(편성이 있어도 하루 1회 · retro.daily.enabled 일 때만).
 *  deps: readSprint() · readState() (던지면 회고만 건너뜀) · writeState(s) · preflight() (던지면 시도 소모 없이 중단) · now()
 *        · run(n, prompt, rc, onStart) → {ok, reason?, sha?, notStarted?}(Promise 도 됨) — 작업자를 띄우기 직전에 onStart() 를
 *          부르면 그때 시도를 기록한다 · 안 부르고 돌아오면 돌아온 뒤 기록(보수적) · `notStarted: true`(준비 실패)면 기록하지 않는다
 *        · skillReady() (false 면 시도 소모 없이 중단 · 없거나 던지면 통과 · retro.daily 를 켰을 때만 부른다)
 *  반환: { ran:false, why } | { ran:true, epic, ok, reason?, sha? } */
export async function runEpicRetro({ cfg = {}, today, art = ART_DEFAULT, dryRun = false, trigger = 'idle', deps }) {
  const rc = retroConfig(cfg)
  if (!rc.enabled) return { ran: false, why: 'disabled' }
  if (trigger === 'daily' && !rc.daily.enabled) return { ran: false, why: 'daily-off' }
  if (dryRun) return { ran: false, why: 'dry-run' }
  const due = epicsDueForRetro(deps.readSprint())
  let state
  try { state = deps.readState() ?? {} } catch (e) { return { ran: false, why: `state-unreadable: ${e?.message ?? e}` } }
  const n = pickRetro(due, state, { today, maxAttempts: rc.maxAttempts })
  if (n == null) return { ran: false, why: due.length ? 'all-attempted' : 'none-due' }
  if (rc.daily.enabled && dailyRuns(state, today) >= rc.daily.max) return { ran: false, why: 'daily-cap' }
  if (!deadlineOk(deps.now?.() ?? new Date(), rc.timeoutMin)) return { ran: false, why: 'near-midnight' }
  try { deps.preflight?.() } catch (e) { return { ran: false, why: `preflight: ${e?.message ?? e}` } }
  let skill = true
  if (rc.daily.enabled) try { skill = deps.skillReady?.() !== false } catch { /* 확인 실패 = 모름 — 막지 않는다 */ }
  if (!skill) return { ran: false, why: 'skill-missing' }
  let recorded = false
  const record = () => {
    if (recorded) return
    recorded = true
    const runs = dailyRuns(state, today) // 아래에서 last 를 오늘로 바꾸기 전에 센다
    const s = state[String(n)] ?? {}
    state[String(n)] = { attempts: (s.attempts ?? 0) + 1, last: today }
    if (rc.daily.enabled) state.daily = { date: today, runs: runs + 1 }
    deps.writeState(state)
  }
  let r
  try { r = await deps.run(n, buildRetroPrompt(n, { today, art }), rc, record) } catch (e) { record(); throw e }
  if (r?.notStarted) return { ran: false, why: `prep: ${r.reason}` } // 작업자를 못 띄웠다 — 시도·일일 몫 비소모
  record()
  if (r.ok) { state[String(n)] = { ...state[String(n)], doneAt: today, sha: r.sha }; deps.writeState(state) }
  return { ran: true, epic: n, ...r }
}
