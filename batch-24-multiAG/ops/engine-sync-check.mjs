#!/usr/bin/env node
// ops/engine-sync-check.mjs — 「반영 확인」: 러너 폴더 tools/auto 의 엔진이 정본과 같은지 파일 지문으로 전수 비교하고,
// 새 감시자가 실제로 돌았는지(감시자 일지에 교체 뒤 「예약 꺼짐 점검」 줄) 본다. 읽기만 한다.
//
// 왜(2026-12-20): 12-19 감시자 복구판(2955ba3)이 세 러너 어디에도 들어가지 않았다. 교체 스크립트마다 「이번 수리」만 grep 으로
//   확인해서 ① 설치본 갱신 전에 깐 클론(Baroos·BarosBid)은 옛 감시자 그대로였고 ② BarosOne 은 새 판을 깔았다가 틈 안에서 돌린
//   시험이 3시간 뒤 실패해 되돌림이 옛 판으로 돌려놓았다 — 어느 쪽도 「전체 엔진이 정본과 같은가」를 보지 않았다.
// 사용: node engine-sync-check.mjs [--runner <러너 폴더>] [--canonical <정본 스킬 폴더>] [--state <상태 폴더>] [--since <ISO 시각>] [--files-only]
// 끝: 0 = 지문 전부 같음(+ 일지 확인) · 1 = 다르거나 없는 파일 있음 · 3 = 파일은 같지만 새 감시자 회차가 아직 없음(30분 뒤 다시) · 2 = 인자·설정 오류
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const argv = process.argv.slice(2)
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d }
const RUNNER = resolve(opt('--runner', process.env.AUTO_RUNNER_DIR ?? process.cwd()))
const CANON = resolve(opt('--canonical', join(dirname(fileURLToPath(import.meta.url)), '..')))
const KEY = ['watchdog.mjs', 'runner-rules.mjs'] // 12-19 사고에서 빠진 두 파일 — 결과 첫 줄에 따로 보인다

/** install.mjs 와 같은 규칙으로 정본이 설치하는 엔진 파일 목록 — [tools/auto 기준 상대 경로, 정본 절대 경로].
 *  engine/*.mjs(시험 제외 · model-routing.test.mjs 포함) · engine/runtime/**(시험 제외 · 두 시험 포함) · adapters/*.mjs(시험 제외) · fixtures/strict-quality-fixture.mjs */
export function engineFileList(canon) {
  const eng = join(canon, 'engine')
  const walk = (d) => existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]) : []
  const keepTest = new Set(['quality-gates.test.mjs', 'authorization-matrix.test.mjs'])
  const out = [
    ...readdirSync(eng).filter((n) => n.endsWith('.mjs') && (!n.endsWith('.test.mjs') || n === 'model-routing.test.mjs')).map((n) => [n, join(eng, n)]),
    ...walk(join(eng, 'runtime')).filter((p) => !p.endsWith('.test.mjs') || keepTest.has(p.split(/[\\/]/).pop())).map((p) => [relative(eng, p).replace(/\\/g, '/'), p]),
    ...walk(join(canon, 'adapters')).filter((p) => p.endsWith('.mjs') && !p.endsWith('.test.mjs')).map((p) => [relative(canon, p).replace(/\\/g, '/'), p]),
    ['fixtures/strict-quality-fixture.mjs', join(eng, 'fixtures', 'strict-quality-fixture.mjs')],
  ]
  return out.filter(([, src]) => existsSync(src)).sort((a, b) => (a[0] < b[0] ? -1 : 1))
}
/** 줄바꿈(CRLF/LF) 차이는 같은 파일로 본다 — 클론의 core.autocrlf 에 따라 체크아웃 모양이 다르다. */
export const fingerprint = (p) => createHash('sha256').update(readFileSync(p, 'utf8').replace(/\r\n/g, '\n')).digest('hex').slice(0, 12)

export function compareEngine(canon, runner) {
  const same = [], diff = [], missing = []
  for (const [f, src] of engineFileList(canon)) {
    const to = join(runner, 'tools', 'auto', f)
    if (!existsSync(to)) missing.push(f)
    else if (fingerprint(src) === fingerprint(to)) same.push(f)
    else diff.push(f)
  }
  return { same, diff, missing }
}

/** 감시자 일지에서 since 이후 판 표시가 붙은 「예약 꺼짐 점검(판)」 줄을 찾는다 — 새 감시자만 매 회차 찍는다
 *  (옛 감시자는 판 표시 없이 꺼졌을 때만 찍으므로 교체 전에 떠 있던 옛 회차를 새 판으로 오인하지 않는다). */
export function watchdogRanSince(logText, sinceMs, version) {
  const esc = String(version).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^\\[(\\d{4}-\\d{2}-\\d{2}) (\\d{2}:\\d{2}:\\d{2})\\] 예약 꺼짐 점검\\(${esc}\\) — (?!판정 보류)`)
  for (const l of String(logText).split(/\r?\n/).reverse()) {
    const m = re.exec(l) // 정본과 **같은 판** · 실제 판정이 난 줄만(「판정 보류」 제외)
    if (!m) continue
    const t = new Date(`${m[1]}T${m[2]}`).getTime() // 감시자 일지는 로컬 시각
    if (t >= sinceMs) return l
    return null // 가장 최근 줄이 since 전이면 그 앞은 볼 필요 없다
  }
  return null
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!existsSync(join(CANON, 'engine', 'watchdog.mjs'))) { console.error(`정본 폴더가 아님: ${CANON}`); process.exit(2) }
  if (!existsSync(join(RUNNER, 'tools', 'auto'))) { console.error(`러너 폴더가 아님(tools/auto 없음): ${RUNNER}`); process.exit(2) }
  const r = compareEngine(CANON, RUNNER)
  const keyBad = KEY.filter((f) => r.diff.includes(f) || r.missing.includes(f))
  console.log(`핵심 파일(${KEY.join(' · ')}) — ${keyBad.length ? `🔴 다름: ${keyBad.join(' · ')}` : '정본과 같음'}`)
  console.log(`엔진 지문 — 같음 ${r.same.length} · 다름 ${r.diff.length} · 없음 ${r.missing.length}`)
  for (const f of r.diff) console.log(`  다름: tools/auto/${f}`)
  for (const f of r.missing) console.log(`  없음: tools/auto/${f}`)
  if (r.diff.length || r.missing.length) process.exit(1)
  if (argv.includes('--files-only')) process.exit(0)
  let state = opt('--state', process.env.AUTO_BATCH_STATE_DIR)
  if (!state) {   // 감시자와 같은 순서 — config.stateDir → ~/.claude-auto/<project>
    try {
      const cfg = JSON.parse(readFileSync(join(RUNNER, 'tools', 'auto', 'auto.config.json'), 'utf8').replace(/^\uFEFF/, ''))
      state = cfg.stateDir ?? join(homedir(), '.claude-auto', String(cfg.project ?? basename(RUNNER)))
    } catch { /* 아래에서 오류 */ }
  }
  if (!state) { console.error('상태 폴더를 모름 — --state 를 줄 것'); process.exit(2) }
  state = resolve(String(state).replace(/^~(?=$|[\\/])/, homedir()))
  const sinceMs = opt('--since') ? Date.parse(opt('--since')) : statSync(join(RUNNER, 'tools', 'auto', 'watchdog.mjs')).mtimeMs
  const logPath = join(state, 'watchdog.log')
  const { NEEDS_HUMAN_VERSION: ver } = await import(pathToFileURL(join(CANON, 'engine', 'runner-rules.mjs')).href)
  const line = existsSync(logPath) ? watchdogRanSince(readFileSync(logPath, 'utf8'), sinceMs, ver) : null
  if (line) { console.log(`새 감시자 회차 확인 — ${line.slice(0, 120)}`); process.exit(0) }
  console.log(`새 감시자 회차 아직 없음(기준 ${new Date(sinceMs).toLocaleString()} 이후 「예약 꺼짐 점검(판)」 줄 없음) — 감시자는 30분마다 돈다 · 그 뒤 다시 확인`)
  process.exit(3)
}
