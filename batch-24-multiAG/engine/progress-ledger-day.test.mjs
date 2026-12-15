// 진전 원장 날짜 칸 — 2026-12-15 Baroos 실사고 회귀 시험.
// 러너 프로세스가 자정을 넘겨 돌면 편성기는 오늘 칸에 planned 를, 러너는 시작일 칸에 progressed 를 써서
// 리뷰 대기(exit 8) 10건이 「편성 2회 · 진전 0」으로 한꺼번에 무진전 상한에 걸렸다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ledgerDayKey } from './runner-rules.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

test('편성 날짜가 있으면 시작일이 아니라 편성 날짜 칸에 기록한다(자정 넘긴 프로세스)', () => {
  assert.equal(ledgerDayKey({ date: '2026-12-15', mode: 'full' }, '2026-12-14'), '2026-12-15')
})

test('편성 날짜를 못 읽으면 종전대로 시작일', () => {
  assert.equal(ledgerDayKey(null, '2026-12-14'), '2026-12-14')
  assert.equal(ledgerDayKey({}, '2026-12-14'), '2026-12-14')
  assert.equal(ledgerDayKey({ date: '12/15' }, '2026-12-14'), '2026-12-14')
})

test('러너의 진전 원장·환불은 둘 다 편성 날짜 칸을 쓴다(시작일 칸 직접 참조 금지)', () => {
  const src = readFileSync(join(HERE, 'run-night.mjs'), 'utf8')
  assert.equal((src.match(/s\.days\[ledgerDayKey\(autoQueueMeta, START_DATE\)\]/g) ?? []).length, 2)
  assert.doesNotMatch(src, /s\.days\[START_DATE\]/)
})

test('편성기가 planned 를 쓰는 칸과 _편성.date 가 같은 값이다(짝 맞춤 전제)', () => {
  const src = readFileSync(join(HERE, 'plan-queue.mjs'), 'utf8')
  assert.match(src, /const day = \(state\.days\[today\] \?\?=/)
  assert.match(src, /_편성: \{ date: today,/)
})
