"""Build and validate the Debian offline image update archive."""
from __future__ import annotations

import hashlib
import json
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "release" / "Debian离线升级" / "nightwave-docker-offline-update-v4.1"
RELEASE = ROOT / "release" / "Debian离线升级"
PREFIX = "nightwave-docker-offline-update-v4.1"
OUTPUT = RELEASE / f"{PREFIX}.tar.gz"
FILES = ("README.md", "nightwave-images.tar", "update-offline.sh")
TAGS = {"nightwave-music:offline-focus-v4.1", "nightwave-library:offline-focus-v4.1"}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def verify_images() -> None:
    with tarfile.open(SOURCE / "nightwave-images.tar", "r:*") as archive:
        manifest = json.load(archive.extractfile("manifest.json"))
        tags = {tag for image in manifest for tag in image.get("RepoTags", [])}
        if len(manifest) != 2 or tags != TAGS:
            raise ValueError(f"Unexpected image archive tags: {sorted(tags)}")
        for image in manifest:
            config = json.load(archive.extractfile(image["Config"]))
            if (config.get("os"), config.get("architecture")) != ("linux", "amd64"):
                raise ValueError(f"Expected linux/amd64 image, got {config.get('os')}/{config.get('architecture')}")
            for layer in image["Layers"]:
                if not archive.getmember(layer).isfile():
                    raise ValueError(f"Image layer is not a regular file: {layer}")


def write_checksums() -> None:
    rows = [f"{sha256(SOURCE / name)}  {name}" for name in FILES]
    (SOURCE / "SHA256SUMS.txt").write_text("\n".join(rows) + "\n", encoding="ascii", newline="\n")


def build_archive() -> None:
    RELEASE.mkdir(parents=True, exist_ok=True)
    members = (*FILES, "SHA256SUMS.txt")
    with tarfile.open(OUTPUT, "w:gz", format=tarfile.PAX_FORMAT, compresslevel=6) as archive:
        for name in members:
            source = SOURCE / name
            if not source.is_file() or source.is_symlink():
                raise ValueError(f"Missing or unsafe package file: {source}")
            info = archive.gettarinfo(str(source), f"{PREFIX}/{name}")
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            info.mode = 0o755 if name.endswith(".sh") else 0o644
            info.mtime = 0
            with source.open("rb") as stream:
                archive.addfile(info, stream)

    expected = {f"{PREFIX}/{name}" for name in members}
    with tarfile.open(OUTPUT, "r:gz") as archive:
        records = archive.getmembers()
        if {item.name for item in records} != expected or len(records) != len(expected):
            raise ValueError("Archive members do not match the package allowlist")
        for item in records:
            if not item.isfile() or not item.name.startswith(f"{PREFIX}/"):
                raise ValueError(f"Unexpected archive member: {item.name}")
            relative = item.name.removeprefix(f"{PREFIX}/")
            actual = hashlib.sha256(archive.extractfile(item).read()).hexdigest()
            wanted = sha256(SOURCE / relative)
            if actual != wanted:
                raise ValueError(f"Archive content verification failed: {item.name}")

    (RELEASE / f"{PREFIX}.sha256").write_text(
        f"{sha256(OUTPUT)}  {OUTPUT.name}\n", encoding="ascii", newline="\n"
    )
    print(f"archive={OUTPUT}")
    print(f"image_tar_bytes={(SOURCE / 'nightwave-images.tar').stat().st_size}")
    print(f"package_bytes={OUTPUT.stat().st_size}")
    print(f"sha256={sha256(OUTPUT)}")
    print("images=" + ", ".join(sorted(TAGS)))
    print("integrity=passed")


if __name__ == "__main__":
    verify_images()
    write_checksums()
    build_archive()
