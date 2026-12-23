#!/usr/bin/env node
import { readRecord } from './runtime/schema-migration.mjs';
// 큐 자동 편성기 — 「다음 할 일」을 규칙만으로 고른다. LLM 호출 0.
// 이식판: 프로젝트 고유값(에픽 순서·병행 허용·하루 상한·목업 게이트·상태 폴더)은 전부
// `tools/auto/auto.config.json` 이 소유한다 — 이 파일에는 프로젝트 이름이 없다.
// 모델만 예외다: `cfg.models` 가 있으면 그것이 이기고, **없으면 이 파일의 종류별 교차검증
// 기본값**(신규 dev=fable/review=opus · 회수 dev=opus/review=fable · 마감 재검수 review=opus)을
// 쓴다 — 「전부 config 소유」가 아니다. 기본값을 원치 않으면 cfg.models 로 덮어쓴다.
//
// 실행:
//   node tools/auto/plan-queue.mjs --out <큐파일> [--state <디렉터리>] [--max N] [--dry]
//
// 출력 큐는 night-queue.json 과 같은 스키마 + { planned: 'auto', _편성: {…근거} }.
// 규칙 10종이 전부다 — 여기 없는 판단은 하지 않는다.
//
// 무정지 개편분: ① 규칙 9 v2 — 반복 편성 상한이 「평생 N회」가 아니라 **무진전 연속 N회**다
// (진전이 있으면 0 으로 리셋 · 마감 재검수 1회 · 그 외 2회). ② 체인 게이트 — 미머지 체인이
// 길면 신규 착수만 보류한다. ③ /extend 연장분을 상한에 읽기 전용으로 가산한다.
// ②·③ 의 재료 파일은 러너·원격 명령 처리기가 쓰고, 편성기는 읽기만 한다(단일 작성자 원칙).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
// 네임스페이스로 받는다 — 체인 게이트 상수는 러너 규칙이 SoT 이지만, 그 상수가 없는
// 구버전 runner-rules 와 섞여도 편성기가 링크 단계에서 죽지 않아야 한다(무정지 원칙).
import * as RULES from './runner-rules.mjs'
// 원장(Markdown) 해석은 **단일 소스**다 — 2026-09-01 P0-a. 편성기·가드·현황판·브리핑이
// 각자 문장을 해석하다 표기 흔들림(굵게 · 👤 인용 · 부정문)으로 오판이 반복됐다.
// 해석 규칙을 고칠 일이 있으면 story-ledger.mjs 한 곳만 고친다. 종전 소비자 호환을 위해 재수출한다.
import {
  MOCKUP_GATE_DEFAULT, openFindings, isHumanGateLine,
  readStorySignals, parseSprint, epicSection, mockupGateOk, mockupEntries, depSatisfaction, foreignWait, foreignWaitText,
} from './story-ledger.mjs'
import { foreignJudge } from './runtime/review-scope.mjs'
// 계획 DAG·검증기(9점대 하네스 · 2026-09-02): 편성기가 만든 큐도 **자기 검증**을 통과해야 한다.
// LLM 계획(orchestrate.mjs)과 같은 잣대로 본다 — 검증기가 규칙 계획만 봐주면 잣대가 아니다.
import { buildDag, parseDependsOn, shortKey as shortOf, validatePlan } from './plan-dag.mjs'
// 짝짓기 단계에서 확장 충돌 판정(테스트 환경·마이그레이션·계약·공유 설정)을 **미리** 본다 — 검증기가 나중에 걸면
// 걸린 스토리가 이번 라운드에서 통째로 빠진다(2026-09-04 실측: 자율 편성 53건 중 3건이 「배치 병렬 불가」로 탈락).
import { parallelHazardsExtended } from './conflicts.mjs'
// 모델 배정은 홀짝이 아니라 **점수**(난이도·위험도·가용성·최근 실패)로 한다.
import { ASSIGN_HISTORY_FILE, assignBatchModels, parseHistory } from './assign.mjs'
import { claudeCrossPolicy } from './runtime/model-policy.mjs'
export {
  MOCKUP_GATE_DEFAULT, openFindings, isHumanGateLine,
  readStorySignals, parseSprint, epicSection, mockupGateOk,
}

/** 주간 한도가 소진된 모델 — 프로젝트가 `auto.config.json` 의 `exhaustedModels` 로 소유한다.
 *  기본은 빈 목록이다: 남의 프로젝트에 이번 주 우리 사정이 하드코딩되면 안 된다. */
export const MODEL_SUBSTITUTE = 'opus'   // 「모든 모델」 한도를 쓰는 상위 모델
export const MODEL_SUBSTITUTE_2 = 'sonnet' // 1순위가 상대 단계와 겹칠 때의 2순위(교차검증 유지)
export const avoidExhausted = (model, exhausted = []) =>
  typeof model === 'string' && exhausted.includes(model) ? MODEL_SUBSTITUTE : model
/** 배정 **짝**을 소진 회피로 바꾼다 — ⚠️ 단계별로 따로 바꾸면 `dev === review` 가 되어
 *  교차검증(dev ≠ review 항상)이 깨진다. 상대가 이미 1순위를 쓰면 2순위로 내린다. */
export const avoidExhaustedPair = (models, exhausted = []) => {
  if (!models || exhausted.length === 0) return models
  const out = { ...models }
  for (const stage of ['dev', 'review']) {
    if (!exhausted.includes(out[stage])) continue
    const other = stage === 'dev' ? out.review : out.dev
    out[stage] = other === MODEL_SUBSTITUTE ? MODEL_SUBSTITUTE_2 : MODEL_SUBSTITUTE
  }
  return out
}

const { SHARED_BOOKKEEPING } = RULES
/** 미머지 체인 나이 상한(일) — 러너 규칙이 SoT. 여기 값은 구버전 폴백용 사본일 뿐이다. */
const CHAIN_MAX_AGE_DAYS = RULES.CHAIN_MAX_AGE_DAYS ?? 2
/** 체인 게이트 판정은 규칙 함수를 그대로 쓴다(비교식을 편성기에 복제하지 않는다).
 *  구버전 runner-rules 에 함수가 없을 때만 같은 뜻의 폴백을 쓴다 — 링크 단계에서 죽지 않기 위해서다. */
const allowNewUnderChain = RULES.allowNewUnderChain ?? ((ageDays) => (ageDays ?? 0) < CHAIN_MAX_AGE_DAYS)

/** 프로젝트 설정 — 없으면 빈 객체(호출부가 필수값 부재를 판정한다) */
export function loadConfig(root) {
  const p = join(root, 'tools', 'auto', 'auto.config.json')
  try { return existsSync(p) ? readRecord(readFileSync(p, 'utf8')) : {} } catch { return {} }
}

export function todayStr(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

const readIf = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null)
// 부수 상태 파일(상한 연장·체인 정보)은 다른 프로세스가 쓴다 — 반쯤 쓰인 파일 하나가
// 편성기를 통째로 세우면 무정지가 아니다. 깨졌으면 「없음」으로 보고 계속한다.
const readJson = (p) => { try { return readRecord(readIf(p) ?? '{}') } catch { return {} } }

export function plan({ root, stateDir, max, today = todayStr(), config }) {
  const cfg = config ?? loadConfig(root)
  const EPIC_ORDER = cfg.epicOrder
  if (!Array.isArray(EPIC_ORDER) || EPIC_ORDER.length === 0) {
    throw new Error('auto.config.json 의 epicOrder 가 비어 있다 — 편성 불가(프로젝트의 에픽 우선순위는 사람이 정한다)')
  }
  const PARALLEL_ALLOW = cfg.parallelAllow ?? {} // 예: { "<스토리키>": <에픽번호> } — 그 에픽이 진행 중이어도 후보로 두는 예외
  // ── 자율운전(full) — 2026-09-03 👤 「판단을 사람에게 넘기는 기준 전부 삭제 · 시니어 기획자 수준 24시간」 ──
  // guarded(기본 · 종전) 는 아래 규칙 1~10 그대로다. full 은 「되돌릴 수 없는 실행」만 사람 몫으로 남기고
  // 결정·회수 라운드 개방·재투입 금지·무진전·체인·상한·목업 승인을 전부 편성 안에서 푼다(replan/mockup 단계).
  const AUTO = cfg.autonomy?.mode === 'full'
  const autoCfg = { maxReplansPerStory: 2, maxReviewRoundsPerStory: 2, epicScope: 'all', mockups: 'ai-draft', ...(cfg.autonomy ?? {}) }
  const humanGates = [] // { key, type: 'question'|'gate'|'post-hoc', text } — 「내가 할 일 뭐야」 재료
  // 상한은 페이스가 아니라 폭주 방지 백스톱이다 — 몫을 다 했다고 남은 슬롯이 쉬면 안 된다
  // (실사고: 상한 12 시절, 오전에 12건 소진 후 남은 슬롯이 통째로 놀았다). 실질 제동은
  // STOP 차단기·결정 대기 제외·사용량 한도 대기·리뷰 게이트가 맡는다.
  // 👤 2026-10-03 「하루 최대 N건 규정은 없어야 한다 — 사람 몫을 빼고 계획된 일을 프로젝트 끝까지 순차 진행」:
  // 기본 = 무제한(모드 무관). 상한이 꼭 필요한 프로젝트만 dailyCap 에 양수를 적는다(0/없음 = 무제한).
  const capBase = max ?? (Number(cfg.dailyCap) > 0 ? Number(cfg.dailyCap) : Infinity)
  const models = cfg.models ?? null // 예: { dev: 'fable', review: 'opus' } — 없으면 CLI 기본 모델
  // 주간 한도가 소진된 모델 — 배정 단계에서 미리 피한다(엔진 프로브가 헛돌지 않게).
  // 프로젝트 사정이라 config 소유이고 기본은 빈 목록이다.
  const exhausted = Array.isArray(cfg.exhaustedModels) ? cfg.exhaustedModels : []

  // 목업 게이트(규칙 6) 재료 — 경로·문구·규칙 ID 는 전부 config 소유(기본값 병합)
  const gateCfg = { ...MOCKUP_GATE_DEFAULT, ...(cfg.mockupGate ?? {}) }
  const gateNotes = []
  // 선행 표기 단서(라벨만 있고 키 0개 · 「제외」 문맥) — 편성은 그대로 하고 사람이 볼 수 있게 남긴다(2026-12-21)
  const depsFrom = (key, text, opts = {}) => {
    const warnings = []
    const deps = parseDependsOn(text, { ...opts, warnings })
    for (const w of warnings) gateNotes.push(key + ' 선행 표기 확인 — ' + w)
    return deps
  }
  if (!gateCfg.marker) gateNotes.push('목업 게이트 미구성 — cfg.mockupGate.marker 가 비어 규칙 6 을 적용하지 않았다(새 화면 스토리도 통과)')

  const ART = join(root, '_bmad-output', 'implementation-artifacts')
  // ‼️ 2026-10-06 실사고(Inspectir 24-11·24-12·24-13 · 3일 116라운드): 회수 dev 가 exit 8(리뷰 대기 — dev·qa 성공 · 교차 검토만 남음)로
  // 끝났는데 Codex 워커(네트워크 없음)가 스토리 문서의 staging 실측·리뷰 Task 를 체크하지 못해 편성이 매번 「회수(dev)」로 되돌렸다.
  // 문서 체크박스 대신 **엔진 원장(state.json)** 을 본다 — dev·qa 완료 + qa ready + 그 dev 이후 review 없음 = 리뷰 대기 → 마감 재검수.
  // 리뷰가 지적을 남기면 review 기록이 dev 보다 새로워져 종전 규칙(회수)으로 돌아가고, 그 왕복은 리뷰·replan 상한이 끊는다.
  const engineLedger = readJson(join(ART, 'auto-pipeline-logs', 'state.json'))
  const awaitingReview = (key) => {
    const done = engineLedger?.done ?? {}
    const devAt = Date.parse(done[`${key}::dev`] ?? '')
    if (!Number.isFinite(devAt) || !done[`${key}::qa`]) return false
    const q = engineLedger?.quality?.[key]?.result // 엔진 원장 모양: { qaExit, policy: { verdict } } (pipeline state.quality)
    if (q?.qaExit !== 0 || q?.policy?.verdict !== 'ready') return false
    const reviewAt = Date.parse(done[`${key}::review`] ?? '')
    // 열람 근거 미달 등으로 무효(not-run)가 된 리뷰는 리뷰로 세지 않는다 — 다시 마감 재검수(2026-10-06 24-11)
    if (/^not-run/.test(String(engineLedger?.reviews?.[key]?.result?.result ?? ''))) return true
    return !(Number.isFinite(reviewAt) && reviewAt >= devAt)
  }
  // (2026-12-23 BarosOne 21-1) 구현자 기록이 없는 스토리를 검토만으로 편성하면 엔진이 매번 멈춘다(12회 반복) — 엔진과 같은 근거(원장 · 검증 매니페스트 · 실행 일지)로 미리 본다.
  // 원장 파일 자체가 없으면(엔진을 한 번도 안 돌린 저장소) 판단하지 않고 엔진에 맡긴다.
  let runLogText = null
  const hasLedger = existsSync(join(ART, 'auto-pipeline-logs', 'state.json'))
  const noImplementer = (key) => cfg.modelPolicy?.enabled === true && hasLedger && RULES.implementerMissing({
    state: engineLedger, manifest: readJson(join(ART, 'auto-pipeline-logs', `${key}-verification.json`)), story: key,
    runLog: () => (runLogText ??= readIf(join(ART, 'auto-pipeline-logs', 'run-summary.log')) ?? ''),
  })
  const sprintText = readIf(join(ART, 'sprint-status.yaml'))
  // (2026-12-23 BarosOne 22-7) 다른 스토리로 넘긴 high·5범주 지적은 담당이 확인될 때까지 원 스토리에 열린 채 남는다 — 엔진과 같은 판정기로 본다.
  const storyText = new Map()
  const readStoryFor = (key) => {
    if (!storyText.has(key)) storyText.set(key, readIf(join(ART, key + '.md')))
    const text = storyText.get(key)
    return text === null ? null : { key, file: `_bmad-output/implementation-artifacts/${key}.md`, text }
  }
  const foreignWaitFor = (key, text) => foreignWait(text, foreignJudge({ story: key, ownKey: key, ownText: text, sprintText, readStory: readStoryFor }))
  /** 열린 것이 이관 확인 대기뿐이고 담당이 아직 확인되지 않았으면 제외한다(true) — 개발도 재검토도 이것을 못 푼다. 담당이 확인되면 다음 편성이 마감 재검수로 다시 연다. */
  const heldOut = (key, wait) => {
    const stuck = wait?.only ? wait.held.filter((f) => f.verdict.kind !== 'ready') : []
    if (!stuck.length) return false
    const why = '담당을 못 찾아 완료가 막힌 지적 ' + stuck.length + '건(이관 확인 대기): ' + foreignWaitText(stuck) + ' (개발·재검토로 풀리지 않음 — 담당 스토리가 확인되면 자동 편성)'
    exclude(key, why, 1, { waitOn: [...new Set(stuck.flatMap((f) => f.verdict.candidates).map(shortOf))] })
    // 조용히 오래 남지 않게 사람 확인 자리(human-gates.json · 「내가 할 일 뭐야」)에도 올린다 — 푸는 길 = 그 파일을 미완 스토리 하나의 File List 에 적는다.
    humanGates.push({ key, type: 'question', cls: 1, text: why + ' · 푸는 길: 그 파일을 맡을 미완 스토리 하나의 File List 에 적기(없으면 새 스토리 등재)' })
    return true
  }
  const epicsText = readIf(join(root, '_bmad-output', 'planning-artifacts', 'epics.md')) ?? ''
  const inboxText = readIf(join(ART, 'DECISIONS-INBOX.md')) ?? ''
  const verdictsPath = String(gateCfg.verdictsPath ?? MOCKUP_GATE_DEFAULT.verdictsPath).split(/[/\\]+/).filter(Boolean)
  const verdicts = gateCfg.marker ? readRecord(readIf(join(root, ...verdictsPath)) ?? '{}') : {}
  if (!sprintText) throw new Error('sprint-status.yaml 을 읽지 못했다 — 편성 불가(빈 큐를 정상인 척 내보내지 않는다)')

  // 일일 상한 원장 — 상태 파일은 저장소 밖(워크트리 reset 에 안 쓸린다)
  const statePath = join(stateDir, 'auto-plan-state.json')
  const state = readRecord(readIf(statePath) ?? '{}')
  state.days ??= {}
  state.replans ??= {} // full: 스토리별 replan 회차(진전이 나면 0 으로 본다)
  // day.progressed[] 는 러너가 쓴다(그 라운드 커밋이 실제로 만진 스토리 키) — 규칙 9 v2 의 재료.
  // 편성기는 읽기만 한다(단일 작성자 원칙).
  const day = (state.days[today] ??= { planned: [], stops: 0, consumed: {} })
  // 상한 연장 보너스(/extend) — 원격 명령 처리기가 상태 폴더에 당일 파일로 남긴 값을
  // **읽기 전용**으로 가산한다. 원장(auto-plan-state.json)을 두 프로세스가 같이 쓰지 않기
  // 위해서다. 당일 한정 — 자정이 지나면 파일이 바뀌어 기본 상한으로 돌아간다.
  const capBonus = Math.max(0, Number(readJson(join(stateDir, `cap-extend-${today}.json`)).extra ?? 0) || 0)
  const cap = capBase + capBonus
  // 규칙 7 개정(2026-09-01 운영 체계 정비 P0-b): 상한 단위 = **하루 고유 스토리 수**.
  // 종전에는 편성 이벤트를 세서 같은 스토리의 dev↔review 재편성이 상한을 거듭 소모했다 —
  // 실측: 편성 30 = 고유 12 · 편성 50 = 고유 29. 「30 소진」이 「30개 스토리」가 아니었고,
  // 낮에 상한이 차서 밤 슬롯이 빈손으로 돌았다. 이제 이미 오늘 편성된 스토리의 재편성은
  // 무과금이고 새 스토리만 슬롯을 쓴다. day.planned 배열 자체는 그대로 쌓는다
  // (규칙 9 무진전 스트릭이 편성 횟수를 재료로 쓰기 때문이다).
  const plannedSet = new Set(day.planned)
  const uniqueUsed = plannedSet.size
  const remaining = Math.max(0, cap - uniqueUsed)
  // 체인 게이트 — 사람 검토 없는 축조에 상한을 둔다. 러너가 라운드마다 남기는 chain-info 를 읽어
  // 미머지 체인이 CHAIN_MAX_AGE_DAYS 일 이상이면 **신규 착수만** 보류한다(회수·마감 재검수는 계속 —
  // 이미 시작된 일의 마무리는 검토 축적이 아니다). 사람이 머지하면 러너가 나이를 0 으로 되돌린다.
  const chainAgeDays = Math.max(0, Number(readJson(join(stateDir, 'chain-info.json')).ageDays ?? 0) || 0)
  const chainBlocksNew = AUTO ? false : !allowNewUnderChain(chainAgeDays) // full: 체인은 알림만(머지는 사람 몫)

  const STAGE_A_OPT = cfg.stageADoneSatisfiesDeps === true // 선택 기능(👤 2026-12-23 BarosBid · 기본 꺼짐) — 아래 depSatisfaction
  const allRows = parseSprint(sprintText, { stageADone: STAGE_A_OPT })
  const rows = allRows.filter((r) => r.status !== 'done')
  // full: 에픽 순서는 우선순위일 뿐 — 적힌 에픽 뒤에 나머지 에픽을 번호순으로 잇는다(epicScope 'listed' 면 종전처럼 자른다).
  const allEpics = [...new Set(allRows.map((r) => r.epic))].sort((a, b) => a - b)
  // epicScope 'listed-next'(2026-12-15): 적힌 에픽만 보다가, 그 에픽에 사람 몫(①이 사람 몫에 막힌 것 포함)만 남으면 다음 에픽으로 넘어간다.
  const LISTED = autoCfg.epicScope === 'listed' || autoCfg.epicScope === 'listed-next'
  let EPIC_ORDER_EFF = AUTO && !LISTED ? [...EPIC_ORDER, ...allEpics.filter((e) => !EPIC_ORDER.includes(e))] : EPIC_ORDER
  // full: 선행이 review(코드 실재)면 후속을 허용한다 — done 만 기다리면 3주 표류(2-1) 뒤의 후속이 영영 막힌다.
  // 선택 기능(👤 2026-12-23 BarosBid · 기본 꺼짐): `stageADoneSatisfiesDeps: true` 면 in-progress·review + `⏸단계A완료(날짜)` 표식 선행도 충족.
  //   검증기에도 같은 목록(stageADoneKeys)을 넘긴다 — 후보 선정과 계획 검증이 한 잣대(story-ledger.depSatisfaction).
  const depSat = depSatisfaction(allRows, { auto: AUTO, stageADone: STAGE_A_OPT })
  const depSatisfiedKeys = depSat.base
  const stageADoneKeys = depSat.stageA.map((s) => s.key)
  // 스토리 md 의 선행 표기(「선행: 2.1」 · 「depends-on: 11-3」) — DAG 간선 재료.
  // 줄머리 라벨만 인정한다(본문에 스친 「선행」을 의존으로 읽으면 멀쩡한 스토리가 통째로 빠진다).
  const depsOf = new Map()
  const excluded = []
  // cls = 0건 이유 분류(2026-12-15): 1 = ① 선행 대기 · 2 = ② 단계 B 사람 몫 · 3 = ③ 사람 몫 · 'scope' = 에픽 범위 밖 · 'other' = 상한·계획 검증 등
  //       (cls 를 안 적은 제외는 사람 판단·결정 대기 계열이라 ③ 으로 센다)
  const exclude = (key, why, cls, extra) => excluded.push({ key, why, ...(cls ? { cls } : {}), ...(extra ?? {}) })
  // 규칙 9 v2: 상한 대상이 「편성 횟수」가 아니라 **「무진전 편성의 연속 횟수」**다.
  // 「평생 N회」는 24h 무정지에서 폭주 상한이 아니라 그 스토리의 사형 선고였다 — 정상적으로
  // 전진하는 스토리(신규→회수→마감 재검수)도 몇 라운드면 소진돼 무인 done 경로가 봉쇄됐다.
  // 여기서는 날짜 오름차순으로 원장을 훑어 — 그날 편성됐는데 진전이 없으면 스트릭 +편성수,
  // 진전이 있으면 0 리셋. 무진전 반복(같은 날 같은 스토리를 계속 다시 집는 폭주)은 종전과
  // 똑같이 잡힌다 — 폭주 백스톱은 무손실이다.
  const unproductiveStreak = (key) => {
    let streak = 0
    for (const d of Object.keys(state.days).sort()) {
      const rec = state.days[d]
      // 판정 순서 주의(2026-09-02 실사고 — 재편성 승인이 무효였다): progressed 를
      // plannedN 조기 continue **앞에서** 본다. 종전 순서는 「그날 편성되지 않은 날」을
      // 통째로 건너뛰어, 편성 밖에서 들어온 진전 기재(사람이 규칙 9 의 「반복 편성은 사람
      // 판단」을 집행하려고 넣는 승인 · 다른 세션이 스토리 md 를 만진 라운드)가 스트릭을
      // 영원히 리셋하지 못했다. 누적 갈래(편성됐고 진전 0)는 그대로 — 폭주 백스톱 무손실.
      if ((rec.progressed ?? []).includes(key)) { streak = 0; continue }
      streak += (rec.planned ?? []).filter((k) => k === key).length
    }
    return streak
  }
  // 무진전 연속 상한 — 마감 재검수는 1회(통과/불통과가 한 번에 갈린다), 그 외는 2회.
  const streakLimit = (kind) => (kind === 'closeout' ? 1 : 2)
  const streakSpent = (key, kind) => unproductiveStreak(key) >= streakLimit(kind)
  const STREAK_WHY = (kind) =>
    '무진전 편성 ' + streakLimit(kind) + '회 연속 소진 — 반복 편성은 사람 판단(규칙 9 v2 · 진전 시 자동 리셋)'
  const CHAIN_WHY = () =>
    '무머지 체인 ' + chainAgeDays + '일 — 신규 착수 보류(사람 머지 후 재개 · 회수·재검수는 계속)'

  // ── 자율운전(full) 판정 ──
  // 사람 몫으로 남는 것은 ① 스토리가 스스로 남긴 「사람 질문 대기」 표식(BLOCKED-ON-HUMAN) ② 사람 게이트 Task 만 남은 스토리
  // ③ 자율 한계(무진전 + replan 소진) ④ epics 이연 확정 ⑤ 선행 미완(후속을 미루고 선행을 먼저) 뿐이다.
  // 결정·회수 라운드 개방·재투입 금지·무진전은 전부 replan(시니어 재계획) 단계가 흡수한다.
  const stageBKeys = new Set(allRows.filter((r) => r.gates?.stageB?.length).map((r) => r.key))
  const gateOut = (key, type, why, cls) => {
    const c = cls ?? (type === 'gate' && stageBKeys.has(key) ? 2 : 3) // ② 표식 스토리에 사람 게이트만 남음 = 단계 B 대기
    exclude(key, why, c); humanGates.push({ key, type, cls: c, text: why }); return null
  }
  const replansOf = (key) => (unproductiveStreak(key) === 0 ? 0 : Number(state.replans[key] ?? 0))
  const mockupPlan = (section, key) => {
    if (autoCfg.mockups === 'approved-only') { const g = mockupGateOk(section, key, verdicts, gateCfg); return g.ok ? { stage: false } : { block: g.why + '(규칙 6)' } }
    const m = mockupEntries(section, key, verdicts, gateCfg)
    if (!m.applies) return { stage: false }
    if (m.entries.length === 0) return { stage: true, note: 'AI 목업 초안 생성(목업 부재)' }
    const names = (list) => list.map((e) => e.file.split('/').pop()).join(', ')
    const rejected = m.entries.filter((e) => e.verdict === 'rejected')
    if (rejected.length && !m.entries.some((e) => e.verdict === 'approved')) return { stage: true, note: '목업 재작성(rejected: ' + names(rejected) + ')' }
    const pending = m.entries.filter((e) => e.verdict === 'pending')
    if (pending.length) humanGates.push({ key, type: 'post-hoc', text: '목업 사후 확인: ' + names(pending) })
    return { stage: false }
  }
  const judgeAuto = (r, section, text) => {
    const streak = unproductiveStreak(r.key)
    const overLimit = () => streak >= 2 && replansOf(r.key) >= autoCfg.maxReplansPerStory
    const limitWhy = () => '자율 한계 — 사람 질문 필요(무진전 ' + streak + '회 · replan ' + replansOf(r.key) + '회)'
    if (text === null) {
      // (2026-12-20 BarosBid) 스토리 md 가 없는 신규는 epics 「선행」 줄이 유일한 근거 — 검증기(미해결 선행·배치 순서)로 넘긴다.
      // 상태표에 없는 번호는 넣지 않는다(지운 스토리·오기가 영구 봉쇄가 되지 않게).
      depsOf.set(r.key, depsFrom(r.key, section, { epics: true }).filter((k) => knownShort.has(k)))
      const mp = mockupPlan(section, r.key)
      if (mp.block) return exclude(r.key, mp.block), null
      if (overLimit()) return gateOut(r.key, 'question', limitWhy())
      const stages = mp.stage ? ['create', 'mockup', 'dev', 'review'] : ['create', 'dev', 'review']
      return { ...r, kind: 'new', files: [], stages, force: false, notes: [mp.note].filter(Boolean) }
    }
    const wait = foreignWaitFor(r.key, text)
    const s = wait ? wait.signals : readStorySignals(text) // 이관 대기 줄은 이 스토리가 회수할 일감이 아니다 — 나머지로 판정한다
    depsOf.set(r.key, depsFrom(r.key, text))
    if (s.blockedOnHuman) return gateOut(r.key, 'question', '사람 질문 대기: ' + s.blockedOnHuman)
    if (heldOut(r.key, wait)) return null
    if (s.unfinishedTasks === 0 && s.humanGateTasks > 0 && s.openPatches === 0 && r.status !== 'review') {
      return gateOut(r.key, 'gate', '사람 게이트만 남음: ' + String(s.humanGateLines[0] ?? '').slice(0, 120))
    }
    const recovery = r.status === 'review' || r.status === 'in-progress'
    const notes = []
    let kind, stages
    if (((r.status === 'review' && s.unfinishedTasks === 0) || (recovery && (awaitingReview(r.key) || wait?.only))) && s.openPatches === 0 && !s.openDecision) {
      kind = 'closeout'; stages = ['review']
      if (wait) notes.push('이관 담당 확인 — 접수 확인 뒤 닫고 재검수')
    }
    else {
      kind = recovery ? 'recovery' : 'new'
      stages = kind === 'recovery' ? ['dev'] : ['create', 'dev', 'review']
      const why = []
      if (s.openDecision) why.push('AI 결정 ' + s.openDecisions + '건 채택')
      if (s.unfinishedTasks === 0 && s.openPatches > 0) why.push('회수 라운드 개방(열린 Patch ' + s.openPatches + ')')
      else if (s.unfinishedTasks === 0 && recovery) why.push('남은 일 재계획(미완 Task 0)')
      if (s.banPresent && s.unfinishedTasks === 0) why.push('재투입 금지 표기는 조언으로만 봄') // 미완 기계 Task 가 있으면 답은 replan 이 아니라 dev 다(리뷰 #1 · 무한 replan 방지)
      if (why.length) { stages = ['replan', ...stages]; notes.push(...why) }
    }
    let replanHint = null
    // 리뷰 비용 상한(👤 2026-09-07 「2 예」 · 같은 날 「리뷰 횟수 최적화」로 **모든 리뷰어** 계수): 마지막 replan 뒤 리뷰가 상한(기본 2)에 닿았으면 다음 리뷰 전에 replan 이
    // 먼저 원인을 바꾼다 — 같은 코드에 세 번째 리뷰(회당 25~30만 토큰)를 붓지 않는다. 마감 재검수는 replan→dev→review 로 바꿔
    // replan 이 연 Task 를 dev 가 실제로 반영한 뒤에만 리뷰한다. replan 은 표식(### Replan/회수 라운드)을 남겨 카운터를 다시 연다.
    const reviewCap = Number(autoCfg.maxReviewRoundsPerStory)
    const reviews = Number(s.reviewsSinceReplan ?? s.codexReviewsSinceReplan ?? 0) // 모든 리뷰어(bmad-code-review 포함) — Codex 만 세면 발동하지 않는다(09-07 실측 11건 0/0)
    // 총량 상한(Sol-high 16차 H2): replan 은 표식으로 since-카운터를 되돌리므로 총량이 「리뷰 상한 × (replan 상한 + 1)」(기본 2×3 = 6 —
    // dev-status 리뷰 반복 게이트 6 과 같은 잣대)에 닿으면 그 스토리만 「자율 한계」로 사람 질문에 올린다. 사람이 풀 때는 스토리 파일
    // 0열에 `REVIEW-CAP-RESET: <날짜> — <사유>` 한 줄을 적는다(그 뒤부터 다시 센다).
    const reviewGate = reviewCap > 0 ? reviewCap * (Number(autoCfg.maxReplansPerStory) + 1) : 0
    const reviewsTotal = Number(s.reviewsTotal ?? s.codexReviewsTotal ?? 0)
    if (reviewGate > 0 && stages.includes('review') && reviewsTotal >= reviewGate) {
      return gateOut(r.key, 'question', '자율 한계 — 리뷰 ' + reviewsTotal + '회(모든 리뷰어 · 총량 상한 ' + reviewGate + ' = 리뷰 ' + reviewCap + '회 × replan ' + (Number(autoCfg.maxReplansPerStory) + 1) + '회) · 원인이 코드 밖일 수 있다 — 사람 판단 후 스토리 파일에 `REVIEW-CAP-RESET: <날짜> — <사유>` 줄로 해제')
    }
    if (reviewCap > 0 && stages.includes('review') && !stages.includes('replan') && reviews >= reviewCap) {
      stages = ['replan', ...(kind === 'closeout' ? ['dev', 'review'] : stages)]
      replanHint = '리뷰 ' + reviews + '회 소진(상한 ' + reviewCap + ') — 다음 리뷰 전에 접근을 바꿔라(남은 findings 의 원인 재진단 · 과제 재작성/분할 · 다른 구현 경로)'
      notes.push('리뷰 ' + reviews + '회 → replan 선행(상한 ' + reviewCap + ')')
    }
    const mp = kind === 'closeout' ? { stage: false } : mockupPlan(section, r.key) // 마감 재검수엔 목업 초안을 붙이지 않는다
    if (mp.block) return exclude(r.key, mp.block), null
    if (mp.stage) { stages = ['mockup', ...stages]; notes.push(mp.note) }
    if (streak >= 2) {
      if (overLimit()) return gateOut(r.key, 'question', limitWhy())
      // replan 회차(state.replans)는 **러너가 실제로 replan 배치를 돌린 라운드**에만 올린다(리뷰 #2 —
      // 편성 시점에 깎으면 한 번도 안 돌고 「자율 한계」로 빠진다). 편성기는 읽기만 한다.
      if (!stages.includes('replan')) stages = ['replan', ...stages]
      replanHint = [replanHint, '무진전 편성 ' + streak + '회 — 접근을 바꿔라(과제 재작성·분할·다른 구현 경로)'].filter(Boolean).join(' · ')
      notes.push('무진전 ' + streak + '회 → replan ' + (replansOf(r.key) + 1) + '/' + autoCfg.maxReplansPerStory)
    }
    // 마감 재검수의 「무진전 → replan 선행」은 [replan, review] 그대로 둔다 — dev 를 강제로 끼우면 replan 이 바꿀 것이 없는
    // 스토리에서 dev 가 NO-OP(exit 4)로 서고 차단기가 센다(2026-09-26 13:0x 1-44 실사고). T6 「구현자 기록 없음」 STOP 은
    // 파이프라인이 막는다: replan/mockup 의 invalidate 가 이번 실행에 dev 가 없으면 dev 완료·workers 기록을 남긴다(2026-09-26 1-43 실사고).
    // (2026-12-23) 단 구현자 기록이 어디에도 없으면 검토만으로는 끝날 수 없다 — 추측해 채우지 않고, 이미 있는 단계(replan 이 재확인 Task 를 열고 dev 가 수행)로
    // 구현 기록을 새로 만든 뒤 검토한다. replan 이 Task 를 열어 주므로 위의 「바꿀 것 없는 dev」 NO-OP 이 아니다.
    if (stages.includes('review') && !stages.includes('dev') && noImplementer(r.key)) {
      stages = ['replan', 'dev', 'review']
      replanHint = [replanHint, '구현자 기록이 없어 독립 검토를 증명할 수 없다 — 기존 구현을 합격 조건(AC)마다 코드·시험과 대조하고 빠진 것·틀린 것을 고치는 `- [ ]` Task 를 열어라(이미 맞는 AC 도 대조·시험 실행 Task 는 남긴다)'].filter(Boolean).join(' · ')
      notes.push('구현자 기록 없음 → replan→dev 로 기록을 다시 만든 뒤 검토')
    }
    // 어떤 갈래로든 replan 이 앞섰는데 회차가 상한이면 replan 을 떼고 dev 만 돌린다(리뷰 #1-2 · replan 무한 반복 방지)
    if (stages[0] === 'replan' && streak >= 2 && replansOf(r.key) >= autoCfg.maxReplansPerStory) return gateOut(r.key, 'question', limitWhy())
    return { ...r, kind, files: s.files, stages, force: kind !== 'new', notes, ...(replanHint ? { replanHint } : {}) }
  }

  // 사람 게이트 3분류(2026-12-15): ③ 제외 + human-gates · ① 선행이 끝날 때까지만 제외(사람 불필요) · ② 단계 A 만 편성 + 단계 B human-gates
  const satisfiedShort = new Set(depSatisfiedKeys.map(shortOf))
  const stageAShort = new Set(stageADoneKeys.map(shortOf))
  const stageAUsed = new Map() // 선행 짧은키 → 단계 A 표식으로만 풀린 뒤 스토리 키들(편성 기록 재료 · 최종 계획에 남은 것만 적는다)
  const depMet = (k, succ) => {
    if (satisfiedShort.has(k)) return true
    if (!stageAShort.has(k)) return false
    if (!stageAUsed.has(k)) stageAUsed.set(k, new Set())
    stageAUsed.get(k).add(succ)
    return true
  }
  const knownShort = new Set(allRows.map((r) => shortOf(r.key)))
  const judge = (r) => {
    const g = r.gates
    if (r.optOut && !g?.human?.length) return gateOut(r.key, 'gate', 'sprint-status ⏸ 러너 편성 제외 주석 — 대화형 창 전담', 3)
    if (g?.human?.length) return gateOut(r.key, 'gate', '③ 사람 몫 — ' + g.human.join(' · ') + ' (표식은 지휘 창만 푼다)', 3)
    const waitOn = (g?.deps ?? []).filter((k) => !depMet(k, r.key))
    if (waitOn.length) return exclude(r.key, '① 선행 대기: ' + waitOn.join('·') + ' (사람 불필요 — 선행이 끝나면 자동 편성)', 1, { waitOn }), null
    const got = judgeCore(r)
    if (!got || !g?.stageB?.length) return got
    humanGates.push({ key: r.key, type: 'gate', cls: 2, text: '② 단계 B 사람 몫: ' + g.stageB.join(' · ') })
    return { ...got, notes: [...(got.notes ?? []), '② 단계 A 만 — 단계 B(' + g.stageB.join(' · ') + ')는 사람 몫'] }
  }
  const judgeCore = (r) => {
    // (2026-12-17 BarosOne 22.7~22.9) 「기다림 = 20.2 done(⏸ 같은 파일)」은 이연이 아니라 선행 대기다 — 선행이 끝나면 편성한다.
    const fileWait = /기다림\s*=\s*([^\n(]*?)\s*done\s*\(\s*⏸\s*같은 파일\s*\)/g
    const waitKeys = [...epicSection(epicsText, r.key).matchAll(fileWait)].flatMap((m) => m[1].match(/\d+\.\d+/g) ?? []).map((k) => k.replace('.', '-'))
    const section = epicSection(epicsText, r.key).replace(fileWait, '')
    if (/⏸|이연 확정/.test(section)) return exclude(r.key, 'epics 이연 확정 문언(⏸) — 편성 제외(규칙 1)'), null
    const fileWaitOn = waitKeys.filter((k) => !depMet(k, r.key))
    if (fileWaitOn.length) return exclude(r.key, '① 선행 대기(같은 파일): ' + fileWaitOn.join('·') + ' (사람 불필요 — 선행이 끝나면 자동 편성)', 1, { waitOn: fileWaitOn }), null
    const text = readIf(join(ART, r.key + '.md'))
    if (AUTO) return judgeAuto(r, section, text)
    if (text === null) {
      const gate = mockupGateOk(section, r.key, verdicts, gateCfg)
      if (!gate.ok) return exclude(r.key, gate.why + '(규칙 6)'), null
      // 스토리 파일이 아직 없는 신규 갈래도 같은 검사를 지난다 — 사람 게이트에 막힌 신규가
      // 매 라운드 재편성 + 전 단계 skip 커밋으로 도는 폭주가 정확히 이 갈래였다.
      if (streakSpent(r.key, 'new')) return exclude(r.key, STREAK_WHY('new')), null
      if (chainBlocksNew) return exclude(r.key, CHAIN_WHY()), null
      return { ...r, kind: 'new', files: [], stages: ['create', 'dev', 'review'], force: false }
    }
    const wait = foreignWaitFor(r.key, text)
    const s = wait ? wait.signals : readStorySignals(text)
    depsOf.set(r.key, depsFrom(r.key, text))
    if (heldOut(r.key, wait)) return null
    // 선택 기능을 켜면 guarded 도 full 처럼 「사람 질문 대기」 표식 스토리 자신은 편성하지 않는다 — 단계 B 대기 선행이 표식으로 뒤 스토리를 풀어 주면서
    // 자기는 마감 재검수로 다시 도는 일을 막는다(sol 6.2 H · 꺼지면 종전 그대로).
    if (STAGE_A_OPT && r.stageADone && (r.status === 'in-progress' || r.status === 'review') && s.blockedOnHuman) return gateOut(r.key, 'question', '사람 질문 대기: ' + s.blockedOnHuman) // 표식 붙은 스토리만(표식 없는 스토리는 종전 그대로)
    if (s.openDecision) {
      const short = r.key.split('-').slice(0, 2).join('.')
      const inInbox = inboxText.includes(short) || inboxText.includes(r.key)
      return exclude(r.key, '열린 [Review][Decision] — 결정 대기(규칙 2)' + (inInbox ? '' : ' · ⚠️ 인박스 미등재 의심(단일 창구 위반)')), null
    }
    if (s.banPresent && s.unfinishedTasks === 0) {
      return exclude(r.key, '재투입 금지 지시 실재 · 해제 라운드 소진(미완 Task 0 — 규칙 3)'), null
    }
    const recovery = r.status === 'review' || r.status === 'in-progress'
    // ── kind 를 먼저 정하고, 그 다음에 상한을 검사한다 ──
    // 순서가 중요하다: 상한 검사가 앞서면 규칙 9 가 마감 재검수를 선점해, 정상 파이프라인
    // (신규→회수→마감 재검수)의 무인 done 경로가 영구 봉쇄된다. 상한은 kind 별로 다르다.
    let kind
    if (recovery && s.openPatches === 0 && awaitingReview(r.key)) {
      kind = 'closeout' // 엔진 원장상 리뷰 대기 — 문서의 미체크 Task 와 무관(2026-10-06 무한 회수 사고)
    } else if (recovery && s.unfinishedTasks === 0 && s.openPatches === 0) {
      // 규칙 10: review 상태 + 고칠 것 0 = **마감 재검수 후보** — 재검수 1회가 통과하면 done,
      // 새 findings 가 나오면 회수 재고가 된다. 종전에는 제외만 해서 미마무리가 영구 적체됐다.
      // in-progress 인데 0/0 인 기형 상태만 종전대로 제외(사람 확인 대상).
      if (r.status !== 'review' && !wait) return exclude(r.key, '회수분 0 — force 재실행은 헛돈다(규칙 8)'), null
      kind = 'closeout'
    } else if (recovery && s.unfinishedTasks === 0 && s.openPatches > 0) {
      return exclude(r.key, '열린 Patch ' + s.openPatches + '건인데 미완 Task 0 — dev 재투입 전제 미충족(규칙 4 · 라운드 절은 사람이 연다)'), null
    } else {
      kind = recovery ? 'recovery' : 'new'
    }
    // 규칙 9 v2: 상한 = **무진전 연속 편성**(마감 재검수 1회 · 그 외 2회). 진전이 있으면
    // 스트릭이 0 으로 돌아 파이프라인이 계속 흐른다.
    if (streakSpent(r.key, kind)) return exclude(r.key, STREAK_WHY(kind)), null
    // 체인 게이트: 미머지 체인이 길면 신규 착수만 보류한다(회수·마감 재검수는 계속).
    if (kind === 'new' && chainBlocksNew) return exclude(r.key, CHAIN_WHY()), null
    if (kind === 'closeout' && noImplementer(r.key)) return exclude(r.key, '구현자 기록 없음 — 독립 검토를 증명할 수 없어 이 스토리만 보류(추측해 채우지 않는다 · 기록이 생기면 자동 편성)'), null
    if (kind === 'closeout') return { ...r, kind, files: s.files, stages: ['review'], force: true }
    return { ...r, kind, files: s.files, stages: kind === 'recovery' ? ['dev'] : ['create', 'dev', 'review'], force: kind === 'recovery' }
  }

  // 규칙 1: 순서상 첫 「후보 보유」 에픽까지만 편성한다. 전부 막힌 에픽은 다음 에픽에 길을 내준다.
  const candidates = []
  let currentEpic = null
  if (AUTO) {
    // full: 에픽 순서는 우선순위일 뿐 댐이 아니다 — 유효 순서의 모든 에픽을 훑어 후보를 전부 모은다(진행 에픽 개념 없음).
    const scan = (epic) => { for (const r of rows.filter((x) => x.epic === epic)) { const got = judge(r); if (got) candidates.push(got) } }
    for (const epic of EPIC_ORDER_EFF) scan(epic)
    if (autoCfg.epicScope === 'listed-next') {
      const rest = allEpics.filter((e) => !EPIC_ORDER_EFF.includes(e) && rows.some((r) => r.epic === e))
      while (candidates.length === 0 && rest.length && onlyHumanLeft()) {
        const e = rest.shift()
        EPIC_ORDER_EFF = [...EPIC_ORDER_EFF, e]
        gateNotes.push('에픽 ' + e + ' 로 넘어감 — 앞 에픽은 사람 몫만 남음(epicScope listed-next)')
        scan(e)
      }
    }
  } else {
    for (const epic of EPIC_ORDER) {
      const epicRows = rows.filter((r) => r.epic === epic)
      const got = epicRows.map(judge).filter(Boolean)
      if (got.length > 0) { currentEpic = epic; candidates.push(...got); break }
    }
  }
  if (!AUTO && currentEpic !== null) {
    for (const epic of EPIC_ORDER.slice(EPIC_ORDER.indexOf(currentEpic) + 1)) {
      for (const r of rows.filter((x) => x.epic === epic)) {
        const shortKey = r.key.split('-').slice(0, 2).join('-')
        if (PARALLEL_ALLOW[shortKey] === currentEpic) {
          const got = judge(r)
          if (got) candidates.push(got) // 명시 병행 허용분은 뒤 에픽이어도 후보(규칙 1 단서)
          continue
        }
        // 규칙 1 개정: 에픽 순서는 **우선순위이지 댐이 아니다** — 뒤 에픽의 회수·마감 재검수(이미
        // 시작된 스토리의 마무리)는 앞 에픽에 후보가 남아 있어도 통과한다(실교착: 앞 에픽의 사람-대기
        // 잔존이 뒤 에픽 회수까지 막았다). **신규 착수만** 에픽 도달을 기다린다(선행 스키마 스토리보다
        // 후속 스토리가 먼저 도는 순서 사고 방지). 후보가 에픽 순서로 쌓이므로 상한은 뒤 에픽부터 잘린다.
        const got = judge(r)
        if (!got) continue // 제외 사유는 judge 가 이미 남겼다
        if (got.kind === 'new') { exclude(r.key, '에픽 순서 대기 — 신규 착수는 에픽 도달 후(규칙 1 개정 · 회수·마감 재검수는 통과)'); continue }
        candidates.push(got)
      }
    }
  }

  for (const r of rows) if (!EPIC_ORDER_EFF.includes(r.epic)) exclude(r.key, '에픽 ' + r.epic + ' 은 목표 범위 밖(규칙 1 — epicOrder)', 'scope')

  // 규칙 7: 하루 상한
  const capText = Number.isFinite(cap) ? cap + (capBonus > 0 ? '(기본 ' + capBase + ' + 연장 ' + capBonus + ')' : '') : '제한 없음'
  // 규칙 7(P0-b): 재편성(오늘 이미 편성된 스토리)은 **무과금**이라 잘라내지 않는다 —
  // slice 로 앞에서 N개만 취하면 dev↔review 왕복이 상한을 거듭 먹어 새 스토리가 밀린다.
  const capped = []
  let newUnique = 0
  for (const c of candidates) {
    const isReplan = plannedSet.has(c.key)
    if (isReplan || newUnique < remaining) {
      capped.push(c)
      if (!isReplan) newUnique++
    } else {
      exclude(c.key, '하루 상한 ' + capText + ' 도달(오늘 고유 스토리 ' + uniqueUsed + ' — 규칙 7 · 재편성은 무과금 · /extend 로 연장 가능)', 'other')
    }
  }

  // 중요도 모델 배정 + 교차검증(dev ≠ review): cfg.models 가 평면({dev,review})이면 전 종류 공통(종전 호환),
  // { new, recovery, closeout } 형태면 종류별 지정. 없으면 내장 기본 —
  //   신규 dev=최상위/review=차상위 · 회수 dev=차상위/review=최상위(상위 교차) · 마감 재검수 review=차상위.
  // 한도는 엔진 품질 사다리(자동 강등 · dev 모델 회피)가 흡수한다.
  // Codex 교차 리뷰(2026-09-02 다중 프로바이더): providers.codex.enabled + roles 에 review + kind 가 reviewKinds 에 있으면
  // review 스펙을 "codex" 로 둔다(구현 Claude → 리뷰 Codex = 다른 벤더의 눈). recovery 는 review 단계가 없어 대상이 아니다.
  // 가용성(미설치·미인증·한도)은 엔진이 실행 시점에 판정해 claude 로 폴백한다 — 편성기는 의도만 적는다.
  const codexCfg = cfg.providers?.codex ?? null
  const codexReviewFor = (kind) => Boolean(codexCfg?.enabled) &&
    (Array.isArray(codexCfg.roles) ? codexCfg.roles : ['review']).includes('review') &&
    (Array.isArray(codexCfg.reviewKinds) ? codexCfg.reviewKinds : ['new', 'closeout']).includes(kind) &&
    kind !== 'recovery'
  // 👤 2026-11-18 claudeCross(Claude 구현 → 지정 Claude 모델 검토): 켜져 있으면 **내장 기본 짝**만 그 짝으로 바꾼다
  // (구현 = dev 목록 첫 모델 · 검토 = review 모델). cfg.models 로 직접 적은 짝과 codex 검토 지정은 종전대로 그것이 이긴다.
  const cc = claudeCrossPolicy(cfg.modelPolicy?.claudeCross)
  const modelsFor = (kind) => {
    let base =
      models && (models.new || models.recovery || models.closeout) ? (models[kind] ?? null)
        : models ? models
          : cc.enabled ? (kind === 'closeout' ? { review: cc.review } : { dev: cc.dev[0], review: cc.review })
          : kind === 'closeout' ? { review: 'opus' }
            : kind === 'recovery' ? { dev: 'opus', review: 'fable' }
              : { dev: 'fable', review: 'opus' }
    if (codexReviewFor(kind)) base = { ...(base ?? {}), review: 'codex' }
    // 소진 회피는 **짝 단위**로 한다 — 단계별로 따로 바꾸면 dev === review 가 되어 교차검증이 깨진다.
    // exhaustedModels 에 "codex" 를 적으면 종전 짝 회피가 그대로 codex 를 claude 대체로 돌린다.
    return base ? avoidExhaustedPair(base, exhausted) : null
  }
  // 배정기(assign.mjs) — 난이도·위험도·프로바이더 가용성·최근 실패 기록으로 짝을 조정한다.
  // 설정(providers)·기록이 없으면 **modelsFor 결과를 그대로** 돌려준다(종전 큐와 바이트 동일).
  const assignHistory = parseHistory(readJson(join(stateDir, ASSIGN_HISTORY_FILE)))
  const modelsForBatch = (kind, group) => {
    const base = modelsFor(kind)
    if (!base) return null
    const res = assignBatchModels({
      base,
      stories: group.map((c) => ({ key: c.key, kind, files: c.files ?? [] })),
      providers: cfg.providers ?? {},
      history: assignHistory,
      config: { split: Boolean(cfg.providers?.codex?.split), codexDev: cfg.modelPolicy?.codexDev ?? null }, // 👤 2026-09-26 (나) sol 구현 허용 정책
    })
    const assigned = res ? { ...res } : res
    if (AUTO && assigned) {
      // 재계획·목업 단계 모델 — 지휘/판정은 최상위(fable) · 소진 시 opus(교차검증 짝과 무관한 단독 단계)
      const top = exhausted.includes('fable') ? 'opus' : 'fable'
      const st = group[0]?.stages ?? []
      if (st.includes('replan') && !assigned.replan) assigned.replan = top
      if (st.includes('mockup') && !assigned.mockup) assigned.mockup = top
    }
    return assigned
  }

  // 규칙 5: 회수끼리 File List 서로소면 2개까지 한 배치 · 신규는 단독 배치
  const batches = []
  const pool = [...capped]
  while (pool.length) {
    const head = pool.shift()
    const batch = [head]
    // 규칙 5 확장: 같은 에픽 · 같은 종류 · File List 서로소(공유 장부 제외)면 2개까지 한 배치.
    // 신규도 지시서에 File List 가 채워져 있으면 짝이 된다(빈 목록 = 파일을 모르는 스펙 → 단독).
    const realFiles = (c) => (c.files ?? []).filter((f) => !SHARED_BOOKKEEPING.includes(f))
    const headFiles = realFiles(head)
    // 짝 크기 = cfg.workers.batchSize(기본 2 = 종전과 동일 · 절대 상한 6) — 러너의 워커 풀 폭과 함께 올려야 의미가 있다.
    const batchSize = Math.max(1, Math.min(6, Number(cfg.workers?.batchSize) || 2))
    // 마감 재검수(closeout · review 만)는 코드를 쓰지 않는다 — File List 겹침과 무관하게 같은 에픽끼리 짝을 짓는다
    // (러너가 review 전용 배치를 워크트리 병렬로 돌리고 장부는 union 으로 합친다 · 👤 2026-09-04 「리뷰 병렬 만들어」).
    const reviewOnly = head.kind === 'closeout' && !(head.stages ?? []).includes('dev')
    if (headFiles.length > 0 || reviewOnly) {
      while (batch.length < batchSize) {
        const used = batch.flatMap(realFiles)
        const mateIdx = pool.findIndex((c) => {
          const mateFiles = realFiles(c)
          // 2026-10-29(👤 「병렬 2폭인데 배치가 1건씩 — 계획기 묶음 수리」): **같은 에픽** 조건을 뺐다 — 마감 재검수·회수가 에픽마다 하나씩이면
          // 전부 단독 배치가 되어 parallel 이 켜져도 순차로 돌았다(11:27 실측 · review 1건 · review 1건). 병렬 안전은 에픽이 아니라
          // 같은 종류·같은 단계 서명 + File List 서로소 + 확장 충돌 판정(아래)이 지킨다. 에픽 순서 규칙(규칙 1)은 신규 착수에만 걸리고 후보 단계에서 이미 적용됐다.
          const sameShape = c.kind === head.kind &&
            (c.stages ?? []).join() === (head.stages ?? []).join() && (c.replanHint ?? '') === (head.replanHint ?? '') // 단계 서명이 같은 것끼리만(replan 유무)
          if (reviewOnly) return sameShape
          return sameShape && mateFiles.length > 0 &&
            mateFiles.every((f) => !used.includes(f)) &&
            parallelHazardsExtended([...batch.map((b) => b.files ?? []), c.files ?? []]).parallelOk // 검증기와 같은 잣대로 짝을 고른다
        })
        if (mateIdx < 0) break
        batch.push(pool.splice(mateIdx, 1)[0])
      }
    }
    batches.push(batch)
  }
  // ── 자기 검증(9점대 하네스 · 2026-09-02) ──
  // 규칙 10종은 「후보 하나하나가 편성 가능한가」만 본다. 만들어진 **큐 전체**가 모순인지
  // (선행 미해소 · 배치 안 충돌 · 중복 · 모델 스펙 형식 · 상한 초과)는 아무도 안 봤다.
  // 검증기는 LLM 계획(orchestrate)과 **같은 함수**다 — 규칙 계획만 봐주면 잣대가 아니다.
  // 실패해도 throw 하지 않는다(밤이 서면 안 된다): 걸린 스토리만 빼고 사유를 큐에 남긴다.
  // 걸린 스토리를 뺀 뒤 남은 계획으로 **다시** 검증한다 — 앞 배치 선행이 빠지면 뒤 배치 후속은 첫 검증 때
  // 「같은 계획에서 먼저 돈다」 경고만 받아 선행 없이 남았다(2026-12-21 BarosBid 4-4 ③). 매 판 1건 이상 빠져야 다시 돈다.
  // 이번 검증에서 뺀 키는 선행 충족으로 치지 않는다 — full 모드는 review 도 충족이라 빠진 review 선행의 후속이 남았다(sol 6.2 지적).
  const droppedKeys = new Set()
  const check = () => validatePlan(
    { batches: batches.map((b) => ({ stories: b.map((c) => c.key), stages: b[0].stages, ...(modelsForBatch(b[0].kind, b) ? { models: modelsForBatch(b[0].kind, b) } : {}) })) },
    buildDag({
      stories: batches.flat().map((c) => ({ key: c.key, epic: c.epic, kind: c.kind, files: c.files ?? [], deps: depsOf.get(c.key) ?? [] })),
      epicOrder: EPIC_ORDER_EFF,
      satisfiedDeps: [...stageAShort], // 선택 기능이 꺼지면 빈 목록 = 종전 그대로
    }),
    {
      knownKeys: allRows.map((r) => r.key),
      doneKeys: depSatisfiedKeys.filter((k) => !droppedKeys.has(k)),
      stageADoneKeys, // 표식은 원장 근거라 이번 검증에서 뺀 키여도 그대로(상태표 ⏸선행·같은 파일 대기 경로와 같은 잣대)
      epicOrder: EPIC_ORDER_EFF,
      currentEpic,
      parallelAllow: PARALLEL_ALLOW,
      cap: { limit: cap, plannedToday: day.planned },
      batchMax: Math.max(1, Math.min(6, Number(cfg.workers?.batchSize) || 2)),
    },
  )
  // validation: ok = 첫 검증 결과(false = 검증으로 뺀 스토리가 있다) · errors = 모든 회차의 제외 사유 · warnings = **최종 계획** 기준
  const validation = check()
  for (let round = validation; !round.ok;) {
    const bad = new Map()
    for (const e of round.errors) if (e.key && !bad.has(e.key)) bad.set(e.key, e.msg)
    let dropped = 0
    for (let i = batches.length - 1; i >= 0; i--) {
      const keep = batches[i].filter((c) => !bad.has(c.key))
      if (keep.length === batches[i].length) continue
      for (const c of batches[i]) if (bad.has(c.key)) { exclude(c.key, '계획 검증 실패 — ' + bad.get(c.key), 'other'); droppedKeys.add(c.key); dropped++ }
      if (keep.length > 0) batches[i] = keep
      else batches.splice(i, 1)
    }
    if (dropped === 0) break
    round = check()
    validation.errors.push(...round.errors.filter((e) => !validation.errors.some((v) => v.code === e.code && v.key === e.key)))
    validation.warnings = round.warnings
  }
  // 편성 기록 — 최종 계획에 남은 뒤 스토리가 실제로 단계 A 표식으로 푼 선행만, 선행당 한 줄
  const finalKeys = new Set(batches.flat().map((c) => c.key))
  for (const w of validation.warnings) {
    if (w.code !== 'dep-stage-a' || !w.dep) continue
    const k = shortOf(w.dep)
    if (!stageAUsed.has(k)) stageAUsed.set(k, new Set())
    stageAUsed.get(k).add(w.key)
  }
  const stageAInfo = depSat.stageA.map((s) => ({ ...s, usedBy: [...(stageAUsed.get(shortOf(s.key)) ?? [])].filter((k) => finalKeys.has(k)).sort() }))
  for (const s of stageAInfo) {
    if (s.usedBy.length) gateNotes.push('선행 ' + shortOf(s.key) + ' 는 단계A 완료 표식(' + s.date + ') — 선택 기능으로 충족 처리(stageADoneSatisfiesDeps · 뒤 스토리 ' + s.usedBy.map(shortOf).join('·') + ')')
  }

  const KIND_LABEL = { recovery: (c) => '회수(' + c.status + ')', closeout: () => '마감 재검수(review→done 후보 · 규칙 10)', new: () => '신규(backlog)' }
  const picked = batches.flat().map((c) => ({
    key: c.key,
    why: (KIND_LABEL[c.kind] ?? KIND_LABEL.new)(c) + ((c.notes ?? []).length ? ' · ' + c.notes.join(' · ') : '') + (AUTO ? ' · ' + (c.stages ?? []).join('→') : ''),
  }))

  // 무정지 원칙(2026-12-15): 편성 0건인데 done 아닌 스토리가 남으면 0건 이유를 ①②③ 별 건수로 남긴다 —
  // 「사람 대기 정지」는 사람 몫(③ · ② 단계 B · 사람 몫에 막힌 ①)만 남았을 때뿐이다.
  const zero = picked.length === 0 && rows.length > 0 ? zeroReason() : null

  const queue = {
    planned: 'auto',
    updated: today + (AUTO ? ' 자율 편성(full · plan-queue · 상한 ' : ' 자동 편성(plan-queue · 상한 ') + (Number.isFinite(capBase) ? capBase : '없음') + (capBonus > 0 ? '+' + capBonus : '') +
      ' · 오늘 기편성 ' + day.planned.length + (chainAgeDays > 0 ? ' · 체인 ' + chainAgeDays + '일' : '') + ')',
    // parallel ≥ 2 = 병렬 점화 — File List 서로소 2스토리 dev 배치(규칙 5 짝)만 러너가
    // 워크트리 분리 병렬로 돌린다. 조건 미달 배치는 러너가 순차 폴백(runner-rules.parallelPlan).
    // push 는 **기본 끔** — 프로젝트 설정 `push: true`(사람이 원격 push 를 승인한 표시)일 때만 켠다. 값이 없거나 오타면 push 하지 않는다
    // (Sol-high 10차: 옵트아웃이면 설정 누락이 곧 무승인 push 다). commit 은 그대로 로컬 auto/* 에 남는다.
    defaults: { waitAuthMin: 480, stageTimeoutMin: 150, commit: true, push: cfg.push === true, parallel: cfg.parallel ?? 2 },
    batches: batches.map((b, i) => ({
      label: 'AUTO-' + (i + 1) + ': ' + b.map((c) => c.key.split('-').slice(0, 2).join('-')).join(' · ') + ' (' + (b[0].kind === 'recovery' ? '회수' : b[0].kind === 'closeout' ? '마감 재검수' : '신규') + ')',
      enabled: true,
      stories: b.map((c) => c.key),
      stages: b[0].stages,
      force: b[0].force,
      ...(b[0].replanHint ? { replanHint: b[0].replanHint } : {}),
      ...(modelsForBatch(b[0].kind, b) ? { models: modelsForBatch(b[0].kind, b) } : {}),
    })),
    // 자기 검증 결과 — ok=false 여도 큐는 나간다(걸린 스토리는 위에서 이미 뺐다).
    // 러너·브리핑이 「왜 빠졌나」를 근거로 읽는다.
    validation,
    // cap = 실효 상한(기본 + /extend 연장) · capBonus = 연장분 · chainAgeDays = 미머지 체인 나이
    // notes = 스토리별이 아닌 편성 전체의 단서(예: 목업 게이트 미구성)
    _편성: { date: today, mode: AUTO ? 'full' : 'guarded', picked, excluded, humanGates, ...(zero ? { zero } : {}), notes: gateNotes, ...(STAGE_A_OPT ? { stageADone: stageAInfo } : {}), cap: Number.isFinite(cap) ? cap : null, capBonus, chainAgeDays, alreadyPlannedToday: day.planned.length },
  }
  return { queue, state, statePath, day }

  // ── 0건 이유 도우미(function 선언 = 위에서 먼저 불러도 된다) ──
  function blockedByHuman(e, seen = new Set()) {
    if (!e || seen.has(e.key)) return false
    seen.add(e.key)
    if (e.cls === 'scope' || e.cls === 'other') return false
    if (e.cls !== 1) return true
    const fullOf = new Map(allRows.map((r) => [shortOf(r.key), r.key]))
    return (e.waitOn ?? []).every((k) => blockedByHuman(excluded.find((x) => x.key === fullOf.get(k)), seen))
  }
  function onlyHumanLeft() {
    return excluded.every((e) => e.cls !== 'other' && e.cls !== 'scope' && (e.cls !== 1 || blockedByHuman(e)))
  }
  function zeroReason() {
    const n = { dep: 0, depHuman: 0, stageB: 0, human: 0, scope: 0, other: 0 }
    for (const e of excluded) {
      if (e.cls === 1) blockedByHuman(e) ? n.depHuman++ : n.dep++
      else if (e.cls === 2) n.stageB++
      else if (e.cls === 'scope') n.scope++
      else if (e.cls === 'other') n.other++
      else n.human++
    }
    const humanStop = n.dep === 0 && n.other === 0
    const line = '편성 0건 이유 — ①선행 ' + (n.dep + n.depHuman) + (n.depHuman ? '(사람 몫에 막힘 ' + n.depHuman + ')' : '') + ' · ②단계B ' + n.stageB + ' · ③사람 ' + n.human +
      (n.scope ? ' · 에픽 범위 밖 ' + n.scope : '') + (n.other ? ' · 그 밖(상한·계획 검증) ' + n.other : '') +
      (humanStop ? ' → 사람 대기 정지' + (n.scope ? '(범위 밖 에픽은 epicScope 로 연다)' : '') : ' → 사람 불필요 일이 남음 — 위 사유 확인')
    return { ...n, humanStop, line }
  }
}

// ── CLI ──
const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
  const argv = process.argv.slice(2)
  const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d }
  const cfg = loadConfig(process.cwd())
  const projectName = cfg.project || basename(process.cwd())
  // 상태 폴더 = 환경변수 → cfg.stateDir → 기본(~/.claude-auto/<project>) 3단계.
  // 러너·원격 명령 처리기와 **같은 식**이어야 한다 — 한 곳만 cfg.stateDir 을 빠뜨리면
  // 원장·체인 정보·상한 연장 파일이 서로 다른 폴더에 흩어져 편성이 조용히 어긋난다.
  // `--state` 는 그 위의 명시 지정(러너가 자기 STATE_DIR 을 넘길 때 쓴다).
  const stateDir = resolve(opt('state', process.env.AUTO_BATCH_STATE_DIR || cfg.stateDir || join(homedir(), '.claude-auto', projectName)))
  mkdirSync(stateDir, { recursive: true })
  const out = opt('out', '')
  const dry = argv.includes('--dry')
  const maxOpt = opt('max', '')
  const { queue, state, statePath, day } = plan({ root: process.cwd(), stateDir, max: maxOpt ? Number(maxOpt) : undefined, config: cfg })
  const info = queue._편성
  console.log('# 편성 ' + info.date + (info.mode === 'full' ? ' [자율운전 full]' : '') + ' — 고름 ' + info.picked.length + ' · 뺌 ' + info.excluded.length + ' · 배치 ' + queue.batches.length +
    ' · 상한 ' + (info.cap ?? '없음') + (info.capBonus > 0 ? '(연장 +' + info.capBonus + ')' : '') +
    (info.chainAgeDays > 0 ? ' · 체인 ' + info.chainAgeDays + '일' : ''))
  for (const n of info.notes ?? []) console.log('  ! ' + n)
  for (const p of queue._편성.picked) console.log('  V ' + p.key + ' — ' + p.why)
  for (const e of queue._편성.excluded) console.log('  X ' + e.key + ' — ' + e.why)
  for (const g of info.humanGates ?? []) console.log('  ? ' + g.key + ' [' + g.type + '] ' + g.text)
  if (info.zero) console.log('  0 ' + info.zero.line)
  if (!dry && out) {
    writeFileSync(resolve(out), JSON.stringify(queue, null, 2) + '\n', 'utf8')
    if (!argv.includes('--no-ledger')) {
      day.planned.push(...queue._편성.picked.map((p) => p.key))
      writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', 'utf8')
    }
    console.log('→ 큐: ' + resolve(out) + ' · 오늘 누계 ' + day.planned.length)
  }
}
