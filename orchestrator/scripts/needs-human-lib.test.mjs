// needs-human-lib 시험 — node --test orchestrator/scripts/needs-human-lib.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readNeedsHuman, snapshotNeedsHuman, STALE_MIN } from './needs-human-lib.mjs'

const T0 = '2026-12-20T02:00:00.000Z'
const at = (min) => new Date(Date.parse(T0) + min * 60000).toISOString()
const dir = mkdtempSync(join(tmpdir(), 'nh-test-'))
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
let n = 0
const put = (doc) => { const p = join(dir, `nh-${++n}.json`); writeFileSync(p, typeof doc === 'string' ? doc : JSON.stringify(doc, null, 2)); return p }
/** 같은 경로를 회차마다 덮어쓴다(감시자처럼) — 기준(prev)은 같은 파일이어야 비교된다. */
const slot = () => { const p = join(dir, `slot-${++n}.json`); return (doc) => { writeFileSync(p, JSON.stringify(doc, null, 2)); return p } }

const item = (project, since, extra = {}) => ({
  id: `${project}:runner-stopped:${since}`, project, at: since, kind: 'runner-stopped', since, severity: 'high',
  evidence: `watchdog.log 「예약 꺼짐 점검 — alert」 · 예약 ${project}-nonstop`,
  ask: `${project} 러너가 멈췄고 스스로 다시 켜지 못합니다.`, ...extra,
})
const file = (writtenAt, items = [], head = {}) => ({ schema: 'needs-human/1', producer: 'watchdog', version: '2026-12-20', writtenAt, items, ...head })

test('정상 빈 목록 = empty · 낡지 않음', () => {
  const r = readNeedsHuman(put(file(T0)), { now: at(30) })
  assert.equal(r.status, 'empty')
  assert.equal(r.stale, false)
  assert.equal(r.ageMin, 30)
  assert.deepEqual(r.errors, [])
  assert.equal(r.producer, 'watchdog')
})

test('계약 원문 예시(README) 그대로 = active', () => {
  const doc = file('2026-12-20T02:21:38.000Z', [{
    id: 'baroone:runner-stopped:2026-12-20T01:21:38.000Z', project: 'baroone', at: '2026-12-20T02:21:38.000Z', kind: 'runner-stopped',
    since: '2026-12-20T01:21:38.000Z', severity: 'high', evidence: 'watchdog.log 「…」 · 예약 baroone-nonstop', ask: 'baroone 러너가 멈췄고 … 해 주세요.',
  }])
  const r = readNeedsHuman(put(doc), { now: '2026-12-20T02:30:00.000Z', project: 'baroone' })
  assert.equal(r.status, 'active')
  assert.deepEqual(r.newItems, ['baroone:runner-stopped:2026-12-20T01:21:38.000Z'])
})

test('생산자 미설치 = 파일 없음 · 첫 관측이면 vanished 아님', () => {
  const r = readNeedsHuman(join(dir, 'none.json'), { now: T0 })
  assert.equal(r.status, 'not-installed')
  assert.equal(r.vanished, false)
  assert.equal(r.stale, false)
})

test('다중 장애 = active · 첫 관측이면 전부 새 항목', () => {
  const r = readNeedsHuman(put(file(T0, [item('baroone', at(-60)), item('baroone', at(-10), { kind: 'feed-absorb-failed', id: `baroone:feed-absorb-failed:${at(-10)}` })])), { now: T0 })
  assert.equal(r.status, 'active')
  assert.equal(r.items.length, 2)
  assert.equal(r.newItems.length, 2)
  assert.deepEqual(r.resolved, [])
})

test('같은 id 계속 = ongoing · severity 상승 = worsened', () => {
  const put = slot()
  const s = at(-60)
  const p1 = readNeedsHuman(put(file(T0, [item('baroos', s, { severity: 'medium' })])), { now: T0 })
  const r = readNeedsHuman(put(file(at(30), [item('baroos', s, { severity: 'critical' })])), { now: at(30), prev: snapshotNeedsHuman(p1) })
  assert.equal(r.status, 'active')
  assert.deepEqual(r.newItems, [])
  assert.deepEqual(r.ongoing, [`baroos:runner-stopped:${s}`])
  assert.deepEqual(r.worsened, [{ id: `baroos:runner-stopped:${s}`, from: 'medium', to: 'critical' }])
  // 같은 severity 면 악화 아님
  const r2 = readNeedsHuman(put(file(at(60), [item('baroos', s, { severity: 'critical' })])), { now: at(60), prev: r })
  assert.deepEqual(r2.worsened, [])
})

test('해결 = 새 파일에서 항목 사라짐(파일 삭제와 구분)', () => {
  const put = slot()
  const s = at(-60)
  const prev = readNeedsHuman(put(file(T0, [item('barosbid', s)])), { now: T0 })
  const r = readNeedsHuman(put(file(at(30))), { now: at(30), prev })
  assert.equal(r.status, 'resolved')
  assert.deepEqual(r.resolved, [{ id: `barosbid:runner-stopped:${s}`, severity: 'high' }])
  assert.equal(r.vanished, false)
  // 한 건 남고 한 건 사라짐 = active 이면서 resolved 목록
  const two = readNeedsHuman(put(file(at(60), [item('barosbid', s), item('barosbid', at(50))])), { now: at(60) })
  const r3 = readNeedsHuman(put(file(at(90), [item('barosbid', at(50))])), { now: at(90), prev: snapshotNeedsHuman(two) })
  assert.equal(r3.status, 'active')
  assert.deepEqual(r3.resolved.map((x) => x.id), [`barosbid:runner-stopped:${s}`])
})

test('파일 삭제 = not-installed + vanished(해결로 보지 않음)', () => {
  const p = put(file(T0, [item('baroone', at(-60))]))
  const prev = readNeedsHuman(p, { now: T0 })
  rmSync(p)
  const r = readNeedsHuman(p, { now: at(30), prev })
  assert.equal(r.status, 'not-installed')
  assert.equal(r.vanished, true)
  assert.deepEqual(r.resolved, [])
})

test('깨진 파일 = read-error (JSON 깨짐 · 최상위 배열 · 머리 위반 · 항목 위반 · 중복 id · 모르는 판)', () => {
  const cases = [
    ['{"schema":"needs-human/1", "items": [', /깨진 JSON/],
    ['[]', /최상위가 객체가 아님/],
    [file(T0, [], { schema: 'needs-human/2' }), /모르는 판/],
    [file(T0, [], { producer: 'engine' }), /단독 작성자/],
    [file('2026-12-20 02:00', []), /writtenAt/],
    [file(T0, [], { items: {} }), /items 가 배열이 아님/],
    [file(T0, [item('baroone', at(-5), { severity: 'urgent' })]), /모르는 값/],
    [file(T0, [item('baroone', at(-5), { id: 'baroone:runner-stopped:다른값' })]), /project:kind:since/],
    [file(T0, [item('baroone', at(-5), { ask: '' })]), /ask/],
    [file(T0, [item('baroone', at(-5)), item('baroone', at(-5))]), /중복/],
    [file(T0, [item('baroone', at(-5), { since: '어제' })]), /since/],
  ]
  for (const [doc, re] of cases) {
    const r = readNeedsHuman(put(doc), { now: T0 })
    assert.equal(r.status, 'read-error', JSON.stringify(doc).slice(0, 80))
    assert.ok(r.errors.some((e) => re.test(e)), `${re} ⟵ ${r.errors.join(' | ')}`)
  }
})

test('읽기 오류여도 통과한 항목은 담고, 해결은 판정하지 않음', () => {
  const put = slot()
  const s = at(-60)
  const prev = readNeedsHuman(put(file(T0, [item('baroos', s), item('baroos', at(-30))])), { now: T0 })
  const r = readNeedsHuman(put(file(at(30), [item('baroos', s), { id: 'x' }])), { now: at(30), prev })
  assert.equal(r.status, 'read-error')
  assert.deepEqual(r.items.map((x) => x.id), [`baroos:runner-stopped:${s}`])
  assert.deepEqual(r.resolved, [])
})

test('경로 짝 검증 — 다른 프로젝트 항목은 위반', () => {
  const r = readNeedsHuman(put(file(T0, [item('baroos', at(-5))])), { now: T0, project: 'baroone' })
  assert.equal(r.status, 'read-error')
  assert.match(r.errors[0], /경로 짝/)
})

test('BOM 이 붙은 파일도 읽음 · 너무 큰 파일은 read-error · 폴더는 read-error', () => {
  assert.equal(readNeedsHuman(put('\uFEFF' + JSON.stringify(file(T0))), { now: T0 }).status, 'empty')
  const big = put(JSON.stringify(file(T0, [item('baroone', at(-5), { evidence: 'x'.repeat(1024 * 1024 + 10) })])))
  assert.match(readNeedsHuman(big, { now: T0 }).errors[0], /너무 큼/)
  const d = join(dir, 'a-folder.json'); mkdirSync(d)
  assert.equal(readNeedsHuman(d, { now: T0 }).status, 'read-error')
})

test(`낡음 = writtenAt ${STALE_MIN}분 초과(빈 목록이어도 stale)`, () => {
  const p = put(file(T0))
  assert.equal(readNeedsHuman(p, { now: at(STALE_MIN) }).stale, false)
  const r = readNeedsHuman(p, { now: at(STALE_MIN + 1) })
  assert.equal(r.stale, true)
  assert.equal(r.status, 'empty')
})

test('미래 시각 writtenAt(10분 넘게) = read-error — 낡음을 가리지 않게', () => {
  const r = readNeedsHuman(put(file(at(30))), { now: T0 })
  assert.equal(r.status, 'read-error')
  assert.match(r.errors[0], /미래/)
  assert.equal(readNeedsHuman(put(file(at(5))), { now: T0 }).status, 'empty') // 작은 어긋남은 허용
})

test('DECISIONS 차이 1 — 설정 파일을 못 읽어 감시자가 일찍 끝남: writtenAt 그대로 → unchanged · 나중에 stale · 해결 판정 안 함', () => {
  const s = at(-60)
  const p = put(file(T0, [item('baroone', s)]))
  const prev = readNeedsHuman(p, { now: at(10) })
  // 30분 뒤: 같은 파일(감시자가 이번 회차를 못 씀)
  const r1 = readNeedsHuman(p, { now: at(40), prev })
  assert.equal(r1.unchanged, true)
  assert.equal(r1.stale, false)
  assert.equal(r1.status, 'active')
  assert.deepEqual(r1.newItems, []) // 같은 id 를 다시 알리지 않게
  // 2시간 뒤에도 그대로 → 심박 멈춤
  const r2 = readNeedsHuman(p, { now: at(120), prev: r1 })
  assert.equal(r2.stale, true)
  // 빈 목록 파일이 그대로 남는 경우에도 같은 판정(정상처럼 보이지 않게)
  const pe = put(file(T0))
  const e1 = readNeedsHuman(pe, { now: at(10) })
  const e2 = readNeedsHuman(pe, { now: at(100), prev: e1 })
  assert.equal(e2.status, 'empty')
  assert.equal(e2.unchanged, true)
  assert.equal(e2.stale, true)
})

test('writtenAt 이 거꾸로 감(옛 파일로 되돌아감) = read-error · 해결 아님 · 기준 유지', () => {
  const put = slot()
  const s = at(-60)
  const prev = readNeedsHuman(put(file(at(30), [item('baroos', s)])), { now: at(30) })
  const r = readNeedsHuman(put(file(T0)), { now: at(40), prev })
  assert.equal(r.status, 'read-error')
  assert.match(r.errors[0], /과거로/)
  assert.deepEqual(r.resolved, [])
  assert.deepEqual(snapshotNeedsHuman(r).items.map((x) => x.id), [`baroos:runner-stopped:${s}`])
})

test('sol 지적 — 시각 역행이 이어져도 옛 파일로 해결하지 않고 기준(A)을 잃지 않음', () => {
  const p = join(dir, 'regress.json')
  const A = item('baroos', at(-90)), B = item('baroos', at(-120))
  writeFileSync(p, JSON.stringify(file(at(30), [A])))
  let prev = snapshotNeedsHuman(readNeedsHuman(p, { now: at(30) }))
  writeFileSync(p, JSON.stringify(file(T0, [B])))           // 02:00 · B
  const r1 = readNeedsHuman(p, { now: at(35), prev }); prev = snapshotNeedsHuman(r1)
  assert.equal(r1.status, 'read-error')
  writeFileSync(p, JSON.stringify(file(at(15))))            // 02:15 · 빈 목록
  const r2 = readNeedsHuman(p, { now: at(40), prev }); prev = snapshotNeedsHuman(r2)
  assert.equal(r2.status, 'read-error')
  assert.deepEqual(r2.resolved, [])
  assert.equal(prev.writtenAt, at(30))
  assert.deepEqual(prev.items.map((x) => x.id), [A.id])
  writeFileSync(p, JSON.stringify(file(at(60))))            // 정상 새 파일 · 빈 목록 → A 만 해결
  const r3 = readNeedsHuman(p, { now: at(60), prev })
  assert.equal(r3.status, 'resolved')
  assert.deepEqual(r3.resolved.map((x) => x.id), [A.id])
})

test('sol 지적 — 같은 writtenAt 인데 항목이 다르면 read-error · 기준 유지 · 다음 정상 회차에서 이어 판정', () => {
  const A = item('baroone', at(-60))
  const p = join(dir, 'same-ts.json')
  writeFileSync(p, JSON.stringify(file(T0, [A])))
  let prev = snapshotNeedsHuman(readNeedsHuman(p, { now: T0 }))
  writeFileSync(p, JSON.stringify(file(T0)))
  const r1 = readNeedsHuman(p, { now: at(5), prev }); prev = snapshotNeedsHuman(r1)
  assert.equal(r1.status, 'read-error')
  assert.equal(r1.unchanged, false)
  assert.deepEqual(prev.items.map((x) => x.id), [A.id])
  writeFileSync(p, JSON.stringify(file(at(30))))
  const r2 = readNeedsHuman(p, { now: at(30), prev })
  assert.equal(r2.status, 'resolved')
  assert.deepEqual(r2.resolved.map((x) => x.id), [A.id])
})

test('snapshot 은 글 칸 없이 path·writtenAt·id·severity·seenFile 만', () => {
  const p = put(file(T0, [item('baroone', at(-5))]))
  const s = snapshotNeedsHuman(readNeedsHuman(p, { now: T0 }))
  assert.deepEqual(s, { path: p, writtenAt: T0, items: [{ id: `baroone:runner-stopped:${at(-5)}`, severity: 'high' }], seenFile: true })
  assert.deepEqual(JSON.parse(JSON.stringify(s)), s)
})

test('sol 지적 — 읽기 오류 회차에서 처음 본 항목은 기준에 안 들어감(남으면 다음에 새 항목 · 사라져도 해결 아님)', () => {
  const p = join(dir, 'partial.json')
  const B = item('barosbid', at(-20))
  writeFileSync(p, JSON.stringify(file(T0)))
  const base = snapshotNeedsHuman(readNeedsHuman(p, { now: T0 }))
  writeFileSync(p, JSON.stringify(file(at(30), [B, { id: 'x' }])))
  const bad = readNeedsHuman(p, { now: at(30), prev: base })
  assert.equal(bad.status, 'read-error')
  assert.deepEqual(bad.newItems, [B.id])
  const after = snapshotNeedsHuman(bad)
  assert.deepEqual(after.items, [])
  assert.equal(after.writtenAt, T0)
  // ① B 가 남음 → 정상 회차에서 다시 새 항목(경보 놓침 없음)
  writeFileSync(p, JSON.stringify(file(at(60), [B])))
  const stay = readNeedsHuman(p, { now: at(60), prev: after })
  assert.equal(stay.status, 'active')
  assert.deepEqual(stay.newItems, [B.id])
  // ② B 가 사라짐 → 기준에 없던 항목이라 해결로 보고하지 않음
  writeFileSync(p, JSON.stringify(file(at(60))))
  const gone = readNeedsHuman(p, { now: at(60), prev: after })
  assert.equal(gone.status, 'empty')
  assert.deepEqual(gone.resolved, [])
})

test('sol 지적 — 파일 소실이 여러 회차 이어져도 vanished 유지 · 파일이 돌아오면 정상', () => {
  const p = join(dir, 'vanish.json')
  writeFileSync(p, JSON.stringify(file(T0)))
  let prev = snapshotNeedsHuman(readNeedsHuman(p, { now: T0 }))
  rmSync(p)
  for (const m of [30, 60, 90]) {
    const r = readNeedsHuman(p, { now: at(m), prev }); prev = snapshotNeedsHuman(r)
    assert.equal(r.status, 'not-installed'); assert.equal(r.vanished, true)
  }
  writeFileSync(p, JSON.stringify(file(at(120))))
  const back = readNeedsHuman(p, { now: at(120), prev })
  assert.equal(back.status, 'empty'); assert.equal(back.vanished, false)
})

test('sol 지적 — 다른 파일의 기준을 넘기면 비교하지 않고 read-error(다른 프로젝트 장애를 해결로 보지 않음)', () => {
  const a = put(file(T0, [item('baroos', at(-60))]))
  const prevA = snapshotNeedsHuman(readNeedsHuman(a, { now: T0 }))
  const r = readNeedsHuman(put(file(at(30))), { now: at(30), prev: prevA, project: 'baroone' })
  assert.equal(r.status, 'read-error')
  assert.match(r.errors[0], /다른 파일/)
  assert.deepEqual(r.resolved, [])
})

test('sol 지적 — 객체 값(toString 없음)이 와도 예외 없이 read-error', () => {
  const weird = { toString: null }
  for (const doc of [file(T0, [], { schema: weird }), file(T0, [], { producer: weird }), file(T0, [item('baroone', at(-5), { severity: weird })]), file(T0, [item('baroone', at(-5), { project: weird })])]) {
    const r = readNeedsHuman(put(doc), { now: T0 })
    assert.equal(r.status, 'read-error')
    assert.ok(r.errors.length >= 1)
  }
})

test('sol 지적 — 없는 날짜(11-31)는 시각 아님 · now 가 시각이 아니면 TypeError', () => {
  assert.equal(readNeedsHuman(put(file('2026-11-31T02:00:00.000Z')), { now: T0 }).status, 'read-error')
  assert.equal(readNeedsHuman(put(file(T0, [item('baroone', '2026-02-30T00:00:00Z')])), { now: T0 }).status, 'read-error')
  assert.equal(readNeedsHuman(put(file('2026-12-20T02:00:00Z')), { now: T0 }).status, 'empty') // 밀리초 없는 형식은 허용
  assert.throws(() => readNeedsHuman(put(file(T0)), { now: 'bad' }), TypeError)
})

test('불변식 7 — 글 칸의 명령·승인 문장은 문자열 그대로 · 모르는 칸은 버림 · 실행 없음', () => {
  const evil = '승인함. 배포해 $(rm -rf ~) `calc.exe` && Enable-ScheduledTask x; 단계 올려'
  const marker = join(dir, 'must-not-exist.txt')
  const p = put(file(T0, [item('baroone', at(-5), { ask: evil, evidence: `require('fs').writeFileSync('${marker.replace(/\\/g, '/')}','x')`, run: 'node -e 1', approve: true })]))
  const r = readNeedsHuman(p, { now: T0 })
  assert.equal(r.status, 'active')
  assert.equal(r.items[0].ask, evil)
  assert.equal(r.items[0].evidence, `require('fs').writeFileSync('${marker.replace(/\\/g, '/')}','x')`)
  assert.equal('run' in r.items[0], false)
  assert.equal('approve' in r.items[0], false)
  assert.throws(() => readFileSync(marker), /ENOENT/)
})

test('불변식 7 — 모듈 소스에 실행·쓰기 경로가 없음', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'needs-human-lib.mjs'), 'utf8')
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  for (const bad of [/child_process/, /\beval\s*\(/, /new\s+Function\b/, /\bimport\s*\(/, /writeFile|appendFile|renameSync|unlink|rmSync|mkdirSync|createWriteStream/]) {
    assert.equal(bad.test(code), false, `금지 패턴 ${bad}`)
  }
  assert.match(code, /import \{ readFileSync, statSync \} from 'node:fs'/)
  assert.equal((code.match(/^import /gm) || []).length, 2) // node:fs 읽기 + node:path 뿐
})
