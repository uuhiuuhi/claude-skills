// 리뷰 수렴(2026-12-22 Baroos done 0건 판정 · 공통 원인) — 경계 시험.
// (2026-12-23 sol 6.2 재확인 · O3 「확실할 때만 낮춘다 · 모르면 high 유지·리뷰 대기」) 엔진이 「시험 전용 적정성 지적」을 스스로 medium 으로
// 낮추던 기능은 뺐다 — 파일 이름·문구만으로는 실제 배포 경로 사용·피해 여부를 확실히 가를 수 없었다. 수렴은 리뷰어 지시문(재검토 규율·
// 시험 지적 심각도 규칙)만 맡는다. 이 파일은 「엔진이 낮추지 않는다(유지·승격만)」를 고정한다. 유지 사례가 깨지면 품질 관문이 약해진 것이다.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { RECHECK_RULE, TEST_FINDING_RULE, parseFileListLoose, fullRangeVerdict, markIncompleteRounds } from './review-scope.mjs'
import { countReviewRounds } from '../story-ledger.mjs'
import { routeForeignFindings, applyReviewTail, applyReviewTailBlock } from './review-tail.mjs'
import { renderReviewFindings, codexReviewPrompt } from './providers/codex.mjs'

const round = (lines, n = 3) => [`## Review Findings — ${n}차 (2026-12-22 · bmad-code-review)`, ...lines].join('\n')
const tail = (lines, n = 3, opts = {}) => applyReviewTailBlock(round(lines, n), { round: n, date: '2026-12-22', story: '1-279-x', ...opts })
const codex = (findings, acVerdicts = [], opts = {}) => renderReviewFindings({ date: '2026-12-23', result: { verdict: 'findings', summary: 's', findings, acVerdicts }, round: 3, ...opts })

describe('[수렴] Claude 꼬리 이월(3차~) — 엔진은 낮추지 않는다', () => {
  it('시험 파일만 가리키는 「변형 미검출」이라도 high·[5범주]·민감 경로면 유지(엔진 자동 낮추기 없음)', () => {
    const r = tail([
      '- [ ] [Review][Patch][high] [5범주] 권한 가드 시험이 슬래시 없는 주소 변형을 못 잡는다 [tests/helpers/dev-ref-guard.test.ts:40] — 상세',
      '- [ ] [Review][Patch][medium] [5범주] 배포 가드 시험이 mutation X 를 검출하지 못한다 [tests/deploy/deploy-guard.test.ts:3] — 상세',
      '- [ ] [Review][Patch][medium] RLS 시험이 회사 경계 변형을 검출하지 못한다 [supabase/tests/rls_company_test.sql:12] — 상세',
    ])
    assert.equal(r.deferred.length, 0, r.deferred.join('\n'))
    assert.equal(r.kept.length, 3)
    assert.equal(r.kept[0].why, 'high')
    assert.ok(!/시험 전용 적정성/.test(r.text))
  })
  it('리뷰어가 시험 지적 규칙대로 medium(보호 신호 없음)으로 적은 시험 지적은 종전 꼬리 정책대로 이월된다 — 수렴 경로', () => {
    const r = tail(['- [ ] [Review][Patch][medium] 날짜 경계 시험이 하루 밀림 변형을 못 잡는다 [tests/date/range.test.ts:9] — 상세'])
    assert.equal(r.deferred.length, 1)
    assert.match(r.deferred[0], /medium\)$/)
  })
  it('유지: 제품 경로 high · 제품 경로 [5범주] medium · 시험 파일의 실제 피해(운영 DB) · 시험+제품 혼합(민감 경로)', () => {
    const r = tail([
      '- [ ] [Review][Patch][high] 저장 RPC 가 시작 계정을 대조하지 않는다 [src/lib/accountBoundFetch.ts:10] — 상세',
      '- [ ] [Review][Patch][medium] [5범주] 권한 상승 경로 [supabase/migrations/2026_roles.sql:3] — 상세',
      '- [ ] [Review][Patch][high] [5범주] 가드가 운영 DB 주소 변형을 못 잡아 시험이 운영 데이터에 쓴다 [tests/helpers/dev-ref-guard.ts:7] — 상세',
      '- [ ] [Review][Patch][medium] 시험이 경합 변형을 못 잡는다 [tests/a.test.ts:1] · 실제 결함 [src/lib/supabase.ts:9] — 상세',
    ])
    assert.equal(r.deferred.length, 0, r.deferred.join('\n'))
    assert.deepEqual(r.kept.map((k) => k.why), ['high', '이월 금지 5범주', 'high', '5범주 경로'])
  })
  it('개인정보(전화번호·이메일) 노출 [5범주] — 시험 파일만 인용해도 유지', () => {
    const r = tail(['- [ ] [Review][Patch][medium] [5범주] 실패 증거에 고객 전화번호가 남는다 [tests/notify.test.ts:4] — 상세'])
    assert.equal(r.deferred.length, 0)
  })
  it('프로젝트 민감 경로(autonomy.noDeferPaths)도 유지', () => {
    const r = tail(['- [ ] [Review][Patch][medium] 정렬 순서 [src/ledger/close.ts:3] — 상세'], 3, { noDeferPaths: ['(^|/)ledger/'] })
    assert.equal(r.deferred.length, 0)
  })
  it('2차에는 꼬리 정책이 아직 안 돈다', () => {
    assert.equal(tail(['- [ ] [Review][Patch][medium] 시험이 변형을 못 잡는다 [tests/a.test.ts:1] — 상세'], 2).applied, false)
  })
  it('파일 경로(applyReviewTail) 모드도 같다 — high 시험 지적 유지', () => {
    const md = ['# 스토리', 'Status: review', '## Tasks / Subtasks', '- [x] T1', '', round(['- [ ] [Review][Patch][high] [5범주] 시험이 변형을 못 잡는다 [tests/a.test.ts:1] — 상세']), ''].join('\n')
    assert.equal(applyReviewTail(md, { round: 3, date: '2026-12-22', story: '1-279-x' }).deferred.length, 0)
  })
})

describe('[수렴] Codex 기재 — 엔진은 낮추지 않고, 보호 신호가 있으면 승격만 한다', () => {
  it('patch high + 시험 파일 + 변형 미검출 = high 그대로', () => {
    const r = codex([{ kind: 'patch', severity: 'high', title: '[5범주] 가드 시험이 슬래시 없는 주소 변형을 못 잡는다', detail: '상세', file: 'tests/helpers/dev-ref-guard.test.ts', line: 40 }])
    assert.equal(r.counts.high, 1)
    assert.ok(!/high→medium/.test(r.block))
  })
  it('optional + 권한 낱말 = 시험 파일이라도 승격(모르면 열어 둔다)', () => {
    const r = codex([{ kind: 'optional', severity: 'low', title: '권한 가드 시험의 변형 미검출', detail: '역할 문자열 변형을 못 잡는다', file: 'tests/auth/guard.test.ts', line: 3 }])
    assert.equal(r.counts.promoted, 1)
  })
  it('근거(evidence)·[5범주] 표식·민감 경로까지 본다 — Claude 꼬리 정책과 같은 판정', () => {
    assert.equal(codex([{ kind: 'optional', title: '정렬 순서', detail: '사소', evidence: '[5범주] 실제로는 RLS 우회', file: 'src/a.ts', line: 1 }]).counts.patch, 1, '근거에만 있는 [5범주]·RLS')
    assert.equal(codex([{ kind: 'defer', title: '정렬 순서', detail: '사소', evidence: '[supabase/migrations/2026_x.sql:3]', file: 'src/a.ts', line: 1 }]).counts.patch, 1, '근거에만 있는 민감 경로')
    assert.equal(codex([{ kind: 'optional', title: '배포 가드 시험', detail: '못 잡는다', evidence: 'deploy/Dockerfile:25 의 배포 안전장치', file: 'tests/deploy.test.ts', line: 1 }]).counts.promoted, 1)
    assert.equal(codex([{ kind: 'optional', title: '변수 이름', detail: '읽기 쉽게', file: 'src/a.ts', line: 1 }]).counts.patch, 0, '보호 신호가 없으면 그대로 Optional')
  })
  it('(12-23 H3) 프로젝트 민감 경로(noDeferPaths)도 승격 근거 — Claude 경로와 같게', () => {
    const f = [{ kind: 'optional', title: '정렬 순서', detail: '사소', file: 'src/ledger/close.ts', line: 3 }]
    assert.equal(codex(f).counts.patch, 0)
    assert.equal(codex(f, [], { noDeferPaths: ['(^|/)ledger/'] }).counts.patch, 1)
  })
  it('(12-23) file 칸에만 있는 보호 경로로 승격된 지적은 [5범주] 표식이 붙어 같은 라운드 꼬리 이월(3차~)에서 다시 닫히지 않는다', () => {
    const r = codex([{ kind: 'optional', severity: 'medium', title: '정렬 순서', detail: '사소', file: 'ledgerctl', line: 0 },
      { kind: 'patch', severity: 'medium', title: '이름', detail: '사소', file: 'src/a.ts', line: 1 }], [], { noDeferPaths: ['^ledgerctl$'] })
    assert.equal(r.counts.promoted, 1)
    assert.match(r.block, /\[ledgerctl\] — 사소 \[5범주\]/)
    const t = applyReviewTailBlock(r.block.replace(/^### Review Findings — Codex 교차리뷰 \(([^)]*)\)/m, '## Review Findings — 3차 ($1)'), { round: 3, date: '2026-12-23', story: 'x', noDeferPaths: ['^ledgerctl$'] })
    assert.equal(t.applied, true)
    assert.equal(t.deferred.length, 1, '보호 신호 없는 medium 은 종전대로 이월')
    assert.deepEqual(t.kept.map((k) => k.why), ['5범주 표식'])
  })
})

describe('[수렴] 지시문 — 2차 이상 규율 · 시험 지적 규칙', () => {
  it('Codex 2차 이상: 재검토 규율 문단 · 1차: 2차 문단 없음 · 시험 지적 규칙은 늘 · (12-23 H5) 좁힌 범위 표기는 없다', () => {
    const p2 = codexReviewPrompt({ story: '9-8', storyFile: 's.md', diffFile: 'd.txt', round: 2, targetRef: 'abc1234..HEAD' })
    assert.ok(p2.includes(RECHECK_RULE))
    assert.ok(!/직전 리뷰 이후 변경분/.test(p2), '2차도 전체 범위를 리뷰한다(좁히기 끔)')
    assert.ok(p2.includes(TEST_FINDING_RULE))
    const p1 = codexReviewPrompt({ story: '9-8', storyFile: 's.md', diffFile: 'd.txt', round: 1 })
    assert.ok(!p1.includes(RECHECK_RULE))
    assert.ok(p1.includes(TEST_FINDING_RULE))
  })
  it('규율 문단은 진짜 5범주 예외(제품·DB·Edge Function)를 명시한다 — 이 문구가 빠지면 수렴이 결함 은폐가 된다', () => {
    assert.match(RECHECK_RULE, /제품 코드·DB\(마이그레이션·RLS·DB 함수\)·Edge Function 경로의 실제 5범주 결함은 몇 차든 high \+ \[5범주\]/)
    assert.match(TEST_FINDING_RULE, /시험 자체가 실제 피해를 내면.*high \+ \[5범주\]/)
  })
})

describe('[수렴 · sol 6.2] 다른 스토리 소관 이관 — 확인된 남의 소유만 닫는다', () => {
  it('자기 경로 = 표식을 풀어 열린 지적으로 남김 · 남의 경로 = 이관', () => {
    const md = ['## Review Findings — 2차 (2026-12-22)',
      '- [ ] [Review][Patch][high] [다른 스토리 소관: src/lib/accountBoundFetch.ts] 경합 미해결 [5범주]',
      '- [ ] [Review][Patch][medium] [다른 스토리 소관: src/other/b.ts] 이웃 문제'].join('\n')
    const r = routeForeignFindings(md, { date: '2026-12-22', ownerOf: () => '9-9-x', isOwn: (p) => p === 'src/lib/accountBoundFetch.ts' })
    assert.deepEqual(r.reopened, ['src/lib/accountBoundFetch.ts'])
    assert.equal(r.closed.length, 1)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[high\] \[이 스토리 File List 소속 — 이관 표식 무효: src\/lib\/accountBoundFetch\.ts\] 경합 미해결/m)
    assert.match(r.text, /^- \[x\] ~~.*src\/other\/b\.ts.*⏭️ 다른 스토리 소관/m)
  })
  it('소유 미상 high 는 열린 지적으로 남는다', () => {
    const md = ['### Review Findings — 3차', '- [ ] [Review][Patch][high] [다른 스토리 소관: src/b.ts] 경합 [src/b.ts:3] — 상세', ''].join('\n')
    const r = routeForeignFindings(md, { date: '2026-12-23', ownerOf: () => '' })
    assert.equal(r.closed.length, 0)
    assert.deepEqual(r.reopened, ['src/b.ts'])
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[high\] \[소유 미상 — 이관 보류: src\/b\.ts\]/m)
  })
  it('(12-23) 이관 원장 기록 실패 시 쓰는 「전부 열기」 = ownerOf 미상 · isOwn 거짓 → 표식 줄이 모두 열린다', () => {
    const md = ['### Review Findings — 3차', '- [ ] [Review][Patch][high] [다른 스토리 소관: src/b.ts] 경합', '- [ ] [Review][Patch][medium] [다른 스토리 소관: src/c.ts] 이웃', ''].join('\n')
    const r = routeForeignFindings(md, { date: '2026-12-23', ownerOf: () => '', isOwn: () => false })
    assert.equal(r.closed.length, 0)
    assert.equal(r.reopened.length, 2)
    assert.ok(!/\[다른 스토리 소관:/.test(r.text))
  })
})

describe('[수렴 · O3 최종] File List 파서는 a4d4466 판 그대로 — 확장(자기·남 구분·나머지 백틱·첫 낱말)은 뺐다', () => {
  // 확장할 때마다 「설명 낱말이 경로가 돼 ownOnly 가 켜져 구현이 범위에서 빠짐」「뒤 경로 누락」 같은 예외가 나왔다(sol 6.2 최종).
  // 원래 규칙(첫 백틱 · 없으면 첫 낱말 · 괄호 설명 제거)이 \`(none)\`·\`(runtime)\` 를 빈 값으로 버려 목록이 비면 ownOnly 가 꺼지고 전부 리뷰한다.
  it('- N/A: \`(none)\` → 자기 목록은 비어 있다(N/A 가 경로가 돼 구현이 범위에서 빠지지 않게)', () => {
    assert.deepEqual(parseFileListLoose(['## File List', '- N/A: \`(none)\`', ''].join('\n')), [])
  })
  it('- Changed: \`(runtime)\` \`src/app.ts\`, \`Dockerfile\` → 목록이 비어 ownOnly 가 꺼진다(Dockerfile 이 범위에서 빠지지 않게)', () => {
    assert.deepEqual(parseFileListLoose(['## File List', '- Changed: \`(runtime)\` \`src/app.ts\`, \`Dockerfile\`', ''].join('\n')), [])
  })
  it('원래 규칙: 첫 백틱 · 없으면 첫 낱말 · 끝 설명 괄호 제거', () => {
    const md = ['## File List', '- \`src/a.ts\` (수정)', '- src/c.ts (설명)', '- Dockerfile', ''].join('\n')
    assert.deepEqual(parseFileListLoose(md), ['src/a.ts', 'src/c.ts', 'Dockerfile'])
    assert.equal(parseFileListLoose.length, 1, '두 번째 인자(자기·남 구분)는 없다')
  })
})

describe('[수렴 · O3 최종] 전체 범위 판정 — 조회가 모두 성공했으면 불완전이 아니다', () => {
  it('추적 파일 차이 0 + 새 미추적 파일(Dockerfile)만 → 그 전문으로 리뷰 · 불완전 아님', () => {
    const v = fullRangeVerdict({ tracked: '', untracked: 'diff --git a/Dockerfile b/Dockerfile\n+FROM node\n', worktree: 'diff --git a/Dockerfile b/Dockerfile\n+FROM node\n' })
    assert.equal(v.incomplete, false)
    assert.match(v.diff, /FROM node/)
  })
  it('추적 차이가 있으면 그것 + 미추적 · 불완전 아님', () => {
    const v = fullRangeVerdict({ tracked: '+a\n', untracked: '+b\n', worktree: '+a\n' })
    assert.deepEqual([v.incomplete, v.diff], [false, '+a\n+b\n'])
  })
  it('전체 범위가 아무것도 못 봤는데 워킹트리엔 변경이 있으면 = 불완전(종전 폴백)', () => {
    const v = fullRangeVerdict({ tracked: '', untracked: '', worktree: '+x\n' })
    assert.deepEqual([v.incomplete, v.diff], [true, null])
  })
  it('둘 다 비면 불완전 아님(종전 폴백 · 새 STOP 금지)', () => {
    assert.equal(fullRangeVerdict({ tracked: '', untracked: '', worktree: '' }).incomplete, false)
  })
})

describe('[수렴 · O3 최종] 불완전 리뷰는 회차·Clean 으로 남지 않는다', () => {
  const before = ['# S', 'Status: review', '', '### Review Findings — Codex 교차리뷰 (2026-12-22 · 1차 · codex exec · m)', '', '- [ ] [Review][Patch][high] 옛 지적 [src/a.ts:1] — x', ''].join('\n')
  it('이번에 새로 생긴 라운드 헤딩만 「Incomplete Review」로 바꾸고 그 블록의 Clean review 줄을 부분 리뷰 표기로 — 회차 셈에서 빠진다', () => {
    const after = before + ['', '### Review Findings — Codex 교차리뷰 (2026-12-23 · 2차 · codex exec · m)', '', '- ✅ Clean review — 발견 0건(3렌즈 통과 · 재오픈 불요)', ''].join('\n')
    assert.equal(countReviewRounds(after).reviewsAll, 2)
    const out = markIncompleteRounds(before, after)
    assert.equal(countReviewRounds(out).reviewsAll, 1, '불완전 리뷰는 회차에 세지 않는다')
    assert.ok(!/✅ Clean review/.test(out), 'Clean review 가 남으면 안 된다')
    assert.match(out, /^### Incomplete Review — Codex 교차리뷰 \(2026-12-23 · 2차/m)
    assert.match(out, /^### Review Findings — Codex 교차리뷰 \(2026-12-22 · 1차/m, '앞선 정규 라운드는 그대로')
    assert.match(out, /- \[ \] \[Review\]\[Patch\]\[high\] 옛 지적/)
  })
  it('새 라운드의 실제 지적 줄은 열린 채 남는다(부분 리뷰가 찾은 결함은 버리지 않는다)', () => {
    const after = before + ['', '## Review Findings — 2차 (2026-12-23 · bmad-code-review)', '- [ ] [Review][Patch][medium] 새 지적 [src/b.ts:2] — y', ''].join('\n')
    const out = markIncompleteRounds(before, after)
    assert.equal(countReviewRounds(out).reviewsAll, 1)
    assert.match(out, /^- \[ \] \[Review\]\[Patch\]\[medium\] 새 지적/m)
  })
  it('새 라운드가 없으면 그대로', () => {
    assert.equal(markIncompleteRounds(before, before), before)
  })
})

describe('[수렴 · sol 6.2 재확인] AC 실패는 고쳐질 때까지 열린 high', () => {
  it('acVerdicts=fail 인데 열린 지적이 없으면 엔진이 열린 Patch(high)로 기재 — done 이 아니다', () => {
    const r = codex([], [{ ac: 'AC3', status: 'fail', evidence: '거부 경로 없음' }, { ac: 'AC1', status: 'pass', evidence: 'ok' }])
    assert.equal(r.newStatus, 'in-progress')
    assert.equal(r.counts.patch, 1)
    assert.match(r.block, /^- \[ \] \[Review\]\[Patch\]\[high\] AC 위반 — AC3 /m)
    assert.ok(!/Clean review/.test(r.block))
  })
  it('(O3 최종) 엔진이 만든 AC 실패 항목은 근거에 [다른 스토리 소관: …] 이 있어도 이관·이월되지 않는다', () => {
    const r = codex([], [{ ac: 'AC1', status: 'fail', evidence: '[다른 스토리 소관: src/shared.ts] 공용 모듈이 거부 경로를 막는다' }])
    const routed = routeForeignFindings(r.block, { date: '2026-12-23', ownerOf: () => '9-9-x' })
    assert.equal(routed.closed.length, 0, '엔진 AC 실패는 이관하지 않는다')
    assert.match(routed.text, /^- \[ \] \[Review\]\[Patch\]\[high\] AC 위반 — AC1 /m)
    assert.equal(r.counts.patch, 1)
    const t = applyReviewTailBlock(routed.text.replace(/^### Review Findings — Codex 교차리뷰 \(([^)]*)\)/m, '## Review Findings — 3차 ($1)'), { round: 3, date: '2026-12-23', story: 'x' })
    assert.equal(t.deferred.length, 0, '엔진 AC 실패는 이월하지 않는다')
    // 표식이 그대로 남은 줄(옛 기재·손 편집)이라도 엔진 AC 표기가 있으면 이관하지 않는다
    const raw = ['### Review Findings — 3차', '- [ ] [Review][Patch][high] AC 위반 — AC2 판정 fail — [다른 스토리 소관: src/shared.ts] x (엔진 기재 · AC 실패는 고쳐질 때까지 열린 high 로 남긴다)', ''].join('\n')
    assert.equal(routeForeignFindings(raw, { date: 'd', ownerOf: () => '9-9-x' }).closed.length, 0)
    assert.match(t.text, /^- \[ \] \[Review\]\[Patch\]\[high\] AC 위반 — AC1 /m)
  })
  it('(12-23) 무관하거나 medium 인 대응 지적이 있어도 AC 실패 high 를 덧붙인다 — medium 은 3차부터 이월될 수 있다', () => {
    const r = codex([{ kind: 'patch', severity: 'medium', title: '변수 이름', detail: '읽기 쉽게', file: 'src/a.ts', line: 1 }], [{ ac: 'AC3', status: 'fail', evidence: 'x' }])
    assert.equal(r.counts.patch, 2)
    assert.match(r.block, /^- \[ \] \[Review\]\[Patch\]\[high\] AC 위반 — AC3 /m)
  })
})
