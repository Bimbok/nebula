# Nebula — Project Overview & Architecture

**Nebula** is a high-fidelity web application that streams high-bitrate videos directly from Google Drive in original quality without downloading. Built with React 19, TypeScript, Tailwind CSS, Vite, and native FFmpeg/FFprobe streaming pipelines.

---

## 1. Key Technologies & Stack

* **Frontend:** React 19, TypeScript, Tailwind CSS v4
* **Build Tool:** Vite 6
* **Authentication:** Google OAuth 2.0 (Google Drive API v3) with persistent token storage
* **Media Processing:** Native `/usr/bin/ffmpeg` and `/usr/bin/ffprobe`
* **Network & Sharing:** HTTP Range proxying, Local Area Network (LAN) sharing for TV & Mobile

---

## 2. System Architecture

The application combines a modern client-side React SPA with an integrated streaming and transmuxing proxy engine implemented in Vite middleware (`vite.config.ts`):

```
Google Drive API (alt=media)
         │
         ▼
[Vite Streaming Proxy Plugin / Production server.ts]
   ├── /api/hls/*       ──► Adaptive fMP4 HLS engine (hlsManager.ts), 6-min disk cache + throttler
   ├── /api/stream      ──► Direct HTTP Range passthrough for VLC/MPV & non-MSE fallback
   ├── /api/tracks      ──► ffprobe metadata inspection & duration extraction
   ├── /api/subtitles   ──► FFmpeg WebVTT extraction with stream caching
   └── /api/thumbnail   ──► FFmpeg frame grabber fallback
         │
         ▼
[Nebula React Frontend]
   ├── VideoPlayer      ──► Floating glass player, frame-accurate rVFC subtitle sync
   ├── FolderExplorer   ──► Google Drive directory tree navigation & breadcrumbs
   ├── VideoGrid/Item   ──► IntersectionObserver lazy-loaded cards with resolution chips
   ├── Header & Modals  ──► LAN stream sharing to Smart TVs / mobile
   └── Search/Filter    ──► Client-side search and sorting (Recent, Name, Size)
```

---

## 3. Endpoints & Media Streaming Engine

### A. `/api/hls/*` (Primary Web Playback Engine — `hlsManager.ts`)
* **Adaptive fMP4 HLS Segmentation (Jellyfin-inspired):**
  * `/api/hls/playlist.m3u8`: Spawns/reuses an FFmpeg worker writing 3-second independent fMP4 segments (`-hls_playlist_type event -hls_flags independent_segments+temp_file`) with atomic temp-file writes so partial segments are never served.
  * `/api/hls/segment`: Serves `init.mp4` and `seg_XXXXX.m4s` with `Content-Length` and `Cache-Control: public, max-age=86400, immutable` (strict path-traversal validation).
  * `/api/hls/status`: Heartbeat reporting client playhead time to the server throttler and returning `cachedEnd` / `bufferedAhead` for the player progress bar.
  * `/api/hls/stop`: Cleanly stops the active FFmpeg worker (`SIGCONT` then `SIGKILL`) when closing the player.
* **Rolling Lookahead Window (No `SIGSTOP` Socket Stalls):**
  * Server caches up to **6 minutes ahead** (`LOOKAHEAD_SECONDS = 360`) on disk in `.cache/hls/` (2 GB LRU cap, 10-minute idle worker kill, 2-hour segment retention).
  * Each FFmpeg batch fills a 6-minute window and exits cleanly (closing the Drive HTTPS socket instead of freezing it with `SIGSTOP`). Once remaining ahead buffer drops below **4 minutes** (`240s`), a fresh continuation batch automatically appends to the master `EVENT` playlist with `#EXT-X-DISCONTINUITY` and `#EXT-X-MAP`.
  * Frontend `hls.js` engine maintains a **5-minute forward RAM buffer** (`maxBufferLength: 300`, `maxBufferSize: 250MB`) and **2-minute back buffer** (`backBufferLength: 120`), with automatic 404/stall rollover recovery and native Safari HLS fallback.
* **Smart Auto-Codec & Self-Healing:**
  * Video passthrough (`-c:v copy`, adding `-tag:v hvc1` for HEVC compatibility).
  * Direct audio passthrough (`-c:a copy`) for `aac`/`mp3`/`flac`/`opus`; transparent AAC transcode (`128k` mono, `192k` stereo, `320k` surround) for `eac3`/`ac3`/`dts`/`truehd`.
  * Automatic 401 token refresh and single transparent worker retry via `handleGoogleDrive401`.

### B. `/api/stream`
* **Smart Auto-Codec Audio Engine:**
  * **Direct Bitstream Passthrough (Zero Processing):**
    * For tracks using natively playable browser codecs (`aac`, `opus`, `flac`, `mp3`, `vorbis`), audio is directly passed packet-by-packet (`-c:a copy`) with **0% CPU overhead, 0ms latency, and untouched original fidelity**.
  * **Studio Master AAC 320k (Transparent Remux):**
    * For proprietary codecs unsupported by desktop Chromium/Firefox (`eac3` / Dolby Digital Plus, `ac3`, `dts`, `truehd`), audio is seamlessly remuxed into pristine 320kbps multi-channel AAC (`-c:a aac -b:a 320k`).
    * Preserves full 5.1 surround sound while eliminating the browser silence bug.
  * **Mathematical PTS Zero-Sync:**
    * Eliminates audio desync on seek by pairing `-noaccurate_seek -ss <start>` with `-avoid_negative_ts make_zero`, removing timestamp gaps and ensuring audio and video start together at PTS 0.000s.
  * **Seamless & Invisible to User:**
    * The user simply chooses their desired audio track (Track 1, Track 2, etc.). No duplicate "Raw" or "Default" options and no manual toggle switches clutter the interface.
  * **Seeking & Lifecycle:**
    * `-noaccurate_seek -ss <start>` before `-i` for instantaneous network-level keyframe input seeking.
    * Bulletproof process cleanup: `req.on('aborted')`, `req.on('close')`, `res.on('close')`, and `res.on('finish')` immediately kill FFmpeg and destroy stdout to prevent zombie processes.
  * **Fallback Direct Range Mode:**
    * Raw byte-range proxying directly to Google Drive remains active for external media players (VLC, MPV) or download requests without `audioIndex`.

### B. `/api/tracks`
* Probes audio streams, subtitle streams, and container duration via `ffprobe`.
* Inspects Matroska metadata tags (`DURATION`, `DURATION-eng`) and formats for precise container runtime.
* Tiered caching: in-memory `Map` + disk cache at `.cache/metadata/${fileId}.json`.

### C. `/api/subtitles`
* Extracts embedded text subtitle streams (SRT/ASS/SSA) into WebVTT on-the-fly.
* Disk caching at `.cache/subtitles/${fileId}_${streamIndex}.vtt`.
* `isUsableWebVtt` validation ensures interrupted conversions (containing only `WEBVTT` header without cues) are discarded and re-extracted.

### D. `/api/thumbnail`
* Proxies Google Drive thumbnails or uses FFmpeg to capture a frame at second 10 (or second 1) scaled to 640px width.
* Cached in `.cache/thumbnails/${fileId}.jpg`.

---

## 4. Subtitle Synchronization Architecture

* **Hardware-Clocked Frame Presentation (`requestVideoFrameCallback`):**
  * Rather than relying on browser-throttled `timeupdate` events (which only fire ~4 times/sec and cause visible caption lag after seeking), the player binds subtitle cue lookup to `video.requestVideoFrameCallback` (rVFC).
  * Automatically falls back to a 50ms interval loop on older browser engines without rVFC.
* **Stream Abort Safety:**
  * Uses `AbortController` on subtitle HTTP requests so switching subtitle tracks immediately cancels previous streams without race conditions.

---

## 5. LAN Sharing & Authentication Flow

* **Dual-Tier OAuth Architecture:**
  * **Authorization Code Flow with Offline Access:**
    * When `GOOGLE_CLIENT_SECRET` is configured in `.env.local` or environment variables, the app utilizes Google Identity Services `initCodeClient`.
    * Code is securely exchanged on the backend (`POST /api/auth/token`) with Google OAuth 2.0 endpoints for both an `access_token` and an offline `refresh_token`.
    * Proactive silent background refresh triggers 5 minutes before the 1-hour expiration mark via `POST /api/auth/refresh`.
    * Stream proxy self-healing: If any streaming request (`/api/stream`, `/api/tracks`, `/api/subtitles`) returns HTTP 401 from Google Drive, the server automatically executes a refresh and retries the request transparently with zero playback drops.
  * **Fallback Token Flow:**
    * When `GOOGLE_CLIENT_SECRET` is not provided, seamlessly falls back to client-side `initTokenClient`.
* **Session Persistence:**
  * Access token stored in `localStorage` (`gdrive_oauth_token`) and persistent cookie (`gdrive_token`).
  * Refresh token stored in `localStorage` (`gdrive_refresh_token`), cookie (`gdrive_refresh_token`), and server cache (`.cache/auth/session.json`).
* **LAN / Smart TV Access:**
  * Accessing the app over Wi-Fi is enabled by the "TV & Phone" share modal, which is conditionally displayed when running on localhost.
  * Dynamically queries the host machine's active network interfaces via Node.js `os.networkInterfaces()` to construct the actual LAN stream URL (e.g. `http://<local-network-ip>:<port>/?token=...&refresh_token=...`).
  * App automatically detects `?token=` and `?refresh_token=` query parameters on load, installs them into `localStorage` and `cookie`, and cleans the URL so no Google OAuth login prompt is required on secondary devices.

---

## 6. Discord Gateway Rich Presence

* **Any-Device Gateway Bridge:**
  * Connects directly to Discord's live Gateway WebSocket (`wss://gateway.discord.gg/?v=10`) using user authentication so presence broadcasts from anywhere (Desktop, Phone, Tablet, Smart TV, Render cloud).
  * Automatically handles Gateway heartbeats and Opcode 3 `PRESENCE_UPDATE` payloads.
  * Synchronizes Discord Custom Status (`PATCH /api/v9/users/@me/settings`) with `Watching <Title>` and activity indicators.
* **Intelligent Media Title Parser:**
  * Decomposes arbitrary torrent/scene filenames (e.g. `Dark.S01E10.1080p.NF.WEB-DL.mkv`) into clean show names (`Dark`) and episode descriptors (`Season 1 • Episode 10`).
  * Live remaining time calculation, play/pause state reflection, and automatic activity clearing on player exit.

---

## 6. Building and Running

**Prerequisites:**
* Node.js (v18+)
* FFmpeg & FFprobe installed in system PATH (`/usr/bin/ffmpeg`, `/usr/bin/ffprobe`)
* `.env.local` containing `GOOGLE_CLIENT_ID` (and optionally `GOOGLE_CLIENT_SECRET`)

**Commands:**
* `npm install` — Install dependencies
* `npm run dev` — Run development server with live streaming proxy (`0.0.0.0:3000`)
* `npm run build` — Production Vite bundle build
* `npm run preview` — Preview production build

---

## 7. Directory Structure

```
├── App.tsx                     # Main layout, library stats, filtering, infinite scroll
├── server.ts                   # Production HTTP server wrapping shared mediaProxy middleware
├── mediaProxy.ts               # Shared /api/ streaming, metadata, subtitle & thumbnail middleware
├── hlsManager.ts               # Adaptive fMP4 HLS engine with rolling 6-min batch window
├── authManager.ts              # Google OAuth code exchange, refresh & token self-healing
├── serverUtils.ts              # Shared backend helpers (parseDuration, safeCacheName, Drive URL)
├── components/
│   ├── common/                 # Reusable UI primitives (EmptyState, LoadingState, PlayIcon, ResolutionBadge, SearchInput)
│   ├── folder/                 # FolderBreadcrumbs, FolderCard
│   ├── player/                 # PlayerHeader, PlayerControlsBar, PlayerTimeline, AudioMenu, SubtitleMenu, SpeedMenu, SubtitleOverlay, HotkeysModal, PlayerErrorOverlay, MobileCenterControls, PlayerIcons
│   ├── ContinueWatching.tsx    # Carousel of recently watched videos with progress
│   ├── DiscordPresenceModal.tsx # Discord Gateway Rich Presence configuration modal
│   ├── FolderExplorer.tsx      # Google Drive interactive folder browser
│   ├── Header.tsx              # Minimalist glass header, LAN pulse badge, TV share modal, brand mascot
│   ├── LibraryToolbar.tsx      # Search, sort, category filters & library stats bar
│   ├── Loader.tsx              # Glowing cinematic ring spinner
│   ├── Login.tsx               # Nebula welcome portal, Google OAuth trigger, hero mascot
│   ├── MascotLogo.tsx          # Animated Detective Panda mascot & official logo component
│   ├── VideoGrid.tsx           # Responsive media grid with reusable EmptyState
│   ├── VideoItem.tsx           # 16:9 thumbnail cards with ResolutionBadge & hover zoom
│   ├── VideoPlayer.tsx         # Cinema player shell composing hooks and player components
│   └── ViewModeToggle.tsx      # Library vs Folder View switcher
├── hooks/
│   ├── useGoogleAuth.ts        # OAuth bootstrap, token persistence, silent refresh & session restore
│   ├── useHlsPlayback.ts       # hls.js engine, heartbeat polling & stall/rollover recovery
│   └── useSubtitleTrack.ts     # Progressive WebVTT loader, rVFC sync & local subtitle upload
├── utils/
│   ├── authToken.ts            # Stored token lookup, saved session check, thumbnail URL builder
│   ├── clipboard.ts            # Clipboard copy helper with plain-HTTP LAN fallback
│   └── mediaFormat.ts          # Timestamp, duration, file size, remaining time & resolution helpers
├── services/
│   ├── discordPresenceService.ts # Discord Gateway Rich Presence client
│   ├── googleDriveService.ts   # Drive API v3 paginated queries & folder navigation
│   ├── mediaTitleParser.ts     # Torrent/scene filename parser
│   ├── subtitleParser.ts       # Multi-format subtitle converter & WebVTT cue parser
│   └── watchProgressService.ts # LocalStorage watch history persistence
├── public/
│   ├── favicon.svg             # Standalone colored Detective Panda SVG favicon
│   ├── mascot.png              # Hosted mascot PNG referenced by Discord Rich Presence
│   └── mascot.svg              # Standalone high-res mascot SVG asset
├── index.css                   # Custom range sliders, dark minimalist scrollbars, glow keyframes
├── types.ts                    # Shared TypeScript interfaces
├── vite.config.ts              # Vite config mounting shared handleApiRequest middleware
└── .cache/                     # Local disk caches (hls, metadata, subtitles, thumbnails)
```

---

## 8. Mascot & Brand Identity (Detective Panda)

* **Origin & Geometry:**
  * Decomposed from `/home/bimbok/Downloads/tibbixel-dot-com-37713-svg.svg` compound paths into 10 discrete anatomical and apparel vector layers.
  * Preserves original vector geometry and curvature.
* **Palette:**
  * **Fedora Hat:** Cyber Obsidian slate (`#0f172a` -> `#1e293b` -> `#334155`).
  * **Hat Ribbon Band:** Neon Cyan-to-Electric-Violet gradient (`#06b6d4` -> `#6366f1` -> `#a855f7`).
  * **Eyes & Irises:** Electric Cyan Nebula glow (`#06b6d4` -> `#38bdf8`) with pure white star sparkles (`#ffffff`).
  * **Panda Fur:** Celestial Platinum White (`#ffffff` -> `#f1f5f9` -> `#cbd5e1`).
  * **Eye Patches & Chin:** Midnight Obsidian charcoal (`#080910` -> `#181928`).
* **Animations:**
  * Gentle organic breathing float (`mascotBreathing`).
  * Dynamic hat band pulse with ambient neon drop-shadow (`bandPulse`).
  * Staggered double-eye twinkle sparkles (`eyeTwinkle`).
* **Integration Points:**
  * Browser Favicon (`/favicon.svg`).
  * App Header Brand Lockup (`<MascotLogo size="sm" animated />`).
  * Welcome Portal Hero Avatar (`<MascotLogo size="xl" animated showBadge />`).
  * Empty & Search Results States (`<MascotLogo size="lg" animated showBadge />`).
  * Library Loading State (`<MascotLogo size="xl" animated showBadge />`).

