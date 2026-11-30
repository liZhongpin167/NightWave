"""Package prebuilt Linux images for amd64/arm64 without building or pulling."""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import tarfile

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "deploy-portable"
IMAGE_ROOT = ROOT / ".qa" / "portable-images"
SMALL_FILES = ("compose.yaml", ".env.example", "deploy.sh", "deploy.ps1", "README.md", "package.env")
IMAGE_NAME = "nightwave-images.tar"
MANIFEST_NAME = "SHA256SUMS.txt"


def digest_file(path: Path) -> str:
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def safe_member(archive: tarfile.TarFile, name: str) -> tarfile.TarInfo:
    path = PurePosixPath(name)
    if path.is_absolute() or ".." in path.parts or "\\" in name:
        raise ValueError(f"Unsafe image member: {name}")
    member = archive.getmember(name)
    if not member.isfile():
        raise ValueError(f"Image reference must be a regular file: {name}")
    return member


def check_images(path: Path, arch: str, version: str) -> dict:
    if not path.is_file() or path.is_symlink():
        raise ValueError(f"Missing regular saved-image archive: {path}")
    expected_tags = {f"nightwave-music:{version}", f"nightwave-library:{version}"}
    with tarfile.open(path, "r:") as archive:
        names = [member.name for member in archive.getmembers()]
        if len(names) != len(set(names)):
            raise ValueError("Duplicate image archive member")
        manifest_member = safe_member(archive, "manifest.json")
        if manifest_member.size > 1024 * 1024:
            raise ValueError("Image manifest is unexpectedly large")
        manifest = json.load(archive.extractfile(manifest_member))
        if not isinstance(manifest, list) or len(manifest) != 2:
            raise ValueError("Exactly two application images are required")
        tags = [tag for record in manifest for tag in record.get("RepoTags", [])]
        if len(tags) != 2 or set(tags) != expected_tags:
            raise ValueError(f"Unexpected image tags: {tags}")
        for record in manifest:
            config_member = safe_member(archive, record["Config"])
            if config_member.size > 1024 * 1024:
                raise ValueError("Image config is unexpectedly large")
            config = json.load(archive.extractfile(config_member))
            if config.get("os") != "linux" or config.get("architecture") != arch:
                raise ValueError(f"Image platform does not match linux/{arch}")
            for layer in record["Layers"]:
                safe_member(archive, layer)
    return {"architecture": arch, "image_version": version, "tags": sorted(expected_tags),
            "image_bytes": path.stat().st_size, "image_sha256": digest_file(path)}


def package_text(arch: str, version: str) -> dict[str, bytes]:
    files = {}
    for name in SMALL_FILES:
        source = SOURCE / name
        if not source.is_file() or source.is_symlink():
            raise ValueError(f"Missing regular deployment file: {source}")
        text = source.read_text(encoding="utf-8-sig").replace("\r\n", "\n")
        if "\r" in text or "\x00" in text:
            raise ValueError(f"Unexpected control character in {name}")
        if name == "package.env":
            text = f"IMAGE_VERSION={version}\nIMAGE_OS=linux\nIMAGE_ARCH={arch}\n"
        elif name == ".env.example":
            text, count = re.subn(r"^IMAGE_VERSION=.*$", f"IMAGE_VERSION={version}", text, flags=re.MULTILINE)
            if count != 1:
                raise ValueError("Template must contain exactly one IMAGE_VERSION")
        encoding = "utf-8-sig" if name == "deploy.ps1" else "utf-8"
        files[name] = text.encode(encoding)
    return files


def add_regular(archive: tarfile.TarFile, name: str, size: int, stream) -> None:
    info = tarfile.TarInfo(f"nightwave-portable/{name}")
    info.size = size
    info.mode = 0o755 if name.endswith(".sh") else 0o644
    info.uid = info.gid = 0
    info.uname = info.gname = ""
    info.mtime = 0
    archive.addfile(info, stream)


def write_package(arch: str, version: str, image: Path, image_info: dict) -> dict:
    files = package_text(arch, version)
    checksums = {name: hashlib.sha256(content).hexdigest() for name, content in files.items()}
    checksums[IMAGE_NAME] = image_info["image_sha256"]
    manifest = "".join(f"{value}  {name}\n" for name, value in checksums.items()).encode("ascii")
    if b"\r" in manifest or manifest.count(b"\n") != 7:
        raise ValueError("Manifest must contain seven LF-only lines")
    files[MANIFEST_NAME] = manifest
    device_folder = {"amd64": "电脑和x86设备", "arm64": "ARM64设备"}[arch]
    output_dir = ROOT / "release" / "当前版本" / device_folder
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / f"nightwave-portable-{arch}.tar.gz"
    with output.open("wb") as raw:
        with gzip.GzipFile(filename="", fileobj=raw, mode="wb", compresslevel=6, mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode="w", format=tarfile.PAX_FORMAT) as archive:
                for name, content in files.items():
                    add_regular(archive, name, len(content), io.BytesIO(content))
                with image.open("rb") as stream:
                    add_regular(archive, IMAGE_NAME, image.stat().st_size, stream)
    expected = {**checksums, MANIFEST_NAME: hashlib.sha256(manifest).hexdigest()}
    with tarfile.open(output, "r:gz") as archive:
        members = archive.getmembers()
        expected_names = {f"nightwave-portable/{name}" for name in expected}
        if len(members) != 8 or {member.name for member in members} != expected_names:
            raise ValueError("Package file scope does not match allowlist")
        for member in members:
            if not member.isfile():
                raise ValueError("Package contains a non-regular file")
            name = PurePosixPath(member.name).name
            result = hashlib.sha256()
            with archive.extractfile(member) as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b""):
                    result.update(block)
            if result.hexdigest() != expected[name]:
                raise ValueError(f"Package content changed during packing: {name}")
    checksum = digest_file(output)
    (output_dir / f"nightwave-portable-{arch}.sha256").write_text(
        f"{checksum}  {output.name}\n", encoding="ascii", newline="\n")
    return {**image_info, "package": str(output), "package_bytes": output.stat().st_size,
            "package_sha256": checksum, "files": 8, "integrity": "passed"}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--architecture", choices=("all", "amd64", "arm64"), default="all")
    parser.add_argument("--image-version", default="offline-20261003-v2")
    parser.add_argument("--check-only", action="store_true", help="Validate images and templates without writing packages")
    arguments = parser.parse_args()
    version = arguments.image_version
    if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}", version):
        parser.error("Invalid image version")
    architectures = ("amd64", "arm64") if arguments.architecture == "all" else (arguments.architecture,)
    # Validate every requested architecture before generating any release file.
    validated = []
    for arch in architectures:
        path = IMAGE_ROOT / arch / IMAGE_NAME
        info = check_images(path, arch, version)
        package_text(arch, version)
        validated.append((arch, path, info))
    results = [info if arguments.check_only else write_package(arch, version, path, info)
               for arch, path, info in validated]
    print(json.dumps({"check_only": arguments.check_only, "results": results}, ensure_ascii=False))


if __name__ == "__main__":
    main()
