// 2026-12-19 엔진 원장 결함 3건 회귀 시험 — Baroos deferred-work L11273·L11465 · BarosOne 원장 651 · BarosOne 러너일감 3회차 ④
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { countReviewRounds, epicSection } from './story-ledger.mjs'
import { appendForeignDeferred } from './runtime/story-writes.mjs'

describe('countReviewRounds — Tasks 절(리뷰 기록 위)에 넣은 Replan 표식', () => {
  const review = (d, n) => `### Review Findings — Codex 교차리뷰 (${d} · ${n}차 · codex exec · gpt-5.6-sol)\n- 지적\n`
  it('표식보다 이른 날짜의 리뷰는 표식 아래에 있어도 새 회차로 세지 않는다 (1-276 실사고)', () => {
    const md = `## Tasks\n### Replan 2026-12-17 (리뷰 3회 소진)\n- R8\n\n## Review\n${review('2026-12-16', 1)}${review('2026-12-16', 2)}${review('2026-12-16', 3)}`
    const r = countReviewRounds(md)
    assert.equal(r.reviewsSinceReplan, 0)
    assert.equal(r.codexReviewsSinceReplan, 0)
    assert.equal(r.reviewsTotal, 3) // 자율 한계 재료(총량)는 그대로
  })
  it('표식과 같은 날·뒤 날짜의 리뷰는 센다', () => {
    const md = `### Replan 2026-12-17\n${review('2026-12-16', 3)}${review('2026-12-17', 4)}${review('2026-12-18', 5)}`
    assert.equal(countReviewRounds(md).reviewsSinceReplan, 2)
  })
  it('가장 늦은 날짜의 표식이 기준이다 — 새 표식을 옛 표식 위에 넣어도 (역순 회수 라운드)', () => {
    const md = `### 회수 라운드 2026-12-15\n### 회수 라운드 2026-12-13\n${review('2026-12-14', 3)}${review('2026-12-15', 4)}`
    assert.equal(countReviewRounds(md).reviewsSinceReplan, 1)
  })
  it('날짜가 없으면 종전(줄 위치)대로', () => {
    const md = `### Replan\n### Review Findings — 1차\n### Review Findings — 2차\n`
    assert.equal(countReviewRounds(md).reviewsSinceReplan, 2)
  })
})

describe('appendForeignDeferred — 줄 머리에 해결 표시를 붙인 기존 이관 줄', () => {
  const item = { text: '지적 원문 A', owner: '1-2', path: 'src/a.ts' }
  it('「- ✅ …원문 — ⏭️ 다른 스토리 소관(」 줄이 있으면 다시 이관하지 않는다 (BarosOne 원장 651)', () => {
    const t = '# 원장\n\n- ✅ 2026-12-18 해결 · 지적 원문 A — ⏭️ 다른 스토리 소관(소유 = 1-2 · 출처 1-1 · 2026-12-17 · 대상 src/a.ts)\n'
    assert.equal(appendForeignDeferred(t, { storyKey: '1-1', date: '2026-12-19', items: [item] }), t)
  })
  it('처음 보는 지적은 종전대로 붙인다', () => {
    const out = appendForeignDeferred('# 원장\n', { storyKey: '1-1', date: '2026-12-19', items: [item] })
    assert.match(out, /- 지적 원문 A — ⏭️ 다른 스토리 소관\(소유 = 1-2/)
  })
})

describe('epicSection — epics.md 마지막 스토리 절', () => {
  it('뒤에 다음 제목이 없어도 절 본문을 돌려준다 (BarosOne 러너일감 3회차 ④)', () => {
    const epics = '## Epic 1\n\n### Story 1.1: 앞\n본문1\n\n### Story 1.2: 끝\n기다림 = 1.1 done(⏸ 같은 파일)\n'
    assert.match(epicSection(epics, '1-2-끝'), /기다림 = 1\.1 done/)
    assert.equal(epicSection(epics, '1-1-앞').trim(), '본문1')
  })
})
