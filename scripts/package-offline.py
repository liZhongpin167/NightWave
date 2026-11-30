"""Package only two saved application images and their NAS deployment files."""
from pathlib import Path
import hashlib
import json
import tarfile

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "deploy-offline"
FILES = ("compose.yaml", ".env", "update-offline.sh", "README.md", "nightwave-images.tar")
TAGS = {"nightwave-music:offline-20261003-v2", "nightwave-library:offline-20261003-v2"}


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            value.update(block)
    return value.hexdigest()


def main():
    with tarfile.open(SOURCE / "nightwave-images.tar") as images:
        manifest = json.load(images.extractfile("manifest.json"))
        assert len(manifest) == 2
        assert {tag for record in manifest for tag in record["RepoTags"]} == TAGS
        for record in manifest:
            config = json.load(images.extractfile(record["Config"]))
            assert config["os"] == "linux" and config["architecture"] == "amd64"
            assert all(images.getmember(layer).isfile() for layer in record["Layers"])
    sums = "".join(f"{digest(SOURCE / name)}  {name}\n" for name in FILES)
    (SOURCE / "SHA256SUMS.txt").write_text(sums, encoding="utf-8", newline="\n")
    manifest_bytes = (SOURCE / "SHA256SUMS.txt").read_bytes()
    assert b"\r" not in manifest_bytes and manifest_bytes.count(b"\n") == len(FILES)
    release = ROOT / "release" / "当前版本" / "飞牛NAS升级"
    release.mkdir(parents=True, exist_ok=True)
    output = release / "nightwave-offline-v2.tar.gz"
    with tarfile.open(output, "w:gz", format=tarfile.PAX_FORMAT, compresslevel=6) as archive:
        for name in (*FILES, "SHA256SUMS.txt"):
            source = SOURCE / name
            info = archive.gettarinfo(str(source), f"nightwave-offline/{name}")
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            info.mode = 0o755 if name.endswith(".sh") else 0o644
            info.mtime = 0
            with source.open("rb") as content:
                archive.addfile(info, content)
    with tarfile.open(output) as archive:
        assert len(archive.getmembers()) == 6
        for member in archive.getmembers():
            assert member.isfile() and member.name.startswith("nightwave-offline/")
            name = member.name.removeprefix("nightwave-offline/")
            actual = hashlib.sha256()
            content = archive.extractfile(member)
            for block in iter(lambda: content.read(1024 * 1024), b""):
                actual.update(block)
            assert actual.hexdigest() == digest(SOURCE / name)
    checksum = digest(output)
    (release / "nightwave-offline-v2.sha256").write_text(f"{checksum}  {output.name}\n", encoding="utf-8", newline="\n")
    print(json.dumps({"files": 6, "images": sorted(TAGS), "image_tar_bytes": (SOURCE / "nightwave-images.tar").stat().st_size,
                      "package_bytes": output.stat().st_size, "sha256": checksum, "integrity": "passed"}))


if __name__ == "__main__":
    main()
