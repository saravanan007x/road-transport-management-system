<#
.SYNOPSIS
  Reproducibly builds the Web D3 Driver Android APK using project-scoped JDK 17 and Android SDK paths.
.DESCRIPTION
  Does NOT modify system-wide Windows environment variables. Pins JAVA_HOME to JDK 17 for this build session,
  runs `npx expo prebuild --platform android`, writes android/local.properties, and compiles the APK via Gradle.
#>
[CmdletBinding()]
param(
  [ValidateSet('emulator', 'physical_device', 'staging', 'production')]
  [string]$Profile = 'emulator',

  [ValidateSet('development', 'staging', 'production')]
  [string]$AppEnv = 'development',

  [string]$ApiUrl = '',

  [ValidateSet('assembleDebug', 'assembleRelease', 'bundleRelease')]
  [string]$GradleTask = 'assembleDebug',

  [string]$Jdk17Home = 'C:\Program Files\Java\jdk-17',

  [string]$AndroidSdkDir = "$env:LOCALAPPDATA\Android\Sdk",

  [switch]$CleanPrebuild,

  # Google Play accepts each number once; raise it for every release
  [int]$VersionCode = 1
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path (Join-Path $Jdk17Home 'bin\java.exe'))) {
  throw "JDK 17 not found at $Jdk17Home. Install JDK 17 and pass -Jdk17Home."
}
if (-not (Test-Path $AndroidSdkDir)) {
  throw "Android SDK not found at $AndroidSdkDir. Install Android SDK and pass -AndroidSdkDir."
}

if (-not $ApiUrl) {
  $ApiUrl = switch ($Profile) {
    'emulator'        { 'http://10.0.2.2:3000/api' }
    'physical_device' { 'http://127.0.0.1:3001/api' } # Use with: adb reverse tcp:3001 tcp:3001
    'staging'         { 'https://staging-api.example.com/api' }
    'production'      { 'https://api.example.com/api' }
  }
}
if ($Profile -eq 'staging' -and $AppEnv -eq 'development') { $AppEnv = 'staging' }
if ($Profile -eq 'production' -and $AppEnv -eq 'development') { $AppEnv = 'production' }

# The private release key stays outside the repository and is named only by environment variables:
#   WEBD3_KEYSTORE_FILE, WEBD3_KEYSTORE_PASSWORD, WEBD3_KEY_ALIAS, WEBD3_KEY_PASSWORD
# They reach Gradle through its environment, never the command line, a file or this script's output.
$signing = 'debug key: for testing only, not for distribution'
if ($env:WEBD3_KEYSTORE_FILE) {
  $keystore = (Resolve-Path $env:WEBD3_KEYSTORE_FILE).Path
  $repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
  if ($keystore.StartsWith("$repo\", [StringComparison]::OrdinalIgnoreCase)) { throw 'Keep the release keystore outside the repository.' }
  foreach ($name in 'WEBD3_KEYSTORE_PASSWORD', 'WEBD3_KEY_ALIAS', 'WEBD3_KEY_PASSWORD') {
    if (-not [Environment]::GetEnvironmentVariable($name)) { throw "Set $name as well as WEBD3_KEYSTORE_FILE." }
  }
  [Environment]::SetEnvironmentVariable('ORG_GRADLE_PROJECT_android.injected.signing.store.file', $keystore)
  [Environment]::SetEnvironmentVariable('ORG_GRADLE_PROJECT_android.injected.signing.store.password', $env:WEBD3_KEYSTORE_PASSWORD)
  [Environment]::SetEnvironmentVariable('ORG_GRADLE_PROJECT_android.injected.signing.key.alias', $env:WEBD3_KEY_ALIAS)
  [Environment]::SetEnvironmentVariable('ORG_GRADLE_PROJECT_android.injected.signing.key.password', $env:WEBD3_KEY_PASSWORD)
  $signing = "private key '$env:WEBD3_KEY_ALIAS'"
} elseif ($AppEnv -eq 'production') {
  throw 'A production build needs the private release key. See docs/android-release-checklist.md.'
}

$env:JAVA_HOME = $Jdk17Home
$env:ANDROID_HOME = $AndroidSdkDir
$env:ANDROID_SDK_ROOT = $AndroidSdkDir
$env:PATH = "$(Join-Path $Jdk17Home 'bin');$(Join-Path $AndroidSdkDir 'platform-tools');$env:PATH"
$env:GRADLE_OPTS = '-Djava.net.preferIPv4Stack=true -Xmx2048m'
$env:EXPO_PUBLIC_APP_ENV = $AppEnv
$env:EXPO_PUBLIC_API_URL = $ApiUrl
$env:DRIVER_VERSION_CODE = $VersionCode
# On Windows Gradle passes the entry file relative to apps/driver, so Metro must not resolve it from the monorepo root
$env:EXPO_NO_METRO_WORKSPACE_ROOT = '1'

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$driverDir = Join-Path $repoRoot 'apps\driver'
Set-Location $driverDir

Write-Host "[android-build] JAVA_HOME=$env:JAVA_HOME"
& (Join-Path $Jdk17Home 'bin\java.exe') -version
Write-Host "[android-build] ANDROID_HOME=$env:ANDROID_HOME | APP_ENV=$AppEnv | TASK=$GradleTask | VERSION_CODE=$VersionCode | SIGNING=$signing"

$prebuildArgs = @('expo', 'prebuild', '--platform', 'android', '--no-install')
if ($CleanPrebuild) { $prebuildArgs += '--clean' }
Write-Host "[android-build] Running npx $($prebuildArgs -join ' ') ..."
& npx @prebuildArgs
if ($LASTEXITCODE -ne 0) { throw "expo prebuild failed with exit code $LASTEXITCODE" }

$androidDir = Join-Path $driverDir 'android'
$escapedSdk = $AndroidSdkDir -replace '\\', '\\'
[System.IO.File]::WriteAllText((Join-Path $androidDir 'local.properties'), "sdk.dir=$escapedSdk`n", (New-Object System.Text.UTF8Encoding($false)))

$wrapperProps = Join-Path $androidDir 'gradle\wrapper\gradle-wrapper.properties'
if (Test-Path $wrapperProps) {
  $wText = (Get-Content -Path $wrapperProps -Raw) -replace 'networkTimeout=\d+', 'networkTimeout=60000'
  [System.IO.File]::WriteAllText($wrapperProps, $wText, (New-Object System.Text.UTF8Encoding($false)))
}

Set-Location $androidDir
Write-Host "[android-build] Running .\gradlew.bat $GradleTask --no-daemon ..."
& .\gradlew.bat $GradleTask --no-daemon
if ($LASTEXITCODE -ne 0) { throw "Gradle $GradleTask failed with exit code $LASTEXITCODE" }

if ($GradleTask -eq 'bundleRelease') {
  $bundle = Get-Item (Join-Path $androidDir 'app\build\outputs\bundle\release\app-release.aab')
  $sha = (Get-FileHash -Path $bundle.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Host "[android-build] SUCCESS: $($bundle.FullName) ($([Math]::Round($bundle.Length / 1MB, 2)) MB, sha256=$sha)"
  return
}

$apkVariant = if ($GradleTask -eq 'assembleRelease') { 'release' } else { 'debug' }
$apkDir = Join-Path $androidDir "app\build\outputs\apk\$apkVariant"
$apks = Get-ChildItem -Path $apkDir -Filter '*.apk' -ErrorAction SilentlyContinue
if (-not $apks) { throw "No APK found in $apkDir after Gradle succeeded" }

foreach ($apk in $apks) {
  if ($apkVariant -eq 'release') {
    # A bundle without the configured address would silently call the emulator address
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead($apk.FullName)
    try {
      $reader = New-Object System.IO.StreamReader($zip.GetEntry('assets/index.android.bundle').Open(), [System.Text.Encoding]::GetEncoding(28591))
      if (-not $reader.ReadToEnd().Contains($ApiUrl)) { throw "$($apk.Name) does not contain the configured API address $ApiUrl" }
    } finally { $zip.Dispose() }
  }
  $sizeMb = [Math]::Round($apk.Length / 1MB, 2)
  $sha = (Get-FileHash -Path $apk.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Host "[android-build] SUCCESS: $($apk.FullName) ($sizeMb MB, sha256=$sha)"
}
