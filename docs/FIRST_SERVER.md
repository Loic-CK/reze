# First-Time Server Guide

Launch a playable Counter-Strike 1.6 Zombie Escape server from scratch in about 10 minutes. You do not need prior Linux, ReHLDS, or AMX Mod X experience.

> [!NOTE]
> **ReZE runs the server; Steam CS 1.6 is still your game client.** When you start ReZE with Docker, it automatically downloads Valve's dedicated server files (HLDS AppID 90), ReHLDS, ReGameDLL, Metamod-R, YaPB bots, and 3 starter maps (`ze_jurassicpark4`, `ze_parkour_fabi`, `ze_potc_fabi`).

---

## 1. Pick a Linux `x86_64` VPS

A **VPS** (Virtual Private Server) is a rented cloud computer that stays online 24/7 so your friends can join anytime without your PC running.

| Setup | Minimum (8–16 friends) | Recommended (32-slot public) |
| --- | --- | --- |
| **CPU** | 1–2 `x86_64` vCPUs | 2+ high-clock `x86_64` vCPUs |
| **RAM** | 1 GB | 2 GB |
| **Disk** | 10 GB SSD | 20 GB SSD (for custom `ze_*` maps) |
| **OS** | Ubuntu 22.04 / 24.04 or Debian 12 (`x86_64`) | Ubuntu 24.04 LTS (`x86_64`) |

> [!WARNING]
> **Choose `x86_64` (amd64), never ARM64 (`aarch64`).** CS 1.6 server binaries are 32-bit x86 Linux programs and crash under ARM emulation (including Docker Desktop on Apple Silicon Macs—for local macOS testing, use `scripts/mac-dev.sh` per [APPLE_SILICON.md](APPLE_SILICON.md)). A standard `$5/mo` Ubuntu or Debian `x86_64` VPS works well.

---

## 2. Connect by SSH & Start ReZE

**SSH** is the terminal connection to your VPS; **Docker** runs the server in a clean, self-contained box so you do not have to install game libraries by hand.

> [!TIP]
> Replace placeholder values in commands below (`YOUR_VPS_IP`, `STEAM_0:1:12345678`, `change-this-strong-password`) with your own server IP, SteamID, and password before pasting.

1. Open your terminal (PowerShell/Windows Terminal on Windows, Terminal on macOS/Linux) and connect to the IP and password from your VPS provider:
   ```bash
   ssh root@YOUR_VPS_IP
   ```
2. Install Docker, create persistent storage (`reze-data` keeps your maps and configs across updates), and start the server:
   ```bash
   curl -fsSL https://get.docker.com | sh
   docker volume create reze-data
   docker run -d --name reze --restart unless-stopped --init --platform linux/amd64 \
     --cap-drop ALL --security-opt no-new-privileges \
     -p 27015:27099/udp -p 27015:27099/tcp \
     -v reze-data:/data \
     registry.gitlab.com/reze-cs/reze/server:beta
   ```

> [!TIP]
> **Why `-p 27015:27099`?** Inside the container, HLDS listens on `27099`; mapping `27015:27099` exposes your server on `27015`, the default CS 1.6 port. To pin an exact release instead of following `:beta` (or `:rc` once published), check [GitLab Releases](https://gitlab.com/reze-cs/reze/-/releases) and use a pinned tag such as `:vX.Y.Z-beta.N` or `:vX.Y.Z-rc.N`.

---

## 3. Open Port `27015` & Wait for First Boot

A **firewall** blocks incoming connections by default. Open UDP (game traffic) and TCP (RCON/queries) on port `27015`:

```bash
sudo ufw allow 27015/udp && sudo ufw allow 27015/tcp
```

*(If your cloud provider—such as AWS, Hetzner, GCP, or Oracle—also has a web firewall / Security Group, allow UDP and TCP `27015` there too.)*

Watch the first-boot download of HLDS AppID 90 (takes a couple of minutes once; restarts are instant):

```bash
docker logs -f reze
```

Wait for `Connection to Steam servers successful`, then press `Ctrl+C`. Closing logs does not stop the container.

---

## 4. Join From CS 1.6

1. Launch **Counter-Strike 1.6** on Steam and press `~` (tilde) to open the console *(enable it under **Options → Keyboard → Advanced** if needed)*.
2. Connect directly:
   ```text
   connect YOUR_VPS_IP:27015
   ```
3. Save it for friends under **Find Servers → Favorites → Add a Server** (`YOUR_VPS_IP:27015`).

> [!TIP]
> **Private friend-night password:** Set `sv_password "yourpass"` in `server.cfg` (or send `rcon sv_password "yourpass"` in console). Friends then type `password yourpass; connect YOUR_VPS_IP:27015`.

---

## 5. Make Yourself Admin, Set RCON & Tune Bots

### Check or set your RCON password (`server.cfg`)

**RCON** lets you run server commands from your own CS 1.6 console (`rcon_password "your-secret"`, then `rcon <command>`). On first boot, ReZE generates `/data/hlds/cstrike/server.cfg` (`chmod 0600`) with a random `rcon_password` without printing it to container logs.

Inspect your generated password:

```bash
docker exec reze \
  grep '^rcon_password' /data/hlds/cstrike/server.cfg
```

Or set your own server name and RCON password inside `/data/hlds/cstrike/server.cfg`:

```ini
hostname "My Zombie Escape Server [ReZE]"
rcon_password "change-this-strong-password"
```

### Add your SteamID (`users.ini`)

A **SteamID** (`STEAM_0:X:Y`) is your unique player ID. While connected to your server, run `status` in the CS 1.6 console (`~`), copy your `STEAM_0:...` ID, and grant full admin access:

```bash
docker exec reze sh -c '\
  mkdir -p /data/hlds/cstrike/addons/reze/configs && \
  echo "\"STEAM_0:1:12345678\" \"\" \"abcdefghijklm\" \"ce\"" \
    >> /data/hlds/cstrike/addons/reze/configs/users.ini'
```

*(If you installed without Docker via `./scripts/install.sh`, pass `--admin-steamid STEAM_0:1:12345678` or edit `hlds/cstrike/addons/reze/configs/users.ini`.)*

> [!NOTE]
> **Admin flag sets (`abcdefghijklm` vs `abcdefghijklmnopqrstu`):** `abcdefghijklm` grants core admin flags (`e` admin gate, `h` config, and `l` RCON super-flag) without custom/VIP flags `n`–`u`. `./scripts/install.sh --admin-steamid` writes `abcdefghijklmnopqrstu`, which adds custom flags `n`–`u` including `t` (VIP). Keep `abcdefghijklm` if you want to test or sell `t` separately, or add `t` if you want owner VIP perks too.

Run `rcon reze_reload` from CS 1.6 (or `docker restart reze`) to unlock `/zeadmin`, `/bossedit`, `/laseredit`, `/materiaedit`, and `/zones` in-game.

### Tune YaPB bot count (`bots.local.json`)

ReZE fills empty slots up to **15 players** using YaPB bots so rounds work even solo:
- **Temporary change (RCON):** `rcon reze_bot_quota 8` (use `0` for humans only).
- **Permanent setting (upgrade-safe overlay):** create `/data/hlds/cstrike/addons/reze/configs/bots.local.json` (plain `bots.json` is overwritten on image updates):

```bash
docker exec reze sh -c '\
  printf "{\n  \"target_total\": 15\n}\n" \
    > /data/hlds/cstrike/addons/reze/configs/bots.local.json'
```

### Default Language (`pt`/`es`/`tr`/`ro`/`fr`) & `/lang`

ReZE ships 6 in-game languages: `en`, `es`, `pt`, `tr`, `ro`, and `fr`. Players can switch anytime with `/lang` in chat.

- **Docker:** pass `-e REZE_LANG=pt` (or `es`/`tr`/`ro`/`fr`) on first run.
- **Installer:** pass `./scripts/install.sh --lang pt`.
- **Existing server (upgrade-safe overlay):** write `core.local.json`:

```bash
docker exec reze sh -c '\
  printf "{\n  \"i18n\": { \"default_lang\": \"pt\" }\n}\n" \
    > /data/hlds/cstrike/addons/reze/configs/core.local.json'
```

> [!NOTE]
> In-game menus, HUD banners, and chat messages are translated across all 6 languages; the optional `/rpg` web UI supports `?lang=` / the language selector, and the Discord companion bot is currently English-only.

### Happy Hour Timezone (`retention.local.json`)

Happy Hour windows (Free-VIP + XP/AP boosts) default to **UTC (`timezone_offset_hours: 0`)**. To align them with your players' local time (for example, `UTC-3` for Brazil or `UTC+3` for Turkey), create `/data/hlds/cstrike/addons/reze/configs/retention.local.json`:

```bash
docker exec reze sh -c '\
  printf "{\n  \"happy_hour\": { \"timezone_offset_hours\": -3 }\n}\n" \
    > /data/hlds/cstrike/addons/reze/configs/retention.local.json'
```

---

## 6. Add Custom `ze_*` Maps & FastDL

1. Upload `.bsp` map files into `cstrike/maps/` (plus any `models/`, `sound/`, `sprites/`, or `.wad` files the map ships with).
2. Add each map name (without `.bsp`, one per line) to `cstrike/mapcycle.txt` so players can `/rtv` and `/nominate` them.
3. ReZE scans every new `.bsp` in ~0.25 ms on map load to auto-detect defend buttons and triggers—no manual config required to start playing.

> [!IMPORTANT]
> **Set up FastDL (`sv_downloadurl`) before inviting friends to custom maps.** Without FastDL, HLDS sends maps at ~20 KB/s (minutes per map). **FastDL** just means hosting a copy of your `cstrike/` `maps/`, `models/`, `sound/`, and `sprites/` folders on any plain HTTP web server (Nginx, Apache, or a CDN) and adding these lines to `server.cfg`:
>
> ```ini
> sv_allowdownload 1
> sv_allowupload 0
> sv_downloadurl "http://fastdl.yourdomain.com/cstrike/"
> ```
>
> Use **plain `http://`** for `sv_downloadurl`—old CS 1.6 clients often fail HTTPS handshakes. (Keep ReZE's optional `/rpg` web UI behind HTTPS separately.)

---

## 7. Day-1 Troubleshooting

- **`Connection failed after 4 retries`:** Port `27015/udp` is blocked. Check both `ufw` (`sudo ufw status`) and your cloud provider's firewall rules for **UDP + TCP `27015`**, and verify `docker ps` / `docker logs reze`.
- **`Missing map [maps/ze_example.bsp], disconnecting`:** The client lacks the map and FastDL returned 404 or `sv_allowdownload` is `0`. Test the file URL directly in a browser (`http://fastdl.yourdomain.com/cstrike/maps/ze_example.bsp`).
- **`Steam validation rejected`:** Connect from an official Steam CS 1.6 copy, or see [AMXX Migration Guide](MIGRATION_AMXX.md) if your server needs Dual-Protocol 47/48 (ReUnion).
- **Running console commands inside Docker:** Either use RCON from CS 1.6 (`rcon_password "..."`, then `rcon reze_status`) or inspect logs with `docker logs -f reze`.

**Next:** Customize knockback, zombie classes, and per-map bosses in the [Modding & Config Guide](MODDING_GUIDE.md), or browse features on [reze.lolocloud.xyz/features](https://reze.lolocloud.xyz/features).
