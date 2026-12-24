<#
.SYNOPSIS
  Verifies API health, readiness, security headers, non-disclosure, and auth gating after deployment.
#>
[CmdletBinding()]
param(
  [string]$BaseUrl = 'http://127.0.0.1:3000'
)

$ErrorActionPreference = 'Stop'
$base = $BaseUrl.TrimEnd('/')

Write-Host "[smoke] Checking GET $base/api/health ..."
$h = Invoke-WebRequest -Uri "$base/api/health" -UseBasicParsing -TimeoutSec 10
if ($h.StatusCode -ne 200) { throw "Health endpoint returned $($h.StatusCode)" }
$hJson = $h.Content | ConvertFrom-Json
if ($hJson.status -ne 'ok' -or $hJson.db -ne 'ok') { throw "Unexpected health body: $($h.Content)" }
if ($h.Headers['X-Powered-By']) { throw "X-Powered-By header must not be exposed!" }
if ($h.Headers['X-Frame-Options'] -ne 'DENY') { throw "Missing X-Frame-Options: DENY" }
if ($h.Headers['X-Content-Type-Options'] -ne 'nosniff') { throw "Missing X-Content-Type-Options: nosniff" }
if (-not $h.Headers['Content-Security-Policy']) { throw "Missing Content-Security-Policy header" }

Write-Host "[smoke] Checking GET $base/api/health/ready ..."
$r = Invoke-WebRequest -Uri "$base/api/health/ready" -UseBasicParsing -TimeoutSec 10
if ($r.StatusCode -ne 200) { throw "Readiness endpoint returned $($r.StatusCode)" }

Write-Host "[smoke] Checking unauthenticated GET $base/api/ops/diagnostics returns 401 ..."
$diagCode = 0
try {
  Invoke-WebRequest -Uri "$base/api/ops/diagnostics" -UseBasicParsing -TimeoutSec 10 | Out-Null
} catch {
  $diagCode = [int]$_.Exception.Response.StatusCode
}
if ($diagCode -ne 401) { throw "Expected 401 from /api/ops/diagnostics without auth, got $diagCode" }

Write-Host "[smoke] PASS: Health, readiness, security headers, and auth guard verified against $base"
