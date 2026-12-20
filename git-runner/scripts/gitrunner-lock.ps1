# 깃러너 잠금 보조 — OS 배타 파일 핸들(E1 · PLAN 12절 #3)
# gitrunner.sh 가 자기 창 번호(-Owner = bash 의 Windows pid)를 주고 띄운다. 이 프로세스가 <G>/lock.file 을 공유 없음('None')으로 열어 쥐고,
# 주인 bash 가 끝날 때까지 기다렸다가 닫는다. 프로세스가 죽으면 OS 가 핸들을 풀어 주므로 「죽은 잠금 넘겨받기」 경로가 없다.
# 보조 프로세스만 죽는 경우(주인은 아직 일함) 대비: 잠금 파일 안에 「주인 pid + 시작 시각」을 적고, 다음 실행은 핸들을 잡은 뒤 그 주인이
# 아직 살아 있으면 아무것도 안 하고 놓는다(OWNER_ALIVE) — 그래서 두 실행이 동시에 일하지 않는다.
# 출력(한 줄): LOCKED · BUSY(다른 실행이 핸들 쥠) · OWNER_ALIVE <pid>(앞 주인 살아 있음) · NO_OWNER(주인 pid 없음)
param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)][int]$Owner)
$ErrorActionPreference = 'Stop'
function Say1([string]$s) { [Console]::Out.WriteLine($s); [Console]::Out.Flush() }
function StartOf([int]$id) {  # 시작 시각(FileTime) · 못 읽으면 $null · 프로세스 없으면 0
  $p = Get-Process -Id $id -ErrorAction SilentlyContinue
  if (-not $p) { return 0 }
  try { return $p.StartTime.ToFileTimeUtc() } catch { return $null }
}
$op = Get-Process -Id $Owner -ErrorAction SilentlyContinue
if (-not $op) { Say1 'NO_OWNER'; exit 5 }
$ost = StartOf $Owner
if (-not $ost) { Say1 'NO_OWNER'; exit 5 }
try { $fs = [IO.File]::Open($Path, 'OpenOrCreate', 'ReadWrite', 'None') } catch { Say1 'BUSY'; exit 3 }
try {
  $buf = New-Object byte[] 128; $n = $fs.Read($buf, 0, 128)
  $prev = [Text.Encoding]::ASCII.GetString($buf, 0, $n).Trim()
  if ($prev -match '^(\d+) (\d+)$') {
    $ppid = [int]$Matches[1]; $pst = [int64]$Matches[2]
    if (-not ($ppid -eq $Owner -and $pst -eq $ost)) {
      $now = StartOf $ppid
      # 살아 있고 시작 시각이 같다 = 앞 주인이 아직 일함 · 시작 시각을 못 읽음 = 살아 있다고 본다(닫힌 쪽으로)
      if ($now -eq $null -or $now -eq $pst) { $fs.Close(); Say1 "OWNER_ALIVE $ppid"; exit 4 }
    }
  }
  $fs.SetLength(0); $fs.Position = 0
  $b = [Text.Encoding]::ASCII.GetBytes("$Owner $ost"); $fs.Write($b, 0, $b.Length); $fs.Flush($true)
  Say1 'LOCKED'
  $op.WaitForExit()
} finally { $fs.Close() }
exit 0
