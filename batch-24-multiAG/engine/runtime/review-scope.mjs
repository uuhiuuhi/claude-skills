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

// ── 시험 전용 「적정성」 지적(2026-12-22 Baroos done 0건 판정 · 공통 원인) ──────────────────────────────────────────────
// 왜: 시험 파일만 가리키는 「변형 X 를 못 잡는다」·증거(로그) 형식 지적에도 리뷰어가 high + [5범주] 를 붙였고(가드 시험이 권한·배포 낱말을 담는다),
// 꼬리 이월(3차~)은 high·5범주 어휘·민감 경로(supabase/ · auth/ …)를 전부 유지해 한 번도 작동하지 않았다 — 라운드마다 변형 하나씩 더 요구되며 done 0.
// 무엇: 지적이 가리키는 경로가 **전부** 비제품(시험 파일·시험 폴더·증거 기록)이고 문구가 시험 적정성(변형 미검출·단언 약함·증거 형식)이면
// medium 으로 본다(꼬리 이월 대상 · Codex 경로는 승격·high 를 내린다).
// 경계(진짜 5범주는 놓치지 않는다): ① 제품 경로가 하나라도 섞이면 아님 ② 경로가 없으면 아님 ③ 시험 **자체가** 실제 피해를 내는 문구
// (비밀값 하드코딩·노출 · 운영 DB/주소 접속 · 실제 발송 · 남의 데이터 삭제·오염)면 아님 — 시험 파일이라도 high 유지.
const NON_PRODUCT_PATH_RES = [
  /(^|[/\\])(__tests__|__mocks__|tests?|e2e|specs?|test-utils)[/\\]/i, // (sol 6.2 H1) testing·fixtures 폴더는 제품에도 쓰여 뺐다
  /\.(test|spec|e2e)\.[cm]?[jt]sx?$/i,
  /\.test\.sql$/i,
  /_test\.(go|py|sql)$/i,
  /(^|[/\\])_bmad-output[/\\]/i,
  /\.log$/i,
]
// 제품 뿌리 — 이 아래는 파일 이름이 시험(*.test.* · *_test.*)일 때만 비제품이다(sol 6.2 H1: supabase/functions/testing/index.ts 는 배포되는 Edge Function).
const PRODUCT_ROOT_RE = /(^|[/\\])supabase[/\\](functions|migrations)[/\\]/i
const TEST_FILE_NAME_RE = /(\.(test|spec|e2e)\.[cm]?[jt]sx?|\.test\.sql|_test\.(go|py|sql))$/i
/** 비제품 경로(시험 파일·시험 폴더·증거 기록)인가 — `:줄` 꼬리는 떼고 본다. */
export const isNonProductPath = (p) => {
  const s = String(p ?? '').trim().replace(/:\d+(?::\d+)?$/, '')
  if (!s) return false
  if (PRODUCT_ROOT_RE.test(s)) return TEST_FILE_NAME_RE.test(s)
  return NON_PRODUCT_PATH_RES.some((re) => re.test(s))
}
export const TEST_ADEQUACY_RE = /(변형|뮤턴트|mutant|mutation|미검출|검출하지 못|검출 못|못 잡|잡지 못|놓친다|놓칠 수|여전히 통과|항상 통과|그대로 통과|단언이 약|약한 단언|느슨한 단언|증거|evidence|RED 로그|로그 파일|로그 형식|기록 형식|커버리지|coverage)/i
export const TEST_REAL_HARM_RE = new RegExp([
  '하드코딩', '평문', '유출',
  '노출된?\\s*(비밀|키|토큰|자격)',
  // 비밀값 낱말은 그 자체로 실제 피해 후보다(보수적) — 「토큰」만 흔한 낱말이라 노출 동사와 40자 안에 붙을 때만(sol 6.2 H2: 토큰 전체가 stdout 에 찍혀)
  '비밀값|secret|api[ _-]?key|service[_ -]?role|비밀번호|password|자격\\s*증명|credential|개인\\s*키|private[ _-]?key',
  '(토큰|token|쿠키|cookie|세션\\s*id|session[ _-]?id).{0,40}(찍|출력|노출|남는|남아|남긴|기록|로그|stdout|stderr|print|console|증거에)',
  '(찍|출력|노출|기록|로그|stdout|stderr|print|console).{0,40}(토큰|token|쿠키|cookie)',
  '(운영|프로덕션|production|\\bprod\\b)\\s*(DB|데이터베이스|database|주소|URL|ref|프로젝트|project|서버|환경|데이터)',
  '실제\\s*(고객|사용자|이메일|메일|문자|SMS|알림|발송|전송|결제|청구)',
  '실\\s?DB.{0,20}(삭제|DELETE|오염|덮어|지운|지워)',
  '(DELETE|DROP|TRUNCATE)\\b.{0,40}(다른|남의|공용|전체|모든|타인)',
  '(다른|남의|공용|타인).{0,40}(행|데이터|레코드|row).{0,20}(삭제|지운|지워|덮어|오염)',
].join('|'), 'i')
// 위치 표기 `[경로:줄]` · 백틱 경로 — pathTokens 가 못 뽑는 확장자 없는 파일(Dockerfile·Makefile)도 위치로 본다(sol 6.2 H3)
const LOC_REF_RE = /\[([^\]\s]+?):\d+(?::\d+)?\]|`([^`\s]+?)(?::\d+(?::\d+)?)?`/g
const locRefs = (t) => [...String(t ?? '').matchAll(LOC_REF_RE)].map((m) => m[1] ?? m[2]).filter((r) => r && (m => /[/\\.]/.test(m) || /^[A-Z][A-Za-z]*(file)?$/.test(m))(r))
/**
 * 시험 전용 적정성 지적인가(→ medium 취급). 순수.
 * @param {{paths?:string[], text?:string}} o paths = 지적이 가리키는 경로들(위치·본문 경로 토큰) · text = 지적 전문
 */
export function testOnlyAdequacy({ paths = [], text = '' } = {}) {
  const t = String(text ?? '')
  const ps = [...(paths ?? []), ...locRefs(t)].map((p) => String(p ?? '').trim()).filter(Boolean)
  if (!ps.length || !ps.every(isNonProductPath)) return false
  return TEST_ADEQUACY_RE.test(t) && !TEST_REAL_HARM_RE.test(t)
}

/** 2차 이상 재검수 지시 문단(Claude·Codex 공통 · 2026-12-22). */
export const RECHECK_RULE = '[재검토 규율 · 2차 이상] 앞선 라운드 기록을 먼저 읽는다. 이번 라운드의 finding(Patch/Decision)은 두 가지뿐이다 — ⓐ 직전 라운드 지적이 실제로 해소됐는가(안 고쳐졌으면 그 지적을 다시 낸다) ⓑ 직전 회수 변경분(이번 diff)이 만든 회귀 ⓒ 스토리 AC 항목을 직접 어기는 결함(AC 번호를 들 수 있는 것 · acVerdicts=fail). 그 밖의 새 지적은 Optional(기존 문제면 Defer)로 적는다 — 라운드마다 한 겹 더 깊게 파면 검토가 끝나지 않는다. 예외는 하나: 제품 코드·DB(마이그레이션·RLS·DB 함수)·Edge Function 경로의 실제 5범주 결함은 몇 차든 high + [5범주] 로 낸다.'
/** 시험 전용 지적 심각도 규칙(모든 라운드 · 2026-12-22). */
export const TEST_FINDING_RULE = '시험 전용 파일(*.test.* · tests/ · e2e/ · fixtures/)이나 증거 기록(로그·스토리 기록)만 가리키는 「변형 미검출·단언 약함·증거 형식」 지적은 medium 이하이고 [5범주] 를 붙이지 않는다 — [5범주] 는 제품·DB·Edge Function 경로의 결함에만 붙인다. 단 시험 자체가 실제 피해를 내면(비밀값 하드코딩·노출 · 운영 DB/주소 접속 · 실제 발송 · 남의 데이터 삭제·오염) 시험 파일이라도 high + [5범주] 다.'
