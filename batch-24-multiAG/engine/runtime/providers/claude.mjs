// providers/claude.mjs — Claude Code 워커 어댑터 (종전 runClaude 의 실행부를 그대로 옮긴 것).
//
// 인자 계약은 **종전과 같다** — `claude -p [--model X] --permission-mode acceptEdits [--settings <path>]`.
// 권한 우회 플래그는 의도적으로 없다(엔진 가드레일).
//
// 2026-09-02 하드닝(codex-review-r1 #6): 종전에는 위 인자들을 **문자열로 이어 붙여** `shell:true` 로 돌렸다.
// 모델 값이 `opus & git push origin HEAD:main` 이면 cmd.exe 가 두 번째 명령을 실행했고, 공백이 든
// `CLAUDE_BIN=C:\Program Files\…\claude.cmd` 는 반대로 실행조차 되지 않았다. 이제 **실행파일과 argv 를 분리**해
// `shell:false` 로 spawn 하고, Windows `.cmd` 심만 spawn-safe 의 전용 cmd.exe 경로로 간다(메타문자는 거부).
import { spawnSync } from 'node:child_process'
import { assertSafeModel, assertSafePath, spawnSafe, UnsafeArgumentError } from './spawn-safe.mjs'
import { CLAUDE_EFFORTS } from '../model-policy.mjs'
import { sweepOrphanFollowers } from '../../spawn-deadline.mjs'

export const CLAUDE_PERM_MODE = 'acceptEdits'

/** 반환 `{ file, argv, display }` — display 는 로그 전용(종전 한 줄 표기 보존). 실행은 file+argv 로만 한다. */
export function buildClaudeCommand({ bin = 'claude', model = '', permMode = CLAUDE_PERM_MODE, settingsPath = null, stream = false, effort = '' } = {}) {
  if (effort && !CLAUDE_EFFORTS.includes(effort)) throw new UnsafeArgumentError('노력(effort)', effort)
  const file = assertSafePath(bin, 'CLAUDE_BIN')
  const argv = ['-p']
  if (model) argv.push('--model', assertSafeModel(model, '모델'))
  argv.push('--permission-mode', assertSafeModel(permMode, 'permission-mode'))
  if (settingsPath) argv.push('--settings', assertSafePath(settingsPath, 'settings 경로'))
  if (effort) argv.push('--effort', effort)
  if (stream) argv.push('--output-format', 'stream-json', '--verbose')
  const display = `${file} -p${model ? ` --model ${model}` : ''}${effort ? ` --effort ${effort}` : ''} --permission-mode ${permMode}${settingsPath ? ` --settings "${settingsPath}"` : ''}`
  return { file, argv, display: display + (stream ? ' --output-format stream-json --verbose' : '') }
}

/** 실행 — stdin 프롬프트 · 타임아웃 · stdout/stderr 수집. 반환 형태는 codex 어댑터와 동일 계약.
 *  `cmd` 에 buildClaudeCommand 의 반환값을 통째로 넘겨도 되고, file/argv 를 직접 줘도 된다.
 *  `env` 를 주면 그대로 자식에 전달한다 — git-guard 의 shim PATH 를 여기로 배선한다. */
export function runClaudeWorker({ cmd = null, file = null, argv = null, prompt, timeoutMs, env = undefined, spawn = spawnSync, sweep = null }) {
  const f = file ?? cmd?.file
  const a = argv ?? cmd?.argv ?? []
  const startedAt = Date.now()
  // 2026-12-16 — 작업자가 남긴 고아 `tail -f` 를 끝난 직후 정리한다(슬롯 래퍼를 붙잡아 다음 슬롯 거절 실사고).
  // 주입 spawn(시험)이면 기본은 건너뛴다 — 시험이 실제 컴퓨터의 프로세스를 훑지 않게.
  const sweeper = sweep ?? (spawn === spawnSync ? () => sweepOrphanFollowers({ sinceMs: startedAt - 1000 }) : () => {})
  const res = spawnSafe(f, a, {
    input: prompt,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs,
    ...(env ? { env } : {}),
  }, spawn)
  try { sweeper() } catch { /* 정리 실패는 작업 결과를 바꾸지 않는다 */ }
  return {
    provider: 'claude',
    events: parseClaudeTrace(res.stdout || ''),
    code: res.status ?? 1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    timedOut: Boolean(res.error && res.error.code === 'ETIMEDOUT'),
    lastMessage: null, // claude -p 는 stdout 전체가 응답이다
  }
}

/** Only successful tool results establish reads; assistant prose is never evidence. */
export function parseClaudeTrace(output) {
  const pending=new Map(),commandList=[],filePaths=[];
  for(const line of String(output).split(/\r?\n/)) {
    let event;try {event=JSON.parse(line);} catch {continue;}
    const content=event?.message?.content;
    if(!Array.isArray(content)) continue;
    for(const item of content) {
      if(event.type==='assistant' && item.type==='tool_use' && typeof item.id==='string') pending.set(item.id,item);
      if(event.type!=='user' || item.type!=='tool_result' || item.is_error===true) continue;
      const tool=pending.get(item.tool_use_id);if(!tool)continue;
      pending.delete(item.tool_use_id);
      if(tool.name==='Read' && typeof tool.input?.file_path==='string') filePaths.push(tool.input.file_path);
      if(tool.name==='Bash' && typeof tool.input?.command==='string') commandList.push(tool.input.command);
    }
  }
  return {commandList,filePaths:[...new Set(filePaths)]};
}
