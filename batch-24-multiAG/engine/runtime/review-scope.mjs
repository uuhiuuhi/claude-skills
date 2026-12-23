// review-scope.mjs — 리뷰 diff 범위 좁히기(2026-10-02 실사고 · 5-18 리뷰에 4.20 의 ContractsPage 지적 · 4-18 리뷰에 1-53/2-18 의 티켓 화면 지적).
//
// 왜: 24시간 러너는 한 갈래(auto/<날짜>)에서 여러 스토리를 겹쳐 진행한다. 리뷰 diff(작업 트리 vs HEAD · 비면 baseline_commit..HEAD)에
// **다른 활성 스토리의 변경**(STOP 잔여물 보존 커밋 포함)이 섞이면 리뷰어가 엉뚱한 스토리에 지적을 붙이고, 그 스토리의 열린 Patch 가
// 줄지 않아 완료가 늦어진다.
// 무엇: 변경 파일 f 를 **뺀다** = (a) 이 스토리 File List 에 없고 (b) 경로에 이 스토리 키(4-21 · 4.21)가 없고 (c) 다른 활성 스토리의
// File List(또는 그 스토리 파일 자체)가 f 를 소유할 때뿐이다. 소유가 불분명한 파일은 남긴다(보수적).
// 이 모듈은 순수하다(파일·git 을 직접 읽지 않는다) — 호출부가 텍스트와 읽기 함수를 준다. 어떤 오류도 리뷰를 막지 않게 호출부가 감싼다(fail-open).
// ⚠️ 통합 게이트(landing · quality-gates 의 변경 범위)는 이 모듈을 쓰지 않는다 — 전체 범위 그대로다.

/** 범위 밖 지적 표식 — 리뷰어가 줄에 붙이고, 계수기(countOpenFindings · story-ledger.openFindings)는 이 표식 줄을 열린 지적으로 세지 않는다.
 *  (2026-12-23) 중요 지적(high·5범주·AC 위반)은 이 표식을 떼어 찾은 스토리의 보통 지적으로 둔다 — review-tail.keepImportantFindings. */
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

/** File List 절에 경로를 더한다(이미 덮인 경로는 뺀다 · 순수) — 범위 밖 파일을 고칠 스토리가 그 파일을 자기 것으로 적어야 병렬 겹침 판정(편성기·러너)과
 *  다음 리뷰 범위에 들어간다. 절이 없거나 비어 있으면 그대로 둔다(파일을 모르는 스토리 = 병렬 금지라는 뜻이 유지된다). */
export function addFileListPaths(md, paths) {
  const own = parseFileListLoose(md) ?? []
  const add = [...new Set(paths)].filter((p) => !own.some((e) => entryMatches(e, p)))
  if (!own.length || !add.length) return String(md ?? '')
  const nl = md.includes('\r\n') ? '\r\n' : '\n', lines = md.split(/\r?\n/)
  let inFence = false, at = -1
  for (let i = 0, inList = false; i < lines.length && at < 0; i++) {
    if (/^ {0,3}(`{3,}|~{3,})/.test(lines[i])) inFence = !inFence
    else if (!inFence && /^ {0,3}#{1,6}[ \t]/.test(lines[i])) inList = /^ {0,3}#{2,4}[ \t]+File List\b/i.test(lines[i])
    else if (!inFence && inList && /^\s*[-*+]\s+\S/.test(lines[i])) at = i
  }
  lines.splice(at, 0, ...add.map((p) => `- \`${p}\` — 범위 밖 중요 지적(이 스토리가 고친다)`))
  return lines.join(nl)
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

const AC_SRC = '(?:(?<![A-Za-z0-9])AC(?:[ \\t]*-?[ \\t]*\\d+)?(?![A-Za-z])|합격[ ]?조건|수용[ ]?(?:기준|조건)|acceptance criteri(?:a|on))'
const AC_RE = new RegExp(AC_SRC, 'i')
const AC_FAIL_RE = new RegExp(AC_SRC + '\\s*(?:의|가|이|을|를|은|는|=|:)?\\s*(?:실패|fail)', 'i')
const VIOLATION_RE = /위반|미충족|미달|어긋|어긴|깨(?:진|지|뜨|졌)|(?:충족|만족|보장|준수)[가-힣]*\s*(?:못|않|안)|지키지\s*(?:못|않)|violat|\bunmet\b|fails?\b|not (?:met|satisf)/i
const NOT_VIOLATION_RE = /(?:위반|미충족|실패)(?:은|는|이|가|도)?\s*(?:아니|아님|아닌|없)|영향\s*없/g
/** 지적 전문이 **이 스토리의** 합격 조건(AC) 위반이라고 적었는가 — 한 문장 안에 AC 와 위반 표현이 함께 있을 때만.
 *  다른 스토리 번호를 앞에 붙인 AC(「21-1 의 AC-2」)는 그 스토리 것이라 뺀다. */
export function violatesOwnAc(text, ownKey = '') {
  const own = storyNumber(ownKey)
  return String(text ?? '').split(/(?<=[가-힣])\.\s|\r?\n|[;。]/).some((raw) => {
    const s = raw.replace(NOT_VIOLATION_RE, ' ')
      .replace(/(?<![\d.-])(\d+)[-.](\d+)(?:\s*(?:번|스토리))?(?:\s*의)?\s*AC(?:\s*-?\s*\d+)?/gi, (m, a, b) => (!own || (a === own[0] && b === own[1]) ? m : ' '))
    return AC_FAIL_RE.test(s) || (AC_RE.test(s) && VIOLATION_RE.test(s))
  })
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
  const head = `[리뷰 범위 · 2026-10-02] 변경 파일 목록 밖 파일에서 발견한 문제는 ${where} \`${FOREIGN_MARK} <경로>]\` 를 붙여 **별도 줄로 분리**하라 — medium·low 는 이 스토리의 Patch 로 세지 않고 엔진이 소유 스토리 몫으로 이관한다(지적을 없애지는 않는다). high·이월 금지 5범주·이 스토리 AC 위반은 넘기지 않고 이 스토리가 고친다 — 심각도를 반드시 적어라(없으면 중요한 것으로 본다).`
  return excluded.length ? `${head} 다른 활성 스토리 소유로 제외된 파일 목록: ${listExcluded(excluded)}` : head
}
