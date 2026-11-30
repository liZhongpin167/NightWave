"""Prepare a task-scoped, loopback-only Nginx proxy for integration checks."""
from pathlib import Path
import json
import shutil

root = Path(__file__).resolve().parents[1]
prefix = root / ".qa/music-library-qa"
nginx_source = root / ".qa/nginx/nginx-1.30.5"
for folder in (prefix / "logs", prefix / "conf", prefix / "site", prefix / "temp"):
    folder.mkdir(parents=True, exist_ok=True)
shutil.copy2(nginx_source / "nginx.exe", prefix / "nginx.exe")
shutil.copy2(nginx_source / "conf/mime.types", prefix / "conf/mime.types")
shutil.copytree(root / "dist", prefix / "site", dirs_exist_ok=True)
server = (root / "deploy/nginx.conf").read_text(encoding="utf-8")
server = server.replace("listen 80;", "listen 127.0.0.1:52832;")
server = server.replace("root /usr/share/nginx/html;", f"root {prefix.as_posix()}/site;")
server = server.replace("http://library:8080", "http://127.0.0.1:52833")
config = "worker_processes 1;\npid logs/nginx.pid;\nerror_log logs/error.log;\nevents { worker_connections 256; }\nhttp {\n" + f"include {prefix.as_posix()}/conf/mime.types;\n" + "default_type application/octet-stream;\n" + server + "\n}\n"
(prefix / "conf/nginx.conf").write_text(config, encoding="utf-8")
print(json.dumps({"prefix": prefix.as_posix(), "url": "http://127.0.0.1:52832/"}))
