#!/usr/bin/env bash
# 깃러너가 「지금 하는 일」 표시기 — 읽기만 한다. 하는 일이 바뀌거나 새 멈춤(held)이 생기면 한 줄 찍고 끝난다 → 새 KEY 로 다시 띄운다.
# 사용: bash gitrunner-now.sh "<시작 키>"   (빈 문자열 = 지금 상태만 찍고 끝)
# 환경: GITRUNNER_DIR(기본 ~/.baroos-auto/gitrunner) · WATCH_MAX_MIN(기본 28) · WATCH_STALL_MIN(기본 60 — 최근 199건 중 40분 넘긴 정상 처리 5건) · WATCH_POLL_SEC(기본 30)
# 읽는 흔적(실물 확인 2026-12-24):
#   running/<id>.json = 처리 중 · 처리 시작 = 그 파일의 ctime(mv 는 mtime 을 안 바꾼다)
#   단계 = logs/ 의 고정 줄(옛 판·새 판 같음): 합치기 → 검사 → main반영 → 배포 → 마무리
#   미리 검사 = 요청서가 queue/ 에도 남아 있음 · 배포는 옮기므로 queue/ 에 없음(손으로 돌린 연습 GR_DRY 는 배포로 보일 수 있다)
#   lock/ 도 <id>.phase.json 도 없는 running/ 파일 = 죽고 남은 것(작업으로 세지 않고 ⚠ 만)
# lock.file 과 *.phase.json 은 열지 않는다(이름만 본다) — 여는 순간 깃러너의 배타 잠금·파일 바꿔치기를 막아 배포를 멈추게 할 수 있다. 요청서에서는 commit 만 견주고 내용은 찍지 않는다.
G="${GITRUNNER_DIR:-$HOME/.baroos-auto/gitrunner}"; G="$(cygpath -m "$G" 2>/dev/null || echo "$G")"
exec node --input-type=module - "$G" "${1:-}" <<'JS'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
const [G, start] = process.argv.slice(2)
const num = (k, d) => { const n = Number(process.env[k] || d); return Number.isFinite(n) ? n : d }
const max = num('WATCH_MAX_MIN', 28), stall = num('WATCH_STALL_MIN', 60), poll = num('WATCH_POLL_SEC', 30)
const ls = (d) => { try { return readdirSync(`${G}/${d}`) } catch { return [] } }
const read = (p) => { try { return readFileSync(`${G}/${p}`, 'utf8').replace(/^\uFEFF/, '') } catch { return '' } }
const json = (p) => { try { return JSON.parse(read(p)) } catch { return null } }
const ids = (d) => ls(d).filter((f) => /\.json$/.test(f) && !/\.(result|phase)\.json$/.test(f)).map((f) => f.slice(0, -5)).sort()
const short = (id) => id.replace(/^\d{8}-\d{4}-/, '').replace(/^e(\d+)-(\d+)(-.*)?$/, '$1.$2')

function logStep(id, since) { // 이번 처리의 「요청 <id> 시작」 뒤 마지막 고정 줄
  const f = ls('logs').filter((x) => /^gitrunner-\d{8}\.log$/.test(x)).sort().pop()
  let step = ''
  for (const l of f ? read(`logs/${f}`).split('\n') : []) {
    const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) \[깃러너\] (.*)/.exec(l)
    if (!m) continue
    if (m[3].startsWith(`요청 ${id} 시작`)) step = new Date(`${m[1]}T${m[2]}`).getTime() >= since - 5000 ? '합치기' : ''
    else if (!step) continue
    else if (/^합치기 /.test(m[3])) step = '검사'
    else if (/^main 푸시 거절/.test(m[3])) step = '합치기'
    else if (/^(검사 GREEN|미리 검사 재사용)/.test(m[3])) step = 'main반영'
    else if (/^main = /.test(m[3])) step = '배포'
    else if (/^배포 [0-9a-f]{8} /.test(m[3])) step = '마무리'
  }
  return step
}
function look() {
  const queue = ids('queue'), held = ids('held'), all = ids('running'), names = ls('running'), old = existsSync(`${G}/lock`)
  const run = all.map((id) => { try { return { id, at: statSync(`${G}/running/${id}.json`).ctimeMs, ph: names.includes(`${id}.phase.json`) } } catch { return null } })
    .filter((r) => r && (r.ph || old)).sort((a, b) => b.at - a.at)[0]
  const wait = queue.filter((id) => id !== run?.id)
  let state = '대기', work, title, key
  if (run) {
    const mode = queue.includes(run.id) ? '미리검사' : '배포'
    const step = logStep(run.id, run.at)
    const min = Math.max(0, Math.floor((Date.now() - run.at) / 60000))
    state = '작업'; title = `${short(run.id)}${mode}${step && `·${step}`}`; key = `작업|${run.id}|${mode}|${step}`
    work = `${run.id} · ${mode} 처리 중${step && ` — ${step} 단계`}(${min}분째)`
  } else {
    // 미리 검사 통과 기록의 커밋 = 요청 커밋(그 사이 main 이 바뀌었으면 다시 검사한다)
    const ready = wait.length > 0 && wait.every((id) => { const c = json(`queue/${id}.json`)?.commit; return c && read(`precheck/${id}.ok`).split(' ')[1] === c })
    const why = !wait.length ? '요청없음' : ready ? '미리검사마침' : '처리차례기다림'
    title = why + (wait.length ? `${wait.length}건` : ''); key = `대기||${why}|`; work = `- · ${why}`
  }
  const left = all.length - (run ? 1 : 0)
  return { held, busy: run?.id, key: `${key}|${held.join(',')}`, stuck: run && Date.now() - run.at >= stall * 60000,
    line: `${state} · ${work} · 대기열 ${wait.length} · 멈춤함 ${held.length}${left ? ` · ⚠ running/ 에 남은 것 ${left}` : ''} · 제목 [${state}/A/-/깃러너] ${title}` }
}
const hm = () => new Date().toTimeString().slice(0, 5)
const cut = start.lastIndexOf('|'), was = start.slice(cut + 1).split(','), wasId = start.split('|')[1]
const end = Date.now() + max * 60000
if (!existsSync(G)) { console.log(`🔴 깃러너 폴더 없음: ${G}`); process.exit(2) }
for (;;) {
  const s = look(), fresh = start ? s.held.filter((id) => !was.includes(id)) : []
  const moved = s.key.slice(0, s.key.lastIndexOf('|')) !== start.slice(0, cut)
  const over = Date.now() >= end
  if (!start || moved || fresh.length || s.stuck || over) {
    const done = moved && wasId && s.busy !== wasId && existsSync(`${G}/done/${wasId}.json`) ? ` · ✅ 끝남 ${wasId}` : ''
    console.log(`KEY=${s.key}\n${hm()} | ${s.line}${fresh.length ? ` · ⏸ 새 멈춤 ${fresh.join(', ')}` : ''}${done}`)
    if (s.stuck) console.log(`🔴 ${hm()} | 같은 요청을 ${stall}분 넘게 처리 중 — 멈춘 것으로 본다 — 사람 확인 필요`)
    else if (start && over && !moved && !fresh.length) console.log(`${hm()} | ${max}분 경과 · 변화 없음 — 다시 띄움`)
    break
  }
  await new Promise((r) => setTimeout(r, Math.min(poll * 1000, Math.max(0, end - Date.now()))))
}
JS
