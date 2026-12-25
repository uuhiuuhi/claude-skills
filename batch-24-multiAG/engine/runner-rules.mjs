// 러너 순수 규칙 — 판정부만 분리(테스트 가능). 원 출처: 2026-08 야간 운영 실사고·개선 원탁 실측.
//
// 왜 별도 파일인가: run-night.mjs 는 import 하는 순간 본문이 실행되는 스크립트라 테스트가
// 물 수 없다. 판정 규칙만 여기로 빼서 vitest 가 실물을 검증한다.

/** 슬롯 모드 한도 대기(분) — lock 을 쥔 장시간 대기가 밤 전체를 인질로 잡는다.
 *  슬롯은 짧게 기다렸다 exit 5 로 빠지고, 이어하기(state.json)는 다음 슬롯/라운드 몫이다. */
export const SLOT_WAIT_AUTH_MIN = 30

export function waitAuthMin(autoPlan, batchVal, defaultVal) {
  if (autoPlan) return SLOT_WAIT_AUTH_MIN
  return batchVal ?? defaultVal ?? 480
}

/** 엔진 종료 코드 8 = 「리뷰 대기」(👤 2026-09-07 · 동결 예외) — 회수(dev 전용) 배치가 qa GREEN 인데 이 배치엔 review 단계가 없어
 *  완주 게이트 T6(교차 검토)만 못 채운 상태. 고장이 아니라 다음 편성(마감 재검수)의 몫이다. 09-07 낮 실사고: 3-8 2회 + 2-26 2회 =
 *  창 누적 4회 차단(11:0x~12:15 공회전). 차단기·알림에서 제외하고 다음 배치를 계속 돈다(잔여물 보존 커밋은 그대로). */
export const REVIEW_PENDING_EXIT = 8
export const isReviewPendingExit = (code) => Number(code) === REVIEW_PENDING_EXIT
/** 종료 코드 합산 — 진짜 실패가 리뷰 대기(8)를 덮고, 8 은 성공(0)을 덮는다 · 되돌림 실패(7)가 최상위 · 같은 등급은 앞 값 유지.
 *  종전 `worst ||= code` 는 8 이 먼저 오면 뒤의 실패 1 을 가렸다(Codex 리뷰 P1). */
export function worseExit(a, b) {
  const rank = (c) => { const n = Number(c ?? 0); return n === 0 ? 0 : isReviewPendingExit(n) ? 1 : n === 7 ? 3 : 2 }
  return rank(b) > rank(a) ? Number(b) : Number(a ?? 0)
}

/** 연속 중단 차단기 갱신 — 한도(exit 5)는 고장이 아니라 날씨다 · 리뷰 대기(exit 8)도 고장이 아니다.
 *  5 를 stops 에 세면 한도 두 번에 밤 전체가 「고장」으로 분류된다. */
export function nextStops(prevStops, worstCode) {
  if (worstCode == null) return 0
  if (worstCode === 5 || isReviewPendingExit(worstCode)) return prevStops
  return prevStops + 1
}

/** 실작업 판정 — 라운드가 만든 새 커밋들의 변경 파일 목록(커밋당 배열)을 받아, 로그 폴더
 *  **밖** 파일이 하나라도 있으면 true. 새 커밋 0건이거나 전부 자기 로그면 false.
 *  (경계 상수 LOG_PREFIX 는 이 파일 아래쪽에서 선언한다 — 호출 시점엔 이미 초기화돼 있다.)
 *
 *  왜(실사고): 사람 게이트에 막혀 상태가 안 바뀌는 스토리를 연속 루프가 밤새 십수 회 재편성했다 —
 *  엔진은 전 단계를 state.json skip 으로 건너뛰고 **자기 로그 2파일만 커밋**한 뒤 exit 0 을 냈고,
 *  러너는 그걸 「완주」로 세어 다음 라운드를 열었다. 커밋 오염 + 알림 폭주가 반복된다.
 *  편성기의 비수렴 상한이 1차 방어선이고, 이건 러너 쪽 심층 방어다. */
export function roundDidRealWork(commitFileLists) {
  for (const files of commitFileLists ?? []) {
    for (const f of files ?? []) {
      const p = String(f).trim().replace(/\\/g, '/')
      if (!p) continue
      if (!p.startsWith(LOG_PREFIX)) return true
    }
  }
  return false
}

/** 연속 실행 루프 계속 판정 — 루프는 슬롯의 연장이지 새 스케줄러가 아니다.
 *  날짜가 바뀌면(자정) 루프를 끝내고 다음 슬롯의 새 프로세스에 넘긴다 — 자정 롤오버
 *  중복 실행 사고(2026-08-27 실사례)의 재발 방지 로직을 재사용하기 위해서다.
 *
 *  공회전 가드: `roundDidRealWork` 가 true 가 **아니면**(false·미전달 포함) 종료한다. 모르는 채로
 *  계속 도는 쪽이 손해가 크다 — 헛돌면 커밋 오염·알림 폭주가 밤새 쌓이지만, 잘못 멈춰도
 *  다음 정시 슬롯이 새 프로세스로 이어받는다. */
/** 스토리 단위 STOP(exit 1) 뒤에도 같은 프로세스가 이어서 편성하는 연속 횟수 상한. 상한에 닿으면 끝내고 다음 정시 슬롯에 넘긴다(자연 감속). */
export const SOFT_STOP_CONTINUE_MAX = 2
/** exit 1 = 스토리 단위 STOP(qa RED · 완주 게이트 · 리뷰 높음 지적) — 원인이 그 스토리 안에 있고 잔여물은 보존됐다. 다음 편성이 회수(replan→dev)·재검수를 연다. */
export const isStoryLevelStop = (code) => Number(code) === 1
export function shouldContinueLoop({ autoPlan, dryRun, worstCode, ranCount, startDate, nowDate, roundDidRealWork: didRealWork, softStopStreak = 0 }) {
  if (!autoPlan || dryRun) return false
  // STOP 은 원인 확인이 먼저 — 헛도는 재시도 금지. 예외(2026-10-11 · 리뷰→회수→재검수가 라운드마다 30분씩 쉬던 실측):
  // 스토리 단위 STOP(exit 1)은 실작업 커밋이 있었고 연속 상한 안일 때만 이어서 편성한다. 그 밖의 코드(3·4·5·6·7…)는 그대로 종료.
  if (worstCode != null) {
    const streak = Number.isFinite(Number(softStopStreak)) ? Number(softStopStreak) : SOFT_STOP_CONTINUE_MAX
    if (!(isStoryLevelStop(worstCode) && didRealWork === true && streak < SOFT_STOP_CONTINUE_MAX)) return false
  }
  if (ranCount === 0) return false // 편성 0 = 오늘 몫 소진
  if (didRealWork !== true) return false // 공회전 = 종결
  return startDate === nowDate
}

/** 알림 채널 선택 — 텔레그램(비공개)이 구성돼 있으면 정본, 없으면 공개 ntfy 폴백,
 *  둘 다 없으면 무음. 공개 ntfy 주제는 주제 이름만 알면 누구나 읽는다. */
export function notifyChannel({ telegramReady, ntfyReady }) {
  if (telegramReady) return 'telegram'
  if (ntfyReady) return 'ntfy'
  return 'silent'
}

/** 가드 정지 시 하루 상한 원장 환불 — 실사고(2026-08-27): 편성기가 picked 전체를 원장에
 *  선기록한 뒤 라운드가 STOP 으로 조기 종료되면, 미실행분이 기록만 남아 같은 날 이후
 *  슬롯의 remaining 이 0 이 된다(밤 전체 공전). 환불 대상은 **실행을 시작도 못 한 배치의
 *  스토리만** — 멈춘 배치는 일부 실행됐으므로 비수렴 상한(규칙 9) 집계에 남긴다.
 *  키당 1회만 제거(앞 라운드의 정당한 기록 보존). 원본 배열 불변. */
export function refundUnrun(planned, refundKeys) {
  const next = [...planned]
  for (const key of refundKeys) {
    const i = next.indexOf(key)
    if (i >= 0) next.splice(i, 1)
  }
  return next
}

/** 차단기 창(window) 식별 — 낮 사고가 밤 편성을 죽이지 않게 stops 를 달력 날짜가 아니라
 *  「낮 창 / 밤 창」 단위로 센다(실사고: 낮 가드 정지 1회 + 밤 실패 1회가 달력일 합산 2회로
 *  읽혀 밤 전체가 중단됐다). 낮 창 = 06:00~17:59(`<날짜>-day`), 밤 창 = 18:00~다음날
 *  05:59(시작 날짜 앵커 `<날짜>-night`). 상한 2회는 창 안에서 유지된다. */
export function stopWindowId(d) {
  const p = (n) => String(n).padStart(2, '0')
  const ymd = (x) => `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`
  const h = d.getHours()
  if (h >= 6 && h < 18) return `${ymd(d)}-day`
  const anchor = h >= 18 ? d : new Date(d.getTime() - 24 * 60 * 60 * 1000)
  return `${ymd(anchor)}-night`
}

/** 병렬 실행 판정 — dev 단계 전용 · 스토리 2개+ · 큐가 parallel 을 켠 배치만.
 *  상한 3 하드캡(동시 세션은 사용량 한도를 배로 태운다 — 기본 권장 2).
 *  그 외 전부 1(= 현행 순차 경로 그대로). */
export const PARALLEL_MAX = 3
export function parallelPlan({ storyCount, stages, parallel }) {
  if (!Number.isInteger(parallel) || parallel < 2) return 1
  // dev 전용뿐 아니라 dev+review(신규 스토리) 배치도 병렬 대상 — 각 워크트리 안에서
  // dev→qa→review 까지 돌고 커밋 1개로 landing 한다. create 는 스토리 파일 실재 시 skip 되고
  // File List 실측 대조(호출부)가 그 실재를 전제한다.
  // review 전용 배치(마감 재검수 · 👤 2026-09-04 「리뷰 병렬 만들어」)도 병렬 — 리뷰는 코드를 안 쓰고
  // 스토리 md + 공유 장부만 쓰므로 File List 겹침이 무의미하고(호출부가 검사를 건너뛴다), 장부는
  // landing 의 union 해소가 합친다. create·mockup 만 있는 배치는 종전대로 순차.
  if (!Array.isArray(stages) || !(stages.includes('dev') || stages.includes('review'))) return 1
  // replan(시니어 재계획 · 스토리 md 만 씀)은 워크트리 안에서 함께 돌아도 된다. mockup 은 공유 장부
  // (tools/dev-status/mockup-verdicts.json)를 쓰므로 순차(landing 충돌 방지).
  if (stages.some((s) => !['create', 'dev', 'review', 'replan'].includes(s))) return 1
  if (!Number.isInteger(storyCount) || storyCount < 2) return 1
  return Math.min(parallel, PARALLEL_MAX, storyCount)
}

/** 엔진·러너가 자기 부기를 남기는 폴더 — 여기 안의 변경만으로는 「일했다」고 하지 않는다.
 *  (실작업 판정·진전 판정·landing 자동 해소가 모두 이 경계 하나를 공유한다.) */
export const LOG_PREFIX = '_bmad-output/implementation-artifacts/auto-pipeline-logs/'

/** 로그 폴더 안에서 **git 을 거쳐 다른 트리로 건너가야 하는 장부**만 새 파일로 추적한다(2026-10-28 · 러너 .git 10GB 실사고 — 루트 .log
 *  12,986개 7.4GB 가 스토리 커밋에 실렸다: 커밋 화이트리스트가 `_bmad-output` 전체를 담고 DENY_LOG_RE 가 이 폴더만 예외로 둔 탓).
 *  나머지 산출 로그(<story>-dev.log·-review.log·-quality.json·qa 덤프·워커 스크래치·하위 폴더)는 **새 파일이면** 어떤 무인 커밋에도 싣지
 *  않는다 — 이미 추적 중인 파일의 변경은 종전대로 실린다(추적 해제는 체인 커밋 하나가 수 GB 삭제 diff 가 되므로 하지 않는다).
 *  장부 = <story>-verification*.json(병렬 landing 이 cherry-pick 뒤 배치 트리에서 읽는다 · run-night) · batch-*-manifest.json ·
 *  metrics-*.json(현황판 batch-sources) · state.json(완료·구현자 기록 — 워크트리가 HEAD 에서 이어받는다) · 라운드 파일(run-summary.log ·
 *  exit-info.json · night-last-run.md · integration-gate.log · landing-quality.json — 매 라운드 덮어쓰는 한 벌이라 쌓이지 않는다). */
export const LOG_LEDGER_KEEP_RE = /^(state\.json|exit-info\.json|run-summary\.log|night-last-run\.md|integration-gate\.log|landing-quality\.json|[^/]+-verification(\.rollback-[^/]+)?\.json|batch-[^/]+-manifest\.json|metrics-[^/]+\.json)$/
/** 로그 폴더의 산출 로그(장부가 아닌 것)인가 — 하위 폴더까지 본다. 로그 폴더 밖이면 false. */
export function isLogArtifactPath(p) {
  const u = String(p ?? '').replaceAll('\\', '/')
  if (!u.includes('auto-pipeline-logs/')) return false
  return !LOG_LEDGER_KEEP_RE.test(u.slice(u.lastIndexOf('/') + 1))
}
/** 로그 폴더의 배치 매니페스트(`batch-*-manifest.json`)인가 — 장부라 보존 커밋에는 싣지만, 이름이 배치마다 새것이라
 *  **미추적**으로 남은 것은 남의 미완 작업이 아니다(2026-11-15 실사고: 슬롯이 보존 커밋 전에 죽어 남은 매니페스트가 새로고침을 막았다). */
export function isBatchManifestPath(p) {
  return /(^|\/)auto-pipeline-logs\/batch-[^/]+-manifest\.json$/.test(String(p ?? '').replaceAll('\\', '/'))
}

/** 공유 장부 파일 — 거의 모든 dev 가 함께 고치는 문서. File List 겹침 판정에서 제외한다
 *  (landing 의 cherry-pick 3-way 가 줄 단위로 합치고, 충돌 나면 그 스토리만 landing 실패 폴백). */
export const SHARED_BOOKKEEPING = Object.freeze([
  '_bmad-output/implementation-artifacts/sprint-status.yaml',
  '_bmad-output/implementation-artifacts/deferred-work.md',
  '_bmad-output/implementation-artifacts/DECISIONS-INBOX.md',
])

/** 스토리 md 의 File List 절 파싱 — `## File List`/`### File List` 아래 불릿의 경로(백틱 우선).
 *  절이 없으면 null(호출부는 순차 폴백 — 모르는 채 병렬로 돌리지 않는다). */
export function parseFileList(md) {
  const text = String(md ?? '')
  const at = text.search(/^#{2,3} File List\s*$/m)
  if (at < 0) return null
  const files = []
  for (const line of text.slice(at).split('\n').slice(1)) {
    if (/^#{1,6} /.test(line)) break
    const b = /^\s*[-*]\s+(.+)$/.exec(line)
    if (!b) continue
    const code = /`([^`]+)`/.exec(b[1])
    const raw = (code ? code[1] : b[1].split(/[\s(]/)[0]).trim().replace(/\\/g, '/')
    if (raw) files.push(raw)
  }
  return files
}

/** 병렬 landing 충돌 자동 해소 판정 — 실사고: 병렬 첫 신규 짝의 landing 전건 실패 원인이 File List 코드가 아니라 **엔진이 스토리 커밋에 싣는 자기 로그**(run-summary.log append ·
 *  state.json)와 공유 장부 append 행(DECISIONS-INBOX)이었다. 그 클래스만 자동 해소를 허용한다 —
 *  로그·장부 = union(양쪽 순서대로 보존 · append 전용이라 안전) · 엔진 state.json = ours(런타임 부기 ·
 *  완료 스토리는 커밋으로 남아 유실 0). 목록에 그 외 파일이 하나라도 있으면 null(= 종전 보존 폴백 —
 *  코드 충돌을 자동으로 뭉개지 않는다). */
export function landingResolution(files) {
  const out = {}
  for (const f of files ?? []) {
    const p = String(f).trim().replace(/\\/g, '/')
    if (!p) continue
    if (p.startsWith(LOG_PREFIX)) {
      out[p] = p === `${LOG_PREFIX}state.json` ? 'state' : p.endsWith('.json') ? 'ours' : 'union' // state = 스토리 키 단위(mergeStateJson)
    } else if (p === SPRINT_STATUS_PATH) {
      out[p] = 'sprint' // 키(스토리) 단위 병합 — union 은 이웃 줄 충돌에서 같은 키를 두 번 남겼다(2026-09-25 d389a72f8)
    } else if (SHARED_BOOKKEEPING.includes(p)) {
      out[p] = 'union'
    } else {
      return null
    }
  }
  return Object.keys(out).length > 0 ? out : null
}

export const SPRINT_STATUS_PATH = '_bmad-output/implementation-artifacts/sprint-status.yaml'

/** sprint-status.yaml 충돌 해소 — **키(스토리) 단위**. 병렬 워커 둘이 이웃 줄(자기 스토리 키)을 각각 고치면 cherry-pick 이
 *  두 줄을 한 hunk 로 묶어 충돌내고, union 은 양쪽을 다 남겨 같은 키가 두 번 생겼다(2026-09-25 d389a72f8 실사고 · 현황판 오판).
 *  hunk 마다: ours 줄은 그대로 두되 preferKeys(착지하는 스토리) 의 키만 theirs 값으로 바꾸고, theirs 에만 있는 키는 뒤에 더한다.
 *  같은 키가 양쪽에 있고 prefer 가 아니면 ours 가 이긴다(착지 스토리는 자기 키만 바꾸는 것이 규약). 키가 아닌 줄은 union.
 *  마커가 남으면(비정형) null — 호출부는 보존 폴백. preferKeys 는 `2-1` 꼴 짧은 키도 받는다(`2-1-제목…` 에 매칭 · `2-10` 과 구분). */
export function resolveSprintStatusConflict(text, { preferKeys = [], pick = null } = {}) {
  // 키 = 들여쓰기 유무와 무관(최상위 last_updated 도 키) · 콜론 앞 공백은 같은 키(`2-1-a : x` ≡ `2-1-a: x` · Astra 10-29 #7)
  const keyOf = (line) => /^\s*([^\s#:][^:#]*?)\s*:/.exec(line.replace(/\r$/, ''))?.[1] ?? null
  const prefer = (k) => (preferKeys ?? []).some((p) => k === p || k.startsWith(`${p}-`))
  const lines = String(text ?? '').split('\n')
  const out = []
  const hunkKeys = new Set() // 충돌 구간이 낸 키 — 결과 전체에서 두 번 나오면 병합 실패(보존 폴백)
  let i = 0
  while (i < lines.length) {
    if (!/^<{7}(\s|$)/.test(lines[i].replace(/\r$/, ''))) { out.push(lines[i]); i++; continue }
    i++
    const ours = [], theirs = []
    let side = ours, inBase = false, closed = false
    for (; i < lines.length; i++) {
      const b = lines[i].replace(/\r$/, '')
      if (/^\|{7}(\s|$)/.test(b)) { inBase = true; continue }
      if (/^={7}$/.test(b)) { inBase = false; side = theirs; continue }
      if (/^>{7}(\s|$)/.test(b)) { closed = true; i++; break }
      if (inBase) continue
      side.push(lines[i])
    }
    if (!closed || side !== theirs) return null // 끝 마커 없음 · ======= 없음 = 비정형 → 보존 폴백
    const tMap = new Map()
    for (const t of theirs) { const k = keyOf(t); if (k && !tMap.has(k)) tMap.set(k, t) }
    const seen = new Set()
    for (const o of ours) {
      const k = keyOf(o)
      if (!k) { out.push(o); continue }
      if (seen.has(k)) continue // 같은 쪽 안의 중복(비정상)도 하나로
      seen.add(k); hunkKeys.add(k)
      out.push(tMap.has(k) && (prefer(k) || (typeof pick === 'function' && pick(k, o, tMap.get(k)) === 'theirs')) ? tMap.get(k) : o)
    }
    for (const t of theirs) {
      const k = keyOf(t)
      if (k) { if (!seen.has(k)) { seen.add(k); hunkKeys.add(k); out.push(t) } } else if (!ours.includes(t)) out.push(t)
    }
  }
  const s = out.join('\n')
  if (/^(?:<{7}(\s|$)|>{7}(\s|$)|\|{7}(\s|$)|={7}\r?$)/m.test(s)) return null
  // 충돌 구간이 낸 키가 파일 어디든 두 번이면 실패 — 병합이 중복 키를 만들거나 남기지 않았음을 보장한다
  const count = new Map()
  for (const l of out) { const k = keyOf(l); if (k && hunkKeys.has(k)) count.set(k, (count.get(k) ?? 0) + 1) }
  for (const n of count.values()) if (n > 1) return null
  return s
}

/** 엔진 state.json 충돌 병합 — **스토리 키 단위**(Astra 10-29 #2). 종전 'ours' 는 둘째 워커의 done·workers·quality·reviews 기록을 버려
 *  다음 마감 재검수가 구현자 근거(T6)를 못 찾았다. ours 를 바탕으로, preferKeys(착지 스토리)에 속한 항목만 theirs 값으로 바꾼다 —
 *  섹션(done/workers/…)의 항목 키는 `<스토리>` 또는 `<스토리>::<단계>` 꼴(엔진 key()) · 긴 슬러그는 `<스토리>-…`. 섹션이 객체가 아니면 ours 유지.
 *  입력은 JSON 문자열(git 의 :2:/:3: 단계 전문) · 어느 쪽이든 깨진 JSON 이면 null(보존 폴백). */
export function mergeStateJson(oursText, theirsText, { preferKeys = [] } = {}) {
  let ours, theirs
  try { ours = JSON.parse(String(oursText ?? '')); theirs = JSON.parse(String(theirsText ?? '')) } catch { return null }
  if (!ours || typeof ours !== 'object' || Array.isArray(ours) || !theirs || typeof theirs !== 'object' || Array.isArray(theirs)) return null
  const mine = (k) => (preferKeys ?? []).some((p) => k === p || k.startsWith(`${p}::`) || k.startsWith(`${p}-`))
  const out = { ...ours }
  // 못 돈 시험 목록(unstarted)은 그 스토리 자신의 작업 폴더 값만 정본이다 — 남의 옛 사본이 이미 통과해 지운 목록을 되살리지 않게 착지 스토리 것만 본다(2026-12-23)
  // 아직 통과 못 한 범위(unverified) · 다음 검토가 꼭 볼 파일(rereview)도 같다(2026-12-25). 엔진은 지운 뒤에도 빈 칸({})을 남긴다 —
  // theirs 에 칸이 아예 없으면 그 칸을 모르는 옛 판일 수 있어 ours 기록을 지우지 않는다.
  for (const s of ['unstarted', 'unverified', 'rereview']) if (theirs[s]) theirs[s] = Object.fromEntries(Object.entries(theirs[s]).filter(([k]) => mine(k)))
  for (const [section, tv] of Object.entries(theirs)) {
    const ov = out[section]
    if (!tv || typeof tv !== 'object' || Array.isArray(tv)) { if (!(section in out)) out[section] = tv; continue }
    if (ov && typeof ov === 'object' && !Array.isArray(ov)) {
      const merged = { ...ov }
      for (const [k, v] of Object.entries(tv)) if (mine(k) || !(k in merged)) merged[k] = v
      for (const k of Object.keys(ov)) if (mine(k) && !(k in tv)) delete merged[k] // 착지 스토리의 항목은 theirs 가 정본(invalidate 로 지운 것도 반영)
      out[section] = merged
    } else if (!(section in out)) out[section] = tv
  }
  return JSON.stringify(out, null, 2) + '\n'
}

/** 충돌 마커를 벗겨 양쪽을 순서대로 모두 보존(union). diff3 스타일의 base 구간(||||||| ~ =======)은
 *  버린다. 처리 후에도 마커가 남으면(중첩 등 비정형) null — 호출부는 보존 폴백으로 간다. */
export function stripConflictMarkers(text) {
  const lines = String(text ?? '').split('\n')
  const out = []
  let inBase = false
  for (const line of lines) {
    const bare = line.replace(/\r$/, '')
    if (/^<{7}(\s|$)/.test(bare)) continue
    if (/^\|{7}(\s|$)/.test(bare)) { inBase = true; continue }
    if (/^={7}$/.test(bare)) { inBase = false; continue }
    if (/^>{7}(\s|$)/.test(bare)) continue
    if (inBase) continue
    out.push(line)
  }
  const s = out.join('\n')
  // 잔존 검사 — <·>·| 마커는 뒤에 라벨이 붙고, = 마커는 단독 줄만 마커다(스트리퍼와 같은 정의).
  return /^(?:<{7}(\s|$)|>{7}(\s|$)|\|{7}(\s|$)|={7}\r?$)/m.test(s) ? null : s
}

/** File List 겹침 — 공유 장부 제외 후 서로 다른 스토리가 같은 파일을 만지면 true(병렬 불가). */
export function fileListConflicts(lists) {
  const owner = new Map()
  for (let i = 0; i < (lists ?? []).length; i++) {
    for (const f of lists[i] ?? []) {
      if (SHARED_BOOKKEEPING.includes(f)) continue
      if (owner.has(f) && owner.get(f) !== i) return true
      owner.set(f, i)
    }
  }
  return false
}

// ═══════════════════════════════════════════════════════════════════════════
// 무정지 밤(Non-Stop Night) 판정부 — 적대 리뷰 확정본의 판정 규칙.
// 목표: 「아침 브리핑 → 다음 아침까지 24h 무정지 · 완성도 무손실 · 정본 머지는 사람」.
// 구판은 밤을 멈추는 장치가 여럿이었다(미머지 브랜치면 휴면 · 창 통짜 차단 · lock 오판).
// 아래 함수들은 그 정지 조건을 **계속 도는 조건**으로 바꾸되, 자동으로 뭉개면 안 되는 것
// (코드 충돌 · 검토 없는 신규 축조)은 그대로 세운다. 각 함수 주석에 「왜」를 남긴다.
// ═══════════════════════════════════════════════════════════════════════════

/** lock 심박 보조 판정 기한(ms) — pid 판정 **불능**(EPERM·JSON 손상)일 때만 쓴다.
 *  6시간 = 최장 스토리 라운드(스테이지 타임아웃 × 단계 수 + qa)보다 길다 — 정상 라운드를
 *  절대 stale 로 오판하지 않는다(짧은 기한 + OR 탈취 초안은 리뷰에서 폐기됐다). */
export const LOCK_HB_STALE_MS = 6 * 60 * 60 * 1000

/** lock 처분 판정 — pid 재사용·권한 오류(EPERM)로 인한 양방향 오판 봉합(이중 기동 실사고 실측).
 *  입력: exists(파일 유무) · parseOk(JSON 읽힘) · pidAlive(true=생존 · false=ESRCH 사망 ·
 *  'unknown'=EPERM 등 판정 불능) · hbAgeMs(심박 경과 — 없으면 Infinity).
 *  반환: 'acquire'(빈 자리) · 'skip-alive'(정상 실행 중) · 'takeover'(죽은 lock 교체) ·
 *        'skip-unknown'(판정 불능 + 심박 신선 — 보수적으로 물러나되 **알림은 창당 1회 의무**). */
export function lockAction({ exists, parseOk, pidAlive, hbAgeMs }) {
  if (!exists) return 'acquire'
  if (!parseOk) return (hbAgeMs ?? Infinity) > LOCK_HB_STALE_MS ? 'takeover' : 'skip-unknown'
  if (pidAlive === true) return 'skip-alive'
  if (pidAlive === false) return 'takeover'
  return (hbAgeMs ?? Infinity) > LOCK_HB_STALE_MS ? 'takeover' : 'skip-unknown'
}

/** 감시자 — 하향 동기 해소 요청(<stateDir>/downsync-conflict.json)이 오래 남으면 사람 질문 목록에 1건만 올린다(2026-11-12).
 *  러너는 옛 기준 위에서 계속 돌기 때문에(downSyncCodeConflict=continue) 아무도 안 풀면 체인이 main 에서 계속 멀어진다.
 *  @param gates human-gates.json 내용(없으면 null) · @param conflict downsync-conflict.json 내용(없으면 null)
 *  @returns 바뀐 문서 또는 null(그대로) — 항목 키는 하나(`downsync-conflict`) · 파일이 사라지면 항목을 닫는다(지운다). 알림은 보내지 않는다. */
export const DOWNSYNC_GATE_KEY = 'downsync-conflict'
export const DOWNSYNC_GATE_AFTER_MIN = 30
export function downSyncGateUpdate(gates, conflict, { nowMs = Date.now(), afterMin = DOWNSYNC_GATE_AFTER_MIN } = {}) {
  const doc = gates && typeof gates === 'object' && !Array.isArray(gates) ? { ...gates } : {}
  const list = Array.isArray(doc.humanGates) ? doc.humanGates : []
  const rest = list.filter((g) => g?.key !== DOWNSYNC_GATE_KEY)
  const had = rest.length !== list.length
  const atMs = Date.parse(conflict?.at ?? '')
  const n = Array.isArray(conflict?.conflicted) ? conflict.conflicted.length : 0
  const due = conflict && n > 0 && Number.isFinite(atMs) && nowMs - atMs > afterMin * 60_000
  if (!due) {
    if (!conflict && had) return { ...doc, humanGates: rest } // 해소 요청 파일이 사라졌다 — 항목 닫기
    return null // 아직 30분 전 · 기록 이상 — 손대지 않는다(열려 있던 항목은 그대로 둔다)
  }
  const text = `하향 동기 충돌 ${n}파일 — 러너 지휘 창이 풀 것(CLAUDE.md 운영 방식 8) · 파일: ${conflict.conflicted.slice(0, 6).join(', ')}${n > 6 ? ' 외' : ''} · 기록 ${conflict.at}`
  const item = { key: DOWNSYNC_GATE_KEY, type: 'question', source: 'watchdog', text }
  const prev = list.find((g) => g?.key === DOWNSYNC_GATE_KEY)
  if (prev && prev.text === text && prev.source === 'watchdog' && list.filter((g) => g?.key === DOWNSYNC_GATE_KEY).length === 1) return null
  return { ...doc, humanGates: [...rest, item] }
}

/** 감시자 「예약 꺼짐」 경보 기한(분) — 끈 주체가 없는 Disabled 가 이만큼 이어지면 사람에게 알린다. */
export const WD_TASK_DISABLED_ALERT_MIN = 60

/** 예약작업이 꺼져(Disabled) 있을 때 감시자가 할 일 — 2026-12-18 실사고 2건(Baroos 약 24시간 · BarosBid 약 23시간 정지):
 *  gap-apply 가 예약을 끄고 경계를 기다리던 중 대화 창 종료·PC 종료로 같이 죽어(trap 미실행) 예약이 Disabled 로 남았는데,
 *  감시자는 lock 이 없다는 이유로 「ok · 행동 없음」을 30분마다 되풀이했다.
 *  - marker = gap-apply 가 예약을 끌 때 남기는 표식(<상태>/gap-apply.disabled.json: winpid·orig·phase·deadline)
 *  - ownerAlive = 그 표식 주인(gap-apply)이 살아 있고 deadline 전인가 · gapLockAlive = 유지보수 잠금 주인이 살아 있는가
 *  - humanPause = 사람이 남긴 정지 표식(<상태>/runner-paused) — 있으면 아무것도 하지 않는다.
 *  되살리기(restore)는 **경계 대기 중(phase=waiting)에 죽어 러너 트리를 아직 건드리지 않았고 원래 켜져 있던** 경우만.
 *  적용 중(applying)·사람 확인 필요(human)·원래 꺼짐·표식 없음은 꺼진 지 alertMin 이상이면 경보만(사람 몫).
 *  반환 { action: 'none' | 'restore' | 'alert', reason } */
export function disabledTaskAction({ taskState, marker = null, ownerAlive = false, gapLockAlive = false, humanPause = false, disabledForMin = 0 } = {}, { alertMin = WD_TASK_DISABLED_ALERT_MIN } = {}) {
  if (taskState !== 'Disabled') return { action: 'none', reason: '예약 켜짐' }
  if (humanPause) return { action: 'none', reason: '사람 정지 표식(runner-paused) 있음' }
  if (gapLockAlive || (marker && ownerAlive)) return { action: 'none', reason: 'gap-apply 진행 중' }
  if (marker?.phase === 'hold') return { action: 'none', reason: 'gap-apply --hold 로 일부러 세움' }
  if (marker?.phase === 'waiting' && marker?.orig === 'True') return { action: 'restore', reason: `gap-apply(pid ${marker.winpid ?? '?'})가 경계 대기 중 예약을 끈 채 사라짐 — 러너 트리 무접촉 단계` }
  if (disabledForMin < alertMin) return { action: 'none', reason: `꺼진 지 ${Math.round(disabledForMin)}분 — ${alertMin}분까지 지켜봄` }
  const why = !marker ? '끈 주체 표식 없음' : marker.orig !== 'True' ? 'gap-apply 전부터 꺼져 있었음' : `gap-apply 가 ${marker.phase === 'applying' ? '적용 중' : '사람 확인 필요 상태'}에서 멈춤`
  return { action: 'alert', reason: `예약이 ${Math.round(disabledForMin)}분째 꺼져 있고 살아 있는 주체가 없음(${why})` }
}

/** 프로세스 시작 시각을 묻는 PowerShell 글(UTC · yyyyMMddHHmmssfff · gap-apply.sh 의 proc_start 와 같은 형식) — 'none' = 그 pid 없음 · 빈 값 = 조회 실패. */
export const procStartCommand = (pid) => `$p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; if ($p) { try { $p.StartTime.ToUniversalTime().ToString('yyyyMMddHHmmssfff') } catch { '' } } else { 'none' }`

/** 반영(gap-apply)이 라운드 경계를 기다리는 중인가(2026-12-24 · 한 라운드 7~17배치라 대기 중앙값 2.5~8.5시간 · 최장 20시간) — 참이면 러너가 배치 사이·라운드 끝에서 슬롯을 끝낸다.
 *  표식(gap-apply.disabled.json)이 waiting · 시한 전 · 잠금(gap-apply.lock)의 주인이 표식과 같음(pid + 시작 시각) · 그 주인이 살아 있음 — 전부일 때만.
 *  내주지 않는 경우: 취소 파일이 있음(cancelled) · 예약을 되살리는 중(표식 restoring — phase 는 감시자 복구를 위해 waiting 그대로다 · 칸이 없으면 옛 표식 = 대기 중) ·
 *  예약이 원래 꺼져 있었음(orig ≠ True — gap-apply 가 취소되거나 죽으면 러너를 되살릴 주체가 없다).
 *  깨졌거나 모르는 모양이면 null = 종전대로 계속 돈다. ownerAlive(pid, start) 는 비싼 조회라 나머지가 다 맞을 때만 한 번 부른다.
 *  @returns {{since:string}|null} since = 대기 시작 시각(표식의 at) */
export function gapApplyWaiting({ markText, lockText, cancelled = false, ownerAlive, now = Date.now() } = {}) {
  try {
    const m = JSON.parse(markText)
    if (cancelled || m.phase !== 'waiting' || m.restoring || m.orig !== 'True') return null
    if (!/^[1-9]\d*$/.test(m.winpid) || !/^\d{17}$/.test(m.start) || !(Date.parse(m.deadline) > now)) return null
    const lock = String(lockText).trim()
    if (lock.split(/\s+/)[0] !== String(m.winpid) || /(?:^|\s)st=(\S+)/.exec(lock)?.[1] !== m.start) return null
    return ownerAlive(m.winpid, m.start) === true ? { since: String(m.at ?? '?') } : null
  } catch { return null }
}

/** 되살린 뒤 예약 상태 확인(2026-12-20) — `"<State>|<Settings.Enabled>"` 한 줄을 받는다. 종전엔 `!== 'Disabled'` 라
 *  상태 조회가 빈 값(실패)이어도 「켜짐 확인」으로 보고 표식을 지웠다. 이제 Enabled=True 이고 State 가 Ready/Running 일 때만 ok. */
export function taskRestored(out) {
  const [state = '', enabled = ''] = String(out ?? '').trim().split('|').map((x) => x.trim())
  return { ok: enabled === 'True' && (state === 'Ready' || state === 'Running'), state, enabled }
}

/** 「사람 필요」 표시 파일 `<상태>/needs-human.json` 내용(2026-12-20 · 계약 = ops/README.md · 총괄 관리자 읽기 계약 O1 에 맞춤).
 *  텔레그램 대신 총괄 관리자가 읽어 Claude 앱 푸시로 보낸다. 감시자가 **매 회차** 통째로 다시 쓴다(writtenAt = 생산자 심박 ·
 *  파일을 지우지 않는다 — 없음 = 미설치). 항목은 지금 하나 — 러너 예약이 꺼진 채 멈췄고 감시자가 스스로 되살리지 못한다
 *  (경보 판정 또는 되살리기 실패). 해소 = 파일은 새것인데 항목이 사라짐. 같은 고장은 같은 id(project+kind+since). */
export const NEEDS_HUMAN_VERSION = '2026-12-20'
export function needsHumanFile({ action, restoreFailed = false, reason = '', project = '', task = '', since = null, now = new Date(), stalledOwner = null } = {}) {
  const at = (now instanceof Date ? now : new Date(now)).toISOString()
  const items = []
  if (action === 'alert' || restoreFailed) {
    const s = since ?? at
    items.push({
      id: `${project}:runner-stopped:${s}`,
      project,
      at,
      kind: 'runner-stopped',
      since: s,
      severity: 'high',
      evidence: `watchdog.log 「예약 꺼짐 점검 — ${restoreFailed ? 'restore(실패)' : action} · ${reason}」 · 예약 ${task}`,
      // stalledOwner = 시한을 넘겨도 살아 있는 gap-apply(pid) — 그대로 예약을 켜면 멈췄던 적용이 다시 움직여 러너와 겹친다(7차 교차 검토)
      ask: stalledOwner
        ? `${project} 러너 예약을 끈 gap-apply(pid ${stalledOwner})가 시한을 넘겨도 끝나지 않습니다 — ① 상태 폴더 gap-apply.disabled.json 의 winpid 가 아직 ${stalledOwner} 인지 확인(다르면 지난 알림 — 아무것도 하지 말 것) ② 그 프로세스 트리를 끝내고(taskkill /PID ${stalledOwner} /T /F) ③ 러너 폴더 작업 트리(git status)와 런타임 핀을 확인하고 ④ 켜기 직전 gap-apply.lock 이 없거나 주인이 죽었는지 다시 본 뒤 Enable-ScheduledTask ${task} 해 주세요.`
        : `${project} 러너가 멈췄고 스스로 다시 켜지 못합니다 — ${restoreFailed ? '예약 되살리기 실패 · ' : ''}${reason}. 러너 폴더 상태를 확인한 뒤 Enable-ScheduledTask ${task} 해 주세요(일부러 세운 것이면 상태 폴더에 runner-paused 파일).`,
    })
  }
  return { schema: 'needs-human/1', producer: 'watchdog', version: NEEDS_HUMAN_VERSION, writtenAt: at, items }
}

/** 감시자 「lock-dead」 기본 심박 기한 — 주인 pid 가 죽은 것을 확인한 뒤의 보조 조건이라 짧아도 된다. */
export const WD_LOCK_DEAD_HB_MS = 30 * 60 * 1000

/** 감시자 「죽은 lock」 판정 — lock 파일은 남았는데 주인 pid 가 죽었고(ESRCH) 심박도 기한을 넘겼다.
 *  2026-10-18 14:2x 실사고: 데스크톱 앱 재시작과 함께 러너 node(pid 29380)가 사라지고 lock 만 남아, 감시자는
 *  lock 이 있다는 이유로 「ok」를 내고 lock-stale(일지 3시간 정지)까지 기다렸다 — 틈 적용 대기기는 lock 부재를 기다리며 예약을 끈 채 교착.
 *  pid 판정 불능('unknown' = EPERM 등)·JSON 손상은 죽었다고 보지 않는다(살아 있는 러너를 밀어내지 않는다 — lockAction 과 같은 원칙). */
export function lockDead({ exists, parseOk, pidAlive, hbAgeMs } = {}, { hbStaleMs = WD_LOCK_DEAD_HB_MS } = {}) {
  return Boolean(exists && parseOk && pidAlive === false && (hbAgeMs ?? Infinity) > hbStaleMs)
}

/** STOP 차단기 v2 — 구판은 창(12시간) 단위 통짜 차단이라 초저녁 실패 2회가 밤 전체(최장 11시간)를
 *  휴면시켰다. 차단 단위를 「원인 서명」(exit 코드 + 멈춘 배치 라벨)으로 좁힌다: 같은 서명 2회만
 *  차단하고 다른 원인은 계속 돈다. 창 누적 4회는 폭주 백스톱으로 남긴다.
 *  exit 5(한도)는 종전대로 세지 않는다(고장이 아니라 날씨).
 *  성공 라운드는 서명 스트릭을 지운다(총 누적은 유지 — 백스톱 보존). 원본 불변. */
export function stopRecord(win, worstCode, label) {
  const w = { sigs: { ...(win?.sigs ?? {}) }, total: win?.total ?? 0, stops: win?.stops ?? 0 }
  if (worstCode == null) return { ...w, sigs: {}, stops: 0 } // 성공 — 스트릭 소거
  if (worstCode === 5 || isReviewPendingExit(worstCode)) return w // 한도는 날씨 · 리뷰 대기는 다음 편성 몫
  if (worstCode === ENV_STOP) { w.sigs[ENV_STOP] = (w.sigs[ENV_STOP] ?? 0) + 1; return w } // 창 누적·같은 원인 횟수(stops)를 쓰지 않는다
  const sig = `${worstCode}|${label ?? ''}`
  w.sigs[sig] = (w.sigs[sig] ?? 0) + 1
  w.total += 1
  w.stops = Math.max(...Object.entries(w.sigs).filter(([k]) => k !== ENV_STOP).map(([, n]) => n), 0) // 원격 명령 폴러(/status·/resume) 호환(stops = 최대 스트릭)
  return w
}
/** 환경 정지(시험 일꾼이 못 뜸 · 2026-12-23) — 코드 실패가 아니라 PC 사정이라 배치 이름과 상관없이 따로 센다. 코드 실패 횟수는 안 쓰지만, 이어지면 이 상한에서 이 창을 쉰다. */
export const ENV_STOP = 'environment'
export const BREAKER_ENV_TOTAL = 4

/** 이 배치의 비정상 종료가 **전부** 환경 정지인가(순차·병렬 공용) — stops = [{code, kind: 엔진 부기의 종류}] · 통합 검사 결과도 한 칸으로 넣는다.
 *  하나라도 다른 것(한도 5 · 코드 실패 · 통합 검사 실패 · 구현자 누락)이 섞이면 거짓이고, 그 배치는 종전 계산 그대로다. 리뷰 대기(8)는 비정상 종료가 아니다. */
export function envOnlyStop(stops) {
  const bad = stops.filter((s) => s.code !== 0 && !isReviewPendingExit(s.code))
  return bad.length > 0 && bad.every((s) => s.code === 1 && s.kind === ENV_STOP)
}
/** 라운드 결과 → 창 기록 — 환경 정지뿐인 배치(r.env)는 따로 한 번 세고, 나머지 배치는 종전처럼 라운드당 고장 1건을 센다. */
export function recordRound(win, results) {
  const rest = results.filter((r) => !r.env), env = rest.length < results.length
  const main = rest.find((r) => r.code !== 0 && !isReviewPendingExit(r.code)) ?? rest.find((r) => r.code !== 0)
  const w = main || !env ? stopRecord(win, main?.code ?? null, main?.label) : win
  return env ? stopRecord(w, ENV_STOP) : w
}
export const BREAKER_WINDOW_TOTAL = 4
/** @param {{total?:number}} o 창 누적 백스톱 — auto.config.json `breaker.windowTotal`(기본 4). 스토리 단위 STOP 격리(2026-09-10)로
 *  한 라운드에 서로 다른 스토리의 STOP 이 여럿 쌓일 수 있어, 폭주 백스톱만 프로젝트가 올릴 수 있게 했다(같은 서명 2회는 불변). */
export function stopBlocked(win, { total = BREAKER_WINDOW_TOTAL } = {}) {
  if (!win) return false
  const cap = Number.isFinite(Number(total)) && Number(total) >= 2 ? Number(total) : BREAKER_WINDOW_TOTAL
  if ((win.total ?? 0) >= cap) return true // 창 백스톱
  return Object.entries(win.sigs ?? {}).some(([k, n]) => n >= (k === ENV_STOP ? BREAKER_ENV_TOTAL : 2))
}

/** 「워크트리 새로고침 중단」 연속 슬롯 스트릭 — 2026-10-06 19:30~10-08 11:30 슬롯 191회가 같은 이유로 멈추는 동안 알림 0건이었다.
 *  상태 최상위에 두어 자정을 넘겨도 이어 센다(실사고가 이틀에 걸쳤다). 성공 슬롯이면 0 으로 되돌린다.
 *  `after` 슬롯을 **넘겨**(기본 3번째부터) 이어지면 창(낮/밤)당 1회 알린다. */
export const REFRESH_STALL_NOTIFY_AFTER = 2
export function refreshStall(prev, { ok, at, winId, after = REFRESH_STALL_NOTIFY_AFTER }) {
  if (ok) return { count: 0, notify: false }
  const count = (prev?.count ?? 0) + 1
  const notify = count > after && prev?.notifiedWin !== winId
  return { count, since: prev?.since ?? at, notifiedWin: notify ? winId : prev?.notifiedWin, notify }
}

/** 하향 동기 충돌 처분 — 정본(main)→작업 브랜치 merge 의 충돌 파일 목록을 받아:
 *  'resolve' = 전부 로그·공유 장부 클래스 → landingResolution 계획으로 자동 해소(검증된 부품 재사용)
 *  'halt'    = 코드 파일 충돌 → merge 중단 + 이 라운드 휴면(자동으로 뭉개지 않는다).
 *
 *  2026-09-02 개정: **문서 전용 충돌도 'resolve' 로 푼다**(종전 'defer'). 스토리 md 는 'ours'
 *  (러너 산출 유지 — 그 스토리만 낡은 채 가고 사람의 정식 3-way 머지가 아침에 합친다), 공유
 *  장부는 'union'. 종전 'defer' 는 아래 반복 백스톱과 결합해 **19시간 38분 미동기 실사고**를
 *  만들었다: 문서 2파일 충돌이 2회 나자 d2halt 가 섰고, 새 날 브랜치가 정본이 아니라 전날
 *  작업 tip 을 승계해 정본의 확정·코드가 밤새 러너에 닿지 않았다(편성기가 낡은 원장으로 오보). */
export function downSyncDecision(files, { regenerate = null } = {}) {
  const list = (files ?? []).map((f) => String(f).trim().replace(/\\/g, '/')).filter(Boolean)
  if (list.length === 0) return { mode: 'resolve', plan: {} }
  // 2026-11-12 부분 자동 해소: 파일마다 따로 분류한다 — 종전엔 코드 1파일이 섞이면 장부·생성물까지 통째로 halt 였다
  //   (11-12 00:35 충돌 13파일 = 장부 2 · 생성물 1 · 시험 4 · 원장 번호 3 · 코드 3 → 사람이 손으로 풂).
  //   장부(sprint = 키 단위 · 공유 원장 = union) · 로그 · 스토리 문서(ours) · 생성물(regen = theirs 받고 명령으로 재생성)은
  //   계획에 넣고, 남은 진짜 코드만 remaining 으로 돌려준다. remaining 이 있으면 halt(호출부는 merge --abort).
  const regen = downSyncRegenerateMap(regenerate)
  const plan = {}
  const remaining = []
  for (const p of list) {
    const one = landingResolution([p])
    if (one) { Object.assign(plan, one); continue }
    if (Object.hasOwn(regen, p)) { plan[p] = 'regen'; continue }
    if (p.startsWith('_bmad-output/') && p.endsWith('.md')) { plan[p] = 'ours'; continue }
    remaining.push(p)
  }
  return remaining.length > 0 ? { mode: 'halt', plan, remaining } : { mode: 'resolve', plan }
}

/** 설정 downSyncRegenerate({ 경로: 명령 }) 정규화 — 경로는 / 로 · 빈 명령·객체 아님은 버린다. */
export function downSyncRegenerateMap(cfg) {
  const out = {}
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return out
  for (const [k, v] of Object.entries(cfg)) {
    const p = String(k).trim().replace(/\\/g, '/')
    const cmd = typeof v === 'string' ? v.trim() : ''
    if (p && cmd) out[p] = cmd
  }
  return out
}

const SPRINT_RANK = Object.freeze({ backlog: 0, 'ready-for-dev': 1, 'in-progress': 2, review: 3, done: 4 })
/** 하향 동기 sprint-status 같은 키 충돌의 승자 — 상태가 더 나아간 쪽 · 같으면 main(theirs: 사람이 확정한 주석
 *  「⏸ 러너 편성 제외」 등이 main 에서 온다) · 체인(ours)이 더 나아갔으면 체인. 상태값을 모르면 같은 순위로 본다. */
export function downSyncSprintPick(_key, oursLine, theirsLine) {
  const rank = (l) => SPRINT_RANK[/:\s*([^\s#]+)/.exec(String(l ?? ''))?.[1]] ?? -1
  return rank(theirsLine) >= rank(oursLine) ? 'theirs' : 'ours'
}

/** 충돌 지문 — 같은 충돌을 라운드마다 재생산하는 것을 막는 반복 백스톱의 재료(순서 무관 동일).
 *  2026-11-12: origin/main 해시를 앞에 붙인다 — main 이 새로 움직이면 같은 파일 집합이어도 다른 지문(다시 시도).
 *  하루 통째 중단이던 백스톱이 「그 main 해시에 대해서만」 멈춘다(깃러너가 하루 10회 넘게 main 을 올린다). */
export function conflictFingerprint(files, mainSha = '') {
  const base = (files ?? []).map((f) => String(f).trim().replace(/\\/g, '/')).filter(Boolean).sort().join('|')
  const sha = String(mainSha ?? '').trim()
  return sha ? sha + '::' + base : base
}

/** 선형 승계 — 미머지 `auto/<날짜>` 목록에서 승계 기준을 고른다. 구판은 미머지 브랜치가 남아 있으면
 *  슬롯을 통째로 휴면시켰다(사람이 머지할 때까지 밤이 죽는다). 대신 최신 날짜 브랜치를 베이스로
 *  이어받아 한 줄로 쌓는다 — 같은 날짜면 원격(origin/) 이름 우선(push 된 것이 공유 사실이다).
 *  체인 나이 = 가장 오래된 미머지 날짜 → 오늘. 반환 { ref, chainAgeDays, branches } · 목록 비면 null. */
export function inheritPlan(unmergedNames, todayYmd) {
  const uniq = [...new Set((unmergedNames ?? []).map((n) => String(n).trim()).filter(Boolean))]
  const dated = uniq
    .map((n) => ({ n, m: /auto\/(\d{4}-\d{2}-\d{2})/.exec(n) }))
    .filter((x) => x.m).map((x) => ({ name: x.n, date: x.m[1] }))
  if (dated.length === 0) return null
  const newest = dated.reduce((a, b) => (b.date > a.date ? b : a))
  const oldest = dated.reduce((a, b) => (b.date < a.date ? b : a))
  // 같은 날짜면 원격(origin/) 이름 우선 — 로컬 미푸시보다 공유 사실이 안전 기준이다
  const sameDay = dated.filter((d) => d.date === newest.date)
  const pick = sameDay.find((d) => d.name.startsWith('origin/')) ?? sameDay[0]
  const days = (ymd) => Math.floor(Date.parse(ymd + 'T00:00:00') / 86400000)
  return {
    ref: pick.name,
    chainAgeDays: Math.max(0, days(todayYmd) - days(oldest.date)),
    branches: dated.map((d) => d.name),
  }
}

/** 체인 게이트 — 사람 검토 없는 축조의 총량 상한. 미머지 체인이 이 나이(일) 이상이면
 *  **신규(kind=new) 착수만** 중단한다(회수·마감 재검수는 계속 — 시작된 일의 마무리는 검토를
 *  더 쌓는 게 아니라 검토를 준비하는 일이다). 판정 자체는 plan-queue 가 chain-info 파일로 읽는다. */
export const CHAIN_MAX_AGE_DAYS = 2
export function allowNewUnderChain(chainAgeDays) {
  return (chainAgeDays ?? 0) < CHAIN_MAX_AGE_DAYS
}

/** exit 5 환불 판정 — 한도(exit 5)가 하루 상한 원장과 비수렴 상한을 공짜로 소모하는 것을 막는다.
 *  멈춘 배치의 스토리 중 **라운드 커밋이 그 스토리 md 를 한 번도 만지지 않은 키**를 돌려준다
 *  (= 실작업 0 · 환불 대상). 한 줄이라도 만졌으면 그 스토리는 실제로 진행됐으므로 환불하지 않는다. */
export function limitRefundKeys(batchStories, commitFileLists) {
  const touched = new Set()
  for (const files of commitFileLists ?? []) for (const f of files ?? []) {
    const p = String(f).trim().replace(/\\/g, '/')
    const m = /implementation-artifacts\/(\d+-\d+[^/]*)\.md$/.exec(p)
    if (m) touched.add(m[1])
  }
  return (batchStories ?? []).filter((k) => !touched.has(k))
}

/** 한도(exit 5) 무작업 배치의 스토리 키 — 라운드 안 **모든** exit 5 배치를 본다. 09-12 00:40 실사고: 「exit 5 는 다음 배치 계속」
 *  뒤로 한 라운드에 exit 5 배치가 10개씩 생기는데 환불은 worst(첫 고장) 하나만 해 나머지 9개가 「편성됐는데 무진전」으로 쌓였고,
 *  replan 단계가 든 배치는 헛돈 것도 회차 +1 로 세어 두 라운드 만에 7-4·7-6·8-4 가 「자율 한계」 사람 질문으로 빠졌다(한도는 날씨다).
 *  fileListsOf(result) 는 그 배치 베이스 이후 라운드 커밋의 파일 목록 — md 를 한 번이라도 만졌으면 환불하지 않는다.
 *  (2026-12-23) 환경 정지뿐인 배치(r.env)도 고장이 아니라 PC 사정이라 같은 규칙으로 환불한다(무진전으로 쌓이면 고칠 코드가 없는데 재계획이 열린다). */
export function limitNoWorkKeys(results, fileListsOf) {
  const keys = []
  for (const r of results ?? []) {
    if (Number(r?.code) !== 5 && !r?.env) continue
    keys.push(...limitRefundKeys(r.stories ?? [], r.batchBase ? fileListsOf(r) : []))
  }
  return keys
}

/** 증거 보관 여부 — 한도(exit 5) 배치가 **실작업 없이** 섰으면 증거를 만들지 않는다. 09-12 실사고: 주간 한도 대기 중
 *  30분 슬롯마다 exit 5 배치 10개가 각각 엔진 로그 폴더(1.1 GB) 사본을 증거로 남겨 하루 207폴더·214 GB 로 C: 를 0 바이트로
 *  채웠다(러너 커밋 「Out of diskspace」 · 핀 재기록·git 전부 정지). 한도는 날씨다 — 잔여물 보존 커밋이 어차피 트리를
 *  지키고, 코드 diff 0 인 증거는 복구할 것이 없다. exit 5 라도 로그 밖 실작업이 있으면 종전대로 보관한다(부분 작업 유실 방지). */
export function shouldArchiveEvidence({ code, hasWork } = {}) {
  if (Number(code) !== 5) return true
  return hasWork === true
}

/** 증거 폴더에 담을 엔진 로그 선별 — 그 스토리 것(키 접두 `<키>-…` · 키와 같은 이름의 폴더)과 라운드 공통 파일만.
 *  종전엔 로그 폴더 **전체**(전 스토리 누적 · 09-12 실측 1.1 GB)를 증거마다 복사해 실 STOP 하루 44건 = 44 GB 였다(👤 09-12 「2 승인」).
 *  storyKeys = 순차 배치는 `a+b` 로 묶이므로 키 배열로 받는다. 키가 비면 종전대로 전부 담는다(선별 근거가 없으면 잃지 않는다). */
export const EVIDENCE_ROUND_FILES = ['run-summary.log', 'exit-info.json', 'night-last-run.md', 'state.json']
export function evidenceLogKeep(name, storyKeys) {
  const keys = (storyKeys ?? []).map((k) => String(k).trim()).filter(Boolean)
  if (keys.length === 0) return true
  if (EVIDENCE_ROUND_FILES.includes(name)) return true
  return keys.some((k) => name === k || name.startsWith(k + '-') || name.startsWith(k + '.'))
}

/** 라운드 진전 스토리 추출 — 비수렴 상한(규칙 9)을 「편성 횟수」가 아니라 「무진전 편성의 연속
 *  횟수」로 재정의하기 위한 재료. 라운드 커밋들이 만진 스토리 md 의 키 목록을 돌려준다.
 *  로그 폴더 안 경로는 명시적으로 제외한다 — 엔진이 자기 로그만 커밋하고 exit 0 을 내는
 *  공회전을 「진전」으로 세면, 사람 게이트에 막힌 스토리가 밤새 재편성된다(실사고 실측). */
/** 진전 원장·환불이 기록할 **날짜 칸** — 편성기가 `planned` 를 쓴 그 날(`_편성.date`)과 같아야 한다.
 *  2026-12-15 Baroos 실사고: 러너 프로세스가 12-14 에 떠서 자정을 넘겨 계속 돌자 편성기는 12-15 칸에 `planned` 를,
 *  러너는 시작일(START_DATE)인 12-14 칸에 `progressed` 를 써 두 원장이 갈라졌다 → 12-15 는 「편성 2회 · 진전 0」으로 보여
 *  리뷰 대기(exit 8) 10건이 한꺼번에 무진전 상한(자율 한계)에 걸렸다. 편성 날짜를 못 읽으면 종전대로 시작일. */
export function ledgerDayKey(meta, startDate) {
  const d = String(meta?.date ?? '')
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : startDate
}

export function progressedStoryKeys(commitFileLists) {
  const keys = new Set()
  for (const files of commitFileLists ?? []) for (const f of files ?? []) {
    const p = String(f).trim().replace(/\\/g, '/')
    if (p.startsWith(LOG_PREFIX)) continue
    const m = /implementation-artifacts\/(\d+-\d+[^/]*)\.md$/.exec(p)
    if (m) keys.add(m[1])
  }
  return [...keys]
}

/** 무인 실행이 **계정 지출 한도**로 막혔을 때의 알림 판정 (2026-08-30 실사고 회수).
 *
 *  왜 필요한가: 러너는 exit 5(한도)를 「날씨」로 보고 차단기에서 제외한 뒤 원장을 환불하고
 *  다음 슬롯에 재시도한다 — 짧은 한도에는 맞는 설계다. 그런데 **오래 막히면 아무도 깨우지
 *  않았다**: 9시간 동안 30분마다 같은 알림이 20회 나갔고, 그 본문은 원인을 「결정 대기가
 *  스토리 N개를 막는 중」이라고 **엉뚱하게** 말했다. 사람은 그 문장에서 지출 한도를 떠올릴
 *  수 없다. 알림 피로로 실제로 무시됐다.
 *
 *  세 가지를 고친다:
 *   ① 원인을 이름으로 말한다 — 「계정 지출 한도」 + 확인처 + **사람만 풀 수 있다**는 사실
 *   ② 매 라운드 같은 말을 하지 않는다 — 첫 회 + 이후 4라운드마다(30분 슬롯이면 2시간)
 *   ③ 경과를 말한다 — 「N시간째 0건」이 있어야 사람이 심각도를 안다
 *
 *  `streak` = 지출 한도로 **한 건도 못 한** 연속 라운드 수(성공 라운드가 나오면 0으로 리셋).
 *  반환 `speak=false` 면 조용히 넘어간다(러너는 요약 로그만 남긴다). */
export function spendBlockNotice({ streak, firstIso, nowIso }) {
  if (!Number.isInteger(streak) || streak < 1) return { speak: false }
  const speak = streak === 1 || streak % 4 === 0
  if (!speak) return { speak: false }
  const first = Date.parse(firstIso ?? '')
  const now = Date.parse(nowIso ?? '')
  const mins = Number.isFinite(first) && Number.isFinite(now) && now > first ? Math.round((now - first) / 60000) : 0
  const elapsed = mins >= 60 ? `${Math.floor(mins / 60)}시간 ${mins % 60}분째` : `${mins}분째`
  return {
    speak: true,
    title: streak === 1 ? '무인 실행 차단 — 계정 지출 한도' : `무인 실행 ${elapsed} 차단 (연속 ${streak}회)`,
    body:
      '헤드리스(무인) 실행이 계정 **지출 한도**로 거부되고 있다. 모델·인증·환경 문제가 아니다 — ' +
      '전 모델이 같은 메시지로 거부되고 `claude auth status` 는 정상이다.\n' +
      '요금제 사용량 설정에서 한도를 확인해야 풀린다 — **사람만 할 수 있다**.\n' +
      `슬롯은 계속 재시도하고 있고(${elapsed} · 연속 ${streak}회 무작업), 풀리는 즉시 자동으로 이어받는다. ` +
      '하루 상한 원장은 환불되므로 손해는 없다.',
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 다중 프로바이더 워커 풀 (2026-09-02 · 설계 references/multi-provider-design.md · 적대 검토 40건 반영)
// 원칙: 설정이 없으면 종전 동작(Claude 전용 · 2폭 · 하드캡 3). 새 판정은 전부 순수 함수 — 테스트가 문다.
// ═══════════════════════════════════════════════════════════════════════════

/** 총 워커 절대 상한 — `workers.max` 를 설정으로 올려도 이 위로는 못 간다(같은 머신 qa 자원 경합 · 한도 배수 소모). */
export const WORKERS_ABS_MAX = 6
/** 프로바이더 기본값 — codex 는 **꺼짐**이 기본이고, 켜도 동시 1(같은 auth.json 동시 사용 금지 · OpenAI 문서) */
export const PROVIDER_DEFAULTS = Object.freeze({
  claude: Object.freeze({ enabled: true, max: PARALLEL_MAX }),
  codex: Object.freeze({ enabled: false, max: 1, roles: Object.freeze(['review']), reviewKinds: Object.freeze(['new', 'closeout']), split: false, network: false, fallback: true }),
})
export const QUALITY_DEFAULTS = Object.freeze({ autoRepair: 0, sameRootCauseMaxRetries: 3, totalRepairAttempts: 5, integrity: 'auto' })

/** auto.config.json → 정규화된 프로바이더·워커·품질·통합 게이트 설정(전부 선택 · 없으면 종전 동작 = configured:false). */
export function providerConfig(cfg = {}) {
  const c = cfg ?? {}
  const p = c.providers ?? {}
  const codex = { ...PROVIDER_DEFAULTS.codex, ...(p.codex ?? {}) }
  const claude = { ...PROVIDER_DEFAULTS.claude, ...(p.claude ?? {}) }
  const warnings = []
  codex.max = Math.max(1, Number(codex.max) || 1)
  if (codex.max > 1) warnings.push(`providers.codex.max=${codex.max} — 같은 auth.json 동시 사용은 OpenAI 가 지원하지 않는다(갱신 경합). 실측 없이 올리지 말 것`)
  codex.roles = Array.isArray(codex.roles) ? codex.roles.filter((r) => ['review', 'dev'].includes(r)) : ['review']
  codex.reviewKinds = Array.isArray(codex.reviewKinds) ? codex.reviewKinds : ['new', 'closeout']
  claude.max = Math.max(1, Math.min(WORKERS_ABS_MAX, Number(claude.max) || PARALLEL_MAX))
  const w = c.workers ?? {}
  const workers = {
    max: Math.max(1, Math.min(WORKERS_ABS_MAX, Number(w.max) || PARALLEL_MAX)),
    batchSize: Math.max(1, Math.min(WORKERS_ABS_MAX, Number(w.batchSize) || 2)),
  }
  const q = c.quality ?? {}
  // autoRepair: true → 기본 총 5회 · 숫자 → 그 횟수 · false/미지정 → 0(종전: qa RED 즉시 STOP)
  const autoRepair = q.autoRepair === true ? QUALITY_DEFAULTS.totalRepairAttempts
    : q.autoRepair === false || q.autoRepair === undefined ? Math.max(0, Number(q.totalRepairAttempts) || 0)
      : Math.max(0, Number(q.autoRepair) || 0)
  const quality = {
    autoRepair: q.totalRepairAttempts !== undefined && q.autoRepair === true ? Math.max(0, Number(q.totalRepairAttempts) || 0) : autoRepair,
    sameRootCauseMaxRetries: Math.max(1, Number(q.sameRootCauseMaxRetries) || QUALITY_DEFAULTS.sameRootCauseMaxRetries),
    integrity: ['auto', 'on', 'off'].includes(q.integrity) ? q.integrity : 'auto',
  }
  const g = c.integrationGate ?? {}
  // pushOnFail 은 폐지(2026-09-02 hardening #5) — 「RED 인데 push」 를 설정 한 줄로 되살릴 수 있으면
  // 통합 게이트는 안전장치가 아니라 권고가 된다. 남아 있는 키는 **무시하고 경고**한다(조용히 먹지 않는다).
  // Legacy retry cannot turn a first RED into publication; integration runs once per landing.
  const retry = 0
  if (Number(g.retry) > 0) warnings.push('[INTEGRATION] retry ignored — first RED rolls back and blocks push')
  const integrationGate = { enabled: c.integrationGate !== undefined && g.enabled !== false, retry }
  if (g.pushOnFail !== undefined) warnings.push('[INTEGRATION] pushOnFail 은 폐지됨 — RED 는 항상 rollback')
  // 자율운전(2026-09-03): mode 'full' 만 켜짐 — 편성기(plan-queue)와 엔진(--autonomy)이 같은 값을 본다.
  const autonomy = { mode: c.autonomy?.mode === 'full' ? 'full' : 'guarded' }
  const configured = c.providers !== undefined || c.workers !== undefined || c.quality !== undefined || c.integrationGate !== undefined // autonomy 는 여기 안 든다(리뷰 #3 — guarded 명령줄 불변)
  return { configured, workers, providers: { claude, codex }, quality, integrationGate, autonomy, warnings }
}

/** 병렬 폭 — `maxWorkers` 는 설정이 준 총 상한(기본 = 종전 하드캡 3 → parallelPlan 과 바이트 단위로 같은 결과). 절대 상한 6. */
export function parallelPlanWithWorkers({ storyCount, stages, parallel, maxWorkers = PARALLEL_MAX }) {
  const base = parallelPlan({ storyCount, stages, parallel })
  if (base <= 1) return base
  const cap = Math.max(1, Math.min(WORKERS_ABS_MAX, Number(maxWorkers) || PARALLEL_MAX))
  return Math.min(parallel, cap, storyCount)
}

/** 병렬 위험 — File List 겹침(fileListConflicts)에 더해, **어느 한쪽이라도** package.json/lock 을 만지면 병렬 금지:
 *  워크트리들이 node_modules 를 junction 으로 **공유**하므로 한쪽의 의존성 변경이 다른 쪽의 qa 를 흔든다(F35). */
export const SHARED_TOOLCHAIN_FILES = Object.freeze(['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'])
/** @param {string[][]} lists 스토리별 File List
 *  @param {{judges?: Array<(lists: string[][]) => ({ok: boolean, why?: string}|null|undefined)>}} [options]
 *    judges = **외부 판정기 주입점**(migration/schema/API contract 충돌 등). 각 판정기는 `{ok:false, why}` 를
 *    돌려주면 그 자리에서 병렬을 막고, `null`·`{ok:true}` 면 다음 판정기로 넘어간다. 던지는 판정기는
 *    「모르는 것」으로 보고 병렬을 막는다(조용한 통과 금지). 내장 toolchain 검사가 항상 먼저 돈다. */
export function parallelHazards(lists, { judges = [] } = {}) {
  for (let i = 0; i < (lists ?? []).length; i++) {
    for (const f of lists[i] ?? []) {
      const p = String(f).trim().replace(/\\/g, '/')
      if (SHARED_TOOLCHAIN_FILES.includes(p)) return { ok: false, why: `스토리 ${i + 1} 이 ${p} 를 만진다 — node_modules 공유(junction)라 병렬 불가` }
    }
  }
  for (const judge of judges ?? []) {
    if (typeof judge !== 'function') continue
    let v
    try { v = judge(lists ?? []) } catch (e) { return { ok: false, why: `외부 병렬 판정기 오류 — ${e?.message ?? e}` } }
    if (v && v.ok === false) return { ok: false, why: String(v.why ?? '외부 병렬 판정기가 막음') }
  }
  return { ok: true, why: '' }
}

/** 모델 스펙의 프로바이더 — "codex" · "codex:<model>" 만 codex, 나머지(빈 값 포함)는 claude(엔진 parseModelSpec 과 같은 규칙) */
export const specProvider = (s) => (/^codex(:|$)/i.test(String(s ?? '').trim()) ? 'codex' : 'claude')

/** 스토리별 프로바이더 배정(순수) — 배치 models 를 기본으로 한다. codex 가 켜져 있고 가용하며 roles 에 dev 가 있고 split 이면
 *  홀수 번째 스토리를 codex dev(리뷰는 claude 로 교차)로 나눈다. blocked 에 든 프로바이더는 피한다(한도·인증 레인 전환).
 *  반환 [{ story, dev, review, devProvider }]. 설정이 없으면 입력 models 그대로 — 종전과 같은 플래그. */
export function assignProviders({ stories = [], batchModels = {}, codex = PROVIDER_DEFAULTS.codex, codexAvailable = false, blocked = [] } = {}) {
  const base = { dev: batchModels.dev ?? '', review: batchModels.review ?? '' }
  const codexDevOk = Boolean(codex?.enabled) && codexAvailable && (codex.roles ?? []).includes('dev') && !blocked.includes('codex')
  const claudeAlt = specProvider(base.dev) === 'claude' && base.dev ? base.dev : (specProvider(base.review) === 'claude' ? base.review : '')
  return stories.map((story, i) => {
    let dev = base.dev, review = base.review
    if (codexDevOk && Boolean(codex.split) && i % 2 === 1) { dev = 'codex'; review = claudeAlt } // 교차: codex 가 만들면 claude 가 본다
    if (blocked.includes('codex')) { if (specProvider(dev) === 'codex') dev = claudeAlt; if (specProvider(review) === 'codex') review = '' }
    if (blocked.includes('claude') && codexDevOk && specProvider(dev) === 'claude') { dev = 'codex'; review = claudeAlt }
    return { story, dev, review, devProvider: specProvider(dev) }
  })
}

/** 워커 풀 스케줄(순수) — running 의 프로바이더별 수와 총 수를 세어 지금 시작할 수 있는 pending 을 **순서대로** 고른다.
 *  caps = { total, claude, codex }. 같은 프로바이더 상한이 차면 그 항목은 건너뛰고 다음 후보를 본다. */
export function pickRunnable(pending = [], running = [], caps = {}) {
  const total = Math.max(1, Number(caps.total) || 1)
  const per = { claude: Math.max(1, Number(caps.claude) || PARALLEL_MAX), codex: Math.max(1, Number(caps.codex) || 1) }
  const count = { claude: 0, codex: 0 }
  for (const r of running) count[r.devProvider === 'codex' ? 'codex' : 'claude']++
  let slots = total - running.length
  const out = []
  for (const p of pending) {
    if (slots <= 0) break
    const k = p.devProvider === 'codex' ? 'codex' : 'claude'
    if (count[k] >= per[k]) continue
    count[k]++
    slots--
    out.push(p)
  }
  return out
}

/** landing 뒤 통합 게이트 판정(순수) — 병렬 landing 이 1건 이상일 때만 돈다.
 *  **RED 는 설정으로 우회되지 않는다**(2026-09-02 hardening #5): 어떤 인자를 더 주어도 `rollback` 하나다.
 *  옛 `pushOnFail`/`push-anyway` 는 제거됐다 — 되살리려면 사람이 별도 승인 명령으로 하는 것이지 무인 설정이 아니다. */
export function integrationGateDecision({ enabled = false, landedCount = 0, qaExit = null } = {}) {
  if (!enabled || landedCount <= 0) return { run: false, action: 'push', why: enabled ? '통합 게이트 대상 없음(landing 0)' : '통합 게이트 꺼짐' }
  if (qaExit === null) return { run: true, action: 'pending', why: '통합 게이트 실행 필요' }
  if (qaExit === 0) return { run: true, action: 'push', why: '통합 게이트 GREEN' }
  return { run: true, action: 'rollback', why: `통합 게이트 RED(exit ${qaExit}) — landing 되돌림 · push 금지 · 산출물은 archive 태그 보존` }
}

// ── 통합 게이트 실행 계획 (BRIEF 정책 8 · codex-review-r3 M5) ────────────────
// 종전에는 `spawnSync(QA_CMD, { shell: true })` 였다. `QA_CMD` 는 **저장소 안** `auto.config.json` 의
// `qa` 값이라, `npm run qa && git push …` 같은 문자열이 그대로 cmd.exe 에 넘어갔다.
// 이제 자유 형식 명령을 **허용 실행파일 + argv** 로 정규화하고, 그 틀을 벗어나면 실행 전에 거부한다.
//
// 왜 `providers/spawn-safe.mjs` 를 import 하지 않나: 러너는 대상 저장소의 `tools/auto/` 로 **복사돼**
// 돌기 때문에 `../../auto-story-finish/…` 가 그 자리에 없다(e2e 픽스처도 같은 배치다). 규칙은 같게 둔다.

/** 게이트로 부를 수 있는 실행파일 — 이 목록 밖은 거부한다(임의 실행 방지). */
export const GATE_EXECUTABLES = Object.freeze(['npm', 'pnpm', 'yarn', 'npx', 'node'])
/** 토큰 하나의 안전 문자집합 — `spawn-safe.mjs:SAFE_ARG_RE` 와 같은 규칙(공백은 토큰 분리에 쓰므로 뺐다).
 *  `& | ; < > ^ % $ \` " ' * ? [ ] { } #` 과 줄바꿈은 전부 여기서 걸린다. */
export const GATE_TOKEN_RE = /^[A-Za-z0-9._:/\\()~@+=,-]+$/
const GATE_CMD_SHIM = new Set(['npm', 'pnpm', 'yarn', 'npx'])

/** cmd.exe `/s /c` 용 인용 — MS C 런타임 규칙(`spawn-safe.mjs:quoteWindowsArg` 와 동일). */
function quoteWindowsArg(arg) {
  const s = String(arg)
  let out = '"'
  let slashes = 0
  for (const ch of s) {
    if (ch === '\\') { slashes++; out += ch; continue }
    if (ch === '"') { out += '\\'.repeat(slashes + 1) + '"'; slashes = 0; continue }
    slashes = 0
    out += ch
  }
  return out + '\\'.repeat(slashes) + '"'
}

/**
 * 통합 게이트 명령 → 실행 계획. **셸 문자열 결합 없음**(`shell:false` 로만 돈다).
 * 받는 형태: `npm run qa` · `pnpm run qa` · `node tools/qa.mjs` 처럼 「허용 실행파일 + 안전 토큰」.
 * Windows 의 `npm` 은 `.cmd` 심이라 CreateProcess 가 직접 못 돈다 → `cmd.exe /d /s /c "…"` 전용 경로.
 * @returns {{file:string, argv:string[], verbatim:boolean, display:string}}
 * @throws {Error} code='UNSAFE_GATE' — 빈 값 · 셸 메타문자 · 허용 밖 실행파일
 */
export function integrationGateInvocation(cmd, { platform = process.platform, comspec = process.env.ComSpec || 'cmd.exe' } = {}) {
  const raw = String(cmd ?? '').trim()
  const bad = (why) => { throw Object.assign(new Error(`[INTEGRATION] 게이트 명령을 거부한다 — ${why}: ${JSON.stringify(raw.slice(0, 80))}`), { code: 'UNSAFE_GATE' }) }
  if (!raw) bad('비어 있다')
  const toks = raw.split(/ +/)
  for (const t of toks) if (!GATE_TOKEN_RE.test(t)) bad(`셸 메타문자 또는 허용되지 않은 문자가 있다(${t})`)
  const exe = toks[0].replace(/\.(cmd|bat|exe)$/i, '').toLowerCase()
  if (!GATE_EXECUTABLES.includes(exe)) bad(`허용 실행파일(${GATE_EXECUTABLES.join(', ')}) 밖이다`)
  const args = toks.slice(1)
  const display = [exe, ...args].join(' ')
  if (platform === 'win32' && GATE_CMD_SHIM.has(exe)) {
    // 실행파일 토큰은 **인용하지 않는다**. `cmd /s /c ""npm.cmd" …"` 처럼 따옴표를 씌우면 npm.cmd 안의
    // `%~dp0` 가 PATH 로 찾은 폴더가 아니라 **현재 폴더**로 잡혀 `node_modules/npm/bin/npm-prefix.js` 를
    // 찾다 죽는다(2026-09-02 실측: 통합 게이트가 MODULE_NOT_FOUND 로 RED). 인용을 빼도 안전한 이유는
    // 이 자리에 올 수 있는 값이 화이트리스트(`npm|pnpm|yarn|npx`)+`.cmd` 뿐이라 셸 메타문자가 없기 때문이다.
    // 인자는 경로·괄호가 들어올 수 있으므로 종전대로 인용한다.
    const line = `"${[`${exe}.cmd`, ...args.map(quoteWindowsArg)].join(' ')}"`
    return { file: comspec, argv: ['/d', '/s', '/c', line], verbatim: true, display }
  }
  return { file: exe, argv: args, verbatim: false, display }
}

/** 통합 게이트 결과를 검증 매니페스트에 병합(순수) — 원본은 건드리지 않고 새 객체를 돌려준다.
 *  result = { result: 'pass'|'fail'|'rollback', qaExit, landingBase, at, batchId? }
 *    pass     = 통합 qa GREEN(그대로 push 대상)
 *    rollback = 통합 qa RED · landing 되돌림 **확인됨**(HEAD == landingBase)
 *    fail     = 통합 qa RED 인데 되돌림을 확인하지 못함(사람이 봐야 하는 상태)
 *  `batchId` 는 **준 경우에만** 실린다(N6/정책 16): rollback 증거·sidecar 가 「어느 라운드의 판정인가」를
 *  말해야 이전 라운드 기록을 덮어쓰지 않는다. 안 주면 종전 4필드 그대로다(하위 호환). */
export const INTEGRATION_RESULTS = Object.freeze(['pass', 'fail', 'rollback'])
export function applyIntegrationToManifest(manifestJson, result) {
  const base = manifestJson && typeof manifestJson === 'object' && !Array.isArray(manifestJson) ? manifestJson : {}
  const r = result && typeof result === 'object' ? result : {}
  const qa = Number(r.qaExit)
  const batchId = r.batchId == null || r.batchId === '' ? null : String(r.batchId)
  return {
    ...base,
    scope: 'landing',
    checks: { ...base.checks, integration: r.result === 'pass' ? 'pass' : 'fail' },
    completion: { ...base.completion, verdict: r.result === 'pass' ? (base.completion?.verdict ?? 'not-verified') : 'not-ready' },
    integration: {
      ...(r.codeFingerprint ? { codeFingerprint: r.codeFingerprint } : {}),
      result: INTEGRATION_RESULTS.includes(r.result) ? r.result : 'fail',
      qaExit: Number.isFinite(qa) ? qa : null,
      landingBase: String(r.landingBase ?? ''),
      at: String(r.at ?? new Date().toISOString()),
      ...(batchId ? { batchId } : {}),
    },
  }
}

/** 정규화 설정 → 엔진 추가 플래그(순수). 설정이 하나도 없으면 [] — 종전 명령줄과 바이트 단위로 같다(하위 호환). */
/** 순차 경로(수동 큐 night-queue.json)의 `--policy-assigned` 표식 — 2026-11-12 7-23 실사고.
 *  병렬 경로는 배정기가 고른 모델을 넘기므로 정책이 켜져 있으면 늘 붙인다. 순차 경로는 **배치에 models 지정이 있을 때만** 붙인다 —
 *  안 붙이면 파이프라인이 지정 모델(예 review=opus)을 라우터 선호로 쓰지 않아, codex(sol) 구현 + astra 중지 스토리의
 *  검토 후보가 0 → exit 5 가 된다. 지정이 없으면 종전 명령줄 그대로(휴리스틱 선호 유지). */
export function sequentialPolicyFlags(modelPolicy, batchModels) {
  return modelPolicy?.enabled === true && Object.values(batchModels ?? {}).some((m) => String(m ?? '').trim()) ? ['--policy-assigned'] : []
}

export function engineFlagsFromConfig(pc) {
  const a = []
  if (pc?.autonomy?.mode === 'full') a.push('--autonomy', 'full') // configured 와 무관 — full 은 그 자체로 켜진다
  if (!pc?.configured) return a
  if (pc.quality.autoRepair > 0) a.push('--auto-repair', String(pc.quality.autoRepair), '--repair-same-cause', String(pc.quality.sameRootCauseMaxRetries))
  // (2026-09-02) `--integrity` 는 **항상 명시**한다 — 엔진 기본값이 `on` 으로 바뀌어, 생략하면 설정의
  // `auto`(= autoRepair>0 일 때만)가 조용히 `on` 으로 승격된다. 설정이 곧 실행이어야 한다.
  a.push('--integrity', pc.quality.integrity)
  if (pc.providers.codex.enabled) {
    a.push('--providers', 'claude,codex', '--codex-roles', pc.providers.codex.roles.join(',') || 'review', '--codex-max', String(pc.providers.codex.max))
    if (pc.providers.codex.network) a.push('--codex-network', 'on')
  } else {
    a.push('--no-codex')
  }
  return a
}

/** 엔진의 exit-info.json 해석(순수) — 한도·인증·지출로 멈춘 프로바이더(F36: exit 5 만으로는 레인을 모른다). 그 외 null. */
export function blockedProviderFromExit(info) {
  if (!info || typeof info !== 'object') return null
  if (!['limit', 'auth', 'spend'].includes(info.kind)) return null
  return info.provider === 'codex' ? 'codex' : info.provider === 'claude' ? 'claude' : null
}

/** 구현자 증거(순수 · 엔진·편성기 공용) — 구현 단계가 성공한 직후 엔진이 직접 적은 기록만이다(workers 와 done 둘 다 · 완주 판정 T6 이 읽는 칸과 같다). 없으면 null.
 *  (2026-12-23) 실행 일지에서 되살리거나 감시자가 채운 기록은 증거가 아니다 — 일지의 exit 0 뒤에 그 변경이 되돌려졌을 수 있고, 옛 감시자는 근거가 없으면 opus 로 채웠다.
 *  감시자 기록은 2026-09-22 도입 때부터 전부 provenance watchdog-restore 라 가려진다. 사람이 확인해 적은 conductor-restore 는 남긴다.
 *  증거가 없으면 채우지 않는다: 편성기가 다시 구현하게 열거나(full) 그 스토리만 보류한다(guarded). */
const NOT_IMPLEMENTER_EVIDENCE = new Set(['watchdog-restore', 'run-log'])
export function implementerRecord(state, story) {
  const k = `${story}::dev`, w = state?.workers?.[k]
  return (w?.model || w?.provider) && state?.done?.[k] && !NOT_IMPLEMENTER_EVIDENCE.has(w.provenance) ? w : null
}

/** 감시자 「구현자 기록 부재」 서명을 슬롯 출력에서 되살린다(순수).
 *  엔진은 exit 5 와 함께 exit-info.json(why: missing implementation provenance)을 남기지만 그 부기는 러너 본 폴더가 아니라
 *  실행 폴더에 남거나 다음 스토리 부기에 덮여, 감시자는 「- **중단(exit 5)**: 마감 재검수 — <제목>」 한 줄만 서명으로 봤다 —
 *  플레이북 정규식이 그 줄에서 원인 문구를 못 찾아 12시간 넘게 복원이 돌지 않았다(2026-11-15 4-74 실사고).
 *  마지막 슬롯(`워크트리 기준:` 줄 이후)의 마지막 중단 줄(exit 1 — 2026-12-23 부터 한도 5 와 분리 · 옛 엔진은 5) 앞, **같은 배치 안**에 엔진의
 *  「⏸ [<키>] review: 실제 구현자 모델 기록이 없어 …」 줄이 있으면 그 스토리 키를 돌려준다(뒤 스토리가 한도로 끝나도 앞의 보류를 찾는다). 없으면 null. */
export function provenanceStopFromSlots(lines = []) {
  const arr = Array.isArray(lines) ? lines : []
  let from = 0
  for (let i = arr.length - 1; i >= 0; i--) if (/^워크트리 기준: /.test(arr[i])) { from = i; break }
  let stop = -1
  for (let i = arr.length - 1; i >= from; i--) if (/\*\*중단\(exit \d+\)\*\*/.test(arr[i])) { stop = i; break }
  if (stop < 0 || !/\*\*중단\(exit [15]\)\*\*/.test(arr[stop])) return null
  for (let i = stop - 1; i >= from; i--) {
    if (/^- (?:완주|⏳ 리뷰 대기\(exit \d+[^)]*\)|\*\*중단\(exit \d+\)\*\*):/.test(arr[i]) && !/\(병렬 /.test(arr[i])) return null // 앞 배치의 결과 줄(병렬 스토리별 줄은 같은 배치)
    const m = /^⏸ \[([^\]]+)\] review: 실제 구현자 모델 기록이 없어/.exec(arr[i])
    if (m) return { story: m[1] }
  }
  return null
}

// ── 오케스트레이터 모델 사다리 (👤 2026-09-04 「사다리(fable→opus)를 정본에 넣기 진행해줘」) ─────────────
// 계획기 실행기가 **살아서 답하지 못한** 경우(runner-timeout · runner-error · runner-nonzero = 한도·인증·프로세스 사고)에만
// 다음 모델로 한 번 더 묻는다. 형식 불량·검증 거부·지어낸 스토리(parse/validator/invented)는 모델이 답을 한 것이므로
// 사다리를 타지 않고 종전대로 규칙 계획으로 간다. 사다리를 다 타고도 못 받으면 종전 폴백 + 오류 계수(쿨다운) 그대로.
export const ORCH_LADDER_DEFAULT = Object.freeze(['fable', 'opus'])
const ORCH_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/
/** 설정 `orchestrator.ladder`(문자열 배열)가 있으면 그것, 없으면 `[model, ...기본]` — 중복 제거 · 형식 위반 제외 · 첫 칸은 항상 설정 모델. */
export function orchestratorLadder(model, ladder = null) {
  const first = typeof model === 'string' && ORCH_MODEL_RE.test(model) ? model : 'fable'
  const src = Array.isArray(ladder) && ladder.length ? ladder : [first, ...ORCH_LADDER_DEFAULT]
  const out = [first]
  for (const m of src) if (typeof m === 'string' && ORCH_MODEL_RE.test(m) && !out.includes(m)) out.push(m)
  return out
}
/** 이 폴백 사유면 다음 모델로 올라간다(실행기 사고만) — 형식·검증 거부는 false. */
export function shouldLadderOn(source) {
  return /^deterministic-fallback\((runner-timeout|runner-error|runner-nonzero)/.test(String(source ?? ''))
}

// ── 감시자 텔레그램 발송 (2026-10-19 실측) ── Windows 에서 한글 JSON 을 curl 인자(`-d body`)로 넘기면 인자가 시스템 코드페이지로
// 바뀌어 텔레그램이 「400 strings must be encoded in UTF-8」로 거절한다. curl 종료 코드는 0 이라 감시자는 「발송 ok」로 적었다.
// 본문은 stdin(`--data-binary @-`)으로 UTF-8 바이트를 그대로 넘기고, 성공은 응답의 "ok":true 로만 판정한다.
/** curl 인자와 stdin 입력 — 본문은 인자에 싣지 않는다. */
export function telegramCurlRequest(url, body) {
  return { args: ['-s', '-m', '20', '-X', 'POST', url, '-H', 'Content-Type: application/json; charset=utf-8', '--data-binary', '@-'], input: Buffer.from(String(body), 'utf8') }
}
/** 텔레그램 응답 본문이 성공인가 — 종료 코드가 아니라 "ok":true 로 본다. */
export function telegramSent(stdout) {
  try { return JSON.parse(String(stdout ?? '')).ok === true } catch { return false }
}
