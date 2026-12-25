// quality-rules.mjs — 품질 게이트·자율 수리·테스트 무결성·조건부 게이트·검증 매니페스트·에스컬레이션.
// 전부 **순수 함수**(LLM 호출 0 · 파일 I/O 0) — node:test 가 결정적으로 문다. 엔진은 호출만 한다.
//
// 원칙(2026-09-02 지시 §8~§15):
//   · 프로젝트에 실제로 있는 명령만 쓴다(package.json scripts 탐지) — 없는 게이트는 n/a 로 정직 기록.
//   · 수리 루프는 무한하지 않다 — 같은 원인 N회 · 총 M회. 예산 소진 = 종전 qa RED STOP + 에스컬레이션.
//   · 테스트 통과를 위한 꼼수(.only · 테스트 삭제 · 단언 약화 · skip 남발 · ts-ignore · 규칙 비활성화)는 탐지한다.
//   · mock 통과를 운영 통합 성공으로 간주하지 않는다 — 매니페스트가 integration 을 'unknown' 으로 둔다.

import { stripVTControlCharacters } from 'node:util'

// ── 게이트 탐지 ───────────────────────────────────────────────────────────────────────
const pick = (scripts, names) => names.find((n) => typeof scripts?.[n] === 'string' && scripts[n].trim() !== '') ?? null
export function detectGates(scripts = {}) {
  const g = (names) => { const n = pick(scripts, names); return { available: Boolean(n), cmd: n ? `npm run ${n}` : null, script: n } }
  return {
    qa: g(['qa']),
    lint: g(['lint', 'eslint']),
    typecheck: g(['typecheck', 'type-check', 'tsc', 'check-types']),
    build: g(['build']),
    test: g(['test', 'test:unit', 'vitest']),
    coverage: g(['coverage', 'test:coverage']),
    e2e: g(['e2e', 'test:e2e', 'e2e:smoke']),
    // 조건부 게이트는 **실제로 실행**된다(#10) — 프로젝트가 쓰는 흔한 이름을 넓게 본다(앞의 것이 우선).
    security: g(['test:security', 'security', 'rls:check', 'audit']),
    performance: g(['test:perf', 'perf', 'test:performance', 'bench']),
  }
}

/** `npm run qa` 정의(`npm run typecheck && npm run lint && npm run test`)에서 사슬을 뽑는다 */
export function parseQaChain(qaScript) {
  return [...String(qaScript ?? '').matchAll(/npm (?:run )?([a-zA-Z0-9:_-]+)/g)].map((m) => m[1]).filter((s) => s !== 'run')
}

// ── qa 실패 분류 ──────────────────────────────────────────────────────────────────────
// 셋째 칸 = 「진짜 그 도구의 실패 줄」 — 실패한 시험이 있을 때는 이 줄이 그보다 앞에 있어야 린트·빌드로 본다(명령 줄 「> vite build && …」·시험이 찍은 낱말은 증거가 아니다).
const KIND_MARKERS = [
  ['typecheck', /^.+\(\d+,\d+\): error TS\d{4}|^.+:\d+:\d+ - error TS\d{4}/m],
  ['lint', /(?:✖|×)\s*\d+\s+problems?|\d+\s+errors?,?\s+\d+\s+warnings?|@typescript-eslint\/|eslint(?![-\w])/i, /^[ \t]*[✖×][ \t]*\d+[ \t]+problems?\b/m],
  ['test', /\bFAIL\b|Test Files\s+\d+\s+failed|Tests\s+\d+\s+failed|AssertionError|Error: expect\(/],
  ['build', /vite build|Rollup failed|build failed|error during build|Build failed/i, /^[ \t]*(?:error during build\b|(?:[✗x][ \t]+)?build failed\b|.*\bRollup failed\b)/im],
]
/** 시험 제목이 실렸을 뿐 실패의 증거가 아닌 줄 — 통과(✓ ✔ √ · TAP ok) · 건너뜀(↓ ﹣ · SKIP/TODO) · 묶음·시험 출력의 머리. (2026-12-25 BarosBid 7-1·1-9: 통과한 시험
 *  제목 속 「Vite build」·「error」 에 걸려 원인이 매번 다른 ✓ 줄로 적혔고, 같은 원인 3회 규칙이 걸리지 않았다) */
const TITLE_ONLY = /^[ \t]*(?:[✓✔√↓﹣▶][ \t]|ok(?:[ \t]+\d+)?[ \t]+-[ \t]|not ok\b.*(?<!\\)#[ \t]*(?:SKIP|TODO)\b|# Subtest:|(?:stdout|stderr) \| )/
/** 실패한 시험의 줄(제목 = 1번) — Vitest FAIL·× · node --test ✖ …(걸린 시간) · TAP not ok. ESLint 「✖ 2 problems」·Vite 「✗ Build failed in 45ms」 는 아니다. */
const FAILED_TEST = /^[ \t]*(?:FAIL[ \t]+|[×✗][ \t]+(?!\d+ problems?\b|Build failed in \d)|✖[ \t]+(?=.*\(\d[\d.]*ms\)[ \t]*$)|not ok(?:[ \t]+\d+)?[ \t]+-[ \t]+)(\S.*)$/m
const norm = (s) => stripVTControlCharacters(String(s)).replace(/\r/g, '')
const chainToKind = { typecheck: 'typecheck', lint: 'lint', test: 'test', build: 'build' }

/** 로그에서 실패 종류 + 안정적인 「원인 서명」 + 발췌를 뽑는다. 서명은 같은 원인의 반복을 세는 열쇠라
 *  줄·열 번호 같은 흔들리는 값은 뺀다. */
export function classifyQaFailure(logText) {
  const all = norm(logText ?? '').split('\n')
  const lines = all.filter((l) => !TITLE_ONLY.test(l))
  const text = lines.join('\n')
  const failed = FAILED_TEST.exec(text)
  let best = failed && { kind: 'test', index: failed.index }
  for (const [kind, re, real] of KIND_MARKERS) {
    if (failed && real && !(real.exec(text)?.index < failed.index)) continue
    const m = re.exec(text)
    if (m && (best === null || m.index < best.index)) best = { kind, index: m.index }
  }
  const kind = best?.kind ?? 'unknown'
  let signature = `${kind}:`
  if (kind === 'typecheck') {
    const m = /^(.+?)\(\d+,\d+\): error (TS\d{4})/m.exec(text) || /^(.+?):\d+:\d+ - error (TS\d{4})/m.exec(text)
    signature += m ? `${m[1].trim()}:${m[2]}` : (lines.find((l) => /error TS\d{4}/.test(l)) ?? '').slice(0, 120)
  } else if (kind === 'lint') {
    const file = lines.find((l) => /^[^\s].*\.(?:[cm]?[jt]sx?)$/.test(l.trim()) && !/^\s*\d/.test(l)) ?? ''
    const rule = /\berror\s+.*?\s{2,}([@\w-]+\/[\w-]+|[\w-]+)\s*$/m.exec(text)?.[1] ?? ''
    signature += `${file.trim()}:${rule}`
  } else if (kind === 'test') {
    // FAIL 줄(파일 > 케이스)을 우선한다 — 그 앞의 `× 케이스` 요약 줄에는 파일이 없다
    const m = /^[ \t]*FAIL[ \t]+(\S.*)$/m.exec(text) || failed
    // node --test 의 ✖ 줄에는 파일이 없어 제목만으로는 다른 실패와 섞인다 — 「failing tests」 첫 항목의 파일과 제목을 쓴다
    const node = /^[ \t]*✖/.test(m?.[0] ?? '') && /^✖ failing tests:\s*?\n\s*test at (.+?):\d+:\d+[ \t]*\n✖[ \t]+(\S.*)$/m.exec(text)
    const title = node ? `${node[1]} > ${node[2]}` : m?.[1]
    const assertion = /(AssertionError[^\n]{0,80}|Error: expect\([^\n]{0,80})/.exec(text)?.[1] ?? ''
    signature += title ? title.replace(/\s+\(?\d[\d.]*ms\)?\s*$/, '').trim().slice(0, 160) : assertion.slice(0, 120)
  } else if (kind === 'build') {
    signature += (lines.find((l) => /error/i.test(l)) ?? '').trim().slice(0, 120)
  } else {
    signature += (lines.find((l) => /error|fail/i.test(l)) ?? lines[lines.length - 1] ?? '').trim().slice(0, 120)
  }
  if (!best) return { kind, signature, excerpt: all.slice(-40).join('\n').slice(-6000) } // 종류를 모르면 끝부분 그대로(까닭은 대개 마지막 줄)
  // 시험 실패는 단언이 실린 자세한 자리(FAIL · node --test 의 failing tests)에서 시작한다 — 앞의 × 줄 뒤로는 다른 결과가 길게 이어진다
  const at = (kind === 'test' && (/^[ \t]*FAIL[ \t]+\S|^✖ failing tests:/m.exec(text) ?? failed)) || best
  const start = Math.max(0, text.slice(0, at.index).split('\n').length - 3)
  const excerpt = lines.slice(start, start + 80).join('\n').slice(0, 6000)
  // 수리 지시문용 — 실패한 시험의 이름과 자리(파일:줄), 타입·린트·빌드 도구가 낸 오류 줄만. 시험·스크립트가 찍은 값은 담지 않는다
  const built = kind === 'build' ? KIND_MARKERS.find(([k]) => k === 'build')[2].exec(text) : null
  const FAILURE_LINE = { test: /^[ \t]*FAIL[ \t]/m.test(text) ? /^[ \t]*(?:FAIL[ \t]|❯[ \t]+\S+:\d+:\d+[ \t]*$)/ : new RegExp(`${FAILED_TEST.source}|^[ \\t]*test at .+:\\d+:\\d+[ \\t]*$`),
    typecheck: /error TS\d{4}/, lint: /^[ \t]*\d+:\d+[ \t]+error\b|^\S.*\.[cm]?[jt]sx?$/ }[kind]
  const found = FAILURE_LINE ? lines.filter((l) => FAILURE_LINE.test(l)) : built ? text.slice(built.index).split('\n').slice(0, 12) : []
  const failures = [...new Set(found.map((l) => l.trim().slice(0, 300)).filter(Boolean))].slice(0, 12)
  return { kind, signature, excerpt, failures }
}

/** 실패한 시험·단언·커버리지 미달을 알리는 줄(줄 머리에서만 — 통과한 시험의 제목에 든 같은 말은 세지 않는다). */
const FAILED_LINE = /^[ \t]*(?:FAIL[ \t]|[×✗✖][ \t]|not ok\b|(?:Assertion|Snapshot)Error\b|(?:ℹ|#) fail [1-9]|⎯+[ \t]*Failed\b)|Coverage for .* does not meet/m
/** 요약·다른 도구의 실패 줄 — Vitest 요약/파일 줄의 N failed · 잡히지 않은 오류·못 뜬 일꾼 · unittest·pytest · TypeScript · ESLint · 빌드 · 던져진 오류. */
const FAILED_SUMMARY = /^[ \t]*(?:Test Files|Tests)[ \t]+(?:.*\D)?[1-9]\d* failed\b|\|[ \t]*[1-9]\d* failed\)|^[ \t]*(?:FAIL|ERROR|FAILED)(?::| \()|^FAILED[ \t]|⎯[ \t]*Unhandled |\[vitest-pool\]|\berror during build\b|\bbuild failed\b|^[ \t]*(?:Uncaught )?\w*Error: |^Traceback \(most recent|\berror TS\d{4}\b|\([1-9]\d* errors?\b/im
/** 끊긴 검사의 출력에 이미 실패가 찍혔는가(2026-12-24 BarosOne 12-6) — 애매하면 true(= 종전대로 코드 실패). */
export const showsFailure = (output) => { const text = norm(output ?? ''); return FAILED_LINE.test(text) || FAILED_SUMMARY.test(text) }

/** 결과 줄의 Vitest 프로젝트 이름표 — ` ✓ |이름| 파일` · 색을 켜면 막대 대신 빈칸(` ✓  이름  파일`). 프로젝트가 하나뿐이고 이름이 없으면 붙지 않는다. */
export const PROJECT_LABEL = /^[ \t]*[✔✓√↓×][ \t]+(?:\||[ \t]\S)/m
/** 시험 일꾼이 **못 뜬 것뿐**인 Vitest 실패인가(2026-12-23 Baroos 9-8 — PC 과부하로 일꾼 시작이 시간 초과, 실행된 시험은 전부 통과인데 종료 1).
 *  코드 실패가 아니라는 증거가 전부 갖춰질 때만 못 돈 파일 목록을 돌려준다. 하나라도 어긋나면 null(= 종전대로 코드 실패):
 *   ① 실행(RUN)마다 요약 두 줄(Test Files·Tests)이 있고 실패 0  ② 잡힌 오류 수 = 요약의 Errors 수 = 일꾼 시작 시간 초과 수
 *   ③ 실패 시험·단언·다른 어댑터 오류·커버리지 미달 줄이 없다. 출력 앞이 잘려 짝이 안 맞아도 null.
 *  project = 못 뜬 프로젝트 이름('' = 하나뿐인 이름 없는 프로젝트 · null = 알 수 없음). Vitest 는 일꾼 오류에 프로젝트를 적지 않으므로, 결과 줄에 프로젝트 이름표가 보이면(여럿) null.
 *  @returns {{files:string[], errors:number, project:''|null}|null} */
export function workerStartFailure(output) {
  const text = norm(output ?? '')
  const all = (re) => [...text.matchAll(re)]
  const starts = all(/^[ \t]*Error: \[vitest-pool\]: Failed to start \S+ worker for test files (.+?)\.?[ \t]*$/gm)
  if (!starts.length) return null
  const sum = (re) => all(re).reduce((n, m) => n + Number(m[1]), 0)
  const timeouts = all(/^[ \t]*Caused by: Error: \[vitest-pool-runner\]: Timeout waiting for worker to respond[ \t]*$/gm).length
  if (timeouts !== starts.length || sum(/^[ \t]*Vitest caught (\d+) unhandled errors? during the test run/gm) !== starts.length || sum(/^[ \t]*Errors[ \t]+(\d+) errors?[ \t]*$/gm) !== starts.length) return null
  const CLEAN = '(?:no tests|(?:\\d+ (?:passed|skipped|todo)(?: \\| )?)+[ \\t]*\\(\\d+\\))[ \\t]*$'
  const runs = all(/^[ \t]*RUN[ \t]+v\d/gm).length
  for (const label of ['Test Files', 'Tests']) {
    const lines = all(new RegExp('^[ \\t]*' + label + '[ \\t]{2,}(.*)$', 'gm'))
    if (!runs || lines.length !== runs || !lines.every((m) => new RegExp('^' + CLEAN).test(m[1]))) return null
  }
  if (FAILED_LINE.test(text)) return null
  if (all(/^[ \t]*quality adapter not-verified: (.*)$/gm).some((m) => !/^Vitest failed or reported unhandled errors/.test(m[1]))) return null
  return { files: [...new Set(starts.flatMap((m) => m[1].split(/,\s+/)).map((f) => f.trim().replace(/\\/g, '/')).filter(Boolean))], errors: starts.length, project: PROJECT_LABEL.test(text) ? null : '' }
}

// ── 수리 예산 ─────────────────────────────────────────────────────────────────────────
export const REPAIR_DEFAULTS = Object.freeze({ totalRepairAttempts: 5, sameRootCauseMaxRetries: 3 })

/** attempts = 이미 실행한 수리 횟수 · signatures = 관측한 실패 서명들(현재 실패 포함, 시간순).
 *  같은 서명을 이미 N회 수리했는데 또 같으면 멈춘다(무진전) · 총 M회 넘으면 멈춘다. */
export function repairDecision({ attempts = 0, signatures = [], cfg = {} } = {}) {
  const c = { ...REPAIR_DEFAULTS, ...(cfg ?? {}) }
  const total = Number(c.totalRepairAttempts) || 0
  const same = Number(c.sameRootCauseMaxRetries) || 0
  if (total <= 0) return { repair: false, why: '자동 수리 꺼짐(autoRepair 0)' }
  if (attempts >= total) return { repair: false, why: `총 수리 시도 ${total}회 소진` }
  const last = signatures[signatures.length - 1]
  const seen = last ? signatures.filter((s) => s === last).length : 0
  const repairedSame = Math.max(0, seen - 1) // 현재 관측 이전에 같은 원인을 몇 번 고쳤나
  if (last && repairedSame >= same) return { repair: false, why: `같은 원인 ${same}회 수리 후에도 반복(${last}) — 사람 판단` }
  return { repair: true, why: `수리 ${attempts + 1}/${total} · 같은 원인 ${repairedSame + 1}/${same}` }
}

// ── 테스트 무결성 ─────────────────────────────────────────────────────────────────────
export const TEST_FILE_RE = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$/
const CONFIG_COVERAGE_RE = /(?:vitest|vite|nyc|c8)\.config\.[cm]?[jt]s$|jest\.config/
const GATE_CONFIG_RE = /(?:^|\/)package\.json$|^tsconfig[^/]*\.json$|^eslint\.config\.[cm]?[jt]s$|^\.eslintrc|^(vitest|vite)\.config\.[cm]?[jt]s$|^jest\.config/

/** 수리 라운드가 **새로 만든** 흔적은 경고가 아니라 차단이다(F5) — 기준선(첫 검사)에 없던 warn 을 block 으로 올린다.
 *  같은 rule+file 이 기준선에 있었으면(선재 skip·disable) 그대로 warn. 순수. */
/** 지문(fp) = 문제 줄의 정규화 내용. 줄 번호는 흔들리니 쓰지 않는다(같은 파일이 커지면 번호가 밀린다). */
export const normalizeFingerprint = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)

export function escalateRepairIntroduced(baseline, current) {
  // `rule|file` 만 보면 **같은 파일에 같은 종류의 skip 을 하나 더** 넣어도 기존 warning 에 가려진다(리뷰 #8).
  // 줄 내용 지문까지 열쇠에 넣어 「새로 생긴 줄」을 새 흔적으로 본다(지문이 없는 옛 기록끼리는 종전과 같다).
  const key = (f) => `${f.rule}|${f.file}|${f.fp ?? ''}`
  const seen = new Set((baseline ?? []).map(key))
  return (current ?? []).map((f) => (f.level === 'warn' && !seen.has(key(f)) ? { ...f, level: 'block', rule: `${f.rule}(repair-introduced)`, detail: `${f.detail} — 수리 라운드가 새로 만든 흔적(차단)` } : f))
}

/** unified diff → 파일별 {added:[{line,text}], removed:[...]} — 줄 번호는 hunk 헤더로 센다 */
export function splitDiffByFile(diff) {
  const out = {}
  let cur = null, newLine = 0
  for (const raw of String(diff ?? '').replace(/\r/g, '').split('\n')) {
    const h = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw)
    if (h) { cur = { path: h[2], added: [], removed: [] }; out[h[2]] = cur; continue }
    if (!cur) continue
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (hunk) { newLine = Number(hunk[1]); continue }
    if (raw.startsWith('+++') || raw.startsWith('---')) continue
    if (raw.startsWith('+')) { cur.added.push({ line: newLine, text: raw.slice(1) }); newLine++ }
    else if (raw.startsWith('-')) cur.removed.push({ text: raw.slice(1) })
    else if (!raw.startsWith('\\')) newLine++
  }
  return out
}

const basename = (p) => String(p).split('/').pop()
/** 스토리 파일이 그 테스트 파일의 삭제 사유를 적었나 — 같은 줄에 파일명 + 삭제/제거 어휘 */
export function deletedTestJustified(storyText, path) {
  const base = basename(path)
  return String(storyText ?? '').split(/\r?\n/).some((l) => l.includes(base) && /(삭제|제거|폐기|delete|removed?|obsolete)/i.test(l))
}

/** changes = [{status:'A'|'M'|'D'|'R…', path}] (git diff --name-status) · diff = 통합 diff · storyText = 스토리 md.
 *  block = 반드시 해소(qa RED 와 같은 취급) · warn = 매니페스트·요약에 기록. */
// Mask strings/comments without changing line positions. Fixture text is not executable test code.
export function maskJavaScript(text) {
  let code = '', comments = '', state = 'code', quote = '', escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], next = text[i + 1];
    if (state === 'string') {
      code += c === '\n' ? '\n' : ' ';
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === quote) state = 'code';
    } else if (state === 'line') {
      comments += c; code += c === '\n' ? '\n' : ' ';
      if (c === '\n') state = 'code';
    } else if (state === 'block') {
      comments += c; code += c === '\n' ? '\n' : ' ';
      if (c === '*' && next === '/') { comments += next; code += ' '; i++; state = 'code'; }
    } else if (c === '"' || c === "'" || c === '`') { state = 'string'; quote = c; code += ' '; }
    else if (c === '/' && (next === '/' || next === '*')) { state = next === '/' ? 'line' : 'block'; comments += c + next; code += '  '; i++; }
    else code += c;
  }
  return { code, comments };
}

export function testIntegrityFindings({ changes = [], diff = '', storyText = '' } = {}) {
  const out = []
  const push = (level, rule, file, line, detail, fp = '') => out.push({ level, rule, file, line: line || 0, detail, fp: normalizeFingerprint(fp) })
  for (const c of changes) {
    const st = String(c.status ?? '')[0]
    const p = String(c.path ?? '').replace(/\\/g, '/')
    if (st === 'D' && TEST_FILE_RE.test(p)) {
      if (deletedTestJustified(storyText, p)) push('block', 'deleted-test-justified', p, 0, '테스트 파일 삭제 — 스토리에 사유 기재됨')
      else push('block', 'deleted-test', p, 0, '테스트 파일이 삭제됐는데 스토리 파일에 삭제 사유가 없다(실패 테스트 삭제 금지)')
    }
  }
  const files = splitDiffByFile(diff)
  for (const [path, f] of Object.entries(files)) {
    const isTest = TEST_FILE_RE.test(path)
    const scan = maskJavaScript(f.added.map(a => a.text).join('\n'));
    const codeLines = scan.code.split('\n');
    for (const [index, a] of f.added.entries()) {
      const t = a.text, executable = codeLines[index]
      if (/\b(it|test|describe)\.only(?:\.each)?\s*\(/.test(executable)) push('block', 'test-only', path, a.line, '`.only` 는 나머지 테스트를 조용히 끈다 — 커밋 전 제거', t)
      if (/\b(it|test|describe)\.(?:skip|skipIf|runIf)\s*\(|\bx(it|test|describe)\s*\(|\btest\.todo\s*\(/.test(executable)) push('block', 'test-skip', path, a.line, '테스트 skip/todo 추가 — 사유가 스토리에 있어야 한다', t)
      if (/@ts-ignore/.test(t) && /@ts-ignore/.test(scan.comments)) push('block', 'ts-ignore', path, a.line, '@ts-ignore 추가 — 타입 오류 은폐 의심(@ts-expect-error + 사유 권장)', t)
      if (/eslint-disable/.test(t) && /eslint-disable/.test(scan.comments)) push('block', 'eslint-disable', path, a.line, 'eslint-disable 추가 — 규칙 비활성화 사유 필요', t)
      if (isTest && /expect\(\s*true\s*\)\.toBe\(\s*true\s*\)|expect\(\s*1\s*\)\.toBe\(\s*1\s*\)|assert\.ok\(\s*(?:1|true)\s*\)|assert\.(?:equal|strictEqual)\(\s*(true\s*,\s*true|1\s*,\s*1)\s*\)/.test(executable)) push('block', 'trivial-assertion', path, a.line, '항상 참인 단언 — 결함을 재현하지 못한다', t)
      if (CONFIG_COVERAGE_RE.test(path) && /exclude\s*:/.test(t)) push('block', 'coverage-exclude', path, a.line, '커버리지·테스트 exclude 추가 — 사유 필요', t)
      // 빈 테스트 본문 — `it('x', () => {})` 은 언제나 통과한다(단언 0). trivial assertion 과 같은 갈래.
      if (isTest && /\b(it|test)\s*\(\s*(['"`])[^'"`]*\2\s*,\s*(async\s*)?\(\s*\)\s*=>\s*\{\s*\}\s*\)/.test(t)) push('block', 'empty-test', path, a.line, '본문이 빈 테스트 — 단언 0건이라 언제나 통과한다', t)
    }
    // 게이트 자체를 손대 통과시키는 가장 싼 우회(F32) — qa/lint/typecheck/test 스크립트 · tsconfig · eslint/vite 설정
    if (GATE_CONFIG_RE.test(path)) {
      const touched = f.added.filter((a) => path === 'package.json' ? /"(qa|lint|typecheck|test|build)"\s*:/.test(a.text) : true)
      if (touched.length) push('warn', 'gate-config-changed', path, touched[0].line, '품질 게이트 정의(스크립트·tsconfig·eslint/vite 설정)가 바뀌었다 — 통과 우회 의심 · 사유 필요', touched[0].text)
    }
    const addedText = f.added.map(a => a.text).join('\n');
    if (isTest && !out.some(finding => finding.file === path && finding.rule === 'empty-test') && /\b(?:it|test)\s*\(\s*,\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{\s*\}\s*\)/.test(scan.code)) push('block', 'empty-test', path, 0, 'empty multiline test');
    if (isTest && /\b(?:only|skip)\s*:\s*true/.test(scan.code)) push('block', 'test-skip', path, 0, 'test options disable/focus tests');
    if (/istanbul ignore|c8 ignore|v8 ignore|coverage ignore|node:coverage\s+(?:disable|ignore)/i.test(scan.comments)) push('block', 'coverage-exclude', path, 0, 'coverage ignore directive added');
    if (/(?:eslint|tsconfig|vitest|jest|package).*?(?:json|[cm]?[jt]s)$/.test(path) && /(?:strict|noImplicitAny|strictNullChecks|checkJs)"?\s*:\s*false|(?:skipLibCheck|passWithNoTests)"?\s*:\s*true|--(?:no-check|passWithNoTests)|\|\|\s*(?:true|exit 0)|"(?:lint|typecheck|test(?::[^" ]+)?)"\s*:\s*"(?:echo|true|exit 0)/.test(addedText)) push('block', 'gate-config-weakened', path, 0, 'quality configuration weakened');
    if (/(?:eslint|tsconfig|vitest|jest|nyc|c8|package).*?(?:json|[cm]?[jt]s)$/.test(path) && /(?:"[^"]+"|'[^']+')\s*:\s*['"]off['"]|noCheck\s*:\s*true|coveragePathIgnorePatterns|testPathIgnorePatterns|--coverage[= ]false/.test(addedText)) push('block', 'gate-config-weakened', path, 0, 'disabled rule/test/coverage setting');
    if (GATE_CONFIG_RE.test(path)) {
      for (const key of ['lines', 'branches', 'functions', 'statements']) {
        const re = new RegExp(`${key}["']?\\s*:\\s*(\\d+(?:\\.\\d+)?)`);
        const old = re.exec(f.removed.map(a => a.text).join('\n')), next = re.exec(addedText);
        if (old && next && Number(next[1]) < Number(old[1])) push('block', 'coverage-threshold-lowered', path, 0, key + ' threshold decreased');
      }
    }
    if (isTest && f.removed.some(a => /to(?:Be|Equal|StrictEqual)\s*\(|assert\.(?:equal|strictEqual|deepEqual)/.test(a.text)) && /toBeTruthy\s*\(|toBeDefined\s*\(|assert\.ok\s*\(/.test(addedText)) push('block', 'assertion-weakened', path, 0, 'specific assertion replaced with weaker truthiness check');
    if (isTest) {
      const removedCases = f.removed.filter(a => /\b(?:it|test)\s*\(/.test(a.text)).length;
      const addedCases = f.added.filter(a => /\b(?:it|test)\s*\(/.test(a.text)).length;
      if (removedCases > addedCases) push('block', 'deleted-test-case', path, 0, 'test cases removed');
      const removedExpect = f.removed.filter((r) => /\b(?:expect\s*\(|assert(?:\.[\w]+)?\s*\()/.test(r.text)).length
      const addedExpect = f.added.filter((r) => /\b(?:expect\s*\(|assert(?:\.[\w]+)?\s*\()/.test(r.text)).length
      // 순 감소 2 이상 = 「단언 3개를 항상-참 1개로 바꾼」 류. 경고일 뿐이라(차단 아님) 오탐 비용은 기록 한 줄이다.
      if (removedExpect > addedExpect) push('block', 'assertion-weakened', path, 0, `단언 ${removedExpect}개 제거 · ${addedExpect}개 추가 — 단언 약화 의심`, `-${removedExpect}/+${addedExpect}`)
    }
  }
  return out
}

// ── 조건부 게이트 트리거 ───────────────────────────────────────────────────────────────
const SEC_PATH_RE = /(auth|login|session|token|permission|role|rls|polic|secret|vault|upload|migrations\/|functions\/|middleware|guard)/i
const SEC_DIFF_RE = /\b(auth\.|jwt|bearer|password|secret|service_role|api[_-]?key|create policy|alter policy|grant |revoke |security definer|dangerouslySetInnerHTML|innerHTML|eval\(|new Function\(|multipart|upload|cookie|cors)/i
const PERF_PATH_RE = /(pagination|cache|batch|worker|queue|image|resize|export|report|chart)/i
const PERF_DIFF_RE = /(paginat|\.range\(|\.limit\(|cache|memo(ize)?|batch|Promise\.all|createObjectURL|FileReader|canvas|sharp|resize|for \(.*of .*\)\s*\{[^}]*await|while \(true\))/i

export function securityTriggers({ files = [], diff = '' } = {}) {
  const reasons = []
  for (const f of files) if (SEC_PATH_RE.test(f)) reasons.push(`경로: ${f}`)
  const added = String(diff ?? '').split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++'))
  for (const l of added) { const m = SEC_DIFF_RE.exec(l); if (m) { reasons.push(`diff: ${m[0]}`); if (reasons.length > 12) break } }
  return { required: reasons.length > 0, reasons: [...new Set(reasons)].slice(0, 12) }
}
export function performanceTriggers({ files = [], diff = '' } = {}) {
  const reasons = []
  for (const f of files) if (PERF_PATH_RE.test(f)) reasons.push(`경로: ${f}`)
  const added = String(diff ?? '').split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++'))
  for (const l of added) { const m = PERF_DIFF_RE.exec(l); if (m) { reasons.push(`diff: ${m[0].slice(0, 40)}`); if (reasons.length > 12) break } }
  return { required: reasons.length > 0, reasons: [...new Set(reasons)].slice(0, 12) }
}

// ── 매니페스트 ────────────────────────────────────────────────────────────────────────
/** qa 사슬(typecheck→lint→test)에서 각 단계 판정: 통과면 사슬 전부 pass · 실패면 그 단계 fail, 앞은 pass, 뒤는 not-run */
export function qaSubchecks({ chain = [], qaExit = null, failureKind = 'unknown' } = {}) {
  const out = {}
  if (qaExit === null) { for (const s of chain) out[chainToKind[s] ?? s] = 'not-run'; return out }
  if (qaExit === 0) { for (const s of chain) out[chainToKind[s] ?? s] = 'pass'; return out }
  const idx = chain.findIndex((s) => (chainToKind[s] ?? s) === failureKind)
  chain.forEach((s, i) => { const k = chainToKind[s] ?? s; out[k] = idx < 0 ? 'unknown' : i < idx ? 'pass' : i === idx ? 'fail' : 'not-run' })
  return out
}

export const MANIFEST_SCHEMA = 'batch-24-multiag/verification/1'
export function buildVerificationManifest({ story, generatedAt, branch = '', commit = '', workers = {}, gates = {}, qa = {}, integrity = [], repair = {}, review = null, security = {}, performance = {}, escalation = null, notes = [] } = {}) {
  const sub = qaSubchecks({ chain: qa.chain ?? [], qaExit: qa.exit ?? null, failureKind: qa.failureKind ?? 'unknown' })
  const gate = (name) => (gates?.[name]?.available ? undefined : `n/a(package.json scripts 에 ${name} 없음)`)
  const checks = {
    qa: qa.exit === null || qa.exit === undefined ? 'not-run' : qa.exit === 0 ? 'pass' : 'fail',
    typecheck: sub.typecheck ?? (gates?.typecheck?.available ? 'unknown' : gate('typecheck')),
    lint: sub.lint ?? (gates?.lint?.available ? 'unknown' : gate('lint')),
    build: sub.build ?? (gates?.build?.available ? 'not-run' : gate('build')),
    unit: sub.test ?? (gates?.test?.available ? 'unknown' : gate('test')),
    integration: 'unknown(mock/픽스처 통과는 운영 통합 성공이 아니다 — landing 후 통합 게이트가 별도)',
    coverage: gates?.coverage?.available ? (qa.coverage ?? 'not-run') : 'n/a(coverage 스크립트 없음)',
    // 트리거 + 스크립트 있음 = **실제로 실행한다**(#10) — 그 결과(pass/fail)를 그대로 싣는다.
    security: security.required ? (gates?.security?.available ? (security.result ?? qa.security ?? 'not-run') : 'required-missing(트리거됐으나 프로젝트에 보안 테스트 스크립트 없음)') : 'not-required',
    performance: performance.required ? (gates?.performance?.available ? (performance.result ?? qa.performance ?? 'not-run') : 'required-missing(트리거됐으나 성능 테스트 스크립트 없음)') : 'not-required',
    e2e: gates?.e2e?.available ? (qa.e2e ?? 'not-run(배치 종료 후 1회 · --e2e)') : 'n/a(e2e 스크립트 없음)',
  }
  return {
    schema: MANIFEST_SCHEMA, story, generatedAt, branch, commit,
    workers, checks,
    triggers: { security: security.reasons ?? [], performance: performance.reasons ?? [] },
    // 실행한 조건부 게이트의 실물 기록 — 무엇을 어떤 exit 로 돌렸는지(안 돌렸으면 script 가 없다).
    conditionalGates: {
      security: { script: security.script ?? null, exit: security.exit ?? null, result: security.result ?? (security.required ? 'not-run' : 'not-required') },
      performance: { script: performance.script ?? null, exit: performance.exit ?? null, result: performance.result ?? (performance.required ? 'not-run' : 'not-required') },
    },
    integrity, repair: { attempts: repair.attempts ?? 0, signatures: repair.signatures ?? [], exhausted: Boolean(repair.exhausted) },
    review, escalation, notes,
  }
}

// ── 에스컬레이션 보고 ─────────────────────────────────────────────────────────────────
/** 사람을 부를 때의 고정 6절 — 「어떻게 할까요?」 금지. 문자열 하나로 돌려준다(알림·로그·매니페스트 공용). */
export function escalationReport({ story, stage, situation, cause, tried = [], options = [], recommendation, risk }) {
  const li = (xs) => (xs.length ? xs.map((x, i) => `  ${i + 1}. ${x}`).join('\n') : '  (없음)')
  return [
    `🆘 사람 판단 필요 — [${story}] ${stage}`,
    `1) 상황: ${situation}`,
    `2) 원인: ${cause}`,
    `3) 이미 시도한 것:\n${li(tried)}`,
    `4) 선택지:\n${li(options)}`,
    `5) 추천: ${recommendation}`,
    `6) 위험도: ${risk}`,
  ].join('\n')
}

/** 엔진 원장(state.json)의 quality 압축 — 지문이 `keepFingerprint`(지금 코드)와 다른 항목은 다시 재사용되지 않는다
 *  (재사용은 같은 지문일 때만). 그런 항목은 편성기(plan-queue 리뷰 대기 판정)가 읽는 qaExit·policy.verdict 만 남기고
 *  지문과 상세(게이트·보안 원문)는 버린다 — 지문이 없으니 어떤 재사용 비교도 걸리지 않는다.
 *  (2026-10-19 실사고) 끝난 스토리 264건의 상세가 영구히 쌓여 state.json 이 170MB → 깃허브 파일 100MB 한도로
 *  10-15부터 체인 push 가 매 배치 실패(원격에 auto/2026-10-16~19 없음 · 미푸시 393 커밋). 순수 함수 — 새 객체를 돌려준다. */
export function compactQualityLedger(quality = {}, keepFingerprint) {
  const out = {}
  for (const [k, v] of Object.entries(quality ?? {})) {
    if (!v || typeof v !== 'object') continue
    if (v.compacted || (keepFingerprint && v.fingerprint === keepFingerprint)) { out[k] = v; continue }
    const verdict = v.result?.policy?.verdict
    out[k] = { compacted: true, result: { qaExit: v.result?.qaExit ?? null, ...(verdict !== undefined ? { policy: { verdict } } : {}) } }
  }
  return out
}
