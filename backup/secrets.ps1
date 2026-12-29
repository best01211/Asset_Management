# setup.ps1, backup.ps1, restore.ps1이 함께 쓰는 함수. 직접 실행하지 않는다.
$backupHome = if ($env:ASSET_BACKUP_HOME) { $env:ASSET_BACKUP_HOME } else { Join-Path $env:USERPROFILE 'AssetManagementBackup' }
$backupScript = Join-Path $PSScriptRoot 'backup.mjs'
$taskName = 'AssetManagementBackup'

function Stop-WithMessage([string]$message) {
    Write-Host ""
    Write-Host $message -ForegroundColor Red
    exit 1
}

function Save-Secret([string]$name, [securestring]$value) {
    New-Item -ItemType Directory -Force $backupHome | Out-Null
    ConvertFrom-SecureString $value | Set-Content (Join-Path $backupHome "$name.secret") -Encoding ASCII
}

function ConvertTo-PlainText([securestring]$value) {
    return (New-Object System.Net.NetworkCredential('', $value)).Password
}

function Read-Secret([string]$name) {
    $file = Join-Path $backupHome "$name.secret"
    if (-not (Test-Path $file)) { throw "저장된 비밀번호가 없어요. setup.ps1을 먼저 실행해 주세요." }
    return ConvertTo-PlainText (Get-Content $file | ConvertTo-SecureString)
}
