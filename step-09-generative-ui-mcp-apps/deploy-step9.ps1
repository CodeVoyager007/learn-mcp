# One-off setup and deploy for step 9. Run in your own terminal. Do not commit this file.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

function Assert-Ok($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed" } }

function New-Hyperdrive($name, $db, $placeholder) {
  $prefix = if ($db -eq "enterprise") { "ENTERPRISE_" } else { "" }
  # Neon branches share the owner password, so reuse step 8's string with the step-09 host.
  $endpoint = if ($db -eq "enterprise") { "ep-silent-frog-bi9ih758" } else { "ep-icy-smoke-bijrnf1z" }
  $line = Get-Content "$PSScriptRoot\..\step-08-semantic-search-pgvector\.dev.vars" | Where-Object { $_ -match "^$($prefix)OWNER_DATABASE_URL=" } | Select-Object -First 1
  if (-not $line) { throw "No $($prefix)OWNER_DATABASE_URL in step 8's .dev.vars" }
  $owner = ($line -split "=", 2)[1].Trim('"') -replace "@ep-[^.]+\.", "@$endpoint."
  Write-Host "$db database: $endpoint"
  $file = Join-Path $env:TEMP "hd-$db.txt"
  try {
    Set-Item "env:$($prefix)OWNER_DATABASE_URL" $owner
    node scripts/connector-password.mjs --db $db --out $file; Assert-Ok "password ($db)"
    $out = npx wrangler hyperdrive create $name --connection-string="$(Get-Content $file -Raw)" --caching-disabled | Out-String
    Assert-Ok "hyperdrive create ($db)"
    $id = [regex]::Match($out, '[0-9a-f]{32}').Value
    if (-not $id) { throw "No Hyperdrive id found for $name" }
    $cfg = [IO.File]::ReadAllText("$PSScriptRoot\wrangler.jsonc")
    [IO.File]::WriteAllText("$PSScriptRoot\wrangler.jsonc", $cfg.Replace($placeholder, $id))
    Write-Host "$name = $id"
  } finally {
    Remove-Item $file -ErrorAction SilentlyContinue
    Remove-Item "env:$($prefix)OWNER_DATABASE_URL" -ErrorAction SilentlyContinue
  }
}

# 1. New connector password on each step-09 branch, then Hyperdrive with caching off.
New-Hyperdrive "learn-mcp-step-09" "shared" "00000000000000000000000000000001"
New-Hyperdrive "learn-mcp-step-09-enterprise" "enterprise" "00000000000000000000000000000002"

# 2. Copy sign-in users and companies from step 8 (no sessions, tokens or keys).
foreach ($t in "user", "organization", "account", "member") {
  $f = Join-Path $env:TEMP "d1-$t.sql"
  npx wrangler d1 export learn-mcp-step-08-auth --remote --no-schema --table $t --output $f; Assert-Ok "export $t"
  npx wrangler d1 execute learn-mcp-step-09-auth --remote --yes --file $f; Assert-Ok "import $t"
  Remove-Item $f
}

# 3. Deploy, then set a fresh sign-in secret (never printed).
npm run deploy; Assert-Ok "deploy"
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
[Convert]::ToBase64String($bytes) | npx wrangler secret put BETTER_AUTH_SECRET; Assert-Ok "secret put"

Write-Host "Done: https://learn-mcp-step-09.ayeshamughal2162.workers.dev/mcp"
