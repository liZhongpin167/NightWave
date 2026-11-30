"""Package the complete web/API update; Debian builds from its existing images.

Remote protocol dependencies are installed from bundled wheels on Debian.
No daemon, credentials or user music files are included in this source bundle.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import shutil
import tarfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = (ROOT / "VERSION").read_text(encoding="ascii").strip()
PREFIX = f"nightwave-full-v{VERSION}-amd64"
RELEASE = ROOT / "release" / "完整升级"
STAGE = RELEASE / PREFIX


def sha(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main() -> None:
    RELEASE.mkdir(parents=True, exist_ok=True)
    # Recreate only our exact stage directory after checking its resolved parent.
    if STAGE.exists():
        if STAGE.resolve().parent != RELEASE.resolve() or STAGE.is_symlink():
            raise ValueError("Unsafe package staging directory")
        shutil.rmtree(STAGE)
    STAGE.mkdir()
    shutil.copytree(ROOT / "dist", STAGE / "site")
    sources = {p.relative_to(STAGE / "site").as_posix(): sha(p)
               for p in sorted((STAGE / "site").rglob("*")) if p.is_file()}
    (STAGE / "site" / "nightwave-build.json").write_text(
        json.dumps({"version": f"{VERSION}-render", "files": sources}, separators=(",", ":")),
        encoding="utf-8", newline="\n")
    shutil.copyfile(ROOT / "deploy" / "nginx.conf", STAGE / "nginx.conf")
    for name in ("Dockerfile.web", "Dockerfile.library", "update-full.sh", "README.md"):
        content = (ROOT / "deploy-full-update" / name).read_bytes().replace(b"\r\n", b"\n")
        (STAGE / name).write_bytes(content)
    (STAGE / "server").mkdir()
    required = {"library_server.py", "metadata_cache.py", "playlist_store.py", "remote_protocols.py", "remote_sources.py", "remote_streaming.py", "profile_store.py", "requirements-remote.txt"}
    for source in sorted((ROOT / "server").iterdir()):
        if source.is_file() and ((source.suffix == ".py" and not source.name.startswith("test_")) or source.name.startswith("requirements")):
            shutil.copyfile(source, STAGE / "server" / source.name)
    missing = required - {p.name for p in (STAGE / "server").iterdir()}
    if missing:
        raise ValueError(f"Missing full-update source files: {sorted(missing)}")
    wheel_root = ROOT / ".qa" / "remote-linux-wheels"
    wheels = sorted(wheel_root.glob("*.whl"))
    if not wheels or not any(p.name.startswith("paramiko-") for p in wheels) or not any(p.name.startswith("smbprotocol-") for p in wheels):
        raise ValueError("Complete Linux musllinux CPython 3.13 remote dependency wheels are required")
    (STAGE / "wheels").mkdir()
    for wheel in wheels:
        if wheel.is_symlink():
            raise ValueError("Wheel symlinks are not supported")
        shutil.copyfile(wheel, STAGE / "wheels" / wheel.name)
    shipped = sorted(p for p in STAGE.rglob("*") if p.is_file())
    (STAGE / "SHA256SUMS.txt").write_text(
        "".join(f"{sha(p)}  {p.relative_to(STAGE).as_posix()}\n" for p in shipped), encoding="ascii", newline="\n")
    output = RELEASE / f"{PREFIX}.tar.gz"
    with tarfile.open(output, "w:gz", compresslevel=6) as archive:
        for file in sorted(p for p in STAGE.rglob("*") if p.is_file()):
            if file.is_symlink():
                raise ValueError("Package symlinks are not supported")
            info = archive.gettarinfo(str(file), f"{PREFIX}/{file.relative_to(STAGE).as_posix()}")
            info.uid = info.gid = info.mtime = 0
            info.uname = info.gname = ""
            info.mode = 0o755 if file.suffix == ".sh" else 0o644
            with file.open("rb") as stream:
                archive.addfile(info, stream)
    with tarfile.open(output, "r:gz") as archive:
        members = archive.getmembers()
        assert all(m.isfile() and m.name.startswith(PREFIX + "/") for m in members)
        assert len(members) == len(shipped) + 1
        for member in members:
            relative = Path(member.name).relative_to(PREFIX)
            assert hashlib.sha256(archive.extractfile(member).read()).hexdigest() == sha(STAGE / relative)
    (RELEASE / f"{PREFIX}.sha256").write_text(f"{sha(output)}  {output.name}\n", encoding="ascii", newline="\n")
    print(f"archive={output}\nbytes={output.stat().st_size}\nsha256={sha(output)}\nvalidation=archive_hashes; runtime_not_tested")


if __name__ == "__main__":
    main()
