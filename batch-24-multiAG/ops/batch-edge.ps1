# ops/batch-edge.ps1 - process query / termination for batch-edge.mjs (contract documented there, above callPs).
# ASCII only: Windows PowerShell 5.1 reads a BOM-less file in the local code page, and non-ASCII comments can swallow line breaks.
param([Parameter(Mandatory = $true)][int]$Parent, [int]$Kill = 0, [string]$Start = '', [int]$MaxAge = 0)
$ErrorActionPreference = 'Stop'
function Stamp($d) { return $d.ToUniversalTime().ToString('yyyyMMddHHmmssfff') }

if ($Kill -eq 0) {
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
$known = @{ $Kill = @{ S = $Start; N = 'node.exe' } }
$script:live = @{}
# Add descendants of known processes. A dead parent's pid stays in ParentProcessId; skip it when that pid now belongs to another process.
function Add-Below {
  $script:live = @{}
  foreach ($p in Get-CimInstance Win32_Process | Where-Object { $_.CreationDate }) { $script:live[[int]$p.ProcessId] = @{ P = [int]$p.ParentProcessId; S = (Stamp $p.CreationDate); N = $p.Name } }
  do {
    $n = $known.Count
    foreach ($id in $script:live.Keys) {
      $p = $script:live[$id]; $up = $known[$p.P]
      if (-not $up -or $known.ContainsKey($id) -or $p.S -lt $up.S -or $id -eq $PID -or $p.N -eq 'conhost.exe') { continue }
      if ($script:live.ContainsKey($p.P) -and $script:live[$p.P].S -ne $up.S) { continue }
      $known[$id] = @{ S = $p.S; N = $p.N }
    }
  } while ($known.Count -gt $n)
}
function Held { foreach ($r in "$env:EDGE_HOLD".Split('|')) { if ($r -and (Test-Path "$r\$Kill-*")) { return $true } }; return $false }

$child = Open-Exact $Kill $Start
if (-not $child) { 'gone'; exit 0 }
Add-Below
if (-not $script:live[$Kill] -or $script:live[$Kill].P -ne $Parent) { 'gone'; exit 0 }
# Last checks, with the handle held, right before termination.
$lock = try { Get-Content -LiteralPath $env:EDGE_RUNLOCK -Raw | ConvertFrom-Json } catch { $null }
$line = try { ([string](Get-Content -LiteralPath $env:EDGE_MLOCK -Raw)).Trim() } catch { '' }
if (Test-Path -LiteralPath $env:EDGE_CANCEL) { 'stop cancel'; exit 0 }
if (-not $line -or $line -cne $env:EDGE_LOCKLINE) { 'stop lock'; exit 0 }
if (-not $lock -or [int]$lock.pid -ne $Parent -or -not $env:EDGE_TOKEN -or $lock.token -cne $env:EDGE_TOKEN) { 'stop runner'; exit 0 }
if ($known.Values | Where-Object { $_.N -eq 'git.exe' }) { 'busy git'; exit 0 }
if (Held) { 'busy hold'; exit 0 }
if (((Get-Date).ToUniversalTime() - $child.StartTime.ToUniversalTime()).TotalSeconds -gt $MaxAge) { 'stop age'; exit 0 }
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
  $left = @($known.Keys | Where-Object { $script:live[$_] -and $script:live[$_].S -eq $known[$_].S })
  if ($left.Count -eq 0) { break }
  Start-Sleep -Milliseconds 300
}
"left $($left -join ',')"
if (Held) { 'hold' }
