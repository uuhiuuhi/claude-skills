#!/usr/bin/env node
// auto-story-finish 실패 분류 가드 — `node failure-classify.test.mjs` 로 단독 실행(의존성 0).
//
// 왜 이 파일이 있나 (2026-08-30 · 반복 종결)
//   「모델 한도」 주제가 5번 반복됐고, 5번째의 진짜 원인은 사다리도 사용량도 아니었다:
//   **월 지출 한도(monthly spend limit)를 사용량 한도와 같은 갈래로 묶어 「기다리면 풀린다」고
//   안내한 것**이다. 2026-08-28 에 그 문구를 LIMIT_RE 에 넣으면서 주석에는 「월 한도는 대기로
//   안 풀린다」고 정확히 적어 놓고도 대기하는 갈래에 분류했다 — 진단은 맞고 처방이 반대였다.
//   그날은 fable 만 걸려 사다리가 opus 로 넘겨 피해가 0이라 아무도 밟지 않았고, 2026-08-30
//   전 모델이 걸리자 슬롯마다 30분씩 헛기다리며 수 시간을 버렸다.
//
//   원장(feedback-repeated-topics-ledger)의 결론: **규정이 문서·주석에만 있으면 반복된다.**
//   그래서 이 파일이 생겼다 — 분류 규율을 기계가 집행한다.
//
// 이 가드가 지키는 불변식
//   ① spend limit 문구는 "spend" 로 분류된다(절대 "limit" 이 아니다)
//   ② spend 안내 문구에 「기다리」라는 말이 들어가면 안 된다(그 오안내가 사고의 실체였다)
//   ③ spend 는 대기 경로를 타지 않는다(handleFailure 가 waitForRecovery 를 건너뛴다)
//   ④ spend 는 모델 사다리를 타지 않는다(계정 전체 지갑이라 전환이 무의미)
//   ⑤ 사용량 한도(usage/rate limit)는 종전대로 "limit" 이고 대기가 맞다

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { failureKind, planLimitKind, limitResetAt } from './model-policy.mjs'

const here = dirname(fileURLToPath(import.meta.url))
// CRLF 내성 — Windows autocrlf 체크아웃이면 LF 기준 '\n}\n' 탐색이 빗나가 classifyFailure 를 못 떼어낸다
// (2026-09-02 기준선 실측: 이식 직후 `node --test` 가 ReferenceError 로 RED). 개행을 LF 로 정규화한 뒤 읽는다.
const src = readFileSync(join(here, 'auto-story-pipeline.mjs'), 'utf8').replace(/\r\n/g, '\n')

let fail = 0
const check = (name, cond, why) => {
  if (cond) { console.log(`  ✔ ${name}`) } else { fail++; console.log(`  ✖ ${name}\n      ${why}`) }
}

// ── 분류 함수를 소스에서 그대로 떼어 실행한다(사본 유지보수 없이 실물을 문다) ──
const grab = (name) => {
  const i = src.indexOf(`const ${name} =`)
  if (i < 0) throw new Error(`${name} 가 소스에 없다`)
  return src.slice(i, src.indexOf('\n', i) + 1)
}
const fnStart = src.indexOf('function classifyFailure(out) {')
if (fnStart < 0) { console.error('✖ classifyFailure 가 소스에 없다 — 분류 규율이 사라졌다'); process.exit(1) }
const fnText = src.slice(fnStart, src.indexOf('\n}\n', fnStart) + 3)
const classify = new Function('planLimitKind', `${grab('AUTH_RE')}${grab('SPEND_RE')}${grab('LIMIT_RE')}${fnText}; return classifyFailure`)(planLimitKind)

console.log('── ① 문구 분류 ──')
const 실제문구 = "You've hit your monthly spend limit · raise it at claude.ai/settings/usage?from=cc_cli_limit_message · your weekly limit resets 2am (Asia/Seoul)"
check('실제 CLI 문구(2026-08-30 실측) → spend', classify(실제문구) === 'spend',
  `받은 값 = ${classify(실제문구)} · 이게 "limit" 이면 배치가 또 헛기다린다`)
check('spending limit 변형도 spend', classify('monthly spending limit reached') === 'spend', '변형 문구 누락')
check('사용량 한도는 종전대로 limit', classify('usage limit exceeded') === 'limit', 'usage limit 이 spend 로 새면 대기가 사라진다')
check('rate limit 도 limit', classify('rate limit · 429') === 'limit', 'rate limit 회귀')
check('401 은 auth (spend 보다 우선)', classify('401 unauthorized · spend limit') === 'auth', '인증 우선순위 깨짐')
check('무관한 실패는 other', classify('ECONNRESET') === 'other', 'other 갈래 붕괴')
// 2026-09-04 실측 — 모델별 한도(어순 반대 · 처방 = 모델 전환 = limit 사다리). other 로 새면 exit 1 STOP → 창 차단(그날 실사고)
const 모델한도문구 = "You've reached your Fable 5 limit. Switch to another model, or manage usage credits at claude.ai/settings/usage?from=cc_cli_limit_message, to continue."
check('모델별 한도 문구 → limit(사다리로 opus 전환)', classify(모델한도문구) === 'limit',
  `받은 값 = ${classify(모델한도문구)} · other 면 사다리가 안 돌아 배치가 선다`)
check('「Switch to another model」 단독도 limit', classify('Switch to another model to continue') === 'limit', '모델 전환 지시 누락')
check('모델별 한도가 spend 를 가로채지 않는다', classify("You've hit your monthly spend limit — switch to another model") === 'spend', 'spend 우선순위 붕괴')

console.log('── ② 안내 문구 ──')
const spendFix = /spend:\s*\{[\s\S]*?fix:\s*"([^"]+)"/.exec(src)?.[1] ?? ''
check('spend 안내가 존재한다', spendFix.length > 0, 'KIND.spend.fix 가 없다')
check('spend 안내에 「기다리」가 없다', !/기다리(면|세요|시면)/.test(spendFix.replace('기다려도 풀리지 않습니다', '')),
  `오안내 재발 — "${spendFix.slice(0, 60)}"`)
check('spend 안내가 설정 경로를 알려 준다', /settings\/usage|사용 크레딧|지출 한도/.test(spendFix),
  '사람이 무엇을 눌러야 하는지 없다')

console.log('── ③ 대기·사다리 경로 ──')
check('handleFailure 가 spend 를 대기에서 제외', /kind !== "spend" && waitForRecovery/.test(src),
  'spend 가 waitForRecovery 를 타면 슬롯마다 30분을 버린다')
check('사다리는 limit 에만 걸린다(runStage)', /if \(r === "limit"\) \{/.test(src) && !/if \(r === "spend"\)/.test(src),
  'spend 가 사다리를 타면 계정 전체 지갑인데 모델만 3번 바꾼다')
check('사다리는 limit 에만 걸린다(프로브)', /if \(p === "limit"\) \{/.test(src) && !/if \(p === "spend"\)/.test(src),
  '프로브 경로 사다리 회귀')

console.log('── ④ LIMIT_RE 오염 방지 ──')
const limitRe = grab('LIMIT_RE')
check('LIMIT_RE 에 spend 가 다시 들어가지 않았다', !/spend/i.test(limitRe),
  'spend 를 LIMIT_RE 에 넣으면 SPEND_RE 가 먼저 걸러도 의도가 흐려진다 — 2026-08-28 과 같은 실수')

// 2026-12-07 실사고 — Claude CLI 로그인 기한 만료. 러너는 라우팅 경로(model-policy failureKind)를 타는데 거기엔
// 'authentication' 만 있고 'authenticate' 가 없어 other → 스토리마다 STOP·🆘 가 쌓였다. 두 분류기 모두 auth 여야 한다.
console.log('── ⑤ 로그인 기한 만료(2026-12-07) — 두 분류기 모두 auth ──')
const 만료stdout = 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs'
const 만료stderr = 'Warning: this sign-in may have ended between 2026-12-04 and 2026-12-07. If requests are refused, run claude auth login, or use claude setup-token for unattended jobs.'
const 합침 = (out, err) => `${out}\n${err}` // runClaude 의 combined 와 같은 모양
for (const [이름, text] of [['stdout 만', 합침(만료stdout, '')], ['stderr 만', 합침('', 만료stderr)], ['둘 다', 합침(만료stdout, 만료stderr)]]) {
  check(`만료 ${이름} → auth (classifyFailure · 비라우팅)`, classify(text) === 'auth', `받은 값 = ${classify(text)}`)
  check(`만료 ${이름} → auth (failureKind · 라우팅 = 러너 실경로)`, failureKind(text) === 'auth', `받은 값 = ${failureKind(text)} · other 면 스토리마다 STOP·🆘`)
}
check('「time limit」 단독(도구 시간 초과)은 auth 가 아니다', classify('Bash command exceeded time limit') === 'other' && failureKind('Bash command exceeded time limit') !== 'auth',
  '로그인 만료 문구만 인증이어야 한다 — 일반 시간 초과가 인증 대기로 새면 안 된다')
check('사용량 한도는 여전히 limit(만료 문구 추가가 가로채지 않는다)', classify(모델한도문구) === 'limit' && failureKind(모델한도문구) === 'limit', '한도 사다리 회귀')
check('월 지출 한도는 여전히 spend', failureKind(실제문구) === 'spend', 'spend 회귀')
check('무관한 실패는 여전히 other', failureKind('TypeError: x is not a function') === 'other', 'other 갈래 붕괴')

// 2026-12-14 실사고 — BarosOne 러너(B계정 고정)의 5시간 한도. ① 12-11 리뷰 워커 stream-json 기록 속 낱말이 인증 패턴에
// 먼저 걸려 kind=auth ② 12-13 「hit your」 어순이 한도 패턴에 안 걸려 exit 1(other) → 스토리 STOP·🆘. 한도는 실패가 아니다(exit 5 = 날씨).
console.log('── ⑥ 계정 한도 종료(2026-12-14) — 두 분류기 모두 limit · 인증은 그대로 auth ──')
const 오시간 = "You've hit your 5-hour limit · resets 10:20am (Asia/Seoul)"
const 둘다 = (t) => [classify(t), failureKind(t)]
const 같음 = (t, k) => 둘다(t).every((v) => v === k)
check('실측 12-13 문구(stdout 그대로) → limit', 같음(`${오시간}\n\n`, 'limit'), `받은 값 = ${둘다(오시간)} · other 면 스토리 STOP·실패 횟수 증가`)
const 잡음 = '{"type":"user","content":"authentication failed for 401 unauthorized token expired — 보안 스토리 본문"}\n'.repeat(400)
const 기록 = `${잡음}{"type":"assistant","api_error_type":"rate_limit_error","plan_limit_line":"${오시간}"}\n{"type":"result","is_error":true,"result":"${오시간}"}\n\n`
check('stream-json 기록(앞에 인증 낱말 가득) 끝에 한도 줄 → limit (12-11 실사고)', 같음(기록, 'limit'), `받은 값 = ${둘다(기록)} · auth 면 재로그인 대기·프로바이더 전체 차단`)
for (const 변형 of ["You've reached your weekly limit · resets Dec 15, 3pm (Asia/Seoul)", "You've hit your Opus limit · resets 4am", 'Claude AI usage limit reached|1797122400', '{"api_error_type": "rate_limit_error"}'])
  check(`한도 문구 변형 → limit: ${변형.slice(0, 40)}`, 같음(변형, 'limit'), `받은 값 = ${둘다(변형)}`)
check('「hit your monthly spend limit」 줄은 여전히 spend', 같음("You've hit your monthly spend limit · raise it at claude.ai/settings/usage", 'spend'), 'spend 회귀')
check('진짜 인증 실패(401·키 오류)는 여전히 auth', 같음('API Error: 401 Unauthorized · Invalid API key · Please run /login', 'auth'), `받은 값 = ${둘다('401')}`)
check('로그인 기한 만료(「reached its time limit」)는 여전히 auth', 같음(만료stdout, 'auth'), '만료가 한도로 새면 재로그인 안내가 사라진다')
const 앞한도뒤인증 = `${오시간}\n${'x'.repeat(7000)}\nFailed to authenticate: 401 unauthorized`
check('한도 줄이 기록 끝부분이 아니면(본문 속 인용) 인증 판정을 가로채지 않는다', 같음(앞한도뒤인증, 'auth'), `받은 값 = ${둘다(앞한도뒤인증)}`)
check('무관한 실패는 여전히 other', 같음('TypeError: boom', 'other'), 'other 회귀')

console.log('── ⑦ 풀림 시각(retryAt) 읽기 ──')
const 지금 = Date.parse('2026-12-13T00:36:45Z') // 12-13 09:36 KST (실사고 시각)
check('「resets 10:20am (Asia/Seoul)」 → 같은 날 10:20 KST(+1분)', limitResetAt(오시간, 지금) === Date.parse('2026-12-13T01:21:00Z'), `받은 값 = ${new Date(limitResetAt(오시간, 지금)).toISOString()}`)
check('이미 지난 시각(2am)은 다음 날', limitResetAt('limit · resets 2am (Asia/Seoul)', 지금) === Date.parse('2026-12-13T17:01:00Z'), '하루 넘김 실패')
check('날짜 붙은 주간 한도(Dec 15, 3pm)', limitResetAt("reached your weekly limit · resets Dec 15, 3pm (Asia/Seoul)", 지금) === Date.parse('2026-12-15T06:01:00Z'), '날짜 읽기 실패')
check('12am = 자정', limitResetAt('resets 12am', 지금) === Date.parse('2026-12-13T15:01:00Z'), '자정 계산 실패')
check('모르는 시간대는 null(기본 대기)', limitResetAt('resets 3pm (America/New_York)', 지금) === null, '추측 금지')
check('풀림 시각 없음 → null', limitResetAt('usage limit reached', 지금) === null && limitResetAt('', 지금) === null, '빈 값 처리')
check('엔진 라우팅 경로가 풀림 시각을 공유 모델 상태·exit-info 로 넘긴다', src.includes('limitResetAt(combined)') && /kind: 'limit'[^\n]*retryAt/.test(src), '배선 누락 — 15분마다 헛호출로 돌아간다')

console.log(fail === 0 ? '\n전건 통과' : `\n실패 ${fail}건`)
process.exit(fail === 0 ? 0 : 1)
