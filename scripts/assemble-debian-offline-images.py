"""Append current static site to a Docker-save archive without a daemon.

The archive retains the original Linux runtime and library image. Every source
layer must be an uncompressed tar whose digest matches the image's diff_id.
Output uses the Docker manifest.json archive layout (not an OCI index).
"""
from __future__ import annotations

import copy
import hashlib
import io
import json
import tarfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / "release/Debian离线升级/nightwave-docker-offline-update-v3/nightwave-images.tar"
OUT = ROOT / "release/Debian离线升级/nightwave-docker-offline-update-v4.1/nightwave-images.tar"
SITE = ROOT / "dist"
BASE_TAGS = {"nightwave-music:offline-playlists-v3", "nightwave-library:offline-playlists-v3"}
BASE_WEB_TAG = "nightwave-music:offline-playlists-v3"
TARGET_TAG = "offline-focus-v4.1"
WEB_ONLY = False
EXTRA_FILES: dict[str, Path] = {}


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def encode(value: object) -> bytes:
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def add_bytes(archive: tarfile.TarFile, name: str, data: bytes) -> None:
    info = tarfile.TarInfo(name)
    info.size, info.mode, info.mtime = len(data), 0o644, 0
    archive.addfile(info, io.BytesIO(data))


def site_layer() -> bytes:
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w", format=tarfile.PAX_FORMAT) as archive:
        for path in sorted(SITE.rglob("*")):
            if path.is_symlink():
                raise ValueError(f"Site symlink not allowed: {path}")
            name = "usr/share/nginx/html/" + path.relative_to(SITE).as_posix()
            info = tarfile.TarInfo(name)
            info.mode, info.mtime = (0o755 if path.is_dir() else 0o644), 0
            if path.is_dir():
                info.type = tarfile.DIRTYPE
                archive.addfile(info)
            else:
                data = path.read_bytes()
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
        for target, source in sorted(EXTRA_FILES.items()):
            if target.startswith("/") or ".." in Path(target).parts or not source.is_file():
                raise ValueError(f"Invalid extra web image file: {target}")
            data = source.read_bytes()
            info = tarfile.TarInfo(target)
            info.mode, info.mtime, info.size = 0o644, 0, len(data)
            archive.addfile(info, io.BytesIO(data))
    return stream.getvalue()


def main() -> None:
    layer = site_layer()
    layer_id = digest(layer)
    layer_path = f"blobs/sha256/{layer_id}"
    timestamp = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    records: list[dict] = []
    extra: dict[str, bytes] = {layer_path: layer}
    with tarfile.open(BASE, "r:") as source:
        manifest = json.load(source.extractfile("manifest.json"))
        tags = {tag for record in manifest for tag in record.get("RepoTags", [])}
        if len(manifest) != 2 or tags != BASE_TAGS:
            raise ValueError("Unexpected base images")
        required: set[str] = set()
        verified: set[str] = set()
        for record in manifest:
            if WEB_ONLY and record["RepoTags"] != [BASE_WEB_TAG]:
                continue
            config_data = source.extractfile(record["Config"]).read()
            config = json.loads(config_data)
            if (config["os"], config["architecture"]) != ("linux", "amd64"):
                raise ValueError("Base platform must be linux/amd64")
            if digest(config_data) != Path(record["Config"]).name:
                raise ValueError("Invalid config digest")
            diffs = config["rootfs"]["diff_ids"]
            if len(diffs) != len(record["Layers"]):
                raise ValueError("Layer count differs from diff_ids")
            for path, diff in zip(record["Layers"], diffs):
                if path not in verified:
                    data = source.extractfile(path).read()
                    if "sha256:" + digest(data) != diff:
                        raise ValueError(f"Invalid layer digest: {path}")
                    with tarfile.open(fileobj=io.BytesIO(data), mode="r:"):
                        pass
                    verified.add(path)
                required.add(path)
            new_record = {key: copy.deepcopy(record[key]) for key in ("Config", "RepoTags", "Layers")}
            if record["RepoTags"] == [BASE_WEB_TAG]:
                config["created"] = timestamp
                config["rootfs"]["diff_ids"].append("sha256:" + layer_id)
                config.setdefault("history", []).append({"created": timestamp, "created_by": "COPY current NightWave site /usr/share/nginx/html/"})
                config_data = encode(config)
                config_path = f"blobs/sha256/{digest(config_data)}"
                extra[config_path] = config_data
                new_record["Config"] = config_path
                new_record["Layers"].append(layer_path)
                new_record["RepoTags"] = [f"nightwave-music:{TARGET_TAG}"]
            else:
                required.add(record["Config"])
                new_record["RepoTags"] = [f"nightwave-library:{TARGET_TAG}"]
            records.append(new_record)
        OUT.parent.mkdir(parents=True, exist_ok=True)
        with tarfile.open(OUT, "w", format=tarfile.PAX_FORMAT) as output:
            for name in sorted(required):
                add_bytes(output, name, source.extractfile(name).read())
            for name, data in extra.items():
                add_bytes(output, name, data)
            add_bytes(output, "manifest.json", encode(records))
    with tarfile.open(OUT, "r:") as archive:
        saved = json.load(archive.extractfile("manifest.json"))
        web = next(record for record in saved if record["RepoTags"] == [f"nightwave-music:{TARGET_TAG}"])
        config = json.load(archive.extractfile(web["Config"]))
        if config["rootfs"]["diff_ids"][-1] != "sha256:" + layer_id:
            raise ValueError("New layer missing from rootfs")
        with tarfile.open(fileobj=archive.extractfile(web["Layers"][-1]), mode="r:") as added:
            files = {item.name: item for item in added.getmembers() if item.isfile()}
            expected = {"usr/share/nginx/html/" + p.relative_to(SITE).as_posix(): p for p in SITE.rglob("*") if p.is_file()}
            expected.update(EXTRA_FILES)
            if files.keys() != expected.keys():
                raise ValueError("Web layer contents differ from the site and configured image files")
            for name, path in expected.items():
                if added.extractfile(files[name]).read() != path.read_bytes():
                    raise ValueError(f"Web image content differs: {name}")
    print(f"image_archive={OUT}")
    print(f"verified_base_layers={len(verified)}")
    print(f"verified_site_files={len(expected)}")
    print(f"new_web_layer_sha256={layer_id}")
    print("runtime_test=not_performed_no_docker_engine")


if __name__ == "__main__":
    main()
