"""Exercise the updater's success/refusal/rollback paths with a fake Docker CLI."""
from pathlib import Path
import hashlib
import os
import shutil
import subprocess
import tempfile

ROOT=Path(__file__).resolve().parents[1]
BASH=Path(os.environ.get("NIGHTWAVE_TEST_BASH", shutil.which("bash") or "bash"))

def posix(path):
    text=str(path.resolve()).replace("\\", "/")
    return "/"+text[0].lower()+text[2:] if len(text)>1 and text[1]==":" else text

MOCK=r'''#!/bin/sh
set -eu
printf '%s\n' "$*" >> "$MOCK_LOG"
case "$1" in
info) exit 0;;
load) exit 0;;
port) if [ "$MOCK_FAULT" = port ]; then echo 127.0.0.1:19090; else echo 0.0.0.0:18990; fi; exit 0;;
ps) printf 'aaa\nbbb\n'; exit 0;;
inspect)
    format=$3; target=$4
    case "$format" in
    '{{.State.Running}}') echo true;;
    '{{index .Config.Labels "com.docker.compose.service"}}') echo web;;
    '{{index .Config.Labels "com.docker.compose.project"}}') echo "$MOCK_PROJECT";;
    '{{index .Config.Labels "com.docker.compose.project.working_dir"}}') echo "$MOCK_DIR";;
    '{{index .Config.Labels "com.docker.compose.project.config_files"}}') echo "$MOCK_DIR/compose.yaml";;
    '{{.Config.Image}}') if [ "$target" = bbb ]; then echo nightwave-library:test; else echo "$MOCK_IMAGE"; fi;;
    '{{.Image}}') echo sha256:previous;;
    '{{.Id}}') echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa;;
    '{{range .Mounts}}{{println .Destination}}{{end}}') printf '/var/cache/nginx\n/var/run\n';;
    *) exit 70;;
    esac; exit 0;;
image)
    case "$2" in inspect) echo linux/amd64;; tag) :;; *) exit 70;; esac; exit 0;;
compose)
    shift
    while [ "$#" -gt 0 ]; do
        case "$1" in --project-directory|--env-file|-p|-f) shift 2;; *) break;; esac
    done
    case "$*" in
    'config --quiet') exit 0;;
    'config --images') printf '%s\nnightwave-library:test\n' "$MOCK_IMAGE"; exit 0;;
    'ps -q web') echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; exit 0;;
    'ps web') echo 'web running'; exit 0;;
    'up -d --no-deps --no-build --pull never web')
        count=0; [ ! -f "$MOCK_COUNT" ] || count=$(cat "$MOCK_COUNT")
        count=$((count+1)); echo "$count" > "$MOCK_COUNT"
        if [ "$MOCK_FAULT" = up ] && [ "$count" = 1 ]; then exit 41; fi; exit 0;;
    'exec -T web nginx -t') exit 0;;
    'exec -T web wget -q -O - http://127.0.0.1/nightwave-build.json') echo '{"version":"4.2-render"}'; exit 0;;
    'exec -T web wget -q -O /dev/null http://127.0.0.1/api/health')
        if [ "$MOCK_FAULT" = health ] && [ -f "$MOCK_COUNT" ]; then exit 42; fi; exit 0;;
    *) printf 'Unexpected compose call: %s\n' "$*" >&2; exit 70;;
    esac;;
*) exit 70;;
esac
'''

def main():
    qa=(ROOT/".qa").resolve()
    with tempfile.TemporaryDirectory(prefix="updater-test-",dir=qa) as temp:
        base=Path(temp).resolve()
        assert base.parent==qa
        for scenario in ("debian", "nas", "up", "health", "port", "bad-hash", "ambiguous-env"):
            folder=base/scenario
            project=folder/"old project"
            package=folder/"package"
            binaries=folder/"bin"
            for p in (project,package,binaries): p.mkdir(parents=True)
            (project/"compose.yaml").write_text("services: {}\n")
            env_name=".env.runtime" if scenario=="nas" else ".env"
            original_env="# test only\nNIGHTWAVE_PORT=19090\nNIGHTWAVE_BIND_IP=127.0.0.1\nMUSIC_LIBRARY_PATH=/test/music\n"
            (project/env_name).write_text(original_env,newline="\n")
            if scenario=="ambiguous-env": (project/".env.runtime").write_text("# test only\n")
            shutil.copyfile(ROOT/"deploy-web-update/update-web.sh",package/"update-web.sh")
            (package/"README.md").write_text("test\n")
            (package/"nightwave-web-image.tar").write_bytes(b"mock image; never loaded by real Docker")
            rows="".join(f"{hashlib.sha256((package/n).read_bytes()).hexdigest()}  {n}\n" for n in ("update-web.sh","README.md","nightwave-web-image.tar"))
            if scenario=="bad-hash": rows += "0"*64+"  ../outside\n"
            (package/"SHA256SUMS.txt").write_text(rows, newline="\n")
            (binaries/"docker").write_text(MOCK,encoding="utf-8",newline="\n")
            log=folder/"docker.log"
            env=os.environ|{"MOCK_BIN":posix(binaries),"MOCK_SCRIPT":posix(package/"update-web.sh"),"MOCK_DIR":posix(project),"MOCK_LOG":posix(log),"MOCK_COUNT":posix(folder/"count"),"MOCK_PROJECT":"nightwave-nas-v41" if scenario=="nas" else "nightwave-docker","MOCK_IMAGE":"nightwave-music:offline-focus-v4.1" if scenario=="nas" else "nightwave-music:docker-bundle","MOCK_FAULT":scenario}
            result=subprocess.run([str(BASH),"-c",'PATH="$MOCK_BIN:/usr/bin:/bin" sh "$MOCK_SCRIPT" nightwave-test-web-1'],env=env,capture_output=True,text=True,encoding="utf-8",errors="replace",timeout=30)
            calls=log.read_text(encoding="utf-8") if log.exists() else ""
            if scenario in ("debian","nas"):
                assert result.returncode==0,(scenario,result.stdout,result.stderr)
                assert calls.count("up -d --no-deps --no-build --pull never web")==1
                assert f"--env-file {posix(project)}/{env_name}" in calls
                current=(project/env_name).read_text()
                assert 'NIGHTWAVE_PORT=18990' in current and 'NIGHTWAVE_BIND_IP=0.0.0.0' in current and 'MUSIC_LIBRARY_PATH=/test/music' in current
            elif scenario in ("up","health","port"):
                assert result.returncode!=0,(scenario,result.stdout)
                assert calls.count("up -d --no-deps --no-build --pull never web")==2
                assert "image tag nightwave-music:rollback-web-" in calls
                assert (project/env_name).read_text()==original_env,'failure restores original listen config'
            else:
                assert result.returncode!=0 and "image tag" not in calls and "load --input" not in calls
            assert " build " not in calls and " pull " not in calls.replace("--pull never","")
            print(f"{scenario}: passed")
    print("Mock CLI checks only; no real Docker daemon, images or containers were changed.")

if __name__=="__main__": main()
