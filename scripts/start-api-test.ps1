$ErrorActionPreference = 'Stop'
$base = Join-Path $env:LOCALAPPDATA 'WebD3TransportTest'
$file = Join-Path $base 'test.env'
if (-not (Test-Path -LiteralPath $file)) { throw "Missing isolated test environment: $file" }
Get-Content -LiteralPath $file | ForEach-Object {
  $pair = $_.Split('=', 2)
  if ($pair.Count -eq 2) { Set-Item -Path ('Env:' + $pair[0]) -Value $pair[1] }
}
if ($env:DATABASE_URL -notmatch '127\.0\.0\.1:55432/webd3_transport_test') { throw 'Refusing to start against a non-test database' }
$env:NODE_ENV = 'test'
$env:APP_ORIGIN = 'http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:5174,http://localhost:5174'
Set-Location (Join-Path $PSScriptRoot '..')
npm run dev -w @webd3/api
