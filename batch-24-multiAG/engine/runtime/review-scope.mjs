// review-scope.mjs — 리뷰 diff 범위 좁히기(2026-10-02 실사고 · 5-18 리뷰에 4.20 의 ContractsPage 지적 · 4-18 리뷰에 1-53/2-18 의 티켓 화면 지적).
//
// 왜: 24시간 러너는 한 갈래(auto/<날짜>)에서 여러 스토리를 겹쳐 진행한다. 리뷰 diff(작업 트리 vs HEAD · 비면 baseline_commit..HEAD)에
// **다른 활성 스토리의 변경**(STOP 잔여물 보존 커밋 포함)이 섞이면 리뷰어가 엉뚱한 스토리에 지적을 붙이고, 그 스토리의 열린 Patch 가
// 줄지 않아 완료가 늦어진다.
// 무엇: 변경 파일 f 를 **뺀다** = (a) 이 스토리 File List 에 없고 (b) 경로에 이 스토리 키(4-21 · 4.21)가 없고 (c) 다른 활성 스토리의
// File List(또는 그 스토리 파일 자체)가 f 를 소유할 때뿐이다. 소유가 불분명한 파일은 남긴다(보수적).
// 이 모듈은 순수하다(파일·git 을 직접 읽지 않는다) — 호출부가 텍스트와 읽기 함수를 준다. 어떤 오류도 리뷰를 막지 않게 호출부가 감싼다(fail-open).
// ⚠️ 통합 게이트(landing · quality-gates 의 변경 범위)는 이 모듈을 쓰지 않는다 — 전체 범위 그대로다.

/** 범위 밖 지적 표식 — 리뷰어가 줄에 붙이고, 계수기(countOpenFindings · story-ledger.openFindings)는 이 표식 줄을 열린 지적으로 세지 않는다. */
export const FOREIGN_MARK = '[다른 스토리 소관:'
export const FOREIGN_MARK_RE = /\[다른 스토리 소관:/
// (O3 최종 · 2026-12-23) 엔진이 만든 AC 실패 항목 — 표식·소유와 관계없이 이관·이월 대상에서 항상 뺀다(AC 실패는 고쳐질 때까지 열린 high)
export const ENGINE_AC_RE = /\(엔진 기재 · AC 실패/
/** 엔진 기재 줄에 옮겨 적는 리뷰어 문구의 이관 표식을 무력화한다(「[다른 스토리 소관:」 → 「[다른 스토리 소관 언급:」). */
export const neutralizeForeignMark = (s) => String(s ?? '').replace(/\[다른 스토리 소관:/g, '[다른 스토리 소관 언급:')

const INACTIVE = new Set(['done', 'backlog', 'deferred'])
const normPath = (p) => String(p ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '')

/**
 * 스토리 md 의 File List 절(들) → 경로 배열. 절이 없으면 null.
 * `## File List` · `### File List` · `#### File List (설명)` 를 받는다. 항목 = `- `/`* ` 줄(체크박스 허용) — 백틱이 있으면 첫 백틱 안,
 * 없으면 첫 낱말(끝의 설명 괄호·구두점 제거). `\` → `/`. 절은 다음 헤딩에서 끝난다 · 펜스 안 줄은 무시.
 */
export function parseFileListLoose(md) {
  const lines = String(md ?? '').split(/\r?\n/)
  let inList = false, inFence = false, found = false
  const out = []
  for (const line of lines) {
    if (/^ {0,3}(`{3,}|~{3,})/.test(line)) { inFence = !inFence; continue }
    if (inFence) continue
    if (/^ {0,3}#{1,6}[ \t]/.test(line)) {
      inList = /^ {0,3}#{2,4}[ \t]+File List\b/i.test(line)
      if (inList) found = true
      continue
    }
    if (!inList) continue
    const b = /^\s*[-*+]\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(line)
    if (!b) continue
    const code = /`([^`]+)`/.exec(b[1])
    let raw = code ? code[1] : b[1].split(/[\s(]/)[0]
    raw = normPath(raw.replace(/\s*\([^)]*\)\s*$/, '').replace(/[,;:]+$/, ''))
    if (raw && !raw.startsWith('~~')) out.push(raw)
  }
  return found ? [...new Set(out)] : null
}

const globToRe = (g) => new RegExp('^' + g.split(/(\*\*\/|\*\*|\*|\?)/).map((part) => {
  if (part === '**/') return '(?:.*/)?'
  if (part === '**') return '.*'
  if (part === '*') return '[^/]*'
  if (part === '?') return '[^/]'
  return part.replace(/[.+^${}()|[\]\\]/g, '\\$&')
}).join('') + '$')

/** File List 항목이 파일을 덮는가 — 정확 일치 · 디렉터리 접두(`src/feature/` 또는 `src/feature`) · 단순 글롭(`*`·`**`·`?`). */
export function entryMatches(entry, file) {
  const e = normPath(entry), f = normPath(file)
  if (!e || !f) return false
  if (/[*?]/.test(e)) { try { return globToRe(e).test(f) } catch { return false } }
  const dir = e.replace(/\/+$/, '')
  return f === dir || f.startsWith(dir + '/')
}

/** 스토리 키의 번호 부분(`4-21-contract` → ['4','21']) — 없으면 null. */
export function storyNumber(key) {
  const m = /^(\d+)[-.](\d+)/.exec(String(key ?? '').replace(/^.*[\\/]/, ''))
  return m ? [m[1], m[2]] : null
}

/** 경로에 스토리 번호(4-21 · 4.21 · 4_21)가 들어 있는가 — 14-21·4-210·1.4.21 같은 이웃 숫자는 아니다. */
export function pathHasStoryKey(file, key) {
  const n = storyNumber(key)
  if (!n) return false
  return new RegExp('(?<![\\d.])' + n[0] + '[-._]' + n[1] + '(?!\\d)').test(normPath(file))
}

const sameStory = (a, b) => {
  if (!a || !b) return false
  if (a === b) return true
  const x = storyNumber(a), y = storyNumber(b)
  return Boolean(x && y && x[0] === y[0] && x[1] === y[1])
}

/** sprint-status.yaml → [{key, status}] (스토리 키 행만 · 같은 키가 두 번이면 마지막 행). */
export function parseSprintRows(text) {
  const rows = new Map()
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^\s{2,}(\d+-\d+[^\s:]*)\s*:\s*([A-Za-z][A-Za-z-]*)/.exec(line) // 키 본문은 한글 등 비 ASCII 가 보통이다(2026-10-03 실사고: ASCII 한정 → 행 0 → 범위 안 좁혀짐)
    if (m) rows.set(m[1], { key: m[1], status: m[2].toLowerCase() })
  }
  return [...rows.values()]
}

/** 다른 활성 스토리(done/backlog/deferred 아님 · 자기 자신 제외)의 소유 목록 [{key, entries}]. 스토리 파일이 없거나 File List 가 없으면 건너뛴다. */
export function activeOwners({ sprintText, story = '', ownKey = '', readStory }) {
  const owners = []
  for (const { key, status } of parseSprintRows(sprintText)) {
    if (INACTIVE.has(status)) continue
    if (sameStory(key, ownKey) || sameStory(key, story)) continue
    let r
    try { r = readStory(key) } catch { r = null } // 한 스토리를 못 읽어도 그 스토리만 건너뛴다(소유 불분명 = 남긴다)
    if (!r || r.text == null) continue
    const entries = parseFileListLoose(r.text) ?? []
    if (r.file) entries.push(normPath(r.file)) // 그 스토리의 md 자체도 그 스토리 소유다
    if (entries.length) owners.push({ key: r.key ?? key, entries })
  }
  return owners
}

/** 파일을 소유한 다른 활성 스토리 키(여럿이면 `, ` 로 잇는다) — 없으면 ''. */
export function ownerOfPath(owners, file) {
  return (owners ?? []).filter((o) => o.entries.some((e) => entryMatches(e, file))).map((o) => o.key).join(', ')
}

/**
 * 리뷰 범위 판정(순수).
 * @param {{files:string[], story?:string, ownKey?:string, ownText?:string|null, sprintText?:string|null, readStory:(key:string)=>({key?:string,file?:string,text:string}|null)}} o
 * @returns {{kept:string[], excludedByOwner:{file:string, owner:string}[], owners:{key:string, entries:string[]}[], fallback:string|null}}
 *   fallback = 좁히지 않은 이유(sprint-status 없음 · 스토리 파일 없음) — 이때 kept = 입력 전체.
 */
export function computeReviewScope({ files = [], story = '', ownKey = '', ownText = null, sprintText = null, readStory, ownOnly = false }) {
  const all = [...files]
  if (sprintText == null) return { kept: all, excludedByOwner: [], excludedOutside: [], owners: [], fallback: 'sprint-status 없음' }
  if (ownText == null) return { kept: all, excludedByOwner: [], excludedOutside: [], owners: [], fallback: '스토리 파일 없음' }
  const own = parseFileListLoose(ownText) ?? []
  const owners = activeOwners({ sprintText, story, ownKey, readStory })
  // ownOnly = 이미 커밋된 라운드(baseline_commit..HEAD). 그 사이 같은 갈래에 쌓인 done 스토리 커밋까지 들어와 「소유 불분명 = 남긴다」가
  // 수백 파일이 된다(2026-11-12 7-23 마감 재검수 — 573커밋 · 251파일 · 열람 근거 5/251 → T6 STOP). 자기 File List 가 있으면
  // 그 밖 파일은 소유자가 없어도 뺀다. File List 가 비면 종전(보수적)대로 남긴다.
  const strict = ownOnly && own.length > 0
  const kept = [], excludedByOwner = [], excludedOutside = []
  for (const f of all) {
    if (own.some((e) => entryMatches(e, f)) || pathHasStoryKey(f, ownKey) || pathHasStoryKey(f, story)) { kept.push(f); continue }
    const owner = ownerOfPath(owners, f)
    if (owner) excludedByOwner.push({ file: f, owner })
    else if (strict) excludedOutside.push(f)
    else kept.push(f)
  }
  return { kept, excludedByOwner, excludedOutside, owners, strict, fallback: null }
}

/** computeReviewScope 의 fail-open 판 — 어떤 오류도 리뷰를 막지 않는다: 전체 범위 + warn 1회. */
export function safeReviewScope(args, warn = () => {}) {
  try {
    return computeReviewScope(args)
  } catch (e) {
    warn(`리뷰 범위 좁히기 실패(${e?.message ?? e}) — 종전 전체 범위로 리뷰한다`)
    return { kept: [...(args?.files ?? [])], excludedByOwner: [], excludedOutside: [], owners: [], fallback: '오류' }
  }
}

/** 러너 엔진 사본(tools/auto/** · 런타임 핀이 지키는 도구)인가 — 스토리 코드가 아니므로 리뷰 범위에서 뺀다.
 *  2026-10-06 Inspectir 실사고: baseline..HEAD 범위에 사람이 넣은 엔진 변경이 섞여 Claude 리뷰가 「무관한 엔진 파일을 안 읽었다」로
 *  열람 근거 미달(24-11 11/14 · 24-8 4/36) → 완료 차단. 프로젝트 소유 quality.config.json 은 예외(runtime-pin PROJECT_OWNED 와 같은 잣대). */
export function isRunnerToolingPath(file) {
  const p = String(file ?? '').replace(/\\/g, '/')
  // 2026-11-18 baroone 14-7 실사고: 실행 전용 클론 표식(.auto-batch-worktree)이 .gitignore 에 없는 프로젝트에서는 미추적 변경으로 잡혀
  // Claude 리뷰의 필수 열람 목록에 들었다(열람 근거 미달 5/6 → 완료 차단). 표식도 러너 소유물이다(worktree-refresh·run-night 의 예외와 같은 잣대).
  if (p === '.auto-batch-worktree') return true
  return p.startsWith('tools/auto/') && p !== 'tools/auto/quality.config.json'
}

/** 공용 기록 문서인가 — 필수 「파일별 열람」 목록에서만 뺀다(변경 내용은 필수 diff 파일 안에 그대로 있다).
 *  _bmad-output/** (자기 스토리 파일 제외) · 루트 CLAUDE.md · AGENTS.md.
 *  2026-10-06 Inspectir 24-11: Fable 이 코드·스토리·diff 는 다 읽고 이 문서들(650KB 원장 포함)만 건너뛰어 열람 근거 6/11 미달 → 완료 차단. */
export function isSharedDocPath(file, ownStoryFile = '') {
  const norm = (v) => String(v ?? '').split(String.fromCharCode(92)).join('/')
  const p = norm(file)
  if (p && p === norm(ownStoryFile)) return false
  return p.startsWith('_bmad-output/') || p === 'CLAUDE.md' || p === 'AGENTS.md'
}
/** unified diff 에서 drop(path) 가 참인 파일 절을 본문째 들어내고 표식 한 줄만 남긴다(명령줄 길이와 무관 — pathspec 대신 본문 단계). */
export function dropFileSections(diff, drop, label = (p) => `[리뷰 범위 밖 — 다른 활성 스토리 소유: ${p}]`) {
  const text = String(diff ?? '')
  if (!text) return text
  const unwrap = (s) => s.replace(/^"|"$/g, '').replace(/^[ab]\//, '')
  const out = []
  let skipping = false
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const rest = line.slice('diff --git '.length)
      const cut = Math.max(rest.lastIndexOf(' b/'), rest.lastIndexOf(' "b/'))
      const a = unwrap(cut >= 0 ? rest.slice(0, cut) : rest)
      const b = unwrap(cut >= 0 ? rest.slice(cut + 1) : rest)
      skipping = Boolean(drop(a) || drop(b))
      out.push(skipping ? label(b || a) : line)
      continue
    }
    if (!skipping) out.push(line)
  }
  return out.join('\n')
}

const listExcluded = (excluded, max = 40) => {
  const shown = excluded.slice(0, max).map((e) => `${e.file}(${e.owner})`).join(', ')
  return excluded.length > max ? `${shown} 외 ${excluded.length - max}건` : shown
}

/** run-summary 한 줄 */
export const summarizeExcluded = (excluded) => `리뷰 범위 밖 ${excluded.length}건 — 다른 활성 스토리 소유: ${listExcluded(excluded)}`

/**
 * 리뷰 지시문 문단(claude prompts.review · codex codexReviewPrompt 공용).
 * @param {{file:string, owner:string}[]} excluded
 * @param {{codex?:boolean}} o codex = JSON 출력이라 표식을 title 맨 앞에 붙이게 한다
 */
export function foreignScopeBrief(excluded = [], { codex = false } = {}) {
  const where = codex ? '그 finding 의 title 맨 앞에' : '그 줄에'
  const head = `[리뷰 범위 · 2026-10-02] 변경 파일 목록 밖 파일에서 발견한 문제는 ${where} \`${FOREIGN_MARK} <경로>]\` 를 붙여 **별도 줄로 분리**하라 — 그 줄은 이 스토리의 Patch 로 세지 않고 엔진이 소유 스토리 몫으로 이관한다(지적을 없애지는 않는다 · 이월 금지 5범주도 기록은 그대로 남는다).`
  return excluded.length ? `${head} 다른 활성 스토리 소유로 제외된 파일 목록: ${listExcluded(excluded)}` : head
}

// ── 경로 토큰(review-tail 에서 옮김 · 2026-12-22 — codex.mjs 도 쓰도록. review-tail 은 그대로 다시 내보낸다) ──────────────
// 허용 문자(유니코드 글자·숫자·_ . - / \)의 연속을 **한 번의 선형 스캔**으로 자른 뒤(Codex 2차 M1: 구분자 없는 4만 자에서 1.9초 → 선형),
// ① 구분자(/ 또는 \)가 든 것은 경로 ② 구분자 없는 점 토큰은 **위치 표기 안([…]·백틱)** 이거나 점파일(.env)이거나 알려진 파일 확장자일 때만 경로다 —
// `notifications.length`·`session.duration` 같은 산문 멤버식은 경로가 아니다(Codex 2차 M2). 따옴표·괄호·백틱은 문자 클래스 밖이라 자동 제외(1차 M3).
const RUN_RE = /[\p{L}\p{N}_.\-/\\]+/gu
const FILE_EXT_RE = /^(?:[cm]?[jt]sx?|sql|toml|jsonc?|ya?ml|md|env|sh|ps1|bat|cmd|py|rb|go|rs|java|kt|cs|php|tsv|csv|txt|html?|css|scss|svg|pem|key|crt|cer|p12|pfx|lock|cfg|ini|conf|properties|xml|gradle|dockerfile)$/i
export function pathTokens(text) {
  const src = String(text); const out = []
  for (const m of src.matchAll(RUN_RE)) {
    const raw = m[0]; const s = raw.replace(/[.,;:]+$/, '')
    if (s.length < 2 || /^\.{1,2}$/.test(s)) continue
    if (/[/\\]/.test(s)) { out.push(s); continue }
    const dot = s.lastIndexOf('.'); if (dot < 0) continue
    const before = src[m.index - 1] ?? '', after = src[m.index + raw.length] ?? ''
    const inRef = before === '[' || before === '`' || after === ']' || after === '`'
    if (inRef || s.startsWith('.') || FILE_EXT_RE.test(s.slice(dot + 1))) out.push(s)
  }
  return out
}

// ── 5범주 보호 판정 공용(2026-12-23 sol 6.2 재확인 H3 — review-tail 에서 옮김 · Codex 승격도 같은 판정을 쓰게) ──────────────
/** 리뷰어 표식 [5범주]([guard]·[no-defer] 동의어) — 있으면 심각도 무관 유지. */
export const GUARD_TAG_RE = /\[(5범주|guard|no-defer)\]/i
/** 경로 보호: 지적이 가리키는 파일 경로가 민감 영역이면 문구와 무관하게 유지(엔진 기본 + autonomy.noDeferPaths). */
export const NO_DEFER_PATH_DEFAULT_RE = /(^|[/\\])(supabase|migrations?|auth|login|session|rls|polic(?:y|ies)|permissions?|roles?|billing|invoices?|payments?|charges?|청구|결제|vault|notify|notifications?|outbox|mail|sms|telegram|webhooks?|dispatch|deploy|wrangler|workflows|backup|restore|purge|secrets?|credentials?)(?=[/\\.\-_]|$)|(^|[/\\])\.env(?:\.|$)|\.(?:sql|pem|key)$/i
export function buildNoDeferPathRes(extra = []) {
  const res = [NO_DEFER_PATH_DEFAULT_RE]
  for (const s of Array.isArray(extra) ? extra : []) { try { res.push(new RegExp(String(s), 'i')) } catch { /* 잘못된 정규식은 무시(설정 오류가 밤을 세우지 않게) */ } }
  return res
}
/** 지적이 가리키는 경로(경로 토큰 + 위치 표기 + 추가 경로) 중 민감 경로가 있는가. */
export const pathGuarded = (text, res = [NO_DEFER_PATH_DEFAULT_RE], extraPaths = []) =>
  [...pathTokens(text), ...locRefs(text), ...extraPaths].some((p) => res.some((re) => re.test(String(p))))

// (2026-12-23 sol 6.2 재확인 · O3 「확실할 때만 낮춘다」) 엔진이 「시험 전용 적정성 지적」을 스스로 medium 으로 낮추던 기능(testOnlyAdequacy)은 뺐다 —
// 파일 이름·문구만으로는 시험 파일이 실제 배포 경로에 쓰이는지·피해가 있는지 확실히 가를 수 없었다(H1·H2 재발). 시험 지적 심각도는
// 리뷰어 지시문(TEST_FINDING_RULE)만 맡고, 엔진은 리뷰어가 적은 high·[5범주] 를 그대로 둔다.
// 위치 표기 `[경로:줄]` · 백틱 경로 — pathTokens 가 못 뽑는 확장자 없는 파일(Dockerfile·Makefile)도 위치로 본다(sol 6.2 H3)
const LOC_REF_RE = /\[([^\]\s]+?):\d+(?::\d+)?\]|`([^`\s]+?)(?::\d+(?::\d+)?)?`/g
// (2026-12-23 sol 6.2 재확인 H3) `[deploy-guard:25]` 처럼 소문자·확장자 없는 이름도 `[…:줄]` 위치 표기면 경로다(형태 무관) · 백틱은 산문 코드와 섞이므로 구분자·점·대문자 파일명·`:줄` 이 있을 때만
const locRefs = (t) => [...String(t ?? '').matchAll(LOC_REF_RE)].map((m) => m[1] != null ? m[1] : (m[2] && (/[/\\.]/.test(m[2]) || /^[A-Z][A-Za-z]*(file)?$/.test(m[2]) || /:\d+/.test(m[0])) ? m[2] : '')).filter(Boolean)

/**
 * (O3 최종 · 2026-12-23) 전체 범위(기준점..워킹트리) 리뷰 diff 판정 — 순수.
 * tracked = 기준점..워킹트리 추적 파일 diff · untracked = 새 미추적 파일 전문 · worktree = 워킹트리 vs HEAD diff(폴백 후보).
 * 조회가 모두 성공했다는 전제(git 실패는 호출부가 따로 불완전 처리). 추적 차이가 0 이어도 새 파일 전문이 있으면 그것이 전체 범위다(불완전 아님).
 * 전체 범위가 아무것도 못 봤는데 워킹트리엔 변경이 있을 때만 불완전(diff=null → 호출부가 종전 폴백을 쓴다).
 */
export function fullRangeVerdict({ tracked = '', untracked = '', worktree = '' } = {}) {
  if (String(tracked).trim()) return { diff: String(tracked) + String(untracked), incomplete: false }
  if (String(untracked).trim()) return { diff: String(untracked), incomplete: false }
  return { diff: null, incomplete: Boolean(String(worktree).trim()) }
}

/**
 * (O3 최종 · 2026-12-23) 불완전 리뷰(전체 범위를 못 봄)가 남긴 라운드를 **정규 회차 밖**으로 돌린다 — 순수.
 * before 에 없던 라운드 헤딩(「Review Findings …」)만 「Incomplete Review …」로 바꿔 회차 셈(countReviewRounds)·상한에서 빼고,
 * 그 블록의 「✅ Clean review」 줄은 부분 리뷰 표기로 바꾼다(완료 근거처럼 보이지 않게). 지적 줄은 그대로 둔다(찾은 결함은 버리지 않는다).
 */
export function markIncompleteRounds(before, after) {
  const prev = new Set(String(before ?? '').split(/\r?\n/))
  const text = String(after ?? '')
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  let inNew = 0 // 새 불완전 블록의 헤딩 깊이(0 = 밖)
  for (let i = 0; i < lines.length; i++) {
    const h = /^( {0,3})(#{1,6})([ \t]+)(.*)$/.exec(lines[i])
    if (h) {
      const depth = h[2].length
      if (inNew && depth <= inNew) inNew = 0
      const round = /^Review Findings([ \t]*[—–\-:·(].*)$/.exec(h[4])
      if (round && depth >= 2 && depth <= 4 && !prev.has(lines[i])) {
        lines[i] = h[1] + h[2] + h[3] + 'Incomplete Review' + round[1] + ' — 리뷰 대기 · 전체 범위를 못 봐 회차·완료 근거에서 뺌'
        inNew = depth
      }
      continue
    }
    if (inNew && /^\s*- ✅ Clean review/.test(lines[i])) lines[i] = '- ⏳ 부분 리뷰 — 발견 0건이지만 전체 범위를 못 봐 완료 근거로 쓰지 않는다(리뷰 대기)'
  }
  return lines.join(nl)
}

/** 2차 이상 재검수 지시 문단(Claude·Codex 공통 · 2026-12-22). */
export const RECHECK_RULE = '[재검토 규율 · 2차 이상] 앞선 라운드 기록을 먼저 읽는다. 이번 라운드의 finding(Patch/Decision)은 세 가지뿐이다 — ⓐ 직전 라운드 지적이 실제로 해소됐는가(안 고쳐졌으면 그 지적을 다시 낸다) ⓑ 직전 리뷰 뒤 바뀐 코드(회수 변경)가 만든 회귀 ⓒ 스토리 AC 항목을 직접 어기는 결함(AC 번호를 들 수 있는 것 · acVerdicts=fail). 그 밖의 새 지적은 Optional(기존 문제면 Defer)로 적는다 — 라운드마다 한 겹 더 깊게 파면 검토가 끝나지 않는다. 예외는 하나: 제품 코드·DB(마이그레이션·RLS·DB 함수)·Edge Function 경로의 실제 5범주 결함은 몇 차든 high + [5범주] 로 낸다.'
/** 시험 전용 지적 심각도 규칙(모든 라운드 · 2026-12-22). */
export const TEST_FINDING_RULE = '시험 전용 파일(*.test.* · tests/ · e2e/ · fixtures/)이나 증거 기록(로그·스토리 기록)만 가리키는 「변형 미검출·단언 약함·증거 형식」 지적은 medium 이하이고 [5범주] 를 붙이지 않는다 — [5범주] 는 제품·DB·Edge Function 경로의 결함에만 붙인다. 단 시험 자체가 실제 피해를 내면(비밀값 하드코딩·노출 · 운영 DB/주소 접속 · 실제 발송 · 남의 데이터 삭제·오염) 시험 파일이라도 high + [5범주] 다.'
