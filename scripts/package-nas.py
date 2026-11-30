"""Package the current amd64 offline images for a separate NAS installation."""
from __future__ import annotations

import hashlib
import shutil
import tarfile
from pathlib import Path

from importlib.util import module_from_spec, spec_from_file_location

ROOT = Path(__file__).resolve().parents[1]
PREFIX = "nightwave-nas-v4.1-amd64"
RELEASE = ROOT / "release/NAS离线部署"
STAGE = RELEASE / PREFIX
IMAGE = ROOT / "release/Debian离线升级/nightwave-docker-offline-update-v4.1/nightwave-images.tar"
VERSION = "offline-focus-v4.1"


def digest(path: Path) -> str:
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def main() -> None:
    spec = spec_from_file_location("portable", ROOT / "scripts/package-portable.py")
    portable = module_from_spec(spec)
    spec.loader.exec_module(portable)
    portable.check_images(IMAGE, "amd64", VERSION)
    STAGE.mkdir(parents=True, exist_ok=True)
    for name in ("compose.yaml", ".env.example", "deploy.sh"):
        content = (ROOT / "deploy-portable" / name).read_text(encoding="utf-8")
        content = content.replace("nightwave-portable", "nightwave-nas-v41")
        content = content.replace("offline-20261003-v2", VERSION)
        content = content.replace("18990", "19090")
        content = content.replace("NIGHTWAVE_BIND_IP:-127.0.0.1", "NIGHTWAVE_BIND_IP:-0.0.0.0")
        content = content.replace("NIGHTWAVE_BIND_IP=127.0.0.1", "NIGHTWAVE_BIND_IP=0.0.0.0")
        if name == ".env.example":
            content = content.replace("MUSIC_LIBRARY_PATH=\n", "MUSIC_LIBRARY_PATH=/vol1/1000/数据/音乐\n")
        if name == "deploy.sh":
            content = content.replace("bind_ip=127.0.0.1", "bind_ip=0.0.0.0")
            content = content.replace("[--bind-ip 127.0.0.1]", "[--bind-ip 0.0.0.0]")
            content = content.replace("deploy.ps1", "install-nas.sh")
        (STAGE / name).write_text(content, encoding="utf-8", newline="\n")
    for name in ("install-nas.sh", "README.md"):
        (STAGE / name).write_text((ROOT / "deploy-nas" / name).read_text(encoding="utf-8"), encoding="utf-8", newline="\n")
    (STAGE / "package.env").write_text(f"IMAGE_VERSION={VERSION}\nIMAGE_OS=linux\nIMAGE_ARCH=amd64\n", encoding="ascii", newline="\n")
    shutil.copyfile(IMAGE, STAGE / "nightwave-images.tar")
    files = ("compose.yaml", ".env.example", "deploy.sh", "install-nas.sh", "README.md", "package.env", "nightwave-images.tar")
    (STAGE / "SHA256SUMS.txt").write_text("".join(f"{digest(STAGE / name)}  {name}\n" for name in files), encoding="ascii", newline="\n")
    output = RELEASE / f"{PREFIX}.tar.gz"
    with tarfile.open(output, "w:gz", format=tarfile.PAX_FORMAT, compresslevel=6) as archive:
        for name in (*files, "SHA256SUMS.txt"):
            source = STAGE / name
            info = archive.gettarinfo(str(source), f"{PREFIX}/{name}")
            info.uid = info.gid = info.mtime = 0
            info.uname = info.gname = ""
            info.mode = 0o755 if name.endswith(".sh") else 0o644
            with source.open("rb") as stream:
                archive.addfile(info, stream)
    with tarfile.open(output, "r:gz") as archive:
        expected = {f"{PREFIX}/{name}" for name in (*files, "SHA256SUMS.txt")}
        members = archive.getmembers()
        if len(members) != len(expected) or {item.name for item in members} != expected:
            raise ValueError("Archive members mismatch")
        for item in members:
            if not item.isfile() or hashlib.sha256(archive.extractfile(item).read()).hexdigest() != digest(STAGE / item.name.removeprefix(f"{PREFIX}/")):
                raise ValueError(f"Archive validation failed: {item.name}")
    (RELEASE / f"{PREFIX}.sha256").write_text(f"{digest(output)}  {output.name}\n", encoding="ascii", newline="\n")
    print(f"archive={output}")
    print(f"bytes={output.stat().st_size}")
    print(f"sha256={digest(output)}")
    print("integrity=passed; platform=linux/amd64; project=nightwave-nas-v41; bind=0.0.0.0:19090")


if __name__ == "__main__":
    main()
