"""Local integration fixture server; never points at the NAS music directory."""
from pathlib import Path
import sys

root = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(root / ".test-deps"), str(root / "server")]
from library_server import create_server

server = create_server(root / ".qa" / "music", host="127.0.0.1", port=52833)
print("Local synthetic music API: 127.0.0.1:52833", flush=True)
try:
    server.serve_forever()
except KeyboardInterrupt:
    pass
finally:
    server.server_close()
