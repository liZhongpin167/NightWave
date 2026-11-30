# NightWave · 夜航

[简体中文](README.md) | [English](README.en.md)

NightWave is a self-hosted music player. The browser handles playback and the interface, while a Python service reads your local music directory, serves audio range requests, and stores library metadata and custom playlists. It can run on a NAS, a Debian/Linux computer, a mini PC, or another device that supports Docker Linux containers.

Current source release: **6.0.0**. Includes four desktop themes, the Flow Glass floating playback capsule, album-to-library roaming, and full remote metadata reindexing. Flow Glass includes independent background brightness and blur controls. Online metadata enrichment has been removed.

## Screenshots

Click an image to view it at full size. These are application screenshots; track names and artwork illustrate the player interface.

<table>
<tr>
<td width="50%" valign="top"><strong>Music library</strong><br><br><a href="docs/images/library-home.png"><img src="docs/images/library-home.png" alt="Music library" width="100%"></a></td>
<td width="50%" valign="top"><strong>Artwork and synced lyrics</strong><br><br><a href="docs/images/player-lyrics.png"><img src="docs/images/player-lyrics.png" alt="Artwork and synced lyrics" width="100%"></a></td>
</tr>
<tr>
<td width="50%" valign="top"><strong>Flow Glass player</strong><br><br><a href="docs/images/player-flow.png"><img src="docs/images/player-flow.png" alt="Flow Glass player" width="100%"></a></td>
<td width="50%" valign="top"><strong>Glass panel player</strong><br><br><a href="docs/images/player-panel.png"><img src="docs/images/player-panel.png" alt="Glass panel player" width="100%"></a></td>
</tr>
</table>

## Features

- Scan a local music directory and read audio tags, embedded artwork, and lyrics. Common formats include FLAC, MP3, M4A, OGG, WAV, AAC, Opus, and AIFF. Playback also depends on the audio codecs supported by your browser.
- Search, filter, and sort by song, artist, or album. Use favorites, recently played tracks, a playback queue, and custom playlists.
- Follow synchronized lyrics, enjoy colors drawn from the current album artwork and a meteor effect on the playback progress bar, or set a sleep timer that fades the volume before pausing.
- Choose between two lyric layouts. Adjust the font, lyric size and weight, and atmosphere intensity. Toggle word enlargement and the lyric progress bar separately. Move lyrics up to five seconds earlier or later in 0.1-second steps when they are out of sync.
- Keep the toolbar visible in the expanded player. The Immersive and Fullscreen buttons enter browser fullscreen; the top toolbar is hidden only after fullscreen succeeds. Press Esc to return to the expanded player and restore the toolbar while music continues playing.
- Adjust Flow Glass background brightness and blur independently, with a clear background by default.
- Use a mobile layout and browser media controls. Background playback depends on the browser and the operating system's power-saving behavior. Playback cannot continue if the system terminates the browser process.

## Build from source

With Python 3.13, Docker Engine and the Docker Compose plugin available, run `python scripts/package-docker.py` in the repository root. Extract `release/Docker部署/nightwave-docker-deploy.tar.gz`, enter its `nightwave-docker` directory and copy `.env.example` to `.env`. Set the music path, readable UID/GID and desired bind address, then run `sh deploy.sh`. Building requires access to container images and Python packages; the web frontend needs no npm build. See the [Chinese source-build instructions](README.md) for complete commands.

## Portable quick start

For deployment across devices, use an offline portable package for the target CPU architecture. The package contains application images and a startup script, so the target device does not need to build the images. Docker Engine and the Docker Compose plugin must already be installed and running.

Example for a Linux x86_64 device:

```sh
package="$HOME/Downloads/nightwave-portable-amd64.tar.gz"
install="$HOME/nightwave-portable-install"
music="$HOME/Music"

mkdir -p "$install"
tar -xzf "$package" -C "$install"
sh "$install/nightwave-portable/deploy.sh" \
  --music-path "$music" \
  --port 18990 \
  --bind-ip 127.0.0.1 \
  --uid "$(id -u)" \
  --gid "$(id -g)"
```

Open `http://127.0.0.1:18990/` on that device. To allow a phone on the same LAN to connect, change `--bind-ip` to `0.0.0.0`, allow access from your trusted LAN through the firewall, and open the computer's LAN IP address in the phone's browser. `0.0.0.0` is a listening address, not an address to open in a browser. Configure HTTPS and access protection before exposing the player to the public internet.

The detailed [deployment guide](docs/部署说明.md) covers AMD64, ARM64, Windows, fnOS NAS updates, and HTTPS access. That guide is currently in Chinese.

## Local preview and tests

The static demo does not need a frontend build tool:

```sh
python scripts/dev-server.py
```

Open the local address printed by the script. This serves a static demo; it does not connect to the real library API.

To run the Python backend tests, install the pinned dependencies from `server/requirements.txt`:

```sh
python -m venv .venv
. .venv/bin/activate
python -m pip install -r server/requirements.txt
python -m unittest discover -s server -p 'test_*.py' -v
```

Run `node scripts/verify-source.cjs` for frontend logic regression tests. Browser integration tests additionally require Playwright.

## Data and security

Scanning and playback read music without modifying it. If uploads are enabled, only the dedicated upload subdirectory is writable. Library caches, playlists and the shared personal profile are stored in a persistent Docker volume. Favorites, recent tracks, playback positions and some listening preferences can sync through this shared profile; this is not a multi-user account system. Theme and appearance settings remain local to each browser.

If the playlist service is unavailable or times out, playlists fall back to storage in the current browser. You can continue creating, opening, and editing playlists, and the interface shows where they are saved. Browser playlists do not synchronize across devices. This fallback does not repair a connection failure in the music library service itself. 

Do not commit music files, real `.env` files, metadata caches, login details, or certificate private keys. Check package contents before distributing offline releases; Git ignore rules do not replace that review.

## License

Project code is licensed under the [MIT License](LICENSE). See [third-party and asset notices](THIRD_PARTY_NOTICES.md) for fonts, demo audio and cover artwork.
