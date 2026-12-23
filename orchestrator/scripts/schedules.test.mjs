// schedules.test.mjs — O5 2차 시험: 예약 지시문·등록 절차 문서(references/schedules.md · insurance-prompt.md · alert-path.md)의 글 계약
// 실행: node --test orchestrator/scripts/schedules.test.mjs     (읽기만 — 아무것도 쓰지 않는다 · 예약을 만들거나 돌리지 않는다)
// 예약 창은 「지시문」 글만 보고 움직인다 — 그래서 지휘 창이 정한 수리 방향(임시 폴더 · 창 번호 · 정상 경로 수신 시험 · 현황판 재수집 · 승인 표)이
// 지시문에 글자로 들어 있는지, 그리고 그 글이 스크립트의 실제 낱말·규칙과 맞는지를 시험으로 묶어 둔다(문서만 고치고 코드와 어긋나는 일을 막는다).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { STAGE_LABEL, SEND_TRIES, SENDS_FILE } from './orch-report.mjs'
import { remainingLines } from './orch-record.mjs'
import * as A from './alert-lib.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (...rel) => readFileSync(join(HERE, '..', ...rel), 'utf8').replace(/\r\n/g, '\n')
const SCH = read('references', 'schedules.md'); const INS_DOC = read('references', 'insurance-prompt.md'); const PATH_DOC = read('references', 'alert-path.md'); const SKILL = read('SKILL.md')
/** 제목 바로 아래 ```text 코드 블록의 안쪽(예약에 글자 그대로 들어가는 지시문) */
function block(md, heading) {
  const at = md.indexOf(`\n${heading}\n`); assert.ok(at >= 0, `제목 없음: ${heading}`)
  const open = md.indexOf('```text\n', at); const close = md.indexOf('\n```', open + 8)
  assert.ok(open > at && close > open, `코드 블록 없음: ${heading}`)
  return md.slice(open + 8, close)
}
const DAILY = block(SCH, '## 지시문 — 총괄 매일 보고'); const INS = block(INS_DOC, '## 지시문')
const row = (label) => SCH.split('\n').find((l) => l.startsWith(`| ${label}`)) ?? ''

test('1 임시 폴더(astra high) — 고정 orch-tmp 폐기 · 회차마다 mktemp -d 로 OS 임시 폴더 안에 새 폴더 · 못 만들면 다른 폴더로 대신하지 않는다 · 승인 표도 「OS 임시 폴더 안 새 폴더」', () => {
  assert.match(DAILY, /T = 이번 회차의 임시 폴더: {3}cygpath -m "\$\(mktemp -d\)"/)
  assert.equal(/orch-tmp|작업 폴더 안에/.test(DAILY), false, '지시문에 고정 임시 폴더가 없다')
  assert.match(DAILY, /운영체제 임시 폴더 안에 \*\*방금 새로 만들어진\*\* 폴더/); assert.match(DAILY, /이미 있던 폴더 · 작업 폴더 · 총괄 폴더 · 러너 폴더 · 스킬 폴더를 T 로 쓰지 않는다/)
  assert.match(DAILY, /\*\*T 없음\*\* — 다른 폴더로 대신하지 않고/)
  // 지시문이 쓰는 파일은 전부 T 안이다(스크립트 출력 받기 · 남은 일 메모)
  const targets = [...DAILY.matchAll(/> "([^"]+)"/g)].map((m) => m[1]); assert.ok(targets.length >= 2)
  for (const t of targets) assert.match(t, /^T\/orch-(scan|report)\.json$/, t)
  assert.deepEqual([...new Set([...DAILY.matchAll(/--notes-file "([^"]+)"/g)].map((m) => m[1]))], ['T/orch-notes.txt'])
  assert.match(DAILY, /쓰는 곳은 T\(이번 회차에 새로 만든 임시 폴더\)와, 위 스크립트가 스스로 쓰는 C:\/Users\/user\/\.orchestrator 뿐이다/)
  // 승인 표
  assert.match(row('승인해도 되는 것'), /\*\*운영체제 임시 폴더 안 새 폴더\*\*/); assert.equal(/orch-tmp/.test(row('승인해도 되는 것')), false)
  assert.match(SCH, /작업 폴더\(`orch-tmp` 같은 고정 이름\)·홈 폴더 쓰기가 보이면 지운다/); assert.match(SKILL, /`<임시>` = \*\*이번 회차에 새로 만든 임시 폴더\*\*\(Bash `cygpath -m "\$\(mktemp -d\)"`/)
})

test('2 창 번호(astra high) — S = echo "$CLAUDE_CODE_SESSION_ID" · 비었거나 허용 글자 밖이면 인계·루프·발송을 하지 않고 「경보 길 저하 — 창 번호를 못 읽음」 · 분 단위 대체값 삭제', () => {
  assert.match(DAILY, /S = 이 창의 번호: {3}echo "\$CLAUDE_CODE_SESSION_ID"/)
  for (const doc of [DAILY, SCH, PATH_DOC, SKILL]) assert.equal(/sched-<|get_session/.test(doc), false, '세션 도구·분 단위 대체값이 남아 있지 않다')
  assert.match(DAILY, /\*\*S 없음\*\* — 값을 지어내지 않는다\(시각·임의 글자로 대신하지 않는다\)/)
  assert.match(DAILY, /아래 1번\(인계·루프 기동\)과 발송 덩어리를 \*\*하지 않고\*\*, 보고 맨 위에 「경보 길 저하 — 창 번호를 못 읽음」/); assert.match(DAILY, /\*\*S 없음이면 1번 전체를 건너뛴다\*\*/)
  assert.match(PATH_DOC, /`S` = 이 창의 번호\(Bash `echo "\$CLAUDE_CODE_SESSION_ID"`/); assert.match(SKILL, /`S` = 이 창의 번호 = Bash `echo "\$CLAUDE_CODE_SESSION_ID"` 의 출력/)
  // 지시문이 말하는 허용 글자 = 스크립트가 받는 글자(영문·숫자·_ . : - 80자) — 그 밖이면 스크립트도 거부한다
  assert.match(DAILY, /영문·숫자·_ \. : - 로만 된 80자 이하/)
  const ctx = () => A.openContext({ testDir: join(tmpdir(), 'orch-schedules-test', '.orchestrator'), env: {} }) // 시험 문맥(임시 폴더 아래 · 만들지 않는다) — takeover 는 owner 검사에서 먼저 걸려 아무것도 읽지도 쓰지도 않는다
  for (const bad of ['', ' ', 'a b', '세션', '$CLAUDE_CODE_SESSION_ID', 'x'.repeat(81)]) assert.throws(() => A.takeover(ctx(), bad, 0), (e) => e.exit === A.EXIT.USAGE, JSON.stringify(bad))
})

test('4 정상 경로 수신 시험(2차 astra high · 3차 둘 다 high) — 「전체 경로」 넷(ⓐ 러너 신호 · ⓑ 루프가 잡음 · ⓒ 그 창이 발송 · ⓓ 60분 안 received)을 모두 봐야 통과 · 창이 직접 만든 시험은 「간이 시험」 · 월요일 보험 시험 경보는 인정하지 않는다', () => {
  const r1 = row('1 | **휴대폰 수신 — 정상 경로**'); const r2 = row('2 | **휴대폰 수신 — 보험 단독 경로**')
  assert.match(r1, /\*\*월요일 보험 시험 경보는 이 확인으로 인정하지 않는다\*\*/); assert.match(r1, /루프가 고장 나 있어도 보험이 보내므로/)
  assert.match(r1, /\*\*넷\(ⓐ~ⓓ\)을 모두 확인했을 때만\*\* 통과/); assert.match(r1, /창이 직접 만든 시험\(`test-alert`\)도 \*\*간이 시험\*\*\(창 → 휴대폰 구간만\)이라 통과로 세지 않는다/)
  assert.match(r2, /월요일 보험 시험 경보는 \*\*이쪽\*\* 증거다 — 보낸 주체가 `insurance:` 로 시작/)
  const how = SCH.slice(SCH.indexOf('**1번 하는 법 — 전체 경로**'), SCH.indexOf('**간이 시험('))
  assert.ok(how.length > 200, '「1번 하는 법 — 전체 경로」 절이 있다')
  assert.match(how, /\*\*매일 보고 창이 띄운 루프\*\*가 잡음 → \*\*그 창이 발송\*\* → 휴대폰 → 60분 안 「받음」/); assert.match(how, /\*\*넷을 모두\*\* 봐야 통과다/)
  // 넷을 보는 법 — 어느 명령(LIB events --all)의 어느 칸인지가 표로 적혀 있다
  assert.match(how, /「방금 그 시험 사건을 `LIB events --all` 로 보여 주세요」/)
  const cell = (mark) => how.split('\n').find((l) => l.startsWith(`| ${mark} |`)) ?? ''
  assert.match(cell('ⓐ'), /러너가 낸 신호다/); assert.match(cell('ⓐ'), /`kind` 가 `new` · `project` 가 그 러너 · `quote\.id` 가 러너 창이 알려 준 시험 항목 id/)
  assert.match(cell('ⓑ'), /루프가 잡았다/); assert.match(cell('ⓑ'), /`by` 가 `owner:<창 번호>:<세대>`/)
  assert.match(cell('ⓒ'), /그 창이 보냈다/); assert.match(cell('ⓒ'), /`sends\[\]` 안의 같은 항목 하나\(같은 `sendId`\)에서 함께 본다/); assert.match(cell('ⓒ'), /그 항목의 `actor` 가 ⓑ 의 `by` 와 \*\*같은\*\* `owner:<창 번호>:<세대>`/)
  assert.match(cell('ⓓ'), /60분 안에 받았다/); assert.match(cell('ⓓ'), /ⓒ 와 \*\*같은 항목\*\*의 `status` 가 `received` 이고 `minutesToReceived`.*60 이하/)
  assert.match(how, /\*\*러너 창에 부탁한다\*\*: 「총괄 경보 길 수신 시험용으로 사람 필요 항목 1건 넣어 줘/); assert.match(how, /needs-human 계약\(O1\)의 시험 항목/); assert.match(how, /총괄 창은 러너 폴더에 쓰지 않는다/)
  assert.match(how, /통과 = ⓐ ∧ ⓑ ∧ ⓒ ∧ ⓓ/); assert.match(how, /1번은 \*\*미확인\*\*으로 남긴다 — 아래 간이 시험으로 대신 통과시키지 않는다/); assert.match(how, /시험한 날은 \*\*실제 정지 푸시 1건으로 세어진다\*\*/)
  assert.match(how, /`"actor"` 칸\(ⓒ — `owner:…` 총괄 창 \/ `insurance:…` 보험\)/)
  // 간이 시험(창이 직접 만든 시험 사건)은 따로 — 정상 경로 통과로 세지 않는다
  const quick = SCH.slice(SCH.indexOf('**간이 시험('), SCH.indexOf('## 설치'))
  assert.match(quick, /^\*\*간이 시험\(창 → 휴대폰 구간만 · 정상 경로 통과로 세지 않는다\)\*\*/); assert.match(quick, /`LIB test-alert` 로 사건을 \*\*직접\*\* 만든다/); assert.match(quick, /`kind` 가 `test` 이고 `project` 가 없다/)
  assert.match(quick, /\*\*월요일은 피한다\*\* — 그날의 시험 사건은 보험이 이미 만들었다/)
  // 창이 따르는 명령 정본(alert-path) — 전체 경로는 창이 사건을 만들지 않는다 · 네 칸 · 간이 시험 명령 · 주체 표기
  const sec = PATH_DOC.slice(PATH_DOC.indexOf('**정상 경로 수신 시험 — 전체 경로**'), PATH_DOC.indexOf('### ③ 보고를 쓸 때'))
  assert.match(sec, /이 창이 사건을 만들지 않는다 — 러너 쪽 신호를 \*\*루프가 잡아야\*\* 한다/); assert.match(sec, /`LIB events --all`\(읽기만\) 의 \*\*그 사건 한 줄에서 네 칸\*\*/)
  for (const col of ['`kind` = `new`', '`by` = `owner:<S>:<G>`', '`sends[].actor` = ⓑ 와 같은 `owner:<S>:<G>`', '`sends[].status` = `received` ∧ `minutesToReceived`']) assert.ok(sec.includes(col), col)
  assert.match(sec, /`owner:<S>:<G>` = 총괄 창\(루프가 깨운 창\) · `insurance:<회차>` = 보험/); assert.match(sec, /\*\*월요일 보험 시험 경보는 정상 경로 증거가 아니다\*\*/)
  const qs = sec.slice(sec.indexOf('**간이 수신 시험**'))
  assert.match(qs, /\*\*정상 경로 통과로 세지 않는다\*\*/); assert.match(qs, /`LIB test-alert --owner S --gen G`/); assert.match(qs, /`kind` 가 `test` 다/)
  assert.match(row('승인해도 되는 것'), /`test-alert`\(👤 이 수신 시험을 부탁했을 때\)/); assert.match(row('승인해도 되는 것'), /`status`·`takeover`·`events`/)
  // 문서가 말하는 칸 = 스크립트가 실제로 내는 칸(alert-lib.test 「정상 경로 수신 시험의 읽기 칸」이 값을 확인한다)
  const lib = readFileSync(join(HERE, 'alert-lib.mjs'), 'utf8')
  assert.match(lib, /actor\.role === 'owner' \? `owner:\$\{actor\.owner\}:\$\{actor\.gen\}` : actor\.round \? `insurance:\$\{actor\.round\}`/); assert.match(lib, /test: s\.test, actor: s\.actor, events: s\.events/)
  assert.match(lib, /by: typeof e\.by === 'string' \? e\.by : null/); assert.match(lib, /sends: carried\(e\)/); assert.match(lib, /minutesToReceived: Math\.round\(\(s\.receivedAt - Date\.parse\(e\.at\)\) \/ 60000\)/)
})

test('3차 문서 계약 — last-check 는 「인계 가능 후보」(5분 이내)일 때만 묻는다 · 푸시 수의 관측 시각(--pushes-at) · 보험 발송 회차에도 저하 사유 · 설치 전 예약 끄기 · 시범 선결 조건', () => {
  // 6번: 재수집 뒤 다시 낸 보고가 handover-ready(「인계 가능 후보」)일 때만 묻고, 「후보 — 다시 수집해 확인」(handover-candidate)이면 묻지 않는다
  const ask = DAILY.split('\n').find((l) => l.includes('「인계 가능 후보」가 보이면')) ?? ''
  assert.match(ask, /\*\*「완료 단계: 인계 가능 후보」가 있고 그 바로 뒤에 「— 다시 수집해 확인」이 붙어 있지 않으며\*\*/); assert.match(ask, /러너 잠금·틈 적용 표식·유지보수 잠금이 없고 예약이 꺼져 있음/); assert.match(ask, /있을 \*\*때만\*\* 그 질문을 한다/)
  assert.match(DAILY, /다시 낸 보고가 \*\*「인계 가능 후보 — 다시 수집해 확인」\*\*이면\(수집한 지 5분을 넘겼다\) \*\*묻지 않는다\*\*/)
  assert.deepEqual([STAGE_LABEL['handover-ready'], STAGE_LABEL['handover-candidate']], ['인계 가능 후보', '인계 가능 후보 — 다시 수집해 확인'], '지시문의 두 낱말 = 보고 스크립트가 찍는 단계 이름')
  const report = readFileSync(join(HERE, 'orch-report.mjs'), 'utf8')
  assert.match(report, /export const HANDOVER_FRESH_MIN = 5\b/); assert.match(report, /parts\.push\(`완료 단계: \$\{st\.label\}`\)/); assert.match(report, /유지보수 잠금 없음/)
  assert.match(SKILL, /다시 낸 보고가 \*\*「인계 가능 후보」\(수집 5분 이내\)일 때만\*\* 묻고, 「인계 가능 후보 — 다시 수집해 확인」\(5분을 넘김\)이면 \*\*묻지 않는다\*\*/); assert.match(SKILL, /\*\*유지보수 잠금\*\*\(러너 상태 폴더의 `gap-apply\.lock`/)
  // 1번: 푸시 수의 관측 시각 = LIB status 를 읽은 시각(at) — 기록 명령에 따로 넘긴다
  assert.match(DAILY, /--real-pushes <LIB status 의 statsToday\.real\.pushes> --test-pushes <statsToday\.test\.pushes> --pushes-at <그 LIB status 출력의 at>/)
  assert.match(DAILY, /--pushes-at 은 \*\*그 푸시 수를 읽은 시각\*\*이다 — 그 LIB status 출력의 at 값을 글자 그대로 넣는다\(지금 시각을 지어 넣지 않는다/); assert.match(DAILY, /statsToday 가 null 이면 --real-pushes · --test-pushes · --pushes-at 을 주지 않는다/)
  assert.match(readFileSync(join(HERE, 'orch-record.mjs'), 'utf8'), /'--pushes-at'/); assert.match(readFileSync(join(HERE, 'alert-lib.mjs'), 'utf8'), /exit: EXIT\.OK, ok: true, at: iso\(nowMs\)/)
  // 7번: 보험 발송 회차의 마지막 한 줄에도 저하 사유(degradedText)
  assert.match(INS, /출력의 degradedText 도 기억한다/); assert.match(INS, /\*\*1번 출력의 degradedText 가 null 이 아니면 그 글을 글자 그대로 「 · 」로 이어 붙인다\*\*/); assert.match(INS, /발송이 있었다고 저하 사유를 빼지 않는다/)
  assert.match(INS_DOC, /\*\*발송이 있는 회차\*\*\(`line` 없음\)에는 같은 글이 `degradedText` 칸에 나온다/)
  // 8번: 집계 끝줄의 부분 표시(경로 짝이 맞는 프로젝트의 일부 실패) · 받아들인 위험 두 줄
  assert.match(INS_DOC, /「집계 기록\(\*\*부분\*\* — 프로젝트 N곳 일부 못 읽음 · MM-DD\): …」/); assert.match(INS_DOC, /\*\*못 센 회차가 앞서 적힌 유효 값을 지우지 않는다\*\*/)
  assert.match(INS_DOC, /보험 첫 명령\(`LIB insurance`\)이 실패해 사유\(`reasons`\)를 못 받은 회차는 집계를 건너뛴다\(받아들인 것/); assert.match(INS_DOC, /일요일 마지막 집계 \*\*뒤에\*\* 생긴 복귀 신호.*안 잡힐 수 있다\(받아들인 것/)
  // 4번: 설치·되돌리기 전에 예약 끄기 → 창 닫기 → 설치 → 예약 다시 켜기
  const inst = SCH.slice(SCH.indexOf('## 설치'))
  assert.match(inst, /1\. 설치·되돌리기 전에 앱에서 「총괄 매일 보고」 예약을 끄고\(일시 정지\), 오늘 총괄 창이 열려 있으면 그 창을 닫는다/); assert.match(inst, /3\. 끝나면 「총괄 매일 보고」 예약을 다시 켠다/); assert.match(inst, /미리 보기 출력에도 이 순서가 한 줄로 나온다/)
  // 받아들인 위험: 승인 범위 확인(②~④)이 0단계 시범의 선결 조건 · CLAUDECODE 거부는 사람 확인이 아니다
  assert.match(SCH, /\*\*②~④ 를 모두 확인하기 전에는 0단계 시범을 시작하지 않는다\*\*/); assert.match(SCH, /이 거부는 실수를 막는 장치일 뿐 사람 확인이 아니다/)
})

test('9 입장 조건 ④(둘 다 medium) — 첫 수집은 --no-devstatus · 마무리 단계가 보이면 현황판 포함 재수집 → 다시 보고 · 「인계 가능 후보」 재확인 수집도 현황판 포함', () => {
  const lines = DAILY.split('\n')
  const scans = lines.filter((l) => /orch-scan\.mjs"/.test(l))
  assert.equal(scans.length, 2); assert.match(scans[0], /^2\. 상태 수집.*orch-scan\.mjs" --no-devstatus > "T\/orch-scan\.json"$/)
  assert.match(scans[1], /^\s+node "K\/scripts\/orch-scan\.mjs" > "T\/orch-scan\.json"\s+← --no-devstatus 없이$/, '재수집 명령에는 --no-devstatus 가 없다')
  const re = lines.find((l) => l.includes('**마무리 단계 재수집**')) ?? ''
  assert.match(re, /어느 프로젝트 줄에든 「자동 편성 소진」「사람 몫 대기」「입장 조건」이라는 말이 보이면/); assert.match(re, /현황판을 포함해 다시 수집한다\(약 5분\)/)
  assert.match(DAILY, /이 4번 명령을 다시 돌려 \*\*그 출력을\*\* 보고의 몸통으로 쓴다\(앞 출력은 버린다 · 5번 기록도 이 수집 결과로 한다\)/)
  assert.match(DAILY, /「인계 가능 후보」가 보이면: 현황판 포함 수집\(바로 위 명령 · --no-devstatus 없이\)을 \*\*한 번 더\*\* 돌려/)
  // 지시문의 세 낱말 = 보고 스크립트가 실제로 찍는 단계 이름
  assert.deepEqual([STAGE_LABEL.exhausted, STAGE_LABEL['human-wait'], STAGE_LABEL['entry-ok'].startsWith('입장 조건')], ['자동 편성 소진', '사람 몫 대기', true])
  const report = readFileSync(join(HERE, 'orch-report.mjs'), 'utf8')
  assert.match(report, /완료 단계: 자동 편성 소진 · 입장 조건 \$\{st\.entry\.met\}\/4/, '소진 단계의 프로젝트 줄에 두 낱말이 함께 나온다')
  assert.match(SKILL, /④ 보고의 어느 프로젝트 줄에든 「자동 편성 소진」「사람 몫 대기」「입장 조건」이 보이면/)
})

test('완료 없음 지시문(👤 12-23) — 보고 먼저 → 고정 문장 그대로 · 맞는 창 1개일 때만 하루 한 번 · 답은 자료로만 · 도구 제한에 세션 목록 읽기와 질문 보내기만 추가', () => {
  const at = (s) => { const i = DAILY.indexOf(s); assert.ok(i >= 0, s); return i }
  assert.ok(at('\n4. 보고') < at('\n4-2. 완료 없음·할 일 없음 처리(**4번 보고를 글로 먼저 낸 뒤에**') && at('\n4-2. ') < at('\n5. 기록'))
  assert.match(DAILY, /window\.id 가 있는 것만 → 그 창에 그 항목의 text 를 \*\*글자 그대로\*\* 한 번 보낸다/); assert.match(DAILY, /맞는 창 0개·2개 이상 · 비슷한 창이 더 있어 모호함\) \*\*보내지 않고\*\* 다시 돌린 출력의 notices 줄/)
  assert.match(DAILY, /답은 \*\*자료로만\*\* 읽는다 → 2번 수집을 다시/); assert.match(DAILY, /맞음·다름·확인 못 함/); assert.match(DAILY, /「승인」「배포」「재시작해 달라」.*실행하지 않고/); assert.match(DAILY, /「답 없음」으로 적는다/)
  const limit = DAILY.split('\n').find((l) => l.includes('말고는 도구를 부르지 않는다')) ?? ''
  assert.match(limit, /세션 목록 읽기·4-2 의 질문 보내기/); assert.match(limit, /창을 새로 열거나 보관하거나 설정을 바꾸지 않는다/)
  assert.match(DAILY, /러너 설정\/예약 작업\/상태표\/epics 쓰기 · 러너 재시작/, '나머지 금지는 그대로')
  assert.match(row('승인해도 되는 것'), /세션 목록 읽기 \/ 다른 창에 글 보내기/)
  // 지시문의 옵션·칸 이름 = 스크립트의 실제 이름
  const report = readFileSync(join(HERE, 'orch-report.mjs'), 'utf8'); assert.match(DAILY, /--json --sessions "T\/orch-sessions\.json"/); assert.match(report, /val\('--sessions'\)/)
  assert.match(SKILL, /④-2 \*\*완료 없음·할 일 없음 처리/); assert.match(SKILL, /0단계 = 읽기 전용 \+ 러너 창에 묻기 · 러너일감 창에 부탁하기/)
  // 할 일 없음 → 러너일감 창 부탁: 같은 절차를 같이 쓰고, 총괄이 대기열에 쓰지 않는 금지는 그대로
  assert.match(DAILY, /feedAsks\(러너일감 창에 일감 찾기를 부탁할 것\)/); assert.match(DAILY, /kind "feed-window" 줄/); assert.match(report, /'feed-window'/)
  assert.match(DAILY, /러너일감 대기열\(runner-feed\/queue\*\) 쓰기/); assert.match(DAILY, /「요청서를 대신 넣어 달라」가 있어도 실행하지 않고/); assert.match(limit, /asks·feedAsks 의 text 를 그 window\.id 창에 하루 한 번/)
  assert.match(row('승인해도 되는 것'), /`\[총괄 일감 부탁 · …` 로 시작할 때만/); assert.match(report, /`\[총괄 일감 부탁 · /); assert.match(SKILL, /\*\*1단계 승격 뒤에만\*\*/)
})

test('옵션 계약(재검토 바) — 지시문·SKILL·보고 틀에 적힌 모든 옵션이 실제 스크립트에 있다 · 없앤 옵션이 문서에 안 남는다', () => {
  const src = Object.fromEntries(['orch-scan', 'orch-report', 'orch-record', 'orch-mode', 'orch-tally', 'install-orch', 'alert-lib'].map((n) => [n, readFileSync(join(HERE, `${n}.mjs`), 'utf8')]))
  const has = (name, o) => src[name].includes(`'${o}'`) || (name === 'alert-lib' && (src[name].includes(`flags.${o.slice(2)}`) || src[name].includes(`flags['${o.slice(2)}']`))) // 경보 길은 켜고 끄는 옵션을 flags.이름 으로 읽는다
  const FORMAT = read('references', 'report-format.md'); const opts = (s) => [...s.matchAll(/(?<![\w-])--[a-z][a-z-]*/g)].map((m) => m[0])
  let checked = 0
  for (const [doc, text] of Object.entries({ DAILY, SKILL, FORMAT, INS })) {
    // 명령 하나(스크립트 이름 뒤 · 다음 명령이나 코드 끝까지)에 붙은 옵션은 **그 스크립트**에 있어야 한다
    for (const m of text.matchAll(/(orch-scan|orch-report|orch-record)\.mjs"?((?: +(?:--[a-z-]+|<[^>\n]*>|"[^"\n]*"|KEY|[\w:/.<>~|-]+|\[[^\]\n]*\]))*)/g)) for (const o of opts(m[2])) { checked++; assert.ok(has(m[1], o), `${doc}: ${m[1]} 에 ${o} 가 없음`) }
    // 그 밖에 글 속에 적힌 옵션도 어느 스크립트엔가는 있다(node --test 제외)
    for (const o of new Set(opts(text))) if (o !== '--test') assert.ok(Object.keys(src).some((n) => has(n, o)), `${doc}: ${o} 를 아는 스크립트가 없음`)
  }
  assert.ok(checked >= 20, `명령에 붙은 옵션 ${checked}개를 봤다`)
  for (const o of ['--json', '--sessions', '--handover', '--metrics', '--level']) assert.ok(has('orch-report', o), o)
  for (const o of ['--report', '--claim', '--sent', '--send-failed', '--notes-file']) { assert.ok(DAILY.includes(o), o); assert.ok(SKILL.includes(o), o); assert.ok(has('orch-record', o), o) }
})

test('재검토 지시문 계약 — 보내기 직전 발송권 · 직후 결과(보냄·분명한 실패·모름) · 실제로 낸 보고 파일 · 이월 줄 · 창 경고 줄', () => {
  const lines = DAILY.split('\n'); const line = (s) => lines.find((l) => l.includes(s)) ?? ''; const at = (s) => { const i = DAILY.indexOf(s); assert.ok(i >= 0, s); return i }
  const after = line('직후 = 결과 적기'); assert.match(after, /보냈다는 답이면 node "K\/scripts\/orch-record\.mjs" --sent KEY/); assert.match(after, /\*\*전달 안 됨을 분명히\*\* 돌려줬으면 node "K\/scripts\/orch-record\.mjs" --send-failed KEY/); assert.match(after, /\*\*아무것도 부르지 않는다\*\*.*「보냈는지 확인 안 됨」/)
  // 다시 보내는 횟수 · 장부 이름 = 스크립트의 실제 값
  assert.equal(SEND_TRIES, 3); assert.match(DAILY, /하루 처음 1번 \+ 다시 2번까지/); assert.match(DAILY, /stuck 에 그 KEY 가 있으면 보고에 「못 보냄」/)
  const FORMAT = read('references', 'report-format.md'); assert.ok(FORMAT.includes(`metrics/${SENDS_FILE}`) && SKILL.includes(`metrics/${SENDS_FILE}`)); assert.match(FORMAT, /\*\*못 막는 것\*\*: 자정 직전에 잡고 자정 뒤에 보낸 다음 결과를 적기 전에 창이 끝나면/)
  // 5번의 --report 는 4번에서 실제로 낸 보고의 파일 · --sessions 로 다시 돌린 출력이 덮지 않는다
  assert.ok(at('--json > "T/orch-report.json"') < at('\n4-2. ')); assert.match(line('orch-record.mjs" --scan "T/orch-scan.json" --report'), /--report "T\/orch-report\.json" --user-turns 0/); assert.match(DAILY, /"T\/orch-report\.json" 을 덮지 않는다/)
  assert.match(line('답 기다림 옮기기(늘)'), /줄 맨 앞에 「이월 」을 붙여/); assert.deepEqual(remainingLines([], ['오늘 줄', '이월 [Baroos] 완료 없음 · 답 없음']), ['오늘 줄', '이월 〔Baroos〕 완료 없음 · 답 없음'])
  const report = readFileSync(join(HERE, 'orch-report.mjs'), 'utf8'); for (const k of ['runner-window', 'feed-window']) { assert.ok(DAILY.includes(`kind "${k}" 줄`), k); assert.ok(report.includes(`'${k}'`), k) }
})

test('sol 1차 지시문 계약 — 보내기 전 발송권 · 자정 넘은 수집은 다시 · 경고 줄은 👤 차례 밖 · 주 1회 모드의 완료 없음 확인 · 오늘 요청서 수 · 어제 「답 기다림」은 늘 옮긴다', () => {
  const lines = DAILY.split('\n'); const line = (s) => lines.find((l) => l.includes(s)) ?? ''; const at = (s) => { const i = DAILY.indexOf(s); assert.ok(i >= 0, s); return i }
  const report = readFileSync(join(HERE, 'orch-report.mjs'), 'utf8'); const record = readFileSync(join(HERE, 'orch-record.mjs'), 'utf8'); const scan = readFileSync(join(HERE, 'orch-scan.mjs'), 'utf8')
  // 1: 발송권을 먼저 · granted 일 때만 · 실패하면 보내지 않음 · 못 간 것은 그 회차에서 다시 안 보냄 — 옵션·칸 이름은 스크립트의 실제 이름
  assert.match(DAILY, /node "K\/scripts\/orch-record\.mjs" --scan "T\/orch-scan\.json" --claim KEY/); assert.match(DAILY, /granted 에 그 KEY 가 있을 \*\*때만\*\* 보낸다/); assert.match(DAILY, /명령이 실패하면\(종료 코드 2\) 보내지 않고/)
  assert.match(line('   b. push 가 글이면'), /발송권\(push\)을 잡고 → 푸시 알림 도구로/); assert.match(line('window.id 가 있는 것만'), /먼저 발송권\(asks 면 ask:프로젝트 · feedAsks 면 feed:프로젝트\)을 잡는다\. 발송권을 잡았고 window\.id 가 있는 것만 → 그 창에/); assert.match(DAILY, /이 회차에서 다시 보내지 않는다/)
  assert.match(record, /granted, denied:/); assert.match(SKILL, /--claim <push \| ask:id \| feed:id>/)
  // 4 · 7
  assert.ok(at('2번 수집을 한 뒤 자정이 넘었으면 2번을 다시 수집한다') < at('\n4. 보고'))
  const weekly = line('mode.report 가 "weekly"'); assert.match(weekly, /「주 1회 모드 — 오늘 보고 없음」 한 줄만 쓰고 끝내되, completionCheck 가 글이면/); assert.match(weekly, /이 날은 묻거나 알리지 않는다/); assert.match(report, /asks, push, feedAsks, notices, completionCheck,/)
  // 6
  assert.match(DAILY, /notices 줄\(kind "runner-window" 줄 · kind "feed-window" 줄\)을 보고의 맨 위 경고 줄로/); assert.doesNotMatch(DAILY, /humanTurns\.all 에 있는 kind "feed-window"/)
  // 8
  assert.match(DAILY, /handoffs\.feedRequestsToday 와 맞춰 본다/); assert.match(DAILY, /feedRequestsToday 가 모름\(unknown\)이면 「확인 못 함」/); assert.match(scan, /out\.feedRequestsToday = /)
  // 9: 맨 앞(a 전) · 보낼 것이 없어도 · 옮긴 줄을 d 가 지우지 않는다
  assert.ok(at('\n4-2. ') < at('답 기다림 옮기기(늘)') && at('답 기다림 옮기기(늘)') < at('\n   a. "T/orch-report.json" 의 push')); assert.match(line('4-2. 완료 없음'), /맨 앞의 「답 기다림 옮기기」는 \*\*늘\*\* 한다/)
  assert.match(line('답 기다림 옮기기(늘)'), /오늘 보낼 것이 있든 없든 .*T\/orch-notes\.txt 에 옮겨 적는다.*「답 없음」으로 바꾸고/); assert.match(line('   d. 결과를'), /위에서 옮긴 줄은 지우지 않고 그 뒤에/)
})

test('두 지시문 공통 —모드 변경·설치는 어느 예약도 부르지 않는다 · 보험은 하위 명령 다섯 가지 + 집계 하나 · 보고 맨 위에 실을 낱말(mode-invalid)이 지시문에 있다', () => {
  assert.match(DAILY, /orch-mode\.mjs · install-orch\.mjs · orch-tally\.mjs 는 부르지 않는다/); assert.match(DAILY, /너는 그 명령을 부르지 않는다\. 불러도 Claude 창 안에서는 거부된다/)
  assert.match(DAILY, /출력의 degraded 에 mode-invalid 가 있으면 → 보고 맨 위에 「모드 파일\(mode\.json\) 무효 — 매일 모드로 읽음/)
  assert.match(INS, /LIB 명령 다섯 가지\(insurance · send-begin · send-check · send-finish · ack\)와 TALLY 한 가지/); assert.match(INS, /orch-scan · orch-report · orch-record · orch-mode · install-orch 를 직접 부르지 않는다/)
  assert.match(INS, /send-finish 에 received 를 쓰지 않는다/); assert.match(INS, /「부분 — …」「\(이전값\)」「모름」「복귀 판단 보류\(…\)」「매일 복귀 신호\(…\)」가 들어 있으면 그것도 그대로 둔다/)
  // 보험 지시문이 부르는 LIB 하위 명령 = 실제로 그 다섯 가지뿐(문장 속 금지 설명 말고 「LIB <명령>」 꼴로 적힌 것)
  const called = [...new Set([...INS.matchAll(/(?:^|[\s:])LIB ([a-z-]+)/gm)].map((m) => m[1]))].sort()
  assert.deepEqual(called, ['ack', 'insurance', 'send-begin', 'send-check', 'send-finish'])
  assert.match(row('**있으면 안 되는 것**'), /`alert-lib\.mjs takeover`·`loop-start`·`test-alert`/)
  // 예약 이름·모델·주기 표는 그대로(Duet 이 이름을 본다)
  assert.match(SCH, /\| \*\*총괄 매일 보고\*\* \| opus 5\.6 \(`claude-opus-5-6`\) \| 매일 08:30 \(`30 8 \* \* \*`\)/); assert.match(SCH, /\| \*\*총괄 경보 보험\*\* \| haiku 5\.5 \(`claude-haiku-5-5`\) \| 2시간마다 \(`0 \*\/2 \* \* \*`\)/)
})
