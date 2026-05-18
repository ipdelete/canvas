param(
  [ValidateSet("", "user", "repo")]
  [string]$Scope = $env:COPILOT_EXTENSION_SCOPE,
  [switch]$Force
)

$ErrorActionPreference = "Stop"

$ref = if ($env:COPILOT_CANVAS_REF) { $env:COPILOT_CANVAS_REF } else { "main" }
$repo = "ipdelete/canvas"
$tempRoot = $null

function Get-CanvasSourceCommit {
  param([string]$RepoRoot, [string]$Repo, [string]$Ref)

  if ($RepoRoot -and (Test-Path (Join-Path $RepoRoot ".git"))) {
    try {
      $commit = git -C $RepoRoot rev-parse HEAD 2>$null
      if ($LASTEXITCODE -eq 0 -and $commit) {
        return $commit.Trim()
      }
      $global:LASTEXITCODE = 0
    } catch {
      $global:LASTEXITCODE = 0
      # Fall through to GitHub lookup.
    }
  }

  try {
    $headers = @{
      Accept = "application/vnd.github+json"
      "User-Agent" = "copilot-canvas-installer"
    }
    $githubRef = Invoke-RestMethod -Headers $headers -Uri "https://api.github.com/repos/$Repo/git/ref/heads/$Ref"
    if ($githubRef.object.sha) {
      return $githubRef.object.sha
    }
  } catch {
    Write-Warning "Could not determine latest Canvas commit: $($_.Exception.Message)"
  }

  return "unknown"
}

function Test-CanvasSourceRoot {
  param([string]$SourceRoot)

  if (-not $SourceRoot -or -not (Test-Path $SourceRoot)) {
    return $false
  }

  return Test-Path (Join-Path $SourceRoot "canvas\canvas-manifest.json")
}

if ($MyInvocation.MyCommand.Path) {
  $repoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
  $sourceRoot = Join-Path $repoRoot "extensions"
} else {
  $sourceRoot = $null
}

if (-not (Test-CanvasSourceRoot -SourceRoot $sourceRoot)) {
  $tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("copilot-canvas-" + [System.Guid]::NewGuid().ToString("N"))
  $archivePath = Join-Path $tempRoot "canvas.zip"
  $extractPath = Join-Path $tempRoot "extract"
  New-Item -ItemType Directory -Path $tempRoot, $extractPath -Force | Out-Null

  $archiveUrl = "https://github.com/ipdelete/canvas/archive/refs/heads/$ref.zip"
  Invoke-WebRequest -Uri $archiveUrl -OutFile $archivePath
  Expand-Archive -Path $archivePath -DestinationPath $extractPath -Force

  $sourceRoot = Get-ChildItem -Path $extractPath -Directory |
    Select-Object -First 1 |
    ForEach-Object { Join-Path $_.FullName "extensions" }
}

if (-not (Test-CanvasSourceRoot -SourceRoot $sourceRoot)) {
  throw "Could not find extensions directory: $sourceRoot"
}

$sourceCommit = Get-CanvasSourceCommit -RepoRoot $repoRoot -Repo $repo -Ref $ref
$copilotHome = if ($env:COPILOT_HOME) { $env:COPILOT_HOME } else { Join-Path $HOME ".copilot" }
$normalizedScope = if ($Scope) { $Scope.ToLowerInvariant() } else { "" }

if (-not $normalizedScope) {
  $choice = Read-Host "Install Canvas as a [U]ser-scoped extension or [R]epo-scoped extension? Default: U"
  if ($choice -match "^[Rr]") {
    $normalizedScope = "repo"
  } else {
    $normalizedScope = "user"
  }
}

if ($normalizedScope -eq "repo") {
  $targetRoot = Join-Path (Get-Location) ".github\extensions"
  Write-Host "Installing repo-scoped extension into $targetRoot"
} elseif ($normalizedScope -eq "user") {
  $targetRoot = Join-Path $copilotHome "extensions"
  Write-Host "Installing user-scoped extension into $targetRoot"
} else {
  throw "Invalid scope '$Scope'. Use 'user' or 'repo'."
}

try {
  New-Item -ItemType Directory -Force $targetRoot | Out-Null

  Get-ChildItem -Path $sourceRoot -Directory | ForEach-Object {
    $target = Join-Path $targetRoot $_.Name

    if ((Test-Path $target) -and -not $Force) {
      throw "Extension '$($_.Name)' already exists at $target. Re-run with -Force to overwrite."
    }

    if (Test-Path $target) {
      Remove-Item -Recurse -Force $target
    }

    Copy-Item -Path $_.FullName -Destination $target -Recurse -Force
    $metadata = [ordered]@{
      schemaVersion = 1
      repo = $repo
      branch = $ref
      installedCommit = $sourceCommit
      installedAt = (Get-Date).ToUniversalTime().ToString("o")
      installScope = $normalizedScope
    }
    $metadata | ConvertTo-Json | Set-Content -Path (Join-Path $target ".canvas-install.json") -Encoding utf8
    Write-Host "Installed $($_.Name) -> $target"
  }

  Write-Host "Restart Copilot CLI or run extensions_reload."
} finally {
  if ($tempRoot -and (Test-Path $tempRoot)) {
    Remove-Item -Recurse -Force $tempRoot
  }
}
