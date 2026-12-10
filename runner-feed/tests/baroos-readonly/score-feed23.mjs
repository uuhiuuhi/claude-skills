// Baroos 읽기만 시험 — 23차 장전 시점(c4a73e150)으로 러너일감 후보를 만들고 지휘 창 실제 선택과 비교한다.
// Baroos 쪽 쓰기 0: feed-scan 은 git show 로만 읽는다. 결과는 이 폴더의 SCORECARD.md · run-*.md 에만 쓴다.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scan, loadAdapter, renderReport, openRetroActions } from '../../scripts/feed-scan.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const truth = JSON.parse(readFileSync(join(HERE, 'feed23-truth.json'), 'utf8'))
const adapter = loadAdapter(join(HERE, '../../adapters/baroos.json'))
const carry = readFileSync(join(HERE, 'carry-from-feed22.txt'), 'utf8').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'))
const want = new Set(Object.values(truth.stories).flat())

function grade(name, r) {
  const got = new Set(r.candidates.map((c) => c.line))
  const hit = [...want].filter((l) => got.has(l))
  const miss = [...want].filter((l) => !got.has(l))
  const extra = [...got].filter((l) => !want.has(l))
  const holdOk = r.candidates.filter((c) => [35, 36, 37, 38, 39, 40].includes(c.line) && c.holdUntilDone.includes('2-62')).length
  const nowOk = r.candidates.filter((c) => [9324, 9337].includes(c.line) && c.holdUntilDone.length === 0).length
  return { name, hit: hit.length, miss, extra, holdOk, nowOk, total: want.size, cand: r.candidates.length }
}

const a = scan({ adapter, at: truth.at, since: truth.since })
const b = scan({ adapter, at: truth.at, since: truth.since, carry })
writeFileSync(join(HERE, 'run-ledger-only.md'), renderReport(a, { project: 'Baroos 23차 시점' }))
writeFileSync(join(HERE, 'run-with-carry.md'), renderReport(b, { project: 'Baroos 23차 시점 + 22차 이월 목록' }))
const rows = [grade('A. 원장 비교만(이월 목록 없음)', a), grade('B. 원장 비교 + 지난번 이월 목록', b)]
const why = (l) => truth.excludedOnPurpose[String(l)] ? `L${l}(${truth.excludedOnPurpose[String(l)]})` : `L${l}`
const md = [
  '# 러너일감 v0.1 — Baroos 읽기만 시험 채점표 (23차 장전 시점)',
  '',
  `- 기준: 러너 클론 \`${truth.at}\` · 지난번 = \`${truth.since}\`(22차 기준) · 정답 = ${truth.source}`,
  `- 정답 원장 줄 ${want.size}줄 → 지휘 창은 스토리 4건(1.66 · 2.67 · 2.68 · 2.69)으로 묶었다`,
  '- Baroos 저장소·러너 클론·`~/.baroos-auto` 쓰기 0 (git show 읽기만)',
  '',
  '| 방식 | 후보 수 | 맞춘 줄 | 놓친 줄 | 헛 후보 | 조건부 보류 맞음(2.69 · 6줄) | 「지금」 맞음(2.67·2.68 · 2줄) |',
  '|---|---|---|---|---|---|---|',
  ...rows.map((g) => `| ${g.name} | ${g.cand} | ${g.hit}/${g.total} | ${g.miss.length} | ${g.extra.length} | ${g.holdOk}/6 | ${g.nowOk}/2 |`),
  '',
  ...rows.flatMap((g) => [`### ${g.name}`, '', `- 놓친 줄: ${g.miss.map((l) => `L${l}`).join(' · ') || '없음'}`, `- 헛 후보: ${g.extra.map(why).join(' · ') || '없음'}`, '']),
  '## 사람 판단 정리표',
  '',
  `- 러너일감이 자료(결정 창구 · 상태표 👤/이연 표시)에서 찾은 사람 판단 ${b.pending.length + b.human.length}건 · 23차 노트 §5 의 사람 대기 ${truth.humanWaitsInNotes}묶음`,
  ...b.pending.map((p) => `  - ${p.key.slice(0, 40)} — ${p.why.slice(0, 80)}`),
  '- 노트 §5 의 나머지(3.12 안내 초안 · 2.18 묶음 이식 · 2.41 DROP · 11-13 청구 · 4.22/4.23 · Q7-1 · 디자인 · L544/13.4)는 지휘 창 메모에만 있고 저장소 자료에는 없었다 → v0.1 은 지난번 정리표를 이월 파일로 이어받아야 한다(SKILL.md 3절).',
  '',
].join('\n')
const retroDoc = readFileSync(join(HERE, '../fixtures/baroos-epic16-retro/epic-16-retro-2026-12-10.md'), 'utf8')
const acts = openRetroActions(retroDoc)
const isHuman = (a) => /박장훈|👤|사람/.test(a.owner ?? '')
const retroMd = [
  '## 회고 → 일감 후보 (끝난 에픽 16 · 압축 시험 회고 · fixtures/baroos-epic16-retro)',
  '',
  `- 시험 시점(23차) 회고 대기 에픽: ${b.retro.awaiting.join(', ')} — 지금 Baroos 상태표 기준 끝난 에픽 7개(1·2·3·6·8·9·16)도 회고 0건`,
  `- 회고 문서의 열린 조치 ${acts.length}건 → 일감 후보 ${acts.filter((a) => !isHuman(a)).length}건 · 사람 판단 정리표 ${acts.filter(isHuman).length}건`,
  ...acts.map((a) => `  - ${isHuman(a) ? '👤 ' : ''}${a.action} (담당 ${a.owner})`),
  '',
].join('\n')
writeFileSync(join(HERE, 'SCORECARD.md'), md + '\n' + retroMd)
console.log(md + '\n' + retroMd)
