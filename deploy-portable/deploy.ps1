[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$MusicPath,
    [ValidateRange(1, 65535)][int]$Port = 18990,
    [string]$BindIP = '127.0.0.1',
    [ValidateRange(1, 2147483647)][int]$MusicUID = 1000,
    [ValidateRange(1, 2147483647)][int]$MusicGID = 1000,
    [string]$Project = 'nightwave-portable'
)
$ErrorActionPreference = 'Stop'
$sourceDir = [IO.Path]::GetFullPath($PSScriptRoot)
$runtimeFile = Join-Path $sourceDir '.env.runtime'
$tempFile = $null
$client = $null
$savedEnvironment = @{}
$envNames = @('NIGHTWAVE_PROJECT', 'IMAGE_VERSION', 'MUSIC_LIBRARY_PATH', 'NIGHTWAVE_BIND_IP', 'NIGHTWAVE_PORT', 'MUSIC_UID', 'MUSIC_GID')

function Invoke-Docker {
    param([Parameter(Mandatory = $true)][string[]]$Arguments)
    & docker @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Docker 命令失败，退出码 $LASTEXITCODE。" }
}
function Invoke-Compose {
    param([Parameter(Mandatory = $true)][string[]]$Arguments)
    Invoke-Docker -Arguments (@('compose', '--project-directory', $sourceDir, '--env-file', $runtimeFile, '-p', $Project, '-f', (Join-Path $sourceDir 'compose.yaml')) + $Arguments)
}
function Assert-RegularFile {
    param([string]$Path)
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "不是普通文件：$Path"
    }
}
function Convert-ToLiteralEnv {
    param([string]$Value)
    if ($Value.Contains("'") -or $Value.Contains("`r") -or $Value.Contains("`n")) {
        throw '路径和 URL 不支持单引号或换行；URL 中的单引号可以编码为 %27。'
    }
    return "'$Value'"
}

try {
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw '找不到 Docker。请先安装并启动 Docker Desktop，选择 Linux 容器模式。' }
    $required = @('compose.yaml', '.env.example', 'deploy.sh', 'deploy.ps1', 'README.md', 'package.env', 'nightwave-images.tar', 'SHA256SUMS.txt')
    foreach ($name in $required) { Assert-RegularFile -Path (Join-Path $sourceDir $name) }
    $manifestBytes = [IO.File]::ReadAllBytes((Join-Path $sourceDir 'SHA256SUMS.txt'))
    $manifestHash = (Get-FileHash -LiteralPath (Join-Path $sourceDir 'SHA256SUMS.txt') -Algorithm SHA256).Hash
    if ($manifestBytes -contains 13 -or $manifestBytes -contains 0 -or $manifestBytes[-1] -ne 10) { throw '哈希清单必须使用 LF 换行。' }
    $manifest = [Text.Encoding]::ASCII.GetString($manifestBytes)
    $lines = $manifest.Split([char]10)
    if ($lines.Count -ne 8 -or $lines[-1] -ne '') { throw '哈希清单必须恰好列出七个包内文件。' }
    $allowed = @('compose.yaml', '.env.example', 'deploy.sh', 'deploy.ps1', 'README.md', 'package.env', 'nightwave-images.tar')
    $seen = @{}
    foreach ($line in $lines[0..6]) {
        if ($line -notmatch '^([0-9a-fA-F]{64})  ([A-Za-z0-9_.-]+)$') { throw '哈希清单格式错误。' }
        $hash = $Matches[1]
        $name = $Matches[2]
        if ($allowed -notcontains $name -or $seen.ContainsKey($name)) { throw '哈希清单引用了包外文件或包含重复项。' }
        $seen[$name] = $true
        $actual = (Get-FileHash -LiteralPath (Join-Path $sourceDir $name) -Algorithm SHA256).Hash
        if ($actual -ne $hash) { throw "文件 SHA-256 不一致：$name" }
    }
    Write-Host '完整离线包 SHA-256 检查通过。'
    $packageBytes = [IO.File]::ReadAllBytes((Join-Path $sourceDir 'package.env'))
    if ($packageBytes -contains 13 -or $packageBytes[-1] -ne 10) { throw 'package.env 必须使用 LF 换行。' }
    $packageLines = [Text.Encoding]::ASCII.GetString($packageBytes).Split([char]10)
    if ($packageLines.Count -ne 4 -or $packageLines[-1] -ne '') { throw '镜像信息必须恰好有三行。' }
    $package = @{}
    foreach ($line in $packageLines[0..2]) {
        if ($line -notmatch '^(IMAGE_VERSION|IMAGE_OS|IMAGE_ARCH)=([A-Za-z0-9_.-]+)$') { throw '包内镜像信息格式无效。' }
        $key = $Matches[1]
        $value = $Matches[2]
        if ($package.ContainsKey($key)) { throw '包内镜像信息有重复项。' }
        $package[$key] = $value
    }
    if ($package.IMAGE_OS -ne 'linux' -or @('amd64', 'arm64') -notcontains $package.IMAGE_ARCH -or
        $package.IMAGE_VERSION -notmatch '^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$') { throw '包内镜像平台或版本无效。' }
    if (-not (Test-Path -LiteralPath $MusicPath -PathType Container)) { throw '音乐目录不存在。请指定当前电脑上已有的文件夹。' }
    $resolvedMusic = (Resolve-Path -LiteralPath $MusicPath).ProviderPath.Replace('\', '/')
    $quotedMusic = Convert-ToLiteralEnv -Value $resolvedMusic
    if ($Project -cnotmatch '^[a-z0-9][a-z0-9_-]*$') { throw '项目名只允许小写字母、数字、下划线、短横线，并以字母或数字开头。' }
    if ($BindIP -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { throw '绑定地址必须是 IPv4 地址。' }
    foreach ($part in $BindIP.Split('.')) { if ([int]$part -gt 255) { throw '绑定地址超出 IPv4 范围。' } }
    $dockerPlatform = ((Invoke-Docker -Arguments @('info', '--format', '{{.OSType}}/{{.Architecture}}')) -join '').Trim()
    switch ($dockerPlatform) {
        'linux/amd64' { $dockerArch = 'amd64' }
        'linux/x86_64' { $dockerArch = 'amd64' }
        'linux/arm64' { $dockerArch = 'arm64' }
        'linux/aarch64' { $dockerArch = 'arm64' }
        default { throw "当前 Docker 平台为 $dockerPlatform，需要 Linux 容器模式。" }
    }
    if ($dockerArch -ne $package.IMAGE_ARCH) { throw "离线包是 $($package.IMAGE_ARCH)，当前 Docker 是 $dockerArch。请换对应架构包，尚未导入镜像。" }
    $null = Invoke-Docker -Arguments @('compose', 'version')
    $projectIDs = @(Invoke-Docker -Arguments @('ps', '--all', '--filter', "label=com.docker.compose.project=$Project", '--format', '{{.ID}}'))
    foreach ($containerID in $projectIDs) {
        if (-not $containerID) { continue }
        $labels = ((Invoke-Docker -Arguments @('inspect', '--format', '{{json .Config.Labels}}', $containerID)) -join '') | ConvertFrom-Json
        $currentDir = [string]$labels.'com.docker.compose.project.working_dir'
        $normalizedCurrent = $currentDir.Replace('/', '\').TrimEnd('\')
        $normalizedSource = $sourceDir.Replace('/', '\').TrimEnd('\')
        if (-not [string]::Equals($normalizedCurrent, $normalizedSource, [StringComparison]::OrdinalIgnoreCase)) {
            throw "项目 $Project 已属于 $currentDir。请选择其他 -Project，未修改原项目。"
        }
    }
    $volumeName = "${Project}_cache"
    $volumeNames = @(Invoke-Docker -Arguments @('volume', 'ls', '--format', '{{.Name}}'))
    if ($volumeNames -contains $volumeName) {
        $volumeLabels = ((Invoke-Docker -Arguments @('volume', 'inspect', '--format', '{{json .Labels}}', $volumeName)) -join '') | ConvertFrom-Json
        $volumeProject = [string]$volumeLabels.'com.docker.compose.project'
        $volumeRole = [string]$volumeLabels.'io.nightwave.role'
        if ($volumeProject -ne $Project -or $volumeRole -ne 'metadata-cache') { throw '同名缓存卷不属于本音乐站。请选择其他项目名，未修改这个卷。' }
    }
    $runtimeHash = $null
    if (Test-Path -LiteralPath $runtimeFile) {
        Assert-RegularFile -Path $runtimeFile
        $previous = @{}
        foreach ($line in [IO.File]::ReadAllLines($runtimeFile, [Text.Encoding]::UTF8)) {
            if ($line -match '^(NIGHTWAVE_PROJECT|MUSIC_UID|MUSIC_GID)=(.*)$') {
                if ($previous.ContainsKey($Matches[1])) { throw '原启动配置含有重复项目或账号字段，未替换它。' }
                $previous[$Matches[1]] = $Matches[2]
            }
        }
        if ($previous.NIGHTWAVE_PROJECT -ne $Project) { throw '当前目录已有另一项目的启动配置。请使用单独的解压目录，原配置未修改。' }
        if ($previous.MUSIC_UID -ne [string]$MusicUID -or $previous.MUSIC_GID -ne [string]$MusicGID) { throw '已有缓存请保持原 UID/GID；要使用其他账号，请用新的目录和项目名。原缓存未修改。' }
        $runtimeHash = (Get-FileHash -LiteralPath $runtimeFile -Algorithm SHA256).Hash
    }
    Invoke-Docker -Arguments @('load', '--input', (Join-Path $sourceDir 'nightwave-images.tar'))
    foreach ($image in @("nightwave-music:$($package.IMAGE_VERSION)", "nightwave-library:$($package.IMAGE_VERSION)")) {
        $platform = ((Invoke-Docker -Arguments @('image', 'inspect', '--format', '{{.Os}}/{{.Architecture}}', $image)) -join '').Trim()
        if ($platform -ne "linux/$dockerArch") { throw "离线导入镜像平台不匹配：$image" }
    }
    foreach ($name in $required) { Assert-RegularFile -Path (Join-Path $sourceDir $name) }
    if ((Get-FileHash -LiteralPath (Join-Path $sourceDir 'SHA256SUMS.txt') -Algorithm SHA256).Hash -ne $manifestHash) { throw '哈希清单在检查期间发生变化，未替换启动配置。' }
    foreach ($line in $lines[0..6]) {
        $null = $line -match '^([0-9a-fA-F]{64})  ([A-Za-z0-9_.-]+)$'
        if ((Get-FileHash -LiteralPath (Join-Path $sourceDir $Matches[2]) -Algorithm SHA256).Hash -ne $Matches[1]) { throw '离线包在镜像导入期间发生变化，未替换启动配置。' }
    }
    if ($runtimeHash) {
        Assert-RegularFile -Path $runtimeFile
        if ((Get-FileHash -LiteralPath $runtimeFile -Algorithm SHA256).Hash -ne $runtimeHash) { throw '原启动配置在检查期间发生变化，未替换它。' }
    } elseif (Test-Path -LiteralPath $runtimeFile) { throw '检查期间出现了新的启动配置，未替换它。' }
    $tempFile = Join-Path $sourceDir ('.runtime-env.' + [Guid]::NewGuid().ToString('N'))
    $runtimeContent = @(
        "NIGHTWAVE_PROJECT=$Project", "IMAGE_VERSION=$($package.IMAGE_VERSION)",
        "MUSIC_LIBRARY_PATH=$quotedMusic", "NIGHTWAVE_BIND_IP=$BindIP", "NIGHTWAVE_PORT=$Port",
        "MUSIC_UID=$MusicUID", "MUSIC_GID=$MusicGID"
    ) -join "`n"
    [IO.File]::WriteAllText($tempFile, ($runtimeContent + "`n"), (New-Object Text.UTF8Encoding($false)))
    foreach ($name in $envNames) {
        $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        [Environment]::SetEnvironmentVariable($name, $null, 'Process')
    }
    $null = Invoke-Docker -Arguments @('compose', '--project-directory', $sourceDir, '--env-file', $tempFile, '-p', $Project, '-f', (Join-Path $sourceDir 'compose.yaml'), 'config', '--quiet')
    if (Test-Path -LiteralPath $runtimeFile) {
        $backup = Join-Path $sourceDir ('.env.runtime.backup.' + [Guid]::NewGuid().ToString('N'))
        Copy-Item -LiteralPath $runtimeFile -Destination $backup
        Write-Host "原启动配置已保留：$backup"
    }
    Move-Item -LiteralPath $tempFile -Destination $runtimeFile -Force
    $tempFile = $null
    Invoke-Compose -Arguments @('up', '-d', '--no-build', '--pull', 'never', '--force-recreate', 'cache-init', 'library', 'web')
    Invoke-Compose -Arguments @('exec', '-T', 'web', 'nginx', '-t')
    Add-Type -AssemblyName System.Net.Http
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.UseProxy = $false
    $client = [System.Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(180)
    $checkIP = $BindIP
    if ($checkIP -eq '0.0.0.0') { $checkIP = '127.0.0.1' }
    $baseURL = "http://${checkIP}:$Port"
    $homeOK = $false
    for ($attempt = 0; $attempt -lt 10; $attempt++) {
        try {
            $response = $client.GetAsync("$baseURL/").GetAwaiter().GetResult()
            $homeOK = [int]$response.StatusCode -eq 200
            $response.Dispose()
            if ($homeOK) { break }
        } catch { if ($attempt -eq 9) { throw } }
        Start-Sleep -Seconds 1
    }
    if (-not $homeOK) { throw '首页没有返回 HTTP 200。' }
    $response = $client.GetAsync("$baseURL/api/library").GetAwaiter().GetResult()
    try {
        if ([int]$response.StatusCode -ne 200) { throw '曲库接口没有返回 HTTP 200。' }
        $library = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
    } finally { $response.Dispose() }
    if ($library.mode -ne 'library' -or $null -eq $library.tracks) { throw '曲库接口内容不正确。' }
    $tracks = @($library.tracks)
    Write-Host "扫描歌曲：$($tracks.Count)"
    if ($library.warning) { Write-Host '曲库存在读取提示，请在页面查看；脚本没有修改音乐权限。' }
    if ($tracks.Count -gt 0) {
        $trackID = [string]$tracks[0].id
        if ($trackID -notmatch '^[0-9a-f]{32}$') { throw '首首音频 ID 无效。' }
        $request = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get, "$baseURL/api/audio/$trackID")
        $request.Headers.Range = [System.Net.Http.Headers.RangeHeaderValue]::new(0, 99)
        $response = $client.SendAsync($request).GetAwaiter().GetResult()
        try { if ([int]$response.StatusCode -ne 206) { throw "音频 Range 检查失败：HTTP $([int]$response.StatusCode)" } }
        finally { $response.Dispose(); $request.Dispose() }
        Write-Host '首页和曲库接口 HTTP 200，真实音频 Range HTTP 206。'
    } else {
        Write-Host '首页和曲库接口 HTTP 200。曲库为空，尚未验证音频读取；添加可读取的音乐后刷新曲库。'
    }
    Invoke-Compose -Arguments @('ps')
    Write-Host "本机地址：$baseURL/"
    if ($BindIP -eq '0.0.0.0') { Write-Host "局域网设备访问：http://这台电脑的局域网IP:$Port/" }
    Write-Host '缓存卷和音乐均保留。再次运行请使用相同目录、项目名、UID/GID和需要的参数。'
} finally {
    if ($client) { $client.Dispose() }
    if ($tempFile -and (Test-Path -LiteralPath $tempFile)) { Remove-Item -LiteralPath $tempFile -Force }
    foreach ($name in $savedEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process') }
}
