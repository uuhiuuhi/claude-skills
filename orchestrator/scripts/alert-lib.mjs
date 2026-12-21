#!/usr/bin/env node
/**
 * alert-lib.mjs — 총괄(orchestrator) 경보 길: 루프 세대 · 사건 · 발송 덩어리 · 기록 (O4 · 2026-12-21 · 교차 검토 반영판)
 *
 * LLM 0 · 외부 의존성 0 · Node 20 이상 · 자식 프로세스 0 · 네트워크 0.
 * 계획 = docs/briefs/orchestrator-2026-12-20/PLAN.md 4절 · 5절 O4 · 10절 N5·N6. 창이 부르는 순서 = orchestrator/references/alert-path.md.
 *
 * 쓰는 곳 = 총괄 폴더 **`~/.orchestrator` 고정**(운영은 `--dir`·환경변수로 못 바꾼다) 안의 정해진 이름뿐.
 *   시험만 `ORCH_TEST_DIR`(임시 폴더 아래 시험 폴더 안의 `.orchestrator` — testRoot · orch-record·orch-scan 과 같은 규칙)로 바꿔 넣고, 그때만 `--config` 를 받는다.
 *   **설정(projects.json — 러너 경로 목록)을 못 읽거나 모양이 틀리면 잠금·사건·기준·세대·기록 쓰기와 발송을 모두 거부한다(코드 6)** — status·events(읽기만)만 된다.
 *   loop.json     { gen, owner, startedAt, heartbeatAt, hb } — 루프 세대(N5). hb = heartbeatAt 사본(orch-scan O2 가 읽는 이름)
 *   loop.run      지금 도는 대기 루프 1개의 표식(같은 세대 중복 기동 금지)
 *   loop.lock.<번호>   총괄 폴더 안 모든 쓰기를 인계(takeover)와 한 줄로 세우는 짧은 잠금(30초)
 *   baseline.json 프로젝트별 needs-human 비교 기준(snapshotNeedsHuman · 글 칸 없음) + 마지막 검사 시각 + 낡음 보류 표시
 *   events/<id>.json  사건 1건(id = 종류-지문 · 자유 문장 없음) — 읽은 글은 quote 칸에 한 줄로 잘라 담기만 한다(로컬 확인용)
 *   alerts.lock.<번호> 발송 잠금(만료 2분 · 담당·발송 id·만료 시각 — N6)
 *   alerts.log    추가 전용 · 한 줄 JSON · 자유 문장 없음(맨 앞 칸 at)
 *   alerts.log.quarantine-<시각>   손상·크기 초과로 격리한 옛 기록 원본(덮어쓰지 않는다 · 사람이 볼 자료 — 이 모듈은 다시 읽지 않는다)
 * 잠금 = 번호가 가장 큰 파일이 지금의 잠금. 얻기·만료 회수 = 「다음 번호 파일을 없을 때만 만들기」 한 번(원자적 · 한 곳만 이긴다).
 *   번호는 오르기만 한다 — 만든 뒤 더 큰 번호가 보이면(청소된 지난 번호를 늦게 다시 만든 것) 내 파일을 치우고 물러난다.
 *   놓기 = 내 번호 파일에 released 표시(남의 번호 파일은 만지지 않는다). 만료 전에는 자기 잠금도 다시 잡지 못한다.
 *   잠금 파일이 아닌 모든 쓰기는 **확정 직전에** 내가 쥔 loop.lock(번호·토큰·만료 전)과 내 세대를 다시 확인한다(잃었으면 쓰지 않고 코드 8·3).
 *   한계: 파일만으로는 OS 수준의 배타 잠금이 아니다 — 그 재확인과 실제 쓰기 시스템 호출 사이의 아주 짧은 틈은 남는다.
 * 경로 검사: 경로 마디가 runner-feed·queue*·gitrunner·*-auto·*-runner·orch-level.json 이면 거부
 *   · projects.json 의 러너 클론·상태 폴더 안(또는 그것을 품는 폴더) 거부 · 폴더 밖(링크로 빠지는 곳 포함)·허용 이름 밖 파일 거부
 *   · alerts.log 는 열 때마다 보통 파일 1개인지(링크·하드링크 아님) 확인한다.
 * 읽는 곳 = projects.json · 각 프로젝트 `<state>/needs-human.json`(needs-human-lib) · 총괄 폴더 · `mode.json`(읽기만 — 쓰는 쪽 = O5·👤).
 *
 * 불변식 7(읽은 글은 자료): needs-human 의 evidence·ask·id 등은 사건 파일 quote 칸(로컬)에만 한 줄로 담는다.
 *   **휴대폰으로 나가는 문장은 고정 문장뿐** — 재료 = 검증된 프로젝트 이름·사건 종류·심각도·이 모듈이 계산한 숫자.
 *   읽은 글이 무엇을 시켜도 이 모듈의 분기·경로·명령은 바뀌지 않는다(실행 통로 자체가 없다 — 시험이 소스를 검사).
 * 불변식 8(조용한 실패 금지): 상태 = requested / received(👤 확인 때만 · 그 발송이 requested 로 확정된 뒤에만) / unknown / undeliverable / skipped-active.
 *   「마지막 received」·24시간 중복 방지·하루 상한은 requested·received 만 센다. 기록 판독기 = readAlertLog(orch-scan 도 같이 쓴다).
 *   **기록 손상이 푸시를 무기한 멈추지 않는다**(3차 sol high — 조용히 멈추느니 한 번 더 보낸다): 깨진 줄이 1줄이라도 있거나 크기 상한을 넘으면
 *   쓰는 명령의 첫머리(prepare)가 원본을 `alerts.log.quarantine-<시각>` 으로 격리하고(이름 바꾸기만 · 원본이 보통 파일 1개일 때만), 읽히는 줄 중 최근 7일 발송·ack·takeover 와
 *   **닫히지 않은(ack 없는) 사건에 이어진 줄 전부(나이 무관 — 재발송·재시도 한도 되살아남 방지)** 만 새 기록으로 옮긴 뒤
 *   (`log-recovered` 1줄) 정상 흐름을 잇는다. 복구 뒤 24시간 안 첫 발송 문장에 「경보 기록 복구됨 — 중복 알림 가능」을 한 번 붙인다.
 *   **복구 자체가 실패하거나 기록을 아예 못 읽을 때만** 발송 판정을 멈춘다(코드 6). 읽기만 하는 status 는 고치지 않고 손상 상태를 그대로 「모름」으로 낸다.
 *   세대 파일(loop.json)과 인계 기록(takeover 줄)도 같은 첫머리에서 맞춘다 — 인계는 「기록 먼저 → 세대 파일」 순서라 어느 쪽이 끊겨도 다음 호출이 잇는다.
 *
 * 명령(출력 = JSON 한 줄 · 행위자 = `--owner <세션id> --gen <n>` 또는 `--insurance --round <insurance 가 돌려준 회차 id>`):
 *   takeover --owner S --expect-gen N   새 창의 첫 인계(N = status 의 currentGen · gen+1 · 늦게 온 인계·물러난 세션은 거부)
 *   loop-start | tick --token T | loop-stop --token T     alert-wait.sh 가 부른다
 *   check                         needs-human 검사 → 새 사건 파일
 *   events [--all]                사건 목록(기본 = 안 끝난 것 · quote = 로컬 확인용 인용)
 *   send-begin                    잠금 → 중복·상한 확인 → requested 기록 → 보낼 고정 문장 + **시도 토큰(attempt)**(잠금은 send-finish 까지 · 2분 만료)
 *   send-check <sendId> --attempt T   푸시 도구를 부르기 직전 확인 — go:true 일 때만 푸시(기록이 온전하면 읽기만 · 기록 복구가 안 되면 코드 6)
 *   send-finish <sendId> <결과> --attempt T   결과 확정 + 잠금 놓기(그 시도·그 주인만 · 확정된 결과는 바꾸지 않는다)
 *       received 는 --human-confirmed + 그 발송이 requested 로 확정돼 있을 때만(시도 토큰 불필요 — 나중에 보고 창이 확인)
 *   ack <사건id>... | --all       사건 처리 표시(요청이 실제로 나간 사건만 · 보고 창이 id 로 짚으면 기록용·포기한 사건도 — 상한 대기·재시도 대기는 닫히지 않는다)
 *   insurance                     보험 예약의 첫 명령(심박·미ack·주 1회 모드·월요일 시험 판단 → action none/send · line = 끝줄 · round = 이번 회차 id
 *                                 · 설정 오류·저하여도 action none + 저하 line 을 낸다 — 코드 6)
 *   test-alert                    시험 경보 사건 만들기(오늘 1회)
 *   status                        보고 창용 요약(읽기만)
 * 종료 코드: 0 정상 · 2 사용법/입력 · 3 내 세대 아님(아무것도 안 씀) · 4 발송 잠금·중복 기동·발송권 없음·시도 불일치·이미 확정된 발송 · 5 경로 거부
 *   · 6 저하(설정 실패 · 기록 복구 실패 · 기록·사건 폴더를 못 읽음 — 쓰기·발송 판정 중단) · 7 주 1회 모드 루프 수명 끝
 *   · 8 loop.lock 을 10초 안에 못 잡음 또는 쓰기 직전에 잃음(잠시 뒤 다시) · 10 새 사건(tick·check)
 */
import {
  readFileSync, writeFileSync, renameSync, linkSync, unlinkSync, mkdirSync, readdirSync, realpathSync,
  openSync, closeSync, fstatSync, lstatSync, statSync, readSync, writeSync,
} from 'node:fs'
import { join, resolve, dirname, basename, isAbsolute, sep } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { createHash, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { readNeedsHuman, snapshotNeedsHuman, SEVERITIES } from './needs-human-lib.mjs'

export const EXIT = { OK: 0, USAGE: 2, NOT_OWNER: 3, BUSY: 4, REFUSED: 5, DEGRADED: 6, EXPIRED: 7, LOCKED: 8, EVENTS: 10 }
export const STATUSES = ['requested', 'received', 'unknown', 'undeliverable', 'skipped-active']
export const LOCK_TTL_MS = 2 * 60000 // 발송 잠금 만료(N6)
export const PUSH_MARGIN_MS = 60000 // send-check: 잠금이 이만큼 남아 있어야 푸시해도 된다(푸시 도중 만료·회수 방지)
export const RESUME_MAX = 1 // 같은 행위자가 끝맺지 못한 발송을 같은 sendId 로 이어받는 횟수
export const DEDUPE_MS = 24 * 3600000 // 같은 id 24시간 1번
export const DAILY_CAP = 4 // 하루(최근 24시간) 낱건 상한 — 넘으면 묶음 1건
export const RETRY_MAX = 3 // 미전송 재시도 상한(첫 발송 뒤 24시간 안)
export const RETRY_GAP_MS = 30 * 60000 // 같은 사건 재시도 사이 최소 간격(한 보험 회차에 한 번)
export const UNACKED_MIN = 15 // ack 없는 사건이 이만큼 지나면 보험이 직접 처리
export const LOOP_STALE_MIN = 5 // 루프 심박(1분)이 이만큼 없으면 루프 사망으로 본다
export const LOOP_DUP_MS = 3 * 60000 // 같은 세대 루프의 심박이 이보다 새것이면 중복 기동 거부
export const WEEKLY_LOOP_MAX_MS = 26 * 3600000 // 주 1회 모드: 한 세대의 루프는 인계 뒤 26시간까지만(그 뒤 다시 켜지 않는다)
// 「관측 끊김」(PC 잠듦·재시작) 판정 = 직전 검사와의 틈이 그 검사 주체의 정상 간격을 넘었을 때만
export const OBSERVE_GAP_MS = 10 * 60000 // 루프(1분 간격)
export const INS_GAP_LOOP_MS = 150 * 60000 // 보험 2시간 간격 + 여유 30분
export const INS_GAP_DIRECT_MS = 90 * 60000 // 주 1회 모드 보험 1시간 간격 + 여유 30분
export const STALE_GRACE_MS = 35 * 60000 // 관측 끊김 뒤 처음 본 낡음은 감시자(30분 주기)가 한 번 돌 시간을 준 뒤에만 사건으로
export const TEXT_MAX = 240
export const LOG_MAX_BYTES = 8 * 1024 * 1024 // alerts.log 가 이보다 크면 통째로 읽지 않는다(too-big) — 쓰는 명령이 격리·순환한다(recoverLog)
export const LOG_KEEP_MS = 7 * 24 * 3600000 // 격리·순환 때 새 기록으로 옮기는 범위(최근 7일 발송·ack·takeover) — 닫히지 않은 사건에 이어진 줄은 이 범위와 상관없이 남긴다
export const RECOVER_READ_MAX = 64 * 1024 * 1024 // 복구 때 원본에서 읽는 양(이보다 크면 끝부분만 — 추가 전용이라 최근 기록은 끝에 있다)
export const RECOVERY_NOTICE = '경보 기록 복구됨 — 중복 알림 가능' // 복구 뒤 24시간 안 첫 발송 문장 끝에 한 번(고정 문장)
const COUNTED = new Set(['requested', 'received'])
const UNDELIVERED = new Set(['unknown', 'undeliverable', 'skipped-active'])
const STOP_KINDS = new Set(['new', 'worsened']) // 실제 정지 사건(해결·경로 장애·시험은 「실제 정지 푸시」가 아니다)
const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_CONFIG = join(HERE, '..', 'projects.json')
const LOCK_FILE = /^(loop|alerts)\.lock\.\d{1,12}(\.tmp-[a-f0-9]{8})?$/
const ROUND_ID = /^r-[A-Za-z0-9-]{1,40}$/
const BAD_SEGMENT = /^(runner-feed|queue.*|gitrunner|.*-auto|.*-runner|orch-level\.json)$/i
const ALLOWED = /^(loop\.json|loop\.run|loop\.lock\.\d{1,12}|alerts\.lock\.\d{1,12}|alerts\.log|alerts\.log\.quarantine-\d{14}(-[2-9])?|baseline\.json|events\/[A-Za-z0-9._-]{1,100}\.json)$/
const KEEP_TYPES = new Set(['send', 'ack', 'takeover', 'log-recovered'])
const EVENT_TYPES = new Set(['send', 'capped', 'gave-up']) // 사건 id 목록(events)을 싣는 줄 — 닫히지 않은 사건의 것은 순환에서 빼지 않는다
const SCRATCH = /\.tmp-[a-f0-9]{8}$/
const OWNER_ID = /^[A-Za-z0-9_.:-]{1,80}$/
const SAFE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,29}$/u
const INSURANCE = Object.freeze({ role: 'insurance' })

class AlertError extends Error { constructor(exit, why) { super(why); this.exit = exit } }
const fail = (exit, why) => { throw new AlertError(exit, why) }
const isDegraded = (e) => e instanceof AlertError && e.exit === EXIT.DEGRADED
const iso = (ms) => new Date(ms).toISOString()
const pad = (n) => String(n).padStart(2, '0')
export const localDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
const sha = (s) => createHash('sha256').update(s).digest('hex')
const rand = (n = 4) => randomBytes(n).toString('hex')
const norm = (p) => { const s = resolve(p).replace(/[\\/]+$/, ''); return process.platform === 'win32' ? s.toLowerCase() : s }
const within = (child, parent) => { const c = norm(child); const p = norm(parent); return c === p || c.startsWith(p + sep) }
const sleep = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }
const label = (actor) => (actor.role === 'owner' ? `owner:${actor.owner}:${actor.gen}` : actor.round ? `insurance:${actor.round}` : 'insurance')
const byInsurance = (who) => typeof who === 'string' && who.startsWith('insurance')

/** 읽은 글 → 한 줄 인용(제어 문자·줄바꿈·인용 괄호 제거 · 길이 자름). 글자가 아니면 빈 글. */
export function oneLine(v, max = 80) {
  const flat = (typeof v === 'string' ? v : '').replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').replace(/[「」]/g, "'").replace(/\s+/g, ' ').trim()
  const cp = Array.from(flat)
  return cp.length > max ? `${cp.slice(0, max - 1).join('')}…` : flat
}

// ── 경로 검사 ────────────────────────────────────────────────────────────────
/** 실제 경로 — 있는 데까지는 링크를 풀고, 아직 없는 꼬리는 그대로 붙인다. */
function realPath(p) {
  let cur = resolve(p); const tail = []
  for (;;) {
    try { return join(realpathSync.native(cur), ...tail) } catch {
      const up = dirname(cur)
      if (up === cur) return resolve(p)
      tail.unshift(basename(cur)); cur = up
    }
  }
}

/**
 * 시험 주입 폴더(ORCH_TEST_DIR)의 **공통 규칙** — alert-lib·orch-record·orch-scan 이 이 함수 하나를 쓴다:
 * 이 PC 임시 폴더 아래 「시험 폴더」 안의 `.orchestrator`(임시 폴더 바로 밑은 안 됨 · 절대 경로). 통과 = 실제 경로 · 아니면 null.
 */
export function testRoot(injected) {
  if (typeof injected !== 'string' || !isAbsolute(injected)) return null
  const root = realPath(injected); const tmp = realPath(tmpdir())
  return basename(root) === '.orchestrator' && within(root, tmp) && norm(dirname(root)) !== norm(tmp) ? root : null
}

/** projects.json → { projects } 또는 { error, projects: [] }. 러너 경로(clone·state)는 절대 경로여야 한다 — 하나라도 틀리면 통째로 실패(목록 없이 쓰지 않게). */
export function loadConfig(configPath) {
  try {
    const cfg = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''))
    if (!Array.isArray(cfg?.projects) || !cfg.projects.length) return { error: 'projects 배열이 비었음', projects: [] }
    const abs = (v) => typeof v === 'string' && isAbsolute(v)
    const projects = []
    for (const p of cfg.projects) {
      if (typeof p?.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(p.id) || !abs(p.state) || !abs(p.clone)) return { error: 'projects 항목의 id·clone·state 칸이 잘못됨(경로는 절대 경로)', projects: [] }
      projects.push({ id: p.id, name: oneLine(p.name ?? p.id, 30), state: p.state, clone: p.clone, configProject: typeof p.configProject === 'string' ? p.configProject : null, gitrunnerDir: typeof p.release?.gitrunnerDir === 'string' ? p.release.gitrunnerDir : null })
    }
    return { projects }
  } catch (e) { return { error: `projects.json 읽기 실패: ${oneLine(e?.message, 100)}`, projects: [] } }
}
const configWhy = (ctx) => `설정(projects.json) 오류 — 러너 경로 목록을 모르므로 쓰기·발송 중단: ${ctx.config.error}`

/**
 * 실행 문맥. dir = 총괄 폴더(검사 통과한 실제 경로) · now = 기준 시각(ms · 시험용으로만 바꾼다).
 * 운영 = `~/.orchestrator` 고정 + 이 스킬의 projects.json 고정. 시험 주입(testDir 또는 환경변수 ORCH_TEST_DIR)일 때만 다른 폴더·다른 설정을 받는다 —
 * 그 폴더는 testRoot 규칙을 통과해야 한다. 여기서는 아무것도 만들지 않는다(폴더는 첫 쓰기 때).
 * 설정을 못 읽으면 config.error 가 실린다 — 그 문맥으로는 읽기(status·events)만 되고 모든 쓰기는 guarded 에서 거부된다.
 */
export function openContext({ testDir, configPath, now, env = process.env } = {}) {
  const nowMs = now === undefined || now === null ? null : now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.parse(now)
  if (nowMs !== null && !Number.isFinite(nowMs)) fail(EXIT.USAGE, '--now 를 시각으로 읽지 못함')
  const injected = testDir ?? env.ORCH_TEST_DIR ?? null
  let root
  if (injected) {
    root = testRoot(injected)
    if (!root) fail(EXIT.REFUSED, `시험 폴더는 임시 폴더 아래 시험 폴더 안의 .orchestrator 여야 함: ${oneLine(String(injected), 120)}`)
  } else {
    if (configPath) fail(EXIT.REFUSED, '운영 실행은 설정 경로를 받지 않는다(시험 주입 ORCH_TEST_DIR 일 때만)')
    root = realPath(join(homedir(), '.orchestrator'))
    if (norm(root) !== norm(join(realPath(homedir()), '.orchestrator'))) fail(EXIT.REFUSED, `~/.orchestrator 가 다른 곳을 가리킴(링크): ${root}`)
  }
  const config = loadConfig(configPath ?? DEFAULT_CONFIG)
  for (const seg of root.split(/[\\/]+/)) if (BAD_SEGMENT.test(seg)) fail(EXIT.REFUSED, `총괄 폴더 경로에 금지 마디 「${seg}」: ${root}`)
  for (const p of config.projects) {
    for (const other of [p.state, p.clone, p.gitrunnerDir]) {
      if (!other) continue
      const o = realPath(other)
      if (within(root, o) || within(o, root)) fail(EXIT.REFUSED, `총괄 폴더가 러너 폴더와 겹침: ${root} ↔ ${other}`)
    }
  }
  return { dir: root, config, test: !!injected, logCorrupt: 0, logRecovered: null, hold: null, now: () => nowMs ?? Date.now() }
}

/** 쓰기·지우기 대상 경로 — 설정이 온전하고 + 허용 이름 + 총괄 폴더 안(링크를 푼 실제 경로 기준)일 때만 돌려준다. */
export function guarded(ctx, rel) {
  if (ctx.config.error) fail(EXIT.DEGRADED, configWhy(ctx)) // 러너 경로 목록 없이는 잠금 파일 하나도 만들지 않는다
  const r = String(rel).replace(/\\/g, '/')
  if (!ALLOWED.test(r.replace(SCRATCH, ''))) fail(EXIT.REFUSED, `허용 목록 밖 파일: ${oneLine(r, 80)}`)
  const abs = join(ctx.dir, ...r.split('/'))
  if (!within(realPath(abs), ctx.dir)) fail(EXIT.REFUSED, `총괄 폴더 밖을 가리킴: ${oneLine(r, 80)}`)
  return abs
}

// ── 쓰기 기본 동작(전부 guarded 를 거친다 · 새 파일은 「없을 때만 만들기」라 기존 링크를 따라 쓰지 않는다) ──────
function retryBusy(fn) {
  for (let i = 0; ; i++) {
    try { return fn() } catch (e) {
      if (i >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e
      sleep(15 * (i + 1))
    }
  }
}
function ensureParent(abs) { mkdirSync(dirname(abs), { recursive: true }) }
/**
 * 쓰기 확정 **직전** 재확인 — 잠금 파일이 아닌 쓰기는 이 문맥이 쥔 loop.lock(번호·토큰·만료 전)과 행위자 세대가 그대로일 때만 한다.
 * 30초 임대가 끝나 회수된 옛 작업·인계 뒤에 깨어난 옛 세대가 뒤늦게 쓰지 못하게(코드 8·3 · 쓰지 않음). 잠금 파일 자체는 번호·토큰 규칙이 지킨다.
 */
function confirmHold(ctx, rel) {
  if (LOCK_FILE.test(rel)) return
  const h = ctx.hold
  if (!h) fail(EXIT.LOCKED, '쓰기 직전 확인: 쓰기 구간(loop.lock) 밖 — 쓰지 않음')
  const top = topLock(ctx, 'loop.lock')
  if (top.seq !== h.lock.seq || top.doc?.token !== h.lock.token || top.doc.released || !(Date.parse(top.doc.expiresAt) > ctx.now())) fail(EXIT.LOCKED, '쓰기 직전 확인: 쥐고 있던 loop.lock 을 잃음(만료·회수) — 쓰지 않음')
  if (h.actor && !isOwner(ctx, h.actor)) fail(EXIT.NOT_OWNER, '쓰기 직전 확인: 내 세대가 아님(다른 창이 인계) — 쓰지 않음')
}
function writeAtomic(ctx, rel, text) {
  const abs = guarded(ctx, rel); const tmp = guarded(ctx, `${rel}.tmp-${rand()}`)
  confirmHold(ctx, rel) // 폴더·임시 파일을 만들기 전에 한 번, 확정(이름 바꾸기) 직전에 한 번 더
  ensureParent(abs)
  writeFileSync(tmp, text, { flag: 'wx' })
  try { confirmHold(ctx, rel); retryBusy(() => renameSync(tmp, abs)) } catch (e) { try { unlinkSync(tmp) } catch { /* 남은 임시 파일은 무해 */ } throw e }
}
/** 없을 때만 만든다(원자적) → 만들었으면 true · 이미 있으면 false. */
function createOnce(ctx, rel, text) {
  const abs = guarded(ctx, rel); const tmp = guarded(ctx, `${rel}.tmp-${rand()}`)
  confirmHold(ctx, rel)
  ensureParent(abs)
  writeFileSync(tmp, text, { flag: 'wx' })
  try {
    confirmHold(ctx, rel)
    try { linkSync(tmp, abs); return true } catch (e) {
      if (e?.code === 'EEXIST') return false
      try { writeFileSync(abs, text, { flag: 'wx' }); return true } catch (e2) { if (e2?.code === 'EEXIST') return false; throw e2 } // 링크가 안 되는 파일 시스템
    }
  } finally { try { unlinkSync(tmp) } catch { /* 무해 */ } }
}
function removeFile(ctx, rel) { const abs = guarded(ctx, rel); confirmHold(ctx, rel); try { retryBusy(() => unlinkSync(abs)) } catch (e) { if (e?.code !== 'ENOENT') throw e } }
/** 기록 한 줄 추가 — 연 파일이 보통 파일 1개(링크·하드링크 아님)일 때만 쓴다. 앞 줄이 끊겨 있으면 줄을 바꿔 다음 기록을 지킨다. */
function appendLog(ctx, rec) {
  const abs = guarded(ctx, 'alerts.log')
  confirmHold(ctx, 'alerts.log')
  ensureParent(abs)
  const fd = openSync(abs, 'a+')
  try {
    const st = fstatSync(fd); const ls = lstatSync(abs)
    if (!st.isFile() || st.nlink !== 1 || ls.isSymbolicLink() || ls.ino !== st.ino || ls.dev !== st.dev) fail(EXIT.REFUSED, 'alerts.log 가 보통 파일 1개가 아님(링크·하드링크) — 쓰지 않음')
    let lead = ''
    if (st.size > 0) { const last = Buffer.alloc(1); readSync(fd, last, 0, 1, st.size - 1); if (last[0] !== 10) lead = '\n' }
    confirmHold(ctx, 'alerts.log')
    writeSync(fd, `${lead}${JSON.stringify({ at: iso(ctx.now()), ...rec })}\n`)
  } finally { closeSync(fd) }
}
function readJson(abs) { try { return JSON.parse(retryBusy(() => readFileSync(abs, 'utf8')).replace(/^\uFEFF/, '')) } catch { return null } }
const readState = (ctx, rel) => readJson(join(ctx.dir, ...rel.split('/')))

// ── 잠금(번호 파일 — 얻기·회수가 「다음 번호를 없을 때만 만들기」 한 번이라 두 곳이 함께 이길 수 없다) ───────────
function lockSeqs(ctx, name) {
  let names
  try { names = readdirSync(ctx.dir) } catch (e) { if (e?.code === 'ENOENT') return []; throw e }
  return names.filter((n) => n.startsWith(`${name}.`) && /^\d{1,12}$/.test(n.slice(name.length + 1))).map((n) => Number(n.slice(name.length + 1))).sort((a, b) => a - b)
}
/** 지금의 잠금 = 번호가 가장 큰 파일 → { seq, doc(null = 깨짐), busy(읽지 못함·막 만들어지는 중 = 쥐고 있는 것으로 본다) } */
function topLock(ctx, name) {
  for (let i = 0; i < 5; i++) {
    const seq = lockSeqs(ctx, name).at(-1) ?? 0
    if (!seq) return { seq: 0, doc: null, busy: false }
    const abs = join(ctx.dir, `${name}.${seq}`)
    try {
      const raw = readFileSync(abs, 'utf8')
      try { const doc = JSON.parse(raw); if (doc && typeof doc.token === 'string') return { seq, doc, busy: false } } catch { /* 아래에서 깨진 잠금으로 */ }
      return { seq, doc: null, busy: Date.now() - statSync(abs).mtimeMs < 5000 }
    } catch (e) { if (e?.code !== 'ENOENT') return { seq, doc: null, busy: true } } // ENOENT = 그 사이 치워짐 → 다시 본다
  }
  return { seq: 0, doc: null, busy: true }
}
const lockLive = (top, nowMs) => top.busy || (!!top.doc && !top.doc.released && Date.parse(top.doc.expiresAt) > nowMs)
/**
 * 잠금 번호 파일 만들기 — 번호는 오르기만 한다. 만든 뒤 더 큰 번호가 보이면(남이 이미 그 번호를 지나가 청소한 「지난 번호」를 늦게 다시 만든 것)
 * 내 파일을 치우고 물러난다. 지난 번호가 지워지는 것은 더 큰 번호가 생긴 뒤뿐이라, 다시 만든 쪽은 언제나 더 큰 번호를 보게 된다.
 */
export function claimLock(ctx, name, seq, doc) {
  if (!createOnce(ctx, `${name}.${seq}`, JSON.stringify(doc))) return false
  if (lockSeqs(ctx, name).at(-1) === seq) return true
  try { removeFile(ctx, `${name}.${seq}`) } catch { /* 남아도 더 큰 번호가 지금의 잠금이다 */ }
  return false
}
/**
 * 잠금 얻기. 지금의 잠금이 없거나·놓였거나·만료됐을 때만 다음 번호 파일을 만든다(만들기에 이긴 한 곳만 얻는다 · 남의 파일을 옮기거나 지우지 않는다).
 * 반환 = { name, token, seq, doc, reclaimed(만료돼 회수한 옛 잠금 | null) } 또는 null(누가 쥐고 있음 — 만료 전이면 자기 잠금이어도).
 */
function acquire(ctx, name, { ttlMs, holder, waitMs = 0 }) {
  const token = rand(8); const deadline = Date.now() + waitMs
  for (let tries = 0; tries < 400; tries++) {
    const top = topLock(ctx, name); const nowMs = ctx.now()
    if (!lockLive(top, nowMs)) {
      const seq = top.seq + 1
      const doc = { holder, token, seq, acquiredAt: iso(nowMs), expiresAt: iso(nowMs + ttlMs) }
      if (!claimLock(ctx, name, seq, doc)) continue // 같은 번호를 남이 먼저 만듦 · 지난 번호였음 → 다시 본다
      for (const s of lockSeqs(ctx, name)) if (s < seq) { try { removeFile(ctx, `${name}.${s}`) } catch { /* 지난 번호 청소는 다음 획득 때 다시 */ } }
      return { name, token, seq, doc, reclaimed: top.doc && !top.doc.released ? top.doc : null }
    }
    if (Date.now() >= deadline) return null
    sleep(40)
  }
  return null
}
/** 잠금 놓기 — 지금의 잠금이 내 번호·내 토큰일 때만 released 표시(아니면 아무것도 만지지 않는다). */
function release(ctx, lock) {
  const top = topLock(ctx, lock.name)
  if (top.seq === lock.seq && top.doc?.token === lock.token && !top.doc.released) writeAtomic(ctx, `${lock.name}.${lock.seq}`, JSON.stringify({ ...top.doc, released: true }))
}
/** 쓰기 구간. actor 를 주면 쓰기 확정 직전마다 그 세대도 다시 확인한다(confirmHold). 못 잡으면 코드 8 — 「중복 기동」(4)과 다른 코드다. */
function withLoopLock(ctx, fn, actor = null) {
  const lock = acquire(ctx, 'loop.lock', { ttlMs: 30000, holder: 'loop', waitMs: 10000 })
  if (!lock) fail(EXIT.LOCKED, 'loop.lock 을 10초 안에 못 잡음(다른 쓰기가 진행 중) — 잠시 뒤 다시')
  ctx.hold = { lock, actor }
  try { return fn() } finally { ctx.hold = null; release(ctx, lock) }
}

// ── 기록 읽기(없음 = 빈 이력 · 못 읽음·깨진 줄 = 저하 — 섞지 않는다) ─────────────────────────────────
const strs = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string')
const optBool = (o, ...keys) => keys.every((k) => o[k] === undefined || typeof o[k] === 'boolean')
/** 기록 한 줄의 필수 칸 검사(이 모듈이 쓰는 줄 종류만 · 모르는 종류 = 깨진 줄). */
function validLine(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o) || typeof o.at !== 'string' || !Number.isFinite(Date.parse(o.at))) return false
  switch (o.type) {
    case 'takeover': return Number.isInteger(o.gen) && o.gen >= 1 && typeof o.owner === 'string'
    case 'event': case 'event-repair': return typeof o.id === 'string' && typeof o.kind === 'string'
    case 'ack': return typeof o.id === 'string'
    case 'capped': case 'gave-up': return strs(o.events)
    case 'send': return typeof o.sendId === 'string' && !!o.sendId && STATUSES.includes(o.status) && strs(o.events) && strs(o.keys) && optBool(o, 'pending', 'resumed', 'test', 'stop', 'recoveryNotice')
    case 'log-recovered': return typeof o.from === 'string' && typeof o.quarantine === 'string'
    default: return false
  }
}
/**
 * **경보 기록(alerts.log) 공통 판독기** — alert-lib 와 orch-scan 이 이 함수 하나로 읽는다(읽기만).
 * 반환 { state, lines, corrupt, why }: state = absent(파일 없음 = 빈 이력) · ok · damaged(깨진 줄 ≥1 — lines 는 온전한 줄만)
 *   · too-big(크기 상한 초과 — 끝부분만 읽어 판정하지 않는다) · unreadable.
 * damaged·too-big 는 쓰는 명령의 첫머리(prepare → recoverLog)가 격리·복구한다 — 읽기만 하는 쪽(status·orch-scan)은 그 상태를 그대로 「모름」으로 낸다.
 */
export function readAlertLog(path) {
  let text
  try {
    if (statSync(path).size > LOG_MAX_BYTES) return { state: 'too-big', lines: [], corrupt: 0, why: `발송 기록(alerts.log)이 너무 큼(${LOG_MAX_BYTES / 1024 / 1024}MB 초과)` }
    text = retryBusy(() => readFileSync(path, 'utf8'))
  } catch (e) {
    if (e?.code === 'ENOENT') return { state: 'absent', lines: [], corrupt: 0, why: null }
    return { state: 'unreadable', lines: [], corrupt: 0, why: `발송 기록(alerts.log)을 읽지 못함(${oneLine(e?.code, 20) || '오류'})` }
  }
  const { lines, corrupt } = parseLog(text)
  return { state: corrupt ? 'damaged' : 'ok', lines, corrupt, why: corrupt ? `발송 기록(alerts.log)에 깨진 줄 ${corrupt}개` : null }
}
/**
 * 기록 글 → { lines(온전한 줄), corrupt(깨진 줄 수) } — 줄 검증은 이 한 곳(판독·복구가 같이 쓴다).
 * 깨진 줄 = JSON 아님 · 필수 칸(at·type·종류별 칸) 이상 · **확인 근거가 이어지지 않는 received**(3차 sol high):
 *   received 는 확인 시각(confirmedAt)이 있고, 같은 sendId 가 requested 로 확정돼 있고, 그 확정 줄과 사건 목록(events)·시험 구분(test)이 같을 때만 수신으로 친다.
 */
export function parseLog(text) {
  const lines = []; let corrupt = 0; const confirmed = new Map()
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let o = null
    try { o = JSON.parse(line) } catch { /* 아래에서 깨진 줄로 */ }
    if (!validLine(o) || (o.type === 'send' && o.status === 'received' && !receivedOk(o, confirmed.get(o.sendId)))) { corrupt++; continue }
    if (o.type === 'send' && o.status === 'requested' && !o.pending) confirmed.set(o.sendId, o)
    lines.push(o)
  }
  return { lines, corrupt }
}
const receivedOk = (o, sent) => !!sent && typeof o.confirmedAt === 'string' && Number.isFinite(Date.parse(o.confirmedAt)) && !!o.test === !!sent.test && JSON.stringify(o.events) === JSON.stringify(sent.events)
/** 기록의 끝부분 글(max 바이트까지 · 잘린 첫 줄은 버린다) — 크기 상한을 넘은 기록의 복구용. */
export function tailText(abs, max = RECOVER_READ_MAX) {
  const size = statSync(abs).size
  if (size <= max) return readFileSync(abs, 'utf8')
  const fd = openSync(abs, 'r')
  try { const buf = Buffer.alloc(max); const got = readSync(fd, buf, 0, max, size - max); const t = buf.subarray(0, got).toString('utf8'); return t.slice(t.indexOf('\n') + 1) } finally { closeSync(fd) }
}
/** 이 문맥의 기록 → 온전한 줄들. 못 읽음·너무 큼·통째로 깨짐 = 저하(코드 6). 깨진 낱줄 수는 ctx.logCorrupt 에 남긴다(숨기지 않는다). 쓰는 명령은 이보다 먼저 prepare 가 손상을 격리·복구한다. */
function readLog(ctx) {
  const r = readAlertLog(join(ctx.dir, 'alerts.log'))
  if (r.state === 'unreadable' || r.state === 'too-big') fail(EXIT.DEGRADED, `${r.why} — 발송 판정 중단`)
  if (r.corrupt && !r.lines.length) fail(EXIT.DEGRADED, '발송 기록(alerts.log)이 통째로 깨짐 — 발송 판정 중단')
  ctx.logCorrupt = r.corrupt
  return r.lines
}
/** 발송 판정·집계용 기록 — 깨진 줄이 남아 있으면(복구 직후 다시 깨짐 등) 빠진 이력으로 판정하지 않고 멈춘다(코드 6 · 다음 호출의 prepare 가 다시 복구한다). */
function sendLog(ctx) {
  const log = readLog(ctx)
  if (ctx.logCorrupt) fail(EXIT.DEGRADED, `발송 기록(alerts.log)에 깨진 줄 ${ctx.logCorrupt}개 — 빠진 이력으로 중복·상한을 판정하지 않는다 · 발송 보류(다음 호출이 격리·복구)`)
  return log
}
/**
 * 발송 기록 재생: sendId → { at(보내기 시작한 시각 = send-begin), doneAt(결과 확정 시각 = send-finish 줄의 시각 · 모르면 null), receivedAt(👤 수신 확인 시각), status, pending, mode, test, stop(실제 정지 사건이 실림), events, keys, actor(시작한 주인), round(보험 회차), attempt(지금 시도 토큰), resumes }. 보낸 순서로 정렬.
 * 사건·중복 방지 연결(events·keys)은 시작 줄과 확정 줄 양쪽에 적혀 있다. **확정된 결과는 뒤의 줄로 바뀌지 않는다** — 예외는 requested → received(👤 확인)뿐.
 */
export function replaySends(log) {
  const m = new Map()
  for (const l of log) {
    if (l.type !== 'send' || typeof l.sendId !== 'string') continue
    let s = m.get(l.sendId)
    // doneAt = **결과가 확정된 시각**(확정 줄을 적은 때 — requested 면 휴대폰 요청이 실제로 나간 때) · received 줄은 at 이 보낸 시각이라 확정 시각을 알려 주지 않는다(doneAt 모름 · receivedAt = 👤 확인 시각)
    const done = (x) => (x.status === 'received' ? null : Date.parse(x.at)); const seen = (x) => (x.status === 'received' && Number.isFinite(Date.parse(x.confirmedAt)) ? Date.parse(x.confirmedAt) : null)
    if (!s) { s = { sendId: l.sendId, at: Date.parse(l.at), doneAt: l.pending ? null : done(l), receivedAt: seen(l), status: l.status, pending: !!l.pending, mode: l.mode ?? 'single', test: !!l.test, stop: !!l.stop, notice: !!l.recoveryNotice, events: [], keys: [], actor: l.actor ?? null, round: l.round ?? null, attempt: l.attempt ?? null, resumes: 0, orphan: l.note === 'no-finish' }; m.set(l.sendId, s) }
    else if (s.pending && l.resumed) { s.resumes++; s.attempt = l.attempt ?? null }
    else if (s.pending) { s.status = l.status; s.pending = false; s.doneAt = done(l); s.receivedAt = seen(l); s.orphan = l.note === 'no-finish' }
    else if (s.status === 'requested' && l.status === 'received') { s.status = 'received'; s.receivedAt = seen(l) }
    if (!s.events.length && Array.isArray(l.events)) s.events = l.events
    if (!s.keys.length && Array.isArray(l.keys)) s.keys = l.keys
  }
  return [...m.values()].filter((s) => Number.isFinite(s.at) && STATUSES.includes(s.status)).sort((a, b) => a.at - b.at)
}
/** 기록 줄 하나 만들기(발송) — 발송의 고정 칸은 여기 한 곳에서만 싣는다. */
const sendLine = (s, extra) => ({ type: 'send', sendId: s.sendId, mode: s.mode, ...(s.test ? { test: true } : {}), ...(s.stop ? { stop: true } : {}), ...(s.notice ? { recoveryNotice: true } : {}), ...(s.round ? { round: s.round } : {}), events: s.events, keys: s.keys, ...extra })
/**
 * 마지막 수신(👤 이 받았다고 확인한 발송 중 **보낸 시각이 가장 늦은 것**) — 실제 경보(real)와 시험 경보(test)를 따로. 없으면 null.
 * orch-scan 도 이 함수로 읽는다(같은 기록에서 두 곳의 「마지막 수신」이 달라지지 않게).
 */
export function receivedOf(sends, nowMs) {
  const pick = (test) => {
    const got = sends.filter((s) => s.status === 'received' && s.test === test)
    if (!got.length) return null
    const s = got.reduce((a, b) => (b.at > a.at ? b : a))
    return { at: iso(s.at), sendId: s.sendId, test, ageMin: Math.round((nowMs - s.at) / 60000) }
  }
  return { real: pick(false), test: pick(true) }
}
/** 지금 기준 발송 목록 — 시작만 하고 끝맺지 못한 발송은, 그 잠금이 살아 있을 때만 「보내는 중(requested)」으로 본다. 아니면 unknown(끝맺지 못함). */
function sendsNow(ctx, log = readLog(ctx)) {
  const sends = replaySends(log)
  const top = topLock(ctx, 'alerts.lock')
  const live = lockLive(top, ctx.now())
  for (const s of sends) if (s.pending && !(live && (top.busy || top.doc.sendId === s.sendId))) { s.status = 'unknown'; s.pending = false; s.orphan = true }
  return sends
}
const validEvent = (e, id) => !!e && typeof e === 'object' && e.id === id && typeof e.kind === 'string' && typeof e.key === 'string' && typeof e.notify === 'boolean' && Number.isFinite(Date.parse(e.at)) // 칸이 빠진 사건 = 손상(알림 대상 아님으로 조용히 빠지지 않게)
function listEvents(ctx) {
  let names
  try { names = retryBusy(() => readdirSync(join(ctx.dir, 'events'))) } catch (e) {
    if (e?.code === 'ENOENT') return []
    fail(EXIT.DEGRADED, `사건 폴더(events)를 읽지 못함(${oneLine(e?.code, 20) || '오류'}) — 발송 판정 중단`)
  }
  const out = []
  for (const n of names) {
    if (!/^[A-Za-z0-9._-]{1,100}\.json$/.test(n) || SCRATCH.test(n)) continue
    const e = readJson(join(ctx.dir, 'events', n))
    out.push(validEvent(e, n.slice(0, -5)) ? e : { id: n.slice(0, -5), broken: true }) // 깨진 사건은 버리지 않고 복구 대상으로 남긴다
  }
  return out.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0) || (a.id < b.id ? -1 : 1))
}

// ── 루프 세대(N5) ────────────────────────────────────────────────────────────
function readLoop(ctx) {
  const l = readState(ctx, 'loop.json')
  return l && Number.isInteger(l.gen) && typeof l.owner === 'string' ? l : null
}
function parseActor({ owner, gen, insurance, round } = {}) {
  if (insurance) {
    if (round === undefined) return INSURANCE
    if (typeof round !== 'string' || !ROUND_ID.test(round)) fail(EXIT.USAGE, '--round <insurance 가 돌려준 회차 id> 모양이 아님')
    return { role: 'insurance', round }
  }
  if (typeof owner !== 'string' || !OWNER_ID.test(owner)) fail(EXIT.USAGE, '--owner <세션id>(영문·숫자·_.:- 80자 이하) 또는 --insurance 가 필요')
  const g = typeof gen === 'number' ? gen : /^\d+$/.test(String(gen ?? '')) ? Number(gen) : NaN
  if (!Number.isInteger(g) || g < 1) fail(EXIT.USAGE, '--gen <takeover 가 돌려준 숫자> 가 필요')
  return { role: 'owner', owner, gen: g }
}
/** 지금 loop.json 의 주인이 이 행위자인가(보험은 세대와 무관하게 참). */
export function isOwner(ctx, actor) {
  if (actor.role === 'insurance') return true
  const l = readLoop(ctx)
  return !!l && l.owner === actor.owner && l.gen === actor.gen
}
const NOT_OWNER = (ctx) => { const l = readLoop(ctx); return { exit: EXIT.NOT_OWNER, ok: false, why: '내 세대가 아님(다른 창이 인계) — 아무것도 쓰지 않음', current: l ? { gen: l.gen } : null } }
/** 쓰기 구간 — 인계와 같은 잠금(loop.lock) 아래에서 세대를 다시 확인한 뒤에만 fn 을 돈다(확인과 쓰기 사이에 인계가 끼어들지 못한다 · N5). */
function asActor(ctx, actor, fn) {
  if (!isOwner(ctx, actor)) return NOT_OWNER(ctx) // 내 세대가 아니면 잠금 파일조차 만들지 않는다(쓰기 0)
  return withLoopLock(ctx, () => (isOwner(ctx, actor) ? fn() : NOT_OWNER(ctx)), actor)
}
/** 보험 발송 명령은 회차 id 가 있어야 한다(회차로 「같은 보험 창」과 「다음 보험 창」을 가른다). */
const needRound = (actor) => { if (actor.role === 'insurance' && (typeof actor.round !== 'string' || !ROUND_ID.test(actor.round))) fail(EXIT.USAGE, '보험의 발송 명령은 --round <insurance 가 돌려준 회차 id> 가 필요') }
function writeLoop(ctx, l, nowMs) { writeAtomic(ctx, 'loop.json', JSON.stringify({ schema: 'orch-loop/1', gen: l.gen, owner: l.owner, startedAt: l.startedAt, heartbeatAt: iso(nowMs), hb: iso(nowMs) })) }
const takeovers = (log) => log.filter((l) => l.type === 'takeover' && Number.isInteger(l.gen))
const genNow = (loop, log) => Math.max(loop?.gen ?? 0, 0, ...takeovers(log).map((l) => l.gen)) // loop.json 이 깨져도 세대는 뒤로 가지 않는다
const topTakeover = (log) => takeovers(log).reduce((a, l) => (!a || l.gen >= a.gen ? l : a), null)

// ── 첫머리 정리(prepare) — 기록 격리·복구 + 세대 파일·인계 기록 맞추기(3차 sol high) ─────────────────────
/**
 * 세대 파일(loop.json)과 인계 기록(takeover 줄)의 어긋남. 인계는 「기록 먼저 → 세대 파일」 순서로 쓴다 — 그래서
 *   { fix:'loop', top } = 인계 줄이 더 큼(세대 파일을 못 바꾸고 끊긴 인계 · 세대 파일 손상) → 그 줄대로 세대 파일을 되살린다
 *   { fix:'log' }       = 세대 파일이 더 큼(인계 줄이 빠짐 — 격리·복구로 사라졌거나 옛 순서로 끊긴 인계) → 인계 줄을 채운다
 *   null = 일치.
 */
function loopDrift(loop, log) {
  const top = topTakeover(log)
  if (top && (!loop || loop.gen < top.gen)) return { fix: 'loop', top }
  if (loop && (!top || top.gen < loop.gen)) return { fix: 'log' }
  return null
}
function syncLoop(ctx) {
  const loop = readLoop(ctx); const d = loopDrift(loop, readLog(ctx))
  if (!d) return
  if (d.fix === 'loop') writeLoop(ctx, { gen: d.top.gen, owner: d.top.owner, startedAt: d.top.at }, Date.parse(d.top.at)) // 심박 = 인계 시각 그대로(되살린 세대를 「살아 있는 루프」로 꾸미지 않는다)
  else appendLog(ctx, { ...(Number.isFinite(Date.parse(loop.startedAt)) ? { at: loop.startedAt } : {}), type: 'takeover', gen: loop.gen, owner: loop.owner, repaired: true })
}
/**
 * 기록 격리·복구(loop.lock 아래에서만) — 깨진 줄이 있거나 크기 상한을 넘은 alerts.log 를 `alerts.log.quarantine-<시각>` 으로 남기고
 * (덮어쓰지 않는다 · 같은 초에 또 생기면 -2…-9), 읽히는 줄 중 **최근 7일 발송·ack·takeover·복구 기록**만 새 alerts.log 로 옮긴 뒤 `log-recovered` 1줄을 붙인다.
 * **닫히지 않은 사건(ack 없음 · 깨진 사건 파일 포함)에 이어진 줄**(발송 시작·이어받기·확정·수신 · 재시도 묶음 · 포기·상한 대기)은 나이·크기와 상관없이 전부 남긴다(4차 sol high) —
 *   버리면 그 사건이 「보낸 적 없는 새 사건」으로 보여 다시 나가고 재시도 한도(3번)·포기가 되살아난다. 닫힌 사건의 옛 줄만 순환한다.
 * 가장 큰 세대의 인계 줄은 7일이 지났어도 남긴다(세대가 뒤로 가지 않게).
 * 원본은 **보통 파일 1개(심볼릭 링크 아님 · 링크 수 1)** 일 때만 다룬다 — 다른 파일의 하드링크면 거부한다(격리가 남의 파일에 이름을 하나 더 붙이지 않게 · 4차 sol high).
 * 반환 = 복구 기록 줄 | null(고칠 것 없음). 원본 확인·격리·옮겨 적기가 실패하면 저하(코드 6 — 발송 판정 중단 · 원본은 그대로).
 */
function recoverLog(ctx) {
  const abs = guarded(ctx, 'alerts.log'); const r = readAlertLog(abs)
  if (r.state !== 'damaged' && r.state !== 'too-big') return null
  try {
    const ls = lstatSync(abs)
    if (ls.isSymbolicLink() || !ls.isFile() || ls.nlink !== 1) throw new Error('보통 파일 1개가 아님(링크·하드링크)')
    const nowMs = ctx.now(); const read = parseLog(tailText(abs)); const top = topTakeover(read.lines)
    const open = new Set(listEvents(ctx).filter((e) => e.broken || !e.ack).map((e) => e.id))
    const must = (l) => l === top || (EVENT_TYPES.has(l.type) && l.events.some((id) => open.has(id)))
    const size = (l) => Buffer.byteLength(JSON.stringify(l)) + 1
    const keep = new Set(read.lines.filter(must))
    let room = LOG_MAX_BYTES / 2 - [...keep].reduce((n, l) => n + size(l), 0) // 나머지 7일치는 남은 자리(상한의 절반)만큼만 최근 것부터(순환 직후 다시 상한에 걸리지 않게)
    for (let i = read.lines.length - 1; i >= 0; i--) {
      const l = read.lines[i]
      if (keep.has(l) || !KEEP_TYPES.has(l.type) || !(Date.parse(l.at) >= nowMs - LOG_KEEP_MS)) continue
      if ((room -= size(l)) < 0) break
      keep.add(l)
    }
    const kept = parseLog(read.lines.filter((l) => keep.has(l)).map((l) => JSON.stringify(l)).join('\n')).lines // 앞 줄이 빠져 확인 근거가 끊긴 received 는 싣지 않는다
    const stamp = iso(nowMs).replace(/[-:.TZ]/g, '').slice(0, 14)
    const name = ['', '-2', '-3', '-4', '-5', '-6', '-7', '-8', '-9'].map((tail) => `alerts.log.quarantine-${stamp}${tail}`).find((q) => !exists(guarded(ctx, q)))
    if (!name) throw new Error('격리 파일 이름이 모두 쓰임')
    const rec = { at: iso(nowMs), type: 'log-recovered', from: r.state, corrupt: read.corrupt, kept: kept.length, quarantine: name }
    const text = `${[...kept, rec].map((l) => JSON.stringify(l)).join('\n')}\n`
    if (Buffer.byteLength(text) > LOG_MAX_BYTES) throw new Error('닫히지 않은 사건의 발송 이력만으로 크기 상한 초과')
    setAside(ctx, name, text)
    ctx.logRecovered = rec
    return rec
  } catch (e) {
    if (e instanceof AlertError && e.exit !== EXIT.REFUSED) throw e
    fail(EXIT.DEGRADED, `발송 기록(alerts.log) 복구 실패(${oneLine(e?.code ?? e?.message, 60) || '오류'}) — 발송 판정 중단 · ${r.why}`)
  }
}
const exists = (abs) => { try { lstatSync(abs); return true } catch (e) { if (e?.code === 'ENOENT') return false; throw e } }
/**
 * 원본을 격리 이름으로 **옮기고**(이름 바꾸기만 — 링크·사본을 새로 만들지 않는다) 곧바로 미리 써 둔 새 기록을 그 자리에 놓는다.
 * 격리 이름이 비어 있는지는 부르는 쪽이 방금 확인했다(이 이름은 loop.lock 아래의 이 함수만 만든다). 새 기록을 놓지 못하면 원본을 제자리로 되돌린다.
 * 한계: 두 이름 바꾸기 사이(아주 짧은 틈)에 프로세스가 죽으면 alerts.log 가 없는 채 남는다(원본은 격리 파일에 온전하다 · 다음 호출은 빈 이력으로 시작).
 */
function setAside(ctx, q, text) {
  const abs = guarded(ctx, 'alerts.log'); const tmp = guarded(ctx, `alerts.log.tmp-${rand()}`)
  confirmHold(ctx, 'alerts.log')
  writeFileSync(tmp, text, { flag: 'wx' })
  try {
    confirmHold(ctx, q)
    retryBusy(() => renameSync(guarded(ctx, 'alerts.log'), guarded(ctx, q)))
    try { retryBusy(() => renameSync(tmp, abs)) } catch (e) { try { renameSync(guarded(ctx, q), guarded(ctx, 'alerts.log')) } catch { /* 원본은 격리 이름으로 남는다 */ } throw e }
  } catch (e) { try { unlinkSync(tmp) } catch { /* 남은 임시 파일은 무해 */ } throw e }
}
/**
 * 쓰는 명령의 첫머리 — 기록이 손상·초과면 격리·복구하고, 세대 파일과 인계 기록이 어긋났으면 맞춘다(둘 다 loop.lock 아래).
 * 고칠 것이 없으면 읽기만 한다(잠금 파일도 만들지 않는다). 설정 오류·기록을 아예 못 읽는 경우는 건드리지 않는다(뒤따르는 판정이 코드 6).
 */
function prepare(ctx) {
  if (ctx.config.error) return
  const r = readAlertLog(join(ctx.dir, 'alerts.log'))
  const heal = r.state === 'damaged' || r.state === 'too-big'
  if (!heal && (r.state === 'unreadable' || !loopDrift(readLoop(ctx), r.lines))) return
  withLoopLock(ctx, () => {
    recoverLog(ctx)
    try { syncLoop(ctx) } catch (e) { if (e instanceof AlertError) throw e; fail(EXIT.DEGRADED, `세대 파일(loop.json)과 인계 기록을 맞추지 못함(${oneLine(e?.code ?? e?.message, 60) || '오류'}) — 쓰기 중단`) }
  })
}

/**
 * 새 창의 첫 인계 — 이때만 gen 이 오른다. expectGen = 그 창이 방금 status 에서 본 currentGen.
 * 지금 세대가 그 값과 다르면(그 사이 다른 창이 인계) 거부 · 한 번 물러난 세션 id 는 다시 인계하지 못한다 · 같은 owner 가 다시 부르면 그대로.
 * 쓰는 순서 = **인계 기록(takeover 줄) 먼저 → 세대 파일**. 기록이 확정 지점이다 — 세대 파일 쓰기가 끊겨도 다음 호출의 첫머리(prepare)가 그 줄대로 잇는다.
 */
export function takeover(ctx, owner, expectGen) {
  if (typeof owner !== 'string' || !OWNER_ID.test(owner)) fail(EXIT.USAGE, '--owner <세션id> 가 필요')
  const exp = typeof expectGen === 'number' ? expectGen : /^\d+$/.test(String(expectGen ?? '')) ? Number(expectGen) : NaN
  if (!Number.isInteger(exp)) fail(EXIT.USAGE, '--expect-gen <status 의 currentGen(처음이면 0)> 이 필요')
  prepare(ctx)
  const judge = () => { // 거부·그대로 = 결과 · 인계해도 됨 = { go: 지금 세대 }
    const cur = readLoop(ctx)
    if (cur && cur.owner === owner) return { exit: EXIT.OK, ok: true, gen: cur.gen, owner, changed: false }
    const log = readLog(ctx); const curGen = genNow(cur, log)
    if (takeovers(log).some((l) => l.owner === owner)) return { exit: EXIT.NOT_OWNER, ok: false, why: '이미 물러난 세션 — 다시 인계할 수 없음(아무것도 쓰지 않음)', current: { gen: curGen } }
    if (exp !== curGen) return { exit: EXIT.NOT_OWNER, ok: false, why: `세대가 이미 바뀜(예상 ${exp} · 지금 ${curGen}) — 늦게 온 인계는 받지 않음(아무것도 쓰지 않음)`, current: { gen: curGen } }
    return { go: curGen, previousGen: cur?.gen ?? null }
  }
  const early = judge()
  if (!('go' in early)) return early // 잠금 파일도 만들지 않는다
  return withLoopLock(ctx, () => {
    const j = judge() // 잠금 안에서 다시(그 사이 다른 창이 인계했으면 거부)
    if (!('go' in j)) return j
    const gen = j.go + 1; const nowMs = ctx.now()
    appendLog(ctx, { type: 'takeover', gen, owner })
    writeLoop(ctx, { gen, owner, startedAt: iso(nowMs) }, nowMs)
    return { exit: EXIT.OK, ok: true, gen, owner, changed: true, previousGen: j.previousGen }
  })
}

const weeklyDone = (ctx, l, nowMs) => readMode(ctx).alert === 'direct' && nowMs - Date.parse(l.startedAt) >= WEEKLY_LOOP_MAX_MS
const WEEKLY_DONE = { exit: EXIT.EXPIRED, ok: false, why: '주 1회 모드 — 이 세대의 루프 수명(인계 뒤 26시간)이 끝남 · 다시 켜지 않는다(보험이 직접 확인)' }

export function loopStart(ctx, actor) {
  if (actor.role !== 'owner') fail(EXIT.USAGE, 'loop-start 는 --owner·--gen 으로만')
  prepare(ctx)
  if (!isOwner(ctx, actor)) return NOT_OWNER(ctx)
  return withLoopLock(ctx, () => {
    const l = readLoop(ctx)
    if (!l || l.owner !== actor.owner || l.gen !== actor.gen) return NOT_OWNER(ctx)
    const nowMs = ctx.now()
    if (weeklyDone(ctx, l, nowMs)) return WEEKLY_DONE
    const run = readState(ctx, 'loop.run')
    if (run && run.owner === actor.owner && run.gen === actor.gen && nowMs - Date.parse(l.heartbeatAt) < LOOP_DUP_MS) {
      return { exit: EXIT.BUSY, ok: false, why: '같은 세대 루프가 이미 돌고 있음(중복 기동 금지 · 죽은 루프면 3분 뒤 다시)' }
    }
    const token = rand(8)
    writeAtomic(ctx, 'loop.run', JSON.stringify({ token, owner: actor.owner, gen: actor.gen, startedAt: iso(nowMs) }))
    writeLoop(ctx, l, nowMs)
    return { exit: EXIT.OK, ok: true, token, mode: readMode(ctx).alert }
  }, actor)
}

/** 1분마다: 세대 확인 → 심박 → 검사. 새 사건이면 루프 표식을 지우고 종료 코드 10(루프는 끝나서 창을 깨운다). */
export function tick(ctx, actor, token) {
  if (actor.role !== 'owner' || typeof token !== 'string' || !token) fail(EXIT.USAGE, 'tick 은 --owner·--gen·--token 으로만')
  prepare(ctx)
  if (!isOwner(ctx, actor)) return NOT_OWNER(ctx)
  const beat = withLoopLock(ctx, () => {
    const l = readLoop(ctx)
    if (!l || l.owner !== actor.owner || l.gen !== actor.gen) return NOT_OWNER(ctx)
    if (readState(ctx, 'loop.run')?.token !== token) return { exit: EXIT.NOT_OWNER, ok: false, why: '루프 표식이 내 것이 아님(다른 루프가 이어받음) — 아무것도 쓰지 않음' }
    if (weeklyDone(ctx, l, ctx.now())) { removeFile(ctx, 'loop.run'); return WEEKLY_DONE }
    writeLoop(ctx, l, ctx.now())
    return null
  }, actor)
  if (beat) return beat
  const r = check(ctx, actor)
  if (r.exit === EXIT.EVENTS) { try { loopStop(ctx, actor, token) } catch { /* 표식이 남아도 깨우기 신호가 먼저다(3분 뒤 다시 켤 수 있다) */ } }
  return r
}
export function loopStop(ctx, actor, token) {
  if (typeof token !== 'string' || !token) fail(EXIT.USAGE, 'loop-stop 은 --token 이 필요')
  if (!isOwner(ctx, actor)) return NOT_OWNER(ctx)
  return withLoopLock(ctx, () => { if (readState(ctx, 'loop.run')?.token === token) removeFile(ctx, 'loop.run'); return { exit: EXIT.OK, ok: true } }, actor)
}

/**
 * mode.json(읽기만 · 쓰는 쪽 = 👤 이 터미널에서 돌리는 orch-mode.mjs — 총괄 창·보험은 쓰지 않는다).
 * 모양 = { schema:"orch-mode/1", report:"daily"|"weekly", alert:"loop"|"direct", changedAt, by }.
 * **유효한 조합은 둘뿐**(O5 2차): 매일 = daily·loop / 주 1회 = weekly·direct.
 * 없음 = 매일 모드. 있는데 못 읽음·JSON 아님·schema 다름·모르는 값·**조합이 틀림**(weekly·loop · daily·direct · 칸 빠짐) = 매일 모드로 읽되 「무효」(broken)로 알린다 —
 *   status 의 degraded 에 `mode-invalid` 가 실리고(보고 맨 위) 보험 끝줄에도 저하로 보인다(조용히 매일 모드로 돌아가지 않게).
 * 판독기는 이 하나다 — orch-mode.mjs 도 readModeFile 을 그대로 쓴다(두 곳의 검증이 달라지지 않게).
 */
export const MODE_SCHEMA = 'orch-mode/1'
export const MODE_PAIRS = Object.freeze({ daily: 'loop', weekly: 'direct' })
/** mode.json 의 글 → { state: absent|ok|broken, report, alert, changedAt, why }. raw 가 null = 파일 없음. */
export function parseMode(raw) {
  const daily = (state, why = null) => ({ state, report: 'daily', alert: 'loop', changedAt: null, why })
  if (raw === null || raw === undefined) return daily('absent')
  let m = null
  try { m = JSON.parse(String(raw).replace(/^\uFEFF/, '')) } catch { m = null }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return daily('broken', 'JSON 으로 읽히지 않음')
  if (m.schema !== MODE_SCHEMA) return daily('broken', 'schema 다름')
  if (typeof m.report !== 'string' || !Object.hasOwn(MODE_PAIRS, m.report) || MODE_PAIRS[m.report] !== m.alert) return daily('broken', 'report·alert 조합이 유효하지 않음(매일 = daily·loop / 주 1회 = weekly·direct 둘뿐)')
  return { state: 'ok', report: m.report, alert: m.alert, changedAt: typeof m.changedAt === 'string' && Number.isFinite(Date.parse(m.changedAt)) ? m.changedAt : null, why: null }
}
/** 총괄 폴더의 mode.json 읽기(읽기만) — 없음(ENOENT)만 absent · 그 밖 읽기 오류는 broken. */
export function readModeFile(dir) {
  let raw
  try { raw = retryBusy(() => readFileSync(join(dir, 'mode.json'), 'utf8')) } catch (e) { return e?.code === 'ENOENT' ? parseMode(null) : { ...parseMode(null), state: 'broken', why: `못 읽음(${oneLine(e?.code, 20) || '오류'})` } }
  return parseMode(raw)
}
/** 이 문맥의 모드 → { report, alert } (+ 무효면 invalid: 까닭). */
export function readMode(ctx) {
  const m = readModeFile(ctx.dir)
  return { report: m.report, alert: m.alert, ...(m.state === 'broken' ? { invalid: m.why } : {}) }
}

// ── 사건 ─────────────────────────────────────────────────────────────────────
const keyOf = (dkey) => sha(dkey).slice(0, 16)
/**
 * 사건 1건 만들기(같은 사건은 한 번만 — id 가 내용에서 정해진다). 만들었으면 id, 이미 있으면 null.
 * 같은 이름의 파일이 깨져 있으면(만들다 끊김·손상) 같은 내용으로 다시 써서 되살리고 id 를 돌려준다.
 */
function makeEvent(ctx, actor, { kind, alertId, disc = '', dkey = alertId, project = null, name = null, severity = null, notify = true, test = false, code = null, quote = {} }) {
  const id = `${kind}-${sha(`${kind}\n${alertId}\n${disc}`).slice(0, 16)}`
  const text = JSON.stringify({ schema: 'orch-event/1', id, kind, code, key: keyOf(dkey), project, name, severity, at: iso(ctx.now()), notify, test, by: label(actor), quote, ack: null }, null, 2)
  let type = 'event'
  if (!createOnce(ctx, `events/${id}.json`, text)) {
    if (validEvent(readState(ctx, `events/${id}.json`), id)) return null
    writeAtomic(ctx, `events/${id}.json`, text); type = 'event-repair'
  }
  try { appendLog(ctx, { type, id, kind, project, notify, ...(test ? { test: true } : {}) }) } catch { /* 사건 파일이 정본 */ }
  return id
}
/** 최근 24시간 발송이 덮은 경보 키. any = 결과와 무관하게 시도만 있어도(이어지는 고장을 날마다 새 사건으로 만들어 재시도 예산이 다시 열리지 않게). */
function coveredKeys(sends, nowMs, any = false) {
  const set = new Set()
  for (const s of sends) if ((any || COUNTED.has(s.status)) && s.at >= nowMs - DEDUPE_MS) for (const k of s.keys) set.add(k)
  return set
}

/**
 * needs-human 검사 → 새 사건 파일. 순서 = 사건 먼저 쓰고 기준(baseline) 나중(중간에 죽어도 사건이 빠지지 않고, 다시 돌아도 같은 id 라 겹치지 않는다).
 * 사건 종류: new(새 항목) · worsened(심각도 상승) · resolved(해결) · read-error(깨진 파일·사라진 파일) · producer-stale(writtenAt 90분)
 *   · loop-anomaly(code: store-error 사건 파일 손상 · loop-dead 루프 사망). 설정을 못 읽으면 사건을 만들지 않고 통째로 거부된다(코드 6 — guarded).
 * 전체가 loop.lock 아래에서 돈다 — 검사 도중 새 창이 인계해 옛 루프가 새 세대의 기준 파일을 덮는 일이 없다.
 */
export function check(ctx, actor) { prepare(ctx); return asActor(ctx, actor, () => checkLocked(ctx, actor)) }
function checkLocked(ctx, actor) {
  const nowMs = ctx.now(); const day = localDay(nowMs)
  const made = []
  const add = (spec) => { const id = makeEvent(ctx, actor, spec); if (id) made.push(id) }
  const tried = coveredKeys(sendsNow(ctx), nowMs, true)
  const base = readState(ctx, 'baseline.json')
  const next = { schema: 'orch-baseline/1', checkedAt: iso(nowMs), projects: {}, staleHold: {} }
  const lastCheck = Date.parse(base?.checkedAt)
  const gapMax = actor.role === 'owner' ? OBSERVE_GAP_MS : readMode(ctx).alert === 'direct' ? INS_GAP_DIRECT_MS : INS_GAP_LOOP_MS
  const continuous = Number.isFinite(lastCheck) && nowMs - lastCheck <= gapMax
  const summary = {}
  for (const p of ctx.config.projects) {
    const common = { project: p.id, name: p.name }
    const read = () => {
      try { return readNeedsHuman(join(p.state, 'needs-human.json'), { now: nowMs, prev: base?.projects?.[p.id] ?? null, project: p.configProject }) } catch (e) {
        return { status: 'read-error', errors: [`검사기 오류: ${e?.message ?? ''}`], items: [], newItems: [], worsened: [], resolved: [], stale: false, vanished: false, baseline: base?.projects?.[p.id] ?? null }
      }
    }
    let r = read()
    for (let i = 0; i < 2 && (r.status === 'read-error' || r.vanished); i++) { sleep(150); r = read() } // 감시자가 파일을 바꾸는 순간의 일시 실패는 사건으로 만들지 않는다
    const byId = new Map(r.items.map((x) => [x.id, x]))
    const q = (x) => ({ id: oneLine(x.id, 90), kind: oneLine(x.kind, 30), ask: oneLine(x.ask, 90), evidence: oneLine(x.evidence, 60) }) // 로컬 확인용 — 푸시 문장에는 안 들어간다
    for (const id of r.newItems) { const x = byId.get(id); add({ ...common, kind: 'new', alertId: id, severity: x.severity, quote: q(x) }) }
    for (const w of r.worsened) { const x = byId.get(w.id); add({ ...common, kind: 'worsened', alertId: w.id, disc: w.to, dkey: `${w.id}|worsened|${w.to}`, severity: x.severity, quote: { ...q(x), from: w.from } }) }
    for (const x of r.resolved) add({ ...common, kind: 'resolved', alertId: x.id, dkey: `${x.id}|resolved`, severity: x.severity, quote: { id: oneLine(x.id, 90) } })
    // 이어지는 고장은 24시간에 한 번만 다시 사건이 된다(최근 24시간 안에 발송 시도가 있었으면 — 미전송이어도 — 만들지 않음)
    if (r.status === 'read-error' && !tried.has(keyOf(`${p.id}:read-error`))) add({ ...common, kind: 'read-error', alertId: `${p.id}:read-error`, disc: day, quote: { detail: oneLine(r.errors[0], 100) } })
    if (r.vanished && !tried.has(keyOf(`${p.id}:vanished`))) add({ ...common, kind: 'read-error', alertId: `${p.id}:vanished`, disc: day, quote: { detail: 'needs-human.json 이 사라짐(계약상 지우지 않는 파일)' } })
    // 생산자 심박 낡음: 멈춘 writtenAt 값마다 한 번(감시자가 일찍 끝나 writtenAt 이 안 바뀌는 「차이 1」 포함).
    // 관측이 실제로 끊겼다가(직전 검사와의 틈이 그 주체의 정상 간격을 넘음 = PC 잠듦·재시작) 처음 본 낡음만 35분 보류한다.
    let holdUntil = null
    if (r.stale) {
      let hold = base?.staleHold?.[p.id]
      if (!hold || hold.writtenAt !== r.writtenAt) hold = continuous ? null : { writtenAt: r.writtenAt, since: iso(nowMs) }
      if (!hold || nowMs - Date.parse(hold.since) >= STALE_GRACE_MS) add({ ...common, kind: 'producer-stale', alertId: `${p.id}:producer-stale`, disc: r.writtenAt ?? '', quote: { ageMin: Math.round(r.ageMin) } })
      else holdUntil = iso(Date.parse(hold.since) + STALE_GRACE_MS)
      if (hold) next.staleHold[p.id] = hold
    }
    const snap = r.baseline ? snapshotNeedsHuman(r) : null
    if (snap) next.projects[p.id] = snap
    summary[p.id] = { status: r.status, stale: !!r.stale, ageMin: r.ageMin ?? null, active: r.items.length, ...(holdUntil ? { holdUntil } : {}) }
  }
  // 깨진 채 남은 사건 파일(위에서 되살아나지 못한 것)은 따로 알린다 — 그 사건이 무엇이었는지 모르므로 경보가 빠졌을 수 있다
  for (const e of listEvents(ctx)) if (e.broken) add({ kind: 'loop-anomaly', code: 'store-error', alertId: `orch:event-broken:${e.id}`, quote: { detail: `사건 파일 손상: ${e.id}` } })
  let baselineError = false
  try { writeAtomic(ctx, 'baseline.json', JSON.stringify(next)) } catch (e) { if (e instanceof AlertError) throw e; baselineError = true } // 기준을 못 써도 사건은 이미 있다(다음 회차에 같은 id 라 겹치지 않음)
  return { exit: made.length ? EXIT.EVENTS : EXIT.OK, ok: true, newEvents: made, observeGap: !continuous, projects: summary, ...(baselineError ? { baselineError } : {}) }
}

/**
 * 사건 처리 표시. ids = 사건 id 배열 또는 'all'.
 * 알림 대상 사건은 **요청이 실제로 나간 것(requested·received 로 확정)만** 닫는다 — 상한 대기·재시도 대기·처리 중 새로 생긴 사건은 열린 채 남아 보험이 계속 본다(open 에 실림).
 * 보고 창(owner)이 id 를 짚어 부르면 **더 보낼 길이 없는 것**(기록용 사건 · 재시도를 다 쓴 포기 · 시험 미전달)까지 닫는다.
 *   상한 대기·재시도 대기는 id 로 짚어도 닫히지 않는다(보고에 실은 것 ≠ 휴대폰에 간 것 — 닫으면 보험 재시도에서 영영 빠진다).
 */
export function ack(ctx, actor, ids) {
  prepare(ctx)
  return asActor(ctx, actor, () => {
    const want = ids === 'all' ? null : new Set(ids)
    const sends = sendsNow(ctx)
    const sent = new Set(sends.filter((s) => COUNTED.has(s.status) && !s.pending).flatMap((s) => s.events))
    const c = want && actor.role === 'owner' ? choose(ctx, actor, sends) : null
    const over = new Set(c ? [...c.gaveUp, ...c.testLost].map((e) => e.id) : [])
    const done = []; const open = []
    for (const e of listEvents(ctx)) {
      if (e.broken || e.ack || (want ? !want.has(e.id) : !e.notify)) continue // --all 은 알림 대상만(기록용 사건은 보고 창이 id 로 ack)
      if (e.notify && !sent.has(e.id) && !over.has(e.id)) { open.push(e.id); continue }
      writeAtomic(ctx, `events/${e.id}.json`, JSON.stringify({ ...e, ack: { at: iso(ctx.now()), by: label(actor) } }, null, 2))
      appendLog(ctx, { type: 'ack', id: e.id, actor: label(actor) })
      done.push(e.id)
    }
    return { exit: EXIT.OK, ok: true, acked: done, open }
  })
}

// ── 보낼 문장(고정 문장뿐 — 읽은 글은 한 글자도 들어가지 않는다) ─────────────────────────────────
const safeName = (e) => (typeof e.name === 'string' && SAFE_NAME.test(e.name) ? e.name : e.project ? '프로젝트' : '총괄')
const sevOf = (s) => (SEVERITIES.includes(s) ? s : '?')
/** 묶음·재전송에 싣는 짧은 표현(프로젝트 이름 + 사건 종류 + 심각도). */
function phrase(e) {
  const n = safeName(e)
  switch (e.kind) {
    case 'new': return `${n} 사람 확인 필요(${sevOf(e.severity)})`
    case 'worsened': return `${n} 심각도 상승(${sevOf(e.severity)})`
    case 'producer-stale': return `${n} 감시자 기록 멈춤`
    case 'read-error': return `${n} 사람 필요 파일 읽기 오류`
    case 'loop-anomaly': return '경보 길 이상'
    case 'resolved': return `${n} 해결됨`
    default: return `${n} 알 수 없는 사건`
  }
}
export function textOf(e) {
  const n = safeName(e); const q = e.quote ?? {}
  switch (e.kind) {
    case 'new': return `[총괄] ${n} 사람 확인 필요(${sevOf(e.severity)}) — 러너가 사람 손을 기다립니다 · 내용은 PC 총괄 보고에서 확인`
    case 'worsened': return `[총괄] ${n} 심각도 상승 ${sevOf(q.from)}→${sevOf(e.severity)} — 내용은 PC 총괄 보고에서 확인`
    case 'resolved': return `[총괄] ${n} 해결됨 — 사람 확인 항목 1건이 사라짐`
    case 'read-error': return `[총괄] ${n} 사람 필요 파일 읽기 오류 — 정지를 못 볼 수 있음 · PC 에서 확인`
    case 'producer-stale': return `[총괄] ${n} 감시자 기록이 ${Number.isFinite(q.ageMin) ? Math.round(q.ageMin) : '?'}분째 멈춤 — 정지를 못 볼 수 있음(경보 경로 고장 의심)`
    case 'loop-anomaly': return `[총괄] 경보 길 이상 — ${e.code === 'store-error' ? '사건 기록 손상 · 경보가 빠졌을 수 있음' : '점검 필요'} · PC 에서 확인`
    case 'test': return '[시험] 총괄 경보 길 주간 점검 — 받으셨으면 총괄 창에 「받음」이라고 답해 주세요'
    default: return `[총괄] ${n} 알 수 없는 사건 — PC 에서 확인`
  }
}
// 실제 정지 먼저: 새 항목·심각도 상승(심각한 것부터) → 감시자 멈춤 → 읽기 오류 → 경보 길 이상 → 해결
const KIND_RANK = ['new', 'worsened', 'producer-stale', 'read-error', 'loop-anomaly', 'resolved']
const rankOf = (e) => { const k = KIND_RANK.indexOf(e.kind); return (k < 0 ? KIND_RANK.length : k) * 10 - Math.max(0, SEVERITIES.indexOf(e.severity)) }
const byPriority = (a, b) => rankOf(a) - rankOf(b)
/**
 * 한 덩어리의 문장 + **그 문장에 실제로 실린 사건들**. 묶음·재전송은 「프로젝트·종류별 건수」를 정지 먼저 싣고,
 * 길이(240자)에 못 들어간 사건은 돌려주지 않는다 → 발송·중복 방지 기록에 이어지지 않고 다음 발송 몫으로 남는다.
 * notice = 기록 복구 표시(고정 문장 RECOVERY_NOTICE)를 끝에 붙인다 — 그 길이만큼 묶음에 실리는 사건이 줄 수 있다.
 */
function composeSend(pick, notice = false) {
  const tail = notice ? ` · ${RECOVERY_NOTICE}` : ''; const max = TEXT_MAX - Array.from(tail).length
  if (pick.mode === 'single' || pick.mode === 'test') return { text: `${textOf(pick.events[0])}${tail}`, events: [pick.events[0]] }
  const groups = new Map()
  for (const e of [...pick.events].sort(byPriority)) { const k = phrase(e); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e) }
  let text = pick.mode === 'bundle' ? `[총괄] 경보 상한(하루 ${DAILY_CAP}건) 초과 묶음 — ` : '[총괄·재전송] 전달 확인이 안 된 경보 — '
  const used = []
  for (const [k, list] of groups) {
    const seg = `${used.length ? ' · ' : ''}${k} ${list.length}건`
    if (Array.from(text + seg).length > max) break
    text += seg; used.push(...list)
  }
  return { text: `${text}${tail}`, events: used }
}
/**
 * 기록 복구 표시를 이번 발송에 붙일 차례인가 — 최근 24시간 안에 복구(log-recovered)가 있었고, 그 뒤로 표시를 실은 발송이 아직 요청 확정(requested·received)되지 않았을 때.
 * 한 번 나가면 더 붙이지 않는다(미전송으로 끝난 발송은 「나간 것」이 아니라 다음 발송이 다시 싣는다).
 */
function noticeDue(log, sends, nowMs) {
  const rec = log.filter((l) => l.type === 'log-recovered' && Date.parse(l.at) > nowMs - DEDUPE_MS).at(-1)
  return !!rec && !sends.some((s) => s.notice && !s.pending && COUNTED.has(s.status) && s.at >= Date.parse(rec.at))
}

/**
 * 이번에 보낼 한 덩어리 고르기(쓰기 없음). 창(owner) = 새 사건만 · 보험 = 창이 못 챙긴 새 사건 + 미전송 재시도.
 * 보험은 **한 회차(round)에 재시도 묶음 1건**까지(N6) — 그 회차가 이미 재시도 묶음을 보냈으면 남은 재시도 사건은 다음 회차로 넘긴다(waiting).
 * 반환 = { pick: { mode, events } | null, capped(상한 대기), waiting(재시도 대기), gaveUp(포기), testLost(시험 경보 미전달), broken(깨진 사건 수) }
 */
function choose(ctx, actor, sends) {
  const nowMs = ctx.now(); const since = nowMs - DEDUPE_MS
  const covered = coveredKeys(sends, nowMs)
  const byEvent = new Map()
  for (const s of sends) for (const id of s.events) { if (!byEvent.has(id)) byEvent.set(id, []); byEvent.get(id).push(s) }
  const fresh = []; const retry = []; const testRetry = []; const gaveUp = []; const waiting = []; const testLost = []
  const hb = Date.parse(readLoop(ctx)?.heartbeatAt)
  const takeAll = actor.role === 'owner' || readMode(ctx).alert === 'direct' || !Number.isFinite(hb) || nowMs - hb > LOOP_STALE_MIN * 60000
  const roundUsed = actor.role === 'insurance' && !!actor.round && sends.some((s) => s.round === actor.round && s.mode === 'retry')
  const all = listEvents(ctx)
  for (const e of all) {
    if (e.broken || !e.notify || e.ack) continue // 닫힌 사건(요청이 나갔거나 보고 창이 닫음)은 더 다루지 않는다
    const every = byEvent.get(e.id) ?? []
    const orphans = every.filter((s) => s.orphan)
    const mine = orphans.length <= 1 && !orphans.some((s) => s.resumes || byInsurance(s.actor)) ? every.filter((s) => !s.orphan) : every // 창이 끝맺지 못한 발송 1번(이어받은 적 없는 것)까지는 없던 일로 보고 바로 다시 보낸다(N6) · 보험 회차가 끝맺지 못한 발송은 재시도 예산으로 센다(푸시가 나갔을 수 있다)
    if (mine.some((s) => COUNTED.has(s.status))) continue // 이미 요청이 나감
    if (covered.has(e.key)) continue // 같은 id 24시간 1번
    if (!mine.length) {
      // 보험은 창의 몫을 가로채지 않는다 — 루프가 살아 있으면 「15분 넘은 사건 · 보험이 만든 사건 · 끝맺지 못한 발송이 있는 사건」만 맡는다
      if (takeAll || byInsurance(e.by) || every.length || nowMs - Date.parse(e.at) > UNACKED_MIN * 60000) fresh.push(e)
      continue
    }
    const last = mine.at(-1)
    if (!UNDELIVERED.has(last.status)) continue
    const retries = e.test ? mine.length - 1 : mine.filter((s) => s.mode === 'retry').length
    if (retries >= RETRY_MAX || nowMs - mine[0].at >= DEDUPE_MS) (e.test ? testLost : gaveUp).push(e) // 시험 경보는 포기 목록과 따로(다음 주에 다시)
    else if (actor.role === 'insurance' && nowMs - last.at >= RETRY_GAP_MS && (e.test || !roundUsed)) (e.test ? testRetry : retry).push(e)
    else if (!e.test) waiting.push(e) // 재시도 간격 대기 · 이 회차의 재시도 묶음을 이미 씀(다음 회차로) · 창에서는 보험 몫 재시도 대기
  }
  const real = fresh.filter((e) => !e.test).sort(byPriority); const tests = fresh.filter((e) => e.test)
  let pick = null; let capped = []
  if (real.length) {
    const used = sends.filter((s) => COUNTED.has(s.status) && s.at >= since && !s.test)
    if (used.filter((s) => s.mode === 'single').length < DAILY_CAP) pick = { mode: 'single', events: [real[0]] }
    else if (!used.some((s) => s.mode === 'bundle')) pick = { mode: 'bundle', events: real }
    else capped = real // 상한 + 묶음까지 씀 → 자리가 날 때까지 기다린다(다음 보고에 실림)
  }
  if (!pick && tests.length) pick = { mode: 'test', events: [tests[0]] }
  if (!pick && retry.length) pick = { mode: 'retry', events: retry }
  if (!pick && testRetry.length) pick = { mode: 'test', events: [testRetry[0]] } // 시험 경보 재시도는 실제 경보와 섞지 않는다
  return { pick, capped, gaveUp, waiting, testLost, broken: all.filter((e) => e.broken).length }
}
const heldOf = (c) => ({ capped: c.capped.length, retryWait: c.waiting.length, gaveUp: c.gaveUp.length, testLost: c.testLost.length, broken: c.broken })
const heldText = (h) => `상한 대기 ${h.capped} · 재시도 대기 ${h.retryWait} · 포기 ${h.gaveUp} · 시험 미전달 ${h.testLost} · 사건 손상 ${h.broken}`
const heldAny = (h) => Object.values(h).some((n) => n > 0)
/** 상한 대기·포기를 기록에 남긴다(사건마다 한 번 — 보험이 발송 없이 끝나는 회차에도 빠지지 않게 insurance 도 부른다). */
function noteHeld(ctx, me, { capped, gaveUp }) {
  if (!capped.length && !gaveUp.length) return
  const log = readLog(ctx)
  const cappedToday = new Set(log.filter((l) => l.type === 'capped' && Date.parse(l.at) >= ctx.now() - DEDUPE_MS).flatMap((l) => l.events ?? []))
  const newCapped = capped.filter((e) => !cappedToday.has(e.id)).map((e) => e.id)
  if (newCapped.length) appendLog(ctx, { type: 'capped', events: newCapped, actor: me })
  const everGaveUp = new Set(log.filter((l) => l.type === 'gave-up').flatMap((l) => l.events ?? []))
  const newGaveUp = gaveUp.filter((e) => !everGaveUp.has(e.id)).map((e) => e.id)
  if (newGaveUp.length) appendLog(ctx, { type: 'gave-up', events: newGaveUp, actor: me })
}

// ── 발송 덩어리(N6) ──────────────────────────────────────────────────────────
/**
 * alerts.lock 아래(+ 쓰기 구간은 loop.lock 아래에서 세대 재확인): 끝맺지 못한 발송 처리 → 중복·상한 확인 → `requested` 기록 → 보낼 문장.
 * action 'send' 이면 잠금을 쥔 채 돌아간다(창이 send-check → 푸시 도구를 부르는 동안 · 2분 만료) — send-finish 가 놓는다.
 * 끝맺지 못한 발송: **내 것**(같은 창 · 보험은 같은 회차)이면 같은 sendId 로 한 번 이어받는다(resumed:true — 이미 푸시했는지는 그 창이 sendId 로 안다) ·
 *   남의 것(다른 창 · **다른 보험 회차**)이면 unknown(no-finish) 으로 확정하고 새로 고른다. 만료 전에는 자기 잠금도 다시 잡지 못한다(busy).
 * 돌려주는 attempt = 이번 시도의 토큰 — send-check·send-finish 가 요구한다(이어받으면 새 토큰 · 옛 토큰은 죽는다).
 * 기록에 깨진 줄·크기 초과가 있으면 먼저 격리·복구하고(prepare) 잇는다 — 그날(복구 뒤 24시간) 첫 발송 문장 끝에 「경보 기록 복구됨 — 중복 알림 가능」이 한 번 붙는다.
 * 복구가 실패하거나 기록을 못 읽으면 잠금 파일도 만들지 않고 멈춘다(코드 6).
 */
export function sendBegin(ctx, actor) {
  needRound(actor)
  prepare(ctx)
  if (!isOwner(ctx, actor)) return NOT_OWNER(ctx)
  sendLog(ctx)
  const me = label(actor)
  const lock = acquire(ctx, 'alerts.lock', { ttlMs: LOCK_TTL_MS, holder: me })
  if (!lock) { const cur = topLock(ctx, 'alerts.lock').doc; return { exit: EXIT.BUSY, ok: false, action: 'busy', why: '다른 발송(또는 내 앞 발송)이 진행 중 — 30초 뒤 다시(2분이 지나면 풀린다)', expiresAt: cur?.expiresAt ?? null } }
  let keep = false
  try {
    const out = asActor(ctx, actor, () => {
      const byId = new Map(listEvents(ctx).map((e) => [e.id, e]))
      const attempt = rand(8)
      const go = (s, list, extra) => {
        writeAtomic(ctx, `alerts.lock.${lock.seq}`, JSON.stringify({ ...lock.doc, sendId: s.sendId, attempt })) // 잠금에 발송 id·시도 토큰을 묶는다(send-check·send-finish 가 대조)
        return { exit: EXIT.OK, ok: true, action: 'send', ...extra, sendId: s.sendId, attempt, mode: s.mode, events: list.map((e) => e.id), text: composeSend({ mode: s.mode, events: list }, s.notice).text, lockExpiresAt: lock.doc.expiresAt }
      }
      let resume = null
      for (const s of replaySends(sendLog(ctx))) {
        if (!s.pending) continue
        const list = s.events.map((id) => byId.get(id))
        if (!resume && s.actor === me && s.resumes < RESUME_MAX && list.length && list.every((e) => e && !e.broken)) resume = { s, list }
        else appendLog(ctx, sendLine(s, { status: 'unknown', note: 'no-finish', actor: me })) // 끝맺지 못한 발송 = unknown(옛 시도 토큰으로는 더 확정하지 못한다)
      }
      if (resume) {
        const { s, list } = resume
        appendLog(ctx, sendLine(s, { status: 'requested', pending: true, resumed: true, attempt, actor: me }))
        return go(s, list, { resumed: true })
      }
      const log = sendLog(ctx); const sends = replaySends(log)
      const c = choose(ctx, actor, sends)
      noteHeld(ctx, me, c)
      const held = heldOf(c)
      if (!c.pick) return { exit: EXIT.OK, ok: true, action: 'none', capped: c.capped.map((e) => e.id), gaveUp: c.gaveUp.map((e) => e.id), held, heldText: heldText(held) }
      const notice = noticeDue(log, sends, ctx.now())
      const list = composeSend(c.pick, notice).events // 문장에 실제로 실린 사건만 발송·중복 방지 기록에 잇는다
      const s = { sendId: `s-${iso(ctx.now()).replace(/[-:.TZ]/g, '').slice(0, 14)}-${rand()}`, mode: c.pick.mode, test: c.pick.mode === 'test', stop: list.some((e) => STOP_KINDS.has(e.kind)), notice, round: actor.round ?? null, events: list.map((e) => e.id), keys: [...new Set(list.map((e) => e.key))] }
      appendLog(ctx, sendLine(s, { status: 'requested', pending: true, attempt, actor: me }))
      return go(s, list, {})
    })
    keep = out.action === 'send'
    return out
  } finally { if (!keep) release(ctx, lock) }
}

/**
 * 푸시 도구를 부르기 **직전** 확인. go:true = 내 세대이고, 발송 잠금이 이 sendId·**이 시도 토큰**·이 행위자의 것이며, 만료까지 1분 넘게 남았고,
 *   **발송 기록(장부)이 온전하며 그 안에 이 시도가 「보내는 중」으로 적혀 있다**(3차 sol high — send-begin 뒤에 기록이 손상돼도 기록에 없는 푸시가 나가지 않게).
 * 기록이 온전하면 읽기만 한다. send-begin 뒤 기록이 손상됐으면 먼저 격리·복구하고(prepare) 다시 본다 — 복구가 안 되거나 기록을 못 읽으면 코드 6(go:false).
 * go:false 면 푸시하지 않는다(멈췄다 깨어난 옛 창·옛 시도·잠금이 회수된 발송이 옛 문장을 보내지 못하게) — send-begin 부터 다시.
 */
export function sendCheck(ctx, actor, sendId, attempt) {
  if (ctx.config.error) return { exit: EXIT.DEGRADED, ok: false, go: false, why: configWhy(ctx) }
  let log
  try { prepare(ctx); log = sendLog(ctx) } catch (e) { if (!isDegraded(e)) throw e; return { exit: EXIT.DEGRADED, ok: false, go: false, why: `${e.message} — 푸시하지 않는다` } }
  if (!isOwner(ctx, actor)) return { ...NOT_OWNER(ctx), go: false }
  const top = topLock(ctx, 'alerts.lock')
  const left = Date.parse(top.doc?.expiresAt) - ctx.now()
  if (top.busy || !top.doc || top.doc.released || typeof sendId !== 'string' || top.doc.sendId !== sendId || typeof attempt !== 'string' || !attempt || top.doc.attempt !== attempt || top.doc.holder !== label(actor) || !(left >= PUSH_MARGIN_MS)) {
    return { exit: EXIT.BUSY, ok: false, go: false, why: '이 발송의 발송권이 없음(만료 임박·회수·다른 발송·다른 시도) — 푸시하지 않는다 · send-begin 부터 다시' }
  }
  const s = replaySends(log).find((x) => x.sendId === sendId)
  if (!s || !s.pending || s.attempt !== attempt) return { exit: EXIT.BUSY, ok: false, go: false, why: '발송 기록에 이 시도가 「보내는 중」으로 없음(기록 복구로 빠졌거나 이미 확정됨) — 푸시하지 않는다 · send-begin 부터 다시' }
  return { exit: EXIT.OK, ok: true, go: true, sendId, leftSec: Math.round(left / 1000) }
}

/**
 * 발송 결과 확정(잠금이 만료된 뒤에도 된다 — 늦은 확정·👤 수신 확인). 쓰기는 loop.lock 아래에서 세대를 다시 확인한 뒤에만.
 * 결과(requested·unknown·undeliverable·skipped-active)는 **그 시도에 묶인다**: 그 발송을 시작한 주인 + send-begin 이 돌려준 시도 토큰(attempt)이 맞고,
 *   아직 아무도 확정하지 않았을 때만 적는다. 다른 창·다른 보험 회차·이어받기 전의 옛 시도는 거부(코드 4) · **확정된 결과는 바꾸지 않는다**(같은 결과면 unchanged).
 * received = 👤 이 **그 알림을** 받았다고 답했을 때만(humanConfirmed) + 그 sendId 가 requested 로 확정돼 있을 때만
 *   (보내는 중·skipped-active·undeliverable·unknown 은 received 로 올리지 못한다 · 나중에 보고 창이 확인하므로 시도 토큰은 요구하지 않는다).
 */
export function sendFinish(ctx, actor, sendId, status, { attempt, humanConfirmed = false } = {}) {
  if (!STATUSES.includes(status)) fail(EXIT.USAGE, `결과는 ${STATUSES.join(' / ')} 중 하나`)
  if (status === 'received' && !humanConfirmed) fail(EXIT.USAGE, 'received 는 👤 이 「받음」이라고 답했을 때만 — --human-confirmed 를 붙인다(푸시 도구가 요청 성공이라고만 하면 requested)')
  if (status === 'received' && actor.role !== 'owner') fail(EXIT.USAGE, 'received 는 총괄 보고 창(--owner)만 기록한다 — 보험은 👤 답을 받을 수 없다')
  if (status !== 'received' && (typeof attempt !== 'string' || !attempt)) fail(EXIT.USAGE, '결과 확정에는 --attempt <send-begin 이 돌려준 시도 토큰> 이 필요')
  prepare(ctx)
  return asActor(ctx, actor, () => {
    const s = replaySends(readLog(ctx)).find((x) => x.sendId === sendId)
    if (!s) fail(EXIT.USAGE, '모르는 sendId')
    if (s.status === 'received') return { exit: EXIT.OK, ok: true, sendId, status: 'received', unchanged: true }
    if (status === 'received') {
      if (s.status !== 'requested' || s.pending) fail(EXIT.USAGE, `received 는 requested 로 확정된 발송에만 — 이 발송은 ${s.pending ? '아직 보내는 중' : s.status}(휴대폰에 간 적이 없다)`)
      appendLog(ctx, sendLine(s, { at: iso(s.at), confirmedAt: iso(ctx.now()), status, actor: label(actor) })) // received 줄의 at = 보낸 시각(경보 경로가 실제로 통한 시각) · 확인한 시각은 confirmedAt
      return { exit: EXIT.OK, ok: true, sendId, status }
    }
    if (!s.pending) {
      if (s.status === status) return { exit: EXIT.OK, ok: true, sendId, status, unchanged: true }
      return { exit: EXIT.BUSY, ok: false, sendId, status: s.status, why: `이미 ${s.status} 로 확정된 발송 — 결과를 바꾸지 않는다(늦은 확정)` }
    }
    if (s.actor !== label(actor) || s.attempt !== attempt) return { exit: EXIT.BUSY, ok: false, sendId, why: '이 발송을 시작한 주인·시도가 아님(다른 창·다른 보험 회차·이어받기 전의 옛 시도) — 결과를 확정하지 않는다' }
    appendLog(ctx, sendLine(s, { status, actor: label(actor) }))
    const top = topLock(ctx, 'alerts.lock')
    if (top.doc?.sendId === sendId && top.doc.attempt === attempt) release(ctx, { name: 'alerts.lock', seq: top.seq, token: top.doc.token })
    return { exit: EXIT.OK, ok: true, sendId, status }
  })
}

// ── 집계(불변식 8 — received 만) ──────────────────────────────────────────────
/** 경보 경로 마지막 received = 👤 이 받았다고 확인한 **실제 경보** 발송 중 가장 늦게 보낸 것(시험 경보 수신은 status 의 lastTestReceived 로 따로). 없으면 null. */
export function lastReceived(ctx, sends = sendsNow(ctx, sendLog(ctx))) { return receivedOf(sends, ctx.now()).real } // 기록에 깨진 줄이 있으면 빠진 이력으로 답하지 않는다(코드 6)
/**
 * 발송 집계 — 실제 경보(real)와 시험(test)을 따로 센다. 상태별 칸은 그 상태의 발송 수.
 * real.pushes = **확정된 실제 정지 푸시**만(requested·received 로 확정 ∧ 새 항목·심각도 상승 사건이 실린 발송) —
 *   보내는 중(pending)·해결·경로 장애(읽기 오류·감시자 멈춤·경보 길 이상)·미전송은 세지 않는다(P6 「실제 정지 푸시」 재료). test.pushes = 확정된 시험 푸시.
 */
export function alertStats(ctx, { sinceMs = ctx.now() - DEDUPE_MS, sends = sendsNow(ctx, sendLog(ctx)) } = {}) {
  const blank = () => ({ pushes: 0, requested: 0, received: 0, unknown: 0, undeliverable: 0, 'skipped-active': 0 })
  const out = { since: iso(sinceMs), real: blank(), test: blank() }
  for (const s of sends) {
    if (s.at < sinceMs) continue
    const b = s.test ? out.test : out.real
    b[s.status]++
    if (COUNTED.has(s.status) && !s.pending && (s.test || s.stop)) b.pushes++
  }
  return out
}

/**
 * **날짜별 확정 푸시 수**(읽기만 · O5 2차) — P6 「실제 정지 푸시」의 정본. 아침 보고 때의 status 값이 아니라 **경보 기록에서 날짜별로 다시 센다**
 *   (아침 보고 뒤에 루프·보험이 보낸 푸시가 그날 수에서 빠지지 않게). read = readAlertLog 결과 · fromDay~toDay = 현지 날짜(양 끝 포함 · 62일까지).
 * 반환 { 'YYYY-MM-DD': { real, test } | null }. 세는 규칙 = alertStats 의 pushes 와 같다(확정된 requested·received ∧ real = 정지 사건이 실린 발송 · test = 시험 발송).
 * **날짜 = 휴대폰 요청이 실제로 확정된 시각**(send-finish 가 requested 결과를 적은 시각 = replaySends 의 doneAt)의 현지 날짜(O5 3차) —
 *   보내기 시작한 시각(send-begin)이 아니다: 23:59 에 시작해 00:01 에 요청이 나간 푸시는 **다음 날** 것이다(7일 경계에서 빠지지 않게).
 *   확정 시각을 모르는 확정 발송(확정 줄 없이 received 만 읽히는 기록 등)은 어느 날 것인지 모른다 → **시작한 날부터 늦어도 확정됐을 날(수신 확인 시각 · 그것도 모르면 지금)까지를 모름(null)** 으로 낸다(전환 보류).
 * **null = 모름**(0 이 아니다) — 기록이 그 날 0시부터를 덮지 못할 때:
 *   기록 없음·손상·크기 초과·못 읽음 / 기록의 첫 줄이 그 날 시작보다 늦음 / 그 날 시작 뒤에 격리·복구(log-recovered)가 있었음(깨진 줄·순환으로 빠진 줄에 발송이 있었을 수 있다) / 아직 오지 않은 날
 *   / 확정 시각을 모르는 발송이 걸친 날.
 *   (되살린 인계 줄(repaired)은 옛 시각을 달고 뒤늦게 붙으므로 「첫 줄」로 치지 않는다.)
 */
export function pushesByDay(read, fromDay, toDay, nowMs) {
  const DAY = /^(\d{4})-(\d{2})-(\d{2})$/
  const a = DAY.exec(String(fromDay)); const b = DAY.exec(String(toDay))
  if (!a || !b) fail(EXIT.USAGE, '날짜는 YYYY-MM-DD')
  const start = (m, plus = 0) => new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + plus).getTime()
  const out = {}
  const first = read?.state === 'ok' ? read.lines.find((l) => !(l.type === 'takeover' && l.repaired)) : null
  const coverFrom = first ? Math.max(Date.parse(first.at), ...read.lines.filter((l) => l.type === 'log-recovered').map((l) => Date.parse(l.at))) : null
  for (let i = 0; i < 62; i++) {
    const at = start(a, i)
    if (at > start(b)) break
    out[localDay(at)] = coverFrom !== null && coverFrom <= at && at <= nowMs ? { real: 0, test: 0 } : null
  }
  if (!first) return out
  const blind = new Set() // 확정 시각을 모르는 발송이 걸친 날
  for (const s of replaySends(read.lines)) {
    if (!COUNTED.has(s.status) || s.pending || !(s.test || s.stop)) continue
    if (Number.isFinite(s.doneAt)) { const cell = out[localDay(s.doneAt)]; if (cell) { if (s.test) cell.test++; else cell.real++ } continue }
    const end = localDay(Number.isFinite(s.receivedAt) ? Math.max(s.receivedAt, s.at) : Math.max(nowMs, s.at))
    for (let i = 0, d = new Date(s.at); i < 400; i++) { const day = localDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() + i).getTime()); blind.add(day); if (day >= end) break }
  }
  for (const day of blind) if (Object.hasOwn(out, day)) out[day] = null
  return out
}
/** 이 문맥의 경보 기록으로 pushesByDay — 쓰기 0(손상 기록을 고치지 않는다 · 그때는 전부 null). orch-mode `set weekly` · orch-tally 가 쓴다. */
export function dailyPushes(ctx, fromDay, toDay) { return pushesByDay(readAlertLog(join(ctx.dir, 'alerts.log')), fromDay, toDay, ctx.now()) }

// ── 시험 경보 · 보험 · 요약 ───────────────────────────────────────────────────
/** 시험 경보 사건(하루 1개 · 시험 표시 · 상한·실제 집계에 안 섞임). */
export function testAlert(ctx, actor) {
  prepare(ctx)
  return asActor(ctx, actor, () => {
    const day = localDay(ctx.now())
    const id = makeEvent(ctx, actor, { kind: 'test', alertId: `test:${day}`, disc: day, test: true })
    return { exit: EXIT.OK, ok: true, created: !!id, event: id }
  })
}

/**
 * 보험 예약의 첫 명령. 직접 검사 조건 = 주 1회 모드(매번) · 루프 심박 낡음 · ack 없는 사건 15분 초과 · 깨진 사건 파일.
 * 월요일이면 시험 경보 사건을 만든다(하루 1개). action 'none' 이면 보험은 도구를 더 부르지 않고 출력의 line 을 그대로 쓰고 끝낸다 —
 * line 이 「이상 없음」인 것은 대기·포기·손상·보류·미설치·저하가 하나도 없을 때뿐이다(불변식 8).
 * round = 이번 보험 회차 id — 이 회차의 send-begin·send-check·send-finish 에 `--round` 로 넘긴다(회차당 재시도 묶음 1건 · 다음 회차가 이 회차의 발송을 이어받지 않게).
 * 설정 실패 = 아무것도 쓰지 않고 저하(코드 6 · action none + 저하 line)로 끝난다 — 명령줄도 같은 출력이다. 기록을 못 읽음·복구 실패도 저하(코드 6).
 * 기록의 깨진 줄·크기 초과는 이 회차가 격리·복구하고 잇는다(출력 logRecovered · 발송이 없으면 끝줄에 「경보 기록 복구됨」).
 */
export function insurance(ctx) {
  try { return insuranceRun(ctx) } catch (e) {
    if (!isDegraded(e)) throw e
    return { exit: EXIT.DEGRADED, ok: false, action: 'none', degraded: [e.message], line: `총괄 경보 보험: 저하 — ${e.message} · PC 에서 확인 필요` }
  }
}
function insuranceRun(ctx) {
  if (ctx.config.error) fail(EXIT.DEGRADED, configWhy(ctx))
  prepare(ctx)
  const recovered = ctx.logRecovered // 이 회차가 기록을 격리·복구했다(끝줄에 남긴다)
  sendLog(ctx)
  const nowMs = ctx.now(); const mode = readMode(ctx); const loop = readLoop(ctx)
  const me = { role: 'insurance', round: `r-${iso(nowMs).replace(/[-:.TZ]/g, '').slice(0, 14)}-${rand()}` }
  const hb = Date.parse(loop?.heartbeatAt)
  const hbAgeMin = Number.isFinite(hb) ? Math.round((nowMs - hb) / 600) / 100 : null
  const evs = listEvents(ctx)
  const unacked = evs.filter((e) => !e.broken && e.notify && !e.ack && nowMs - Date.parse(e.at) > UNACKED_MIN * 60000).map((e) => e.id)
  const reasons = []
  if (mode.alert === 'direct') reasons.push('weekly-mode')
  else if (hbAgeMin === null || hbAgeMin > LOOP_STALE_MIN) reasons.push('loop-stale')
  if (unacked.length) reasons.push('unacked')
  if (evs.some((e) => e.broken)) reasons.push('broken-events')
  let checked = null
  if (reasons.length) {
    checked = check(ctx, INSURANCE)
    if (reasons.includes('loop-stale')) withLoopLock(ctx, () => makeEvent(ctx, INSURANCE, { kind: 'loop-anomaly', code: 'loop-dead', alertId: 'orch:loop-dead', disc: localDay(nowMs), notify: false, quote: { detail: hbAgeMin === null ? '루프 기록 없음' : `루프 심박 ${Math.round(hbAgeMin)}분째 없음` } }))
  }
  if (new Date(nowMs).getDay() === 1) testAlert(ctx, INSURANCE)
  const c = choose(ctx, me, sendsNow(ctx))
  if (c.capped.length || c.gaveUp.length) withLoopLock(ctx, () => noteHeld(ctx, 'insurance', c))
  const held = heldOf(c)
  const per = checked?.projects ? Object.values(checked.projects) : []
  const staleHold = per.filter((p) => p.holdUntil).length; const notInstalled = per.filter((p) => p.status === 'not-installed').length
  const degraded = ctx.logCorrupt ? [`발송 기록 깨진 줄 ${ctx.logCorrupt}`] : []
  if (mode.invalid) degraded.push('모드 파일(mode.json) 무효 — 매일 모드로 읽음') // 끝줄이 「이상 없음」으로 나가지 않게(주 1회 모드에는 이 줄을 볼 매일 보고가 없다)
  const quiet = !heldAny(held) && !staleHold && !notInstalled && !degraded.length && !recovered
  return {
    exit: EXIT.OK, ok: true, action: c.pick ? 'send' : 'none', round: me.round, direct: reasons.length > 0, reasons, mode,
    loop: loop ? { gen: loop.gen, hbAgeMin } : null, unackedOver15: unacked, checked: checked?.projects ?? null,
    needsHumanActive: checked?.projects ? per.reduce((n, p) => n + p.active, 0) : null, capped: c.capped.map((e) => e.id), gaveUp: c.gaveUp.map((e) => e.id),
    held, staleHold, notInstalled, degraded, logRecovered: recovered ? { at: recovered.at, from: recovered.from, quarantine: recovered.quarantine } : null,
    // degradedText = **발송이 있는 회차**(line 이 null)에도 끝줄에 남길 저하 사유(모드 파일 무효 · 깨진 줄) — 보험이 마지막 한 줄 끝에 글자 그대로 붙인다(O5 3차 · 발송이 없으면 line 에 이미 들어 있다)
    degradedText: degraded.length ? `저하(${degraded.join(' · ')})` : null,
    line: c.pick ? null : quiet ? '총괄 경보 보험: 이상 없음' : `총괄 경보 보험: 발송 없음 · ${heldText(held)} · 낡음 보류 ${staleHold} · 생산자 미설치 ${notInstalled}${degraded.length ? ` · 저하(${degraded.join(' · ')})` : ''}${recovered ? ' · 경보 기록 복구됨(중복 알림 가능)' : ''}`,
  }
}

/**
 * 사건 목록(창이 깨어났을 때 읽는다). 기본 = 안 끝난 것(ack 없음 또는 아직 요청이 안 나감). quote = 러너가 남긴 글의 인용(자료 · 로컬 보고용 — 푸시에 넣지 않는다).
 * 읽기 칸(O5 3차 — 정상 경로 수신 시험의 네 가지를 한 사건에서 대조하게 · schedules.md 「👤 확인 3건」 1번):
 *   by = 그 사건을 **잡은(만든) 주체**(사건 파일의 by 칸): `owner:<세션>:<세대>` = 그 세대 루프(매일 보고 창이 띄운 루프) · `insurance…` = 보험의 직접 검사
 *   sends[] = 그 사건이 실린 발송들 { sendId, actor(보낸 주체 — by 와 같은 표기), at(보내기 시작), status, receivedAt(👤 「받음」 확인 시각), minutesToReceived(사건을 잡은 때 → 받음 확인 · 분) }
 */
export function events(ctx, { all = false } = {}) {
  const sends = sendsNow(ctx)
  const sent = new Set(sends.filter((s) => COUNTED.has(s.status)).flatMap((s) => s.events))
  const carried = (e) => sends.filter((s) => s.events.includes(e.id)).map((s) => ({ sendId: s.sendId, actor: s.actor, at: iso(s.at), status: s.pending ? 'pending' : s.status, ...(s.status === 'received' && Number.isFinite(s.receivedAt) ? { receivedAt: iso(s.receivedAt), minutesToReceived: Math.round((s.receivedAt - Date.parse(e.at)) / 60000) } : {}) }))
  const list = listEvents(ctx).map((e) => (e.broken ? e : { id: e.id, kind: e.kind, project: e.project, at: e.at, by: typeof e.by === 'string' ? e.by : null, notify: e.notify, test: e.test, acked: !!e.ack, sent: sent.has(e.id), sends: carried(e), text: textOf(e), quote: e.quote ?? {} }))
  return { exit: EXIT.OK, ok: true, events: all ? list : list.filter((e) => e.broken || !e.acked || (e.notify && !e.sent)) }
}

/**
 * 보고 창용 요약(읽기만) — 루프 상태 · 인계에 쓸 현재 세대 · 미처리 사건 · 미전송 · 수신 확인 대기 · 마지막 received(실제 경보 / 시험 경보 따로) · 집계.
 * 기록·사건 폴더를 못 읽으면 그 칸은 null 이고 degraded 에 이유가 실린다(빈 값으로 꾸미지 않는다).
 * 기록 상태는 공통 판독기(readAlertLog) 그대로 — damaged·too-big·unreadable 이면 `log-<상태>`(orch-scan alertPath.degraded 와 같은 낱말)가 실리고
 *   발송에서 나오는 칸(미전송·확인 대기·마지막 수신·집계)은 모두 null 이다(빠진 이력으로 세지 않는다 — orch-scan 과 같은 결과 · 3차 sol high).
 *   읽기만 하므로 여기서 고치지 않는다 — 손상·초과는 다음 쓰는 명령(takeover·tick·send-begin·insurance …)이 격리·복구한다.
 * undelivered·awaitingConfirm 의 actor = 그 발송을 **시작한 주체**(기록 send 줄의 actor 칸): `owner:<세션>:<세대>` = 총괄 창(루프가 깨운 창) · `insurance:<회차>` = 보험.
 *   정상 경로 수신 시험(schedules.md 「👤 확인 3건」 1번)은 이 칸만으로 통과시키지 않는다(O5 3차) — 사건을 **잡은 주체**(by)·러너 신호(kind new)·60분 안 수신까지
 *   `events` 출력의 한 사건 줄에서 네 칸을 함께 본다(창이 직접 만든 시험 사건도 actor 는 owner 다 — 그것은 간이 시험).
 * at = 이 요약을 읽은 시각 — 푸시 수(statsToday)의 관측 시각으로 orch-record `--pushes-at` 에 넘긴다.
 * loop = 세대 파일. 인계 기록에 더 큰 세대가 있으면(세대 파일을 못 바꾸고 끊긴 인계) 그 줄의 세대·주인을 싣고 unsynced:true — 다음 쓰는 명령이 세대 파일을 맞춘다.
 */
export function status(ctx) {
  const nowMs = ctx.now(); const degraded = []
  const safe = (fn, tag) => { try { return fn() } catch (e) { if (!isDegraded(e)) throw e; degraded.push(tag); return null } }
  const read = readAlertLog(join(ctx.dir, 'alerts.log'))
  const log = read.state === 'ok' || read.state === 'absent' ? read.lines : null
  if (!log) degraded.push(`log-${read.state}`)
  const seen = read.state === 'damaged' ? read.lines : log // 세대 판정에는 읽힌 줄을 쓴다(세대는 최댓값이라 빠진 줄이 있어도 뒤로 가지 않는다)
  const file = readLoop(ctx); const drift = seen ? loopDrift(file, seen) : null
  const loop = drift?.fix === 'loop' ? { gen: drift.top.gen, owner: drift.top.owner, startedAt: drift.top.at, heartbeatAt: drift.top.at } : file
  const evs = safe(() => listEvents(ctx), 'events-unreadable')
  if (ctx.config.error) degraded.push('config-error')
  const sends = log && sendsNow(ctx, log)
  const hb = Date.parse(loop?.heartbeatAt)
  const hbAgeMin = Number.isFinite(hb) ? Math.round((nowMs - hb) / 600) / 100 : null
  const byId = new Map((evs ?? []).map((e) => [e.id, e]))
  const sentIds = new Set((sends ?? []).filter((s) => COUNTED.has(s.status)).flatMap((s) => s.events))
  const brief = (s) => { const list = s.events.map((id) => byId.get(id)); return { sendId: s.sendId, at: iso(s.at), status: s.status, mode: s.mode, test: s.test, actor: s.actor, events: s.events, text: list.length && list.every((e) => e && !e.broken) ? composeSend({ mode: s.mode, events: list }, s.notice).text : null } }
  const today = new Date(nowMs); today.setHours(0, 0, 0, 0)
  const both = sends && evs
  const mode = readMode(ctx)
  if (mode.invalid) degraded.push('mode-invalid') // 모드 파일이 있는데 무효(조합 틀림 포함) — 매일 모드로 읽는다 · 보고 맨 위에 싣는다
  return {
    exit: EXIT.OK, ok: true, at: iso(nowMs), dir: ctx.dir, mode, degraded, // at = 이 요약을 읽은 시각(경보 기록을 읽은 때) — orch-record `--pushes-at` 에 그대로 넣는다(푸시 수의 관측 시각 · O5 3차)
    currentGen: seen ? genNow(loop, seen) : read.state === 'too-big' && loop ? loop.gen : null, // takeover --expect-gen 에 넣는 값(기록을 못 읽으면 null · 크기 초과면 세대 파일 값 — 인계가 순환한 뒤 다시 대조한다)
    loop: loop ? { gen: loop.gen, owner: loop.owner, startedAt: loop.startedAt, hbAgeMin, stale: hbAgeMin === null || hbAgeMin > LOOP_STALE_MIN, running: !!readState(ctx, 'loop.run'), ...(drift ? { unsynced: true } : {}) } : null,
    unacked: evs && evs.filter((e) => !e.broken && !e.ack).map((e) => e.id),
    unsent: both && evs.filter((e) => !e.broken && e.notify && !e.ack && !sentIds.has(e.id)).map((e) => ({ id: e.id, kind: e.kind, project: e.project, at: e.at, test: e.test, text: textOf(e) })), // 상한 대기·재시도 대기·포기 포함
    brokenEvents: evs && evs.filter((e) => e.broken).map((e) => e.id),
    undelivered: sends && sends.filter((s) => UNDELIVERED.has(s.status) && s.at >= nowMs - 2 * DEDUPE_MS).map(brief), // 다음 보고 맨 위에 싣는다(skipped-active 포함)
    awaitingConfirm: sends && sends.filter((s) => s.status === 'requested' && !s.pending && s.at >= nowMs - 2 * DEDUPE_MS).map(brief), // 👤 이 「그 알림」을 받았다고 하면 send-finish <그 sendId> received --human-confirmed
    lastReceived: sends && receivedOf(sends, nowMs).real, lastTestReceived: sends && receivedOf(sends, nowMs).test,
    stats24h: sends && alertStats(ctx, { sends }), statsToday: sends && alertStats(ctx, { sinceMs: today.getTime(), sends }),
  }
}

// ── 명령줄 ────────────────────────────────────────────────────────────────────
export function main(argv, env = process.env) {
  const flags = {}; const pos = []
  const VALUE = new Set(['--dir', '--config', '--owner', '--gen', '--expect-gen', '--token', '--attempt', '--round', '--now'])
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (VALUE.has(a)) { if (argv[i + 1] === undefined) fail(EXIT.USAGE, `${a} 값이 없음`); flags[a.slice(2)] = argv[++i] } else if (/^--[a-z-]+$/.test(a)) flags[a.slice(2)] = true
    else pos.push(a)
  }
  const [cmd, ...rest] = pos
  if (flags.dir !== undefined) fail(EXIT.REFUSED, '--dir 는 받지 않는다 — 총괄 폴더는 ~/.orchestrator 고정(시험은 ORCH_TEST_DIR)')
  const ctx = openContext({ configPath: flags.config ? resolve(flags.config) : undefined, now: flags.now, env })
  if (ctx.config.error && !['status', 'events', 'insurance'].includes(cmd)) fail(EXIT.DEGRADED, configWhy(ctx)) // 설정 실패 = 읽기만(status·events) · 보험은 쓰기 없이 저하 응답(action none + line) · 나머지는 통째로 거부
  const actor = () => parseActor({ owner: flags.owner, gen: flags.gen, insurance: flags.insurance, round: flags.round })
  switch (cmd) {
    case 'takeover': return takeover(ctx, flags.owner, flags['expect-gen'])
    case 'loop-start': return loopStart(ctx, actor())
    case 'tick': return tick(ctx, actor(), flags.token)
    case 'loop-stop': return loopStop(ctx, actor(), flags.token)
    case 'check': return check(ctx, actor())
    case 'events': return events(ctx, { all: !!flags.all })
    case 'send-begin': return sendBegin(ctx, actor())
    case 'send-check': return sendCheck(ctx, actor(), rest[0], flags.attempt)
    case 'send-finish': return sendFinish(ctx, actor(), rest[0], rest[1], { attempt: flags.attempt, humanConfirmed: !!flags['human-confirmed'] })
    case 'ack': if (!flags.all && !rest.length) fail(EXIT.USAGE, 'ack <사건id>... 또는 ack --all'); return ack(ctx, actor(), flags.all ? 'all' : rest)
    case 'insurance': return insurance(ctx)
    case 'test-alert': return testAlert(ctx, actor())
    case 'status': return status(ctx)
    default: fail(EXIT.USAGE, '명령: takeover · loop-start · tick · loop-stop · check · events · send-begin · send-check · send-finish · ack · insurance · test-alert · status')
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let out
  try { out = main(process.argv.slice(2)) } catch (e) {
    out = e instanceof AlertError ? { exit: e.exit, ok: false, why: e.message } : { exit: 1, ok: false, why: `내부 오류: ${oneLine(e?.message, 200)}` }
  }
  process.stdout.write(`${JSON.stringify(out)}\n`)
  process.exitCode = out.exit ?? 0
}
