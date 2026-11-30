"""Build a frontend-only Docker-save update using verified local layers."""
from __future__ import annotations
import hashlib
import importlib.util
import io
import json
import os
import shutil
import tarfile
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSION = os.environ.get("NIGHTWAVE_RELEASE_VERSION", "4.2")
if VERSION not in ("4.2", "4.3", "4.4", "4.5", "4.6", "4.7", "4.8", "4.9", "5.0"):
    raise ValueError("Unsupported release version")
PREFIX = f"nightwave-web-v{VERSION}-amd64"
RELEASE = ROOT / "release/网页离线升级"
STAGE = RELEASE / PREFIX
FILES = ("nightwave-web-image.tar", "README.md", "update-web.sh", "update-local-preview.ps1")

def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()

def main():
    STAGE.mkdir(parents=True, exist_ok=True)
    spec = importlib.util.spec_from_file_location("assembler", ROOT / "scripts/assemble-debian-offline-images.py")
    assembler = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(assembler)
    assembler.BASE = ROOT / "release/Debian离线升级/nightwave-docker-offline-update-v4.1/nightwave-images.tar"
    assembler.BASE_WEB_TAG = "nightwave-music:offline-focus-v4.1"
    assembler.BASE_TAGS = {assembler.BASE_WEB_TAG, "nightwave-library:offline-focus-v4.1"}
    qa=(ROOT / ".qa").resolve()
    qa.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="nightwave-v42-", dir=qa) as temp:
        assert Path(temp).resolve().parent == qa
        site = Path(temp) / "site"
        shutil.copytree(ROOT / "dist", site)
        sources = {p.relative_to(site).as_posix(): sha(p) for p in sorted(site.rglob("*")) if p.is_file()}
        (site / "nightwave-build.json").write_text(json.dumps({"version":f"{VERSION}-render", "files":sources}, separators=(",", ":")), encoding="utf-8")
        assembler.SITE = site
        assembler.OUT = STAGE / FILES[0]
        assembler.TARGET_TAG = f"offline-render-v{VERSION}"
        assembler.WEB_ONLY = True
        assembler.EXTRA_FILES = {"etc/nginx/conf.d/default.conf": ROOT / "deploy/nginx.conf"}
        assembler.main()
    for name in FILES[1:]:
        source = ROOT / "scripts/update-local-preview.ps1" if name == "update-local-preview.ps1" else ROOT / "deploy-web-update" / name
        content=source.read_bytes().replace(b"\r\n", b"\n")
        if VERSION != "4.2": content=content.replace(b"4.2", VERSION.encode("ascii"))
        (STAGE / name).write_bytes(content)
    (STAGE / "SHA256SUMS.txt").write_text("".join(f"{sha(STAGE/name)}  {name}\n" for name in FILES), encoding="ascii", newline="\n")
    with tarfile.open(STAGE / FILES[0], "r:") as archive:
        manifest=json.load(archive.extractfile("manifest.json"))
        assert len(manifest)==1 and manifest[0]["RepoTags"]==[f"nightwave-music:offline-render-v{VERSION}"]
        record=manifest[0]
        config=json.load(archive.extractfile(record["Config"]))
        assert (config["os"],config["architecture"])==("linux","amd64")
        for layer,digest in zip(record["Layers"],config["rootfs"]["diff_ids"],strict=True):
            assert "sha256:"+hashlib.sha256(archive.extractfile(layer).read()).hexdigest()==digest
        with tarfile.open(fileobj=io.BytesIO(archive.extractfile(record["Layers"][-1]).read())) as layer:
            for name,digest in sources.items():
                assert hashlib.sha256(layer.extractfile("usr/share/nginx/html/"+name).read()).hexdigest()==digest
            nginx_conf = layer.extractfile("etc/nginx/conf.d/default.conf").read()
            assert nginx_conf == (ROOT / "deploy/nginx.conf").read_bytes()
    output=RELEASE/f"{PREFIX}.tar.gz"
    with tarfile.open(output,"w:gz",compresslevel=6) as archive:
        for name in (*FILES,"SHA256SUMS.txt"):
            file=STAGE/name
            info=archive.gettarinfo(str(file),f"{PREFIX}/{name}")
            info.uid=info.gid=info.mtime=0
            info.uname=info.gname=""
            info.mode=0o755 if name.endswith(".sh") else 0o644
            with file.open("rb") as stream: archive.addfile(info,stream)
    with tarfile.open(output,"r:gz") as archive:
        members=archive.getmembers()
        assert len(members)==len(FILES)+1 and {m.name for m in members}=={f"{PREFIX}/{n}" for n in (*FILES,"SHA256SUMS.txt")}
        for m in members:
            assert m.isfile() and hashlib.sha256(archive.extractfile(m).read()).hexdigest()==sha(STAGE/Path(m.name).name)
    (RELEASE/f"{PREFIX}.sha256").write_text(f"{sha(output)}  {output.name}\n",encoding="ascii",newline="\n")
    print(f"archive={output}\nbytes={output.stat().st_size}\nsha256={sha(output)}\nverified_site_files={len(sources)}\nvalidation=static_only; no_docker_engine")

if __name__ == "__main__": main()
