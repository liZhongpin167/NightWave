param(
  [string]$MusicPath = (Join-Path $env:USERPROFILE 'Music'),
  [ValidateRange(1024,65535)][int]$Port = 19123
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)

if (-not (Test-Path -LiteralPath $MusicPath -PathType Container)) {
  throw 'The selected music directory is not available to this Windows session.'
}

$dockerVersion = & docker --context desktop-linux version --format 'client={{.Client.Version}} server={{.Server.Version}}' 2>&1
if ($LASTEXITCODE -ne 0) {
  throw "This PowerShell session cannot access Docker Desktop. Run this script in a session where 'docker ps' works. $dockerVersion"
}

$pythonScript = Join-Path $repoRoot 'scripts\package-docker.py'
& python $pythonScript
if ($LASTEXITCODE -ne 0) {
  throw 'Could not package the current NightWave source for local preview.'
}

$releaseRoot = Join-Path $repoRoot 'release'
$archives = @(
  Get-ChildItem -LiteralPath $releaseRoot -Directory | ForEach-Object {
    $candidate = Join-Path $_.FullName 'nightwave-docker-deploy.tar.gz'
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { Get-Item -LiteralPath $candidate }
  }
)
if ($archives.Count -ne 1) { throw 'Could not locate the generated local deployment bundle.' }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$project = "nightwave-local-preview-$stamp"
$imageTag = "local-preview-$stamp"
$installRoot = Join-Path $PSScriptRoot "local-preview-$stamp"
New-Item -ItemType Directory -Path $installRoot | Out-Null
& tar -xzf $archives[0].FullName -C $installRoot
if ($LASTEXITCODE -ne 0) { throw 'Could not extract the local deployment bundle.' }

$projectDir = Join-Path $installRoot 'nightwave-docker'
$envFile = Join-Path $projectDir '.env'
$musicPathForDocker = $MusicPath.TrimEnd('\').Replace('\','/')
$envLines = @(
  "MUSIC_LIBRARY_PATH=`"$musicPathForDocker`"",
  "NIGHTWAVE_PROJECT=$project",
  "NIGHTWAVE_IMAGE_TAG=$imageTag",
  'NIGHTWAVE_BIND_IP=127.0.0.1',
  "NIGHTWAVE_PORT=$Port",
  'MUSIC_UID=1000',
  'MUSIC_GID=1001'
)
[System.IO.File]::WriteAllText($envFile, ($envLines -join "`n") + "`n", [System.Text.UTF8Encoding]::new($false))

$composeFile = Join-Path $projectDir 'compose.yaml'
& docker compose --env-file $envFile --project-directory $projectDir -p $project -f $composeFile config --quiet
if ($LASTEXITCODE -ne 0) { throw 'The isolated local Compose configuration is invalid.' }

Write-Host "Starting isolated project $project on http://127.0.0.1:$Port/"
Write-Host 'The music library is mounted read-only at /music. Compose creates the Music\Uploads folder if it does not already exist.'
& docker compose --env-file $envFile --project-directory $projectDir -p $project -f $composeFile up -d --build
if ($LASTEXITCODE -ne 0) { throw 'The local NightWave containers did not start successfully.' }

$url = "http://127.0.0.1:$Port/"
$ready = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
  try {
    $response = Invoke-WebRequest -Uri $url -TimeoutSec 5 -UseBasicParsing
    if ($response.StatusCode -eq 200) { $ready = $true; break }
  } catch {
    Start-Sleep -Seconds 2
  }
}

if (-not $ready) {
  & docker compose --env-file $envFile --project-directory $projectDir -p $project -f $composeFile ps
  throw "Containers started, but the page did not become ready. Check the project logs with: docker compose --env-file `"$envFile`" -p $project logs --tail 100"
}

Write-Host "NightWave is ready at $url"
Write-Host "Compose project: $project"
Start-Process $url
