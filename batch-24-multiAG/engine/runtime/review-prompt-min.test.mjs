// (2026-12-23 O3 최소 판) 리뷰어 지시문만 바꾼다 — 2차 이상 재검수 중심(직전 지적 해소·회귀·AC 위반) · 시험 전용 적정성 지적은 확실할 때만 medium ·
// 제품·DB·Edge Function 의 5범주 결함은 몇 차든 high. 엔진의 심각도 변경·diff 범위·헤딩은 건드리지 않는다(이 시험은 지시문 문구만 본다).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { RECHECK_RULE, TEST_FINDING_RULE } from './review-scope.mjs'
import { codexReviewPrompt } from './providers/codex.mjs'

const here = dirname(fileURLToPath(import.meta.url))

describe('[리뷰 최소 판] 리뷰어 지시문', () => {
  it('재검수 규율 = 직전 지적 해소·회귀·AC 위반 중심 · 확실하지 않으면 낮추지 않음 · 5범주는 몇 차든 high', () => {
    assert.match(RECHECK_RULE, /직전 라운드 지적이 실제로 해소/)
    assert.match(RECHECK_RULE, /회귀/)
    assert.match(RECHECK_RULE, /AC/)
    assert.match(RECHECK_RULE, /확실할 때만/)
    assert.match(RECHECK_RULE, /확실하지 않으면 Patch/)
    assert.match(RECHECK_RULE, /Edge Function[^。]*몇 차든 high/)
  })
  it('시험 전용 적정성 지적 = 확실할 때만 medium · 확실하지 않으면 원래 심각도 · 시험 자체의 실제 피해는 high', () => {
    assert.match(TEST_FINDING_RULE, /확실할 때만 medium/)
    assert.match(TEST_FINDING_RULE, /확실하지 않[^.]*원래 심각도/)
    assert.match(TEST_FINDING_RULE, /시험 파일이라도 high/)
    assert.match(TEST_FINDING_RULE, /몇 차든 high/)
  })
  it('(O3 확정 · sol ⑥) AC 위반·5범주 결함은 시험 전용 파일이라도 낮추지 않는다', () => {
    assert.match(TEST_FINDING_RULE, /AC 항목을 직접 어기[^.]*시험 전용[^.]*낮추지 않는다/)
    assert.match(TEST_FINDING_RULE, /5범주[^.]*시험 전용[^.]*낮추지 않는다/)
    assert.match(TEST_FINDING_RULE, /acVerdicts=fail/)
  })
  it('Codex 지시문에 두 규칙이 모두 들어간다', () => {
    const p = codexReviewPrompt({ story: '2-1-a', storyFile: 's.md', diffFile: 'd.diff', changedFiles: ['src/a.ts'] })
    assert.ok(p.includes(RECHECK_RULE), 'Codex 지시문에 재검수 규율이 없다')
    assert.ok(p.includes(TEST_FINDING_RULE), 'Codex 지시문에 시험 전용 지적 규칙이 없다')
  })
  it('Claude 리뷰 정책 문단(REVIEW_POLICY)도 같은 규칙을 쓴다 — 2차 이상 RECHECK_RULE · 매 라운드 TEST_FINDING_RULE', () => {
    const src = readFileSync(join(here, 'auto-story-pipeline.mjs'), 'utf8')
    const body = src.slice(src.indexOf('const REVIEW_POLICY'), src.indexOf('const prompts = {'))
    assert.match(body, /n >= 2 \? ` \$\{RECHECK_RULE\}`/)
    assert.match(body, /\$\{TEST_FINDING_RULE\}/)
  })
})
