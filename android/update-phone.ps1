# USB로 연결한 휴대폰의 앱을 새 버전으로 업데이트한다.
# 앱을 지우지 않고 덮어써서(adb install -r) 로그인, 카드 연결, 보내지 못한 알림이 그대로 남는다.
#
# 쓰는 법: 휴대폰을 USB로 연결하고 USB 디버깅을 켠 뒤, 이 폴더에서
#   powershell -ExecutionPolicy Bypass -File .\update-phone.ps1
#
# 필요한 것: android/local.properties(sdk.dir, app.apiBaseUrl, supabase.url, supabase.publishableKey), JDK 17 이상.
# 늘 같은 서명 키(이 PC의 디버그 키, 또는 local.properties의 release.signingProperties)로 빌드해야 업데이트가 된다.

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

function Stop-WithMessage([string]$message) {
    Write-Host ""
    Write-Host $message -ForegroundColor Red
    exit 1
}

# 1. 서버 주소 설정
$propsFile = Join-Path $root 'local.properties'
if (-not (Test-Path $propsFile)) { Stop-WithMessage "local.properties가 없어요. 서버 주소(app.apiBaseUrl, supabase.url, supabase.publishableKey)를 넣은 파일을 android 폴더에 만들어 주세요." }
$props = @{}
foreach ($line in Get-Content $propsFile -Encoding UTF8) {
    if ($line -match '^\s*([^#=\s]+)\s*=\s*(.*)$') { $props[$Matches[1]] = ($Matches[2] -replace '\\(.)', '$1') }
}
foreach ($key in 'app.apiBaseUrl', 'supabase.url', 'supabase.publishableKey') {
    if (-not $props[$key]) { Stop-WithMessage "local.properties에 $key 값이 없어요. 이대로 빌드하면 앱이 서버에 연결되지 않아요." }
}

# 2. JDK 17 이상 찾기 (Android Gradle Plugin이 요구)
function Get-JdkMajor([string]$jdkHome) {
    $release = Join-Path $jdkHome 'release'
    if (-not (Test-Path $release)) { return 0 }
    $match = Select-String -Path $release -Pattern 'JAVA_VERSION="(\d+)' | Select-Object -First 1
    if ($match) { return [int]$match.Matches[0].Groups[1].Value } else { return 0 }
}
$candidates = @()
if ($env:JAVA_HOME) { $candidates += $env:JAVA_HOME }
$candidates += Get-ChildItem 'C:\Program Files\Java', 'C:\Program Files\Eclipse Adoptium', 'C:\Program Files\Microsoft' -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like 'jdk*' } | ForEach-Object { $_.FullName }
$candidates += 'C:\Program Files\Android\Android Studio\jbr'
$jdk = $candidates | Where-Object { (Get-JdkMajor $_) -ge 17 } | Sort-Object { Get-JdkMajor $_ } | Select-Object -First 1
if (-not $jdk) { Stop-WithMessage "JDK 17 이상을 찾지 못했어요. JDK를 설치하거나 JAVA_HOME을 맞춰 주세요." }
$env:JAVA_HOME = $jdk
Write-Host "JDK: $jdk"

# 3. 휴대폰 연결 확인
$sdk = if ($props['sdk.dir']) { $props['sdk.dir'] } elseif ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
$adb = Join-Path $sdk 'platform-tools\adb.exe'
if (-not (Test-Path $adb)) { Stop-WithMessage "adb를 찾지 못했어요: $adb" }
$devices = @(& $adb devices | Select-Object -Skip 1 | Where-Object { $_ -match '\S+\s+device$' } | ForEach-Object { ($_ -split '\s+')[0] })
if ($devices.Count -eq 0) { Stop-WithMessage "연결된 휴대폰이 없어요. USB로 연결하고 USB 디버깅을 허용해 주세요." }
if ($devices.Count -gt 1) { Stop-WithMessage "휴대폰이 여러 대 연결돼 있어요. 업데이트할 휴대폰만 연결해 주세요." }
$device = $devices[0]
Write-Host "휴대폰: $device"

# 4. 빌드
Write-Host "앱을 빌드하는 중이에요..."
Push-Location $root
try {
    & .\gradlew.bat :app:assembleRelease --console=plain -q
    if ($LASTEXITCODE -ne 0) { Stop-WithMessage "빌드에 실패했어요. 위의 오류를 확인해 주세요." }
} finally { Pop-Location }
$apk = Join-Path $root 'app\build\outputs\apk\release\app-release.apk'

# 5. 업데이트 설치 (-r: 앱 데이터를 지우지 않고 덮어쓰기). 실패해도 앱을 지우지 않는다.
Write-Host "휴대폰에 업데이트하는 중이에요..."
$ErrorActionPreference = 'Continue'
$output = (& $adb -s $device install -r $apk 2>&1 | Out-String)
$ErrorActionPreference = 'Stop'
Write-Host $output.Trim()
if ($output -match 'INSTALL_FAILED_UPDATE_INCOMPATIBLE') {
    Stop-WithMessage "휴대폰의 앱과 서명 키가 달라서 업데이트할 수 없어요. 앱을 지우면 로그인과 설정이 사라지니, 예전과 같은 키로 빌드해 주세요."
}
if ($output -match 'INSTALL_FAILED_VERSION_DOWNGRADE') {
    Stop-WithMessage "휴대폰의 앱이 더 새 버전(versionCode)이에요. app/build.gradle.kts의 versionCode를 올려 주세요."
}
if ($output -notmatch 'Success') { Stop-WithMessage "업데이트에 실패했어요. 위의 메시지를 확인해 주세요." }

Write-Host ""
Write-Host "업데이트했어요. 로그인과 설정은 그대로예요." -ForegroundColor Green
