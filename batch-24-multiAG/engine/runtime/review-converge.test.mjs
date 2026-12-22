// 리뷰 수렴(2026-12-22 Baroos done 0건 판정 · 공통 원인) — 시험 전용 적정성 지적은 medium · 진짜 5범주는 시험 파일이라도 유지.
// 경계 시험: 「어디까지 내려도 되고 어디부터는 절대 안 되는가」를 고정한다. 이 파일의 「유지」 사례가 깨지면 품질 관문이 약해진 것이다.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { testOnlyAdequacy, isNonProductPath, RECHECK_RULE, TEST_FINDING_RULE } from './review-scope.mjs'
import { applyReviewTail, applyReviewTailBlock } from './review-tail.mjs'
import { renderReviewFindings, codexReviewPrompt } from './providers/codex.mjs'

const round = (lines, n = 3) => [`## Review Findings — ${n}차 (2026-12-22 · bmad-code-review)`, ...lines].join('\n')
const tail = (lines, n = 3) => applyReviewTailBlock(round(lines, n), { round: n, date: '2026-12-22', story: '1-279-x' })

describe('[수렴] 비제품 경로 판정', () => {
  it('시험 파일·시험 폴더·증거 기록은 비제품 · 제품 코드·DB·Edge Function 은 제품', () => {
    for (const p of ['src/lib/guard.test.ts', 'tests/auth/rls.test.ts', 'supabase/tests/rls_test.sql', 'e2e/login.spec.ts', 'src/__tests__/a.tsx',
      'tests/helpers/dev-ref-guard.ts', '_bmad-output/implementation-artifacts/1-279-x.md', 'evidence/qa-red.log', 'src/lib/a.test.ts:42']) assert.equal(isNonProductPath(p), true, p)
    for (const p of ['src/lib/supabase.ts', 'supabase/migrations/2026_x.sql', 'supabase/functions/outbox-dispatch/index.ts', 'src/features/auth/Login.tsx',
      'src/lib/testing-utils-prod.ts', 'src/contest/a.ts', '']) assert.equal(isNonProductPath(p), false, p)
  })
})

describe('[수렴] testOnlyAdequacy — 내려도 되는 것', () => {
  it('시험 파일만 가리키는 「변형 미검출」은 권한·배포 낱말이 있어도 시험 적정성이다', () => {
    assert.equal(testOnlyAdequacy({ paths: ['tests/auth/authorize-current-role-guard.test.ts'], text: '권한 가드 회귀 시험이 역할 문자열 변형을 못 잡는다 [5범주]' }), true)
    assert.equal(testOnlyAdequacy({ paths: ['tests/deploy/deploy-guard.test.ts'], text: '배포 가드 시험이 mutation X 를 검출하지 못한다' }), true)
  })
  it('증거 형식(RED 로그 누락·로그 형식)도 시험 적정성이다', () => {
    assert.equal(testOnlyAdequacy({ paths: ['_bmad-output/implementation-artifacts/auto-pipeline-logs/1-280-red.log'], text: 'RED 로그 파일이 없어 증거 형식이 맞지 않는다' }), true)
  })
})

describe('[수렴] testOnlyAdequacy — 절대 내리면 안 되는 것(진짜 5범주 경계)', () => {
  const testPath = ['tests/helpers/dev-ref-guard.test.ts']
  it('제품 경로가 하나라도 섞이면 아니다(시험이 못 잡는 결함이 제품 코드에 있다는 뜻일 수 있다)', () => {
    assert.equal(testOnlyAdequacy({ paths: [...testPath, 'src/lib/accountBoundFetch.ts'], text: '시험이 경합 변형을 못 잡는다' }), false)
    assert.equal(testOnlyAdequacy({ paths: ['supabase/migrations/2026_rls.sql', 'supabase/tests/rls_test.sql'], text: 'RLS 변형을 못 잡는다' }), false)
  })
  it('경로가 없으면 아니다(어디인지 모르면 내리지 않는다)', () => {
    assert.equal(testOnlyAdequacy({ paths: [], text: '변형을 못 잡는다' }), false)
  })
  it('시험 적정성 문구가 없으면 아니다(시험 파일의 다른 결함)', () => {
    assert.equal(testOnlyAdequacy({ paths: testPath, text: '정리 단계가 끝나지 않는다' }), false)
  })
  it('시험 자체가 실제 피해를 내면 시험 파일이라도 아니다 — 비밀값·운영 DB/주소·실제 발송·남의 데이터 삭제', () => {
    const harms = [
      '서비스 키를 하드코딩해 증거 로그에 남긴다',
      'service_role 키가 로그에 평문으로 남아 증거 형식 위반',
      '토큰을 출력해 증거로 남긴다',
      '가드가 운영 DB 주소 변형을 못 잡아 시험이 운영 데이터에 쓴다',
      'production URL 변형을 못 잡는다',
      '시험이 실제 고객에게 메일을 발송하는데 단언이 약하다',
      '실DB 정리 단계가 남의 행을 DELETE 하는데 단언이 약하다',
      'DELETE 가 다른 회사 데이터까지 지우는 변형을 못 잡는다',
      '공용 행을 지워 다른 시험 데이터가 오염된다 — 변형 미검출',
    ]
    for (const t of harms) assert.equal(testOnlyAdequacy({ paths: testPath, text: t }), false, t)
  })
})

describe('[수렴] 꼬리 이월(3차~)에 적용 — high·[5범주] 시험 적정성 지적도 이월된다', () => {
  it('시험 파일 변형 미검출 high+[5범주] → ⏭️ Defer · 기록에 「high→medium(시험 전용 적정성 지적)」', () => {
    const r = tail(['- [ ] [Review][Patch][high] [5범주] 권한 가드 시험이 슬래시 없는 주소 변형을 못 잡는다 [tests/helpers/dev-ref-guard.test.ts:40] — 상세'])
    assert.equal(r.applied, true)
    assert.equal(r.deferred.length, 1)
    assert.match(r.deferred[0], /high→medium\(시험 전용 적정성 지적\)/)
    assert.match(r.text, /^- \[x\] ~~.*~~ — ⏭️ Defer\(리뷰 꼬리 정책 · 3차/m)
  })
  it('supabase/tests 경로(민감 경로 사전 supabase)여도 시험 적정성이면 이월된다', () => {
    const r = tail(['- [ ] [Review][Patch][medium] RLS 시험이 회사 경계 변형을 검출하지 못한다 [supabase/tests/rls_company_test.sql:12] — 상세'])
    assert.equal(r.deferred.length, 1)
  })
  it('유지: 제품 경로 high · 제품 경로 [5범주] medium · 시험 파일의 실제 피해(운영 DB) · 시험+제품 혼합', () => {
    const r = tail([
      '- [ ] [Review][Patch][high] 저장 RPC 가 시작 계정을 대조하지 않는다 [src/lib/accountBoundFetch.ts:10] — 상세',
      '- [ ] [Review][Patch][medium] [5범주] 권한 상승 경로 [supabase/migrations/2026_roles.sql:3] — 상세',
      '- [ ] [Review][Patch][high] [5범주] 가드가 운영 DB 주소 변형을 못 잡아 시험이 운영 데이터에 쓴다 [tests/helpers/dev-ref-guard.ts:7] — 상세',
      '- [ ] [Review][Patch][medium] 시험이 경합 변형을 못 잡는다 [tests/a.test.ts:1] · 실제 결함 [src/lib/supabase.ts:9] — 상세',
    ])
    assert.equal(r.deferred.length, 0, r.deferred.join('\n'))
    assert.deepEqual(r.kept.map((k) => k.why), ['high', '이월 금지 5범주', 'high', '5범주 경로'])
  })
  it('2차에는 꼬리 정책이 아직 안 돈다(시험 적정성이어도 열린 채)', () => {
    const r = tail(['- [ ] [Review][Patch][high] 시험이 변형을 못 잡는다 [tests/a.test.ts:1] — 상세'], 2)
    assert.equal(r.applied, false)
  })
  it('파일 경로(applyReviewTail) 모드도 같다', () => {
    const md = ['# 스토리', 'Status: review', '## Tasks / Subtasks', '- [x] T1', '', round(['- [ ] [Review][Patch][high] [5범주] 시험이 변형을 못 잡는다 [tests/a.test.ts:1] — 상세']), ''].join('\n')
    const r = applyReviewTail(md, { round: 3, date: '2026-12-22', story: '1-279-x' })
    assert.equal(r.deferred.length, 1)
  })
})

describe('[수렴] Codex 기재 — 시험 적정성 지적은 5범주 승격·high 를 받지 않는다 · 진짜 5범주는 그대로', () => {
  const render = (findings) => renderReviewFindings({ date: '2026-12-22', result: { verdict: 'findings', summary: 's', findings, acVerdicts: [] }, round: 2 })
  it('optional + 권한 낱말 + 시험 파일 = 승격 안 함', () => {
    const r = render([{ kind: 'optional', severity: 'low', title: '권한 가드 시험의 변형 미검출', detail: '역할 문자열 변형을 못 잡는다', file: 'tests/auth/guard.test.ts', line: 3 }])
    assert.equal(r.counts.patch, 0)
    assert.equal(r.counts.promoted, 0)
  })
  it('patch high + 시험 파일 + 변형 미검출 = medium 으로 기재(표식 남김) · high 계수 0', () => {
    const r = render([{ kind: 'patch', severity: 'high', title: '[5범주] 가드 시험이 슬래시 없는 주소 변형을 못 잡는다', detail: '상세', file: 'tests/helpers/dev-ref-guard.test.ts', line: 40 }])
    assert.equal(r.counts.high, 0)
    assert.match(r.block, /\[Review\]\[Patch\]\[medium\].*시험 전용 적정성 지적 — 엔진이 high→medium/)
  })
  it('유지: 제품 경로 optional + 5범주 낱말 = 승격 · 시험 파일이라도 운영 DB 접속 = high 유지', () => {
    const r = render([
      { kind: 'optional', severity: 'low', title: '권한 확인 누락', detail: '역할 변경 뒤 옛 권한으로 쓴다', file: 'src/lib/roles.ts', line: 8 },
      { kind: 'patch', severity: 'high', title: '[5범주] 가드가 운영 DB 주소 변형을 못 잡는다', detail: '시험이 운영 데이터에 쓴다', file: 'tests/helpers/dev-ref-guard.ts', line: 7 },
    ])
    assert.equal(r.counts.promoted, 1)
    assert.equal(r.counts.high, 1)
  })
  it('상세 본문에 제품 경로가 섞이면 시험 전용이 아니다(high 유지)', () => {
    const r = render([{ kind: 'patch', severity: 'high', title: '시험이 경합 변형을 못 잡는다', detail: '실제 결함은 src/lib/accountBoundFetch.ts 에 있다', file: 'tests/a.test.ts', line: 1 }])
    assert.equal(r.counts.high, 1)
  })
})

describe('[수렴] 지시문 — 2차 이상 규율 · 시험 지적 규칙', () => {
  it('Codex 2차 이상: 재검토 규율 문단과 전체 범위 표기 · 1차: 2차 문단 없음 · 시험 지적 규칙은 늘', () => {
    const p2 = codexReviewPrompt({ story: '9-8', storyFile: 's.md', diffFile: 'd.txt', round: 2, fullRef: '709ca8c..HEAD', targetRef: 'abc1234..HEAD' })
    assert.ok(p2.includes(RECHECK_RULE))
    assert.match(p2, /스토리 전체 범위 = 709ca8c\.\.HEAD/)
    assert.ok(p2.includes(TEST_FINDING_RULE))
    const p1 = codexReviewPrompt({ story: '9-8', storyFile: 's.md', diffFile: 'd.txt', round: 1 })
    assert.ok(!p1.includes(RECHECK_RULE))
    assert.ok(!/스토리 전체 범위/.test(p1))
    assert.ok(p1.includes(TEST_FINDING_RULE))
  })
  it('규율 문단은 진짜 5범주 예외(제품·DB·Edge Function)를 명시한다 — 이 문구가 빠지면 수렴이 결함 은폐가 된다', () => {
    assert.match(RECHECK_RULE, /제품 코드·DB\(마이그레이션·RLS·DB 함수\)·Edge Function 경로의 실제 5범주 결함은 몇 차든 high \+ \[5범주\]/)
    assert.match(TEST_FINDING_RULE, /시험 자체가 실제 피해를 내면.*high \+ \[5범주\]/)
  })
})

// ── sol 6.2 교차 검토(2026-12-22) 회수 — 진짜 5범주가 내려가던 구멍 ──────────────────────────────────────────────
describe('[수렴 · sol 6.2 회수] 분류기 구멍', () => {
  it('H1: supabase/functions·migrations 아래는 파일 이름이 시험일 때만 비제품 — testing/ 폴더의 배포 함수는 제품', () => {
    assert.equal(isNonProductPath('supabase/functions/testing/index.ts'), false)
    assert.equal(isNonProductPath('supabase/functions/tests/helper.ts'), false)
    assert.equal(isNonProductPath('supabase/functions/x/index.test.ts'), true)
    assert.equal(isNonProductPath('src/fixtures/seed.ts'), false)
    assert.equal(testOnlyAdequacy({ paths: ['supabase/functions/testing/index.ts'], text: '개인정보 응답 변형 미검출' }), false)
  })
  it('H2: 시험이 토큰을 출력·로그·증거로 남기면 실제 피해 — 비밀값 낱말은 그 자체로 유지', () => {
    for (const t of ['테스트 실패 시 인증 토큰 전체가 stdout 에 찍혀 CI 증거에 남는다', 'console.log 로 token 을 찍는다 — 증거 형식', 'api key 가 증거 파일에 들어간다', '쿠키가 로그에 남아 증거 형식이 틀린다'])
      assert.equal(testOnlyAdequacy({ paths: ['tests/auth.test.ts'], text: t }), false, t)
    assert.equal(testOnlyAdequacy({ paths: ['tests/auth.test.ts'], text: '토큰 만료 변형을 못 잡는다' }), true, '토큰 낱말만으로는 피해가 아니다')
  })
  it('H3: 본문 위치 표기의 확장자 없는 제품 파일([Dockerfile:25])·Codex evidence 의 제품 경로도 제품으로 센다', () => {
    assert.equal(testOnlyAdequacy({ paths: ['tests/a.test.ts'], text: '시험이 변형을 못 잡는다 · 실제 결함 [Dockerfile:25]' }), false)
    assert.equal(testOnlyAdequacy({ paths: ['tests/a.test.ts'], text: '시험이 변형을 못 잡는다 `deploy/Dockerfile:25`' }), false)
    const r = renderReviewFindings({ date: '2026-12-22', round: 2, result: { verdict: 'findings', summary: 's', acVerdicts: [], findings: [
      { kind: 'optional', severity: 'low', title: '배포 가드 시험의 변형 미검출', detail: '못 잡는다', evidence: 'deploy/Dockerfile:25 의 배포 안전장치', file: 'tests/deploy.test.ts', line: 1 }] } })
    assert.equal(r.counts.promoted, 1, 'evidence 의 제품 경로가 있으면 5범주 승격을 막지 않는다')
  })
})

describe('[수렴 · sol 6.2 회수] H4 — 자기 File List 경로의 「다른 스토리 소관」 표식은 이관하지 않는다', () => {
  it('자기 경로 = 표식을 풀어 열린 지적으로 남김 · 남의 경로 = 종전대로 이관', async () => {
    const { routeForeignFindings } = await import('./review-tail.mjs')
    const md = ['## Review Findings — 2차 (2026-12-22)',
      '- [ ] [Review][Patch][high] [다른 스토리 소관: src/lib/accountBoundFetch.ts] 경합 미해결 [5범주]',
      '- [ ] [Review][Patch][medium] [다른 스토리 소관: src/other/b.ts] 이웃 문제'].join('\n')
    const r = routeForeignFindings(md, { date: '2026-12-22', ownerOf: () => '9-9-x', isOwn: (p) => p === 'src/lib/accountBoundFetch.ts' })
    assert.deepEqual(r.reopened, ['src/lib/accountBoundFetch.ts'])
    assert.equal(r.closed.length, 1)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[high\] \[이 스토리 File List 소속 — 이관 표식 무효: src\/lib\/accountBoundFetch\.ts\] 경합 미해결/m)
    assert.match(r.text, /^- \[x\] ~~.*src\/other\/b\.ts.*⏭️ 다른 스토리 소관/m)
  })
})
