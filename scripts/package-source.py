"""Archive current source selected by Git, excluding local state and release output."""
from pathlib import Path
import hashlib
import json
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PUBLIC_MARKDOWN = {"README.md", "README.en.md", "THIRD_PARTY_NOTICES.md", "docs/部署说明.md"}


def main():
    version = (ROOT / "VERSION").read_text(encoding="ascii").strip()
    prefix = f"nightwave-source-v{version}"
    destination = ROOT / "release" / "source"
    destination.mkdir(parents=True, exist_ok=True)
    selected = subprocess.check_output(
        ["git", "-c", f"safe.directory={ROOT.as_posix()}", "ls-files", "-z",
         "--cached", "--others", "--exclude-standard"], cwd=ROOT
    ).decode("utf-8").split("\0")
    blocked = {".git", ".qa", ".openai", "node_modules", ".test-deps", "release", "__pycache__", "private", ".venv", "venv"}
    manifest = {}
    output = destination / f"{prefix}.zip"
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name in sorted(set(filter(None, selected))):
            path = ROOT / name
            if path.suffix.lower() == ".md" and name not in PUBLIC_MARKDOWN:
                continue
            if (blocked.intersection(Path(name).parts) or not path.is_file()
                    or path.name in {"login.txt", "curl.conf", "htpasswd"}
                    or path.is_symlink() or path.suffix.lower() in {".log", ".key", ".pem", ".crt", ".p12", ".pfx", ".db", ".sqlite3"}
                    or path.name.startswith(".env") and path.name != ".env.example"
                    or any(part.startswith("local-preview-") for part in Path(name).parts)):
                continue
            data = path.read_bytes()
            if path.suffix == ".sh":
                data = data.replace(b"\r\n", b"\n")
            manifest[name] = hashlib.sha256(data).hexdigest()
            archive.writestr(f"{prefix}/{name}", data)
        archive.writestr(f"{prefix}/SOURCE-SHA256.json", json.dumps(manifest, indent=2, ensure_ascii=False))
    with zipfile.ZipFile(output) as archive:
        for name, digest in manifest.items():
            assert hashlib.sha256(archive.read(f"{prefix}/{name}")).hexdigest() == digest
        assert archive.testzip() is None
    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    output.with_suffix(".zip.sha256").write_text(f"{digest}  {output.name}\n", encoding="ascii")
    print(json.dumps({"archive":str(output), "files":len(manifest), "sha256":digest}, ensure_ascii=False))


if __name__ == "__main__":
    main()
