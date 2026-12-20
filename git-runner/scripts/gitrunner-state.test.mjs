// 깃러너 E1 단계 기록·고아 판정·재투입·반영 증거 시험 — node --test git-runner/scripts/gitrunner-state.test.mjs
// 🔴 거짓 복구가 거짓 멈춤보다 위험하다: 애매하면 격리·held 쪽이어야 한다. 네트워크 0 · 임시 폴더만.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { classifyRunning, evidence, hadSideEffect, judgeEvidence, sideEffectGate, readLedger, recover, RELEASE_LOG, retryHeld, retryRefusal, sha256, writePhase, writeSideEffect } from './gitrunner-state.mjs'

const C40 = 'a'.repeat(40)
function mkG() {
  const G = mkdtempSync(join(tmpdir(), 'gr-e1-'))
  for (const d of ['queue', 'running', 'done', 'held']) mkdirSync(join(G, d))
  return G
}
const REQ = (id, extra = {}) => ({ id, requester: 't', branch: 'auto/x', commit: C40, summary: 's', checks: 'c', rollback: 'r', ...extra })
function putRunning(G, id, { mode = 'real', phase = 'claimed', req = REQ(id), sideEffect = false, result = false } = {}) {
  const q = join(G, 'queue', `${id}.json`)
  writeFileSync(q, JSON.stringify(req))
  if (mode) {
    writePhase(G, id, mode, 'claimed', q)
    const order = ['claimed', 'fetched', 'merged', 'checked', 'pushing', 'db', 'ef', 'web', 'verify', 'recorded']
    for (const p of order.slice(1, order.indexOf(phase) + 1)) writePhase(G, id, mode, p)
  }
  writeFileSync(join(G, 'running', `${id}.json`), readFileSync(q)) // 이동 흉내(내용 그대로)
  if (mode !== 'pre') unlinkSync(q) // 실제·연습은 mv · 미리 검사는 cp
  if (sideEffect) writeSideEffect(G, id, 'main 푸시 시도')
  if (result) writeFileSync(join(G, 'running', `${id}.json.result.json`), JSON.stringify({ ...req, result: { status: 'done' } }))
}
const files = (G, d) => (existsSync(join(G, d)) ? readdirSync(join(G, d)).sort() : [])
const status = (G) => (existsSync(join(G, 'STATUS.log')) ? readFileSync(join(G, 'STATUS.log'), 'utf8') : '')

test('단계 기록 — claimed 에 지문을 박고 이후 단계는 같은 모드여야', () => {
  const G = mkG(); const q = join(G, 'queue', 'r1.json'); writeFileSync(q, JSON.stringify(REQ('r1')))
  const a = writePhase(G, 'r1', 'real', 'claimed', q)
  assert.equal(a.reqHash, sha256(readFileSync(q)))
  writePhase(G, 'r1', 'real', 'fetched')
  assert.throws(() => writePhase(G, 'r1', 'pre', 'merged'), /불일치/)
  assert.throws(() => writePhase(G, 'r1', 'real', 'nope'), /단계 이상/)
  assert.throws(() => writePhase(G, 'r1', 'bogus', 'merged'), /모드 이상/)
  assert.throws(() => writePhase(G, 'zz', 'real', 'merged'), /앞 단계/)
  const rec = JSON.parse(readFileSync(join(G, 'running', 'r1.phase.json'), 'utf8'))
  assert.deepEqual(rec.history.map((h) => h.phase), ['claimed', 'fetched'])
})

test('부작용 표식 — 단조(두 번째는 그대로)', () => {
  const G = mkG()
  assert.equal(writeSideEffect(G, 'r1', 'main 푸시 시도'), true)
  assert.equal(writeSideEffect(G, 'r1', '다른 것'), false)
  assert.match(readFileSync(join(G, 'running', 'r1.side-effect'), 'utf8'), /main 푸시 시도/)
})

test('고아 판정 표 — 실행 모드 3종 × 중단 지점', () => {
  const none = () => false
  const ph = (id, mode, phase, reqHash = 'h') => ({ id, mode, phase, reqHash })
  const cases = [
    // [설명, 항목, 기대]
    ['real claimed', { req: true, reqHash: 'h', phase: ph('a', 'real', 'claimed') }, 'queue'],
    ['real fetched', { req: true, reqHash: 'h', phase: ph('a', 'real', 'fetched') }, 'queue'],
    ['real checked', { req: true, reqHash: 'h', phase: ph('a', 'real', 'checked') }, 'queue'],
    ['real pushing 직후(표식)', { req: true, reqHash: 'h', phase: ph('a', 'real', 'pushing'), sideEffect: { what: 'main 푸시 시도' } }, 'held'],
    ['real 재합치기로 단계 역행(merged) + 표식', { req: true, reqHash: 'h', phase: ph('a', 'real', 'merged'), sideEffect: { what: 'main 푸시 시도' } }, 'held'],
    ['real db 일부', { req: true, reqHash: 'h', phase: ph('a', 'real', 'db'), sideEffect: { what: 'x' } }, 'held'],
    ['real web 직후', { req: true, reqHash: 'h', phase: ph('a', 'real', 'verify'), sideEffect: { what: 'x' } }, 'held'],
    ['real recorded 직전', { req: true, reqHash: 'h', phase: ph('a', 'real', 'recorded'), sideEffect: { what: 'x' } }, 'held'],
    ['real pushing 인데 표식 없음(단계만으로도 held)', { req: true, reqHash: 'h', phase: ph('a', 'real', 'db') }, 'held'],
    ['pre checked', { req: true, reqHash: 'h', phase: ph('a', 'pre', 'checked') }, 'quarantine'],
    ['pre claimed', { req: true, reqHash: 'h', phase: ph('a', 'pre', 'claimed') }, 'quarantine'],
    ['dry merged', { req: true, reqHash: 'h', phase: ph('a', 'dry', 'merged') }, 'quarantine'],
    ['결과 파일 남음', { req: true, reqHash: 'h', phase: ph('a', 'real', 'claimed'), result: true }, 'quarantine'],
    ['단계 기록 없음(출처 불명)', { req: true, reqHash: 'h' }, 'quarantine'],
    ['지문 다름', { req: true, reqHash: 'h2', phase: ph('a', 'real', 'claimed') }, 'quarantine'],
    ['단계 기록만(요청서 없음)', { phase: ph('a', 'real', 'claimed') }, 'quarantine'],
    ['표식만(요청서 없음)', { sideEffect: { what: 'x' } }, 'quarantine'],
  ]
  for (const [why, e, want] of cases) assert.equal(classifyRunning({ a: e }, none)[0].action, want, why)
  // 같은 id 가 queue/done/held 에 있으면 덮어쓰지 않는다
  assert.equal(classifyRunning({ a: { req: true, reqHash: 'h', phase: ph('a', 'real', 'claimed') } }, () => true)[0].action, 'quarantine')
  assert.equal(classifyRunning({ a: { req: true, reqHash: 'h', phase: ph('a', 'real', 'db'), sideEffect: { what: 'x' } } }, () => true)[0].action, 'quarantine')
})

test('고아 복구 실행 — real 부작용 전만 queue · 나머지 격리/held(원격 증거 칸)', () => {
  const G = mkG()
  putRunning(G, 'ok1', { phase: 'checked' })
  putRunning(G, 'pre1', { mode: 'pre', phase: 'checked' })
  putRunning(G, 'dry1', { mode: 'dry', phase: 'merged' })
  putRunning(G, 'se1', { phase: 'db', sideEffect: true })
  putRunning(G, 'res1', { phase: 'recorded', result: true })
  writeFileSync(join(G, 'running', 'orph.json'), JSON.stringify(REQ('orph')))
  const d = Object.fromEntries(recover(G, null).map((x) => [x.id, x.action]))
  assert.deepEqual(d, { ok1: 'queue', pre1: 'quarantine', dry1: 'quarantine', se1: 'held', res1: 'quarantine', orph: 'quarantine' })
  assert.deepEqual(files(G, 'running'), [])
  assert.ok(files(G, 'queue').includes('ok1.json'))
  assert.deepEqual(files(G, 'held').filter((f) => f.startsWith('se1')), ['se1.json', 'se1.phase', 'se1.result.json', 'se1.side-effect'])
  const r = JSON.parse(readFileSync(join(G, 'held', 'se1.result.json'), 'utf8')).result
  assert.equal(r.code, 'E_ORPHAN'); assert.equal(r.remoteMain, '원격 확인 실패'); assert.equal(r.phase.phase, 'db')
  assert.match(status(G), /quarantine · 실제 배포가 아님\(mode=pre\)/)
  assert.match(status(G), /res1 · quarantine · 결과 기록 도중/)
  // 두 번째 회차는 할 일 없음(멱등)
  assert.deepEqual(recover(G, null), [])
})

test('고아 복구 — 같은 id 가 done 에 있으면 덮어쓰지 않고 격리', () => {
  const G = mkG(); putRunning(G, 'dup', { phase: 'claimed' }); writeFileSync(join(G, 'done', 'dup.json'), '{"old":1}')
  assert.equal(recover(G, null)[0].action, 'quarantine')
  assert.equal(readFileSync(join(G, 'done', 'dup.json'), 'utf8'), '{"old":1}')
  assert.equal(files(G, 'queue').length, 0)
})

test('고아 복구 — 이동 도중 종료 뒤 다음 회차가 같은 규칙으로 마무리(요청서 한 번만)', () => {
  const G = mkG(); putRunning(G, 'mv1', { phase: 'fetched' })
  assert.throws(() => recover(G, null, { after: (s) => { if (s === 'moved') throw new Error('죽음') } }))
  assert.deepEqual(files(G, 'queue'), ['mv1.json'])
  assert.deepEqual(files(G, 'running'), ['mv1.phase.json']) // 요청서는 이미 갔고 기록 파일만 남음
  const d = recover(G, null)
  assert.equal(d[0].action, 'quarantine') // 남은 기록 파일은 격리(요청서는 queue 에 하나뿐)
  assert.deepEqual(files(G, 'queue'), ['mv1.json']); assert.deepEqual(files(G, 'running'), [])
  // held 쪽: 결과 쓰기 뒤 이동 전 종료 → 다음 회차가 다시 held
  const G2 = mkG(); putRunning(G2, 'h1', { phase: 'web', sideEffect: true })
  assert.throws(() => recover(G2, null, { after: (s) => { if (s === 'result') throw new Error('죽음') } }))
  assert.equal(recover(G2, null)[0].action, 'held')
  assert.deepEqual(files(G2, 'running'), [])
})

// ── held 재투입
function putHeld(G, id, { req = REQ(id), code = 'E_FETCH', mode = 'real', phaseMode = 'real', phase = 'fetched', sideEffect = false, tamper = false } = {}) {
  const buf = JSON.stringify(req, null, 2)
  writeFileSync(join(G, 'held', `${id}.json`), buf)
  writeFileSync(join(G, 'held', `${id}.result.json`), JSON.stringify({ ...(tamper ? { ...req, summary: 'x' } : req), result: { status: 'held', code, mode, line: 'origin 가져오기 실패' } }))
  writeFileSync(join(G, 'held', `${id}.phase`), JSON.stringify({ id, mode: phaseMode, phase, reqHash: sha256(Buffer.from(buf)) }))
  if (sideEffect) writeFileSync(join(G, 'held', `${id}.side-effect`), '{}')
  writeFileSync(join(G, 'held', `${id}.retry`), '')
}

test('재투입 자격 — E_FETCH·real·지문·사본 일치·승인 칸 없음·원장 미소비만', () => {
  const G = mkG()
  putHeld(G, 'ok')
  putHeld(G, 'pre', { mode: 'pre', phaseMode: 'pre' })
  putHeld(G, 'dry', { phaseMode: 'dry' })
  putHeld(G, 'other', { code: 'E_PHASE' })
  putHeld(G, 'appr', { req: REQ('appr', { techChecked: '깃러너 창 12-19' }) })
  putHeld(G, 'appr2', { req: REQ('appr2', { humanRequested: true }) })
  putHeld(G, 'late', { phase: 'merged' })
  putHeld(G, 'se', { sideEffect: true })
  putHeld(G, 'tam', { tamper: true })
  const r = Object.fromEntries(retryHeld(G).map((x) => [x.id, x.retried ? 'retried' : x.why]))
  assert.equal(r.ok, 'retried')
  assert.match(r.pre, /real 아님/); assert.match(r.dry, /real 아님/); assert.match(r.other, /E_FETCH 아님/)
  assert.match(r.appr, /techChecked/); assert.match(r.appr2, /humanRequested/)
  assert.match(r.late, /가져오기 단계 뒤/); assert.match(r.se, /표식/); assert.match(r.tam, /사본/)
  assert.deepEqual(files(G, 'queue'), ['ok.json'])
  assert.equal(files(G, 'held').filter((f) => f.endsWith('.retry')).length, 0) // 판정 끝난 힌트는 지움
  assert.equal(readLedger(G).length, 1)
})

test('재투입 1회 — 같은 요청이 또 E_FETCH 로 멈추면 다시 안 넣는다', () => {
  const G = mkG(); putHeld(G, 'once')
  assert.equal(retryHeld(G)[0].retried, true)
  // 다시 처리돼 같은 내용으로 또 held(E_FETCH)
  const q = join(G, 'queue', 'once.json'); const buf = readFileSync(q); unlinkSync(q)
  writeFileSync(join(G, 'held', 'once.json'), buf)
  putHeld(G, 'once', { req: JSON.parse(buf) })
  const r = retryHeld(G)[0]
  assert.equal(r.retried, false); assert.match(r.why, /1회 한도/)
  assert.ok(existsSync(join(G, 'held', 'once.json')))
})

test('재투입 — 원장 기록 뒤 이동 전 종료 = 소비된 것으로 남아 두 번 안 넣음', () => {
  const G = mkG(); putHeld(G, 'crash')
  assert.throws(() => retryHeld(G, { after: (s) => { if (s === 'ledger') throw new Error('죽음') } }))
  assert.deepEqual(files(G, 'queue'), [])
  writeFileSync(join(G, 'held', 'crash.retry'), '')
  const r = retryHeld(G)[0]
  assert.equal(r.retried, false); assert.match(r.why, /1회 한도/)
})

test('재투입 — 원장에 깨진 줄이 있으면 전부 멈춤(닫힌 쪽)', () => {
  const G = mkG(); putHeld(G, 'x'); writeFileSync(join(G, 'retry-ledger.jsonl'), '{"id":"y","commit"')
  assert.match(retryHeld(G)[0].why, /깨진 줄/)
})

test('재투입 거절 이유 — 결과·요청서 없음', () => {
  assert.match(retryRefusal({ id: 'a' }), /요청서 없음/)
  assert.match(retryRefusal({ id: 'a', reqBuf: Buffer.from('{}'), req: {} }), /결과 파일/)
})

// ── 반영 증거
const H = '1'.repeat(40); const LH = '2'.repeat(40); const X = '3'.repeat(40)
test('반영 증거 — 기록 푸시 성공: 원격 = LH ∧ LH 부모 = H ∧ RELEASE-LOG 만', () => {
  const last = { main: H, logHead: LH, logPushed: 'yes', logParent: H, logFiles: RELEASE_LOG }
  assert.equal(judgeEvidence({ last, remote: LH }).verdict, 'match')
  assert.equal(judgeEvidence({ last, remote: H }).verdict, 'undetermined')
  assert.match(judgeEvidence({ last: { ...last, logParent: X }, remote: LH }).reason, /부모가 정확히 H 하나가 아님/)
  assert.match(judgeEvidence({ last: { ...last, logFiles: `${RELEASE_LOG},src/a.ts` }, remote: LH }).reason, /RELEASE-LOG 밖/)
  assert.equal(judgeEvidence({ last: { ...last, logHead: 'abc' }, remote: LH }).verdict, 'undetermined')
})
test('반영 증거 — 기록 푸시 실패: 원격 = H 일 때만', () => {
  const last = { main: H, logHead: LH, logPushed: 'no', logParent: H }
  assert.equal(judgeEvidence({ last, remote: H }).verdict, 'match')
  assert.equal(judgeEvidence({ last, remote: X }).verdict, 'undetermined')
})
test('반영 증거 — 진행 중·옛 기록·원격 실패·기록 없음', () => {
  assert.equal(judgeEvidence({ last: { main: H, logPushed: 'no' }, remote: H, open: 1 }).verdict, 'in-progress')
  assert.match(judgeEvidence({ last: { main: H.slice(0, 9), logPushed: 'no' }, remote: H }).reason, /옛 기록/)
  assert.match(judgeEvidence({ last: { main: H, logPushed: 'no' }, remote: null }).reason, /원격/)
  assert.equal(judgeEvidence({ last: null, remote: H }).verdict, 'unknown')
})

// ── sol E1 검토 반영
test('부작용 이력 — 표식을 쓰면 원장에도 남고, 그 id 의 held E_FETCH 는 재투입 안 함', () => {
  const G = mkG(); putRunning(G, 'se2', { phase: 'checked' }); writeSideEffect(G, 'se2', 'main 푸시 시도')
  assert.ok(hadSideEffect(G, 'se2')); assert.ok(!hadSideEffect(G, 'zz'))
  const G2 = mkG(); putHeld(G2, 'se2'); writeFileSync(join(G2, 'side-effect-ledger.jsonl'), JSON.stringify({ id: 'se2' }) + '\n')
  assert.match(retryHeld(G2)[0].why, /부작용.*이력/)
  writeFileSync(join(G2, 'side-effect-ledger.jsonl'), '{"id":"se'); putHeld(G2, 'other')
  assert.match(retryHeld(G2).find((x) => x.id === 'other').why, /이력/) // 깨진 원장 = 이력 있다고 봄
})

test('고아 복구 — 부작용 뒤 중단 + 대기열에 같은 id 사본 → 사본도 격리(다시 배포 안 함)', () => {
  const G = mkG(); putRunning(G, 'dq', { phase: 'web', sideEffect: true })
  writeFileSync(join(G, 'queue', 'dq.json'), JSON.stringify(REQ('dq')))
  const d = recover(G, null)
  assert.equal(d[0].action, 'quarantine'); assert.deepEqual(files(G, 'queue'), [])
  assert.ok(files(G, 'quarantine').some((f) => f.endsWith('dq.queue-copy.json')))
  assert.match(status(G), /대기열의 같은 id 사본도 격리/)
})

test('재투입 — 검사와 이동 사이에 요청서가 바뀌면 격리 · 이동 직후 종료 뒤 남은 결과는 다음 회차가 정리', () => {
  const G = mkG(); putHeld(G, 'sw')
  const r = retryHeld(G, { after: (s) => { if (s === 'ledger') writeFileSync(join(G, 'held', 'sw.json'), JSON.stringify(REQ('sw', { summary: '바뀜' }))) } })
  assert.equal(r[0].retried, false); assert.deepEqual(files(G, 'queue'), []); assert.ok(files(G, 'quarantine').some((f) => f.endsWith('sw.json')))
  const G2 = mkG(); putHeld(G2, 'mv')
  assert.throws(() => retryHeld(G2, { after: (s) => { if (s === 'moved') throw new Error('죽음') } }))
  // astra E1 #2: 지문 확인 전에는 대기열에 보이지 않는다(retrying/ 에 있음)
  assert.deepEqual(files(G2, 'queue'), []); assert.deepEqual(files(G2, 'retrying'), ['mv.json']); assert.ok(files(G2, 'held').includes('mv.result.json'))
  retryHeld(G2)
  assert.deepEqual(files(G2, 'queue'), ['mv.json']); assert.deepEqual(files(G2, 'retrying'), [])
  assert.deepEqual(files(G2, 'held'), []); assert.ok(files(G2, 'retried').some((f) => f.endsWith('result.json')))
})

// ── astra E1 검토 반영
test('재투입 — 확인 칸(retrying/)에 남은 것: 원장 지문 일치면 공개 · 바뀌었으면 격리 · 정리 뒤 공개 전 종료도 마무리', () => {
  const G = mkG(); putHeld(G, 'rt')
  assert.throws(() => retryHeld(G, { after: (s) => { if (s === 'moved') throw new Error('죽음') } }))
  writeFileSync(join(G, 'retrying', 'rt.json'), JSON.stringify(REQ('rt', { summary: '바꿔치기' }))) // 확인 칸에서 누가 바꿈
  const r = retryHeld(G)
  assert.equal(r[0].retried, false); assert.deepEqual(files(G, 'queue'), []); assert.ok(files(G, 'quarantine').some((f) => f.endsWith('rt.json')))
  assert.match(status(G), /rt · quarantine · 재투입 확인 칸/)
  const G2 = mkG(); putHeld(G2, 'cl')
  assert.throws(() => retryHeld(G2, { after: (s) => { if (s === 'cleaned') throw new Error('죽음') } }))
  assert.deepEqual(files(G2, 'queue'), []); assert.deepEqual(files(G2, 'held'), [])
  retryHeld(G2); assert.deepEqual(files(G2, 'queue'), ['cl.json'])
})

test('집기 전 부작용 이력 검사 — 이력 없음 통과 · 이력 있으면 멈춤 · 원장 시각을 sideEffectAck 로 적은 손 재시도만 통과 · 깨진 원장 = 집지 않음', () => {
  const G = mkG()
  assert.equal(sideEffectGate(G, 'g1', REQ('g1')), null)
  putRunning(G, 'g1', { phase: 'pushing', sideEffect: true })
  assert.equal(sideEffectGate(G, 'g2', REQ('g2')), null)
  const at = JSON.parse(readFileSync(join(G, 'side-effect-ledger.jsonl'), 'utf8').trim()).at
  const g = sideEffectGate(G, 'g1', REQ('g1')); assert.match(g.why, /부작용 이력/); assert.ok(g.why.includes(at)); assert.ok(!g.broken)
  assert.match(sideEffectGate(G, 'g1', REQ('g1', { sideEffectAck: '다른 값' })).why, /부작용 이력/)
  assert.equal(sideEffectGate(G, 'g1', REQ('g1', { sideEffectAck: at })), null)
  writeFileSync(join(G, 'side-effect-ledger.jsonl'), '{"id":"g', { flag: 'a' })
  assert.equal(sideEffectGate(G, 'g2', REQ('g2')).broken, true)
  // sideEffectAck 는 승인 칸 — 자동 재투입 대상이 아님
  const G2 = mkG(); putHeld(G2, 'ak', { req: REQ('ak', { sideEffectAck: at }) }); assert.match(retryHeld(G2)[0].why, /sideEffectAck/)
})

test('반영 증거 — STATUS 전체 마지막 성공 줄의 요청·H·LH·푸시 여부까지 결과와 대조', () => {
  const G = mkG()
  const put = (id, at, r) => writeFileSync(join(G, 'done', `${id}.result.json`), JSON.stringify({ id, result: { status: 'done', at, main: H, logHead: LH, logPushed: 'yes', logParent: H, logFiles: RELEASE_LOG, ...r } }))
  put('e1', '2026-12-20T01:00:00Z')
  const line = (id, push = 'yes') => `2026-12-20 10:00:00 · ${id} · done · main ${H} · 기록 ${LH}(푸시 ${push} · 부모 = H) · 배포 x · DB 0\n`
  writeFileSync(join(G, 'STATUS.log'), line('e1'))
  assert.match(evidence(G, null).reason, /원격/) // STATUS 는 맞음 → 다음 조건(원격 확인)으로
  writeFileSync(join(G, 'STATUS.log'), line('e1', 'no'))
  assert.match(evidence(G, null).reason, /STATUS/) // 푸시 여부 다름
  writeFileSync(join(G, 'STATUS.log'), line('e1') + line('e2'))
  assert.match(evidence(G, null).reason, /STATUS/) // 최신 결과(e2)가 깨져 옛 결과(e1)를 고름
})

test('반영 증거 — STATUS 줄 불일치·푸시 여부 없음·running 읽기 실패·부모 둘 = 판정 불가', () => {
  const last = { main: H, logHead: LH, logPushed: 'yes', logParent: H, logFiles: RELEASE_LOG }
  assert.match(judgeEvidence({ last, remote: LH, statusOk: false }).reason, /STATUS/)
  assert.match(judgeEvidence({ last: { ...last, logPushed: undefined }, remote: LH }).reason, /성공 여부 없음/)
  assert.match(judgeEvidence({ last, remote: LH, open: null }).reason, /읽기 실패/)
  assert.equal(judgeEvidence({ last: { ...last, logParent: `${H} ${X}` }, remote: LH }).verdict, 'undetermined')
})
