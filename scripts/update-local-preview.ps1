param(
  [ValidateRange(1024,65535)][int]$Port = 19124,
  [string]$ProjectDirectory
)

$ErrorActionPreference = 'Stop'
$scriptDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
$imageName = 'nightwave-web-image.tar'
$checksumName = 'SHA256SUMS.txt'
$packageMode = (Test-Path -LiteralPath (Join-Path $scriptDirectory $imageName) -PathType Leaf) -and (Test-Path -LiteralPath (Join-Path $scriptDirectory $checksumName) -PathType Leaf)
$repoRoot = Split-Path -Parent $scriptDirectory
$buildDirectory = $null

if (-not $packageMode -and (-not (Test-Path -LiteralPath (Join-Path $repoRoot 'dist\index.html') -PathType Leaf) -or -not (Test-Path -LiteralPath (Join-Path $repoRoot 'deploy\nginx.conf') -PathType Leaf))) {
  throw 'Run this script from the NightWave repository scripts folder, or from the extracted v5.0 package folder.'
}

$dockerVersion = & docker version --format 'client={{.Client.Version}} server={{.Server.Version}}' 2>&1
if ($LASTEXITCODE -ne 0) { throw "Docker Desktop is not reachable from this PowerShell session: $dockerVersion" }

$containerIds = @(& docker ps -a --filter 'label=com.docker.compose.service=web' --format '{{.ID}}')
if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the Docker web containers.' }
$targets = @()
foreach ($id in $containerIds) {
  if (-not $id) { continue }
  $labelsJson = & docker inspect --format '{{json .Config.Labels}}' $id
  if ($LASTEXITCODE -ne 0) { throw 'Could not read Compose labels for a Docker web container.' }
  try { $labels = ConvertFrom-Json -InputObject ($labelsJson -join '') -ErrorAction Stop }
  catch { throw 'Docker returned invalid Compose label data for a web container.' }
  $service = $labels.'com.docker.compose.service'
  $project = $labels.'com.docker.compose.project'
  $workingDirectory = $labels.'com.docker.compose.project.working_dir'
  $configFiles = $labels.'com.docker.compose.project.config_files'
  if ($service -ne 'web' -or -not $project) { continue }

  $inspectMeta = & docker inspect --format '{{.Created}}|{{.State.Status}}' $id
  if ($LASTEXITCODE -ne 0) { throw 'Could not read Docker container state.' }
  $metaParts = "$inspectMeta" -split '\|', 2
  $created = if ($metaParts.Count -gt 0) { $metaParts[0] } else { '' }
  $state = if ($metaParts.Count -gt 1) { $metaParts[1] } else { '' }

  $candidateLocations = @()
  if ($ProjectDirectory) {
    $candidateLocations += [pscustomobject]@{ Directory = (Resolve-Path -LiteralPath $ProjectDirectory).Path; Compose = $null }
  }
  if ($workingDirectory -and (Test-Path -LiteralPath $workingDirectory -PathType Container)) {
    $candidateLocations += [pscustomobject]@{ Directory = $workingDirectory; Compose = $null }
  }
  if ($configFiles) {
    foreach ($configPath in @("$configFiles" -split ',')) {
      $configPath = $configPath.Trim()
      if ($configPath -and (Test-Path -LiteralPath $configPath -PathType Leaf)) {
        $candidateLocations += [pscustomobject]@{ Directory = (Split-Path -Parent $configPath); Compose = $configPath }
      }
    }
  }
  $previewRoot = Join-Path $repoRoot 'scripts'
  if (Test-Path -LiteralPath $previewRoot -PathType Container) {
    foreach ($previewDirectory in (Get-ChildItem -LiteralPath $previewRoot -Directory -Filter 'local-preview-*')) {
      $candidateLocations += [pscustomobject]@{ Directory = (Join-Path $previewDirectory.FullName 'nightwave-docker'); Compose = $null }
    }
  }

  $seenLocations = @{}
  foreach ($location in $candidateLocations) {
    $candidateDirectory = [IO.Path]::GetFullPath($location.Directory)
    $locationKey = $candidateDirectory.ToLowerInvariant()
    if ($seenLocations.ContainsKey($locationKey)) { continue }
    $seenLocations[$locationKey] = $true
    $candidateEnv = Join-Path $candidateDirectory '.env'
    $candidateCompose = $location.Compose
    if (-not $candidateCompose) { $candidateCompose = Join-Path $candidateDirectory 'compose.yaml' }
    if (-not (Test-Path -LiteralPath $candidateCompose -PathType Leaf) -or -not (Test-Path -LiteralPath $candidateEnv -PathType Leaf)) { continue }

    $values = @{}
    foreach ($line in Get-Content -LiteralPath $candidateEnv) {
      if ($line -match '^\s*(NIGHTWAVE_PROJECT|NIGHTWAVE_PORT)\s*=\s*([^#]*)') { $values[$matches[1]] = $matches[2].Trim().Trim('"') }
    }
    if ($values['NIGHTWAVE_PROJECT'] -eq $project -and $values['NIGHTWAVE_PORT'] -eq [string]$Port) {
      $targets += [pscustomobject]@{
        Project = $project
        Directory = $candidateDirectory
        ConfigFiles = $candidateCompose
        Compose = (Resolve-Path -LiteralPath $candidateCompose).Path
        Env = (Resolve-Path -LiteralPath $candidateEnv).Path
        ContainerId = $id
        Created = $created
        State = $state
      }
    }
  }
}

if ($targets.Count -eq 0) {
  throw "Could not find a Compose web container and matching preview configuration for port $Port. The container and its Compose project must still exist."
}
# Multiple old previews may retain the same port in their .env files. The newest
# container is the one created by the latest preview run and is the recovery target.
$target = $targets | Sort-Object Created -Descending | Select-Object -First 1
$composeFile = $target.Compose
$envFile = $target.Env
if (-not (Test-Path -LiteralPath $composeFile -PathType Leaf) -or -not (Test-Path -LiteralPath $envFile -PathType Leaf)) {
  throw 'Could not find the existing preview Compose file and .env; no containers were changed.'
}

$webId = $target.ContainerId

$composeConfig = & docker compose --env-file $envFile --project-directory $target.Directory --project-name $target.Project --file $composeFile config --quiet 2>&1
if ($LASTEXITCODE -ne 0) { throw "The current Compose configuration is invalid: $composeConfig" }
$configuredImages = @(& docker compose --env-file $envFile --project-directory $target.Directory --project-name $target.Project --file $composeFile config --images)
if ($LASTEXITCODE -ne 0) { throw 'Could not read the configured image tags for the existing Compose project.' }
$baseImage = $configuredImages | Where-Object { $_ -match '^nightwave-music:[A-Za-z0-9_.-]+$' } | Select-Object -First 1
if (-not $baseImage) { throw 'Could not determine the original NightWave web image from the Compose configuration.' }
& docker image inspect $baseImage *> $null
if ($LASTEXITCODE -ne 0) { throw 'The original web image from the Compose configuration is not available locally.' }
$oldWebId = & docker compose --env-file $envFile --project-directory $target.Directory --project-name $target.Project --file $composeFile ps -a -q web
if ($LASTEXITCODE -ne 0) { throw 'Could not query the active Compose web service.' }
$webIdText = "$webId".Trim()
$oldWebIdText = "$oldWebId".Trim()
if (-not $webIdText -or -not $oldWebIdText -or (-not $oldWebIdText.StartsWith($webIdText, [StringComparison]::OrdinalIgnoreCase) -and -not $webIdText.StartsWith($oldWebIdText, [StringComparison]::OrdinalIgnoreCase))) {
  throw 'The selected container is not the active Compose web service.'
}

if ($packageMode) {
  $packageRoot = $scriptDirectory
  $imagePath = Join-Path $packageRoot $imageName
  $checksumPath = Join-Path $packageRoot $checksumName
  $expectedHash = [regex]::Match((Get-Content -LiteralPath $checksumPath -Raw), "(?m)^([0-9a-f]{64})\s+$([regex]::Escape($imageName))\s*$").Groups[1].Value
  if (-not $expectedHash) { throw 'The package checksum does not contain the web image.' }
  $actualHash = (Get-FileHash -LiteralPath $imagePath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualHash -ne $expectedHash) { throw 'The packaged web image failed its SHA-256 check.' }
  & docker image load --input $imagePath
  if ($LASTEXITCODE -ne 0) { throw 'Docker could not load the packaged v5.0 web image.' }
  $imageTag = 'offline-render-v5.0'
} else {
  $imageTag = 'local-preview-v5.0-' + (Get-Date -Format 'yyyyMMddHHmmss')
  $imageReference = "nightwave-music:$imageTag"
  $temporaryRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
  $buildDirectory = [IO.Path]::GetFullPath((Join-Path $temporaryRoot ("nightwave-v50-build-" + [guid]::NewGuid().ToString('N'))))
  if (-not $buildDirectory.StartsWith($temporaryRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'The temporary build path is outside the system temp folder.' }
  $buildExitCode = 1
  try {
    New-Item -ItemType Directory -Path $buildDirectory | Out-Null
    $siteDirectory = Join-Path $buildDirectory 'site'
    New-Item -ItemType Directory -Path $siteDirectory | Out-Null
    Get-ChildItem -LiteralPath (Join-Path $repoRoot 'dist') -Force | Copy-Item -Destination $siteDirectory -Recurse -Force
    Copy-Item -LiteralPath (Join-Path $repoRoot 'deploy\nginx.conf') -Destination (Join-Path $buildDirectory 'nginx.conf')

    $fileHashes = [ordered]@{}
    $siteRoot = [IO.Path]::GetFullPath($siteDirectory).TrimEnd('\')
    Get-ChildItem -LiteralPath $siteDirectory -File -Recurse | Sort-Object FullName | ForEach-Object {
      $relativePath = $_.FullName.Substring($siteRoot.Length + 1).Replace('\','/')
      $fileHashes[$relativePath] = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    $buildManifest = @{ version = '5.0-render'; files = $fileHashes } | ConvertTo-Json -Depth 8 -Compress
    [IO.File]::WriteAllText((Join-Path $siteDirectory 'nightwave-build.json'), $buildManifest, [Text.UTF8Encoding]::new($false))

    $dockerfile = @"
FROM $baseImage
COPY site/ /usr/share/nginx/html/
COPY nginx.conf /etc/nginx/conf.d/default.conf
USER root
RUN find /usr/share/nginx/html -type d -exec chmod 755 {} \; && find /usr/share/nginx/html -type f -exec chmod 644 {} \; && chmod 644 /etc/nginx/conf.d/default.conf && test -x /usr/share/nginx/html && test -r /usr/share/nginx/html/index.html
"@
    $dockerfilePath = Join-Path $buildDirectory 'Dockerfile'
    [IO.File]::WriteAllText($dockerfilePath, $dockerfile, [Text.UTF8Encoding]::new($false))
    & docker build --pull=false --tag $imageReference --file $dockerfilePath $buildDirectory
    $buildExitCode = $LASTEXITCODE
  } finally {
    $resolvedBuildDirectory = [IO.Path]::GetFullPath($buildDirectory)
    if ($resolvedBuildDirectory.StartsWith($temporaryRoot, [StringComparison]::OrdinalIgnoreCase) -and $resolvedBuildDirectory -ne $temporaryRoot -and (Test-Path -LiteralPath $resolvedBuildDirectory -PathType Container)) {
      Remove-Item -LiteralPath $resolvedBuildDirectory -Recurse -Force
    }
    $buildDirectory = $null
  }
  if ($buildExitCode -ne 0) { throw 'Could not build the v5.0 web image from the repository files.' }
}

$imageReference = "nightwave-music:$imageTag"
$platform = & docker image inspect --format '{{.Os}}/{{.Architecture}}' $imageReference
if ($LASTEXITCODE -ne 0 -or $platform -ne 'linux/amd64') { throw "The update image must be linux/amd64; found $platform." }

$previousImageTag = [Environment]::GetEnvironmentVariable('NIGHTWAVE_IMAGE_TAG', 'Process')
try {
  $env:NIGHTWAVE_IMAGE_TAG = $imageTag
  & docker compose --env-file $envFile --project-directory $target.Directory --project-name $target.Project --file $composeFile up -d --no-deps --no-build --force-recreate web
  if ($LASTEXITCODE -ne 0) { throw 'Compose could not replace the web container.' }
} finally {
  if ($null -eq $previousImageTag) { Remove-Item Env:NIGHTWAVE_IMAGE_TAG -ErrorAction SilentlyContinue }
  else { $env:NIGHTWAVE_IMAGE_TAG = $previousImageTag }
}

$baseUrl = "http://127.0.0.1:$Port/"
$ready = $false
for ($attempt = 0; $attempt -lt 20; $attempt++) {
  try {
    $response = Invoke-WebRequest -Uri $baseUrl -TimeoutSec 4 -UseBasicParsing
    if ($response.StatusCode -eq 200) { $ready = $true; break }
  } catch { Start-Sleep -Seconds 2 }
}
if (-not $ready) {
  Write-Warning 'The new web image did not become ready. Collecting its logs and restoring the original Compose image.'
  & docker compose --env-file $envFile --project-directory $target.Directory --project-name $target.Project --file $composeFile logs --tail 30 web
  $previousImageTag = [Environment]::GetEnvironmentVariable('NIGHTWAVE_IMAGE_TAG', 'Process')
  try {
    $env:NIGHTWAVE_IMAGE_TAG = $baseImage.Substring('nightwave-music:'.Length)
    & docker compose --env-file $envFile --project-directory $target.Directory --project-name $target.Project --file $composeFile up -d --no-deps --no-build --force-recreate web
    if ($LASTEXITCODE -ne 0) { throw 'Compose could not restore the original web image.' }
  } finally {
    if ($null -eq $previousImageTag) { Remove-Item Env:NIGHTWAVE_IMAGE_TAG -ErrorAction SilentlyContinue }
    else { $env:NIGHTWAVE_IMAGE_TAG = $previousImageTag }
  }
  throw "The v5.0 web image failed its readiness check. The script restored $baseImage; check the log output above."
}
$manifest = (Invoke-WebRequest -Uri "${baseUrl}nightwave-build.json?v=5.0" -TimeoutSec 5 -UseBasicParsing).Content
if (-not $manifest.Contains('"version":"5.0-render"')) { throw 'The served build manifest does not identify v5.0.' }
$css = (Invoke-WebRequest -Uri "${baseUrl}rendering.css?v=5.0" -TimeoutSec 5 -UseBasicParsing).Content
if ($css.Contains('seek-comet') -or $css.Contains('seek-fill')) { throw 'The served page still contains the replaced progress overlay.' }
$newWebId = & docker compose --env-file $envFile --project-directory $target.Directory --project-name $target.Project --file $composeFile ps -q web
$newPorts = & docker port $newWebId 80/tcp 2>$null
if (-not ($newPorts | Where-Object { $_ -match ":$Port\s*$" })) { throw "The recreated web container is not bound to the requested port $Port." }
Write-Host "NightWave v5.0 preview is ready at $baseUrl (Compose project: $($target.Project)); the existing music mount and bind port were preserved."
