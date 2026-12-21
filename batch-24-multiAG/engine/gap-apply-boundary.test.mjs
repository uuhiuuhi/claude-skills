// 2026-12-21 gap-apply 「경계 뒤 새 배치 시작」 판정(started_after_mark) 재현 시험 — astra 6.3 진단(BarosOne 창).
// 실제 배치 머리줄은 run-night 이 batch.label 을 그대로 찍는 `==== <라벨> ====` 이다(「회수 22-7 …」「신규 12-8 …」「FABLE-1: …」).
// 종전 판정은 `==== AUTO-숫자|B숫자` 만 보아 다음 라운드가 이미 시작돼도 「늦음」을 못 알아채고 돌고 있는 러너를 멈출 수 있었다.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

const OPS = join(dirname(fileURLToPath(import.meta.url)), '..', 'ops')
const HAS_BASH = spawnSync('bash', ['-c', 'true']).status === 0
const lineOf = (file, re) => readFileSync(join(OPS, file), 'utf8').replace(/\r\n/g, '\n').split('\n').find((l) => re.test(l))
const MARK_LINE = lineOf('lib.sh', /^ROUND_DONE_MARK=/)
const FN_LINE = lineOf('gap-apply.sh', /^started_after_mark\(\)/)
const MARK = /^ROUND_DONE_MARK="([^"]+)"/.exec(MARK_LINE ?? '')?.[1]

function late(lines) {
  const dir = mkdtempSync(join(tmpdir(), 'gap-boundary-'))
  const slots = join(dir, 'slots.log')
  writeFileSync(slots, lines.join('\n') + '\n')
  const script = `${MARK_LINE}\nSLOTS='${slots.replace(/\\/g, '/')}'\n${FN_LINE}\nstarted_after_mark\n`
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}

describe('gap-apply started_after_mark — 경계 뒤 새 배치 머리줄', { skip: !HAS_BASH && 'bash 없음' }, () => {
  it('정의를 찾는다', () => { assert.ok(MARK && FN_LINE, '경계 표식·판정 함수 줄을 못 찾음') })
  for (const head of ['==== 회수 22-7 · 23-1 ====', '==== 신규 12-8 (병렬 3폭 시도) ====', '==== FABLE-1: 12-8 · 12-9 ====', '==== B1 ====', '==== AUTO-3 ===='])
    it(`경계 뒤 「${head}」 = 늦음`, () => { assert.equal(late(['==== 신규 1-1 ====', `완주 — ${MARK}`, '', head]), '1') })
  it('경계 뒤에 머리줄이 없으면 늦지 않음', () => { assert.equal(late(['==== 회수 1-1 ====', '작업 중', `완주 — ${MARK}`, '편성 중']), '0') })
  it('슬롯 끝 줄 「==== 야간 배치 종료 — …」는 새 배치가 아니다', () => { assert.equal(late([`완주 — ${MARK}`, '', '==== 야간 배치 종료 — OK 3 ====']), '0') })
  it('마지막 경계 기준 — 앞 경계 뒤 머리줄은 다음 경계가 지운다', () => { assert.equal(late([`완주 — ${MARK}`, '==== 회수 2-1 ====', `스토리 단위 STOP(2-1) — ${MARK}`]), '0') })
})
