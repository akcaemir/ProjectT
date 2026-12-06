# ProjectT

Red vs. Blue 3D battle simulation driven by live chat, streamed to YouTube, Twitch, TikTok, Instagram and Kick
at the same time. You run it in Docker and control it from your phone over Tailscale.
See ROADMAP.md for the plan and safety rules.

```
 chat (TikTok, Twitch) ──► controller ──► game page in headless Chromium ──► JPEG frames
                               ▲                                               │
       phone / browser ◄───────┴──── preview (same frames) ◄────────────────────┤
       (control panel)                                                         ▼
                                   FFmpeg, one encode ──tee──► YouTube, Twitch, TikTok, Instagram, Kick
```

## Run it (Docker + Tailscale)

1. `copy .env.example .env`, then set:
   - `ADMIN_PASSWORD`: a long password for the panel.
   - `TS_AUTHKEY`: create one at https://login.tailscale.com/admin/settings/keys.
2. Start everything: `docker compose up -d --build`
3. On any device in your tailnet, open **http://projectt:8000**. On a phone you can use "Add to Home Screen"
   so it opens like an app.
4. In the Tailscale admin console, turn off key expiry for the `projectt` machine, so it doesn't drop off after 180 days.

No port is published on your PC or LAN; the panel is only reachable through Tailscale. Useful commands:

    docker compose logs -f app       # logs (also visible in the panel's Debug tab)
    docker compose down              # kill switch: stops the stream, browser and everything else
    docker compose up -d --build     # update after changing the code

**Without the sidecar:** `docker compose -f docker-compose.local.yml up -d --build` serves http://127.0.0.1:8000
on this PC only. To reach that from your phone, run `tailscale serve --bg 8000` on the PC.

**GPU.** The game is drawn on your NVIDIA graphics card, through Docker Desktop's WSL 2 GPU support. Debug → Graphics
shows `GPU · NVIDIA …`. On the GPU it uses about 0.9 CPU cores instead of about 3, at the same 30 fps.
- No NVIDIA card: delete the lines marked `GPU` in the compose file, and the game is drawn on the CPU.
- The video encoder can use the card too: add `ENCODER=h264_nvenc` to `.env`. It saves about a third of a CPU core.
  The default, `libx264` on the CPU, is the setting that has been tested the most.

## The panel

| Tab | What it does |
| :-- | :-- |
| **Live** | The real stream output (the same frames that are encoded), **Go live / Stop** for all enabled destinations, spawn buttons for every unit type, reset, preview quality (Off/Saver/Normal/Smooth). It saves mobile data. |
| **Studio** | Upload models and textures, preview them in 3D with their animations, assign them to each unit type, the castles and the arena, test in the sandbox, and apply to the stream. |
| **Admin** | Destinations with their stream keys, chat sources (TikTok username, Twitch channel, simulated chat), game rules (cooldown, likes, **chat commands**), **camera and format** (vertical or horizontal), auto-resume, and a 30 s **test recording** you can watch in the browser. |
| **Debug** | Renderer, encoder and game health (fps, GPU or CPU, bitrate, dropped frames, memory, restarts), recent chat commands, and the live server log. |

Stream keys are stored in the Docker volume (`/data/settings.json`, mode 600). They are never sent back to the
browser (only the last 4 characters) and are redacted from all logs.

### Destinations

| Platform | Server URL | Notes |
| :-- | :-- | :-- |
| YouTube | prefilled | Stream key from YouTube Studio → Go live → Stream. A 9:16 stream is shown as Shorts. |
| Twitch | prefilled | Key from Creator Dashboard → Settings → Stream. |
| TikTok | paste yours | Needs an account with LIVE / RTMP access. The key may change per LIVE. |
| Instagram | paste yours | instagram.com → Create → Live video. **New key every session**: edit it before each go-live. |
| Kick | paste yours | Dashboard → Settings → Stream (rtmps://…). Paste the URL as shown; `/app` is added if it has no path. |

The video is encoded once and sent to every enabled destination. If one platform rejects the stream or drops,
the others keep going, and the panel marks that one as failed.

### Chat that controls the game

Viewers type `!red` or `!blue`, or add a word for a unit type: `!red archer`, `!archer blue`. A word alone
(`!archer`) joins the team that viewer picked last, or the smaller team. You choose the words, which unit each one
spawns and how many in **Admin → Game rules → Chat commands**. The defaults:

| Viewers type | Spawns |
| :-- | :-- |
| `!red` / `!blue` | 1 soldier |
| `!red archer` | 2 archers |
| `!red knight` | 1 knight |
| `!red giant` | 1 giant |

15 s cooldown per viewer per platform (for every command), a bounded queue, at most 10 events/s into the game, and
every 100 likes (TikTok) reinforces the smaller team. All of this can be changed in Admin → Game rules.

- **TikTok**: through the unofficial `tiktok-live-connector` (see ROADMAP safety rule 5). Use a test account first.
- **Twitch**: anonymous, read-only chat connection. It needs no token.
- **YouTube, Kick, Instagram**: not connected yet. Viewers there watch but can't play.

### Unit types

| Type | Plays like |
| :-- | :-- |
| Soldier | The all-rounder: 30 health, sword. |
| Archer | Shoots arrows from 4.5 away, weak up close (16 health). |
| Knight | Armored and slower: 75 health, hits harder. |
| Giant | Twice the size, slow, 240 health, smashes soldiers and castles. Its landing shakes the camera. |

Knights and giants show a health bar once they are hurt. Each type can have its own model in the Studio.

### Camera and format

**Admin → Camera & format**:
- **Camera: Cinematic** (default) moves between a wide view of the arena, close-ups of the fighting, giants and big
  groups landing, castles about to fall, and the victory, with slow motion when a castle collapses.
  **Fixed** always shows the whole arena.
- **Format: Vertical 9:16** for TikTok, Instagram and YouTube Shorts, or **Horizontal 16:9** for Twitch, Kick and
  regular YouTube. The whole stream uses one format; switching reloads the game, so stop the stream first.

### Models, textures and animations

Use the **Studio** tab to change the look:
1. Upload `.glb` models and images.
2. Pick which animation plays for idle, walk, attack, death and winning. You can also take animations from a separate animation pack made for the same skeleton.
3. Test the result in the sandbox.
4. Apply it to the stream.

Uploads and the applied look are kept in the data volume (`/data/assets`). Built-in effects work with any model:
drop-in, hit flash, death, castle collapse and confetti. The guide is in [assets/README.md](assets/README.md).

## Development (without Docker)

    npm ci
    copy .env.example .env      # set ADMIN_PASSWORD
    npm test
    npm run mock                # simulated chat, panel on http://127.0.0.1:8000

Needs a Chromium browser. Without Docker, set `CHROME_PATH` in `.env` (e.g. Microsoft Edge). Going live and test
recordings also need `ffmpeg` on PATH. `npm run record` writes a 60 s `data/out/test.mp4` and exits.
`/game` opens an offline sandbox of the game with its own debug buttons; it doesn't affect the stream.

## Security model

- The panel is reachable only over your tailnet (sidecar) or loopback (local compose).
- Panel login is a password, with a signed, HttpOnly, SameSite=Strict cookie that lasts 30 days. Changing
  `ADMIN_PASSWORD` signs everyone out. Failed logins are rate limited.
- POST requests and WebSockets must come from the panel's own origin, so other websites can't control it.
- The headless game page connects with a per-boot random token, and the server only serves an allow-list of files.
- Studio uploads need the panel login and accept only `.glb`, `.png`, `.jpg` and `.webp` files.
  - The first bytes must match the type.
  - Size limits are 40 MB per model, 12 MB per image and 1 GB in total.
  - File names are cleaned up, and uploads land in one folder in the data volume.
  - Uploaded files are served as plain model and image data (never `.svg`, HTML or scripts).
- Chromium runs with `--no-sandbox` inside the container (Docker blocks its sandbox). It only ever loads the local
  game page, Three.js is bundled, and the container runs as a non-root user.
