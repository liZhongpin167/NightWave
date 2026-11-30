"""Prepare isolated build contexts with a local, pinned dependency wheel."""
from pathlib import Path
import shutil

root = Path(__file__).resolve().parents[1]
context = root / ".qa/offline-build"
context.mkdir(parents=True, exist_ok=True)
shutil.copytree(root / "dist", context / "site", dirs_exist_ok=True)
(context / "server").mkdir(exist_ok=True)
for name in ("library_server.py", "metadata_cache.py", "playlist_store.py", "requirements.txt", "test_library_server.py"):
    shutil.copy2(root / "server" / name, context / "server" / name)
shutil.copy2(root / "deploy/nginx.conf", context / "nginx.conf")
web = (root / "deploy/Dockerfile").read_text(encoding="utf-8")
web = web.replace("FROM nginx:1.30.5-alpine3.24", "ARG NIGHTWAVE_NGINX_BASE=registry-1.docker.io/library/nginx:1.30.5-alpine3.24\nFROM ${NIGHTWAVE_NGINX_BASE}")
(context / "Dockerfile").write_text(web, encoding="utf-8")
api = (root / "deploy/Dockerfile.api").read_text(encoding="utf-8")
api = api.replace("FROM python:3.13.16-alpine3.24", "ARG NIGHTWAVE_PYTHON_BASE=registry-1.docker.io/library/python:3.13.16-alpine3.24\nFROM ${NIGHTWAVE_PYTHON_BASE}")
api = api.replace("RUN pip install --no-cache-dir --disable-pip-version-check -r /app/requirements.txt", "COPY vendor/ /wheels/\nRUN pip install --no-cache-dir --disable-pip-version-check --no-index --find-links=/wheels -r /app/requirements.txt")
(context / "Dockerfile.api").write_text(api, encoding="utf-8")
(context / ".dockerignore").write_text("**\n!Dockerfile\n!Dockerfile.api\n!nginx.conf\n!site/\n!site/**\n!server/\n!server/library_server.py\n!server/metadata_cache.py\n!server/playlist_store.py\n!server/requirements.txt\n!vendor/\n!vendor/*.whl\n", encoding="utf-8", newline="\n")
assert (context / "vendor/mutagen-1.48.1-py3-none-any.whl").is_file()
print("Offline build contexts prepared; dependency installation uses --no-index.")
