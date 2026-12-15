# ops/run-hidden.ps1 — 예약작업이 부르는 숨김 기동 래퍼(콘솔 창이 떠서 키 입력으로 죽는 사고 방지).
# 사용(예약작업의 실행 명령):
#   powershell -NoProfile -ExecutionPolicy Bypass -File run-hidden.ps1 -RunnerDir C:\path\runner -Script tools\auto\run-night.mjs -ScriptArgs "--auto-plan" -Log C:\Users\me\.claude-auto\proj\slots.log
#   powershell -NoProfile -ExecutionPolicy Bypass -File run-hidden.ps1 -RunnerDir C:\path\runner -Script tools\auto\watchdog.mjs -Log C:\Users\me\.claude-auto\proj\watchdog-run.log
# 예약작업 설정에서 「배터리 전원이면 시작 안 함 / 배터리로 바뀌면 중지」는 반드시 끈다(노트북에서 감시자가 8시간 안 돈 실사고).
param(
  [Parameter(Mandatory = $true)][string]$RunnerDir,
  [Parameter(Mandatory = $true)][string]$Script,
  [Parameter(Mandatory = $true)][string]$Log,
  [string]$ScriptArgs = ''
)
$ErrorActionPreference = 'Continue'
$node = (Get-Command node -ErrorAction Stop).Source
$inner = '/c cd /d "' + $RunnerDir + '" && "' + $node + '" ' + $Script + ' ' + $ScriptArgs + ' >> "' + $Log + '" 2>&1'
# 2026-12-16 — `-Wait` 는 자손까지 기다린다(Windows PowerShell 5.1). 작업자가 남긴 고아 `tail -f` 하나가 래퍼를
# 끝나지 않게 붙잡아 예약작업이 「실행 중」으로 남고 다음 슬롯이 거절됐다(Baroos 12-16 06:05 · 40분 무기록).
# 그래서 cmd 프로세스 자체만 기다리고, 끝나면 이 실행 동안 생긴 고아 따라읽기(tail -f/-F · 러너 로그)만 정리한다.
$started = (Get-Date).ToUniversalTime()
$p = Start-Process -FilePath 'cmd.exe' -ArgumentList $inner -WindowStyle Hidden -PassThru
$null = $p.Handle  # 핸들을 잡아 둬야 끝난 뒤 ExitCode 가 비지 않는다
$p.WaitForExit()
$code = $p.ExitCode
try {
  $all = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CreationDate, CommandLine)
  $alive = @{}; foreach ($q in $all) { $alive[[int]$q.ProcessId] = $true }
  $runnerName = [regex]::Escape((Split-Path $RunnerDir -Leaf))
  $killed = @()
  foreach ($q in $all) {
    if ($q.Name -ne 'tail.exe' -or $alive.ContainsKey([int]$q.ParentProcessId)) { continue }
    if ($null -eq $q.CreationDate -or $q.CreationDate.ToUniversalTime() -lt $started) { continue }
    $cl = "$($q.CommandLine)"
    if ($cl -notmatch '(^|\s)(-[fF]|--follow\S*)(\s|$)' -or $cl -notmatch ('/tasks/[^/]+\.output|auto-pipeline-logs|' + $runnerName)) { continue }
    Stop-Process -Id $q.ProcessId -Force -ErrorAction SilentlyContinue; $killed += $q.ProcessId
  }
  if ($killed.Count -gt 0) { [IO.File]::AppendAllText($Log, ('[run-hidden] ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' 고아 tail 정리 ' + $killed.Count + '건 (PID ' + ($killed -join ',') + ')' + [Environment]::NewLine), (New-Object System.Text.UTF8Encoding($false))) }
} catch { }
exit $code
