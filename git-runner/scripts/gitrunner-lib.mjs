// 깃러너 도우미 — 배포 요청서(JSON) 읽기·검사 · 마이그레이션 묶음(apply-prod.sql) 만들기 · 교체 대상 찾기.
// 사용(부르는 쪽 = gitrunner.sh):
//   node gitrunner-lib.mjs validate <요청.json>            → 문제 줄 출력 · 문제 있으면 exit 1
//   node gitrunner-lib.mjs get <요청.json> <키>            → 값 출력(배열은 줄마다)
//   node gitrunner-lib.mjs replaced <a.sql> …              → 「function 이름」「view 이름」 줄(교체 전 정의를 떠 둘 대상) · 유일 색인이면 「unique 파일」
//   node gitrunner-lib.mjs build-apply <출력.sql> <묶음이름> <a.sql> …  → begin · 이미 적용 검사 · 파일 통째 · 장부 기록 · commit
//   node gitrunner-lib.mjs result <요청.json> <결과.json> <상태> <한 줄> [키=값 …]  → 결과 파일 쓰기(요청 내용 + 상태)
//   C안(👤 2026-11-29): db-plan · widen-sql · widen-check · label-only · unique-plan · count-of — 아래 각 명령 주석
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'

const [cmd, ...args] = process.argv.slice(2)
const SHA = /^[0-9a-f]{40}$/
const read = (p) => JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, ''))

if (cmd === 'validate') {
  const r = read(args[0]); const bad = []
  for (const k of ['id', 'requester', 'branch', 'commit', 'summary', 'checks', 'rollback']) if (!r[k] || typeof r[k] !== 'string') bad.push(`필수 칸 없음: ${k}`)
  if (r.commit && !SHA.test(r.commit)) bad.push('commit 은 40자리 커밋 번호')
  if (r.base && !SHA.test(r.base)) bad.push('base 는 40자리 커밋 번호')
  if (r.branch && !/^auto\//.test(r.branch)) bad.push('branch 는 auto/ 로 시작')
  if (r.db && !Array.isArray(r.db.files)) bad.push('db.files 는 배열')
  if (r.db?.files?.length && (!r.db.compat || !r.db.access)) bad.push('DB 파일이 있으면 db.compat(ⓖ 지금 화면이 그대로 도는 이유)·db.access(ⓗ 누가 읽고 실행) 필수')
  if (r.businessImpact != null && (typeof r.businessImpact !== 'string' || !r.businessImpact.trim())) bad.push('businessImpact 는 업무 영향 한 줄(글자)')
  for (const b of bad) console.log(b)
  process.exit(bad.length ? 1 : 0)
}

if (cmd === 'get') {
  const r = read(args[0]); let v = r
  for (const k of args[1].split('.')) v = v?.[k]
  if (v == null) process.exit(0)
  console.log(Array.isArray(v) ? v.join('\n') : typeof v === 'object' ? JSON.stringify(v) : String(v))
  process.exit(0)
}

// 주석·문자열 대충 걷어 내기(판정용 — 정본 판정은 tools/ops/additive-check.mjs)
/**
 * SQL 훑기(문자열·큰따옴표 이름·달러 인용을 안다 · astra r1): 주석 제거 · 달러 인용 본문은 `$$` 로 접기 · 최상위 `;` 로 문장 나누기.
 * 문자열·이름은 그대로 둔다. 닫히지 않은 따옴표·주석은 끝까지 그 안으로 본다(그 뒤 문장을 만들지 않는다 = 아래 판정이 「읽지 못함」).
 */
export function sqlStatements(text) {
  const out = []
  let cur = ''
  let i = 0
  const n = text.length
  while (i < n) {
    const c = text[i]
    if (c === '-' && text[i + 1] === '-') { const j = text.indexOf('\n', i); i = j === -1 ? n : j; continue }
    if (c === '/' && text[i + 1] === '*') {
      let depth = 1; let j = i + 2
      while (j < n && depth > 0) { if (text[j] === '/' && text[j + 1] === '*') { depth += 1; j += 2 } else if (text[j] === '*' && text[j + 1] === '/') { depth -= 1; j += 2 } else j += 1 }
      cur += ' '; i = j; continue
    }
    if (c === "'" || c === '"') {
      let j = i + 1
      while (j < n) { if (text[j] === c) { if (text[j + 1] === c) { j += 2; continue } break } j += 1 }
      cur += text.slice(i, j + 1); i = j + 1; continue
    }
    if (c === '$') {
      const t = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i, i + 66))
      if (t && !/[A-Za-z0-9_]/.test(text[i - 1] ?? '')) {
        const close = text.indexOf(t[0], i + t[0].length)
        cur += '$$'; i = close === -1 ? n : close + t[0].length; continue
      }
    }
    if (c === ';') { out.push(cur); cur = ''; i += 1; continue }
    cur += c; i += 1
  }
  out.push(cur)
  return out.filter((x) => x.trim())
}
const strip = (s) => sqlStatements(s).join(';')

if (cmd === 'replaced') {
  for (const f of args) {
    const s = strip(readFileSync(f, 'utf8'))
    for (const m of s.matchAll(/create\s+or\s+replace\s+function\s+("?[\w]+"?\.)?"?(\w+)"?/gi)) console.log(`function ${(m[1] ?? 'public.').replace(/"/g, '')}${m[2]}`)
    for (const m of s.matchAll(/create\s+or\s+replace\s+view\s+("?[\w]+"?\.)?"?(\w+)"?/gi)) console.log(`view ${(m[1] ?? 'public.').replace(/"/g, '')}${m[2]}`)
    if (/create\s+unique\s+index/i.test(s)) console.log(`unique ${basename(f)}`)
  }
  process.exit(0)
}

if (cmd === 'build-apply') {
  const [out, bundle, ...files] = args
  const metas = files.map((f) => {
    const m = /^(\d{14})_(.+)\.sql$/.exec(basename(f))
    if (!m) { console.error(`파일 이름이 <14자리>_<이름>.sql 이 아님: ${f}`); process.exit(1) }
    return { f, version: m[1], name: m[2] }
  })
  const q = (s) => s.replace(/'/g, "''")
  const lines = [
    `-- 운영 적용 묶음 · ${bundle} · 깃러너 자동 · 한 트랜잭션(하나라도 실패하면 전부 되돌아간다)`,
    'begin;',
    'do $gitrunner_guard$ begin',
    `  if exists (select 1 from supabase_migrations.schema_migrations where version in (${metas.map((m) => `'${m.version}'`).join(',')})) then`,
    "    raise exception '이미 적용된 판이 있습니다 — 중단(아무것도 바뀌지 않음)';",
    '  end if;',
    'end $gitrunner_guard$;',
  ]
  for (const m of metas) {
    lines.push('', `-- ===== ${basename(m.f)} (파일 통째) =====`, readFileSync(m.f, 'utf8').replace(/^﻿/, ''), ';')
    lines.push(`insert into supabase_migrations.schema_migrations(version, name, statements) values ('${m.version}', '${q(m.name)}', array['applied via gitrunner apply-prod.sql (file whole) · ${q(bundle)}']);`)
  }
  lines.push('commit;', '')
  writeFileSync(out, lines.join('\n'))
  console.log(metas.map((m) => m.version).join(' '))
  process.exit(0)
}

if (cmd === 'result') {
  const [reqPath, out, status, line, ...kv] = args
  let req = {}
  try { req = read(reqPath) } catch { /* 요청서가 깨졌어도 결과는 남긴다 */ }
  const extra = Object.fromEntries(kv.map((x) => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]))
  writeFileSync(out, JSON.stringify({ ...req, result: { status, line, at: new Date().toISOString(), ...extra } }, null, 2) + '\n')
  process.exit(0)
}

// ─────────────────────────────────────────────────────────────────────────────
// C안(👤 2026-11-29 「추천으로」) — 기술 판정은 자동 검사로 · 👤 에게는 업무 영향 질문만.
// 판정 함수는 export(시험 = gitrunner-lib.test.mjs) · 명령은 아래 if 들.
// ─────────────────────────────────────────────────────────────────────────────

/** 운영 DB 읽기 결과(supabase CLI json · 앞뒤에 경고·새 판 안내 줄이 붙는다) → 행 배열 · 못 읽으면 null */
export function rowsOf(text) {
  const lines = String(text).split(/\r?\n/)
  const k = lines.findIndex((l) => /^\s*[[{]/.test(l))
  if (k === -1) return null
  for (let end = lines.length; end > k; end -= 1) {
    if (!/[\]}]\s*$/.test(lines[end - 1])) continue
    try {
      const v = JSON.parse(lines.slice(k, end).join('\n'))
      return Array.isArray(v) ? v : Array.isArray(v?.rows) ? v.rows : null
    } catch { /* 더 짧게 */ }
  }
  return null
}

const SAFE_NAME = /^[a-z_][a-z0-9_$]*\.[a-z_][a-z0-9_$]*$/
const SAFE_IDENT = /^[a-z_][a-z0-9_$]*$/

/** A1 운영 실측 질의 — 표·제약 이름이 단순 소문자 이름일 때만(아니면 null = 멈춤) */
export function widenSql(table, constraint) {
  if (!SAFE_NAME.test(table) || !SAFE_IDENT.test(constraint)) return null
  const [s, t] = table.split('.')
  return `select pg_get_constraintdef(c.oid) as def from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = '${s}' and t.relname = '${t}' and c.conname = '${constraint}'`
}

/** pg_get_constraintdef 의 「칸 = ANY (ARRAY[…])」(값 1개면 「칸 = '…'」) → { column, values } · 그 밖 = null */
export function parseConstraintDef(def) {
  const LIT = /'((?:[^']|'')*)'::[\w ]+?(?=[,\])])/g
  const values = [...String(def).matchAll(LIT)].map((m) => m[1].replace(/''/g, "'"))
  const skel = String(def).replace(LIT, 'V').replace(/\s+/g, '').replace(/V(?:,V)*/, 'L')
  const m = /^CHECK\(\((?:"?([\w$]+)"?|\("?([\w$]+)"?\)::text)=(?:ANY\((?:ARRAY\[L\]|\(ARRAY\[L\]\)::text\[\])\)|L)\)\)$/.exec(skel)
  if (!m || values.length === 0 || /V/.test(skel)) return null
  return { column: (m[1] ?? m[2]).toLowerCase(), values }
}

/** A1 대조 — 운영 정의가 직전 정의(원문)와 같은 칸·같은 값 집합이고 새 목록이 그것을 다 품으면 null(통과) · 아니면 이유 */
export function widenMismatch(item, prodRows) {
  if (!prodRows) return '운영 DB 읽기 실패'
  if (prodRows.length !== 1) return `운영에 제약 ${item.constraint} 가 ${prodRows.length}개`
  const p = parseConstraintDef(prodRows[0].def)
  if (!p) return `운영 정의를 읽지 못함(${String(prodRows[0].def).slice(0, 80)})`
  if (p.column !== item.column) return `운영 칸 ${p.column} ≠ 원문 칸 ${item.column}`
  const prod = new Set(p.values)
  const prev = new Set(item.prev)
  const onlyProd = [...prod].filter((v) => !prev.has(v))
  const onlyPrev = [...prev].filter((v) => !prod.has(v))
  if (onlyProd.length || onlyPrev.length) return `운영 값 목록이 직전 원문과 다름(운영에만 ${onlyProd.join(',') || '0'} · 원문에만 ${onlyPrev.join(',') || '0'})`
  const next = new Set(item.next)
  const lost = [...prod].filter((v) => !next.has(v))
  return lost.length ? `새 목록이 운영 값을 뺌(${lost.join(',')})` : null
}

/** 판정기(tools/ops/additive-check.mjs --json)가 찾은 종류 → 업무 질문 주제(👤 말) · null = 깃러너 창 기술 확인 몫 */
export function topicOf(kind) {
  if (/^능동 객체|^트리거 생성/.test(kind)) return '예약 실행·자동 알림/발송 켜기'
  if (/^(UPDATE|DELETE|TRUNCATE)\(기존 자료\)/.test(kind)) return '기존 자료 바꾸기·지우기'
  if (/^(DROP|RENAME|TYPE 변경|SET NOT NULL|NOT NULL 새 칸)/.test(kind)) return '자료 칸·표 없애기·바꾸기'
  if (/^REVOKE|^RLS 축소/.test(kind)) return '권한 줄이기'
  return null
}

/** 판정 보고서 → { widen: [{ file, ...항목 }], ask: [{ file, topic }], tech: [{ file, kind }] } */
export function dbPlan(report) {
  const out = { widen: [], ask: [], tech: [] }
  for (const f of report.files ?? []) {
    if (f.verdict === 'widening') for (const i of f.widening) out.widen.push({ file: f.name, ...i })
    if (f.verdict !== 'approval') continue
    const seen = new Set()
    for (const x of f.findings) {
      const t = topicOf(x.kind)
      if (t && !seen.has(t)) { seen.add(t); out.ask.push({ file: f.name, topic: t }) }
      if (!t) out.tech.push({ file: f.name, kind: x.kind })
    }
  }
  return out
}

/** A2 이름표 사전 허용 목록 — 파일 → 상수 이름(여기 없는 파일·상수 안의 줄은 이름표로 보지 않는다) */
export const LABEL_DICTS = { 'supabase/functions/outbox-dispatch/policy.ts': 'TEAMS_TYPE_LABELS' }

/**
 * A2 — 발송 담당 서버 기능의 변경이 「이름표 사전(LABEL_DICTS) 안에 새 키 줄 더하기」뿐인지.
 * `diffText` = git diff -U0 · `newText(path)` = 바뀐 뒤 파일 내용. 맞으면 null · 아니면 이유.
 */
export function labelOnlyReason(diffText, newText) {
  const files = String(diffText).split(/^diff --git /m).slice(1)
  if (files.length === 0) return '바뀐 줄 없음'
  for (const f of files) {
    const path = /^a\/\S+ b\/(\S+)/.exec(f)?.[1]
    if (!path) return '변경 머리 읽기 실패'
    if (/^(new file|deleted file|rename|similarity|old mode|new mode|Binary)/m.test(f)) return `${path} 파일 추가·삭제·이름·모드 변경`
    const added = []
    let n = 0
    for (const line of f.split(/\r?\n/).slice(1)) {
      const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
      if (h) { n = Number(h[1]); continue }
      if (/^(---|\+\+\+|index )/.test(line) || line === '') continue
      if (line.startsWith('-')) return `${path} 지운 줄 있음`
      if (line.startsWith('\\')) return `${path} 파일 끝 줄바꿈 변경`
      if (line.startsWith('+')) { added.push([n, line.slice(1)]); n += 1 }
    }
    if (added.length === 0) return `${path} 더한 줄 없음`
    const dict = LABEL_DICTS[path]
    if (!dict) return `${path} 는 이름표 사전 허용 목록 밖의 파일`
    const lines = newText(path).split(/\r?\n/)
    const start = lines.findIndex((l) => new RegExp(`^export const ${dict}\\b[^=]*=\\s*\\{\\s*$`).test(l))
    const end = start === -1 ? -1 : lines.findIndex((l, j) => j > start && /^\}\s*;?\s*$/.test(l))
    if (start === -1 || end === -1) return `${path} 에서 ${dict} 사전을 찾지 못함`
    const ENTRY = /^\s*['"]?([a-z][a-z0-9_]*)['"]?\s*:\s*'[^'\\`$]*'\s*,?\s*(\/\/.*)?$/
    const keys = new Map()
    for (let j = start + 1; j < end; j += 1) {
      const e = /^\s*['"]?([a-z][a-z0-9_]*)['"]?\s*:/.exec(lines[j])  // 여러 줄 항목의 키도 센다
      if (e) keys.set(e[1], (keys.get(e[1]) ?? 0) + 1)
    }
    for (const [no, text] of added) {
      if (!(no > start + 1 && no < end + 1)) return `${path}:${no} 이름표 사전 밖의 줄`
      if (/^\s*(\/\/.*)?$/.test(text)) continue
      const e = ENTRY.exec(text)
      if (!e) return `${path}:${no} 이름표 줄 모양이 아님`
      if (keys.get(e[1]) !== 1) return `${path}:${no} 키 ${e[1]} 가 사전에 두 번 이상(기존 문구 덮어쓰기)`
    }
  }
  return null
}

// 코드가 없는 주석 줄인가 — 「//」 로 시작하는 줄 · 블록 주석 시작·이음 줄 중 주석 끝 뒤에 코드가 없는 줄(astra r2 · 「주석 끝 뒤 코드」 줄은 코드 줄)
export function isCommentOnlyLine(l) {
  if (/^\s*\/\//.test(l)) return true
  if (!/^\s*(\/\*|\*)/.test(l)) return false
  const close = l.indexOf('*/')
  return close === -1 || !/\S/.test(l.slice(close + 2))
}

/** 서버 기능 소스들 → { names: 글자 이름으로 읽는 환경값, other: Deno.serve·글자 환경값 읽기 밖의 Deno 사용 수 } */
/** JS/TS 주석을 모두 지운다(문자열·템플릿 안은 그대로 · 정규식 글자는 모름 — 앞 판에만 쓴다: 틀려도 앞 판 이름이 줄어 더 많이 잡힌다) */
export function stripJsComments(t) {
  let out = ''
  let i = 0
  while (i < t.length) {
    const c = t[i]
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      while (j < t.length && t[j] !== c) j += t[j] === '\\' ? 2 : 1
      out += t.slice(i, j + 1); i = j + 1; continue
    }
    if (c === '/' && t[i + 1] === '/') { const j = t.indexOf('\n', i); i = j === -1 ? t.length : j; continue }
    if (c === '/' && t[i + 1] === '*') { const j = t.indexOf('*/', i + 2); out += ' '; i = j === -1 ? t.length : j + 2; continue }
    out += c; i += 1
  }
  return out
}

/**
 * 서버 기능 소스 → 환경값 읽기. mode = 'before'(주석 전부 지움 · astra r3) | 'after'(주석만 있는 줄만 뺌 — 남은 줄의 주석 속 읽기도 센다).
 * 두 쪽 모두 「틀리면 더 많이 잡는」 쪽으로 기운다: 앞 판 이름은 적게, 뒤 판 이름·판독 불가는 많게.
 */
export function envAccess(texts, mode = 'after') {
  const LIT = /\bDeno\s*\.\s*env\s*\.\s*get\s*\(\s*(['"`])([A-Za-z0-9_]+)\1\s*\)/g
  const names = new Set()
  let other = 0
  for (const t of texts) {
    const code = mode === 'before' ? stripJsComments(t) : t.split(/\r?\n/).filter((l) => !isCommentOnlyLine(l)).join('\n')
    let lit = 0
    for (const m of code.matchAll(LIT)) { names.add(m[2]); lit += 1 }
    const all = [...code.matchAll(/\bDeno\b/g)].length
    // 비밀값과 무관한 사용: Deno.serve( · Deno.resolveDns( · 타입 선언 declare const Deno
    const serve = [...code.matchAll(/\bDeno\s*\.\s*(?:serve|resolveDns)\s*\(|\bdeclare\s+const\s+Deno\b/g)].length
    other += all - lit - serve
  }
  return { names, other }
}

/** 앞·뒤 판의 환경값 읽기 비교 → 새 이름 목록과 판독 불가 이유 */
export function envDiff(beforeTexts, afterTexts) {
  const a = envAccess(beforeTexts, 'before')
  const b = envAccess(afterTexts, 'after')
  return { added: [...b.names].filter((n) => !a.names.has(n)).sort(), unreadable: b.other > 0 ? `이름을 글자로 쓰지 않는 Deno 사용 ${b.other}곳(어떤 비밀값을 읽는지 정적으로 모름)` : null }
}

const oneLine = (q) => q.split(/('(?:[^']|'')*')/).map((part, i) => (i % 2 ? part : part.replace(/\s+/g, ' '))).join('').trim()
const SAFE_FN = new Set(['lower', 'upper', 'btrim', 'trim', 'coalesce', 'nullif', 'in'])  // in ( … ) 목록도 괄호가 붙는다
const DENY_WORD = new Set(['select', 'from', 'with', 'union', 'exists', 'values', 'table', 'lateral', 'join', 'returning', 'into', 'case', 'when', 'execute', 'do', 'copy', 'perform', 'set', 'any', 'all', 'some', 'array'])
/** 색인 식이 단순한지 — 칸 이름 · 글자/숫자 · 비교 · is [not] null · and/or/not · 괄호 · 형변환 · 허용 함수만. 아니면 이유 */
export function unsafeExpr(expr) {
  const re = /\s+|'(?:[^'\n]|'')*'|"[^"\n]+"|[A-Za-z_][A-Za-z0-9_$]*|\d+(?:\.\d+)?|::|<>|!=|<=|>=|[=<>(),.]/y
  const toks = []
  re.lastIndex = 0
  while (re.lastIndex < expr.length) {
    const at = re.lastIndex
    const m = re.exec(expr)
    if (!m) return `읽지 못하는 글자(${expr.slice(at, at + 12)})`
    if (!/^\s+$/.test(m[0])) toks.push(m[0])
  }
  for (let k = 0; k < toks.length; k += 1) {
    const t = toks[k]
    if (t.startsWith('"') && toks[k + 1] === '(') return `큰따옴표 이름 함수 호출(${t})`
    if (!/^[A-Za-z_]/.test(t)) continue
    const w = t.toLowerCase()
    if (DENY_WORD.has(w)) return `쓸 수 없는 낱말(${t})`
    if (toks[k + 1] === '(' && !SAFE_FN.has(w)) return `허용 목록 밖 함수(${t})`
  }
  return null
}

/** A3 — 유일 색인 문장 → 운영 중복 실측 질의 { items: [{ table, sql }] } · 읽지 못하면 { bad } */
export function uniquePlan(sqlText) {
  const out = []
  for (const st of sqlStatements(sqlText)) {
    if (/^\s*create\s+unique\s+index\s+(?:concurrently\s+)?if\s+not\s+exists\b/i.test(st)) return { bad: 'if not exists 유일 색인(같은 이름 색인이 있으면 조용히 건너뛴다) — 자동 실측 대상 아님' }
    const m = /^\s*create\s+unique\s+index\s+(?:"?[\w$]+"?\s+)?on\s+(?:only\s+)?("?[\w$]+"?(?:\."?[\w$]+"?)?)\s*(?:using\s+btree\s*)?\(/i.exec(st)
    if (!m) {
      if (/create\s+unique\s+index/i.test(st)) return { bad: `유일 색인 문장을 읽지 못함(${st.trim().replace(/\s+/g, ' ').slice(0, 60)})` }
      continue
    }
    const raw = m[1].replace(/"/g, '').toLowerCase()
    const table = raw.includes('.') ? raw : `public.${raw}`
    if (!SAFE_NAME.test(table)) return { bad: `표 이름이 단순하지 않음(${m[1]})` }
    const open = m.index + m[0].length - 1
    const cols = []
    let depth = 0
    let from = open + 1
    let close = -1
    for (let j = open; j < st.length; j += 1) {
      const c = st[j]
      if (c === '(') depth += 1
      else if (c === ')') { depth -= 1; if (depth === 0) { cols.push(st.slice(from, j).trim()); close = j; break } }
      else if (c === ',' && depth === 1) { cols.push(st.slice(from, j).trim()); from = j + 1 }
    }
    if (close === -1) return { bad: '괄호 짝이 안 맞음' }
    if (cols.some((c) => !/^("?[\w$]+"?|\([\s\S]+\)|[\w$]+\([\s\S]*\))$/.test(c) || c.includes("'"))) return { bad: `색인 칸 모양이 단순하지 않음(${cols.join(', ')})` }
    for (const c of cols) { const u = unsafeExpr(c); if (u) return { bad: `색인 칸 식 — ${u}` } }
    let rest = st.slice(close + 1).trim()
    const nnd = /^nulls\s+not\s+distinct\b/i.test(rest)
    rest = rest.replace(/^nulls\s+(?:not\s+)?distinct\b\s*/i, '')
    const w = /^where\s+([\s\S]+)$/i.exec(rest)
    if (rest && !w) return { bad: `색인 뒤 조건을 읽지 못함(${rest.slice(0, 40)})` }
    if (w) { const u = unsafeExpr(w[1]); if (u) return { bad: `색인 조건 식 — ${u}` } }
    // 기본(NULLS DISTINCT) = 칸 하나라도 NULL 인 행은 겹쳐도 거절되지 않는다 — 그 행은 세지 않는다
    const conds = [...(nnd ? [] : cols.map((c) => `(${c}) is not null`)), ...(w ? [`(${w[1].trim()})`] : [])]
    out.push({ table, sql: oneLine(`select count(*)::int as dup from (select 1 from ${table}${conds.length ? ` where ${conds.join(' and ')}` : ''} group by ${cols.join(', ')} having count(*) > 1) x`) })
  }
  return { items: out }
}

// 공용 _shared(👤 2026-11-30 「통과 조건 만들기」 · 12-01 「통과 조건 넓히기」 · 12-02 「같이 다시 배포되는 기능뿐이면」) — 앞 판·합친 판에서 부르는 곳이
//   「이번에 같이 배포되는 서버 기능(새 기능 + 이번에 코드가 바뀐 기능)」뿐일 때만 null(그 밖 = 이유). 이동·삭제, 발송 담당 기능·불러오기 설정 변경은 멈춤
// entries = [{ status, path }](서버 기능 폴더 + 불러오기 설정 전체 · 이름 변경 탐지 끔) · before·texts = [{ path, text }](앞 판·합친 판의 서버 기능 폴더 + 설정 파일)
const SHARED_RE = /^supabase\/functions\/_shared\//i
export function newFunctions(entries, before) {
  const dir = (p) => /^supabase\/functions\/([a-z0-9][a-z0-9-]*)\/./.exec(p)?.[1]
  const had = new Set(before.map((t) => /^supabase\/functions\/([^/]+)\//i.exec(t.path)?.[1]?.toLowerCase()))
  return [...new Set(entries.map((e) => dir(e.path)).filter((d) => d && !had.has(d) && entries.some((e) => e.status === 'A' && e.path === `supabase/functions/${d}/index.ts`)))]
}
// 이미 있던 서버 기능 중 이번에 코드가 바뀌어(새로·수정만) 같이 다시 배포되는 것 — 앞 판·합친 판 모두 index.ts 가 있어야 한다
export function redeployed(entries, before, texts) {
  const has = (list, f) => list.some((t) => t.path === `supabase/functions/${f}/index.ts`)
  const dirs = [...new Set(entries.filter((e) => e.status === 'A' || e.status === 'M').map((e) => /^supabase\/functions\/([a-z0-9][a-z0-9-]*)\/./.exec(e.path)?.[1]).filter(Boolean))]
  return dirs.filter((f) => has(before, f) && has(texts, f))
}
// config.toml 을 구역별로(주석·빈 줄 뺌) — 같은 구역이 두 번이거나 여러 줄 글자가 있으면 null(판독 불가)
export function tomlSections(text) {
  if (/'''|"""/.test(text)) return null
  const out = new Map([['', []]])
  let cur = ''
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim()
    if (!l || l.startsWith('#')) continue
    if (l.startsWith('[') && /^\[/.test(raw)) {
      if (out.has(l)) return null
      cur = l; out.set(cur, [])
    } else out.get(cur).push(l)
  }
  return out
}
export function configAddsOnly(a, b, fns) {
  const A = tomlSections(a), B = tomlSections(b)
  if (!A || !B) return false
  const names = new Set(fns.map((f) => `[functions.${f}]`))
  if ([...A.keys(), ...B.keys()].some((k) => k.replace(/\s/g, '').startsWith('[functions]')) || [...A.get(''), ...B.get('')].some((l) => /^.?functions/.test(l))) return false // 한 줄 표로 적은 함수 설정일 수 있음
  if ([...A.keys()].some((k) => names.has(k.replace(/["'\s]/g, '')))) return false // 따옴표로 적은 같은 구역
  for (const [k, v] of A) if (!B.has(k) || B.get(k).join('\n') !== v.join('\n')) return false
  for (const [k, v] of B) if (!A.has(k) && !(names.has(k) && new Set(v.map((l) => l.split('=')[0].trim())).size === v.length && v.every((l) => /^(enabled|verify_jwt)\s*=\s*(true|false)$/.test(l)))) return false
  return true
}
export function sharedNewReason(entries, texts, before = [], blocked = []) {
  const shared = entries.filter((e) => SHARED_RE.test(e.path))
  if (!shared.length) return '공용 파일 변경을 찾지 못함'
  const fns = newFunctions(entries, before)
  const again = redeployed(entries, before, texts)
  const send = [...fns, ...again].find((f) => blocked.includes(f))
  if (send) return `발송 담당 서버 기능이 함께 바뀜(${send})`
  if (again.length && again.length + fns.length > 1) return `이미 있던 서버 기능과 다른 기능이 함께 바뀜 — 중간 실패 때 판이 섞임(${[...again, ...fns].join(' ')})`
  const inNew = (p) => fns.some((f) => p.startsWith(`supabase/functions/${f}/`))
  const inAgain = (p) => again.some((f) => p.startsWith(`supabase/functions/${f}/`))
  const CFG = 'supabase/config.toml'
  const textOf = (list, p) => list.find((t) => t.path === p)?.text
  for (const e of entries.filter((x) => !SHARED_RE.test(x.path))) {
    const ok = e.path === CFG
      ? e.status === 'M' && configAddsOnly(textOf(before, CFG) ?? "'''", textOf(texts, CFG) ?? "'''", fns)
      : ((e.status === 'A' && (inNew(e.path) || inAgain(e.path))) || (e.status === 'M' && inAgain(e.path))) && !/(^|\/)(deno\.jsonc?|[^/]*import[_-]?map[^/]*)$/i.test(e.path)
    if (!ok) return `이미 있던 서버 기능·불러오기 설정이 함께 바뀜(${e.path})`
  }
  const own = new Set(shared.map((e) => e.path))
  // 새 기능 설정만 더한 config.toml 은 위에서 확인했다 — 주석에 적힌 이름은 부르는 곳이 아니다
  const body = (t) => (t.path === CFG ? t.text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n') : t.text).toLowerCase()
  for (const { status, path } of shared) {
    if (status !== 'A' && status !== 'M') return `새 파일·내용 수정이 아님(${status} ${path})`
    if (!/^supabase\/functions\/_shared\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.ts$/.test(path)) return `이름 모양을 읽지 못함(${path})`
    const stem = basename(path, '.ts').toLowerCase()
    if (!texts.some((t) => t.path === path)) return `합친 판에서 파일을 읽지 못함(${path})`
    if (status === 'M' && !before.some((t) => t.path === path)) return `앞 판에서 파일을 읽지 못함(${path})`
    const by0 = before.find((t) => !own.has(t.path) && !inAgain(t.path) && body(t).includes(stem))
    if (by0) return `운영에서 이미 부르는 곳이 있음(${by0.path} 에 ${stem})`
    const by = texts.find((t) => !own.has(t.path) && !inNew(t.path) && !inAgain(t.path) && body(t).includes(stem))
    if (by) return `부르는 곳이 있음(${by.path} 에 ${stem})`
  }
  // 주석을 지우지 않고 원문에서 찾는다. 뒤가 글자 하나뿐이거나(경로가 아닌) 번호 표기 「import(Story 1.119)」일 때만 뺀다
  const dynamic = (text) => [...text.matchAll(/\bimport(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*\(/g)].some((m) =>
    !/^\s*(?:(['"])[^'"`\\\n]*\1\s*[,)]|(?:Story )?\d+\.\d+\))/.test(text.slice(m.index + m[0].length)))
  const dyn = texts.find((t) => /^supabase\/functions\//.test(t.path) && dynamic(t.text))
  const map = texts.find((t) => /\bimport_?map\b/i.test(t.text) && /(config\.toml|deno\.jsonc?)$/.test(t.path))
  if (map) return `따로 지정한 불러오기 표가 있어 판독 불가(${map.path})`
  const glob = texts.find((t) => /import\.meta\.glob/.test(t.text))
  if (glob) return `묶음 불러오기가 있어 판독 불가(${glob.path})`
  const viaTest = texts.find((t) => /^supabase\/functions\//.test(t.path) && /['"][^'"\n]*((?:\.\.\/){3}|\/tests\/|\.test\.tsx?['"])/.test(t.text))
  if (viaTest) return `시험 파일·서버 기능 폴더 밖 파일을 불러오는 서버 기능이 있어 판독 불가(${viaTest.path})`
  if (dyn) return `이름을 글자로 적지 않은 불러오기가 있어 판독 불가(${dyn.path})`
  return null
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href

// db-plan <판정.json> → 「widen\t파일\t표\t제약」 「ask\t주제\t파일」 「tech\t파일\t종류」 줄
if (isMain && cmd === 'db-plan') {
  const p = dbPlan(read(args[0]))
  for (const w of p.widen) console.log(['widen', w.file, w.table, w.constraint].join('\t'))
  for (const a of p.ask) console.log(['ask', a.topic, a.file].join('\t'))
  for (const t of p.tech) console.log(['tech', t.file, t.kind].join('\t'))
  process.exit(0)
}
// widen-sql <표> <제약> → 운영 실측 질의 · 이름이 단순하지 않으면 exit 1
if (isMain && cmd === 'widen-sql') { const q = widenSql(args[0], args[1]); if (!q) process.exit(1); console.log(q); process.exit(0) }
// widen-check <판정.json> <파일> <표> <제약> <운영 읽기 결과 파일> → 통과 exit 0 · 아니면 이유 · exit 1
if (isMain && cmd === 'widen-check') {
  const item = dbPlan(read(args[0])).widen.find((w) => w.file === args[1] && w.table === args[2] && w.constraint === args[3])
  const why = item ? widenMismatch(item, rowsOf(readFileSync(args[4], 'utf8'))) : '판정 보고서에 그 항목 없음'
  if (why) { console.log(why); process.exit(1) }
  process.exit(0)
}
// label-only <앞 판> <뒤 판> <함수 이름> (작업 폴더에서) → 이름표 줄 더하기뿐이면 exit 0 · 아니면 이유 · exit 1
if (isMain && cmd === 'label-only') {
  const [a, b, fn] = args
  const git = (xs) => execFileSync('git', ['-c', 'core.quotePath=false', ...xs], { encoding: 'utf8', maxBuffer: 64 << 20 })
  let why
  try {
    why = labelOnlyReason(git(['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', a, b, '--', `supabase/functions/${fn}`]), (p) => git(['show', `${b}:${p}`]))
  } catch (e) { why = `git 실패(${String(e.message).split('\n')[0]})` }
  if (why) { console.log(why); process.exit(1) }
  process.exit(0)
}
// shared-new <앞 판> <뒤 판> <부르는 곳을 찾을 판 = 실제 올릴 판> [<발송 담당 기능> …] (작업 폴더에서) → 공용 _shared 를 부르는 곳이 「이번에 같이 배포되는 기능뿐」이면 파일(+ 다시 배포 · 새 기능) 목록 + exit 0 · 아니면 이유 · exit 1
if (isMain && cmd === 'shared-new') {
  const [a, b, h = args[1], ...blocked] = args
  const git = (xs) => execFileSync('git', ['-c', 'core.quotePath=false', ...xs], { encoding: 'utf8', maxBuffer: 64 << 20 })
  const inScope = (p) => /supabase\/functions\//i.test(p) || /^(supabase\/config\.toml|.*import[_-]?map[^/]*|(.*\/)?deno\.jsonc?)$/i.test(p)
  let why, names = []
  try {
    const entries = git(['diff', '--name-status', '--no-renames', a, b]).split('\n').filter(Boolean).map((l) => { const [status, path] = l.split('\t'); return { status, path } }).filter((e) => inScope(e.path))
    const files = git(['ls-tree', '-r', '--name-only', h]).split('\n').filter(inScope)
    const load = (v, list) => list.map((path) => ({ path, text: git(['show', `${v}:${path}`]) }))
    const before = load(a, git(['ls-tree', '-r', '--name-only', a]).split('\n').filter(inScope))
    const texts = load(h, files)
    why = sharedNewReason(entries, texts, before, blocked)
    const fresh = newFunctions(entries, before), again = redeployed(entries, before, texts), fns = [...again, ...fresh]
    const outside = (xs) => xs.map((f) => `:(exclude)supabase/functions/${f}`)
    names = entries.map((e) => e.path).filter((p) => SHARED_RE.test(p))
    // 함수 폴더 밖을 거쳐 부르는 길 — 시험 실행 파일(*.test.ts)·문서·검사 목록을 뺀 추적 파일 전체(확장자 무관)에서 이름을 찾는다
    const skip = [...names.map((p) => `:(exclude)${p}`), ':(exclude)supabase/config.toml']
    for (const [v, extra, label] of [[a, outside(again), '운영에서 이미 부르는 곳이 있음'], [h, outside(fns), '부르는 곳이 있음']])
      for (const p of why ? [] : names) {
        let hit = ''
        try { hit = git(['grep', '-liF', '-e', basename(p, '.ts'), v, '--', ':(exclude)*.md', ':(exclude,glob)tests/**/*.test.ts', ':(exclude,glob)tests/**/*.test.tsx', ':(exclude)_bmad-output', ':(exclude)tools/auto/quality.config.json', ...skip, ...extra]).trim() } catch (e) { if (e.status !== 1) throw e }
        if (hit) { why = `${label}(${hit.split('\n')[0].slice(v.length + 1)} 에 ${basename(p, '.ts')})`; break }
      }
    // 함수 폴더 밖의 파일이 같이 배포되는 기능 폴더를 거쳐 부르는 길
    for (const [v, f] of why ? [] : [...again.map((f) => [a, f]), ...fns.map((f) => [h, f])]) {
      let hit = ''
      try { hit = git(['grep', '-liF', '-e', `${f}/`, v, '--', ':(exclude)*.md', ':(exclude,glob)tests/**/*.test.ts', ':(exclude,glob)tests/**/*.test.tsx', ':(exclude)_bmad-output', ':(exclude)tools/auto/quality.config.json', ...skip, ...outside(fns)]).trim() } catch (e) { if (e.status !== 1) throw e }
      if (hit) why = `같이 배포되는 기능 폴더를 부르는 다른 파일이 있음(${hit.split('\n')[0].slice(v.length + 1)} 에 ${f}/)`
    }
    // 화면·공용 코드가 서버 기능 폴더를 묶음 불러오기(import.meta.glob)로 읽는 길 — 줄이 나뉘어도 같은 파일에 둘 다 있으면 멈춤
    for (const v of why ? [] : [a, h]) {
      let hit = ''
      try { hit = git(['grep', '-lF', '--all-match', '-e', 'import.meta.glob', '-e', 'supabase/functions', v, '--', ':(exclude,glob)tests/**', ':(exclude)_bmad-output', ':(exclude)*.md']).trim() } catch (e) { if (e.status !== 1) throw e }
      if (hit) { why = `묶음 불러오기가 있어 판독 불가(${hit.split('\n')[0].slice(v.length + 1)})`; break }
    }
    if (!why && again.length) names.push('다시 배포', ...again)
    if (!why && fresh.length) names.push('새 기능', ...fresh)
  } catch (e) { why = `git 실패(${String(e.message).split('\n')[0]})` }
  if (why) { console.log(why); process.exit(1) }
  console.log(names.join(' ')); process.exit(0)
}
// env-diff <앞 판> <뒤 판> <함수 이름> (작업 폴더에서) → 새 비밀값 이름 줄 · 판독 불가면 「?<이유>」 줄
if (isMain && cmd === 'env-diff') {
  const [a, b, fn] = args
  const git = (xs) => execFileSync('git', ['-c', 'core.quotePath=false', ...xs], { encoding: 'utf8', maxBuffer: 64 << 20 })
  const texts = (rev) => {
    let files = []
    try { files = git(['ls-tree', '-r', '--name-only', rev, '--', `supabase/functions/${fn}`]).split('\n').filter(Boolean) } catch { files = [] }
    return files.map((p) => git(['show', `${rev}:${p}`]))
  }
  let d
  try { d = envDiff(texts(a), texts(b)) } catch (e) { d = { added: [], unreadable: `git 실패(${String(e.message).split('\n')[0]})` } }
  for (const n of d.added) console.log(n)
  if (d.unreadable) console.log(`?${d.unreadable}`)
  process.exit(0)
}
// unique-plan <a.sql> … → 「파일\t표\t질의」 줄 · 못 읽으면 「bad\t파일\t이유」 + exit 1
if (isMain && cmd === 'unique-plan') {
  let bad = false
  for (const f of args) {
    const r = uniquePlan(readFileSync(f, 'utf8'))
    if (r.bad) { console.log(['bad', basename(f), r.bad].join('\t')); bad = true; continue }
    for (const i of r.items) console.log([basename(f), i.table, i.sql].join('\t'))
  }
  process.exit(bad ? 1 : 0)
}
// count-of <운영 읽기 결과 파일> <칸> → 정수 · 못 읽으면 exit 1
if (isMain && cmd === 'count-of') {
  const rows = rowsOf(readFileSync(args[0], 'utf8'))
  const v = rows?.length === 1 ? rows[0][args[1]] : undefined
  if (v === undefined || v === null || !/^-?\d+$/.test(String(v))) process.exit(1)
  console.log(String(v)); process.exit(0)
}

if (isMain) { console.error('모르는 명령: ' + cmd); process.exit(2) }
