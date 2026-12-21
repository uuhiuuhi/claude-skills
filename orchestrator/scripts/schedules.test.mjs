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
import { STAGE_LABEL } from './orch-report.mjs'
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
  for (const t of targets) assert.match(t, /^T\/orch-scan\.json$/, t)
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

test('4 정상 경로 수신 시험(astra high) — 월요일 보험 시험 경보는 인정하지 않는다 · 루프 창이 발송(actor = owner:…) · 60분 안 received · 확인 방법이 쉬운 말로 적혀 있다 · 보험 단독 경로와 분리', () => {
  const r1 = row('1 | **휴대폰 수신 — 정상 경로**'); const r2 = row('2 | **휴대폰 수신 — 보험 단독 경로**')
  assert.match(r1, /\*\*월요일 보험 시험 경보는 이 확인으로 인정하지 않는다\*\*/); assert.match(r1, /루프가 고장 나 있어도 보험이 보내므로/)
  assert.match(r2, /월요일 보험 시험 경보는 \*\*이쪽\*\* 증거다 — 보낸 주체가 `insurance:` 로 시작/)
  const how = SCH.slice(SCH.indexOf('**1번 하는 법**'), SCH.indexOf('## 설치'))
  assert.match(how, /\*\*매일 보고 창이 띄운 루프\*\*가 잡음 → \*\*그 창이 발송\*\* → 휴대폰 → 60분 안 「받음」/)
  assert.match(how, /보낸 주체\(`actor`\) 칸이 `owner:` 로 시작\*\*해야 한다/); assert.match(how, /`insurance:` 로 시작하면 보험이 보낸 것 — 정상 경로 확인이 아니다/)
  assert.match(how, /alerts\.log` 를 메모장으로 열어 그 시각의 `"type":"send"` 줄을 찾는다 — 줄 안의 `"actor":"owner:…"`/); assert.match(how, /통과 = ③ 60분 안 \+ ④ 보낸 주체가 `owner:` \+ ⑤ `received`/)
  assert.match(how, /\*\*월요일은 피한다\*\* — 그날의 시험 사건은 보험이 이미 만들었다/)
  // 창이 따르는 명령 정본(alert-path) — 시험 사건 명령 · 주체 칸 설명 · 승인 표에 그 명령
  const sec = PATH_DOC.slice(PATH_DOC.indexOf('**정상 경로 수신 시험**'), PATH_DOC.indexOf('### ③ 보고를 쓸 때'))
  assert.match(sec, /`LIB test-alert --owner S --gen G`/); assert.match(sec, /`owner:<S>:<G>` = 총괄 창\(루프가 깨운 창\) · `insurance:<회차>` = 보험/); assert.match(sec, /\*\*월요일 보험 시험 경보는 정상 경로 증거가 아니다\*\*/)
  assert.match(row('승인해도 되는 것'), /`test-alert`\(👤 이 수신 시험을 부탁했을 때\)/)
  // 문서가 말하는 주체 표기 = 스크립트가 기록에 남기는 표기(alert-lib.test 「발송 주체가 기록에 남는다」가 값을 확인한다)
  const lib = readFileSync(join(HERE, 'alert-lib.mjs'), 'utf8')
  assert.match(lib, /actor\.role === 'owner' \? `owner:\$\{actor\.owner\}:\$\{actor\.gen\}` : actor\.round \? `insurance:\$\{actor\.round\}`/); assert.match(lib, /test: s\.test, actor: s\.actor, events: s\.events/)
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

test('두 지시문 공통 — 모드 변경·설치는 어느 예약도 부르지 않는다 · 보험은 하위 명령 다섯 가지 + 집계 하나 · 보고 맨 위에 실을 낱말(mode-invalid)이 지시문에 있다', () => {
  assert.match(DAILY, /orch-mode\.mjs · install-orch\.mjs · orch-tally\.mjs 는 부르지 않는다/); assert.match(DAILY, /너는 그 명령을 부르지 않는다\. 불러도 Claude 창 안에서는 거부된다/)
  assert.match(DAILY, /출력의 degraded 에 mode-invalid 가 있으면 → 보고 맨 위에 「모드 파일\(mode\.json\) 무효 — 매일 모드로 읽음/)
  assert.match(INS, /LIB 명령 다섯 가지\(insurance · send-begin · send-check · send-finish · ack\)와 TALLY 한 가지/); assert.match(INS, /orch-scan · orch-report · orch-record · orch-mode · install-orch 를 직접 부르지 않는다/)
  assert.match(INS, /send-finish 에 received 를 쓰지 않는다/); assert.match(INS, /「부분 — …」「\(이전값\)」「모름」「복귀 판단 보류\(…\)」「매일 복귀 신호\(…\)」가 들어 있으면 그것도 그대로 둔다/)
  // 보험 지시문이 부르는 LIB 하위 명령 = 실제로 그 다섯 가지뿐(문장 속 금지 설명 말고 「LIB <명령>」 꼴로 적힌 것)
  const called = [...new Set([...INS.matchAll(/(?:^|[\s:])LIB ([a-z-]+)/gm)].map((m) => m[1]))].sort()
  assert.deepEqual(called, ['ack', 'insurance', 'send-begin', 'send-check', 'send-finish'])
  assert.match(row('**있으면 안 되는 것**'), /`alert-lib\.mjs takeover`·`loop-start`·`test-alert`/)
  // 예약 이름·모델·주기 표는 그대로(Duet 이 이름을 본다)
  assert.match(SCH, /\| \*\*총괄 매일 보고\*\* \| opus 5\.5 \(`claude-opus-5-5`\) \| 매일 08:30 \(`30 8 \* \* \*`\)/); assert.match(SCH, /\| \*\*총괄 경보 보험\*\* \| haiku 5\.5 \(`claude-haiku-5-5`\) \| 2시간마다 \(`0 \*\/2 \* \* \*`\)/)
})
