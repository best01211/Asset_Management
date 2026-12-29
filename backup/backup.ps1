# 지금 한 번 백업한다. 매주 예약된 백업도 이 파일을 -Scheduled로 실행한다.
#
#   powershell -ExecutionPolicy Bypass -File .\backup\backup.ps1
param([switch]$Scheduled)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'secrets.ps1')

$code = 1
$lines = @()
try {
    $env:ASSET_BACKUP_DB_PASSWORD = Read-Secret 'db-password'
    $env:ASSET_BACKUP_PASSPHRASE = Read-Secret 'passphrase'
    $ErrorActionPreference = 'Continue'
    & node $backupScript run 2>&1 | ForEach-Object { "$_" } | Tee-Object -Variable lines | Out-Host
    $code = $LASTEXITCODE
} catch {
    $lines = @($_.Exception.Message)
    Write-Host $lines[0] -ForegroundColor Red
} finally {
    $env:ASSET_BACKUP_DB_PASSWORD = $null
    $env:ASSET_BACKUP_PASSPHRASE = $null
}

$result = if ($code -eq 0) { '성공' } else { '실패' }
New-Item -ItemType Directory -Force $backupHome | Out-Null
Add-Content (Join-Path $backupHome 'backup.log') "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $result $($lines -join ' / ')" -Encoding UTF8
if ($code -ne 0 -and $Scheduled) {
    # 예약된 백업은 창이 없으니, 실패를 놓치지 않게 알림 창을 띄운다.
    $message = "가계부 백업에 실패했어요.`n`n$($lines | Select-Object -Last 3 | Out-String)`n기록: $(Join-Path $backupHome 'backup.log')"
    (New-Object -ComObject WScript.Shell).Popup($message, 0, '가계부 백업', 48) | Out-Null
}
exit $code
