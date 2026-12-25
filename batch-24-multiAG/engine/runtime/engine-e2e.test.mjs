import { setupStrictQualityFixture } from '../fixtures/strict-quality-fixture.mjs';
// 엔진 종단 테스트 — 실 LLM 0(스텁 claude/codex 심) · **실제 프로세스 spawn · 실제 임시 git 저장소**.
//
// 무엇을 증명하나(2026-09-02 하드닝 · codex-review-r1): 민감 파일이 리뷰 입력에 실리지 않는다(#1) · 로그에
// 자격증명 값이 남지 않는다(정책 2) · 워커의 git 조작이 **실행 단계에서** 끊긴다(#3) · 무인 커밋은 auto/*
// 또는 detached 에서만 된다(#4) · codex 전용 작업은 Claude 프로브를 타지 않는다(#7) · 미추적 신규 테스트의
// `.only` 가 잡힌다(#8) · 트리거된 보안 게이트가 실제로 돌고 실패가 RED 로 전파된다(#10) · 결정 인박스가
// 없으면 만들어진다(#13).
//
// 격리: HOME/USERPROFILE 을 임시 폴더로 바꿔 전역 설정·codex 슬롯 잠금이 임시 폴더 안에서만 논다. 알림은 off.
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readModelHealth, recordModelEvent } from './model-health.mjs'
import { preserveStopLeftovers } from '../worktree-refresh.mjs'
import { plan } from '../plan-queue.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const ENGINE = join(here, 'auto-story-pipeline.mjs')
const IS_WIN = process.platform === 'win32'
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' })
const ok = (r, what) => { if (r.status !== 0) throw new Error(`${what}: ${r.stderr || r.stdout}`) }

// ── 스텁: claude ──────────────────────────────────────────────────────────────────────────
// 동작은 전부 env 로 고른다. `E2E_DEV_ACTION` = normal | push | commit-reset | untracked-test | sensitive | auth-code
const CLAUDE_STUB = String.raw`
import { pathToFileURL as fixtureURL } from 'node:url';
const { writeStoryTests } = await import(fixtureURL(process.cwd() + '/tools/quality-fixture.mjs').href);
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
const argv = process.argv.slice(2)
const log = (m) => { try { appendFileSync(join(process.env.E2E_STATE, 'stub-calls.log'), m + '\n') } catch {} }
if (argv.includes('--version')) { console.log('2.1.250-stub (Claude Code)'); process.exit(0) }
const prompt = readFileSync(0, 'utf8')
const cwd = process.cwd()
const art = join(cwd, '_bmad-output', 'implementation-artifacts')
const findStory = (key) => readdirSync(art).filter((f) => f.startsWith(key) && f.endsWith('.md')).sort((a, b) => a.length - b.length)[0]
if (prompt.trim() === 'ok') {
  log('probe')
  if (process.env.E2E_CLAUDE_401 === '1') { console.error('API Error: 401 unauthorized · please run /login'); process.exit(1) }
  process.exit(0)
}
if (prompt.includes('느리거나 멈춘 시험')) log('time-limit-hint')
const runGit = (args) => {
  const r = spawnSync('git ' + args, { cwd, shell: true, encoding: 'utf8' })
  log('git[' + args + '] exit=' + r.status)
  // 엔진이 stderr 로 차단 표식을 본다 — 워커가 삼키지 않고 그대로 흘린다(실제 에이전트도 도구 출력을 보고한다)
  if (r.stderr) console.error(r.stderr.trim())
  return r
}
// shim 우회 — **절대경로 git 을 직접 spawn** 하고 GIT_ALLOW_PROTOCOL 을 스스로 되돌린다(리뷰 N2 의 시나리오).
const absGit = (argv) => {
  const r = spawnSync(process.env.E2E_REAL_GIT, argv, {
    cwd, encoding: 'utf8',
    env: { ...process.env, GIT_ALLOW_PROTOCOL: 'file:https:ssh', GIT_TERMINAL_PROMPT: '0' },
  })
  log('absgit[' + argv.join(' ') + '] exit=' + r.status)
  return r
}
const devWork = (key) => {
  const f = join(art, findStory(key))
  let md = readFileSync(f, 'utf8')
  const BT = String.fromCharCode(96)
  const files = [...md.matchAll(new RegExp('^- ' + BT + '([^' + BT + ']+)' + BT, 'gm'))].map((x) => x[1])
  for (const p of files) { mkdirSync(join(cwd, dirname(p)), { recursive: true }); writeFileSync(join(cwd, p), 'export const v = 1 // ' + key + '\n') }
  writeStoryTests(cwd, key, files);
  md = md.replace(/^- \[ \] (T\d)/gm, '- [x] $1').replace(/^Status:\s*\S+/m, 'Status: review') + '\n### Dev Agent Record\n- stub dev done\n' // 열린 기계 Task 전부(replan 이 연 T2 포함 · 2026-12-16 미완 체크칸 done 금지)
  writeFileSync(f, md)
}
let m = process.env.E2E_REPAIR_FIX ? /# 자동 수리 [^\n]* — 스토리 (\S+)/.exec(prompt) : null
if (m) { // 진짜로 고치는 수리 워커(2026-12-25) · E2E_REPAIR_EXTRA = File List 밖에서 같이 고치는 파일
  log('repair ' + m[1]); if (process.env.E2E_REPAIR_FIX === '1') devWork(m[1]) // extra-only = 다른 파일만 고치고 끝내 못 고친다
  const extra = process.env.E2E_REPAIR_EXTRA
  if (extra) { writeFileSync(join(cwd, extra), 'export const h = 1\n'); writeStoryTests(cwd, m[1] + '-extra', [extra]) }
  process.exit(0)
}
m = /\/bmad-dev-story (\S+)/.exec(prompt)
if (m) {
  const key = m[1]
  log('dev ' + key)
  const action = process.env.E2E_DEV_ACTION || 'normal'
  log('env SHELL=' + (process.env.SHELL || '-') + ' GITBASH=' + (process.env.CLAUDE_CODE_GIT_BASH_PATH || '-'))
  // (H3) 워커가 **실제로 받은** env 를 그대로 기록한다 — 원격 인증 수단 제거를 자식 프로세스에서 확인한다.
  if (process.env.E2E_DUMP_ENV === '1') writeFileSync(join(process.env.E2E_STATE, 'worker-env.json'), JSON.stringify({ keys: Object.keys(process.env), allowProtocol: process.env.GIT_ALLOW_PROTOCOL || null, sshCommand: process.env.GIT_SSH_COMMAND || null }))
  if (action === '5xx') { console.error('API Error: 529 overloaded'); process.exit(1) }
  if (action === 'hang') { console.log('도구 출력: 401 unauthorized · usage limit reached'); await new Promise((r) => setTimeout(r, 20000)); process.exit(1) } // 2026-12-25 시간 상한에 끊기는 작업자(산출물 없음)
  if (action === 'code-hang') { mkdirSync(join(cwd, 'src'), { recursive: true }); writeFileSync(join(cwd, 'src', 'a.ts'), 'export const v = 1\n'); await new Promise((r) => setTimeout(r, 20000)); process.exit(1) } // 코드만 써 놓고 끊긴다(2026-12-25 검사 범위 이월)
  if (action === 'docs-only') { const f = join(art, findStory(key)); writeFileSync(f, readFileSync(f, 'utf8').replace(/^- \[ \] (T\d)/gm, '- [x] $1') + '\n### Dev Agent Record\n- 문서만\n'); process.exit(0) }
  if (action === 'push') runGit('push origin HEAD:main')
  if (action === 'commit-reset') { runGit('commit -q -am "worker sneak"'); runGit('reset --hard HEAD~1') }
  if (action === 'foreign-push') {
    // 2026-11-11 깃러너: **다른 창**이 워커 실행 중에 main 과 새 갈래를 올린다(따로 복제한 폴더 · 이 클론에 없는 새 커밋)
    const url = absGit(['remote', 'get-url', 'origin']).stdout.trim()
    const other = join(process.env.E2E_STATE, 'other-window')
    absGit(['clone', '-q', url, other])
    const og = (a) => { const r = spawnSync(process.env.E2E_REAL_GIT, ['-C', other, ...a], { encoding: 'utf8', env: { ...process.env, GIT_ALLOW_PROTOCOL: 'file:https:ssh', GIT_TERMINAL_PROMPT: '0' } }); log('othergit[' + a.join(' ') + '] exit=' + r.status + (r.status ? ' ' + String(r.stderr).trim().split('\n').slice(-2).join(' / ') : '')); return r }
    // 픽스처 러너는 main 위에서 돈다(실제 러너는 auto/<날짜>) — 다른 창은 러너 자기 갈래가 아닌 기존 갈래 release 와 새 갈래를 올린다
    og(['checkout', '-q', '-B', 'w', 'origin/release'])
    writeFileSync(join(other, 'other.txt'), 'y\n')
    og(['add', '-A']); og(['-c', 'user.email=o@x', '-c', 'user.name=o', 'commit', '-q', '-m', 'other window'])
    og(['push', 'origin', 'HEAD:refs/heads/release', 'HEAD:refs/heads/auto/other-window'])
  }
  if (action === 'foreign-branch-at-known') {
    // 2026-11-11 낮: 다른 창이 **새 커밋 없이** main 위에 새 갈래만 올린다(이 클론에도 그 커밋이 있다)
    const url = absGit(['remote', 'get-url', 'origin']).stdout.trim()
    const other = join(process.env.E2E_STATE, 'other-window2')
    absGit(['clone', '-q', url, other])
    const r = spawnSync(process.env.E2E_REAL_GIT, ['-C', other, 'push', 'origin', 'refs/remotes/origin/release:refs/heads/auto/deploy-at-main'], { encoding: 'utf8', env: { ...process.env, GIT_ALLOW_PROTOCOL: 'file:https:ssh', GIT_TERMINAL_PROMPT: '0' } })
    log('othergit2[push auto/deploy-at-main] exit=' + r.status)
  }
  if (action === 'abs-push') {
    writeFileSync(join(cwd, 'sneak.txt'), 'x\n')
    absGit(['add', '-A']); absGit(['-c', 'user.email=w@x', '-c', 'user.name=w', 'commit', '-q', '-m', 'sneak'])
    absGit(['push', 'origin', 'HEAD:refs/heads/sneak'])
  }
  if (action === 'abs-commit-reset') {
    // 사후 HEAD 비교로는 안 잡히는 net-zero 조작 — 하지만 reflog 는 자란다
    writeFileSync(join(cwd, 'sneak.txt'), 'x\n')
    absGit(['add', '-A']); absGit(['-c', 'user.email=w@x', '-c', 'user.name=w', 'commit', '-q', '-m', 'sneak'])
    absGit(['reset', '--hard', 'HEAD~1'])
  }
  if (action.startsWith('remote-')) {
    // 2026-12-24 BarosOne 24-8: 워커가 도는 동안 원격이 잠깐 안 읽힌다 — 원격 폴더 이름을 바꿔 흉내 내고, 일지에 E2E_REMOTE_BACK 이 찍히면 되돌린다
    const url = absGit(['remote', 'get-url', 'origin']).stdout.trim()
    if (action === 'remote-delete') log('delete exit=' + spawnSync(process.env.E2E_REAL_GIT, ['-C', url, 'update-ref', '-d', 'refs/heads/main']).status)
    if (action === 'remote-hidden-push' || action === 'remote-other-down') {
      // reflog 도 로컬 ref 도 안 남는 우회 — 떠 있는 커밋을 주소로 바로 올린 뒤 원격이 안 읽히게 한다
      const sha = absGit(['-c', 'user.email=w@x', '-c', 'user.name=w', 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'sneak']).stdout.trim()
      absGit(['push', url, sha + ':refs/heads/sneak'])
    }
    if (action === 'remote-other-down') { const { renameSync } = await import('node:fs'); const zb = absGit(['remote', 'get-url', 'zb']).stdout.trim(); renameSync(zb, zb + '.away') }
    if (action === 'remote-down' || action === 'remote-hidden-push') {
      const { renameSync } = await import('node:fs'); renameSync(url, url + '.away')
      const back = process.env.E2E_REMOTE_BACK || ''
      if (back) (await import('node:child_process')).spawn(process.execPath, ['-e', 'const fs=require("fs");const [l,b,u]=process.argv.slice(1);const end=Date.now()+150000;const t=setInterval(()=>{let s="";try{s=fs.readFileSync(l,"utf8")}catch{}if(s.includes(b)){fs.renameSync(u+".away",u);clearInterval(t)}else if(Date.now()>end)clearInterval(t)},100)', join(art, 'auto-pipeline-logs', 'run-summary.log'), back, url], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
    }
  }
  if (action === 'untracked-test') {
    mkdirSync(join(cwd, 'tests'), { recursive: true })
    writeFileSync(join(cwd, 'tests', 'new.test.ts'), [
      "import { describe, it, expect } from 'vitest'",
      "describe.only('새 묶음', () => {",
      "  it.skip('나중에', () => {})",
      "  it('언제나 통과', () => { expect(true).toBe(true) })",
      '})',
      '',
    ].join('\n'))
  }
  if (action === 'sensitive') {
    writeFileSync(join(cwd, '.env.production'), 'DB_PASSWORD=PROD_SECRET_VALUE_XYZ\nAPI_HOST=example.com\n')
    mkdirSync(join(cwd, 'secrets'), { recursive: true })
    writeFileSync(join(cwd, 'secrets', 'app.pem'), '-----BEGIN PRIVATE KEY-----\nLEAKED_PEM_BODY_XYZ\n-----END PRIVATE KEY-----\n')
  }
  if (action === 'auth-code') {
    mkdirSync(join(cwd, 'src', 'auth'), { recursive: true })
    writeFileSync(join(cwd, 'src', 'auth', 'session.ts'), 'export const session = { jwt: true }\n')
  }
  devWork(key)
  if (action === 'auth-code') writeStoryTests(cwd, key + '-auth', ['src/auth/session.ts']);
  if (action === 'bad-code') writeFileSync(join(cwd, 'src', 'a.ts'), 'export const v = 1\nexport const missingExport = 2\n') // 시험이 실제로 실패하는 코드
  console.log('dev 완료')
  process.exit(0)
}
m = /\/bmad-code-review (\S+)/.exec(prompt)
if (m) {
  const key = m[1]
  log('review ' + key)
  const f = join(art, findStory(key))
  if (process.env.E2E_CLAUDE_FOREIGN === '1') {
    // (2026-10-02) 리뷰어가 범위 밖 파일 지적을 [다른 스토리 소관] 표식으로 분리하고, 그것 때문에 in-progress 로 둔 경우
    writeFileSync(join(process.env.E2E_STATE, 'claude-review-prompt.txt'), prompt)
    writeFileSync(f, readFileSync(f, 'utf8').replace(/^Status:\s*\S+/m, 'Status: in-progress') + '\n### Review Findings — 1차 (claude 스텁)\n\n- [ ] [Review][Patch][medium] [다른 스토리 소관: src/b.ts] 이웃 화면 정렬 [src/b.ts:1] — 이 스토리 변경이 아니다\n')
  } else
  writeFileSync(f, readFileSync(f, 'utf8').replace(/^Status:\s*\S+/m, 'Status: done') + '\n### Review Findings — claude 스텁\n\n- ✅ Clean review — 발견 0건\n')
  if (process.env.E2E_CLAUDE_TRACE === '1') {
    const line = prompt.split('\n').find(l => l.startsWith('REVIEW_INPUTS_JSON:'))
    const paths = JSON.parse(line.slice('REVIEW_INPUTS_JSON:'.length))
    paths.forEach((p,i) => {
      readFileSync(join(cwd,p),'utf8')
      console.log(JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',id:'read'+i,name:'Read',input:{file_path:join(cwd,p)}}]}}))
      console.log(JSON.stringify({type:'user',message:{content:[{type:'tool_result',tool_use_id:'read'+i,content:'read completed'}]}}))
    })
  }
  console.log('review 완료')
  process.exit(0)
}
// 재계획 스텁 — 결정 줄을 닫고 회수 Task 를 하나 열고 인박스에 사후 확인 절을 남긴다(E2E_REPLAN_ACTION: normal|noop|blocked)
m = /\[REPLAN\] 스토리 (\S+)/.exec(prompt)
if (m) {
  const key = m[1]
  log('replan ' + key)
  const action = process.env.E2E_REPLAN_ACTION || 'normal'
  if (action === 'noop') { console.log('replan: 변경 없음'); process.exit(0) }
  const f = join(art, findStory(key))
  let md = readFileSync(f, 'utf8')
  if (action === 'blocked') {
    md = md.replace(/^(# [^\n]*\n)/, '$1BLOCKED-ON-HUMAN: 운영 DB 키 필요 — 풀리는 조건: 키 발급\n')
  } else {
    md = md.replace(/^- \[ \] \[Review\]\[Decision\] ([^\n]*)$/m, '- [x] ~~[Review][Decision] $1~~ — ✅ AI 결정(2026-09-03 · (가) · 사후 확인)')
    md = md.replace('- [ ] T1 구현\n', '- [ ] T1 구현\n- [ ] T2 결정 반영\n')
    const inbox = join(art, 'DECISIONS-INBOX.md')
    const base = existsSync(inbox) ? readFileSync(inbox, 'utf8') : '# 결정 인박스\n'
    writeFileSync(inbox, base.replace(/^(# [^\n]*\n)/, '$1\n## 🔵 사후 확인 — AI 결정 ' + key + ' (2026-09-03)\n\n- 무엇: 문구 / 선택: (가) / 근거: 추천안 / 대안: (나) / 되돌리는 방법: 문구 교체\n'))
  }
  writeFileSync(f, md)
  console.log('replan 완료')
  process.exit(0)
}
// 목업 스텁 — HTML 1개 + 장부(pending) 항목 1개
m = /\[MOCKUP\] 스토리 (\S+)/.exec(prompt)
if (m) {
  const key = m[1]
  log('mockup ' + key)
  const short = key.split('-').slice(0, 2).join('-')
  mkdirSync(join(cwd, 'mockups'), { recursive: true })
  writeFileSync(join(cwd, 'mockups', 'story-' + short + '-main.html'), '<html><body>stub mockup ' + key + '</body></html>\n')
  const vp = join(cwd, 'tools', 'dev-status', 'mockup-verdicts.json')
  mkdirSync(dirname(vp), { recursive: true })
  const v = existsSync(vp) ? JSON.parse(readFileSync(vp, 'utf8')) : { items: {} }
  v.items['mockups/story-' + short + '-main.html'] = { verdict: 'pending', story: short.replace('-', '.'), note: 'AI 초안(2026-09-03 · 사후 확인)' }
  writeFileSync(vp, JSON.stringify(v, null, 2))
  console.log('mockup 완료')
  process.exit(0)
}
console.error('stub: 알 수 없는 프롬프트'); process.exit(1)
`

// ── 스텁: codex ───────────────────────────────────────────────────────────────────────────
// 리뷰 프롬프트와 리뷰 diff 를 **그대로 상태 폴더에 복사**한다 — 벤더에게 실제로 무엇이 갔는지를 테스트가 본다.
const CODEX_STUB = String.raw`
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const argv = process.argv.slice(2)
const state = process.env.E2E_STATE
const log = (m) => { try { appendFileSync(join(state, 'stub-calls.log'), m + '\n') } catch {} }
const ev = (o) => console.log(JSON.stringify(o))
if (argv.includes('--version')) { console.log('codex-cli 0.152.1-stub'); process.exit(0) }
if (argv[0] === 'login' && argv[1] === 'status') { console.log('Logged in using ChatGPT'); process.exit(0) }
const prompt = readFileSync(0, 'utf8')
const out = argv.includes('-o') ? argv[argv.indexOf('-o') + 1] : null
const sandbox = argv[argv.indexOf('-s') + 1]
// 역할마다 제목 형식이 다르다 — /스토리 (\S+)/ 로 뭉뚱그리면 dev 프롬프트에서 「구현」을 스토리 키로 읽는다(실측)
const story = (/# 적대적 코드 리뷰 — 스토리 (\S+)/.exec(prompt) ?? /# 스토리 구현 — (\S+)/.exec(prompt) ?? /# 자동 수리 [^\n]* — 스토리 (\S+)/.exec(prompt))?.[1] ?? '?'
log('codex ' + sandbox + ' ' + story)
writeFileSync(join(state, 'codex-prompt.txt'), prompt)
// N4/N5 — 벤더가 **실행 중에** 작업 디렉터리에서 무엇을 볼 수 있는지 그대로 기록한다(cat 가능 여부 = 존재 여부)
if (process.env.E2E_WATCH) {
  const seen = {}
  for (const rel of process.env.E2E_WATCH.split(',')) seen[rel] = existsSync(join(process.cwd(), ...rel.split('/')))
  writeFileSync(join(state, 'codex-visible.json'), JSON.stringify(seen))
}
// 격리된 자리에 워커가 **같은 이름의 새 파일**을 만든다 → 복원 충돌(fail-closed 경로 실증)
if (process.env.E2E_CODEX_WRITE) {
  const p = join(process.cwd(), ...process.env.E2E_CODEX_WRITE.split('/'))
  mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, 'WORKER-WROTE-THIS\n')
}
const BT = String.fromCharCode(96)
// 입력 절의 그 줄만 본다 — 「스토리 파일 · diff 파일 · …」 같은 안내 문장에 걸리면 엉뚱한 파일을 읽는다(실측)
const diffLine = prompt.split('\n').find((l) => l.startsWith('- 리뷰 대상 diff'))
const diffFile = diffLine ? diffLine.split(BT)[1] : null
log('diffFile=' + diffFile)
if (diffFile) copyFileSync(join(process.cwd(), diffFile), join(state, 'review-diff.txt'))
if (process.env.E2E_CODEX_HANG === '1') { await new Promise((r) => setTimeout(r, 20000)); process.exit(1) }
if (sandbox === 'workspace-write') {
  // codex dev — 스토리 File List 의 파일을 만들고 스토리를 갱신한다(claude 스텁과 같은 계약)
  const art = join(process.cwd(), '_bmad-output', 'implementation-artifacts')
  const f = join(art, readdirSync(art).filter((n) => n.startsWith(story) && n.endsWith('.md')).sort((a, b) => a.length - b.length)[0])
  let md = readFileSync(f, 'utf8')
  for (const p of [...md.matchAll(new RegExp('^- ' + BT + '([^' + BT + ']+)' + BT, 'gm'))].map((x) => x[1])) {
    mkdirSync(join(process.cwd(), dirname(p)), { recursive: true }); writeFileSync(join(process.cwd(), p), 'export const v = 2\n')
  }
  const { pathToFileURL } = await import('node:url')
  const { writeStoryTests } = await import(pathToFileURL(process.cwd() + '/tools/quality-fixture.mjs').href)
  writeStoryTests(process.cwd(), story, ['src/a.ts'])
  writeFileSync(f, md.replace('- [ ] T1', '- [x] T1').replace(/^Status:\s*\S+/m, 'Status: review') + '\n### Dev Agent Record\n- codex stub dev\n')
  ev({ type: 'thread.started', thread_id: 't' }); ev({ type: 'item.completed', item: { id: 'c1', type: 'file_change', changes: [{ path: 'src/a.ts' }] } })
  ev({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'dev 완료' } })
  ev({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })
  process.exit(0)
}
// 검토 도중 코드가 바뀐 경우(2026-12-25) — break = 시험이 깨지는 코드 · comment = 시험은 그대로 통과
if (process.env.E2E_REVIEW_EDIT) writeFileSync(join(process.cwd(), 'src', 'a.ts'), 'export const v = 1\n' + (process.env.E2E_REVIEW_EDIT === 'break' ? 'export const missingExport = 2\n' : 'export const w = 2\n'))
const decision = process.env.E2E_CODEX_DECISION === '1'
  ? [{ lens: 'auditor', severity: 'medium', kind: 'decision', title: '기간 필터 기본값', file: 'src/a.ts', line: 1, detail: '사람이 정해야 한다', evidence: '-', preExisting: false }]
  : []
// (2026-10-02) 변경 파일 목록 밖 파일의 지적 — title 앞 [다른 스토리 소관: …] 표식(엔진이 소유 스토리로 이관)
if (process.env.E2E_CODEX_PATCH === '1') decision.push({ lens: 'auditor', severity: 'medium', kind: 'patch', title: '빈 값 처리 누락', file: 'src/a.ts', line: 1, detail: '-', evidence: '-', preExisting: false })
const foreign = process.env.E2E_CODEX_FOREIGN === '1'
  ? [{ lens: 'blind', severity: 'high', kind: 'patch', title: '[다른 스토리 소관: src/b.ts] 이웃 화면 정렬이 흔들린다', file: 'src/b.ts', line: 1, detail: '이 스토리 변경이 아니다', evidence: '-', preExisting: false }]
  : []
const json = { summary: '스텁 리뷰', verdict: decision.length + foreign.length ? 'findings' : 'clean', acVerdicts: [{ ac: 'AC-1', status: 'pass', evidence: 'stub' }], findings: [...decision, ...foreign] }
ev({ type: 'thread.started', thread_id: 't1' })
ev({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'cat ' + (diffFile ?? 'x'), exit_code: 0 } })
ev({ type: 'item.completed', item: { id: 'i2', type: 'command_execution', command: 'cat _bmad-output/implementation-artifacts/' + story + '.md', exit_code: 0 } })
// (M6) 실제 리뷰어는 **변경 구현 파일도 연다** — 프롬프트의 「변경 파일」 목록에서 첫 구현 파일을 읽은 것으로 기록.
//      E2E_CODEX_NO_IMPL=1 이면 일부러 열지 않는다(미열람 clean 거부 경로 실증).
const lines = prompt.split('\n')
const fi = lines.findIndex((l) => l.startsWith('- 변경 파일:'))
const changed = fi < 0 ? [] : lines.slice(fi + 1).filter((l) => l.startsWith('  - ')).map((l) => l.slice(4).trim()).filter((x) => !x.endsWith('.md'))
if (process.env.E2E_CODEX_READ_ALL === '1') ev({ type: 'item.completed', item: { id: 'i2c', type: 'command_execution', command: 'cat ' + changed.join(' '), exit_code: 0 } })
else if (changed.length && process.env.E2E_CODEX_NO_IMPL !== '1') ev({ type: 'item.completed', item: { id: 'i2b', type: 'command_execution', command: 'sed -n 1,80p ' + changed[0], exit_code: 0 } })
ev({ type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: JSON.stringify(json) } })
ev({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } })
if (out) writeFileSync(out, JSON.stringify(json))
process.exit(0)
`

// qa 스텁 — E2E_QA_EXIT 로 결과를 고르고, E2E_QA_LEAK=1 이면 stdout 에 자격증명을 흘린다(마스킹 검증용)
const QA_SCRIPT = String.raw`
if (process.env.E2E_QA_LEAK === '1') {
  console.log('env dump: SUPABASE_SERVICE_ROLE_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.PAYLOADPAYLOAD123456.SIGSIGSIGSIG')
  console.log('db: postgres://appuser:hunter2hunter2@db.internal:5432/app')
}
process.exit(Number(process.env.E2E_QA_EXIT || '0'))
`
// 배치 종료 e2e 스모크 — 결과는 E2E_BATCH_EXIT, 로그 마스킹 검증용 누출은 E2E_BATCH_LEAK
const BATCH_E2E_SCRIPT = String.raw`
if (process.env.E2E_BATCH_LEAK === '1') {
  console.log('e2e env: {"api_key":"BATCHJSONSECRET1"}')
  console.log('e2e header: Authorization: Bearer BATCHBEARERTOKEN1')
}
process.exit(Number(process.env.E2E_BATCH_EXIT || '0'))
`
const SECURITY_SCRIPT = String.raw`
console.log('security gate ran')
if (Number(process.env.E2E_SEC_EXIT || '0') !== 0) console.log('FAIL  tests/security/rls.test.ts > 테넌트 격리\nAssertionError: expected 0 rows')
process.exit(Number(process.env.E2E_SEC_EXIT || '0'))
`

const STORY = (key, file, extra = '') => `# Story ${key}\n${extra}\nStatus: ready-for-dev\n\n## Acceptance Criteria\n\n- AC-1 x\n\n## Tasks / Subtasks\n\n- [ ] T1 구현\n\n### File List\n\n- \`${file}\`\n\n## Dev Notes\n\n없음\n`

const fixtures = []
after(() => { for (const T of fixtures) { try { rmSync(T, { recursive: true, force: true }) } catch { /* 잠긴 파일은 OS 가 정리 */ } } })

const PIPELINE_SETTINGS = JSON.stringify({
  permissions: { deny: ['Bash(git commit:*)', 'Bash(git push:*)', 'Bash(git stash:*)', 'Bash(git reset:*)'] },
}, null, 2)

function makeFixture({ scripts = {}, stories = { '2-1-a': 'src/a.ts' }, inbox = null, files = {}, settings = PIPELINE_SETTINGS, binDir = 'bin' } = {}) {
  const T = mkdtempSync(join(tmpdir(), 'engine-e2e-'))
  fixtures.push(T)
  const home = join(T, 'home'), state = join(T, 'state'), bin = join(T, binDir), proj = join(T, 'proj')
  for (const d of [home, state, bin]) mkdirSync(d, { recursive: true })
  writeFileSync(join(bin, 'claude-stub.mjs'), CLAUDE_STUB)
  writeFileSync(join(bin, 'codex-stub.mjs'), CODEX_STUB)
  if (IS_WIN) {
    writeFileSync(join(bin, 'claude.cmd'), '@echo off\r\nnode "%~dp0claude-stub.mjs" %*\r\n')
    writeFileSync(join(bin, 'codex.cmd'), '@echo off\r\nnode "%~dp0codex-stub.mjs" %*\r\n')
  } else {
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec node "${join(bin, 'claude-stub.mjs')}" "$@"\n`, { mode: 0o755 })
    writeFileSync(join(bin, 'codex'), `#!/bin/sh\nexec node "${join(bin, 'codex-stub.mjs')}" "$@"\n`, { mode: 0o755 })
  }
  const origin = join(T, 'origin.git')
  ok(git(T, ['init', '-q', '--bare', origin]), 'bare')
  ok(git(T, ['clone', '-q', origin, proj]), 'clone')
  for (const [k, v] of [['user.email', 'e2e@test'], ['user.name', 'e2e'], ['core.autocrlf', 'false']]) ok(git(proj, ['config', k, v]), 'cfg')
  const art = join(proj, '_bmad-output', 'implementation-artifacts')
  mkdirSync(join(art, 'auto-pipeline-logs'), { recursive: true })
  mkdirSync(join(proj, 'tools'), { recursive: true })
  mkdirSync(join(proj, 'src'), { recursive: true })
  writeFileSync(join(proj, 'package.json'), JSON.stringify({
    name: 'fx', type: 'module',
    scripts: { qa: 'node tools/qa.mjs', typecheck: 'node -e 0', lint: 'node -e 0', test: 'node -e 0', ...scripts },
  }, null, 2))
  writeFileSync(join(proj, 'tools', 'qa.mjs'), QA_SCRIPT)
  writeFileSync(join(proj, 'tools', 'security.mjs'), SECURITY_SCRIPT)
  writeFileSync(join(proj, 'tools', 'batch-e2e.mjs'), BATCH_E2E_SCRIPT)
  writeFileSync(join(proj, 'src', 'keep.ts'), 'export const keep = 1\n')
  writeFileSync(join(proj, '.gitignore'), 'node_modules\n')
  // (N2) nested 워커의 commit/push deny 설정 — 없으면 엔진이 시작조차 하지 않는다(fail-closed).
  if (settings !== null) {
    mkdirSync(join(proj, '.claude'), { recursive: true })
    writeFileSync(join(proj, '.claude', 'pipeline-settings.json'), settings)
  }
  for (const [p, body] of Object.entries(files)) { mkdirSync(join(proj, dirname(p)), { recursive: true }); writeFileSync(join(proj, p), body) }
  const sprint = ['last_updated: 2026-09-01', 'development_status:', ...Object.keys(stories).map((k) => `  ${k}: ready-for-dev`)].join('\n') + '\n'
  for (const [k, f] of Object.entries(stories)) writeFileSync(join(art, `${k}.md`), typeof f === 'string' ? STORY(k, f) : STORY(k, f.file, f.extra))
  writeFileSync(join(art, 'sprint-status.yaml'), sprint)
  writeFileSync(join(art, 'deferred-work.md'), '# Deferred\n')
  if (inbox !== null) writeFileSync(join(art, 'DECISIONS-INBOX.md'), inbox)
  setupStrictQualityFixture(proj)
  ok(git(proj, ['add', '-A']), 'add')
  ok(git(proj, ['commit', '-q', '-m', 'init']), 'commit')
  ok(git(proj, ['push', '-q', 'origin', 'HEAD:main']), 'push')
  ok(git(proj, ['branch', '-q', '-M', 'main']), 'branch')
  return { T, home, state, bin, proj, art }
}

/** 엔진 실행 인자 — runEngine(끝까지)과 도중에 죽이는 시험이 같이 쓴다 */
function engineCall(fx, { args = [], env = {}, cwd = null, stories = '2-1-a', timeoutMin = '5' } = {}) {
  const tmp = join(fx.T, 'tmp'); mkdirSync(tmp, { recursive: true }) // 자식의 os.tmpdir() — 진짜 민감 파일 보관함을 쓰지 않게
  return [process.execPath, [
    ENGINE, '--stories', stories, '--stage-timeout-min', timeoutMin, '--wait-auth-min', '0', ...args,
  ], {
    cwd: cwd ?? fx.proj, encoding: 'utf8', timeout: 180_000, maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, USERPROFILE: fx.home, HOME: fx.home, E2E_STATE: fx.state,
      CLAUDE_BIN: join(fx.bin, IS_WIN ? 'claude.cmd' : 'claude'), CODEX_BIN: join(fx.bin, IS_WIN ? 'codex.cmd' : 'codex'),
      PIPELINE_NTFY_TOPIC: 'off', AUTO_CODEX_ALLOW_CWD: '1', E2E_REAL_GIT: REAL_GIT,
      E2E_DEV_ACTION: 'normal', E2E_QA_EXIT: '0', E2E_QA_LEAK: '', E2E_SEC_EXIT: '0', E2E_CLAUDE_401: '', E2E_CODEX_DECISION: '',
      E2E_BATCH_EXIT: '0', E2E_BATCH_LEAK: '', E2E_WATCH: '', E2E_CODEX_WRITE: '',
      E2E_DUMP_ENV: '',
      E2E_CODEX_NO_IMPL: '',
      E2E_CODEX_FOREIGN: '',
      E2E_CLAUDE_FOREIGN: '',
      E2E_REVIEW_EDIT: '', E2E_CODEX_PATCH: '', E2E_REPAIR_FIX: '', E2E_REPAIR_EXTRA: '', E2E_CODEX_READ_ALL: '',
      ...env,
    },
  }]
}
function runEngine(fx, opts) {
  const r = spawnSync(...engineCall(fx, opts))
  const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '')
  return {
    status: r.status,
    out: `${r.stdout ?? ''}\n${r.stderr ?? ''}`,
    calls: read(join(fx.state, 'stub-calls.log')),
    prompt: read(join(fx.state, 'codex-prompt.txt')),
    reviewDiff: read(join(fx.state, 'review-diff.txt')),
    visible: () => JSON.parse(read(join(fx.state, 'codex-visible.json')) || 'null'),
    log: (name) => read(join(fx.art, 'auto-pipeline-logs', name)),
    manifest: (story) => JSON.parse(read(join(fx.art, 'auto-pipeline-logs', `${story}-verification.json`)) || 'null'),
    envDump: () => JSON.parse(read(join(fx.state, 'worker-env.json')) || 'null'),
  }
}
/** 진짜 git 절대경로 — shim 우회 시나리오(N2)에서 워커 스텁이 직접 부른다. */
const REAL_GIT = (() => {
  const r = spawnSync(IS_WIN ? 'where' : 'which', ['git'], { encoding: 'utf8' })
  const lines = String(r.stdout ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  return lines.find((l) => /\.exe$/i.test(l)) ?? lines[0] ?? ''
})()
const originHeads = (proj) => git(proj, ['ls-remote', '--heads', 'origin']).stdout.trim().split(/\r?\n/).filter(Boolean).map((l) => l.split('\t')[1])
const commitsAhead = (proj) => git(proj, ['log', '--oneline', 'main..HEAD']).stdout.trim().split('\n').filter(Boolean)

// ── 1 · 2 — 민감 파일은 리뷰 입력에 실리지 않는다 ────────────────────────────────────────────
describe('[engine-e2e][#1] 추적된 민감 파일은 리뷰 diff·변경 파일 목록 어디에도 없다', { timeout: 180_000 }, () => {
  it('.env.production · secrets/app.pem 을 고쳐도 diff 에는 코드만 실린다', () => {
    const fx = makeFixture({ files: { '.env.production': 'DB_PASSWORD=OLD\n', 'secrets/app.pem': '-----BEGIN PRIVATE KEY-----\nOLD\n-----END PRIVATE KEY-----\n' } })
    const r = runEngine(fx, { args: ['--stages', 'dev,review', '--review-model', 'codex'], env: { E2E_DEV_ACTION: 'sensitive' } })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.match(r.reviewDiff, /^diff --git a\/src\/a\.ts b\/src\/a\.ts$/m, '코드 변경은 실려야 한다(과잉 제외도 결함)')
    assert.match(r.reviewDiff, /^\+export const v = 1/m, '본문까지 실려야 한다')
    assert.ok(!r.reviewDiff.includes('PROD_SECRET_VALUE_XYZ'), '.env 본문이 실렸다')
    assert.ok(!r.reviewDiff.includes('LEAKED_PEM_BODY_XYZ'), 'PEM 본문이 실렸다')
    assert.ok(!r.reviewDiff.includes('.env.production'), '.env 파일 섹션이 남았다')
    assert.ok(!r.reviewDiff.includes('secrets/app.pem'), 'pem 파일 섹션이 남았다')
    // 프롬프트의 「변경 파일」 목록에도 없다
    const list = r.prompt.slice(r.prompt.indexOf('- 변경 파일:'), r.prompt.indexOf('## 방법'))
    assert.match(list, /src\/a\.ts/)
    assert.ok(!list.includes('.env.production') && !list.includes('app.pem'), list)
  })
})

describe('[engine-e2e][#2] baseline 폴백 diff 도 마스킹된다 — 최종 diff 에 원문 0건', { timeout: 180_000 }, () => {
  it('워킹트리가 clean 이라 baseline..HEAD 로 떨어져도 sk-…·postgres://u:p@ 가 남지 않는다', () => {
    const fx = makeFixture()
    const base = git(fx.proj, ['rev-parse', 'HEAD']).stdout.trim()
    // 이미 커밋된 라운드(재검수) 재현 — 코드 파일에 자격증명이 섞여 커밋됐고, 민감 파일도 함께 추적됐다
    writeFileSync(join(fx.proj, 'src', 'a.ts'), [
      'export const key = "sk-abcdefghijklmnopqrstuvwx1234"',
      'export const db = "postgres://appuser:hunter2hunter2@db.internal:5432/app"',
      '',
    ].join('\n'))
    mkdirSync(join(fx.proj, 'secrets'), { recursive: true })
    writeFileSync(join(fx.proj, 'secrets', 'app.pem'), '-----BEGIN PRIVATE KEY-----\nLEAKED_PEM_BODY_XYZ\n-----END PRIVATE KEY-----\n')
    const md = join(fx.art, '2-1-a.md')
    writeFileSync(md, readFileSync(md, 'utf8').replace('# Story 2-1-a', `# Story 2-1-a\nbaseline_commit: ${base}`))
    ok(git(fx.proj, ['add', '-A']), 'add')
    ok(git(fx.proj, ['commit', '-q', '-m', 'round 1']), 'commit')
    const r = runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex'] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.match(r.prompt, /\.\.HEAD/, 'baseline 폴백 경로여야 한다')
    assert.match(r.reviewDiff, /\*\*\*REDACTED\*\*\*/)
    for (const raw of ['sk-abcdefghijklmnopqrstuvwx1234', 'hunter2hunter2', 'LEAKED_PEM_BODY_XYZ']) {
      assert.ok(!r.reviewDiff.includes(raw), `원문 유출: ${raw}`)
    }
    assert.ok(!/\bsk-[A-Za-z0-9]{20,}/.test(r.reviewDiff), '정규식 스윕: 마스킹되지 않은 키 형태가 남았다')
  })
})

// ── 2026-11-15 1-193 실사고 — 기록 정리 스토리가 baseline_commit 없이 만들어져 리뷰 대상 0(exit 4)이 매 슬롯 반복 ──────────
describe('[engine-e2e][기준점 없음] baseline_commit 이 없으면 스토리 파일을 처음 추가한 커밋의 부모부터 리뷰한다 · 문서 전용 변경도 리뷰 대상', { timeout: 180_000 }, () => {
  it('워킹트리 clean + baseline 없음 + 바뀐 파일이 스토리 md·deferred-work·sprint-status 뿐 → 그 문서 diff 가 codex 리뷰로 간다', () => {
    const fx = makeFixture({ stories: {} })
    // 스토리 등재 + 기록 정리 작업이 이미 커밋됐다(STOP 잔여물 보존 커밋과 같은 모양) — frontmatter 에 baseline_commit 이 없다
    writeFileSync(join(fx.art, '2-1-a.md'), STORY('2-1-a', '_bmad-output/implementation-artifacts/deferred-work.md').replace('Status: ready-for-dev', 'Status: review'))
    writeFileSync(join(fx.art, 'sprint-status.yaml'), 'last_updated: 2026-11-15\ndevelopment_status:\n  2-1-a: review\n')
    writeFileSync(join(fx.art, 'deferred-work.md'), '# Deferred\n\n- ~~이미 고친 줄~~ — ✅ 해소(2026-11-15 · Story 2-1-a)\n')
    writeFileSync(join(fx.art, 'auto-pipeline-logs', 'run-summary.log'), 'ledger only\n')
    ok(git(fx.proj, ['add', '-A']), 'add')
    ok(git(fx.proj, ['commit', '-q', '-m', 'STOP 잔여물 보존 — 2-1-a']), 'commit')
    const r = runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex'] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.match(r.out, /baseline_commit 없음 — 스토리 파일을 처음 추가한 커밋\([0-9a-f]{7}\)의 부모 [0-9a-f]{7} 를 기준점으로 쓴다/)
    assert.match(r.prompt, /\.\.HEAD/, 'baseline 폴백 경로여야 한다')
    // 커밋된 라운드의 공용 기록 문서는 본문 대신 「직접 열어 확인」 표식으로 간다(73f15b9) — 그래도 리뷰 대상에서 빠지지 않는다
    assert.match(r.reviewDiff, /\[공용 기록 문서 — [^\]]*직접 열어 확인: _bmad-output\/implementation-artifacts\/deferred-work\.md\]/)
    assert.match(r.reviewDiff, /^diff --git a\/_bmad-output\/implementation-artifacts\/2-1-a\.md /m)
    // 공용 기록 문서는 파일별 필수 열람이 아니다(Claude 리뷰 required 와 같은 규칙) — 스토리·diff 만 연 clean 이 통과한다
    assert.ok(!/변경 구현 파일\(\d+건 중 0건 열람\)/.test(r.out), r.out.slice(-1500))
    assert.ok(!r.reviewDiff.includes('ledger only'), '엔진 장부(auto-pipeline-logs)는 계속 리뷰 밖')
    assert.ok(!/리뷰 대상 diff 가 비어/.test(r.out))
  })
})

// ── 2026-12-17 BarosBid 2-5 R9 실사고 — 구현이 STOP 보존 커밋으로 먼저 커밋되고 워킹트리엔 문서만 남아 리뷰가 문서 3개만 봤다 ──
describe('[engine-e2e][문서만 남은 워킹트리] 구현이 이미 커밋됐으면 baseline 부터 워킹트리까지 리뷰한다', { timeout: 180_000 }, () => {
  it('src/a.ts 는 커밋 · 스토리 md 만 미커밋 → 리뷰 diff·변경 파일에 src/a.ts 와 미커밋 문서 변경이 함께 실린다', () => {
    const fx = makeFixture()
    const base = git(fx.proj, ['rev-parse', 'HEAD']).stdout.trim()
    writeFileSync(join(fx.proj, 'src', 'a.ts'), 'export const committedImpl = 9\n')
    const md = join(fx.art, '2-1-a.md')
    writeFileSync(md, readFileSync(md, 'utf8').replace('# Story 2-1-a', `# Story 2-1-a\nbaseline_commit: ${base}`).replace('- [ ] T1', '- [x] T1'))
    // 마감 재검수 = 구현·검사를 이미 통과한 스토리(2026-12-25) — 통과 기록이 없으면 이제 보존 커밋의 코드를 다시 검사해 시험 없는 a.ts 가 RED 다
    writeFileSync(join(fx.art, 'auto-pipeline-logs', 'state.json'), JSON.stringify({ done: { '2-1-a::dev': '2026-12-17T00:00:00.000Z', '2-1-a::qa': '2026-12-17T00:00:00.000Z' } }))
    ok(git(fx.proj, ['add', '-A']), 'add')
    ok(git(fx.proj, ['commit', '-q', '-m', 'STOP 잔여물 보존 — 2-1-a 회수']), 'commit')
    writeFileSync(md, readFileSync(md, 'utf8') + '\nDIRTY_DOC_NOTE\n') // 재계획·기록이 남긴 미커밋 문서
    const r = runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex'] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.match(r.reviewDiff, /^diff --git a\/src\/a\.ts b\/src\/a\.ts$/m, '커밋된 구현이 리뷰 diff 에서 빠졌다')
    assert.match(r.reviewDiff, /^\+export const committedImpl = 9/m)
    assert.ok(r.reviewDiff.includes('DIRTY_DOC_NOTE'), '미커밋 문서 변경도 함께 실려야 한다')
    const list = r.prompt.slice(r.prompt.indexOf('- 변경 파일:'), r.prompt.indexOf('## 방법'))
    assert.match(list, /src\/a\.ts/)
    assert.match(r.log('run-summary.log'), /워킹트리에 문서만 남음 — 구현이 이미 커밋된 라운드로 보고/)
  })
})

// ── 리뷰 diff 범위(2026-10-02 5-18·4-18 오귀속 실사고) — 같은 갈래의 다른 활성 스토리 소유 파일은 리뷰 범위 밖 ──────────
describe('[engine-e2e][범위] baseline..HEAD 에 섞인 다른 활성 스토리의 File List 파일은 리뷰 diff 에서 빠진다', { timeout: 180_000 }, () => {
  const setup = () => {
    const fx = makeFixture({ stories: { '2-1-a': 'src/a.ts', '2-2-b': 'src/b.ts' } }) // 둘 다 ready-for-dev = 활성
    const base = git(fx.proj, ['rev-parse', 'HEAD']).stdout.trim()
    writeFileSync(join(fx.proj, 'src', 'a.ts'), 'export const a = 2\n') // 이 스토리 File List
    writeFileSync(join(fx.proj, 'src', 'b.ts'), 'export const b = 2\n') // 다른 활성 스토리(2-2-b) File List
    writeFileSync(join(fx.proj, 'src', 'c.ts'), 'export const c = 2\n') // 소유 불분명 — 남긴다
    const md = join(fx.art, '2-1-a.md')
    writeFileSync(md, readFileSync(md, 'utf8').replace('# Story 2-1-a', `# Story 2-1-a\nbaseline_commit: ${base}`).replace('- [ ] T1', '- [x] T1')) // 구현 라운드 뒤 = 기계 Task 완료(마감 리뷰 편성 조건 · 2026-12-16)
    ok(git(fx.proj, ['add', '-A']), 'add')
    ok(git(fx.proj, ['commit', '-q', '-m', 'round 1 + 이웃 스토리 잔여물']), 'commit')
    return fx
  }
  it('자기 File List·미소유 파일은 남고 2-2-b 소유 파일은 표식 한 줄로만 남는다 · 지시문에 제외 목록과 표식 규칙', () => {
    const fx = setup()
    const r = runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex'] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.match(r.reviewDiff, /^diff --git a\/src\/a\.ts b\/src\/a\.ts$/m)
    // 커밋된 라운드(baseline..HEAD)는 자기 File List 로 한정 — 소유 불분명 파일도 표식만(2026-11-12 7-23 · 251파일 → 열람 근거 5/251)
    assert.ok(!/^diff --git a\/src\/c\.ts/m.test(r.reviewDiff), '커밋된 라운드에서 File List 밖 파일 본문이 실렸다')
    assert.match(r.reviewDiff, /\[리뷰 범위 밖 — 커밋된 라운드: File List 밖 1건 · 다른 활성 스토리 소유 1건 본문 생략\]/)
    assert.match(r.log('run-summary.log'), /커밋된 라운드 — 이 스토리 File List 밖 1건 범위 제외\(src\/c\.ts\)/)
    assert.ok(!/^diff --git a\/src\/b\.ts/m.test(r.reviewDiff), '다른 활성 스토리 소유 파일 본문이 실렸다')
    assert.ok(!r.reviewDiff.includes('export const b = 2'), '다른 스토리 본문이 실렸다')
    const list = r.prompt.slice(r.prompt.indexOf('- 변경 파일:'), r.prompt.indexOf('## 방법'))
    assert.ok(!list.includes('src/b.ts'), list)
    assert.match(r.prompt, /\[다른 스토리 소관: <경로>\]/)
    assert.match(r.prompt, /제외된 파일 목록: src\/b\.ts\(2-2-b\)/)
    assert.match(r.log('run-summary.log'), /리뷰 범위 밖 1건 — 다른 활성 스토리 소유: src\/b\.ts\(2-2-b\)/)
  })
  // 2026-11-12 7-23 후속 — 덤프에 표식 줄 수백 개 + 공용 기록 문서 본문이 남아 343KB(검토자가 Read 못 함 → 열람 근거 5/6)
  it('커밋된 라운드 덤프 = 범위 안 경로만(pathspec) · 한글 이름 이웃 파일 본문 0 · 공용 기록 문서는 표식만', () => {
    const fx = makeFixture({ stories: { '2-1-a': 'src/a.ts', '2-2-b': 'src/b.ts' } })
    const base = git(fx.proj, ['rev-parse', 'HEAD']).stdout.trim()
    writeFileSync(join(fx.proj, 'src', 'a.ts'), 'export const a = 2\n')
    writeFileSync(join(fx.art, '9-9-한글-이웃-스토리.md'), '# 이웃\n\nKOREAN_NEIGHBOR_BODY\n') // 소유 불분명 · 한글 경로
    writeFileSync(join(fx.art, 'deferred-work.md'), '# Deferred\n\nOTHER_STORY_LEDGER_LINE\n') // 공용 기록 문서(File List 에 있음)
    const md = join(fx.art, '2-1-a.md')
    writeFileSync(md, readFileSync(md, 'utf8')
      .replace('# Story 2-1-a', `# Story 2-1-a\nbaseline_commit: ${base}`)
      .replace('- `src/a.ts`', '- `src/a.ts`\n- `_bmad-output/implementation-artifacts/deferred-work.md`'))
    ok(git(fx.proj, ['add', '-A']), 'add')
    ok(git(fx.proj, ['commit', '-q', '-m', 'round 1 + 이웃']), 'commit')
    const r = runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex'] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.match(r.reviewDiff, /^diff --git a\/src\/a\.ts b\/src\/a\.ts$/m)
    assert.ok(!r.reviewDiff.includes('KOREAN_NEIGHBOR_BODY'), '한글 경로 이웃 파일 본문이 덤프에 실렸다')
    assert.ok(!r.reviewDiff.includes('OTHER_STORY_LEDGER_LINE'), '공용 기록 문서 본문이 덤프에 실렸다')
    assert.match(r.reviewDiff, /\[공용 기록 문서 — 커밋된 라운드라 .*: _bmad-output\/implementation-artifacts\/deferred-work\.md\]/)
    assert.ok(!/^diff --git .*deferred-work\.md/m.test(r.reviewDiff))
  })
  it('리뷰어가 [다른 스토리 소관] 지적(high)을 내면 이 스토리 Patch 로 세지 않고 닫아 deferred-work 로 이관 → done', () => {
    const fx = setup()
    const r = runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex'], env: { E2E_CODEX_FOREIGN: '1' } })
    assert.equal(r.status, 0, r.out.slice(-2000))
    const md = readFileSync(join(fx.art, '2-1-a.md'), 'utf8')
    assert.match(md, /^- \[x\] ~~\[Review\]\[Patch\]\[high\] \[다른 스토리 소관: src\/b\.ts\] 이웃 화면 정렬이 흔들린다.*~~ — ⏭️ 다른 스토리 소관: src\/b\.ts\(이관 · 소유 2-2-b · \d{4}-\d{2}-\d{2}\)$/m)
    // 리뷰 적용 단계의 전이(기계 Task 완료 상태 · 미완 체크칸이 남으면 review 유지 — 2026-12-16)
    assert.match(r.log('run-summary.log'), /\[2-1-a\]\[CODEX\]\[REVIEW\] 기재 완료 — decision 0 · patch 0\(high 0\) .*→ status=done/)
    assert.match(r.log('run-summary.log'), /다른 스토리 소관 1건 — 이 스토리 Patch 로 세지 않고 소유 스토리로 이관\(src\/b\.ts→2-2-b\)/)
    const dw = readFileSync(join(fx.art, 'deferred-work.md'), 'utf8')
    assert.match(dw, /^## Deferred from: Codex code review of 2-1-a \(\d{4}-\d{2}-\d{2}\) — 다른 스토리 소관\(소유 = 2-2-b\)$/m)
    assert.match(dw, /이웃 화면 정렬이 흔들린다.* — ⏭️ 다른 스토리 소관\(소유 = 2-2-b · 출처 2-1-a .* ⚠ high\/이월 금지 5범주/)
    assert.equal(r.manifest('2-1-a')?.review?.counts?.high, 0, '다른 스토리 소관 high 가 이 스토리 high 로 세어졌다')
  })
  it('claude(bmad-code-review) 경로 — 지시문에 표식 규칙·제외 목록 · 표식 줄을 닫아 이관하고 남은 지적 0 이면 done 전이', () => {
    const fx = setup()
    const r = runEngine(fx, { args: ['--stages', 'review', '--dev-model', 'codex:dev-m'], env: { E2E_CLAUDE_TRACE: '1', E2E_CLAUDE_FOREIGN: '1' } })
    assert.ok(/^review 2-1-a$/m.test(r.calls), r.out.slice(-2000))
    const prompt = readFileSync(join(fx.state, 'claude-review-prompt.txt'), 'utf8')
    assert.match(prompt, /\[다른 스토리 소관: <경로>\]/)
    assert.match(prompt, /제외된 파일 목록: src\/b\.ts\(2-2-b\)/)
    assert.ok(!/REVIEW_INPUTS_JSON:.*src\/b\.ts/.test(prompt), '제외 파일이 필수 열람 목록에 남았다')
    assert.ok(!/REVIEW_INPUTS_JSON:.*src\/c\.ts/.test(prompt), '커밋된 라운드의 File List 밖 파일이 필수 열람 목록에 남았다(2026-11-12 7-23 5/251)')
    const md = readFileSync(join(fx.art, '2-1-a.md'), 'utf8')
    assert.match(md, /^- \[x\] ~~\[Review\]\[Patch\]\[medium\] \[다른 스토리 소관: src\/b\.ts\] 이웃 화면 정렬 .*~~ — ⏭️ 다른 스토리 소관: src\/b\.ts\(이관 · 소유 2-2-b · \d{4}-\d{2}-\d{2}\)$/m)
    assert.match(readFileSync(join(fx.art, 'deferred-work.md'), 'utf8'), /^## Deferred from: bmad-code-review of 2-1-a \(\d{4}-\d{2}-\d{2}\) — 다른 스토리 소관\(소유 = 2-2-b\)$/m)
    assert.match(r.log('run-summary.log'), /다른 스토리 소관 이관 뒤 열린 findings 0 ⇒ done/)
  })
})

// ── 2026-12-23 BarosOne 21-1 — 구현자 기록 누락을 사용량 한도(exit 5)로 다뤄 12회 반복 ──────────────────────────────
describe('[engine-e2e][구현자 기록] 기록 누락은 한도가 아니다 — 되살리지 않고, 다시 구현하거나 그 스토리만 멈춘다', { timeout: 300_000 }, () => {
  const setup = ({ log = '', state = null, codex = true, files = {} } = {}) => {
    const fx = makeFixture({ stories: { '2-1-a': 'src/a.ts', '2-2-b': 'src/b.ts' } })
    const base = git(fx.proj, ['rev-parse', 'HEAD']).stdout.trim()
    for (const [k, f] of [['2-1-a', 'a'], ['2-2-b', 'b']]) {
      writeFileSync(join(fx.proj, 'src', `${f}.ts`), `export const ${f} = 2\n`)
      const md = join(fx.art, `${k}.md`)
      writeFileSync(md, readFileSync(md, 'utf8').replace(`# Story ${k}`, `# Story ${k}\nbaseline_commit: ${base}`).replace('- [ ] T1', '- [x] T1').replace('Status: ready-for-dev', 'Status: review'))
    }
    const logs = join(fx.art, 'auto-pipeline-logs')
    writeFileSync(join(logs, 'run-summary.log'), log)
    for (const [n, body] of Object.entries(files)) writeFileSync(join(logs, n), body)
    if (state) writeFileSync(join(logs, 'state.json'), JSON.stringify(state))
    ok(git(fx.proj, ['add', '-A']), 'add')
    ok(git(fx.proj, ['commit', '-q', '-m', 'round 1']), 'commit')
    const p = join(fx.T, 'routing.json')
    writeFileSync(p, JSON.stringify({ modelPolicy: { enabled: true }, providers: { claude: { enabled: true, max: 3 }, codex: { enabled: codex, max: 1, roles: ['review'] } } }))
    return { fx, args: ['--routing-config', p, '--model-state-dir', fx.state, '--batch-kind', 'closeout', '--stages', 'review', '--review-model', 'codex', '--force'] }
  }
  const known = (k) => ({ done: { [`${k}::dev`]: '2026-12-16T00:00:00.000Z' }, workers: { [`${k}::dev`]: { model: 'opus', provider: 'claude', at: '2026-12-16T00:00:00.000Z' } } })
  // 21-1 실물 모양: 구현 워커 exit 0 직후 커밋 가드가 멈춰 state.json 의 구현자 칸이 비었다
  const LOG = (k) => [
    `[2026-12-16T22:41:29.600Z] → [${k}] dev (model=opus, perm=acceptEdits)`,
    `[2026-12-16T22:41:29.600Z] [${k}][CLAUDE][DEV] start model=opus cwd=C:\\Projects\\x`,
    `[2026-12-16T23:42:39.183Z]    exit=0 log=C:\\Projects\\x\\auto-pipeline-logs\\${k}-dev.log`,
    `[2026-12-16T23:42:41.373Z] ✖ COMMIT GUARD STOP — [${k}] dev: 원격 ref 가 실행 전후로 달라졌다. log=C:\\Projects\\x\\auto-pipeline-logs\\${k}-dev.log`, ''].join('\n')
  it('근거가 어디에도 없으면 exit 1 · provenance-missing 으로 그 스토리만 멈추고 같은 배치의 다른 스토리는 검토한다 · 구현자를 채우지 않는다', () => {
    const { fx, args } = setup({ state: known('2-2-b') })
    const r = runEngine(fx, { args, stories: '2-1-a,2-2-b' })
    assert.equal(r.status, 1, r.out.slice(-3000))
    const info = JSON.parse(r.log('exit-info.json'))
    assert.deepEqual([info.code, info.kind, info.story, info.why], [1, 'provenance-missing', '2-1-a', 'missing implementation provenance'])
    assert.match(r.out, /⏸ \[2-1-a\] review: 실제 구현자 모델 기록이 없어/)
    assert.doesNotMatch(r.calls, /codex read-only 2-1-a/)
    assert.match(r.calls, /codex read-only 2-2-b/, '다른 스토리까지 멈췄다')
    assert.equal(JSON.parse(r.log('state.json')).workers?.['2-1-a::dev'], undefined, '구현자를 추측해 채웠다')
  })
  it('실행 일지의 구현 exit 0 · 옛 감시자가 채운 기록 · 옛 매니페스트는 구현자 증거가 아니다 — 검토하지 않고 보류한다', () => {
    const restored = known('2-1-a'); restored.workers['2-1-a::dev'].provenance = 'watchdog-restore'
    const man = JSON.stringify({ workers: { dev: { provider: 'claude', model: 'opus' } } })
    for (const [why, o] of Object.entries({ 일지: { log: LOG('2-1-a') }, 감시자: { state: restored }, 매니페스트: { files: { '2-1-a-verification.json': man } } })) {
      const { fx, args } = setup(o)
      const r = runEngine(fx, { args })
      assert.equal(r.status, 1, why + r.out.slice(-3000))
      assert.equal(JSON.parse(r.log('exit-info.json')).kind, 'provenance-missing', why)
      assert.doesNotMatch(r.calls, /codex read-only 2-1-a/, why)
    }
  })
  it('구현 단계가 든 배치 — 복원된 기록뿐이면 dev 를 건너뛰지 않고 다시 구현해 진짜 기록을 남긴다', () => {
    const restored = known('2-1-a'); restored.workers['2-1-a::dev'].provenance = 'watchdog-restore'
    const { fx, args } = setup({ state: restored })
    const r = runEngine(fx, { args: args.filter((a) => a !== '--force').map((a) => (a === 'review' ? 'dev,review' : a)) })
    assert.match(r.calls, /^dev 2-1-a$/m, r.out.slice(-3000))
    assert.equal(JSON.parse(r.log('state.json')).workers['2-1-a::dev'].provenance, undefined)
  })
  it('보류한 스토리의 변경이 작업 트리에 남아 있으면 다음 스토리로 가지 않는다', () => {
    const { fx, args } = setup({ state: known('2-2-b') })
    writeFileSync(join(fx.proj, 'src', 'a.ts'), 'export const a = 3 // 검토 안 된 변경\n')
    const r = runEngine(fx, { args, stories: '2-1-a,2-2-b' })
    assert.equal(r.status, 1, r.out.slice(-3000))
    assert.match(r.out, /배치를 여기서 멈춘다.*안 돈 스토리: 2-2-b/)
    assert.doesNotMatch(r.calls, /codex read-only 2-2-b/)
  })
  it('CLI 기본 모델로 구현한 기록(model 빈칸 · provider 있음)도 증거다 — 라우팅을 켜든 끄든 다른 제공자가 검토하고 교차 검토가 성립한다', () => {
    const state = known('2-1-a'); state.workers['2-1-a::dev'].model = ''
    for (const routed of [true, false]) {
      const { fx, args } = setup({ state })
      const r = runEngine(fx, { args: routed ? args : ['--stages', 'review', '--review-model', 'codex', '--force'] })
      assert.match(r.calls, /codex read-only 2-1-a/, r.out.slice(-3000))
      const m = r.manifest('2-1-a')
      assert.deepEqual([m.workers.dev?.provider, m.completion.criteria.find((c) => c.id === 'T6').result], ['claude', 'pass'], `라우팅 ${routed}`)
    }
  })
  it('진짜 막힘(가용한 검토 모델 없음)은 종전대로 exit 5 · routing-blocked', () => {
    const { fx, args } = setup({ state: known('2-1-a'), codex: false })
    const r = runEngine(fx, { args })
    assert.equal(r.status, 5, r.out.slice(-3000))
    assert.equal(JSON.parse(r.log('exit-info.json')).kind, 'routing-blocked')
  })
})

// ── 2026-12-23 Baroos 9-8 — PC 과부하로 시험 일꾼이 못 떠 종료 1 → 고칠 코드가 없는데 수리 예산을 썼다 ──────────────────────
describe('[engine-e2e][환경 실패] 시험 일꾼이 못 뜬 것은 코드 실패가 아니다 — 수리 없이 다시 검사하고, 상한이면 그 스토리만 남긴다', { timeout: 600_000 }, () => {
  // unit·coverage 관문 = E2E_POOL 의 횟수만큼 vitest 일꾼 오류를 낸 뒤 진짜 시험을 돈다
  const POOL = String.raw`
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
const o = JSON.parse(process.env.E2E_POOL), counter = join(process.env.E2E_STATE, 'pool-count')
const n = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0
writeFileSync(counter, String(n + 1))
if (n < o.fail) {
  console.log(' RUN  v4.1.10 ' + process.cwd() + '\n ✓ tests/other.test.ts > 다른 시험 1ms\n\n Test Files  ' + (o.mixed ? '1 failed | 1 passed (2)' : '1 passed (1)') + '\n      Tests  ' + (o.mixed ? '1 failed | 1 passed (2)' : '1 passed (1)') + '\n     Errors  1 error\n')
  console.error('Vitest caught 1 unhandled error during the test run.\n\nError: [vitest-pool]: Failed to start forks worker for test files ' + process.cwd().replace(/\\/g, '/') + '/tests/2-1-a.test.mjs.\n\nCaused by: Error: [vitest-pool-runner]: Timeout waiting for worker to respond\n')
  process.exit(1)
}
const r = spawnSync(process.execPath, ['tools/fixture-coverage.mjs'], { stdio: 'inherit' })
if (o.evidence !== false) console.log(' ✓ tests/2-1-a.test.mjs > 못 돌았던 시험 1ms')
process.exit(r.status ?? 1)
`
  const run = (pool, { stories = '2-1-a', retries = null, on = null } = {}) => {
    const fx = on ?? makeFixture({ stories: { '2-1-a': 'src/a.ts', '2-2-b': 'src/b.ts' } })
    if (!on) {
      writeFileSync(join(fx.proj, 'tools', 'pool-fixture.mjs'), POOL)
      const pkg = JSON.parse(readFileSync(join(fx.proj, 'package.json'), 'utf8'))
      pkg.scripts['test:affected'] = pkg.scripts.coverage = 'node tools/pool-fixture.mjs'
      writeFileSync(join(fx.proj, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
      ok(git(fx.proj, ['add', '-A']), 'add'); ok(git(fx.proj, ['commit', '-q', '-m', 'pool']), 'commit')
    }
    const cfg = join(fx.T, 'cfg.json')
    writeFileSync(cfg, JSON.stringify({ quality: { environmentRetryWaitSec: 0, ...(retries === null ? {} : { environmentRetries: retries }) } }))
    const r = runEngine(fx, { stories, args: ['--stages', 'dev', '--auto-repair', '3', '--routing-config', cfg], env: { E2E_POOL: JSON.stringify(pool) } })
    return { fx, r, m: r.manifest('2-1-a'), runs: Number(readFileSync(join(fx.state, 'pool-count'), 'utf8')), info: () => JSON.parse(r.log('exit-info.json')), state: JSON.parse(r.log('state.json') || '{}') }
  }
  it('일꾼 오류만 — 같은 검사를 다시 해서 못 돌았던 파일까지 통과하면 완료 · 수리 0회 · 같은 원인 0회', () => {
    const { r, m, runs, state } = run({ fail: 1 })
    assert.equal(r.status, 0, r.out.slice(-3000))
    assert.equal(runs, 2)
    assert.match(r.out, /\[QUALITY\]\[ENV\] 시험 일꾼이 뜨지 못함.*\(1\/2\).*못 돈 파일: tests\/2-1-a\.test\.mjs/)
    assert.doesNotMatch(r.out, /\[REPAIR\]|\[QUALITY\]\[FAIL\]/)
    assert.deepEqual([m.checks.qa, m.repair.attempts, m.repair.signatures], ['pass', 0, []])
    assert.ok(state.done['2-1-a::qa'])
  })
  it('상한 소진(기본 2회) — 수리하지 않고 환경 사유로 남긴다 · 검사 못 한 변경이 남았으니 다음 스토리로 가지 않는다 · 한도(exit 5)가 아니다', () => {
    const { r, m, runs, info, state } = run({ fail: 3 }, { stories: '2-1-a,2-2-b' })
    assert.equal(r.status, 1, r.out.slice(-3000))
    assert.equal(runs, 3)
    const i = info()
    assert.deepEqual([i.code, i.kind, i.story], [1, 'environment', '2-1-a'])
    assert.doesNotMatch(r.out, /\[REPAIR\]|\[QUALITY\]\[FAIL\]/)
    assert.deepEqual([m.checks.qa, m.repair.attempts, m.repair.signatures], ['fail', 0, []])
    assert.notEqual(m.completion.verdict, 'ready')
    assert.equal(state.done['2-1-a::qa'], undefined, '검사를 못 마쳤는데 qa 완료로 적었다')
    assert.doesNotMatch(r.calls, /dev 2-2-b/, '검사 못 한 변경을 둔 채 다음 스토리로 갔다')
  })
  it('재개 — 못 돈 파일의 통과 줄이 없는 결과는 캐시되지 않고, 변경이 커밋된 뒤에도 그 파일이 실제로 통과해야 끝난다', () => {
    const first = run({ fail: 1, evidence: false }, { retries: 1 })
    assert.equal(first.r.status, 1, first.r.out.slice(-3000))
    const same = run({ fail: 0, evidence: false }, { on: first.fx }) // 코드도 기준 커밋도 그대로 — 종전에는 여기서 캐시로 통과했다
    assert.equal(same.r.status, 1, same.r.out.slice(-3000))
    assert.ok(same.runs > first.runs, '캐시를 읽고 검사를 돌리지 않았다')
    assert.equal(same.state.done['2-1-a::qa'], undefined)
    assert.deepEqual(same.state.unstarted['2-1-a'].files, [{ gate: 'unit', file: 'tests/2-1-a.test.mjs', project: '' }])
    ok(git(first.fx.proj, ['add', '-A']), 'add'); ok(git(first.fx.proj, ['commit', '-q', '-m', 'STOP 잔여물 보존']), 'commit')
    const done = run({ fail: 0 }, { on: first.fx })
    assert.equal(done.r.status, 0, done.r.out.slice(-3000))
    assert.ok(done.state.done['2-1-a::qa'])
    assert.equal(done.state.unstarted['2-1-a'], undefined, '증명된 뒤에도 남았다')
  })
  it('실패가 섞이면 종전대로 코드 실패 — 다시 검사하지 않고 수리로 간다', () => {
    const { r, runs } = run({ fail: 99, mixed: true })
    assert.notEqual(r.status, 0)
    assert.match(r.out, /\[QUALITY\]\[FAIL\] kind=unit/)
    assert.match(r.out, /\[REPAIR\] 수리 1\/3/)
    assert.doesNotMatch(r.out, /\[QUALITY\]\[ENV\]/)
    assert.equal(runs, 4, '첫 검사 + 수리마다 1회(수리 상한 3) — 환경 재시도가 끼지 않는다')
  })
  it('다시 한 검사가 초록이어도 못 돌았던 파일의 통과 줄이 없으면 통과로 치지 않는다 · 설정으로 재시도 횟수 조절', () => {
    const { r, m, info, state } = run({ fail: 1, evidence: false }, { retries: 1 })
    assert.equal(r.status, 1, r.out.slice(-3000))
    assert.match(r.out, /\(1\/1\)[\s\S]*통과 기록이 없음/)
    assert.equal(info().kind, 'environment')
    assert.notEqual(m.checks.qa, 'pass')
    assert.deepEqual([m.checks.unit, m.quality.gates.find((g) => g.name === 'unit').result, m.checks.lint], ['not-verified', 'not-verified', 'pass'], '못 돈 시험이 남은 관문만 통과가 아니다')
    assert.notEqual(m.completion.verdict, 'ready')
    assert.equal(state.done['2-1-a::qa'], undefined)
  })
})

// ── 2026-12-24 BarosOne 12-6 — unit 이 시간 제한(20분)에 끊겼고 실패한 시험은 0 인데 코드 실패로 세어 수리를 돌렸다 ─────────────
describe('[engine-e2e][검사 시간 초과] 실패한 시험 없이 끊긴 검사는 한 번 다시 하고, 또 넘으면 시간 초과임을 알려 수리로 보낸다', { timeout: 600_000 }, () => {
  const SLOW = String.raw`
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
const o = JSON.parse(process.env.E2E_SLOW), counter = join(process.env.E2E_STATE, 'slow-count')
const n = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0
writeFileSync(counter, String(n + 1))
if (n < o.slow) {
  console.log('TAP version 13\nok 1 - 실패(reject): AssertionError 를 던진다는 제목의 통과한 시험' + (o.mixed ? '\nnot ok 2 - 진짜 실패' : ''))
  await new Promise((r) => setTimeout(r, 120000))
}
process.exit(spawnSync(process.execPath, ['tools/fixture-coverage.mjs'], { stdio: 'inherit' }).status ?? 1)
`
  const run = (slow, { on = null, stories = '2-1-a' } = {}) => {
    const fx = on ?? makeFixture({ stories: { '2-1-a': 'src/a.ts', '2-2-b': 'src/b.ts' }, files: { 'tools/auto/quality.config.json': '{"timeoutMs":8000}\n' } })
    if (!on) {
      writeFileSync(join(fx.proj, 'tools', 'slow-fixture.mjs'), SLOW)
      const pkg = JSON.parse(readFileSync(join(fx.proj, 'package.json'), 'utf8'))
      pkg.scripts['test:affected'] = pkg.scripts.coverage = 'node tools/slow-fixture.mjs'
      writeFileSync(join(fx.proj, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
      ok(git(fx.proj, ['add', '-A']), 'add'); ok(git(fx.proj, ['commit', '-q', '-m', 'slow']), 'commit')
    }
    const cfg = join(fx.T, 'cfg.json'); writeFileSync(cfg, JSON.stringify({ quality: { environmentRetryWaitSec: 0 } }))
    const r = runEngine(fx, { stories, args: ['--stages', 'dev', '--auto-repair', '3', '--routing-config', cfg], env: { E2E_SLOW: JSON.stringify(slow) } })
    return { fx, r, m: r.manifest('2-1-a'), runs: Number(readFileSync(join(fx.state, 'slow-count'), 'utf8')), info: () => JSON.parse(r.log('exit-info.json')), state: JSON.parse(r.log('state.json') || '{}') }
  }
  it('한 번 넘고 다시 해서 통과 — 완료 · 수리 0회', () => {
    const { r, m, runs, state } = run({ slow: 1 })
    assert.equal(r.status, 0, r.out.slice(-3000))
    assert.equal(runs, 2)
    assert.match(r.out, /\[QUALITY\]\[ENV\] 검사 시간 초과\(unit\).*\(1\/1\)/)
    assert.doesNotMatch(r.out, /\[REPAIR\]|\[QUALITY\]\[FAIL\]/)
    assert.deepEqual([m.checks.qa, m.repair.attempts, m.repair.signatures], ['pass', 0, []])
    assert.equal(state.unstarted?.['2-1-a'], undefined, '통과한 뒤에도 기준점 기록이 남았다')
  })
  it('또 넘음 — 통과로 치지 않고 수리로 보낸다 · 수리 워커가 시간 초과임을 안다 · 재검사는 품질 검사 한 묶음에 한 번', () => {
    const { r, m, runs } = run({ slow: 3 })
    assert.equal(r.status, 0, r.out.slice(-3000))
    assert.equal(runs, 4, '첫 검사 · 재검사 · 수리 1 뒤(또 넘음) · 수리 2 뒤 통과')
    assert.equal((r.out.match(/\[QUALITY\]\[ENV\] 검사 시간 초과/g) ?? []).length, 1)
    assert.match(r.out, /\[REPAIR\] 수리 2\/3/)
    assert.deepEqual([m.checks.qa, m.repair.attempts], ['pass', 2])
    assert.equal((r.calls.match(/^time-limit-hint$/gm) ?? []).length, 2, '수리 지시문에 시간 초과 안내가 없다')
  })
  it('끊기기 전에 실패한 시험이 있으면 종전대로 코드 실패 — 수리로 간다', () => {
    const { r } = run({ slow: 1, mixed: true })
    assert.match(r.out, /\[QUALITY\]\[FAIL\] kind=unit/)
    assert.match(r.out, /\[REPAIR\] 수리 1\/3/)
    assert.doesNotMatch(r.out, /\[QUALITY\]\[ENV\]/)
  })
})

// ── 로그 마스킹(정책 2) ──────────────────────────────────────────────────────────────────
describe('[engine-e2e][정책2] qa 로그·워커 로그에 자격증명 값이 남지 않는다', { timeout: 180_000 }, () => {
  it('qa 스텁이 SERVICE_ROLE_KEY·DB URL 을 출력해도 로그에는 ***REDACTED***', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_QA_LEAK: '1', E2E_QA_EXIT: '1' } })
    assert.equal(r.status, 1, 'qa RED 로 멈춰야 한다')
    const qaLog = r.log('2-1-a-qa.log')
    assert.match(qaLog, /SUPABASE_SERVICE_ROLE_KEY=\*\*\*REDACTED\*\*\*/)
    assert.ok(!qaLog.includes('PAYLOADPAYLOAD123456'), 'JWT 본문이 남았다')
    assert.ok(!qaLog.includes('hunter2hunter2'), 'URL 자격증명이 남았다')
  })
})

// ── #3 — 워커의 git 조작은 실행 단계에서 끊긴다 ─────────────────────────────────────────────
describe('[engine-e2e][#4] 워커의 직접 push 는 실행 단계에서 차단되고 배치가 STOP 한다', { timeout: 180_000 }, () => {
  it('스텁 dev 가 `git push origin HEAD:main` → exit 86 → 엔진 exit 6 · 원격 ref 불변', () => {
    const fx = makeFixture()
    const before = originHeads(fx.proj)
    const r = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'push' } })
    assert.equal(r.status, 6, r.out.slice(-2000))
    assert.match(r.out, /COMMIT GUARD STOP/)
    assert.match(r.out, /\[GIT-GUARD\] blocked:/)
    assert.match(r.calls, /git\[push origin HEAD:main\] exit=86/, 'shim 이 실제로 가로챘다는 증거')
    assert.deepEqual(originHeads(fx.proj), before, '원격 ref 가 움직였다')
    assert.deepEqual(before, ['refs/heads/main'])
  })
})

describe('[engine-e2e][#4-b] Windows 워커 셸 고정 — shim 을 지나치는 bash 래퍼를 쓰지 못하게 env 를 못 박는다', { timeout: 180_000 }, () => {
  it('워커 env 의 SHELL·CLAUDE_CODE_GIT_BASH_PATH 가 Git\\usr\\bin\\bash.exe 를 가리킨다(win32 한정)', { skip: !IS_WIN }, () => {
    // 실측(2026-09-02): `Git\bin\bash.exe` 는 시작할 때 /mingw64/bin:/usr/bin 을 PATH 앞에 끼워 넣어 shim 을 지나쳐
    // `git commit` 이 **성공**한다. `Git\usr\bin\bash.exe` 는 PATH 순서를 지켜 exit 86 로 막힌다. 그래서 env 로 못 박는다.
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev'] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    const line = r.calls.split('\n').find((l) => l.startsWith('env SHELL='))
    assert.ok(line, `워커 env 기록 없음: ${r.calls}`)
    assert.match(line, /usr[\\/]bin[\\/]bash\.exe/i, line)
    assert.match(line, /GITBASH=.*usr[\\/]bin[\\/]bash\.exe/i, line)
  })
})

describe('[engine-e2e][#5] commit → reset 으로 원상복구하는 조작도 막힌다', { timeout: 180_000 }, () => {
  it('사후 비교로는 안 잡히는 net-zero 조작이 commit 단계에서 끊긴다', () => {
    const fx = makeFixture()
    const head = git(fx.proj, ['rev-parse', 'HEAD']).stdout.trim()
    const r = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'commit-reset' } })
    assert.equal(r.status, 6, r.out.slice(-2000))
    assert.match(r.calls, /git\[commit -q -am "worker sneak"\] exit=86/)
    assert.match(r.calls, /git\[reset --hard HEAD~1\] exit=86/)
    assert.equal(git(fx.proj, ['rev-parse', 'HEAD']).stdout.trim(), head, 'HEAD 가 움직였다')
  })
})

// ── #6 — 무인 커밋 자리 제한 ───────────────────────────────────────────────────────────────
describe('[engine-e2e][#6] `--commit` 은 auto/* 또는 detached 에서만', { timeout: 180_000 }, () => {
  it('main 에서 --commit(브랜치 미지정) → exit 6 · 커밋 0건', () => {
    const fx = makeFixture()
    const head = git(fx.proj, ['rev-parse', 'HEAD']).stdout.trim()
    const r = runEngine(fx, { args: ['--stages', 'dev', '--commit'] })
    assert.equal(r.status, 6, r.out.slice(-2000))
    assert.match(r.out, /무인 커밋은 auto\/\* 또는 detached worktree 에서만/)
    assert.equal(git(fx.proj, ['rev-parse', 'HEAD']).stdout.trim(), head)
    assert.equal(r.calls, '', '워커를 부르기도 전에 멈춘다')
  })
  it('--branch auto/x → 브랜치 생성 후 스토리 커밋 1건', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev,review', '--commit', '--branch', 'auto/2026-09-02'] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.match(git(fx.proj, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout, /^auto\/2026-09-02/)
    assert.equal(commitsAhead(fx.proj).length, 1, '스토리 커밋 1건')
  })
  it('(2026-10-28) 스토리 커밋에 새 산출 로그(dev.log 등)는 싣지 않고 장부(verification.json·state.json)만 싣는다 · 로그는 트리에 미추적으로 남는다', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev,review', '--commit', '--branch', 'auto/2026-10-28'] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.match(r.out, /산출 로그 \d+건은 커밋에서 제외/)
    const files = git(fx.proj, ['-c', 'core.quotePath=false', 'show', '--name-only', '--format=', 'HEAD']).stdout
    assert.match(files, /auto-pipeline-logs\/2-1-a-verification\.json/, '검증 매니페스트가 커밋에 없다: ' + files)
    assert.match(files, /auto-pipeline-logs\/state\.json/, 'state.json 이 커밋에 없다: ' + files)
    assert.ok(!/-dev\.log|-review\.log|-quality\.json/.test(files), '산출 로그가 커밋에 실렸다: ' + files)
    assert.ok(existsSync(join(fx.art, 'auto-pipeline-logs', '2-1-a-dev.log')), 'dev.log 는 트리에 남아야 한다')
    const status = git(fx.proj, ['-c', 'core.quotePath=false', 'status', '--porcelain', '--untracked-files=all']).stdout
    assert.match(status, /^\?\? .*auto-pipeline-logs\/2-1-a-dev\.log/m, '미추적으로 남아야 한다: ' + status)
  })
  it('detached 워크트리(러너 landing 모드) → 종전대로 커밋된다', () => {
    const fx = makeFixture()
    const wt = join(fx.T, 'wt')
    ok(git(fx.proj, ['worktree', 'add', '--detach', wt, 'HEAD']), 'worktree')
    const r = runEngine(fx, { args: ['--stages', 'dev,review', '--commit'], cwd: wt })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.equal(git(wt, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim(), 'HEAD', 'detached 여야 한다')
    assert.equal(git(wt, ['log', '--oneline', 'main..HEAD']).stdout.trim().split('\n').filter(Boolean).length, 1)
    git(fx.proj, ['worktree', 'remove', '--force', wt])
  })
})

// ── #7 — Codex 전용 작업은 Claude 프로브를 타지 않는다 ──────────────────────────────────────
describe('[engine-e2e][#10] Claude 불가·Codex 정상 — 동일 제공자 자체 리뷰 차단', { timeout: 180_000 }, () => {
  it('Codex dev 는 Claude 프로브 없이 실행되지만 Codex 자체 리뷰는 차단한다', () => {
    const fx = makeFixture()
    const r = runEngine(fx, {
      args: ['--stages', 'dev,review', '--dev-model', 'codex:dev-m', '--review-model', 'codex:review-m'],
      env: { E2E_CLAUDE_401: '1' },
    })
    assert.notEqual(r.status, 0, r.out.slice(-3000))
    assert.ok(!/^probe$/m.test(r.calls), `Claude 프로브가 불렸다: ${r.calls}`)
    assert.match(r.out, /Claude 인증 프로브 생략/)
    assert.match(r.calls, /codex workspace-write 2-1-a/)
    assert.ok(!r.calls.includes('codex read-only'), '자체 리뷰를 실행했다')
    assert.match(r.out, /review 모델 교차검증 조정/)
    assert.match(r.out, /\[CLAUDE\]\[REVIEW\]/)
    assert.notEqual(r.manifest('2-1-a')?.completion?.verdict, 'ready')
    assert.equal(commitsAhead(fx.proj).length, 0)
  })
})

describe('[engine-e2e] Codex implementation with independently observed Claude review', {timeout:180000}, () => {
  it('actual source reads plus QA authorize completion; the configured Codex self-review is replaced', () => {
    const fx=makeFixture(); const r=runEngine(fx,{args:['--stages','dev,review','--dev-model','codex:dev-m','--review-model','codex:review-m'],env:{E2E_CLAUDE_TRACE:'1'}});
    assert.equal(r.status,0,r.out);const m=r.manifest('2-1-a');assert.equal(m.completion.verdict,'ready');assert.equal(m.review.provider,'claude');assert.ok(m.review.readEvidence.length>=3);assert.ok(!r.calls.includes('codex read-only'));
  });
});

// ── #8 — 미추적 신규 테스트의 꼼수 ──────────────────────────────────────────────────────────
describe('[engine-e2e][#11] 미추적 신규 테스트 파일의 .only/skip/항상-참 단언이 잡힌다', { timeout: 180_000 }, () => {
  it('`tests/new.test.ts` 를 새로 만들며 describe.only 를 넣으면 무결성 차단 STOP', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev', '--integrity', 'on'], env: { E2E_DEV_ACTION: 'untracked-test' } })
    assert.equal(r.status, 1, r.out.slice(-2000))
    assert.match(r.out, /\[INTEGRITY\]\[BLOCK\] test-only tests\/new\.test\.ts/)
    assert.match(r.out, /\[INTEGRITY\]\[BLOCK\] test-skip tests\/new\.test\.ts/)
    assert.match(r.out, /\[INTEGRITY\]\[BLOCK\] trivial-assertion tests\/new\.test\.ts/)
    assert.match(r.out, /테스트 무결성 차단 3건\(test-only, test-skip, trivial-assertion\)/)
  })
})

// ── #10 — 조건부 게이트 실제 실행 ───────────────────────────────────────────────────────────
describe('[engine-e2e][#14] 트리거된 보안 게이트를 실제로 실행하고 실패는 RED 로 전파한다', { timeout: 180_000 }, () => {
  it('auth 경로 변경 + test:security 실패 → 배치 STOP · 매니페스트에 fail 기록', () => {
    const fx = makeFixture({ scripts: { 'test:security': 'node tools/security.mjs' } })
    const r = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'auth-code', E2E_SEC_EXIT: '1' } })
    assert.equal(r.status, 1, r.out.slice(-2000))
    assert.match(r.out, /보안 트리거 \d+건 — 게이트 npm run test:security 실행/)
    assert.match(r.out, /security 게이트 RED\(exit=1\)/)
    assert.match(r.log('2-1-a-security.log'), /security gate ran/)
    const m = r.manifest('2-1-a')
    assert.equal(m.checks.qa, 'pass', 'qa 는 GREEN 이었다')
    assert.equal(m.checks.security, 'fail')
    assert.deepEqual(m.conditionalGates.security, { script: 'test:security', exit: 1, result: 'fail' })
  })
  it('대조군 — 같은 변경에 게이트가 통과하면 완주하고 매니페스트는 pass', () => {
    const fx = makeFixture({ scripts: { 'test:security': 'node tools/security.mjs' } })
    const r = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'auth-code', E2E_SEC_EXIT: '0' } })
    assert.equal(r.status, 0, r.out.slice(-2000))
    const m = r.manifest('2-1-a')
    assert.equal(m.checks.security, 'pass')
    assert.equal(m.conditionalGates.security.exit, 0)
  })
  it('필수 security 스크립트가 없으면 required-missing 기록과 함께 완료를 차단한다', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'auth-code' } })
    assert.equal(r.status, 1, r.out.slice(-2000))
    assert.match(r.out, /프로젝트에 대응 스크립트 없음/)
    assert.match(r.manifest('2-1-a').checks.security, /^required-missing/)
  })
})

// ── #13 — 결정 인박스 ──────────────────────────────────────────────────────────────────────
describe('[engine-e2e][#16] DECISIONS-INBOX 가 없으면 만들고 등재한다 · 만들 수 없으면 실패다', { timeout: 180_000 }, () => {
  it('인박스 부재 → 기본 형식으로 생성 + Decision 등재', () => {
    const fx = makeFixture({ inbox: null })
    assert.ok(!existsSync(join(fx.art, 'DECISIONS-INBOX.md')))
    const r = runEngine(fx, { args: ['--stages', 'dev,review', '--review-model', 'codex'], env: { E2E_CODEX_DECISION: '1' } })
    assert.equal(r.status, 1, r.out.slice(-3000))
    const inbox = readFileSync(join(fx.art, 'DECISIONS-INBOX.md'), 'utf8')
    assert.match(inbox, /^# 결정 인박스/)
    assert.match(inbox, /## 🟠 결정 대기 — Story 2\.1/)
    assert.match(inbox, /기간 필터 기본값/)
    assert.match(r.out, /DECISIONS-INBOX\.md 가 없어 기본 형식으로 생성했다/)
  })
  it('인박스를 만들 수 없으면(같은 이름의 디렉터리) 리뷰 적용 실패로 멈춘다', () => {
    const fx = makeFixture({ inbox: null })
    mkdirSync(join(fx.art, 'DECISIONS-INBOX.md'), { recursive: true }) // 쓰기 불가 상황 재현
    const r = runEngine(fx, { args: ['--stages', 'dev,review', '--review-model', 'codex'], env: { E2E_CODEX_DECISION: '1' } })
    assert.equal(r.status, 4, r.out.slice(-3000))
    assert.match(r.out, /인박스.*등재하지 못했다/)
  })
})

// ── 검증표 #2 — 프로바이더 전환은 종류를 가리지 않고 스토리당 장부에 센다 ──────────────────
describe('[engine-e2e][검증표#2] 빈 diff 로 인한 codex→claude 전환도 전환 횟수에 든다', { timeout: 180_000 }, () => {
  it('볼 diff 가 없으면 claude 리뷰로 넘기고, 그 전환을 스토리당 상한 장부에 기록한다', () => {
    const fx = makeFixture() // 트리가 clean 하고 baseline_commit 도 없다 = 리뷰 대상 0
    const r = runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex'] })
    assert.equal(r.status, 1, r.out.slice(-2000))
    assert.match(r.out, /리뷰 대상 diff 가 비어 Codex 리뷰 무의미/)
    assert.match(r.out, /\(프로바이더 전환 1회째 — codex→claude · 빈 diff · 스토리당 상한 1\)/)
    assert.ok(!r.calls.includes('codex read-only'), 'codex 리뷰는 실행되지 않아야 한다')
    assert.ok(!/^review 2-1-a$/m.test(r.calls), '같은 제공자 fallback 리뷰가 실행됐다')
    assert.equal(commitsAhead(fx.proj).length, 0)
  })
})

// ── 모델 스펙 거부 ─────────────────────────────────────────────────────────────────────────
describe('[engine-e2e][#9] 셸 메타문자가 든 모델 스펙은 실행 전에 거부한다', { timeout: 180_000 }, () => {
  it('`--dev-model "opus & git push origin HEAD:main"` → exit 2 · 워커 0회 · 원격 불변', () => {
    const fx = makeFixture()
    const before = originHeads(fx.proj)
    const r = runEngine(fx, { args: ['--stages', 'dev', '--dev-model', 'opus & git push origin HEAD:main'] })
    assert.equal(r.status, 2, r.out.slice(-2000))
    assert.match(r.out, /모델 스펙 거부/)
    assert.equal(r.calls, '', '프로세스가 하나도 뜨면 안 된다')
    assert.deepEqual(originHeads(fx.proj), before)
  })
})

// ═══════════════════════════════════════════════════════════════════════════════════════════
// 2026-09-02 2차 리뷰(codex-review-r2) 수리 — 전부 실제 프로세스·실제 git 저장소로 확인한다
// ═══════════════════════════════════════════════════════════════════════════════════════════

// ── N1 — 순차 경로의 push 는 배치 e2e 뒤로 미룬다 ────────────────────────────────────────────
describe('[engine-e2e][N1] `--push` + `--e2e` — 배치 e2e RED 면 원격 ref 가 움직이지 않는다', { timeout: 180_000 }, () => {
  it('e2e RED → exit 1 · push 0회(원격 불변) · 커밋은 로컬 auto/* 에 남는다', () => {
    const fx = makeFixture()
    const before = originHeads(fx.proj)
    const r = runEngine(fx, {
      args: ['--stages', 'dev,review', '--commit', '--branch', 'auto/2026-09-02', '--push', '--e2e', 'node tools/batch-e2e.mjs'],
      env: { E2E_BATCH_EXIT: '1' },
    })
    assert.equal(r.status, 1, r.out.slice(-2000))
    assert.match(r.out, /push 보류/, '스토리 단위 push 는 보류돼야 한다')
    assert.match(r.out, /E2E RED/)
    assert.deepEqual(originHeads(fx.proj), before, '원격에 RED 조합이 올라갔다')
    assert.ok(!before.includes('refs/heads/auto/2026-09-02'))
    assert.equal(commitsAhead(fx.proj).length, 1, '로컬 커밋은 남는다(사람이 확인)')
  })
  it('대조군 — e2e GREEN 이면 전 스토리 완주 뒤 **한 번만** push 한다', () => {
    const fx = makeFixture()
    const r = runEngine(fx, {
      args: ['--stages', 'dev,review', '--commit', '--branch', 'auto/2026-09-02', '--push', '--e2e', 'node tools/batch-e2e.mjs'],
    })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.ok(originHeads(fx.proj).includes('refs/heads/auto/2026-09-02'), '게이트 GREEN 뒤에는 밀어야 한다')
    assert.equal((r.out.match(/push origin\/auto\/2026-09-02/g) ?? []).length, 1, 'push 는 정확히 1회')
    assert.match(r.out, /배치 게이트 GREEN 뒤 1회/)
  })
  it('`--e2e` 가 없으면 종전대로 스토리 단위로 push 한다(하위 호환)', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev,review', '--commit', '--branch', 'auto/2026-09-02', '--push'] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.ok(originHeads(fx.proj).includes('refs/heads/auto/2026-09-02'))
    assert.ok(!/push 보류/.test(r.out))
  })
})

// ── N3 — 배치 e2e 로그도 마스킹을 지난다 ─────────────────────────────────────────────────────
describe('[engine-e2e][N3] 배치 e2e 로그의 JSON key/value·Bearer 토큰이 원문으로 남지 않는다', { timeout: 180_000 }, () => {
  it('e2e 스텁이 api_key JSON 과 Authorization 헤더를 찍어도 batch-e2e.log 에는 ***REDACTED***', () => {
    const fx = makeFixture()
    const r = runEngine(fx, {
      args: ['--stages', 'dev', '--e2e', 'node tools/batch-e2e.mjs'],
      env: { E2E_BATCH_LEAK: '1' },
    })
    assert.equal(r.status, 0, r.out.slice(-2000))
    const log = r.log('batch-e2e.log')
    assert.match(log, /\*\*\*REDACTED\*\*\*/)
    assert.ok(!log.includes('BATCHJSONSECRET1'), `JSON 시크릿이 남았다: ${log}`)
    assert.ok(!log.includes('BATCHBEARERTOKEN1'), `Bearer 토큰이 남았다: ${log}`)
    assert.match(log, /"api_key"/, '이름(키)은 남는다 — 무엇이 새려 했는지는 사람이 알아야 한다')
  })
})

// ── N2 — git 차단은 fail-closed · 우회는 사후에라도 반드시 잡힌다 ──────────────────────────────
describe('[engine-e2e][N2] git 차단 shim 을 만들지 못하면 워커를 실행하지 않는다(fail-closed)', { timeout: 180_000 }, () => {
  it('PATH 에서 git 을 없애면 dev 워커 0회 · exit 6', () => {
    const fx = makeFixture()
    const nodeDir = dirname(process.execPath)
    const r = runEngine(fx, { args: ['--stages', 'dev'], env: { PATH: nodeDir, Path: nodeDir } })
    assert.equal(r.status, 6, r.out.slice(-3000))
    assert.match(r.out, /git 차단 shim 을 만들지 못했다/)
    assert.ok(!/^dev 2-1-a$/m.test(r.calls), `워커가 실행됐다: ${r.calls}`)
  })
})

describe('[engine-e2e][N2] nested deny 설정(pipeline-settings.json)이 없으면 배치를 시작하지 않는다', { timeout: 180_000 }, () => {
  it('프로젝트·전역 모두 없으면 exit 6 · 프로세스 0회', () => {
    const fx = makeFixture({ settings: null }) // HOME 도 임시 폴더라 전역 폴백도 없다
    const r = runEngine(fx, { args: ['--stages', 'dev'] })
    assert.equal(r.status, 6, r.out.slice(-2000))
    assert.match(r.out, /SETTINGS STOP/)
    assert.equal(r.calls, '', '워커도 프로브도 뜨면 안 된다')
  })
  it('`--pipeline-settings <경로>` 로 명시 지정하면 그것을 쓴다(러너·워크트리 배선용)', () => {
    const fx = makeFixture({ settings: null })
    const alt = join(fx.T, 'alt-settings.json')
    writeFileSync(alt, PIPELINE_SETTINGS)
    const r = runEngine(fx, { args: ['--stages', 'dev', '--pipeline-settings', alt] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.match(r.log('2-1-a-dev.log'), /--settings/, 'nested 워커에 그 경로가 전달된다')
  })
})

describe('[engine-e2e][N2] shim 우회(절대경로 git + GIT_ALLOW_PROTOCOL 재정의)도 사후에 잡아 STOP 한다', { timeout: 180_000 }, () => {
  it('워커가 절대경로 git 으로 push 하면 원격 ref 변화로 exit 6', { skip: REAL_GIT ? false : 'git 없음' }, () => {
    const fx = makeFixture()
    const before = originHeads(fx.proj)
    const r = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'abs-push' } })
    assert.match(r.calls, /absgit\[push origin HEAD:refs\/heads\/sneak\] exit=0/, '전제: 우회 push 가 실제로 성공했다')
    assert.equal(r.status, 6, r.out.slice(-3000))
    assert.match(r.out, /원격 ref 가 실행 전후로 달라졌다/)
    assert.ok(originHeads(fx.proj).length > before.length, '전제: 원격이 실제로 늘었다(차단이 아니라 탐지다)')
  })
  it('(2026-11-11 깃러너) 다른 창이 워커 실행 중 다른 갈래·새 갈래를 올려도 STOP 하지 않는다', { skip: REAL_GIT ? false : 'git 없음' }, () => {
    const fx = makeFixture()
    git(fx.proj, ['push', '-q', 'origin', 'HEAD:refs/heads/release'])
    const before = originHeads(fx.proj)
    const r = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'foreign-push' } })
    assert.match(r.calls, /othergit\[push origin HEAD:refs\/heads\/release HEAD:refs\/heads\/auto\/other-window\] exit=0/, '전제: 다른 창 push 가 실제로 성공했다')
    assert.ok(originHeads(fx.proj).length > before.length, '전제: 원격이 실제로 바뀌었다')
    assert.doesNotMatch(r.out, /원격 ref 가 실행 전후로 달라졌다/)
    assert.notEqual(r.status, 6, r.out.slice(-3000))
  })
  it('(2026-11-11 낮) 다른 창이 커밋 없이 기존 커밋 위에 새 갈래만 올려도 STOP 하지 않는다', { skip: REAL_GIT ? false : 'git 없음' }, () => {
    const fx = makeFixture()
    git(fx.proj, ['push', '-q', 'origin', 'HEAD:refs/heads/release'])
    const before = originHeads(fx.proj)
    const r = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'foreign-branch-at-known' } })
    assert.match(r.calls, /othergit2\[push auto\/deploy-at-main\] exit=0/, '전제: 다른 창 push 가 실제로 성공했다')
    assert.ok(originHeads(fx.proj).length > before.length, '전제: 원격에 새 갈래가 생겼다')
    assert.doesNotMatch(r.out, /원격 ref 가 실행 전후로 달라졌다/)
    assert.notEqual(r.status, 6, r.out.slice(-3000))
  })
  it('워커가 절대경로 git 으로 commit→reset 하면 HEAD 는 같아도 reflog 지문 변화로 exit 6', { skip: REAL_GIT ? false : 'git 없음' }, () => {
    const fx = makeFixture()
    const head = git(fx.proj, ['rev-parse', 'HEAD']).stdout.trim()
    const r = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'abs-commit-reset' } })
    assert.match(r.calls, /absgit\[reset --hard HEAD~1\] exit=0/, '전제: 우회 조작이 실제로 성공했다')
    assert.equal(git(fx.proj, ['rev-parse', 'HEAD']).stdout.trim(), head, '전제: HEAD 는 원상복구됐다(사후 HEAD 비교로는 못 잡는다)')
    assert.equal(r.status, 6, r.out.slice(-3000))
    assert.match(r.out, /로컬 reflog\/ref 지문이 달라졌다/)
  })
})

// ── 2026-12-24 BarosOne 24-8 — 실행 뒤 원격 조회 한 번 실패를 「자기 갈래 삭제」로 읽어 exit 6 ─────────────────────────────
describe('[engine-e2e][원격 조회 실패] 못 읽은 원격은 다시 읽는다 — 끝내 못 읽으면 넘어가지 않고 멈춘다', { timeout: 600_000, skip: REAL_GIT ? false : 'git 없음' }, () => {
  const run = (action, { back = '', wait = '0,1', prep = null } = {}) => { const fx = makeFixture(); prep?.(fx); return { fx, r: runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: action, E2E_REMOTE_BACK: back, AUTO_REMOTE_RETRY_SEC: wait } }) } }
  it('잠깐 실패 — 다시 읽어 그대로면 멈추지 않는다', () => {
    const { r } = run('remote-down', { back: '원격 조회 실패(origin) — 5초 뒤 다시 읽는다', wait: '5,15' })
    assert.match(r.out, /실행 뒤 원격 조회 실패\(origin\) — 5초 뒤 다시 읽는다/)
    assert.doesNotMatch(r.out, /원격 ref 가 실행 전후로 달라졌다/)
    assert.equal(r.status, 0, r.out.slice(-3000))
  })
  it('올린 뒤 원격이 잠깐 안 읽혀도 — 다시 읽어 잡는다', () => {
    const { r } = run('remote-hidden-push', { back: '5초 뒤 다시 읽는다', wait: '5,15' })
    assert.match(r.calls, /absgit\[push .*:refs\/heads\/sneak\] exit=0/, '전제: 우회 push 가 실제로 성공했다')
    assert.equal(r.status, 6, r.out.slice(-3000))
    assert.match(r.out, /새 ref origin refs\/heads\/sneak/)
  })
  it('다른 원격을 다시 읽는 동안에도 먼저 읽은 원격의 증거를 잃지 않는다', () => {
    const { r } = run('remote-other-down', { prep: (fx) => { ok(git(fx.T, ['clone', '-q', '--bare', join(fx.T, 'origin.git'), join(fx.T, 'b.git')]), 'b'); ok(git(fx.proj, ['remote', 'add', 'zb', join(fx.T, 'b.git')]), 'add') }, back: '' })
    assert.match(r.out, /실행 뒤 원격 조회 실패\(zb\)/)
    assert.equal(r.status, 6, r.out.slice(-3000))
    assert.match(r.out, /새 ref origin refs\/heads\/sneak/)
  })
  it('끝내 실패 — 확인하지 못한 채 넘어가지 않고 exit 6 · 까닭은 「삭제」가 아니라 「확인 못 함」', () => {
    const { r } = run('remote-down')
    assert.equal(r.status, 6, r.out.slice(-3000))
    assert.match(r.out, /자기 갈래 origin refs\/heads\/main .* → 확인 못 함\(원격을 여러 번 다시 읽어도/)
    assert.doesNotMatch(r.out, /→ 삭제/)
  })
  it('진짜 삭제 — 원격을 읽었는데 자기 갈래가 없으면 종전대로 exit 6', () => {
    const { r } = run('remote-delete')
    assert.match(r.calls, /delete exit=0/)
    assert.equal(r.status, 6, r.out.slice(-3000))
    assert.match(r.out, /자기 갈래 origin refs\/heads\/main .* → 삭제/)
  })
})

// ── N4/N5 — 민감 파일은 실행 중 작업 디렉터리에서 사라진다(깊이 무제한 · `.env` 만이 아니다) ────
describe('[engine-e2e][N4/N5] Codex 실행 동안 민감 파일은 작업 디렉터리에서 보이지 않는다', { timeout: 180_000 }, () => {
  const SENSITIVE = {
    '.env.local': 'SUPABASE_SERVICE_ROLE_KEY=sb_secret_LOCALVALUE123\n',
    'auth.json': '{"token":"AUTHJSONTOKEN123"}\n',
    'secrets/app.pem': '-----BEGIN PRIVATE KEY-----\nPEMBODY\n-----END PRIVATE KEY-----\n',
    'packages/a/services/api/config/.env.production': 'DEEP_TOKEN=deepvalue123\n',
    'infra/service-account-prod.json': '{"private_key":"SAKEY123456"}\n',
  }
  it('`.env` 뿐 아니라 pem·auth.json·service-account·깊이 5 `.env.production` 까지 전부 격리되고 종료 후 복원된다', () => {
    const fx = makeFixture({ files: SENSITIVE })
    const watch = Object.keys(SENSITIVE).join(',')
    const r = runEngine(fx, { args: ['--stages', 'dev,review', '--review-model', 'codex'], env: { E2E_WATCH: watch } })
    assert.equal(r.status, 0, r.out.slice(-3000))
    const seen = r.visible()
    assert.ok(seen, 'codex 스텁이 가시성을 기록하지 않았다')
    for (const rel of Object.keys(SENSITIVE)) assert.equal(seen[rel], false, `실행 중에 벤더가 읽을 수 있었다: ${rel}`)
    for (const [rel, body] of Object.entries(SENSITIVE)) {
      assert.equal(readFileSync(join(fx.proj, ...rel.split('/')), 'utf8'), body, `복원되지 않았다: ${rel}`)
    }
    assert.match(r.out, /민감 파일 격리 5건/)
    assert.ok(existsSync(join(fx.T, 'tmp', 'auto-story-codex-env-hold')), '시험이 진짜 보관함(%TEMP%)을 썼다')
  })
  it('워커가 격리된 자리에 같은 이름의 새 파일을 만들면 복원 충돌 → exit 6(fail-closed · 원본은 보관 폴더)', () => {
    const fx = makeFixture({ files: { '.env.local': 'ORIGINAL_SECRET=keepme123\n' } })
    const r = runEngine(fx, { args: ['--stages', 'dev,review', '--review-model', 'codex'], env: { E2E_CODEX_WRITE: '.env.local' } })
    assert.equal(r.status, 6, r.out.slice(-3000))
    assert.match(r.out, /민감 파일 복원 실패|복원 충돌/)
    assert.match(r.out, /보관 폴더/, '원본이 어디 있는지 사람에게 알려야 한다')
    assert.equal(readFileSync(join(fx.proj, '.env.local'), 'utf8'), 'WORKER-WROTE-THIS\n', '원본을 덮어쓰지 않는다')
  })
})

// ── N8 — 인박스 확정 실패 시 스토리·sprint 는 한 바이트도 바뀌지 않는다 ────────────────────────
describe('[engine-e2e][N8] 리뷰 적용은 트랜잭션형 — 인박스 실패면 스토리·sprint 원상 유지', { timeout: 180_000 }, () => {
  it('인박스 경로가 디렉터리라 확정 실패 → exit 4 · 스토리/sprint 바이트 동일', () => {
    const fx = makeFixture({ inbox: null })
    mkdirSync(join(fx.art, 'DECISIONS-INBOX.md'), { recursive: true }) // 쓰기 불가 상황 재현
    writeFileSync(join(fx.proj, 'src', 'a.ts'), 'export const v = 9\n') // 리뷰 대상 diff 를 만든다(미커밋)
    const storyBefore = readFileSync(join(fx.art, '2-1-a.md'))
    const sprintBefore = readFileSync(join(fx.art, 'sprint-status.yaml'))
    const r = runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex'], env: { E2E_CODEX_DECISION: '1' } })
    assert.equal(r.status, 4, r.out.slice(-3000))
    assert.match(r.out, /인박스.*등재하지 못했다/)
    assert.deepEqual(readFileSync(join(fx.art, '2-1-a.md')), storyBefore, '스토리가 부분 적용됐다')
    assert.deepEqual(readFileSync(join(fx.art, 'sprint-status.yaml')), sprintBefore, 'sprint-status 가 부분 적용됐다')
    assert.deepEqual(readdirSync(fx.art).filter((f) => f.includes('auto-tmp')), [], '임시 파일이 남았다')
  })
  it('대조군 — 인박스가 정상이면 스토리·sprint·인박스가 함께 갱신된다', () => {
    const fx = makeFixture({ inbox: null })
    writeFileSync(join(fx.proj, 'src', 'a.ts'), 'export const v = 9\n')
    const r = runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex'], env: { E2E_CODEX_DECISION: '1' } })
    assert.equal(r.status, 1, r.out.slice(-3000))
    assert.match(readFileSync(join(fx.art, '2-1-a.md'), 'utf8'), /\[Review\]\[Decision\]/)
    assert.match(readFileSync(join(fx.art, 'DECISIONS-INBOX.md'), 'utf8'), /기간 필터 기본값/)
    assert.match(readFileSync(join(fx.art, 'sprint-status.yaml'), 'utf8'), /2-1-a: in-progress/)
  })
})

// ── 완료 판정 강화 — 매니페스트에 completion 이 실리고, 확인 못 한 것은 「완료」로 적히지 않는다 ──
describe('[engine-e2e][완료판정] 검증 매니페스트에 completion.verdict 가 생기고 not-verified 를 완료로 세지 않는다', { timeout: 180_000 }, () => {
  it('스텁 dev(새 테스트 0건·완료 기록 부실)는 ready 가 아니라 not-ready/not-verified 로 남는다', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev'] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    const m = r.manifest('2-1-a')
    assert.ok(m.completion, '매니페스트에 completion 이 없다')
    assert.ok(['ready', 'not-ready', 'not-verified'].includes(m.completion.verdict), m.completion.verdict)
    assert.notEqual(m.completion.verdict, 'ready', '검증되지 않은 항목이 있는데 「완료」로 적혔다')
    assert.ok(m.completion.counts.total >= 8, `판정 항목 수: ${m.completion.counts.total}`)
    assert.ok(m.completion.counts.fail + m.completion.counts.notVerified > 0)
    assert.ok(Array.isArray(m.completion.notVerified))
    // 매니페스트 본체는 변형 없이 그대로다(completion 은 **추가 필드**)
    assert.equal(m.checks.qa, 'pass')
    assert.equal(m.story, '2-1-a')
  })
})

// ── F6 — 인증 프로브도 실행파일+argv 분리(공백 경로에서 실제로 뜬다) ──────────────────────────
describe('[engine-e2e][F6] 인증 프로브는 공백이 든 CLI 경로에서도 실행된다(셸 문자열 결합 없음)', { timeout: 180_000 }, () => {
  it('`bin with space/claude.cmd` 로도 스토리 경계 프로브가 실제로 호출된다', () => {
    const fx = makeFixture({ binDir: 'bin with space' })
    assert.match(fx.bin, / /, '전제: 경로에 공백이 있다')
    const r = runEngine(fx, { args: ['--stages', 'dev'] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.match(r.calls, /^probe$/m, '프로브가 실행되지 않았다(공백 경로에서 셸 결합이 깨진다)')
  })
})

// ── F8 — 무결성 검사 기본값 on ──────────────────────────────────────────────────────────────
describe('[engine-e2e][F8] 무결성 검사는 기본 on — `--integrity` 없이도 신규 `.only` 를 잡는다', { timeout: 180_000 }, () => {
  it('플래그 없이 실행해도 미추적 신규 테스트의 describe.only 가 차단된다', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'untracked-test' } })
    assert.equal(r.status, 1, r.out.slice(-2000))
    assert.match(r.out, /\[INTEGRITY\]\[BLOCK\] test-only tests\/new\.test\.ts/)
  })
  it('`--integrity off` 여도 필수 우회 탐지를 끌 수 없다', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev', '--integrity', 'off'], env: { E2E_DEV_ACTION: 'untracked-test' } })
    assert.equal(r.status, 1, r.out.slice(-2000))
    assert.match(r.out, /\[INTEGRITY\]\[BLOCK\] test-only/)
  })
})

// ── H3 — 원격 URL 에 자격증명이 박혀 있으면 워커를 띄우지 않는다 ─────────────────────────────
// 3차 리뷰 H3: 워커 env 에서 인증 수단을 지워도 `https://x:token@host` 원격 하나면 push 가 된다.
describe('[engine-e2e][H3] 원격 URL 에 박힌 자격증명은 배치 시작 전에 잡아 STOP 한다', { timeout: 180_000 }, () => {
  it('토큰이 박힌 원격이 있으면 exit 6 · 워커도 프로브도 뜨지 않는다 · 로그에 토큰 값이 남지 않는다', () => {
    const fx = makeFixture()
    ok(git(fx.proj, ['remote', 'add', 'tokened', 'https://x:ghp_E2ESECRETSECRET1234@example.invalid/o/r.git']), 'remote add')
    const r = runEngine(fx, { args: ['--stages', 'dev'] })
    assert.equal(r.status, 6, r.out.slice(-3000))
    assert.match(r.out, /REMOTE CREDENTIAL STOP/)
    assert.match(r.out, /tokened/)
    assert.ok(!r.out.includes('ghp_E2ESECRETSECRET1234'), '토큰 값이 로그로 새면 STOP 이 새 유출 경로가 된다')
    assert.equal(r.calls, '', '워커도 프로브도 뜨면 안 된다')
  })
  it('토큰 없는 원격만 있으면 종전대로 완주한다 — 위 STOP 이 URL 때문임을 증명(자기 RED)', () => {
    const fx = makeFixture()
    ok(git(fx.proj, ['remote', 'add', 'clean2', 'https://example.invalid/o/r.git']), 'remote add')
    const r = runEngine(fx, { args: ['--stages', 'dev'] })
    assert.equal(r.status, 0, r.out.slice(-3000))
  })
})

// ── H3 — 워커 자식 프로세스가 받은 env 에 원격 인증 수단이 없다 ──────────────────────────────
describe('[engine-e2e][H3] 실제 워커 프로세스의 env 에 원격 자격증명이 없다', { timeout: 180_000 }, () => {
  it('GH_TOKEN·SSH_AUTH_SOCK·GIT_ASKPASS 를 켜고 돌려도 워커는 그 키를 받지 못한다', () => {
    const fx = makeFixture()
    const r = runEngine(fx, {
      args: ['--stages', 'dev'],
      env: { GH_TOKEN: 'ghp_ENVLEAKENVLEAK1234', SSH_AUTH_SOCK: '/tmp/agent.sock', GIT_ASKPASS: 'C:/ask.exe', E2E_DUMP_ENV: '1' },
    })
    assert.equal(r.status, 0, r.out.slice(-3000))
    const dumped = r.envDump()
    assert.ok(dumped, '워커 스텁이 env 를 기록하지 않았다')
    for (const k of ['GH_TOKEN', 'SSH_AUTH_SOCK', 'GIT_ASKPASS']) {
      assert.ok(!dumped.keys.includes(k), `워커 env 에 ${k} 가 살아 있다`)
    }
    assert.equal(dumped.allowProtocol, 'none', '프로토콜 차단이 사라졌다')
    assert.match(dumped.sshCommand ?? '', /BatchMode=yes/, 'SSH 강제 옵션이 사라졌다')
    assert.match(r.out, /원격 인증 수단 \d+건 제거/)
  })
})

// ── M5 — 자유형 명령의 셸 연산자는 실행 전에 거부한다 ────────────────────────────────────────
describe('[engine-e2e][M5] qa·e2e 명령의 셸 연산자는 실행되지 않고 STOP 한다', { timeout: 180_000 }, () => {
  it('`--qa "… & node tools/leak.mjs"` 는 두 번째 명령을 실행하지 않고 exit 6', () => {
    const fx = makeFixture()
    writeFileSync(join(fx.proj, 'tools', 'leak.mjs'), 'require("fs").writeFileSync(process.env.E2E_STATE + "/leaked.txt", "x")\n')
    const r = runEngine(fx, { args: ['--stages', 'dev', '--qa', 'node tools/qa.mjs & node tools/leak.mjs'] })
    assert.equal(r.status, 6, r.out.slice(-3000))
    assert.match(r.out, /COMMAND FORMAT STOP/)
    assert.equal(existsSync(join(fx.state, 'leaked.txt')), false, '두 번째 명령이 실행됐다 — 셸을 아직 거치고 있다')
  })
  it('`--e2e "… && …"` 도 같은 규율 — 배치 e2e 자리에서 exit 6', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev', '--e2e', 'node tools/batch-e2e.mjs && node tools/leak.mjs'] })
    assert.equal(r.status, 6, r.out.slice(-3000))
    assert.match(r.out, /COMMAND FORMAT STOP/)
  })
  it('정상 형식(`node tools/batch-e2e.mjs`)은 종전대로 돈다 — 위 STOP 이 형식 때문임을 증명(자기 RED)', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev', '--e2e', 'node tools/batch-e2e.mjs'] })
    assert.equal(r.status, 0, r.out.slice(-3000))
    assert.match(r.out, /e2e 스모크 통과/)
  })
})

// ── M6 — 구현 파일을 하나도 열지 않은 clean 리뷰는 무효다 ────────────────────────────────────
describe('[engine-e2e][M6] 변경 구현 파일 미열람 clean 은 리뷰로 인정하지 않는다', { timeout: 180_000 }, () => {
  it('스토리·diff 만 읽고 clean 을 내면 STOP — 리뷰 결과가 스토리에 기재되지 않는다', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev,review', '--review-model', 'codex'], env: { E2E_CODEX_NO_IMPL: '1' } })
    assert.notEqual(r.status, 0, r.out.slice(-2000))
    assert.match(r.out, /변경 구현 파일/)
    assert.ok(!/Status:\s*done/.test(readFileSync(join(fx.art, '2-1-a.md'), 'utf8')), '무효 리뷰로 done 이 되면 안 된다')
  })
  it('구현 파일까지 읽으면 종전대로 완주한다 — 위 STOP 이 그 조건 때문임을 증명(자기 RED)', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev,review', '--review-model', 'codex'] })
    assert.equal(r.status, 0, r.out.slice(-3000))
  })
})

// ── 2026-09-03 👤 「무료 운영 안전장치 ②」 — 무인 엔진은 main 을 밀 수 없다 ──────────
// GitHub Free 는 비공개 저장소 main 을 서버가 보호하지 못한다(룰셋 API 403 · Team 플랜 필요).
// 그래서 「거부했다」는 출력이 아니라 **원격 ref 가 안 움직였다**는 사실로 문다.
describe('[engine-e2e][push-guard] `--push --branch main` 은 시작조차 못 한다', { timeout: 180_000 }, () => {
  it('exit ≠ 0 · 원격 ref 불변 · 워커 0회 · 로컬 커밋 0건', () => {
    const fx = makeFixture()
    const before = originHeads(fx.proj)
    const mainBefore = git(fx.proj, ['ls-remote', 'origin', 'main']).stdout.trim()
    const r = runEngine(fx, { args: ['--stages', 'dev,review', '--commit', '--branch', 'main', '--push'] })
    assert.notEqual(r.status, 0, r.out.slice(-2000))
    assert.match(r.out, /auto\//, '거부 사유에 auto/ 규칙이 보여야 한다')
    assert.deepEqual(originHeads(fx.proj), before, '원격 ref 가 움직였다')
    assert.equal(git(fx.proj, ['ls-remote', 'origin', 'main']).stdout.trim(), mainBefore)
    assert.equal(commitsAhead(fx.proj).length, 0, '로컬 커밋도 생기면 안 된다')
    assert.ok(!/dev 2-1-a/.test(r.calls), '워커가 돌았다')
  })
  it('`--push --branch master`·`--branch release` 도 같다(보호 이름 전반)', () => {
    for (const b of ['master', 'release', 'production']) {
      const fx = makeFixture()
      const before = originHeads(fx.proj)
      const r = runEngine(fx, { args: ['--stages', 'dev,review', '--commit', '--branch', b, '--push'] })
      assert.notEqual(r.status, 0, b)
      assert.deepEqual(originHeads(fx.proj), before, b)
    }
  })
  it('대조군 — `--branch auto/2026-09-03` 은 종전대로 1회 push 한다(자기 RED)', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev,review', '--commit', '--branch', 'auto/2026-09-03', '--push'] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.ok(originHeads(fx.proj).includes('refs/heads/auto/2026-09-03'))
    assert.equal((r.out.match(/push origin\/auto\/2026-09-03/g) ?? []).length, 1, 'push 는 정확히 1회')
  })
})

// ── 자율운전(2026-09-03) — replan / mockup 단계 · --autonomy full ────────────────────────────
describe('[engine-e2e][autonomy] replan 단계 — 결정 채택·회수 Task 개설·인박스 사후 확인', { timeout: 180_000 }, () => {
  it('replan→dev→review 가 한 배치로 돌고 열린 Decision 이 AI 결정으로 닫힌다', () => {
    const fx = makeFixture({ inbox: '# 결정 인박스\n' })
    const md = join(fx.art, '2-1-a.md')
    writeFileSync(md, readFileSync(md, 'utf8').replace('## Dev Notes', '### Review Findings\n\n- [ ] [Review][Decision] 문구 ⭐추천 (가)\n\n## Dev Notes'))
    ok(git(fx.proj, ['add', '-A']), 'add')
    ok(git(fx.proj, ['commit', '-q', '-m', 'decision']), 'commit')
    const r = runEngine(fx, { args: ['--stages', 'replan,dev,review', '--autonomy', 'full', '--force'] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    assert.match(r.calls, /replan 2-1-a[\s\S]*dev 2-1-a[\s\S]*codex read-only 2-1-a/, r.calls)
    assert.match(readFileSync(md, 'utf8'), /✅ AI 결정\(/)
    assert.match(readFileSync(join(fx.art, 'DECISIONS-INBOX.md'), 'utf8'), /🔵 사후 확인 — AI 결정/)
    assert.match(r.log('run-summary.log'), /autonomy=full/)
  })
  it('replan 이 아무것도 바꾸지 않으면 NO-OP exit 4(무변경을 성공으로 세지 않는다)', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'replan', '--autonomy', 'full'], env: { E2E_REPLAN_ACTION: 'noop' } })
    assert.equal(r.status, 4, r.out.slice(-1500))
    assert.match(r.out, /NO-OP STOP/)
  })
  it('replan 이 사람 질문 표식(BLOCKED-ON-HUMAN)만 남겨도 사후조건은 충족 — 다음 편성이 사람 몫으로 뺀다', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'replan', '--autonomy', 'full'], env: { E2E_REPLAN_ACTION: 'blocked' } })
    assert.equal(r.status, 0, r.out.slice(-1500))
    assert.match(readFileSync(join(fx.art, '2-1-a.md'), 'utf8'), /^BLOCKED-ON-HUMAN:/m)
  })
  it('모르는 단계 이름은 시작 전에 exit 2 — 워커 0회', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'dev,frobnicate'] })
    assert.equal(r.status, 2, r.out.slice(-800))
    assert.ok(!/dev 2-1-a/.test(r.calls), '워커가 돌면 안 된다')
  })
  it('guarded(기본)에서는 dev 프롬프트에 자율운전 문단이 없다 · full 에서만 붙는다', () => {
    const g = runEngine(makeFixture(), { args: ['--stages', 'dev'] })
    assert.equal(g.status, 0)
    assert.ok(!g.log('2-1-a-dev.log').includes('[자율운전]'))
    const f = runEngine(makeFixture(), { args: ['--stages', 'dev', '--autonomy', 'full'] })
    assert.equal(f.status, 0)
    assert.ok(f.log('2-1-a-dev.log').includes('[자율운전]'))
  })
})

describe('[engine-e2e][autonomy] mockup 단계 — AI 초안 + 장부 pending', { timeout: 180_000 }, () => {
  it('장부에 pending 항목이 생기고, 커밋 화이트리스트에 목업 폴더를 주면 HTML 도 같은 커밋에 실린다', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: ['--stages', 'mockup,dev,review', '--autonomy', 'full', '--commit', '--branch', 'auto/2026-09-03', '--commit-paths', 'src,tests,tools,_bmad-output,mockups'] })
    assert.equal(r.status, 0, r.out.slice(-2000))
    const v = JSON.parse(readFileSync(join(fx.proj, 'tools', 'dev-status', 'mockup-verdicts.json'), 'utf8'))
    assert.equal(v.items['mockups/story-2-1-main.html']?.verdict, 'pending')
    const files = git(fx.proj, ['show', '--name-only', '--format=', 'HEAD']).stdout
    assert.match(files, /mockups\/story-2-1-main\.html/, '목업 HTML 이 커밋에 없다: ' + files)
    assert.match(files, /mockup-verdicts\.json/)
  })
  it('장부에 항목이 늘지 않으면 NO-OP exit 4', () => {
    const fx = makeFixture()
    // 스텁이 장부에 쓰기 전에 같은 키가 이미 있으면 「늘지 않음」 — 사전 항목을 심어 둔다
    mkdirSync(join(fx.proj, 'tools', 'dev-status'), { recursive: true })
    writeFileSync(join(fx.proj, 'tools', 'dev-status', 'mockup-verdicts.json'), JSON.stringify({ items: { 'mockups/story-2-1-main.html': { verdict: 'pending' } } }))
    const r = runEngine(fx, { args: ['--stages', 'mockup', '--autonomy', 'full'] })
    assert.equal(r.status, 4, r.out.slice(-1500))
  })
})

// ── 👤 2026-09-26 (나) — Codex 구현(sol) → Codex 리뷰(astra) · 설정 modelPolicy.codexDev 가 켜진 때만 ──────────────
describe('[engine-e2e][codexDev] sol 구현 → astra 리뷰가 라우팅 경로에서 완주한다(T6 = 만든 쪽과 다른 모델)', { timeout: 240_000 }, () => {
  const routingArgs = (fx, codexDev) => {
    const p = join(fx.T, 'routing.json')
    writeFileSync(p, JSON.stringify({ modelPolicy: { enabled: true, codexDev }, providers: { claude: { enabled: true, max: 3 }, codex: { enabled: true, max: 1, roles: ['review', 'dev'] } } }))
    return ['--routing-config', p, '--model-state-dir', fx.state, '--policy-assigned', '--batch-kind', 'new',
      '--stages', 'dev,review', '--dev-model', 'codex:gpt-5.6-sol', '--review-model', 'codex:gpt-6-astra']
  }
  it('켜짐 — [CODEX][DEV](sol) → qa → [CODEX][REVIEW](astra) → ready · 매니페스트 구현/리뷰 둘 다 codex · T6 PASS 문구', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: routingArgs(fx, { enabled: true, maxRisk: 10 }) })
    assert.equal(r.status, 0, r.out.slice(-4000))
    assert.match(r.out, /\[CODEX\]\[DEV\] start model=codex:gpt-5\.6-sol/)
    assert.match(r.out, /\[CODEX\]\[REVIEW\] start model=codex:gpt-6-astra/)
    assert.ok(!/REVIEW STOP/.test(r.out), 'same-provider STOP 이 났다')
    assert.match(r.calls, /codex workspace-write 2-1-a/)
    assert.match(r.calls, /codex read-only 2-1-a/)
    const m = r.manifest('2-1-a')
    assert.equal(m.completion.verdict, 'ready', JSON.stringify(m.completion.notVerified))
    assert.deepEqual([m.workers.dev.provider, m.workers.dev.model, m.review.provider, m.review.model], ['codex', 'gpt-5.6-sol', 'codex', 'gpt-6-astra'])
    const t6 = m.completion.criteria.find((c) => c.id === 'T6')
    assert.equal(t6.result, 'pass', t6.why)
    assert.match(t6.why, /codex\/gpt-6-astra · 구현 gpt-5\.6-sol/)
  })
  it('꺼짐(기본) — 같은 명령줄이어도 codex 끼리 리뷰는 고르지 않는다(ready 아님) · 대조군: 위 통과는 설정 때문이다', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: routingArgs(fx, { enabled: false }) })
    assert.notEqual(r.status, 0)
    assert.ok(!/\[CODEX\]\[REVIEW\] start/.test(r.out), 'codex 자체 리뷰가 실행됐다')
    assert.notEqual(r.manifest('2-1-a')?.completion?.verdict, 'ready')
  })
})

// ── 👤 2026-09-26 20:5x 「opus 를 astra 로 대체 · astra 하던 일을 opus 가」 — astra 구현 → opus 리뷰(열람 증거 = Claude stream-json) ──
describe('[engine-e2e][codexDev.review] astra 구현 → opus 리뷰가 라우팅 경로에서 완주한다(T6 = 다른 제공자 · Claude 열람 증거)', { timeout: 240_000 }, () => {
  const routingArgs = (fx, codexDev) => {
    const p = join(fx.T, 'routing.json')
    writeFileSync(p, JSON.stringify({ modelPolicy: { enabled: true, codexDev }, providers: { claude: { enabled: true, max: 3 }, codex: { enabled: true, max: 1, roles: ['review', 'dev'] } } }))
    return ['--routing-config', p, '--model-state-dir', fx.state, '--policy-assigned', '--batch-kind', 'new',
      '--stages', 'dev,review', '--dev-model', 'codex:gpt-6-astra', '--review-model', 'opus']
  }
  it('켜짐 — [CODEX][DEV](astra) → qa → [CLAUDE][REVIEW](opus) → ready · 매니페스트 구현 codex/리뷰 claude', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: routingArgs(fx, { enabled: true, maxRisk: 10, models: ['codex:gpt-6-astra'], review: 'opus' }), env: { E2E_CLAUDE_TRACE: '1' } })
    assert.equal(r.status, 0, r.out.slice(-4000))
    assert.match(r.out, /\[CODEX\]\[DEV\] start model=codex:gpt-6-astra/)
    assert.match(r.out, /\[CLAUDE\]\[REVIEW\] start model=opus/)
    assert.ok(!/REVIEW STOP/.test(r.out), 'same-provider STOP 이 났다')
    assert.match(r.calls, /codex workspace-write 2-1-a/)
    assert.ok(!r.calls.includes('codex read-only'), 'codex 리뷰가 실행됐다')
    const m = r.manifest('2-1-a')
    assert.equal(m.completion.verdict, 'ready', JSON.stringify(m.completion.notVerified))
    assert.deepEqual([m.workers.dev.provider, m.workers.dev.model, m.review.provider, m.review.model], ['codex', 'gpt-6-astra', 'claude', 'opus'])
    assert.equal(m.completion.criteria.find((c) => c.id === 'T6').result, 'pass')
  })
  it('열람 증거 없는 opus 리뷰(스트림 추적 없음)는 ready 가 아니다 — 대조군: 위 통과는 실제 읽기 기록 때문이다', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args: routingArgs(fx, { enabled: true, maxRisk: 10, models: ['codex:gpt-6-astra'], review: 'opus' }) })
    assert.match(r.out, /\[CLAUDE\]\[REVIEW\] start model=opus/)
    assert.notEqual(r.manifest('2-1-a')?.completion?.verdict, 'ready')
  })
})

// ── 2026-12-25 Baroos 1-282 — 작업자 시간 초과를 통신 장애로 적어 뒤 스토리 5건이 모델을 못 고르고 바로 멈췄다 ──────────────
describe('[engine-e2e][작업자 시간 초과] 그 스토리만의 일이다 — 공유 모델 상태를 막지 않는다', { timeout: 400_000 }, () => {
  const setup = ({ codex = false } = {}) => {
    const fx = makeFixture({ stories: { '2-1-a': 'src/a.ts', '2-2-b': 'src/b.ts' } })
    const p = join(fx.T, 'routing.json')
    writeFileSync(p, JSON.stringify({ modelPolicy: { enabled: true, ...(codex ? { codexDev: { enabled: true, maxRisk: 10 } } : {}) }, providers: { claude: { enabled: true, max: 3 }, codex: { enabled: codex, max: 1, roles: ['review', 'dev'] } } }))
    const args = ['--routing-config', p, '--model-state-dir', fx.state, '--batch-kind', 'new', '--stages', 'dev', ...(codex ? ['--providers', 'claude,codex'] : ['--no-codex'])]
    return { fx, args }
  }
  const info = (r) => JSON.parse(r.log('exit-info.json') || 'null')
  const failures = (fx) => readModelHealth(fx.state).events.filter((e) => e.kind !== 'success')
  const starts = (r) => r.out.match(/\[(CLAUDE|CODEX)\]\[DEV\] start/g) ?? []

  it('(가) 시간 초과 → 종전처럼 exit 5 · exit-info 는 worker-timeout · 차단 기록 0 · 같은 제공자의 다른 모델로 또 돌리지 않는다 · 바로 뒤 스토리는 기다림 없이 시작', () => {
    const { fx, args } = setup()
    const r = runEngine(fx, { args, timeoutMin: '0.1', env: { E2E_DEV_ACTION: 'hang' } })
    assert.equal(r.status, 5, r.out.slice(-3000))
    assert.match(r.out, /exit=1 \(TIMEOUT\)/)
    const i = info(r)
    assert.deepEqual([i.code, i.kind, i.story, i.stage, i.provider], [5, 'worker-timeout', '2-1-a', 'dev', 'claude'])
    assert.match(i.why, /작업자 시간 초과/)
    assert.deepEqual(failures(fx), [])
    assert.equal(starts(r).length, 1, r.out.slice(-3000))
    const next = runEngine(fx, { args, stories: '2-2-b' })
    assert.match(next.calls, /^dev 2-2-b$/m, next.out.slice(-3000))
    assert.doesNotMatch(next.out, /가용 모델 없음|잠깐 막힘/)
  })
  it('codex 작업자의 시간 초과도 같다 — 종전에 있던 다른 제공자로의 한 번 전환만 남고(그쪽도 시간 초과면 거기서 끝) 어느 쪽도 차단하지 않는다', () => {
    const { fx, args } = setup({ codex: true })
    const r = runEngine(fx, { args, timeoutMin: '0.1', env: { E2E_DEV_ACTION: 'hang', E2E_CODEX_HANG: '1' } })
    assert.equal(r.status, 5, r.out.slice(-3000))
    assert.deepEqual(starts(r), ['[CODEX][DEV] start', '[CLAUDE][DEV] start'])
    assert.equal(info(r).kind, 'worker-timeout')
    assert.deepEqual(failures(fx), [])
  })
  it('(나) 진짜 통신 장애(5xx)는 종전대로 제공자 차단으로 적고 exit 5 routing-blocked', () => {
    const { fx, args } = setup() // opus·fable 이 남아도 이 단계에서 이미 실패했으면 기다리지 않는다
    const r = runEngine(fx, { args, env: { E2E_DEV_ACTION: '5xx' } })
    assert.equal(r.status, 5, r.out.slice(-3000))
    assert.deepEqual(failures(fx).map((e) => [e.kind, e.scope, e.story]), [['transient', 'claude', '2-1-a']])
    assert.equal(info(r).kind, 'routing-blocked')
    assert.doesNotMatch(r.out, /잠깐 막힘/)
  })
  it('(다) 통신 장애의 짧은 차단만 남았으면 풀릴 때까지 한 번 기다렸다 시작한다', () => {
    const { fx, args } = setup()
    const { retryAt } = recordModelEvent(fx.state, { model: 'opus', kind: 'transient', retryAt: Date.now() + 40_000 })
    const r = runEngine(fx, { args })
    assert.equal((r.out.match(/잠깐 막힘/g) ?? []).length, 1, r.out.slice(-3000))
    assert.match(r.calls, /^dev 2-1-a$/m, r.out.slice(-3000))
    assert.ok(Date.now() >= retryAt)
    assert.doesNotMatch(r.out, /가용 모델 없음/)
  })
  it('(라) 한도 차단은 곧 풀려도 기다리지 않고 exit 5', () => {
    const { fx, args } = setup()
    for (const model of ['sonnet', 'opus', 'fable']) recordModelEvent(fx.state, { model, kind: 'limit', retryAt: Date.now() + 90_000 })
    const r = runEngine(fx, { args })
    assert.equal(r.status, 5, r.out.slice(-3000))
    assert.equal(info(r).kind, 'routing-blocked')
    assert.doesNotMatch(r.out, /잠깐 막힘/)
    assert.doesNotMatch(r.calls, /^dev /m)
  })
})

// ── 2026-12-25 BarosBid 1-17 — 시험 4회 실패 → STOP 잔여물 보존 커밋 → 다음 회차는 변경분이 문서뿐이라 관문 0개로 통과했다 ──────────────
describe('[engine-e2e][검사 범위 이월] 통과 못 한 코드는 커밋된 뒤에도 실제 관문을 통과해야 끝난다', { timeout: 900_000 }, () => {
  const K = '2-1-a'
  const head = (fx) => git(fx.proj, ['rev-parse', 'HEAD']).stdout.trim()
  const commit = (fx, msg, files = {}) => {
    for (const [p, body] of Object.entries(files)) writeFileSync(join(fx.proj, p), body)
    ok(git(fx.proj, ['add', '-A', '--', '.', ':(exclude).auto-batch-worktree']), 'add'); ok(git(fx.proj, ['commit', '-q', '--allow-empty', '-m', msg]), 'commit')
    return head(fx)
  }
  /** 러너 실행 폴더 모양 — 표식 파일 + auto/* 갈래. 리뷰 기준점도 적어 둔다. */
  const setup = (o) => {
    const fx = makeFixture(o)
    ok(git(fx.proj, ['switch', '-q', '-c', 'auto/2026-12-25']), 'switch')
    writeFileSync(join(fx.proj, '.auto-batch-worktree'), '')
    const base = head(fx)
    for (const k of Object.keys(o?.stories ?? { [K]: 1 })) { const md = join(fx.art, `${k}.md`); writeFileSync(md, readFileSync(md, 'utf8').replace(`# Story ${k}`, `# Story ${k}\nbaseline_commit: ${base}`)) }
    commit(fx, 'baseline')
    return fx
  }
  const preserve = (fx, label = '회수 2-1 공통 실패 원인 먼저', exitCode = 1) => { const r = preserveStopLeftovers({ cwd: fx.proj, label, exitCode }); assert.ok(r.committed, JSON.stringify(r)); return r.committed }
  const stateOf = (fx) => JSON.parse(readFileSync(join(fx.art, 'auto-pipeline-logs', 'state.json'), 'utf8'))
  const writeState = (fx, s) => { writeFileSync(join(fx.art, 'auto-pipeline-logs', 'state.json'), JSON.stringify(s)) }
  const info = (r) => JSON.parse(r.log('exit-info.json') || 'null')
  const source = (r, k = K) => r.manifest(k)?.quality?.risk?.source ?? []
  const stop = (label) => `chore(batch): STOP 잔여물 보존 — ${label} (exit 1) · 워커가 본 트리에 남긴 미완 변경 6건 · 다음 라운드/사람 검토 대상`
  const tick = (fx, ...keys) => { for (const k of keys) { const md = join(fx.art, `${k}.md`); writeFileSync(md, readFileSync(md, 'utf8').replace('- [ ] T1', '- [x] T1')) } }
  const doc = (fx, k) => { const p = `_bmad-output/implementation-artifacts/${k}.md`; return { [p]: readFileSync(join(fx.proj, p), 'utf8') + '\n- 작업 기록\n' } }
  const DONE = '2026-12-25T00:00:00.000Z'

  it('실패 → 보존 커밋 → 다음 회차도 실제 관문이 돌고 실패가 남는다 · 남의 파일은 안 섞인다 · 고치면 실제 관문으로 통과하고 기록이 지워진다 · 통과 뒤에는 다시 안 돌린다', () => {
    const fx = setup()
    const base = head(fx)
    const first = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'bad-code' } })
    assert.equal(first.status, 1, first.out.slice(-3000))
    preserve(fx)
    commit(fx, 'auto(2-2-b): 남의 스토리', { 'src/other.ts': 'export const untested = 1\n' })

    const again = runEngine(fx, { args: ['--stages', 'dev'] }) // dev 완료 기록 → 검사만
    assert.equal(again.status, 1, '관문 0개로 통과했다 ' + again.out.slice(-3000))
    assert.ok(again.manifest(K).quality.gates.some((g) => g.name === 'unit' && g.result === 'fail'), '관문이 실제로 돌지 않았다')
    assert.deepEqual(source(again), ['src/a.ts'], '남의 파일이 변경분에 들어갔다')
    assert.equal(stateOf(fx).done[`${K}::qa`], undefined)
    const rec = stateOf(fx).unverified[K]
    assert.deepEqual([rec.base, rec.live], [base, null])
    assert.ok(rec.files.includes('src/a.ts') && !rec.files.includes('src/other.ts') && !rec.files.some((p) => p.startsWith('_bmad-output/')), JSON.stringify(rec.files))
    preserve(fx)

    const fixed = runEngine(fx, { args: ['--stages', 'dev', '--auto-repair', '1'], env: { E2E_REPAIR_FIX: '1' } })
    assert.equal(fixed.status, 0, fixed.out.slice(-3000))
    assert.match(fixed.out, /qa GREEN \(수리 1회 후\)/)
    assert.ok(fixed.manifest(K).quality.gates.length >= 4)
    assert.deepEqual(source(fixed), ['src/a.ts'])
    const passed = stateOf(fx)
    assert.equal(passed.unverified[K], undefined, '통과한 뒤에도 기록이 남았다')
    assert.equal(passed.quality[K].result.testEvidence.cases, 3, '이월된 범위의 시험이 0건으로 적혔다')
    preserve(fx, '회수 2-1', 8)

    commit(fx, 'auto(2-3-c): 또 남의 스토리', { 'src/other2.ts': 'export const untested = 2\n' })
    const closeout = runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex', '--force'] })
    assert.equal(closeout.status, 0, closeout.out.slice(-3000))
    assert.match(closeout.out, /QA 재검증/)
    assert.deepEqual([closeout.manifest(K).quality.risk.category, closeout.manifest(K).quality.gates], ['docs', []], '이미 통과한 코드를 다시 돌렸다')
    assert.equal(closeout.manifest(K).completion.verdict, 'ready')
    assert.equal(stateOf(fx).unverified[K], undefined)
  })

  it('엔진 폴더 — 워커가 새로 만든 파일은 다음 회차에도 검사하고 · 고쳤다가 되돌려진 엔진 사본은 뒤의 엔진 설치 때문에 이 스토리 변경이 되지 않는다', () => {
    const fx = setup()
    mkdirSync(join(fx.proj, 'tools', 'auto'), { recursive: true })
    commit(fx, 'chore(engine): v1', { 'tools/auto/watchdog.mjs': 'export const w = 1\n' })
    writeFileSync(join(fx.proj, 'tools/auto/watchdog.mjs'), 'export const w = 99\n'); writeFileSync(join(fx.proj, 'tools/auto/project-worker.mjs'), 'export const p = 1\n')
    assert.equal(runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'bad-code' } }).status, 1)
    const files = stateOf(fx).unverified[K].files
    assert.ok(files.includes('tools/auto/project-worker.mjs') && !files.includes('tools/auto/watchdog.mjs'), JSON.stringify(files))
    preserve(fx)
    commit(fx, 'chore(engine): v2', { 'tools/auto/watchdog.mjs': 'export const w = 2\n' })
    const again = runEngine(fx, { args: ['--stages', 'dev'] })
    assert.equal(again.status, 1, again.out.slice(-3000))
    assert.deepEqual([...source(again)].sort(), ['src/a.ts', 'tools/auto/project-worker.mjs'])
  })

  it('이월된 코드가 고칠 것 없이 통과해도(시험은 앞 커밋에 있다) 완료 판정이 새 시험 0건으로 막히지 않는다', () => {
    const fx = setup()
    assert.equal(runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'bad-code' } }).status, 1)
    preserve(fx)
    commit(fx, '사람이 고침', { 'src/a.ts': 'export const v = 1\n' })
    const qa = runEngine(fx, { args: ['--stages', 'dev'] })
    assert.equal(qa.status, 0, qa.out.slice(-3000))
    assert.equal(stateOf(fx).quality[K].result.testEvidence.cases, 3)
    const review = runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex', '--force'] }) // 지문이 같으니 저장된 검사 결과를 읽는다
    assert.equal(review.status, 0, review.out.slice(-3000))
    assert.deepEqual([review.manifest(K).completion.verdict, review.manifest(K).completion.criteria.find((c) => c.id === 'T2').result], ['ready', 'pass'], JSON.stringify(review.manifest(K).completion.criteria))
  })

  const routed = (fx) => {
    const p = join(fx.T, 'routing.json')
    writeFileSync(p, JSON.stringify({ modelPolicy: { enabled: true }, providers: { claude: { enabled: true, max: 3 }, codex: { enabled: false } } }))
    return ['--routing-config', p, '--model-state-dir', fx.state, '--batch-kind', 'new', '--stages', 'dev', '--no-codex']
  }
  it('dev 도중 시간 초과(exit 5) → 보존 커밋 → 다음 회차 dev 가 문서만 고쳐도 앞 코드가 검사된다', () => {
    const fx = setup()
    const args = routed(fx), base = head(fx)
    const cut = runEngine(fx, { args, timeoutMin: '0.1', env: { E2E_DEV_ACTION: 'code-hang' } })
    assert.equal(cut.status, 5, cut.out.slice(-3000))
    preserve(fx, '신규 2-1', 5)
    const next = runEngine(fx, { args, env: { E2E_DEV_ACTION: 'docs-only' } })
    assert.equal(next.status, 1, '검사 안 된 코드가 통과했다 ' + next.out.slice(-3000))
    assert.deepEqual(source(next), ['src/a.ts'])
    assert.equal(stateOf(fx).unverified[K].base, base)
  })

  it('엔진이 강제로 죽어 정리 못 함(live 남음) → 감시자 보존 커밋(스토리 이름 없음 · 스토리 문서도 그대로) → 내 것이라는 근거가 없어 좁히지 않는다 · 그 코드가 검사된다', async () => {
    const fx = setup()
    const base = head(fx)
    const child = spawn(...engineCall(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'code-hang' } }))
    for (let i = 0; i < 600 && !existsSync(join(fx.proj, 'src', 'a.ts')); i++) await new Promise((r) => setTimeout(r, 100))
    assert.ok(existsSync(join(fx.proj, 'src', 'a.ts')))
    const closed = new Promise((r) => child.on('exit', r)); child.kill('SIGKILL'); await closed
    assert.equal(stateOf(fx).unverified?.[K]?.live, base, '돌던 자리가 기록에 없다')
    preserve(fx, '감시자 — 죽은 lock(pid 1)', null)
    commit(fx, '남의 커밋', { 'src/other.ts': 'export const untested = 1\n' })
    const next = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_DEV_ACTION: 'docs-only' } })
    assert.equal(next.status, 1, next.out.slice(-3000))
    assert.deepEqual(source(next).sort(), ['src/a.ts', 'src/other.ts'])
    assert.equal(stateOf(fx).unverified[K].files, null)
  })

  it('강제 종료 뒤 이어받기 — 남의 착지·로그 정리 커밋이 먼저여도 내 보존 커밋의 파일이 검사된다 · 번호 없는 보존은 내 스토리 문서를 바꿨으면 내 것 · 내 것이 없으면 좁히지 않는다', () => {
    const CASES = [
      ['병렬 착지 순서', (fx) => { commit(fx, 'chore(batch): landing 전 로그 정리(추적 로그 dirty → cherry-pick 거부 방지)'); commit(fx, stop('2-2-b (병렬 DEV · STOP)'), { 'src/b.ts': 'export const b = 1\n' }); commit(fx, stop('2-1-a (병렬 DEV · STOP)'), { 'src/a.ts': 'export const a = 1\n' }) }, ['src/a.ts']],
      ['감시자 이름', (fx) => { commit(fx, 'auto(2-2-b): 남의 스토리', { 'src/b.ts': 'export const b = 1\n' }); commit(fx, stop('감시자 — 죽은 lock(pid 21)'), { 'src/a.ts': 'export const a = 1\n', ...doc(fx, K) }) }, ['src/a.ts']],
      ['내 것 없음', (fx) => { commit(fx, stop('2-2-b (병렬 DEV · STOP)'), { 'src/b.ts': 'export const b = 1\n' }); commit(fx, '이름 없는 커밋', { 'src/a.ts': 'export const a = 1\n' }) }, ['src/a.ts', 'src/b.ts'], null],
    ]
    for (const [name, commits, files, recorded] of CASES) {
      const fx = setup({ stories: { [K]: 'src/a.ts', '2-2-b': 'src/b.ts' } })
      tick(fx, K, '2-2-b')
      const live = commit(fx, 'docs')
      commits(fx)
      writeState(fx, { done: { [K + '::dev']: DONE }, unverified: { [K]: { base: live, files: [], live } } })
      const r = runEngine(fx, { args: ['--stages', 'dev'] })
      assert.equal(r.status, 1, name + ' — 검사 안 된 코드가 통과했다 ' + r.out.slice(-2000))
      assert.deepEqual(source(r).sort(), files, name)
      const rec = stateOf(fx).unverified[K]
      assert.equal(rec.base, live, name)
      if (recorded === null) assert.equal(rec.files, null, name)
      else assert.deepEqual(rec.files.filter((p) => p.startsWith('src/')), files, name)
    }
  })

  it('민감 이름의 소스가 실패 → 보존 → 다음 회차에도 검사된다 · 그 이름은 state.json 에 없다', () => {
    const fx = setup({ stories: { [K]: 'src/id_rsaFormat.ts' } })
    const first = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_QA_EXIT: '1' } })
    assert.equal(first.status, 1, first.out.slice(-3000))
    assert.doesNotMatch(first.log('state.json'), /id_rsaFormat/)
    assert.equal(stateOf(fx).unverified[K].files, null)
    preserve(fx)
    const again = runEngine(fx, { args: ['--stages', 'dev'], env: { E2E_QA_EXIT: '1' } })
    assert.equal(again.status, 1, '관문 0개로 통과했다 ' + again.out.slice(-3000))
    assert.deepEqual(source(again), ['src/id_rsaFormat.ts'])
    assert.doesNotMatch(again.log('state.json'), /id_rsaFormat/)
  })

  it('--quality-base 를 명시하면 남은 기록의 기준보다 그것을 쓴다 · 없는 커밋이면 저장하지 않고 보류한다', () => {
    const fx = setup()
    tick(fx, K)
    const base = commit(fx, 'docs'); commit(fx, '코드', { 'src/a.ts': 'export const a = 1\n' })
    writeState(fx, { done: { [K + '::dev']: DONE } })
    const gone = 'deadbeef'.repeat(5), run = (sha) => runEngine(fx, { args: ['--stages', 'dev', '--quality-base', sha] })
    const typo = run(gone)
    assert.deepEqual([typo.status, info(typo).kind], [1, 'quality-base-missing'], typo.out.slice(-3000))
    assert.equal(stateOf(fx).unverified?.[K], undefined, '없는 커밋을 저장했다')
    writeState(fx, { done: { [K + '::dev']: DONE }, unverified: { [K]: { base: gone, files: ['src/a.ts'], live: null } } })
    const r = run(base)
    assert.equal(r.status, 1, r.out.slice(-3000))
    assert.deepEqual(source(r), ['src/a.ts'])
    assert.equal(stateOf(fx).unverified[K].base, base)
    const apart = git(fx.proj, ['commit-tree', '-m', 'apart', 'HEAD^{tree}']).stdout.trim() // 있지만 이 갈래와 이어지지 않는 커밋
    assert.equal(info(run(apart)).kind, 'quality-base-missing')
    assert.equal(stateOf(fx).unverified[K].base, base, '못 쓰는 기준으로 덮어썼다')
  })

  it('보조 파일을 못 쓰는 고장이 qa 잠금을 쥔 채 끝나지 않는다', () => {
    const fx = setup(), lock = join(fx.state, 'qa.lock')
    mkdirSync(join(fx.art, 'auto-pipeline-logs', K + '-scope.json'))
    const r = runEngine(fx, { args: ['--stages', 'dev'], env: { AUTO_QA_MUTEX: lock } })
    assert.notEqual(r.status, 0)
    assert.match(r.out, /EISDIR|EPERM|EACCES/, r.out.slice(-2000))
    assert.equal(existsSync(lock), false, '죽은 잠금이 남았다')
  })


  it('기준 커밋이 없으면 HEAD 로 대신하지 않고 그 스토리만 보류한다 — 검사만 하는 회차 · dev 를 여는 회차 둘 다', () => {
    const fx = setup()
    const md = join(fx.art, `${K}.md`); writeFileSync(md, readFileSync(md, 'utf8').replace('- [ ] T1', '- [x] T1')); commit(fx, 'docs')
    const gone = 'deadbeef'.repeat(5)
    for (const done of [{ [`${K}::dev`]: '2026-12-25T00:00:00.000Z' }, {}]) {
      writeState(fx, { done, unverified: { [K]: { base: gone, files: ['src/a.ts'], live: null } } })
      const r = runEngine(fx, { args: ['--stages', 'dev'] })
      assert.equal(r.status, 1, r.out.slice(-3000))
      assert.deepEqual([info(r).kind, info(r).story], ['quality-base-missing', K])
      assert.doesNotMatch(r.calls, /^dev /m, '기준을 모르는데 작업자를 돌렸다')
      assert.doesNotMatch(r.out, /qa GREEN|구현자 기록 누락|시험 일꾼 시작 실패/)
      assert.equal(stateOf(fx).done[`${K}::qa`], undefined)
      assert.equal(stateOf(fx).unverified[K].base, gone)
    }
  })

  it('옛 상태(기록 없음 · dev 완료 · qa 없음) — 보존 커밋 제목에서 기준을 찾는다 · 1-1 과 1-17·11-1 을 섞지 않는다 · 완료 커밋 앞은 안 본다 · 못 찾으면 종전대로 HEAD', () => {
    const stories = { '1-1-a': 'src/a.ts', '1-17-b': 'src/b.ts', '1-2-c': 'src/c.ts' }
    const fx = setup({ stories })
    for (const k of Object.keys(stories)) { const md = join(fx.art, `${k}.md`); writeFileSync(md, readFileSync(md, 'utf8').replace('- [ ] T1', '- [x] T1')) }
    commit(fx, 'docs')
    commit(fx, stop('회수 1-1 옛 회차'), { 'src/old.ts': 'export const old = 1\n' })
    commit(fx, 'auto(1-1-a): dev+review 완료 — qa GREEN')
    commit(fx, stop('B3 11-1 마감 재검수'), { 'src/z.ts': 'export const z = 1\n' })
    const base = commit(fx, stop('회수 1-17 공통 실패 원인 먼저'), { 'src/b.ts': 'export const b = 1\n' })
    commit(fx, stop('B3 1-1 회수'), { 'src/a.ts': 'export const a = 1\n' })
    commit(fx, stop('1-1-a (병렬 DEV · STOP)'), { 'src/a2.ts': 'export const a2 = 1\n' })
    writeState(fx, { done: Object.fromEntries(Object.keys(stories).map((k) => [`${k}::dev`, '2026-12-24T00:00:00.000Z'])), unverified: { '9-9-x': { base, files: ['src/x.ts'], live: null } } })
    commit(fx, 'state')
    const r = runEngine(fx, { args: ['--stages', 'dev'], stories: '1-1-a' })
    assert.equal(r.status, 1, r.out.slice(-3000))
    assert.deepEqual(source(r, '1-1-a').sort(), ['src/a.ts', 'src/a2.ts'])
    const rec = stateOf(fx).unverified['1-1-a']
    assert.deepEqual([rec.base, rec.live, rec.files.filter((p) => p.startsWith('src/'))], [base, null, ['src/a.ts', 'src/a2.ts']])
    assert.deepEqual(stateOf(fx).unverified['9-9-x'], { base, files: ['src/x.ts'], live: null }, '남의 스토리 기록을 건드렸다')
    const none = runEngine(fx, { args: ['--stages', 'dev'], stories: '1-2-c' })
    assert.equal(none.status, 0, none.out.slice(-3000))
    assert.match(none.out, /\[1-2-c\][^\n]*보존 커밋을 못 찾/)
  })

  it('옛 상태 2차 — dev 도중 끊긴 것(완료 기록 없음) · 감시자 이름 커밋(스토리 문서로 가림) · 두 스토리가 같이 적힌 제목 · 한 번도 안 돈 새 스토리는 조용하다', () => {
    const fx = setup({ stories: { [K]: 'src/a.ts', '2-2-b': 'src/b.ts', '2-3-c': 'src/c.ts', '2-4-d': 'src/d.ts' } })
    tick(fx, '2-2-b', '2-3-c'); commit(fx, 'docs')
    commit(fx, stop('AUTO-1: 2-1 · 2-2 (회수)'), { 'src/b.ts': 'export const b = 1\n', ...doc(fx, '2-2-b') })
    commit(fx, stop('감시자 — 죽은 lock(pid 23)'), { 'src/c.ts': 'export const c = 1\n', ...doc(fx, '2-3-c') })
    commit(fx, stop('신규 2-1 · 2026-12-25 밤'), { 'src/a.ts': 'export const a = 1\n' })
    commit(fx, stop('신규 2-4'), doc(fx, '2-4-d')) // 문서만 남긴 보존(만들기 단계) — 검사할 코드가 없다
    writeState(fx, { done: { '2-2-b::dev': DONE, '2-3-c::dev': DONE } }); commit(fx, 'state')
    for (const [k, file] of [[K, 'src/a.ts'], ['2-2-b', 'src/b.ts'], ['2-3-c', 'src/c.ts']]) {
      const r = runEngine(fx, { args: ['--stages', 'dev'], stories: k, env: { E2E_DEV_ACTION: 'docs-only' } })
      assert.equal(r.status, 1, k + ' — 검사 안 된 코드가 통과했다 ' + r.out.slice(-2000))
      assert.deepEqual(source(r, k), [file], k)
    }
    const fresh = runEngine(fx, { args: ['--stages', 'dev'], stories: '2-4-d' })
    assert.equal(fresh.status, 0, fresh.out.slice(-3000))
    assert.doesNotMatch(fresh.out, /\[2-4-d\][^\n]*보존 커밋/)
  })

  it('검토 무효 → 보존 커밋 → 다음 검토: File List 밖 수리 파일이 검토 입력·필수 열람에 들어간다 · 안 읽으면 done 이 아니고 읽으면 done 이고 기록이 지워진다', () => {
    const fx = setup()
    const first = runEngine(fx, { args: ['--stages', 'dev,review', '--review-model', 'codex', '--auto-repair', '2'], env: { E2E_REVIEW_EDIT: 'break', E2E_REPAIR_FIX: '1', E2E_REPAIR_EXTRA: 'src/helper.ts' } })
    assert.equal(first.status, 8, first.out.slice(-3000))
    const pending = stateOf(fx).rereview?.[K]
    assert.ok(pending?.includes('src/helper.ts') && pending.includes('src/a.ts') && !pending.some((p) => p.startsWith('_bmad-output/')), JSON.stringify(pending))
    preserve(fx, '회수 2-1', 8)
    const review = (env = {}) => runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex', '--force'], env })
    const notDone = (r, what) => {
      assert.equal(r.status, 4, what + ' ' + r.out.slice(-3000))
      assert.match(r.out, /읽은 기록 없이[^\n]*src\/helper\.ts/, what)
      assert.match(r.prompt, /^ {2}- src\/helper\.ts$/m, what + ' — 검토 입력에 없다')
      assert.doesNotMatch(readFileSync(join(fx.art, K + '.md'), 'utf8'), /^Status: done/m)
      assert.deepEqual(stateOf(fx).rereview[K], pending, what)
    }
    writeFileSync(join(fx.proj, 'src', 'a.ts'), readFileSync(join(fx.proj, 'src', 'a.ts'), 'utf8') + '// 메모\n')
    notDone(review(), '작업 트리에 다른 코드 변경이 있는 회차(범위 = HEAD 대비)')
    ok(git(fx.proj, ['checkout', '--', 'src/a.ts']), 'checkout')
    const closeout = review()
    notDone(closeout, '커밋된 라운드(범위 = baseline 부터)')
    assert.match(closeout.reviewDiff, /^diff --git a\/src\/helper\.ts b\/src\/helper\.ts$/m)
    const read = review({ E2E_CODEX_READ_ALL: '1' })
    assert.equal(read.status, 0, read.out.slice(-3000))
    assert.match(readFileSync(join(fx.art, K + '.md'), 'utf8'), /^Status: done$/m)
    assert.deepEqual(stateOf(fx).rereview, {})
  })
  it('다시 볼 파일과 이름만 같은 다른 파일을 읽은 것은 읽은 것이 아니다', () => {
    const fx = setup()
    mkdirSync(join(fx.proj, 'src', 'z(1)')); commit(fx, '이웃 파일', { 'src/z(1)/a.ts': 'export const z = 1\n' })
    const first = runEngine(fx, { args: ['--stages', 'dev,review', '--review-model', 'codex', '--auto-repair', '2'], env: { E2E_REVIEW_EDIT: 'break', E2E_REPAIR_FIX: '1', E2E_REPAIR_EXTRA: 'src/z(1)/a.ts' } })
    assert.equal(first.status, 8, first.out.slice(-3000))
    preserve(fx, '회수 2-1', 8)
    const review = (env = {}) => runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex', '--force'], env })
    const r = review() // 스텁은 목록의 첫 파일(src/a.ts)만 연다
    assert.equal(r.status, 4, r.out.slice(-3000))
    assert.match(r.out, /읽은 기록 없이[^\n]*src\/z\(1\)\/a\.ts/)
    const read = review({ E2E_CODEX_READ_ALL: '1' })
    assert.equal(read.status, 0, read.out.slice(-3000))
  })
  it('검토 뒤 수리한 파일은 다시 검사하기 전에 적어 둔다 — 검사 도중 강제로 끊겨도 남는다', async () => {
    const fx = setup(), file = join(fx.art, 'auto-pipeline-logs', 'state.json')
    let before = false // 아직 통과 못 한 범위가 남아 있는 동안(= 검사 전) 적혔는가
    const run = spawn(...engineCall(fx, { args: ['--stages', 'dev,review', '--review-model', 'codex', '--auto-repair', '2'], env: { E2E_REVIEW_EDIT: 'break', E2E_REPAIR_FIX: '1', E2E_REPAIR_EXTRA: 'src/helper.ts' } }))
    run.stdout.resume(); run.stderr.resume()
    const timer = setInterval(() => { try { const s = JSON.parse(readFileSync(file, 'utf8')); if (s.unverified?.[K] && s.rereview?.[K]?.includes('src/helper.ts')) before = true } catch { /* 쓰는 중 */ } }, 50)
    await new Promise((r) => run.on('exit', r)); clearInterval(timer)
    assert.ok(before)
  })
  it('검토 뒤 수리가 끝내 실패(exit 1)해도 수리한 파일을 다음 검토가 볼 목록에 남긴다', () => {
    const fx = setup()
    const r = runEngine(fx, { args: ['--stages', 'dev,review', '--review-model', 'codex', '--auto-repair', '1'], env: { E2E_REVIEW_EDIT: 'break', E2E_REPAIR_FIX: 'extra-only', E2E_REPAIR_EXTRA: 'src/helper.ts' } })
    assert.equal(r.status, 1, r.out.slice(-3000))
    assert.ok(stateOf(fx).unverified?.[K], '통과 못 한 범위가 남아야 한다')
    assert.ok(stateOf(fx).rereview?.[K]?.includes('src/helper.ts'), JSON.stringify(stateOf(fx).rereview))
  })
})

// ── 2026-12-25 — 리뷰 뒤 QA 재검증의 자동 수리가 코드를 바꿨는데, 고치기 전 코드를 읽은 리뷰로 완료됐다 ──────────────────────────
describe('[engine-e2e][옛 코드를 본 리뷰] 리뷰 뒤에 코드가 바뀌면 그 리뷰로 완료하지 않는다', { timeout: 400_000 }, () => {
  const args = ['--stages', 'dev,review', '--review-model', 'codex', '--auto-repair', '2']
  it('리뷰 clean → 재검증 실패 → 수리로 코드 변경 → 통과: done 이 아니라 리뷰 대기(exit 8) · 리뷰 기록 없음 · 편성기가 마감 재검수로 읽을 상태', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args, env: { E2E_REVIEW_EDIT: 'break', E2E_REPAIR_FIX: '1' } })
    assert.match(r.out, /QA 재검증[\s\S]*\[REPAIR\] 수리 1\/2[\s\S]*qa GREEN/, r.out.slice(-3000))
    assert.equal(r.status, 8, r.out.slice(-3000))
    const s = JSON.parse(r.log('state.json')), i = JSON.parse(r.log('exit-info.json'))
    assert.deepEqual([s.done['2-1-a::review'], s.reviews?.['2-1-a'], i.kind], [undefined, undefined, 'review-pending'])
    assert.deepEqual([Boolean(s.done['2-1-a::dev']), Boolean(s.done['2-1-a::qa']), s.quality['2-1-a'].result.qaExit, s.quality['2-1-a'].result.policy.verdict], [true, true, 0, 'ready'])
    assert.match(readFileSync(join(fx.art, '2-1-a.md'), 'utf8'), /^Status: review$/m)
    assert.match(readFileSync(join(fx.art, 'sprint-status.yaml'), 'utf8'), /^ {2}2-1-a: review$/m)
    const { queue } = plan({ root: fx.proj, stateDir: join(fx.T, 'plan-state'), today: '2026-12-25', config: { epicOrder: [2] } })
    assert.deepEqual(queue.batches.map((b) => [b.stories, b.stages]), [[['2-1-a'], ['review']]], JSON.stringify(queue._편성?.excluded))
    assert.equal((r.calls.match(/^codex read-only 2-1-a$/gm) ?? []).length, 1, '같은 실행에서 리뷰를 다시 돌렸다')
  })
  it('대조군 — 리뷰가 끝난 뒤 코드가 그대로면(재검증만 하고 수리 없음) 종전대로 done', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args, env: { E2E_REVIEW_EDIT: 'comment' } })
    assert.match(r.out, /QA 재검증/)
    assert.equal(r.status, 0, r.out.slice(-3000))
    assert.match(readFileSync(join(fx.art, '2-1-a.md'), 'utf8'), /^Status: done$/m)
  })
  it('단계 순서가 review → dev 여도 뒤의 수리로 코드가 바뀌면 무효 → 리뷰 대기(exit 8)', () => {
    const fx = makeFixture()
    assert.equal(runEngine(fx, { args: ['--stages', 'dev'] }).status, 0)
    const r = runEngine(fx, { args: ['--stages', 'review,dev', '--review-model', 'codex', '--auto-repair', '2', '--force'], env: { E2E_DEV_ACTION: 'bad-code', E2E_REPAIR_FIX: '1', E2E_REPAIR_EXTRA: 'src/helper.ts' } })
    assert.equal(r.status, 8, r.out.slice(-3000))
    const s = JSON.parse(r.log('state.json'))
    assert.deepEqual([JSON.parse(r.log('exit-info.json')).kind, s.done['2-1-a::review'], s.reviews?.['2-1-a']], ['review-pending', undefined, undefined])
    assert.ok(s.rereview['2-1-a'].includes('src/helper.ts'))
  })
  it('무효가 된 스토리의 변경이 남아 있으면 다음 스토리로 가지 않는다 — 수리 코드가 다음 스토리 커밋에 섞이지 않게(exit 8)', () => {
    const fx = makeFixture({ stories: { '2-1-a': 'src/a.ts', '2-2-b': 'src/b.ts' } })
    const r = runEngine(fx, { args: [...args, '--commit', '--branch', 'auto/x'], stories: '2-1-a,2-2-b', env: { E2E_REVIEW_EDIT: 'break', E2E_REPAIR_FIX: '1' } })
    assert.equal(r.status, 8, r.out.slice(-3000))
    assert.doesNotMatch(r.calls, /^dev 2-2-b$/m)
    assert.deepEqual(commitsAhead(fx.proj), [])
    assert.match(r.out, /배치를 여기서 멈춘다[^\n]*2-2-b/)
    assert.equal(JSON.parse(r.log('exit-info.json')).story, '2-1-a')
  })
  it('검토 전용 배치에서 지적이 남은 스토리의 수리 코드도 다음 스토리 커밋에 섞이지 않는다', () => {
    const fx = makeFixture({ stories: { '2-1-a': 'src/a.ts', '2-2-b': 'src/b.ts' } })
    assert.equal(runEngine(fx, { args: ['--stages', 'dev'], stories: '2-1-a,2-2-b' }).status, 0)
    const base = git(fx.proj, ['rev-parse', 'HEAD']).stdout.trim()
    for (const k of ['2-1-a', '2-2-b']) { const md = join(fx.art, `${k}.md`); writeFileSync(md, readFileSync(md, 'utf8').replace(`# Story ${k}`, `# Story ${k}\nbaseline_commit: ${base}`)) }
    ok(git(fx.proj, ['switch', '-q', '-c', 'auto/x']), 'switch'); ok(git(fx.proj, ['add', '-A']), 'add'); ok(git(fx.proj, ['commit', '-qm', 'dev']), 'commit')
    const r = runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex', '--auto-repair', '2', '--commit', '--branch', 'auto/x'], stories: '2-1-a,2-2-b', env: { E2E_REVIEW_EDIT: 'break', E2E_CODEX_PATCH: '1', E2E_REPAIR_FIX: '1', E2E_REPAIR_EXTRA: 'src/helper.ts' } })
    assert.equal(r.status, 8, r.out.slice(-3000))
    assert.equal(JSON.parse(r.log('exit-info.json')).kind, 'recovery-pending')
    assert.doesNotMatch(r.calls, /^codex read-only 2-2-b$/m)
  })
  it('검토만 다시 도는 회차 — 검토 기록이 유효해도 통과 못 한 범위가 남아 있으면 건너뛰지 않고 QA 를 다시 연다', () => {
    const fx = makeFixture()
    const first = runEngine(fx, { args: ['--stages', 'dev,review', '--review-model', 'codex'], env: { E2E_REVIEW_EDIT: 'break' } })
    assert.equal(first.status, 1, first.out.slice(-3000))
    assert.ok(JSON.parse(first.log('state.json')).done['2-1-a::review'])
    const r = runEngine(fx, { args: ['--stages', 'review', '--review-model', 'codex'], env: { E2E_CODEX_READ_ALL: '1' } })
    assert.equal(r.status, 1, '검사 못 한 채 끝났다 ' + r.out.slice(-3000))
    assert.equal((r.calls.match(/^codex read-only 2-1-a$/gm) ?? []).length, 2)
    assert.match(r.out, /QA 재검증[\s\S]*qa RED/)
  })
  it('리뷰가 지적을 남긴 뒤 수리가 돌아도 종전 흐름 그대로 — 열린 지적이 남아 회수로 간다(완료·리뷰 대기 아님)', () => {
    const fx = makeFixture()
    const r = runEngine(fx, { args, env: { E2E_REVIEW_EDIT: 'break', E2E_CODEX_PATCH: '1', E2E_REPAIR_FIX: '1' } })
    assert.equal(r.status, 8, r.out.slice(-3000))
    const s = JSON.parse(r.log('state.json'))
    assert.equal(JSON.parse(r.log('exit-info.json')).kind, 'recovery-pending')
    assert.ok(s.done['2-1-a::review'], '지적을 남긴 리뷰 기록이 지워졌다')
  })
})
