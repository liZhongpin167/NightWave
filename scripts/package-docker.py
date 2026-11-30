"""Create a generic, source-build Docker deployment bundle for NightWave."""
from __future__ import annotations

import hashlib
import io
import tarfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
RELEASE = ROOT / "release" / "Docker部署"
OUTPUT = RELEASE / "nightwave-docker-deploy.tar.gz"
PREFIX = "nightwave-docker"
DEPLOY_FILES = (
    ".dockerignore",
    "compose.yaml",
    "deploy.sh",
    "upgrade.sh",
    "Dockerfile",
    "Dockerfile.api",
    "nginx.conf",
)
SERVER_FILES = (
    "library_server.py",
    "metadata_cache.py",
    "playlist_store.py",
    "requirements.txt",
    "requirements-remote.txt",
    "remote_sources.py",
    "remote_protocols.py",
    "remote_streaming.py",
    "profile_store.py",
)

ENV_EXAMPLE = """# 曲库路径；只读挂载，不会修改音乐文件。请填写目标设备上的实际目录。
MUSIC_LIBRARY_PATH=/path/to/Music

# 与旧 nightwave-music 项目隔离；升级脚本只更新现有 nightwave-docker 项目。
NIGHTWAVE_PROJECT=nightwave-docker
NIGHTWAVE_IMAGE_TAG=docker-bundle

# 默认监听全部 IPv4 网卡，方便同一网络内的设备访问；不要直接暴露到公网。
NIGHTWAVE_BIND_IP=0.0.0.0
NIGHTWAVE_PORT=19090

# Linux 上填写可读取曲库目录的普通用户 UID/GID，可用 id -u 和 id -g 查看。
MUSIC_UID=1000
MUSIC_GID=1000

"""

README = """# 夜航音乐 Docker 部署包

这是适用于 Linux、Debian、飞牛 NAS、其他支持 Docker Compose 的 NAS，以及 Windows Docker Desktop（Linux 容器模式）的源码构建包。支持常见的 amd64 和 arm64 主机。

## 升级 Debian 上现有的 nightwave-docker

把压缩包传到 Debian 后，进入原部署目录的上一级（里面应当有 `nightwave-docker/`）。先备份 `.env`，再把新包解压到同一位置：

```sh
cd "$HOME/nightwave-install"
cp -a nightwave-docker/.env "nightwave-docker/.env.backup.$(date +%Y%m%d-%H%M%S)"
tar -xzf "$HOME/nightwave-docker-deploy.tar.gz" -C "$HOME/nightwave-install"
cd nightwave-docker
sh upgrade.sh
```

如果原部署目录或压缩包位置不同，只改对应路径。解压会覆盖程序文件；包里不包含 `.env`，所以音乐目录、端口、监听地址、运行 UID/GID 和刮削代理设置都会保留。

`upgrade.sh` 会验证包内哈希，确认 Compose 项目名为 `nightwave-docker`，并检查现有网页容器、曲库容器及缓存卷后再升级。它重建镜像并短暂重启夜航服务，不会执行 `docker compose down`、删除缓存卷或写入音乐目录。收藏、播放位置和外观偏好仍保存在浏览器；歌单和刮削缓存保存在原有 Docker 卷中。

## 首次部署

先把压缩包传到要部署的设备。Linux / NAS 示例：

```sh
mkdir -p "$HOME/nightwave-install"
tar -xzf nightwave-docker-deploy.tar.gz -C "$HOME/nightwave-install"
cd "$HOME/nightwave-install/nightwave-docker"
cp .env.example .env
```

确认 `.env` 中的 `MUSIC_LIBRARY_PATH` 指向目标设备上的音乐目录；示例中的 `/path/to/Music` 需要替换成实际路径。这个包默认使用独立 Compose 项目 `nightwave-docker`、独立镜像标签 `docker-bundle`、独立缓存卷和端口 `19090`，不会替换已有的 `nightwave-music` 服务；如果 19090 已被占用，启动脚本会停止并提示。网页默认监听 `0.0.0.0`，同一局域网里的手机和电脑可通过部署设备的局域网 IP 访问。若只想本机访问，可将 `NIGHTWAVE_BIND_IP` 改为 `127.0.0.1`。Linux 上可用 `id -u` 和 `id -g` 查询运行账号的 UID/GID，并填入 `MUSIC_UID`、`MUSIC_GID`。

然后在这个目录运行：

```sh
sh deploy.sh
```

脚本会在当前终端需要时请求 sudo 密码，检查端口和现有同名项目，构建并启动网页与曲库服务，再检查网页和曲库接口。使用局域网监听时，请在浏览器访问 `http://部署设备的局域网IP:19090/`；不要把 `0.0.0.0` 当作浏览器地址。

Windows Docker Desktop 用户需要先启动 Docker Desktop 并选择 Linux 容器。PowerShell 示例：

```powershell
$package = Join-Path $env:USERPROFILE 'Downloads/nightwave-docker-deploy.tar.gz'
$install = Join-Path $env:USERPROFILE 'nightwave-install'
New-Item -ItemType Directory -Path $install -Force | Out-Null
tar -xzf $package -C $install
Set-Location (Join-Path $install 'nightwave-docker')
Copy-Item .env.example .env
notepad .env
```

在 `.env` 中将 `MUSIC_LIBRARY_PATH` 设为 Docker Desktop 可访问的 Windows 目录，例如 `D:/Music`。默认监听地址 `0.0.0.0` 已允许局域网访问；若只想本机访问，可改为 `127.0.0.1`。保存后运行：

```powershell
docker compose --env-file .env -p nightwave-docker config
docker compose --env-file .env -p nightwave-docker build library web
docker compose --env-file .env -p nightwave-docker up -d --no-build
```

用这台电脑的局域网 IP 和设定端口访问。停止服务但保留曲库缓存：`docker compose --env-file .env -p nightwave-docker stop`。

## 网络与安全

这是源码构建包，不含 Docker 镜像。首次启动需要 Docker 从镜像仓库拉取 Nginx 和 Python 基础镜像，并从 PyPI 安装音频标签依赖；如果目标设备访问镜像仓库或 PyPI 失败，构建会停下。运行时网页和曲库服务由 Compose 管理，曲库目录只读挂载，封面与刮削缓存保存到独立 Docker 命名卷。

网页目前没有账号登录。默认监听 `0.0.0.0`，即接受部署设备所有 IPv4 网卡上的连接，方便同一局域网设备访问。请用防火墙限制可信网络；外网访问应通过可信 HTTPS 反向代理并配置认证，不要直接把未加认证的 HTTP 端口暴露到公网。只允许本机访问时，将 `NIGHTWAVE_BIND_IP` 设为 `127.0.0.1`。曲库服务的 API 端口只在 Compose 内部使用。这个部署包与旧项目使用不同的容器名、镜像标签、缓存卷和端口；除非你手动把 `.env` 中的项目名和镜像标签改回旧值，否则不会影响旧安装。

收藏与播放位置按浏览器保存；换浏览器或清理浏览器数据后不会自动同步。音乐标签和文件本身不会被刮削操作改写。

## 包含内容

```text
nightwave-docker/
  .dockerignore
  .env.example
  compose.yaml
  deploy.sh
  upgrade.sh
  Dockerfile
  Dockerfile.api
  nginx.conf
  README.md
  SHA256SUMS.txt
  server/     曲库 API、刮削、歌单缓存服务
  site/       夜航网页和演示媒体
```

包内没有密钥、密码、个人音乐或反向代理证书。`.env.example` 预填了这次指定的 Debian 曲库路径；若部署到其他设备，先改成该设备上的音乐目录。
"""


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def add_bytes(archive: tarfile.TarFile, relative: str, data: bytes, mode: int = 0o644) -> None:
    if PurePosixPath(relative).is_absolute() or ".." in PurePosixPath(relative).parts:
        raise ValueError(f"Unsafe archive path: {relative}")
    info = tarfile.TarInfo(f"{PREFIX}/{relative}")
    info.size = len(data)
    info.mode = mode
    info.uid = info.gid = 0
    info.uname = info.gname = ""
    info.mtime = 0
    archive.addfile(info, io.BytesIO(data))


def main() -> None:
    files: dict[str, bytes] = {}
    modes: dict[str, int] = {}

    for name in DEPLOY_FILES:
        source = ROOT / "deploy" / name
        if not source.is_file() or source.is_symlink():
            raise ValueError(f"Missing deployment file: {source}")
        files[name] = source.read_bytes().replace(b"\r\n", b"\n")
    modes["deploy.sh"] = 0o755
    modes["upgrade.sh"] = 0o755

    for name in SERVER_FILES:
        source = ROOT / "server" / name
        if not source.is_file() or source.is_symlink():
            raise ValueError(f"Missing server file: {source}")
        files[f"server/{name}"] = source.read_bytes()

    for source in sorted((ROOT / "dist").rglob("*")):
        if source.is_symlink():
            raise ValueError(f"Symlinks are not permitted in the site bundle: {source}")
        if source.is_file():
            relative = source.relative_to(ROOT / "dist").as_posix()
            files[f"site/{relative}"] = source.read_bytes()

    files[".env.example"] = ENV_EXAMPLE.encode("utf-8")
    files["README.md"] = README.encode("utf-8")

    required = {
        ".dockerignore", ".env.example", "compose.yaml", "deploy.sh", "upgrade.sh", "Dockerfile",
        "Dockerfile.api", "nginx.conf", "README.md", "server/library_server.py",
        "server/metadata_cache.py", "server/playlist_store.py", "server/requirements.txt",
        "site/index.html", "site/app.js", "site/style.css", "site/assets/night.wav",
    }
    required.update(f"server/{name}" for name in SERVER_FILES)
    if not required.issubset(files):
        raise ValueError(f"Deployment package is missing files: {sorted(required - files.keys())}")
    if b"playlist_store.py" not in files[".dockerignore"]:
        raise ValueError(".dockerignore does not allow the required playlist_store.py source")
    if ".env" in files or any(name.endswith((".key", ".pem", ".p12", ".pfx")) for name in files):
        raise ValueError("Secret-bearing file found in deployment package inputs")

    sums = "".join(f"{sha256(data)}  {PREFIX}/{name}\n" for name, data in sorted(files.items()))
    files["SHA256SUMS.txt"] = sums.encode("ascii")

    RELEASE.mkdir(parents=True, exist_ok=True)
    with tarfile.open(OUTPUT, "w:gz", format=tarfile.PAX_FORMAT, compresslevel=6) as archive:
        for name, data in sorted(files.items()):
            add_bytes(archive, name, data, modes.get(name, 0o644))

    # Read the archive back and verify exact file scope and every content hash.
    with tarfile.open(OUTPUT, "r:gz") as archive:
        members = archive.getmembers()
        names = {member.name for member in members}
        expected_names = {f"{PREFIX}/{name}" for name in files}
        if len(members) != len(expected_names) or names != expected_names:
            raise ValueError("Archive member list does not match the allowlist")
        for member in members:
            if not member.isfile():
                raise ValueError(f"Non-regular archive member: {member.name}")
            if sha256(archive.extractfile(member).read()) != sha256(files[member.name.removeprefix(f"{PREFIX}/")]):
                raise ValueError(f"Content verification failed: {member.name}")

    package_hash = sha256(OUTPUT.read_bytes())
    sidecar = RELEASE / "nightwave-docker-deploy.sha256"
    sidecar.write_text(f"{package_hash}  {OUTPUT.name}\n", encoding="ascii", newline="\n")
    print(f"package={OUTPUT}")
    print(f"files={len(files)}")
    print(f"bytes={OUTPUT.stat().st_size}")
    print(f"sha256={package_hash}")
    print("integrity=passed")


if __name__ == "__main__":
    main()
