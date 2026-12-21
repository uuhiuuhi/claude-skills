#!/usr/bin/env node
/**
 * orch-tally.mjs — 주 1회 모드 보험 집계 (O5 · 2026-12-21 · PLAN 4절 「주 1회 모드」 · 10절 N9)
 *
 * 주 1회 모드에는 매일 보고 창이 없다 — 그래서 「총괄 경보 보험」이 회차마다 이 명령 **하나**로 그날 기록(`~/.orchestrator/metrics/YYYY-MM-DD.json`)에
 * 보고 주기(P6) 재료를 남긴다: 실제 정지 푸시 수(시험 제외) · 결정 대기 수 · 활성 사람 필요 수. 매일 복귀 신호(이번 주 실제 정지 푸시 ≥2 · 결정 대기 ≥3)는 이 기록으로 센다.
 *
 * LLM 0 · 외부 의존성 0 · **네트워크 0**(상태 수집을 원격 조회·현황판·예약 조회 없이 돈다 — 로컬 관측만 · 자식 프로세스는 수집기의 git 읽기 명령뿐).
 * **인수를 받지 않는다**(자유 글이 명령줄에 실릴 틈이 없다). 시험만 ORCH_TEST_DIR 일 때 `--config <projects.json>` · `--now <ISO>`.
 * 쓰는 곳 = 총괄 폴더의 그날 기록 파일 하나(orch-record recordTally — 같은 경로 검사·원자적 쓰기 · 보고 창이 적은 칸은 지우지 않고 합친다 · 깨진 파일은 덮어쓰지 않고 거부).
 * 주 1회 모드(mode.json report=weekly)가 아니면 쓰지 않는다 — 매일 모드의 그날 기록은 보고 창 몫.
 * 결정 대기 수 = 원격 조회 없이 낸 보고의 👤 차례 총수(현황판·원격이 있어야 나오는 last-check 권유 1건은 여기 안 들어간다).
 *
 * 실제 정지 푸시 수 = **경보 기록(alerts.log)에서 날짜별로 다시 센 값**(alert-lib dailyPushes — 이번 주 월요일~오늘). 기록이 그 날을 덮지 못하면 모름 —
 *   오늘 수를 못 세면 그날 기록에 앞서 적힌 값을 지키고 끝줄에 「(이전값)」을 붙인다. 복귀 신호도 이 값으로 세고, 그날 기록에 `returnSignal` 로 남긴다(다음 월요일 보고가 읽는다).
 *
 * 출력 = JSON 한 줄. `line` 칸은 보험이 마지막 한 줄 끝에 **글자 그대로** 붙이는 고정 모양 문장(숫자·정해진 낱말뿐 — 읽은 글 없음):
 *   성공 「집계 기록(MM-DD): 실제 정지 푸시 N · 결정 대기 N · 사람 필요 N」(+ 복귀 신호면 「· 매일 복귀 신호(…)」)
 *   부분 「집계 기록(부분 — 프로젝트 N곳 못 읽음 · 프로젝트 N곳 일부 못 읽음 · MM-DD): …」 — 못 읽은 프로젝트가 있거나, **경로 짝은 맞는데 집계 숫자의 재료
 *        (감시자·살아 있음·상태표·손 넘김·편성 관측·needs-human·일감 대기열·회고·반영) 묶음을 못 읽은 프로젝트**가 있으면 성공처럼 보이지 않게(종료 코드는 0 — 기록은 했다 · O5 3차)
 *   그 밖 표시: 「실제 정지 푸시 N(이전값)」(경보 기록으로 오늘 수를 못 셈) · 「결정 대기 N(이전값)」「사람 필요 N(이전값)」(이번 수집으로 못 세어 앞 회차 값을 지킴)
 *        · 「복귀 판단 보류(…)」(이번 주에 푸시 수를 모르는 날이 있거나 결정 대기 수를 몰라 신호 없음을 단정 못 함)
 *   실패 「집계 기록 실패 — <사유>」
 * 종료 코드: 0 = 기록함(또는 매일 모드라 건너뜀) · 2 = 실패(쓰지 않음)
 */
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scan } from './orch-scan.mjs'
import { addDays, dowOf, isUnknown } from './orch-report.mjs'
import { recordTally } from './orch-record.mjs'
import { openContext, readMode, dailyPushes, localDay } from './alert-lib.mjs'

const fail = (why) => Object.assign(new Error(why), { tally: true })
const flat = (t) => String(t ?? '').replace(/[\u0000-\u001F\u007F「」]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)

/** 한 번 실행 → { ok, line, … }. testDir·configPath·nowMs 는 시험 전용(운영 = `~/.orchestrator` · 정본 projects.json · 지금). 실패는 예외. */
export async function tally({ testDir = null, configPath = undefined, nowMs = Date.now() } = {}) {
  if (!Number.isFinite(nowMs)) throw fail('--now 시각을 읽지 못함')
  const ctx = openContext({ testDir: testDir ?? undefined, configPath, now: nowMs, env: {} }) // 총괄 폴더 검사(고정 경로 · 러너 폴더와 안 겹침) — 여기서는 읽기만
  if (ctx.config.error) throw fail('설정(projects.json) 오류 — 러너 경로 목록을 모름')
  const mode = readMode(ctx)
  if (mode.report !== 'weekly') return { ok: true, skipped: true, mode, wrote: [], line: '집계 기록 건너뜀 — 주 1회 모드 아님(매일 모드의 그날 기록은 보고 창이 적는다)' }
  // 읽기만 — 이번 주(월요일~오늘) 날짜별 확정 푸시 수를 경보 기록에서 다시 센다(기록이 그 날을 덮지 못하면 null = 모름 · 오늘이 모름이면 앞서 적힌 값을 지킨다)
  const today = localDay(nowMs); const monday = addDays(today, -((dowOf(today) + 6) % 7))
  const pushes = dailyPushes(ctx, monday, today); const pushesAt = nowMs // 푸시 수의 관측 시각 = 경보 기록을 읽은 이때(기록하는 때가 아니다 · O5 3차)
  const n = (v) => (Number.isInteger(v) && v >= 0 ? v : null)
  const realPushes = n(pushes[today]?.real); const testPushes = n(pushes[today]?.test)
  const { res, code } = await scan({ ...(configPath ? { configPath } : {}), nowMs, days: 7, network: false, devstatus: false, schtasks: false, testDir })
  if (code !== 0) throw fail(`상태 수집 실패 — ${flat(res?.configError) || '설정 오류'}`)
  const r = recordTally(res, { testDir, nowMs, realPushes, testPushes, pushesAt, pushesByDay: pushes, ...(configPath ? { configPath } : {}) })
  const t = r.tally
  const num = (v) => (Number.isInteger(v) ? String(v) : '모름')
  const broken = res.projects.filter((p) => p?.pairOk !== true).length
  const half = res.projects.filter((p) => p?.pairOk === true && partialGroups(p).length).length // 경로 짝은 맞는데 일부 자료를 못 읽은 프로젝트(O5 3차 — 이것도 성공처럼 보이면 안 된다)
  const partial = broken || half ? `부분 — ${[broken ? `프로젝트 ${broken}곳 못 읽음` : null, half ? `프로젝트 ${half}곳 일부 못 읽음` : null].filter(Boolean).join(' · ')} · ` : '' // 못 읽은 것이 있는 집계를 성공처럼 보이지 않게
  const signal = r.returnSignal.signal
  const held = [Object.values(pushes).some((v) => !v) ? '이번 주 실제 정지 푸시를 못 센 날이 있음' : null, Number.isInteger(r.p6.decisionsWaiting) ? null : '결정 대기 수 모름'].filter(Boolean)
  const line = `집계 기록(${partial}${r.day.slice(5)}): 실제 정지 푸시 ${num(r.p6.realStopPushes)}${r.kept.pushes ? '(이전값)' : ''} · 결정 대기 ${num(r.p6.decisionsWaiting)}${r.kept.decisions ? '(이전값)' : ''} · 사람 필요 ${num(r.insurance.needsHumanActive)}${r.kept.needsHuman ? '(이전값)' : ''}`
    + (signal === true ? ` · 매일 복귀 신호(이번 주 실제 정지 푸시 ${r.returnSignal.weekPushes} · 결정 대기 ${num(r.returnSignal.decisionsNow)}) — 👤 에게 매일 복귀를 제안할 때`
      : signal === null ? ` · 복귀 판단 보류(${held.join(' · ') || '이번 주 기록 일부 없음'} · 센 것만 ${t.weekPushes})` : '')
  return { ok: true, skipped: false, partial: broken + half > 0, partialProjects: { unreadable: broken, partlyRead: half }, mode, day: r.day, wrote: r.wrote, p6: r.p6, insurance: r.insurance, pushesKept: r.kept.pushes, returnSignal: signal, weekPushes: t.weekPushes, line }
}
/**
 * 경로 짝이 맞는 프로젝트에서 **집계 숫자(결정 대기 · 사람 필요)를 만드는 자료 묶음** 가운데 통째로 못 읽은 것의 이름.
 * (일부러 끈 원격 조회·현황판·예약 조회는 여기 들지 않는다 — 그 칸들은 집계 숫자의 재료가 아니다.)
 */
const TALLY_GROUPS = ['watchdog', 'liveness', 'stories', 'handoffs', 'planner', 'needsHuman', 'feedQueues', 'retro', 'release']
export const partialGroups = (p) => TALLY_GROUPS.filter((g) => isUnknown(p?.[g]) || p?.[g] === undefined || (g === 'needsHuman' && p[g]?.status === 'read-error'))

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let out
  try {
    const a = process.argv.slice(2); const testDir = process.env.ORCH_TEST_DIR || null
    const o = {}
    for (let i = 0; i < a.length; i += 2) {
      if (testDir === null || !['--config', '--now'].includes(a[i]) || a[i + 1] === undefined || Object.hasOwn(o, a[i])) throw fail('인수를 받지 않음(시험만 ORCH_TEST_DIR 과 함께 --config · --now)')
      o[a[i]] = a[i + 1]
    }
    out = await tally({ testDir, configPath: o['--config'] !== undefined ? resolve(o['--config']) : undefined, nowMs: o['--now'] !== undefined ? Date.parse(o['--now']) : Date.now() })
  } catch (e) {
    const why = flat(String(e?.message ?? e).split('\n')[0]) || '오류'
    out = { ok: false, code: e?.code ?? e?.exit ?? 'EFAIL', why, wrote: Array.isArray(e?.wrote) ? e.wrote : [], line: `집계 기록 실패 — ${why}` }
  }
  process.stdout.write(`${JSON.stringify(out)}\n`)
  process.exitCode = out.ok ? 0 : 2
}
