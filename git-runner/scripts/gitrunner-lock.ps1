# 깃러너 잠금 보조 — OS 배타 파일 핸들(E1 · PLAN 12절 #3)
# gitrunner.sh 가 자기 창 번호(-Owner = bash 의 Windows pid)를 주고 띄운다. 이 프로세스가 <G>/lock.file 을 공유 없음('None')으로 열어 쥐고,
# 주인 bash 와 그 bash 가 띄운 모든 자식(작업 묶음 Job Object)이 끝날 때까지 기다렸다가 닫는다. 프로세스가 죽으면 OS 가 핸들을 풀어 주므로
# 「죽은 잠금 넘겨받기」 경로가 없다. bash 만 강제 종료돼도 이미 시작한 wrangler·supabase 같은 자식이 끝나기 전엔 잠금이 안 풀린다(sol E1 #3).
# 보조 프로세스만 죽는 경우(주인은 아직 일함) 대비: 잠금 파일 안에 「주인 pid + 시작 시각」을 적고, 다음 실행은 핸들을 잡은 뒤 그 주인이
# 아직 살아 있으면 아무것도 안 하고 놓는다(OWNER_ALIVE) — 그래서 두 실행이 동시에 일하지 않는다.
# 출력(한 줄): LOCKED · BUSY(다른 실행이 핸들 쥠) · OWNER_ALIVE <pid>(앞 주인 살아 있음) · NO_OWNER(주인 pid 없음) · NO_JOB(작업 묶음 실패)
# bash 가 강제 종료된 뒤 남은 자식은 끝날 때까지 기다리고, LimitSec(기본 30분)이 지나면 작업 묶음 전체를 끝낸 뒤 「자식 0」을 확인하고서야 놓는다.
#   묶음 조회 실패도 「살아 있음」으로 보고 계속 쥔다(astra E1 #3) — 잠금이 남아 멈춘 것은 감시가 보여 주고, 두 실행이 겹치는 것보다 낫다.
param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)][int]$Owner, [int]$LimitSec = 1800)
$ErrorActionPreference = 'Stop'
function Say1([string]$s) { [Console]::Out.WriteLine($s); [Console]::Out.Flush() }
function StartOf([int]$id) {  # 시작 시각(FileTime) · 못 읽으면 $null · 프로세스 없으면 0
  $p = Get-Process -Id $id -ErrorAction SilentlyContinue
  if (-not $p) { return 0 }
  try { return $p.StartTime.ToFileTimeUtc() } catch { return $null }
}
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class GrJob {
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint acc, bool inh, int pid);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int cls, out ACC info, int len, IntPtr ret);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct ACC { public long TU, TK, PU, PK; public uint Faults, Total, Active, Terminated; }
  public static IntPtr Job;
  public static bool Attach(int pid) {
    Job = CreateJobObject(IntPtr.Zero, null); if (Job == IntPtr.Zero) return false;
    IntPtr p = OpenProcess(0x0101, false, pid); if (p == IntPtr.Zero) return false;  // PROCESS_SET_QUOTA | PROCESS_TERMINATE
    bool ok = AssignProcessToJobObject(Job, p); CloseHandle(p); return ok;
  }
  public static bool Kill() { return TerminateJobObject(Job, 1); }
  public static int Active() { ACC a; return QueryInformationJobObject(Job, 1, out a, Marshal.SizeOf(typeof(ACC)), IntPtr.Zero) ? (int)a.Active : -1; }
}
'@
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
  # 주인 bash 를 작업 묶음에 넣는다 — 이후 bash 가 띄우는 자식은 모두 같은 묶음(묶음이 빌 때까지 잠금 유지) · 실패 = 잠금 안 줌
  if (-not [GrJob]::Attach($Owner)) { $fs.Close(); Say1 'NO_JOB'; exit 6 }
  $fs.SetLength(0); $fs.Position = 0
  $b = [Text.Encoding]::ASCII.GetBytes("$Owner $ost"); $fs.Write($b, 0, $b.Length); $fs.Flush($true)
  Say1 'LOCKED'
  $op.WaitForExit()
  # 정상 종료면 bash 의 종료 처리(trap)가 이 프로세스를 먼저 끝내 핸들이 바로 풀린다. 여기까지 왔다 = bash 가 강제 종료됨 →
  # 남은 자식이 끝날 때까지 잠금 유지 · LimitSec 이 지나면 묶음 전체를 끝내고(1분마다 다시) 자식 0 을 확인한 뒤에만 놓는다 · 조회 실패(-1) = 계속 쥠
  $until = (Get-Date).AddSeconds($LimitSec)
  while ([GrJob]::Active() -ne 0) {
    if ((Get-Date) -ge $until) { [void][GrJob]::Kill(); $until = (Get-Date).AddSeconds(60) }
    Start-Sleep -Milliseconds 500
  }
} finally { $fs.Close() }
exit 0
