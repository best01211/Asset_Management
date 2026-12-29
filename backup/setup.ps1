# 백업을 처음 설정하거나, 비밀번호·보관 폴더를 바꿀 때 실행한다. 자세한 내용은 README.md에 있다.
#
#   powershell -ExecutionPolicy Bypass -File .\backup\setup.ps1
#   powershell -ExecutionPolicy Bypass -File .\backup\setup.ps1 -CopyTo "C:\Users\이름\OneDrive\가계부 백업"
#
# 비밀번호는 이 Windows 계정만 풀 수 있게 암호화해서(DPAPI) 이 PC에만 저장한다.
param([string]$CopyTo)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'secrets.ps1')

# 예약은 이 폴더의 파일을 실행하므로, 나중에 지워질 작업용 폴더에서는 설정하지 않는다.
if ($PSScriptRoot -match '\\worktrees\\') { Stop-WithMessage "임시 작업 폴더예요. 원래 저장소 폴더의 backup\setup.ps1을 실행해 주세요." }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Stop-WithMessage "Node.js를 찾지 못했어요." }
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Stop-WithMessage "Docker를 찾지 못했어요." }
if (-not (Test-Path (Join-Path $PSScriptRoot '..\node_modules\fflate'))) { Stop-WithMessage "필요한 패키지가 없어요. 저장소 폴더에서 npm install을 먼저 실행해 주세요." }

Write-Host ""
Write-Host "1/3 Supabase 연결 주소" -ForegroundColor Cyan
Write-Host "Supabase 대시보드 > Connect > Session pooler에서 주소를 복사해 주세요."
Write-Host "[YOUR-PASSWORD] 부분은 그대로 두세요."
$env:ASSET_BACKUP_CONNECTION = Read-Host "주소"
try {
    $folders = @()
    if ($CopyTo) { $folders += $CopyTo }
    & node $backupScript configure @folders
    if ($LASTEXITCODE -ne 0) { exit 1 }
} finally { $env:ASSET_BACKUP_CONNECTION = $null }

Write-Host ""
Write-Host "2/3 DB 비밀번호" -ForegroundColor Cyan
Write-Host "Supabase 프로젝트의 데이터베이스 비밀번호예요. 화면에는 보이지 않아요."
$password = Read-Host "DB 비밀번호" -AsSecureString
if ($password.Length -eq 0) { Stop-WithMessage "비밀번호가 비어 있어요." }
Save-Secret 'db-password' $password

Write-Host ""
Write-Host "3/3 백업 암호" -ForegroundColor Cyan
Write-Host "백업 파일을 잠그는 암호를 새로 정해 주세요. 12자 이상이어야 해요."
Write-Host "이 암호를 잊으면 백업을 열 수 없어요. 이 PC가 아닌 곳에 꼭 적어 두세요." -ForegroundColor Yellow
$passphrase = Read-Host "백업 암호" -AsSecureString
if ($passphrase.Length -lt 12) { Stop-WithMessage "백업 암호가 12자보다 짧아요. 다시 실행해 주세요." }
$again = Read-Host "한 번 더" -AsSecureString
if ((ConvertTo-PlainText $passphrase) -cne (ConvertTo-PlainText $again)) { Stop-WithMessage "두 암호가 달라요. 다시 실행해 주세요." }
Save-Secret 'passphrase' $passphrase

Write-Host ""
Write-Host "첫 백업을 해 볼게요. 1~3분쯤 걸려요." -ForegroundColor Cyan
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'backup.ps1')
if ($LASTEXITCODE -ne 0) { Stop-WithMessage "첫 백업에 실패해서 예약하지 않았어요. 위의 오류를 고친 뒤 다시 실행해 주세요." }

# 매주 일요일 13시. PC가 꺼져 있었으면 다음에 켰을 때 실행한다.
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$(Join-Path $PSScriptRoot 'backup.ps1')`" -Scheduled"
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At '13:00'
$options = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $options -Description '가계부 운영 DB를 백업하고 되살려 확인한다.' -Force | Out-Null

Write-Host ""
Write-Host "설정이 끝났어요. 매주 일요일 13시에 백업해요. 실패하면 알림 창이 떠요." -ForegroundColor Green
