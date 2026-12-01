// 깃러너 C안(👤 2026-11-29 「추천으로」) 판정 함수 시험 — node --test git-runner/scripts/gitrunner-lib.test.mjs
// 🔴 거짓 통과가 거짓 멈춤보다 위험하다: 애매하면 전부 「멈춤(이유 있음)」 쪽이어야 한다. DB·네트워크 0.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dbPlan, envDiff, labelOnlyReason, parseConstraintDef, rowsOf, sharedNewReason, sqlStatements, topicOf, uniquePlan, unsafeExpr, widenMismatch, widenSql } from './gitrunner-lib.mjs'

test('운영 읽기 결과 — 앞 경고 줄을 건너뛰고 배열·rows 둘 다 읽는다', () => {
  assert.deepEqual(rowsOf('Warning: deprecated\nTarget: project x\n[\n  {"def": "a"}\n]\n'), [{ def: 'a' }])
  assert.deepEqual(rowsOf('{"rows":[{"dup":0}]}'), [{ dup: 0 }])
  // CLI 3.x 실물 모양(11-29 운영 읽기) — 경계 표식·경고 칸 + 뒤에 새 판 안내 2줄
  assert.deepEqual(rowsOf('Warning: x\nTarget: project p (not the linked project)\n{\n  "boundary": "b",\n  "rows": [\n    {\n      "def": "CHECK (1)"\n    }\n  ],\n  "warning": "w"\n}\nA new version of Supabase CLI is available: v3.4.0\nWe recommend updating'), [{ def: 'CHECK (1)' }])
  assert.equal(rowsOf('error: login'), null)
  assert.equal(rowsOf('[ broken'), null)
})

test('A1 실측 질의 — 이름이 단순할 때만', () => {
  assert.match(widenSql('public.notifications', 'notifications_type_check'), /conname = 'notifications_type_check'/)
  assert.equal(widenSql('public.x; drop', 'c'), null)
  assert.equal(widenSql('public.x', "c'--"), null)
})

test('pg_get_constraintdef 읽기 — text · varchar · 값 1개 · 그 밖은 null', () => {
  assert.deepEqual(parseConstraintDef("CHECK ((type = ANY (ARRAY['a'::text, 'b''c'::text])))"), { column: 'type', values: ['a', "b'c"] })
  assert.deepEqual(parseConstraintDef("CHECK (((kind)::text = ANY ((ARRAY['x'::character varying, 'y'::character varying])::text[])))"), { column: 'kind', values: ['x', 'y'] })
  assert.deepEqual(parseConstraintDef("CHECK ((type = 'a'::text))"), { column: 'type', values: ['a'] })
  assert.equal(parseConstraintDef("CHECK (((type = ANY (ARRAY['a'::text])) OR (type IS NULL)))"), null)
  assert.equal(parseConstraintDef("CHECK ((type = ANY (ARRAY['a'::text]))) NOT VALID"), null)
  assert.equal(parseConstraintDef('CHECK ((char_length(type) < 10))'), null)
})

const ITEM = { constraint: 'notifications_type_check', column: 'type', prev: ['a', 'b'], next: ['a', 'b', 'c'] }
test('A1 대조 — 운영 = 직전 원문 · 새 목록이 다 품으면 통과', () => {
  assert.equal(widenMismatch(ITEM, [{ def: "CHECK ((type = ANY (ARRAY['b'::text, 'a'::text])))" }]), null)
})
test('A1 대조 — 하나라도 다르면 멈춤', () => {
  assert.match(widenMismatch(ITEM, [{ def: "CHECK ((type = ANY (ARRAY['a'::text, 'b'::text, 'z'::text])))" }]), /운영에만 z/)
  assert.match(widenMismatch(ITEM, [{ def: "CHECK ((type = ANY (ARRAY['a'::text])))" }]), /원문에만 b/)
  assert.match(widenMismatch(ITEM, [{ def: "CHECK ((kind = ANY (ARRAY['a'::text, 'b'::text])))" }]), /칸/)
  assert.match(widenMismatch(ITEM, []), /0개/)
  assert.match(widenMismatch(ITEM, null), /읽기 실패/)
  assert.match(widenMismatch(ITEM, [{ def: 'CHECK ((x > 0))' }]), /읽지 못함/)
  // 원문 판정이 틀려 새 목록이 운영 값을 빼는 경우도 막는다
  assert.match(widenMismatch({ ...ITEM, next: ['a', 'c'] }, [{ def: "CHECK ((type = ANY (ARRAY['a'::text, 'b'::text])))" }]), /뺌/)
})

test('질문 주제 — 업무 말 4가지 · 나머지는 깃러너 창 기술 확인', () => {
  assert.equal(topicOf('능동 객체(cron.schedule)'), '예약 실행·자동 알림/발송 켜기')
  assert.equal(topicOf('트리거 생성'), '예약 실행·자동 알림/발송 켜기')
  assert.equal(topicOf('DELETE(기존 자료)'), '기존 자료 바꾸기·지우기')
  assert.equal(topicOf('DROP'), '자료 칸·표 없애기·바꾸기')
  assert.equal(topicOf('RLS 축소(RESTRICTIVE 정책)'), '권한 줄이기')
  assert.equal(topicOf('알 수 없는 문장'), null)
  assert.equal(topicOf('판정 불가 — 사람 확인(DO 블록)'), null)
})

test('판정 보고서 → 넓히기 · 질문 · 기술 확인', () => {
  const p = dbPlan({ files: [
    { name: 'a.sql', verdict: 'additive', findings: [] },
    { name: 'b.sql', verdict: 'widening', findings: [], widening: [{ table: 'public.n', constraint: 'n_type_check', column: 'type', prev: ['a'], next: ['a', 'b'], added: ['b'] }] },
    { name: 'c.sql', verdict: 'approval', findings: [{ kind: '능동 객체(cron.schedule)' }, { kind: '능동 객체(cron.schedule)' }] },
    { name: 'd.sql', verdict: 'approval', findings: [{ kind: '알 수 없는 문장' }] },
  ] })
  assert.deepEqual(p.widen.map((w) => [w.file, w.constraint]), [['b.sql', 'n_type_check']])
  assert.deepEqual(p.ask, [{ file: 'c.sql', topic: '예약 실행·자동 알림/발송 켜기' }])
  assert.deepEqual(p.tech, [{ file: 'd.sql', kind: '알 수 없는 문장' }])
})

const POLICY = [
  "import x from './y.ts'",                                                   // 1
  'export const TEAMS_TYPE_LABELS: Record<string, string> = {',               // 2
  "  assigned: '배정되었습니다',",                                             // 3
  '  // 5.56 휴면 라벨',                                                      // 4
  "  attendance_daily_summary: '오늘 근태 아침 요약이 준비되었습니다',",       // 5
  "  lead: '새 문의',",                                                         // 6
  '}',                                                                         // 7
  'export function send() { return 1 }',                                       // 8
].join('\n')
const diff = (body) => `diff --git a/supabase/functions/outbox-dispatch/policy.ts b/supabase/functions/outbox-dispatch/policy.ts\nindex 1..2 100644\n--- a/supabase/functions/outbox-dispatch/policy.ts\n+++ b/supabase/functions/outbox-dispatch/policy.ts\n${body}\n`
test('A2 이름표 — 사전 안 줄 더하기만이면 통과(5.56 모양)', () => {
  assert.equal(labelOnlyReason(diff("@@ -3,0 +4,2 @@\n+  // 5.56 휴면 라벨\n+  attendance_daily_summary: '오늘 근태 아침 요약이 준비되었습니다',"), () => POLICY), null)
})
test('A2 이름표 — 발송 논리가 바뀌면 멈춤', () => {
  assert.match(labelOnlyReason(diff("@@ -8 +8 @@\n-export function send() { return 1 }\n+export function send() { return 2 }"), () => POLICY), /지운 줄/)
  assert.match(labelOnlyReason(diff('@@ -7,0 +8,1 @@\n+export function send() { return 1 }'), () => POLICY), /사전 밖/)
  assert.match(labelOnlyReason(diff('@@ -5,0 +6,1 @@\n+  lead: `${x}`,'), () => POLICY), /모양이 아님/)
  assert.match(labelOnlyReason(diff("@@ -5,0 +6,1 @@\n+  lead: '새' + send(),"), () => POLICY), /모양이 아님/)
  assert.match(labelOnlyReason('diff --git a/supabase/functions/outbox-dispatch/new.ts b/supabase/functions/outbox-dispatch/new.ts\nnew file mode 100644\n@@ -0,0 +1 @@\n+x', () => ''), /파일 추가/)
  assert.match(labelOnlyReason('', () => ''), /바뀐 줄 없음/)
})
test('A2 이름표 — 기존 키를 한 줄 더 적어 덮어쓰기 · 허용 목록 밖 파일 = 멈춤(sol r1)', () => {
  const dup = POLICY.replace("  lead: '새 문의',", "  lead: '새 문의',\n  assigned: '다른 문구',")
  assert.match(labelOnlyReason(diff("@@ -6,0 +7,1 @@\n+  assigned: '다른 문구',"), () => dup), /두 번 이상/)
  const other = 'diff --git a/supabase/functions/outbox-dispatch/x.ts b/supabase/functions/outbox-dispatch/x.ts\nindex 1..2 100644\n@@ -2,0 +3,1 @@\n+  a: \'b\','
  assert.match(labelOnlyReason(other, () => 'export const X_LABELS = {\n  c: \'d\',\n  a: \'b\',\n}'), /허용 목록 밖/)
})

test('비밀값 읽기 비교 — 공백·백틱도 이름으로 · 이름 없는 읽기는 판독 불가(sol r1)', () => {
  const before = ["const a = Deno.env.get('A')\nDeno.serve(() => 1)"]
  assert.deepEqual(envDiff(before, ["const a = Deno.env.get('A')\nconst b = Deno.env.get( `NEW_TOKEN` )\nDeno.serve(() => 1)"]), { added: ['NEW_TOKEN'], unreadable: null })
  assert.match(envDiff(before, ["const a = Deno.env.get('A')\nconst all = Deno.env.toObject()\nDeno.serve(() => 1)"]).unreadable, /Deno 사용/)
  assert.match(envDiff(before, ["const a = Deno.env.get('A')\nconst k = 'X'; const v = Deno.env.get(k)\nDeno.serve(() => 1)"]).unreadable, /Deno 사용/)
  assert.deepEqual(envDiff(before, before), { added: [], unreadable: null })
  // astra r1 — 이름 없는 읽기는 개수가 같아도(문자열만 바꿔도) 판독 불가 · 설명 줄 속 이름을 진짜 읽기로 바꾸면 새 이름
  const dyn = ["const key = 'OLD'\nconst v = Deno.env.get(key)"]
  assert.match(envDiff(dyn, ["const key = 'NEW'\nconst v = Deno.env.get(key)"]).unreadable, /정적으로 모름/)
  assert.deepEqual(envDiff(["// Deno.env.get('NEW') 는 나중에"], ["const v = Deno.env.get('NEW')"]).added, ['NEW'])
  assert.equal(envDiff(['// `Deno.env.get` 은 셋뿐'], ['// `Deno.env.get` 은 넷뿐']).unreadable, null)
  // astra r2 — 블록 주석 뒤에 코드가 있는 줄은 코드 줄
  assert.deepEqual(envDiff(["const v = Deno.env.get('OLD')"], ["/* 설정 */ const v = Deno.env.get('NEW')"]).added, ['NEW'])
  assert.deepEqual(envDiff(['x'], [' * Deno.env.get(\'NEW\') 설명', ' */']).added, [])
  // astra r3 — 앞 판의 주석 속 이름은 읽기가 아니다(같은 줄에 코드가 있어도)
  assert.deepEqual(envDiff(["/* Deno.env.get('NEW') */ const v = 0"], ["const v = Deno.env.get('NEW')"]).added, ['NEW'])
  assert.deepEqual(envDiff(["const u = 'https://x' // Deno.env.get('NEW')"], ["const u = 'https://x'; const v = Deno.env.get('NEW')"]).added, ['NEW'])
  assert.deepEqual(envDiff(["const u = 'a//b'; const v = Deno.env.get('OLD')"], ["const u = 'a//b'; const v = Deno.env.get('OLD')"]).added, [])
})

test('A3 유일 색인 — 운영 중복 실측 질의(NULL 행 제외 · 조건 반영)', () => {
  assert.match(uniquePlan('create unique index if not exists q on t (a);').bad, /if not exists/)
  const r = uniquePlan('create unique index q_no_uniq on public.quotes (company_id, lower(doc_no)) where deleted_at is null;')
  assert.equal(r.items.length, 1)
  assert.equal(r.items[0].table, 'public.quotes')
  assert.equal(r.items[0].sql, 'select count(*)::int as dup from (select 1 from public.quotes where (company_id) is not null and (lower(doc_no)) is not null and (deleted_at is null) group by company_id, lower(doc_no) having count(*) > 1) x')
  assert.match(uniquePlan('create unique index x on t (a) nulls not distinct;').items[0].sql, /from public\.t group by a having/)
  assert.deepEqual(uniquePlan('create index x on t (a);').items, [])
})
test('A3 유일 색인 — 읽지 못하면 멈춤', () => {
  assert.ok(uniquePlan('create unique index concurrently x on t (a);').bad)
  assert.ok(uniquePlan('create unique index x on t using gin (a);').bad)
  assert.ok(uniquePlan('create unique index x on t (a desc);').bad)
  assert.ok(uniquePlan("create unique index x on t ((a || 'x'));").bad)
  assert.ok(uniquePlan('create unique index x on t (a) include (b);').bad)
})

test('SQL 훑기 — 문자열 속 -- · ; 는 주석·문장 끝이 아니다(astra r1)', () => {
  assert.deepEqual(sqlStatements("insert into m(v) values ('--'); create unique index uq on t(a);").map((x) => x.trim()), ["insert into m(v) values ('--')", 'create unique index uq on t(a)'])
  assert.deepEqual(sqlStatements("select 'a;b'; -- 주석 ; \ncreate function f() returns int as $f$ select 1; $f$ language sql;").map((x) => x.trim()), ["select 'a;b'", 'create function f() returns int as $$ language sql'])
  assert.match(uniquePlan("insert into m(v) values ('--'); create unique index if not exists uq on t(a);").bad, /if not exists/)
})
test('A3 색인 식 — 하위 질의·허용 밖 함수는 운영 질의를 만들지 않는다(astra r1)', () => {
  assert.match(uniquePlan('create unique index uq on public.t(a) where (select true from pg_sleep(30));').bad, /쓸 수 없는 낱말|허용 목록 밖/)
  assert.match(uniquePlan('create unique index uq on public.t (pg_sleep(1));').bad, /허용 목록 밖/)
  assert.equal(unsafeExpr("status in ('a', 'b') and deleted_at is null"), null)
  assert.equal(unsafeExpr('lower(email)::text'), null)
  assert.match(unsafeExpr('"pg_sleep"(30) is null'), /큰따옴표 이름 함수/)
  // astra r2 — 한 줄로 만들 때 문자열 안 공백은 그대로
  assert.match(uniquePlan("create unique index uq on t (a)\n where status = 'a  b';").items[0].sql, /status = 'a {2}b'/)
  // 여러 줄 조건 = 한 줄 질의
  const r = uniquePlan('create unique index uq on t (a)\n  where deleted_at is null\n  and archived_at is null;')
  assert.equal(r.items[0].sql.includes('\n'), false)
  assert.match(r.items[0].sql, /\(deleted_at is null and archived_at is null\)/)
})

test('공용 _shared — 새 파일 + 부르는 곳 0 만 통과 · 그 밖은 전부 이유', () => {
  const P = 'supabase/functions/_shared/m365Graph.ts'
  const A = [{ status: 'A', path: P }], SELF = { path: P, text: 'export const m365Graph = 1' }
  const fnFile = (text) => ({ path: 'supabase/functions/x/index.ts', text })
  assert.equal(sharedNewReason(A, [SELF, fnFile("import { a } from '../_shared/other.ts'\nawait import('npm:x')")]), null)
  assert.match(sharedNewReason([{ status: 'M', path: P }], [SELF]), /(판에서 파일을 읽지 못함|새 파일·내용 수정이 아님)/)
  assert.match(sharedNewReason([{ status: 'D', path: P }], [SELF]), /(판에서 파일을 읽지 못함|새 파일·내용 수정이 아님)/)
  assert.match(sharedNewReason([...A, { status: 'M', path: 'supabase/functions/_shared/cors.ts' }], [SELF]), /(판에서 파일을 읽지 못함|새 파일·내용 수정이 아님)/)
  assert.match(sharedNewReason(A, [SELF, fnFile("import { a } from '../_shared/M365graph.ts'")]), /부르는 곳/)
  assert.match(sharedNewReason(A, [SELF, { path: 'supabase/functions/deno.json', text: '{"imports":{"g":"./_shared/m365Graph.ts"}}' }]), /부르는 곳/)
  assert.match(sharedNewReason(A, [SELF, fnFile('await import(`../_shared/${n}.ts`)')]), /판독 불가/)
  assert.match(sharedNewReason(A, [SELF, fnFile("await import('../_shared/' + n)")]), /판독 불가/)
  assert.match(sharedNewReason(A, []), /읽지 못함/)
  assert.match(sharedNewReason(A, [SELF, fnFile("const c = /[/*]/\nawait import('../_shared/' + n)")]), /판독 불가/)
  assert.equal(sharedNewReason(A, [SELF, fnFile("  // ── 동작 ③: import(Story 1.119)\n * claim·import(1.119)")]), null)
  assert.match(sharedNewReason(A, [SELF, fnFile('import /* x */ (path)')]), /판독 불가/)
  assert.match(sharedNewReason(A, [SELF, fnFile('const n = 2\n * (await import(`../_shared/${key}.ts`)).f')]), /판독 불가/)
  assert.match(sharedNewReason(A, [SELF, { path: 'supabase/config.toml', text: 'import_map = "./m.json"' }]), /판독 불가/)
  assert.match(sharedNewReason([{ status: 'A', path: 'supabase/functions/_shared/a.json' }], []), /이름 모양/)
  assert.match(sharedNewReason([], []), /찾지 못함/)
  assert.match(sharedNewReason([...A, { status: 'M', path: 'supabase/functions/x/index.ts' }], [SELF]), /함께 바뀜/)
  assert.match(sharedNewReason([...A, { status: 'D', path: 'supabase/functions/x/index.ts' }], [SELF]), /함께 바뀜/)
  assert.match(sharedNewReason([...A, { status: 'M', path: 'supabase/config.toml' }], [SELF]), /함께 바뀜/)
})
test('공용 _shared 수정 — 운영에서 부르는 곳 0 · 부르게 될 곳이 이번 새 기능뿐일 때만 통과', () => {
  const P = 'supabase/functions/_shared/m365Graph.ts', N = 'supabase/functions/new-fn/index.ts', C = 'supabase/config.toml'
  const E = [{ status: 'M', path: P }, { status: 'A', path: N }, { status: 'M', path: C }]
  const c0 = '[functions.old]\nverify_jwt = true\n\n[auth]\nx = 1\n'
  const c1 = '[functions.old]\nverify_jwt = true\n\n# m365Graph 설명\n[functions.new-fn]\nenabled = true\nverify_jwt = false\n\n[auth]\nx = 1\n'
  const old = { path: 'supabase/functions/old/index.ts', text: 'export {}' }
  const B = [{ path: P, text: 'v1' }, old, { path: C, text: c0 }]
  const T = [{ path: P, text: 'v2' }, old, { path: N, text: "import { a } from '../_shared/m365Graph.ts'" }, { path: C, text: c1 }]
  const setT = (path, text) => T.map((t) => (t.path === path ? { path, text } : t))
  const setB = (path, text) => B.map((t) => (t.path === path ? { path, text } : t))
  assert.equal(sharedNewReason(E, T, B), null)
  assert.match(sharedNewReason(E, T, setB(old.path, "import '../_shared/m365Graph.ts'")), /운영에서 이미/)
  assert.match(sharedNewReason(E, setT(old.path, "import '../_shared/m365Graph.ts'"), B), /부르는 곳/)
  assert.match(sharedNewReason([...E, { status: 'A', path: 'supabase/functions/new-fn/deno.json' }], T, B), /함께 바뀜/)
  assert.match(sharedNewReason([{ status: 'D', path: P }, E[1], E[2]], T, B), /새 파일·내용 수정이 아님/)
  assert.match(sharedNewReason(E, T, [...B, { path: 'supabase/functions/new-fn/old.ts', text: '' }]), /함께 바뀜/)
  assert.match(sharedNewReason(E, setT(C, c1.replace('verify_jwt = true', 'verify_jwt = false')), B), /함께 바뀜/)
  assert.match(sharedNewReason(E, setT(C, c1.replace('enabled = true', 'import_map = "./x.json"')), B), /함께 바뀜/)
  assert.match(sharedNewReason(E, setT(C, c1 + 'y = 2\n'), B), /함께 바뀜/)
  assert.match(sharedNewReason(E, setT(C, c1.replace('enabled = true', 'enabled = true\nenabled = false')), B), /함께 바뀜/)
  assert.match(sharedNewReason([E[0], { status: 'A', path: 'supabase/functions/new-fn/helper.ts' }], T, B), /함께 바뀜/)
  assert.match(sharedNewReason(E, setT(C, c1 + '[functions.other]\nverify_jwt = false\n'), B), /함께 바뀜/)
  assert.match(sharedNewReason(E, setT(C, c0), [...B.slice(0, 2), { path: C, text: c0 + '[auth]\n' }]), /함께 바뀜/)
  assert.match(sharedNewReason(E, setT(old.path, "import { x } from '../../../tests/h/f.test.ts'"), B), /시험 파일·/)
  assert.match(sharedNewReason(E, setT(C, c1 + '[functions."new-fn"]\n'), setB(C, c0 + '[functions."new-fn"]\n')), /함께 바뀜/)
  assert.match(sharedNewReason(E, setT(C, '[functions]\nnew-fn = { enabled = true }\n' + c1), setB(C, '[functions]\nnew-fn = { enabled = true }\n' + c0)), /함께 바뀜/)
  assert.match(sharedNewReason(E, setT(N, 'await import(`../_shared/${n}.ts`)'), B), /판독 불가/)
})
test('공용 _shared 수정 — 이미 있던 기능이라도 같이 다시 배포되면 통과 · 그 밖은 멈춤(👤 2026-12-02)', () => {
  const P = 'supabase/functions/_shared/m365Graph.ts', I = 'supabase/functions/sync/index.ts', Y = 'supabase/functions/sync/policy.ts'
  const imp = "import { a } from '../_shared/m365Graph.ts'"
  const E = [{ status: 'M', path: P }, { status: 'M', path: I }]
  const old = { path: 'supabase/functions/old/index.ts', text: 'export {}' }
  const B = [{ path: P, text: 'v1' }, { path: I, text: imp }, { path: Y, text: imp }, old]
  const T = [{ path: P, text: 'v2' }, { path: I, text: imp + '\n' }, { path: Y, text: imp }, old]
  const put = (L, path, text) => L.map((t) => (t.path === path ? { path, text } : t))
  assert.equal(sharedNewReason(E, T, B), null)
  assert.equal(sharedNewReason([E[0], { status: 'M', path: Y }], T, B), null)
  assert.equal(sharedNewReason([...E, { status: 'A', path: 'supabase/functions/sync/teams.ts' }], T, B), null)
  assert.match(sharedNewReason([E[0]], T, B), /운영에서 이미/) // 부르는 기능이 같이 배포되지 않음
  assert.match(sharedNewReason(E, put(T, old.path, imp), put(B, old.path, imp)), /운영에서 이미/)
  assert.match(sharedNewReason(E, put(T, old.path, imp), B), /부르는 곳이 있음/)
  assert.match(sharedNewReason(E, T, [...B, { path: 'supabase/functions/_shared/mid.ts', text: "import './m365Graph.ts'" }]), /운영에서 이미/)
  assert.match(sharedNewReason([...E, { status: 'D', path: Y }], T, B), /함께 바뀜/)
  assert.match(sharedNewReason([E[0], { status: 'D', path: I }], T.filter((t) => t.path !== I), B), /함께 바뀜/)
  assert.match(sharedNewReason([...E, { status: 'M', path: 'supabase/functions/sync/deno.json' }], T, B), /함께 바뀜/)
  assert.match(sharedNewReason([...E, { status: 'M', path: 'supabase/config.toml' }], T, B), /함께 바뀜/)
  assert.match(sharedNewReason([...E, { status: 'M', path: old.path }], T, B), /판이 섞임/)
  assert.match(sharedNewReason([...E, { status: 'A', path: 'supabase/functions/pre/index.ts' }], [...T, { path: 'supabase/functions/pre/index.ts', text: imp }], B), /판이 섞임/)
  assert.match(sharedNewReason(E, T, B, ['sync']), /발송 담당/)
  assert.match(sharedNewReason([...E, { status: 'M', path: old.path }], T, B, ['old']), /발송 담당/)
  assert.match(sharedNewReason([{ status: 'D', path: P }, E[1]], T, B), /새 파일·내용 수정이 아님/)
})
