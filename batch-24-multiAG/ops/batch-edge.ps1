# ops/batch-edge.ps1 - process query / termination for batch-edge.mjs (contract documented there, above callPs).
# ASCII only: Windows PowerShell 5.1 reads a BOM-less file in the local code page, and non-ASCII comments can swallow line breaks.
param([Parameter(Mandatory = $true)][int]$Parent, [int]$Kill = 0, [string]$Start = '', [int]$MaxAge = 0,
      [int]$Check = 0, [string]$RunStart = '', [string]$LeftIds = '')
$ErrorActionPreference = 'Stop'
function Stamp($d) { return $d.ToUniversalTime().ToString('yyyyMMddHHmmssfff') }

if (!$Kill -and !$Check) {
  foreach ($p in Get-CimInstance Win32_Process -Filter "ProcessId=$Parent OR ParentProcessId=$Parent") {
    if (-not $p.CreationDate) { continue }
    "row $($p.ProcessId) $($p.ParentProcessId) $(Stamp $p.CreationDate) $($p.Name -replace '\s', '_') $([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$p.CommandLine)))"
  }
  'end'; exit 0
}

Add-Type -Namespace BatchEdge -Name Native -MemberDefinition '[DllImport("kernel32.dll", SetLastError = true)] public static extern bool TerminateProcess(IntPtr h, uint code);'
# Compare the start time while holding a handle: the pid cannot be reused as long as the handle is open.
function Open-Exact([int]$id, [string]$stamp) {
  try { $q = [Diagnostics.Process]::GetProcessById($id); [void]$q.Handle; if ((Stamp $q.StartTime) -eq $stamp) { return $q } } catch { }
  return $null
}
$root = if ($Check) { $Check } else { $Kill }
$known = @{ $root = @{ S = $Start; N = 'node.exe' } }
$script:live = @{}
# Add descendants of known processes. A dead parent's pid stays in ParentProcessId; skip it when that pid now belongs to another process.
function Add-Below {
  $script:live = @{}
  foreach ($p in Get-CimInstance Win32_Process) {
    $s = if ($p.CreationDate) { Stamp $p.CreationDate }
    $script:live[[int]$p.ProcessId] = @{ P = [int]$p.ParentProcessId; S = $s; N = $p.Name }
  }
  if (!$script:live.Count) { throw 'No process list' }
  do {
    $n = $known.Count
    foreach ($id in $script:live.Keys) {
      $p = $script:live[$id]; $up = $known[$p.P]
      if (!$p.S -and ($up -or $known.ContainsKey($id) -or $id -eq $Parent)) { throw 'Missing start time' }
      if (-not $up -or $known.ContainsKey($id) -or $p.S -lt $up.S -or $id -eq $PID -or $p.N -eq 'conhost.exe') { continue }
      if ($script:live.ContainsKey($p.P) -and $script:live[$p.P].S -ne $up.S -and $p.S -ge $script:live[$p.P].S) { continue }
      $known[$id] = @{ S = $p.S; N = $p.N }
    }
  } while ($known.Count -gt $n)
}
function Held { foreach ($r in "$env:EDGE_HOLD".Split('|')) { if ($r -and (Test-Path "$r\$root-*")) { return $true } }; return $false }
function Remaining {
  foreach ($id in $known.Keys) {
    if ($script:live[$id] -and $script:live[$id].S -eq $known[$id].S) { "${id}:$($known[$id].S)" }
  }
}
if ($Check) {
  foreach ($pair in $LeftIds.Split(',')) {
    if ($pair) { $id, $s = $pair.Split(':'); $known[[int]$id] = @{ S = $s } }
  }
  Add-Below
  if ($RunStart -and $script:live[$Parent].S -eq $RunStart) { 'running'; exit 0 }
  if (Held) { 'hold'; exit 0 }
  "left $((Remaining) -join ',')"
  exit 0
}

# Run outside the child's tree, after Add-Below. Drain stdout while waiting, even for a large status.
function Git-Output($arguments) {
  $p = New-Object Diagnostics.Process
  $p.StartInfo.FileName = 'git.exe'
  $p.StartInfo.WorkingDirectory = $env:EDGE_RUNNER
  $p.StartInfo.Arguments = $arguments
  $p.StartInfo.UseShellExecute = $false
  $p.StartInfo.CreateNoWindow = $true
  $p.StartInfo.RedirectStandardOutput = $true
  $p.StartInfo.StandardOutputEncoding = [Text.Encoding]::UTF8
  $p.StartInfo.EnvironmentVariables['GIT_OPTIONAL_LOCKS'] = '0'
  try {
    [void]$p.Start()
    $output = $p.StandardOutput.ReadToEndAsync()
    if (!$p.WaitForExit(20000)) { $p.Kill(); throw 'git timeout' }
    if ($p.ExitCode -ne 0 -or !$output.Wait(1000)) { throw 'git failed' }
    return $output.Result
  } finally { $p.Dispose() }
}

$child = Open-Exact $Kill $Start
if (-not $child) { 'gone'; exit 0 }
Add-Below
if (-not $script:live[$Kill] -or $script:live[$Kill].P -ne $Parent) { 'gone'; exit 0 }
function Worked {
  $dirty = Git-Output 'status --porcelain --untracked-files=no -- . ":(exclude,top)_bmad-output/implementation-artifacts/auto-pipeline-logs/**"'
  return $dirty -or (Stamp (Get-Item -LiteralPath $head -Force).LastWriteTimeUtc) -ge $Start
}
# Last checks, with the handle held. Re-read locks after git has finished.
try {
  if (!$env:EDGE_RUNNER) { throw 'no runner' }
  $head, $index = (Git-Output 'rev-parse --path-format=absolute --git-path logs/HEAD --git-path index.lock').Trim() -split '\r?\n'
  if (!$index) { throw 'no index path' }
  $worked = Worked
  # The child may have started its own git during ours, and may write files during the process query: look at both again.
  if (!$worked) { Add-Below; $worked = Worked }
} catch { 'stop worked'; exit 0 }
$lock = try { Get-Content -LiteralPath $env:EDGE_RUNLOCK -Raw | ConvertFrom-Json } catch { $null }
$line = try { ([string](Get-Content -LiteralPath $env:EDGE_MLOCK -Raw)).Trim() } catch { '' }
if (Test-Path -LiteralPath $env:EDGE_CANCEL) { 'stop cancel'; exit 0 }
if (-not $line -or $line -cne $env:EDGE_LOCKLINE) { 'stop lock'; exit 0 }
if (-not $lock -or [int]$lock.pid -ne $Parent -or -not $env:EDGE_TOKEN -or $lock.token -cne $env:EDGE_TOKEN) { 'stop runner'; exit 0 }
if ($known.Values | Where-Object { $_.N -eq 'git.exe' }) { 'busy git'; exit 0 }
if (Held) { 'busy hold'; exit 0 }
if ($worked) { 'stop worked'; exit 0 }
if (((Get-Date).ToUniversalTime() - $child.StartTime.ToUniversalTime()).TotalSeconds -gt $MaxAge) { 'stop age'; exit 0 }
if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge [long]$env:EDGE_DEADLINE) { 'stop deadline'; exit 0 }
if (Test-Path -LiteralPath $index) { 'busy git'; exit 0 }
"tree $((Remaining) -join ',')"
if (-not [BatchEdge.Native]::TerminateProcess($child.Handle, 75)) { 'fail'; exit 0 }
"killed $Kill node.exe"
$done = @{ $Kill = $true }
# Be quick: run-night may already be planning its next round, and gap-apply must see the round mark before that round starts.
for ($i = 0; $i -lt 5; $i++) {
  foreach ($id in @($known.Keys)) {
    if ($done[$id]) { continue }
    $q = Open-Exact $id $known[$id].S
    if ($q -and [BatchEdge.Native]::TerminateProcess($q.Handle, 1)) { $done[$id] = $true; "killed $id $($known[$id].N)" }
  }
  Add-Below
  $left = @(Remaining)
  if ($left.Count -eq 0) { break }
  Start-Sleep -Milliseconds 300
}
if (Held) { 'hold' }
"left $($left -join ',')"
