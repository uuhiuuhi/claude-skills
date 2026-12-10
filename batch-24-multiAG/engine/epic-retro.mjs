// epic-retro.mjs — 에픽 회고를 러너가 맡는다(👤 2026-12-11 「러너로 옮겨줘」).
//
// 언제: 그 슬롯에 편성할 스토리가 0건일 때만(run-night 「오늘 몫 소진」 직전) · 슬롯당 1건.
// 무엇: 스토리가 전부 done 이고 `epic-N-retrospective` 가 done 이 아닌 에픽 하나를 골라
//       `claude -p` 작업자에게 /bmad-retrospective 를 비대화형으로 돌린다.
// 쓰는 곳(이 셋 밖을 건드리거나 실패하면 커밋하지 않고 작업자 변경을 되돌린다 — 시작 전 트리가 깨끗할 때만 돌므로 남의 것은 없다):
//   ① 회고 문서 `epic-N-retro-YYYY-MM-DD.md` ② sprint-status.yaml ③ DECISIONS-INBOX.md
// 하지 않는 것: 스토리 만들기(조치 항목 → 일감 후보는 러너일감 몫) · 코드 · commit/push(커밋은 러너가 직접).
// 끄기: auto.config.json `"retro": { "enabled": false }`.
import { parseSprint } from './story-ledger.mjs'

export const RETRO_DEFAULTS = Object.freeze({ enabled: true, model: 'opus', timeoutMin: 40, maxAttempts: 2 })

export function retroConfig(cfg = {}) {
  const r = cfg?.retro ?? {}
  return {
    enabled: r.enabled !== false,
    model: typeof r.model === 'string' && r.model ? r.model : RETRO_DEFAULTS.model,
    timeoutMin: Number(r.timeoutMin) > 0 ? Number(r.timeoutMin) : RETRO_DEFAULTS.timeoutMin,
    maxAttempts: Number(r.maxAttempts) > 0 ? Number(r.maxAttempts) : RETRO_DEFAULTS.maxAttempts,
  }
}

/** 회고 대기 에픽 번호(오름차순) — 스토리 1건 이상 · 전부 done · 회고 줄이 있고 done 이 아님. */
export function epicsDueForRetro(sprintText = '') {
  const rows = parseSprint(sprintText)
  const due = []
  for (const line of sprintText.split('\n')) {
    const m = /^ {2}epic-(\d+)-retrospective: *([\w-]+)/.exec(line)
    if (!m || m[2] === 'done') continue
    const n = Number(m[1])
    const stories = rows.filter((r) => r.epic === n)
    if (stories.length && stories.every((r) => r.status === 'done')) due.push(n)
  }
  return [...new Set(due)].sort((a, b) => a - b)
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

export const retroDocPath = (art, n, today) => `${art}/epic-${n}-retro-${today}.md`

export function buildRetroPrompt(n, { today, art = '_bmad-output/implementation-artifacts' } = {}) {
  return [
    `/bmad-retrospective ${n}`,
    '',
    `[비대화형] 에픽 ${n} 회고를 사람 대화 없이 기록만으로 끝까지 진행하라. 승인/질문 없이 합리적 기본값으로. ⚠️ git commit·push 절대 금지. 코드·테스트·설정 파일은 고치지 않는다.`,
    '',
    '절차:',
    `1) 에픽 ${n} 의 스토리 파일(${art}/${n}-*.md)·epics.md 해당 절·Review Findings·Dev Agent Record·미룬 작업 원장에서 그 에픽 관련 줄을 읽는다. 사람 발언이 필요한 단계(팀 토론·질문)는 기록에서 근거를 찾아 요약으로 대신한다.`,
    `2) 회고 문서를 ${retroDocPath(art, n, today)} 에 쓴다 — 잘된 점 · 막힌 점(근거 = 스토리 키·파일) · 교훈 · 다음 에픽 준비 · 조치 항목 표(번호 · 무엇 · 근거 · 담당 = runner | human · 권장 시점).`,
    `3) sprint-status.yaml 에서 \`epic-${n}-retrospective:\` 값을 done 으로 바꾸고 줄 끝 주석에 「${today} 러너 회고 · 조치 N건(사람 M건)」을 적는다. 다른 줄은 건드리지 않는다.`,
    `4) 담당 = human 인 조치(제품 범위·운영 판단·데이터 삭제·외부 발송·비밀값 등)는 ${art}/DECISIONS-INBOX.md 의 H1 바로 아래에 \`## 🟡 회고 질문 — 에픽 ${n} (${today})\` 절을 열고 항목마다 「질문(쉬운 말 한 문장) / 추천안 / 근거 / 안 정하면 어떻게 되나」를 적는다. 결정은 하지 않는다.`,
    '5) 스토리·에픽 등재는 하지 않는다 — 조치 항목을 일감으로 바꾸는 일은 러너일감(runner-feed) 몫이다. 위 세 파일 밖은 쓰지 않는다.',
    `6) 근거가 없는 조치는 지어내지 않는다. 조치가 0건이면 문서에 「조치 0건」이라고 적는다.`,
  ].join('\n')
}

const norm = (p) => String(p).replaceAll('\\', '/').replace(/^\.\//, '')

/** 바뀐 파일 판정 — 허용 셋 밖이 하나라도 있으면 커밋하지 않는다. 회고 문서·상태표는 반드시 있어야 한다. */
export function judgeRetroChanges(files = [], { n, today, art = '_bmad-output/implementation-artifacts' } = {}) {
  const doc = norm(retroDocPath(art, n, today))
  const allowed = new Set([doc, norm(`${art}/sprint-status.yaml`), norm(`${art}/DECISIONS-INBOX.md`)])
  const changed = [...new Set(files.map(norm).filter(Boolean))]
  const outside = changed.filter((f) => !allowed.has(f))
  if (outside.length) return { ok: false, reason: 'outside-allowed', outside, files: changed }
  if (!changed.includes(doc)) return { ok: false, reason: 'no-retro-doc', files: changed }
  if (!changed.includes(norm(`${art}/sprint-status.yaml`))) return { ok: false, reason: 'sprint-not-updated', files: changed }
  return { ok: true, files: changed }
}

/** 실행 — 부수효과는 전부 주입(deps)으로 받아 시험이 실제 프로세스 없이 돈다.
 *  deps: readSprint() · readState() · writeState(s) · runWorker(prompt) → {code,timedOut} · changedFiles() → string[] · discard(files) · commit(files, msg) → {ok,sha?,error?}
 *  반환: { ran:false, why } | { ran:true, epic, ok, reason?, sha? } */
export function runEpicRetro({ cfg = {}, today, art = '_bmad-output/implementation-artifacts', dryRun = false, deps }) {
  const rc = retroConfig(cfg)
  if (!rc.enabled) return { ran: false, why: 'disabled' }
  if (dryRun) return { ran: false, why: 'dry-run' }
  const before = deps.changedFiles()
  if (before.length) return { ran: false, why: 'dirty-tree' } // 남의 잔여물과 섞지 않는다
  const due = epicsDueForRetro(deps.readSprint())
  const state = deps.readState() ?? {}
  const n = pickRetro(due, state, { today, maxAttempts: rc.maxAttempts })
  if (n == null) return { ran: false, why: due.length ? 'all-attempted' : 'none-due' }
  const s = state[String(n)] ?? {}
  state[String(n)] = { attempts: (s.attempts ?? 0) + 1, last: today }
  deps.writeState(state)
  const w = deps.runWorker(buildRetroPrompt(n, { today, art }), rc)
  const undo = (r) => { const f = deps.changedFiles(); if (f.length) deps.discard(f); return { ...r, discarded: f.length } }
  if (w.code !== 0) return undo({ ran: true, epic: n, ok: false, reason: w.timedOut ? 'worker-timeout' : `worker-exit-${w.code}` })
  const j = judgeRetroChanges(deps.changedFiles(), { n, today, art })
  if (!j.ok) return undo({ ran: true, epic: n, ok: false, reason: j.reason, outside: j.outside })
  const c = deps.commit(j.files, `chore(retro): 에픽 ${n} 회고 — 러너 비대화형 (${rc.model} · ${today})`)
  if (!c.ok) return undo({ ran: true, epic: n, ok: false, reason: `commit-failed: ${c.error ?? ''}` })
  state[String(n)] = { ...state[String(n)], doneAt: today, sha: c.sha }
  deps.writeState(state)
  return { ran: true, epic: n, ok: true, sha: c.sha }
}
