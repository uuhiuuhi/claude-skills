// 리뷰 꼬리 정책(review-tail.mjs) — 👤 2026-09-07 「리뷰 횟수 최적화」
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { applyReviewTail, applyReviewTailBlock, pathTokens, promoteGuardedDefers, reclaimForeignFindings, reclaimForeignMarks, routeForeignFindings } from './review-tail.mjs'
import { foreignScopeBrief, markPaths, ownPathTest } from './review-scope.mjs'
import { countOpenFindings } from './story-writes.mjs'
import { renderReviewFindings } from './providers/codex.mjs'
import { openFindings } from '../story-ledger.mjs'

const md = (block, nl = '\n') => [
  '# 스토리', 'Status: review', '', '## Tasks / Subtasks', '- [x] **Task 1** 끝', '', '### Review Findings', '',
  '## Review Findings — 2차 (2026-09-05)', '- [ ] [Review][Patch][low] 지난 라운드 열린 것 [src/old.ts:1]', '',
  block, '', '### File List', '- `src/a.ts`', '', '## Dev Notes', '- [ ] [Review][Patch] Dev Notes 안의 줄은 대상 아님', '',
].join(nl)
const round3 = [
  '## Review Findings — 3차 (2026-09-07 · 비대화형 배치)',
  '- [ ] [Review][Decision] 문구 A — ⭐추천 (a)',
  '- [ ] **[Review][Patch]** 심각도 없는 지적 [src/a.ts:10] — 상세',
  '- [ ] [Review][Patch][medium] 정렬 흔들림 [src/b.ts:20] — 상세',
  '- [ ] [Review][Patch][low] 변수명 [src/c.ts:30]',
  '- [ ] [Review][Patch][high] 저장 실패 문구 없음 [src/d.ts:40]',
  '- [ ] [Review][Patch][low] RLS 정책이 회사 경계를 안 본다 [supabase/x.sql:5]',
  '- [x] [Review][Defer] 기존 문제 [src/e.ts:1] — ⏭️ deferred, pre-existing',
  '```',
  '- [ ] [Review][Patch][low] 펜스 안 예시',
  '```',
].join('\n')

describe('applyReviewTail — N차부터 high 외 열린 Patch 를 ⏭️ Defer 로 닫는다', () => {
  it('3차(기본 fromRound 3): 미표기=medium·medium·low 이월 · high·5범주(RLS) 유지 · Decision·펜스·이전 라운드·Dev Notes 는 손대지 않는다', () => {
    const r = applyReviewTail(md(round3), { round: 3, date: '2026-09-07', story: '2-1-a' })
    assert.equal(r.applied, true)
    assert.equal(r.deferred.length, 3)
    assert.deepEqual(r.kept.map((k) => k.why), ['high', '이월 금지 5범주'])
    assert.match(r.text, /^- \[x\] ~~\*\*\[Review\]\[Patch\]\*\* 심각도 없는 지적 \[src\/a\.ts:10\] — 상세~~ — ⏭️ Defer\(리뷰 꼬리 정책 · 3차 · 2026-09-07 · deferred-work 이관\)$/m)
    assert.match(r.text, /^- \[x\] ~~\[Review\]\[Patch\]\[medium\] 정렬 흔들림.*⏭️ Defer/m)
    assert.match(r.text, /^- \[x\] ~~\[Review\]\[Patch\]\[low\] 변수명.*⏭️ Defer/m)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[high\] 저장 실패 문구 없음/m)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[low\] RLS 정책이/m)
    assert.match(r.text, /^- \[ \] \[Review\]\[Decision\] 문구 A/m)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[low\] 지난 라운드 열린 것/m)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[low\] 펜스 안 예시/m)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\] Dev Notes 안의 줄은 대상 아님/m)
    assert.match(r.deferred[0], /심각도 미표기=medium/)
    assert.match(r.deferred[1], /· medium\)$/)
    assert.match(r.why, /3차 · ⏭️ 이월 3건 · high\/5범주 유지 2건/)
  })
  it('2차는 전 심각도 회수(무변경) · fromRound 0 = 끔 · 리뷰 헤딩 없으면 무변경', () => {
    const two = applyReviewTail(md(round3), { round: 2, date: '2026-09-07' })
    assert.equal(two.applied, false); assert.equal(two.text, md(round3)); assert.match(two.why, /2차 < 시작 라운드 3/)
    const off = applyReviewTail(md(round3), { round: 9, fromRound: 0 })
    assert.equal(off.applied, false); assert.match(off.why, /꺼짐/)
    const none = applyReviewTail('# s\nStatus: review\n## Tasks\n- [ ] [Review][Patch][low] x\n', { round: 5 })
    assert.equal(none.applied, false); assert.match(none.why, /헤딩 없음/)
  })
  it('이월 대상 0건(high 만)이면 applied=false · CRLF 원문은 CRLF 로 돌려준다', () => {
    const onlyHigh = md('## Review Findings — 4차 (x)\n- [ ] [Review][Patch][high] 막아야 함 [a:1]')
    const r = applyReviewTail(onlyHigh, { round: 4 })
    assert.equal(r.applied, false); assert.equal(r.kept.length, 1); assert.match(r.why, /이월 대상 0건/)
    const crlf = applyReviewTail(md(round3, '\r\n'), { round: 3, date: 'd' })
    assert.equal(crlf.applied, true)
    assert.ok(crlf.text.includes('\r\n'))
    assert.equal(crlf.text.split('\r\n').length, crlf.text.split('\n').length, 'lone LF 없음')
  })
})

const B3 = String.fromCharCode(96).repeat(3), B4 = String.fromCharCode(96).repeat(4)
describe('applyReviewTail — Codex 교차리뷰 1차 회수(H2 · M4 · M6) + 블록 모드(M3)', () => {
  it('H2: 강조 기호·공백 뒤의 심각도도 읽는다 — **[Review][Patch]**[high] 는 유지 · **[Review][Patch]** [low] 는 이월', () => {
    const md = ['# s', 'Status: review', '## Tasks', '## Review Findings — 3차 (x)',
      '- [ ] **[Review][Patch]**[high] AC 결과가 틀리다 [a:1]',
      '- [ ] **[Review][Patch]** [low] 사소 [b:2]',
      '- [ ] __[Review][Patch]__[medium] 중간 [c:3]', ''].join('\n')
    const r = applyReviewTail(md, { round: 3, date: 'd' })
    assert.deepEqual(r.kept.map((k) => k.why), ['high'])
    assert.equal(r.deferred.length, 2)
    assert.match(r.deferred[0], /· low\)$/); assert.match(r.deferred[1], /· medium\)$/)
    assert.match(r.text, /^- \[ \] \*\*\[Review\]\[Patch\]\*\*\[high\] AC 결과가 틀리다/m)
  })
  it('M4: 블록 끝 = 같거나 얕은 깊이의 다음 헤딩 — ### Review 뒤의 ### Replan/회수 라운드 줄은 손대지 않는다 · ## Review 안의 ### 소절은 포함', () => {
    const md = ['# s', '## Tasks', '### Review Findings — Codex 교차리뷰 (3차)', '- [ ] [Review][Patch][low] 리뷰 지적 [a:1]',
      '### Replan 2026-09-07', '- [ ] [Review][Patch][low] replan 이 연 회수 일감 [b:2]', '## Dev Notes', ''].join('\n')
    const r = applyReviewTail(md, { round: 3, date: 'd' })
    assert.equal(r.deferred.length, 1)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[low\] replan 이 연 회수 일감/m)
    const h2 = ['# s', '## Tasks', '## Review Findings — 3차', '### 독립 검증', '- [ ] [Review][Patch][low] 소절 안 [a:1]', '## Dev Notes', '- [ ] [Review][Patch][low] 밖 [b:2]', ''].join('\n')
    const r2 = applyReviewTail(h2, { round: 3, date: 'd' })
    assert.equal(r2.deferred.length, 1); assert.match(r2.text, /^- \[ \] \[Review\]\[Patch\]\[low\] 밖/m)
  })
  it('M6: 4백틱 펜스 안의 3백틱 예시는 펜스를 닫지 않는다 · ~~~ 펜스도 같다', () => {
    const md = ['# s', '## Tasks', '## Review Findings — 3차', B4 + 'md', '예시:', B3, '- [ ] [Review][Patch][low] 펜스 안 예시 [a:1]', B3, B4,
      '- [ ] [Review][Patch][low] 진짜 지적 [b:2]', '~~~', '- [ ] [Review][Patch][low] 물결 펜스 안 [c:3]', '~~~', ''].join('\n')
    const r = applyReviewTail(md, { round: 3, date: 'd' })
    assert.equal(r.deferred.length, 1); assert.match(r.deferred[0], /진짜 지적/)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[low\] 펜스 안 예시/m)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[low\] 물결 펜스 안/m)
  })
  it('M3: applyReviewTailBlock — 삽입 전 렌더 블록 전체에 적용(파일 순서 무관) · 2차는 무변경', () => {
    const block = ['### Review Findings — Codex 교차리뷰 (2026-09-07 · 3차 · codex exec · gpt-6-astra)', '', '> 출처 = …', '',
      '- [ ] [Review][Patch][medium] 정렬 [a:1] — 상세', '- [ ] [Review][Patch][high] 저장 실패 [b:2] — 상세', '- [x] [Review][Defer] 기존 [c:3] — ⏭️ deferred, pre-existing'].join('\n')
    const r = applyReviewTailBlock(block, { round: 3, date: 'd', story: 's' })
    assert.equal(r.applied, true); assert.equal(r.deferred.length, 1); assert.deepEqual(r.kept.map((k) => k.why), ['high'])
    assert.match(r.text, /^- \[x\] ~~\[Review\]\[Patch\]\[medium\] 정렬 \[a:1\] — 상세~~ — ⏭️ Defer\(리뷰 꼬리 정책 · 3차 · d · deferred-work 이관\)$/m)
    assert.equal(applyReviewTailBlock(block, { round: 2 }).applied, false)
  })
})

describe('applyReviewTail — Codex 2차 검증 회수(H1 continuation · M3 before 대조 · M5 헤딩 관용)', () => {
  it('H1: 들여쓴 이어지는 줄까지 지적 전문으로 5범주를 판정하고 이월 원장에도 전문을 싣는다', () => {
    const md = ['# s', '## Tasks', '## Review Findings — 3차', '- [ ] [Review][Patch][medium] 필터가 틀리다 [a:1]', '  → 결과적으로 다른 회사 개인정보가 노출된다',
      '- [ ] [Review][Patch][medium] 정렬 [b:2]', '  세부: 날짜 내림차순이어야 한다', '- [ ] [Review][Patch][low] 다음 항목 [c:3]', ''].join('\n')
    const r = applyReviewTail(md, { round: 3, date: 'd', story: 's' })
    assert.deepEqual(r.kept.map((k) => k.why), ['이월 금지 5범주'])
    assert.equal(r.deferred.length, 2)
    assert.match(r.deferred[0], /정렬 \[b:2\] 세부: 날짜 내림차순이어야 한다 — ⏭️/)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[medium\] 필터가 틀리다/m)
  })
  it('M3: before 를 주면 새로 생긴 헤딩(파일 순서상 앞쪽)을 이번 블록으로 고른다 · 없으면 마지막 헤딩', () => {
    const before = ['# s', '## Tasks', '### Review Findings', '## Dev Notes', '## Review Findings — 2차', '- [ ] [Review][Patch][low] 옛 지적 [a:1]', ''].join('\n')
    const after = ['# s', '## Tasks', '### Review Findings', '### Review Findings — 3차 (bmad-code-review)', '- [ ] [Review][Patch][low] 새 지적 [b:2]', '## Dev Notes', '## Review Findings — 2차', '- [ ] [Review][Patch][low] 옛 지적 [a:1]', ''].join('\n')
    const r = applyReviewTail(after, { round: 3, date: 'd', before })
    assert.equal(r.deferred.length, 1); assert.match(r.deferred[0], /새 지적/)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[low\] 옛 지적/m)
    const noBefore = applyReviewTail(after, { round: 3, date: 'd' })
    assert.match(noBefore.deferred[0], /옛 지적/)
  })
  it('M5: 앞 공백·탭 구분 헤딩(  ### Replan · ###<탭>Replan)도 블록 경계다 · 닫는 # 붙은 골격 앵커는 라운드가 아니다', () => {
    const md = ['# s', '## Tasks', '### Review Findings — 3차', '- [ ] [Review][Patch][low] 리뷰 지적 [a:1]', '  ### Replan 2026-09-07', '- [ ] [Review][Patch][low] 회수 일감 A [b:2]', ''].join('\n')
    const r = applyReviewTail(md, { round: 3, date: 'd' })
    assert.equal(r.deferred.length, 1); assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[low\] 회수 일감 A/m)
    const tab = md.replace('  ### Replan', '###\tReplan')
    const r2 = applyReviewTail(tab, { round: 3, date: 'd' })
    assert.equal(r2.deferred.length, 1); assert.match(r2.text, /^- \[ \] \[Review\]\[Patch\]\[low\] 회수 일감 A/m)
    const anchorOnly = ['# s', '## Tasks', '### Review Findings ###', '- [ ] [Review][Patch][low] x [a:1]', ''].join('\n')
    assert.match(applyReviewTail(anchorOnly, { round: 3 }).why, /헤딩 없음/)
  })
})

describe('applyReviewTail — Codex 3차 H1: 중첩 불릿·빈 줄 뒤 들여쓴 문단도 지적 전문이다', () => {
  it('중첩 불릿의 「개인정보」·빈 줄 뒤 문단의 「보안」이 5범주를 살린다 · 단순 medium 은 이월되고 원장에 전문이 실린다', () => {
    const md = ['# s', '## Tasks', '## Review Findings — 3차',
      '- [ ] [Review][Patch][medium] 필터가 틀리다 [a:1]', '  - 결과: 다른 회사 개인정보 노출',
      '- [ ] [Review][Patch][medium] 헤더 누락 [b:2]', '', '  이 헤더가 없으면 보안 검사가 통과되지 않는다',
      '- [ ] [Review][Patch][medium] 정렬 [c:3]', '  - 세부: 날짜 내림차순', '', '  근거: AC 4', '',
      '- [ ] [Review][Patch][low] 마지막 [d:4]', ''].join('\n')
    const r = applyReviewTail(md, { round: 3, date: 'd', story: 's' })
    assert.deepEqual(r.kept.map((k) => k.why), ['이월 금지 5범주', '이월 금지 5범주'])
    assert.equal(r.deferred.length, 2)
    assert.match(r.deferred[0], /정렬 \[c:3\] - 세부: 날짜 내림차순 근거: AC 4 — ⏭️/)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[medium\] 필터가 틀리다/m)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[medium\] 헤더 누락/m)
    assert.match(r.text, /^- \[x\] ~~\[Review\]\[Patch\]\[low\] 마지막/m)
  })
})

describe('applyReviewTail — 5범주 틈 좁히기(👤 2026-09-07 「나」): 표식 · 경로 보호 · 프로젝트 경로 확장', () => {
  const md = (extra = []) => ['# s', '## Tasks', '## Review Findings — 3차',
    '- [ ] [Review][Patch][medium] 목록 정렬 흔들림 [src/features/tickets/List.tsx:40] — 상세',
    '- [ ] [Review][Patch][medium] 필터 조건이 틀리다 [src/features/tickets/List.tsx:41] — 상세 [5범주]',
    '- [ ] [Review][Patch][low] 조건 누락 [supabase/migrations/20260907_x.sql:12] — 상세',
    '- [ ] [Review][Patch][medium] 헤더 계산 [src/lib/roles.ts:8] — 상세',
    '- [ ] [Review][Patch][medium] 표시 자리수 [src/features/contracts/ContractsPage.tsx:700] — 상세',
    '- [ ] [Review][Patch][low] 산문에 session 이라는 낱말만 있고 경로는 무관 [src/features/tickets/Row.tsx:3] — 상세',
    ...extra, ''].join('\n')
  it('엔진 기본: [5범주] 표식 · supabase/*.sql · roles.ts 는 유지, 무관 경로는 이월(산문 낱말은 경로가 아니다)', () => {
    const r = applyReviewTail(md(), { round: 3, date: 'd' })
    assert.deepEqual(r.kept.map((k) => k.why), ['5범주 표식', '5범주 경로', '5범주 경로'])
    assert.equal(r.deferred.length, 3)
    assert.match(r.deferred[0], /목록 정렬 흔들림/); assert.match(r.deferred[1], /표시 자리수/); assert.match(r.deferred[2], /산문에 session/)
  })
  it('autonomy.noDeferPaths 로 프로젝트 경로(contracts 기능 폴더)를 더하면 그 지적도 유지 · 잘못된 정규식은 무시', () => {
    const r = applyReviewTail(md(), { round: 3, date: 'd', noDeferPaths: ['src/features/(auth|contracts|vault|admin)/', '('] })
    assert.deepEqual(r.kept.map((k) => k.why), ['5범주 표식', '5범주 경로', '5범주 경로', '5범주 경로'])
    assert.equal(r.deferred.length, 2)
  })
  it('[guard]·[no-defer] 동의어 · 블록 모드에도 같은 규칙 · 경로 토큰 추출', () => {
    const block = ['### Review Findings — Codex 교차리뷰 (3차)', '- [ ] [Review][Patch][medium] [guard] 표식 [src/a.ts:1] — 상세', '- [ ] [Review][Patch][medium] 설정 값 [wrangler.jsonc:3] — 상세', '- [ ] [Review][Patch][medium] 그냥 [src/b.ts:2] — 상세'].join('\n')
    const r = applyReviewTailBlock(block, { round: 3, date: 'd' })
    assert.deepEqual(r.kept.map((k) => k.why), ['5범주 표식', '5범주 경로'])
    assert.equal(r.deferred.length, 1)
    assert.deepEqual(pathTokens('x [src/lib/roles.ts:8] y ' + String.fromCharCode(96) + 'supabase/functions/outbox-dispatch/index.ts' + String.fromCharCode(96)), ['src/lib/roles.ts', 'supabase/functions/outbox-dispatch/index.ts'])
  })
})

describe('pathTokens / 경로 보호 — Codex 회수(H1 .env · M2 확장자 화이트리스트 · M3 유니코드 따옴표)', () => {
  it('.env·점파일 · 확장자 무관 경로(run.sh · x.py · index.cjs) · 유니코드 따옴표 안 경로 · :줄 제거 · 백슬래시', () => {
    assert.deepEqual(pathTokens('a [.env:1] b [backup/run.sh:3] c “supabase/functions/x.ts” d session/index.cjs e ledger.tsv f supabase\\migrations\\x.sql:9 g ./src/a.ts.'),
      ['.env', 'backup/run.sh', 'supabase/functions/x.ts', 'session/index.cjs', 'ledger.tsv', 'supabase\\migrations\\x.sql', './src/a.ts'])
    const md = ['# s', '## Tasks', '## Review Findings — 3차',
      '- [ ] [Review][Patch][medium] 값이 비어 있다 [.env:1] — 상세',
      '- [ ] [Review][Patch][medium] 스크립트 순서 [backup/run.sh:3] — 상세',
      '- [ ] [Review][Patch][medium] 따옴표 “supabase/functions/x.ts” 안 — 상세',
      '- [ ] [Review][Patch][medium] 원장 파일 [ledger.tsv:2] — 상세',
      '- [ ] [Review][Patch][medium] 산문: e.g. and/or 읽기/쓰기 v1.2 [src/features/tickets/a.tsx:1] — 상세', ''].join('\n')
    const r = applyReviewTail(md, { round: 3, date: 'd', noDeferPaths: ['\\.tsv$'] })
    assert.deepEqual(r.kept.map((k) => k.why), ['5범주 경로', '5범주 경로', '5범주 경로', '5범주 경로'])
    assert.equal(r.deferred.length, 1); assert.match(r.deferred[0], /산문/)
  })
})

describe('pathTokens — Codex 2차 회수(M1 선형 스캔 · M2 산문 멤버식 제외)', () => {
  it('산문 멤버식(notifications.length · session.duration · session.id)은 경로가 아니다 · 위치 표기 안·점파일·알려진 확장자는 경로다', () => {
    assert.deepEqual(pathTokens('notifications.length 와 session.duration 과 session.id 를 본다 [src/ui/Counter.tsx:4]'), ['src/ui/Counter.tsx'])
    assert.deepEqual(pathTokens('표기 안 [session.id:3] 과 백틱 ' + String.fromCharCode(96) + 'roles.txt' + String.fromCharCode(96) + ' 과 bare ledger.tsv 와 .env.local'), ['session.id', 'roles.txt', 'ledger.tsv', '.env.local'])
    const md = ['# s', '## Tasks', '## Review Findings — 3차',
      '- [ ] [Review][Patch][medium] notifications.length 가 0 이면 문구가 빈다 [src/ui/Counter.tsx:4] — session.duration 표시도 같다', ''].join('\n')
    const r = applyReviewTail(md, { round: 3, date: 'd' })
    assert.equal(r.deferred.length, 1); assert.equal(r.kept.length, 0)
  })
  it('구분자 없는 4만 자 입력도 선형 시간(100ms 미만)에 끝나고 토큰 0', () => {
    const t0 = Date.now(); const r = pathTokens('a'.repeat(40000)); const ms = Date.now() - t0
    assert.deepEqual(r, []); assert.ok(ms < 100, 'took ' + ms + 'ms')
  })
})

// ── 2026-12-01 바로원 16-1 · 16-2 · 16-3 실사고 — 자기 파일 · 소유 미상 high 지적이 「다른 스토리 소관」으로 닫혔다 ──────────────
describe('[자기 몫 되찾기] reclaimForeignMarks — 자기 File List 경로의 표식은 떼고 열린 Patch 로 남긴다', () => {
  const OWN_KEY = '16-2-원장-열쇠-사본과-복구-연습'
  const OWN_MD = ['# Story 16.2', '', 'Status: review', '', '### File List', '', '- `tools/ledger-backup.py` (신규)', '- `docs/58-collector-pc-setup.md`', '', '## Dev Notes', ''].join('\n')
  const isOwn = ownPathTest(OWN_MD, { keys: [OWN_KEY], files: ['_bmad-output/implementation-artifacts/' + OWN_KEY + '.md'] })
  // docs/58 은 다른 활성 스토리 File List 에도 있다(실사고 16-1 과 같은 꼴)
  const ownerOf = (p) => ({ 'docs/58-collector-pc-setup.md': '16-1-x', 'console/server.py': '14-1-y', 'console/app.js': '14-2-z' })[p] ?? ''
  const opts = { isOwn, ownerOf }
  const reclaim = (line) => reclaimForeignMarks(line, opts)
  const through = (line) => { const r = reclaim(line); return { ...r, route: routeForeignFindings(r.text, { date: '2026-12-01', ownerOf }) } }

  it('실사고 재현: 자기 File List 파일(소유 미상) high 5범주 → 닫히지 않고 열린 high Patch 로 세어진다', () => {
    const r = through('- [ ] [Review][Patch][high] [다른 스토리 소관: tools/ledger-backup.py] [5범주] 새 원장 기록이 없어져도 열쇠 묶음을 지운다 [tools/ledger-backup.py:280] — 상세')
    assert.equal(r.route.closed.length, 0)
    assert.equal(countOpenFindings(r.route.text, 'Patch'), 1)
    assert.equal(openFindings(r.route.text, 'Patch'), 1)
    assert.match(r.route.text, /^- \[ \] \[Review\]\[Patch\]\[high\] \[5범주\] 새 원장 기록이/)
    assert.match(r.route.text, /이 스토리 파일: tools\/ledger-backup\.py/)
    assert.deepEqual(r.reclaimed.map((x) => [x.why, x.paths]), [['own', ['tools/ledger-backup.py']]])
    const t = applyReviewTail('## Review Findings — 4차\n' + r.route.text, { round: 4, date: 'd' })
    assert.equal(t.deferred.length, 0, '꼬리 정책도 high 를 넘기지 않는다')
  })
  it('자기 File List 이면서 다른 활성 스토리도 가진 파일 → 이 스토리 몫(medium 도) · 줄 번호 · 백틱 · 여러 경로 · 자기 스토리 파일도 같다', () => {
    for (const mark of ['docs/58-collector-pc-setup.md', './docs/58-collector-pc-setup.md:133', '`tools/ledger-backup.py`', 'console/server.py · tools/ledger-backup.py', 'tools\\ledger-backup.py:10-20(정리 가지)',
      'tools/ledger-backup.py 정리 단계', '_bmad-output/implementation-artifacts/' + OWN_KEY + '.md', 'tests/test_16_2_ledger_backup.py']) {
      const r = through('- [ ] [Review][Patch][medium] [다른 스토리 소관: ' + mark + '] 제목 — 상세')
      assert.equal(r.route.closed.length, 0, mark)
      assert.equal(countOpenFindings(r.route.text, 'Patch'), 1, mark)
    }
  })
  it('경계: 표식이 심각도 앞 · 굵게 · 줄 끝 · Decision · CRLF 여도 심각도와 형식이 살아남는다', () => {
    const src = ['## Review Findings — 4차',
      '- [ ] [Review][Patch][다른 스토리 소관: tools/ledger-backup.py][high] 앞',
      '- [ ] **[Review][Patch]** [다른 스토리 소관: tools/ledger-backup.py] [high] 굵게',
      '- [ ] [Review][Decision] 끝 [다른 스토리 소관: tools/ledger-backup.py]', ''].join('\r\n')
    const r = through(src)
    assert.equal(r.reclaimed.length, 3)
    assert.equal(countOpenFindings(r.route.text, 'Patch'), 2)
    assert.equal(countOpenFindings(r.route.text, 'Decision'), 1)
    assert.deepEqual(applyReviewTail(r.route.text, { round: 4, date: 'd' }).kept.map((k) => k.why), ['high', 'high'])
    assert.equal(r.route.text.split('\r\n').length, src.split('\r\n').length)
  })
  it('소유 미상(스토리 키 · 자리표시 · 소유자 없는 파일 · 안 닫힌 표식) high/5범주 → 열린 채 남고 세어진다', () => {
    for (const mark of ['[다른 스토리 소관: 16-5]', '[다른 스토리 소관: <스토리 키>]', '[다른 스토리 소관: tests/_env.py]', '[다른 스토리 소관: console/server.py · tests/_env.py]', '[다른 스토리 소관: tests/_env.py 닫지 않음']) {
      for (const line of ['- [ ] [Review][Patch][high] ' + mark + ' 제목', '- [ ] [Review][Patch][medium] ' + mark + ' [5범주] 제목', '- [ ] [Review][Patch][medium] ' + mark + ' 개인정보가 보인다']) {
        const r = through(line)
        assert.equal(r.route.closed.length, 0, line)
        assert.equal(countOpenFindings(r.route.text, 'Patch'), 1, line)
        assert.equal(r.reclaimed[0].why, 'unowned', line)
      }
    }
    // 이어지는 줄에만 5범주 어휘가 있어도 지적 전문으로 판정한다
    const two = through('- [ ] [Review][Patch][medium] [다른 스토리 소관: 16-5] 저장이 늦다\n  그 결과 백업이 유실된다')
    assert.equal(countOpenFindings(two.route.text, 'Patch'), 1)
    // 민감 경로(5범주 경로)는 문구와 무관하게 열린 채 · 프로젝트가 더한 경로도 같다
    assert.equal(reclaim('- [ ] [Review][Patch][medium] [다른 스토리 소관: supabase/migrations/1.sql] 순서').reclaimed.length, 1)
    assert.equal(reclaimForeignMarks('- [ ] [Review][Patch][medium] [다른 스토리 소관: src/ledger.py] 순서', { ...opts, noDeferPaths: ['^src/ledger'] }).reclaimed.length, 1)
  })
  it('진짜 다른 스토리 파일이면 종전대로 이관 · 소유 미상이라도 high/5범주가 아니면 종전대로 이관', () => {
    const high = through('- [ ] [Review][Patch][high] [다른 스토리 소관: console/server.py] [5범주] 이웃 결함 [console/server.py:3] — 상세')
    assert.equal(high.reclaimed.length, 0)
    assert.deepEqual(high.route.closed.map((c) => [c.path, c.owner, c.guarded]), [['console/server.py', '14-1-y', true]])
    const two = through('- [ ] [Review][Patch][high] [다른 스토리 소관: console/server.py:620(가지) · console/app.js] 이웃 결함')
    assert.deepEqual(two.route.closed.map((c) => c.owner), ['14-1-y, 14-2-z'])
    const low = through('- [ ] [Review][Patch][low] [다른 스토리 소관: tests/_env.py] 이름')
    assert.deepEqual(low.route.closed.map((c) => c.owner), ['소유 미상'])
  })
  it('닫힌 줄 · 펜스 안 · Review 표식 없는 할 일 줄 · 표식 없는 줄은 건드리지 않는다 · 두 번 돌려도 같다', () => {
    const src = ['- [x] ~~[Review][Patch][high] [다른 스토리 소관: tools/ledger-backup.py] 닫힘~~ — ⏭️ x', '```', '- [ ] [Review][Patch][high] [다른 스토리 소관: tools/ledger-backup.py] 펜스', '```', '- [ ] T1 [다른 스토리 소관: tools/ledger-backup.py] 문구', '- [ ] [Review][Patch][high] 표식 없음'].join('\n')
    assert.deepEqual(reclaim(src), { text: src, reclaimed: [] })
    const once = reclaim('- [ ] [Review][Patch][high] [다른 스토리 소관: 16-5] 제목').text
    assert.deepEqual(reclaim(once), { text: once, reclaimed: [] })
  })
  it('ownerOf · isOwn 이 던지면 소유 미상으로 본다(닫지 않는 쪽)', () => {
    const boom = () => { throw new Error('x') }
    assert.equal(reclaimForeignMarks('- [ ] [Review][Patch][high] [다른 스토리 소관: src/a.ts] 제목', { isOwn: boom, ownerOf: boom }).reclaimed[0].why, 'unowned')
  })

  it('Codex 길: finding 의 표식을 렌더 전에 떼어 high · 상태 · 인박스 결정에 세어진다(제목 · 본문 인용 모두)', () => {
    const f = (o) => ({ lens: 'blind', severity: 'high', kind: 'patch', title: 't', file: 'tools/ledger-backup.py', line: 1, detail: 'd', evidence: '', preExisting: false, ...o })
    const findings = [
      f({ title: '[다른 스토리 소관: tools/ledger-backup.py] [5범주] 자기 결함' }),
      f({ title: '이관 표식에 키를 넣으면 닫힌다', detail: '지침대로 `[다른 스토리 소관: <스토리 키>]` 를 넣으면 소유 미상이 된다' }),
      f({ kind: 'decision', title: '[다른 스토리 소관: tools/ledger-backup.py] 자기 결정' }),
      f({ title: '[다른 스토리 소관: console/server.py] 이웃 결함' }),
      f({ severity: 'low', title: '[다른 스토리 소관: tests/_env.py] 이름' }),
    ]
    const r = reclaimForeignFindings(findings, opts)
    assert.deepEqual(r.reclaimed.map((x) => x.why), ['own', 'unowned', 'own'])
    assert.equal(findings[0].title, '[다른 스토리 소관: tools/ledger-backup.py] [5범주] 자기 결함', '입력은 바꾸지 않는다')
    const out = renderReviewFindings({ date: 'd', result: { findings: r.findings } })
    assert.deepEqual([out.counts.patch, out.counts.high, out.counts.decision, out.newStatus], [2, 2, 1, 'in-progress'])
    assert.equal(out.decisions.length, 1)
    const routed = routeForeignFindings(out.block, { date: 'd', ownerOf })
    assert.deepEqual(routed.closed.map((c) => c.owner), ['14-1-y', '소유 미상'])
    assert.equal(countOpenFindings(routed.text, 'Patch'), 2)
    assert.equal(countOpenFindings(routed.text, 'Decision'), 1)
    assert.match(routed.text, /^- \[ \] \[Review\]\[Patch\]\[high\] \[5범주\] 자기 결함/m)
  })
  it('ownPathTest · markPaths — File List 가 없어도 자기 스토리 파일은 자기 몫 · 이웃은 아니다 · 빈 문구', () => {
    const none = ownPathTest('# s\n', { keys: ['2-1-a'], files: ['_bmad-output/implementation-artifacts/2-1-a.md'] })
    assert.equal(none('_bmad-output/implementation-artifacts/2-1-a.md'), true)
    assert.equal(none('src/a.ts'), false)
    assert.equal(none('_bmad-output/implementation-artifacts/2-11-b.md'), false)
    assert.deepEqual(markPaths(''), [])
    assert.deepEqual(markPaths('a/b.ts:3, `c/d.ts`').map((x) => x[0]), ['a/b.ts', 'c/d.ts'])
  })
  it('지시문: 이 스토리 File List 파일은 차이 밖이라도 이 스토리 몫이라고 알린다(Claude · Codex 공용)', () => {
    for (const codex of [false, true]) assert.match(foreignScopeBrief([], { codex }), /이 스토리 File List 에 있는 파일은 [^.]*차이 밖이라도 이 스토리 몫/)
  })
})

// 👤 2026-12-01 「같이 막기」 — 「전부터 있던 문제」로 분류해 바로 닫은 5범주 지적(바로원 16-1 「마지막 파일이 잘린 보관함 사본」)
describe('promoteGuardedDefers — 기존 문제로 닫힌 5범주 지적을 열린 Patch 로 되돌린다(Claude 길)', () => {
  it('실사고 재현: [5범주] Defer 가 열린 high Patch 로 세어진다 · 원장 파서도 같다 · 꼬리 정책이 넘기지 않는다', () => {
    const r = promoteGuardedDefers('### Review Findings — 3차\n- [x] [Review][Defer] [5범주] 잘린 보관함 사본도 대조를 통과한다 [docs/58.md:276] — ⏭️ deferred, pre-existing — 상세')
    assert.equal(r.promoted.length, 1)
    assert.equal(countOpenFindings(r.text, 'Patch'), 1)
    assert.equal(openFindings(r.text, 'Patch'), 1)
    assert.match(r.text, /^- \[ \] \[Review\]\[Patch\]\[high\] \[5범주\] 잘린 보관함 사본도 대조를 통과한다 \[docs\/58\.md:276\]/m)
    assert.match(r.text, /엔진 승격/)
    assert.doesNotMatch(r.text, /⏭️/, '열린 줄에 닫힘 기호를 남기지 않는다')
    assert.equal(applyReviewTail(r.text, { round: 3, date: 'd' }).deferred.length, 0)
  })
  it('경계: 줄 끝 표식 · 굵게 · 심각도 표기 · Optional · 이어지는 줄의 표식 · CRLF', () => {
    const src = ['- [x] [Review][Defer] 줄 끝 — ⏭️ deferred, pre-existing [5범주]', '- [x] **[Review][Defer]** [guard] 굵게 — ⏭️ deferred, pre-existing',
      '- [x] [Review][Defer][medium] [5범주] 심각도', '- [x] [Review][Optional] [5범주] 취향으로 냄 — ⏭️ optional(x)', '- [x] [Review][Defer] 두 줄 — ⏭️ deferred', '  범주 [5범주]', ''].join('\r\n')
    const r = promoteGuardedDefers(src)
    assert.equal(r.promoted.length, 5)
    assert.equal(countOpenFindings(r.text, 'Patch'), 5)
    assert.match(r.text, /\[Review\]\[Patch\]\[high\] \[5범주\] 심각도/)
    assert.equal(r.text.split('\r\n').length, src.split('\r\n').length)
  })
  it('표식 없는 기존 문제 · 낱말만 있는 것 · 설명 속 언급(괄호 · 백틱 · 조사) · 닫힌 Patch · 펜스는 건드리지 않는다', () => {
    const src = ['- [x] [Review][Defer] 정렬 [a.ts:1] — ⏭️ deferred, pre-existing', '- [x] [Review][Defer] 배포 문구 오타 — ⏭️ deferred, pre-existing',
      '- [x] [Review][Defer] 표식 파일 — ⏭️ deferred, pre-existing(14-1 1차에 high [5범주]로 기록됨)', '- [x] [Review][Defer] `[5범주]` 문구 — ⏭️ x', '- [x] [Review][Defer] 앞 차수가 [5범주]로 냈다 — ⏭️ x',
      '- [x] ~~[Review][Patch][high] [5범주] 닫힘~~ — ✅ 해소', '```', '- [x] [Review][Defer] [5범주] 펜스', '```'].join('\n')
    assert.deepEqual(promoteGuardedDefers(src), { text: src, promoted: [] })
  })
  it('앞 라운드에 이미 있던 줄은 다시 열지 않는다 · 새로 생긴 줄만 연다 · 두 번 돌려도 같다', () => {
    const old = '- [x] [Review][Defer] [5범주] 지난 것 — ⏭️ deferred, pre-existing'
    const r = promoteGuardedDefers(old + '\n- [x] [Review][Defer] [5범주] 새 것 — ⏭️ deferred', { before: old + '\n' })
    assert.equal(r.promoted.length, 1)
    assert.ok(r.text.startsWith(old + '\n'))
    assert.deepEqual(promoteGuardedDefers(r.text, { before: old }), { text: r.text, promoted: [] })
  })
  it('다른 스토리 소관 표식이 있으면 되돌린 뒤 종전 규칙을 탄다 — 남의 파일은 소유 스토리로 이관 · 자기 파일은 열린 채', () => {
    const p = promoteGuardedDefers(['a.py', 'b.py'].map((f) => '- [x] [Review][Defer] [다른 스토리 소관: ' + f + '] [5범주] 제목 — ⏭️ deferred, pre-existing').join('\n'))
    const ownerOf = (x) => (x === 'b.py' ? '9-9-other' : '')
    const r = reclaimForeignMarks(p.text, { isOwn: (x) => x === 'a.py', ownerOf })
    const route = routeForeignFindings(r.text, { date: 'd', ownerOf })
    assert.deepEqual(route.closed.map((c) => [c.owner, c.guarded]), [['9-9-other', true]])
    assert.equal(countOpenFindings(route.text, 'Patch'), 1)
  })
})
