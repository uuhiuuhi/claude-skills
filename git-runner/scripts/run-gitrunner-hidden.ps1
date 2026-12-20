$ErrorActionPreference = 'Continue'
# 예약 작업 BaroOS-gitrunner(1분마다) — 할 일이 없으면 bash 도 띄우지 않고 바로 끝난다
# 할 일 = 대기열 요청서 · running/ 에 남은 것(고아 판정 · E1) · held/ 의 재투입 후보 힌트(*.retry · E1) · retrying/ 에 남은 재투입(E1)
$g = Join-Path $env:USERPROFILE '.baroos-auto\gitrunner'
$work = (Get-ChildItem -Path (Join-Path $g 'queue') -Filter *.json -ErrorAction SilentlyContinue) -or
        (Get-ChildItem -Path (Join-Path $g 'running') -File -ErrorAction SilentlyContinue) -or
        (Get-ChildItem -Path (Join-Path $g 'held') -Filter *.retry -ErrorAction SilentlyContinue) -or
        (Get-ChildItem -Path (Join-Path $g 'retrying') -File -ErrorAction SilentlyContinue)
if (-not $work) { exit 0 }
$log = Join-Path $g 'logs\gitrunner-run.log'
$bash = 'C:\Program Files\Git\bin\bash.exe'
$p = Start-Process -FilePath $bash -ArgumentList '/c/Users/user/.baroos-auto/gitrunner/gitrunner.sh' -WindowStyle Hidden -PassThru -Wait -RedirectStandardOutput $log -RedirectStandardError ($log + '.err')
exit $p.ExitCode
