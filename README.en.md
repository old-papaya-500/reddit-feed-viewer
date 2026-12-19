# Reddit Archiver & Feed Viewer — General Guide (English)

> 🌐 **Español:** [Ver guía principal en español (`README.md`)](README.md)

**Reddit Archiver & Feed Viewer** is a zero-dependency modular toolkit built with **pure Node.js** and **static HTML5/CSS/JS** for archiving Reddit submissions by date range, extracting full nested comment trees, optionally downloading post/comment media concurrently, consolidating multi-gigabyte user timelines via streaming, and exploring everything in a **100% offline web viewer** (**Feed**, **Subreddit Activity** weekly/calendar heatmaps, and **User Profiles**).

---

## 1. Prerequisites

- **Node.js 18+** (uses native `fetch`, streams, and `node:test`; no `npm install` or Reddit API keys required).
- **Internet connection** only for the CLI extraction steps (queries the public [Arctic Shift](https://arctic-shift.photon-reddit.com) historical archive and Reddit media CDNs). The web viewer (`viewer/index.html`) runs **100% offline**.

---

## 2. Four-Stage Pipeline Overview

```text
1. [buscar.js]                          --> resultados/<run>/<name>.json (+ .csv, .md)
        ↓
2. [scrapear_comentarios.js]            --> resultados/<run>/<name>_comentarios.json
        ↓
3a. [descargar_media_post.js] (Optional)--> descargas/<dataset>/master.json + posts_texto/ + media/
3b. [descargar_media_comments.js] (Opt.)--> descargas/<dataset>/media_comments.json + media/comentarios/
        ↓
4. [consolidar_perfiles.js]             --> resultados/consolidados/perfiles_YYYYMMDD_HHMMSS/perfiles_usuarios.json
        ↓
5. [viewer/index.html]                  --> Static Offline Web Viewer (Feed, Activity 7x24 & Calendar, User Profiles)
```

> **Timezone note:** All CLI date ranges and viewer heatmaps/calendars use **Argentina Time (`ART, UTC-3`)** via fixed integer arithmetic so timestamps remain consistent regardless of your OS timezone.

---

## 3. CLI Quick Start

Every script supports both **Interactive Mode** (run with no arguments) and **CLI Mode**, with `Ctrl+C` pause/resume checkpoints.

### Stage 1 — Search & Archive Posts (`buscar.js`)
```bash
# Interactive mode
node buscar.js

# Single month (defaults to r/argentina)
node buscar.js --sub argentina --mes 1 --anio 2026

# Multi-year parallel archive (monthly shards, 10 workers, skip .md output)
node buscar.js --sub argentina --anio-desde 2021 --anio-hasta 2025 --shard mes -c 10 --no-md

# Resume an interrupted run
node buscar.js --resume "resultados/<run_folder>"
```
- Supports `--shard mes|semana|dia`, concurrency `-c 1..20` (default `3`), `HTTP 422` permanent-vs-transient diagnosis, `Retry-After` headers, shared global backoff on `422/429`, atomic shard checkpoints in `.shards/`, and streaming merge.

### Stage 2 — Extract Full Comment Trees (`scrapear_comentarios.js`)
```bash
# Interactive mode (auto-discovers datasets under resultados/*/)
node scrapear_comentarios.js

# High concurrency + lightweight mode (~70% smaller on disk)
node scrapear_comentarios.js --input resultados/<run>/argentina_2026_01.json -c 10 --lite

# Quick sample run
node scrapear_comentarios.js --input resultados/<run>/argentina_2026_01.json --limit 10
```
- Preserves full hierarchy (`depth`, `parent_id`, `post_selftext`), uses append-only `.jsonl` checkpoints ($O(1)$ disk I/O), and streams the final JSON output.
- In `--lite` mode, comment bodies are omitted on disk and can be hydrated on demand inside the viewer (including `media_metadata` for inline images/emotes) when *Strict Offline Mode* is disabled.

### Stage 3 (Optional) — Concurrent Media Downloads
```bash
# 3a) Post images, galleries, .mp4 videos, and text .md backups -> descargas/<dataset>/master.json
node descargar_media_post.js --input resultados/<run>/argentina_2026_01.json -c 4

# 3b) Embedded images/GIFs in comments (including native Giphy token fallback) -> descargas/<dataset>/media_comments.json
node descargar_media_comments.js --input resultados/<run>/argentina_2026_01_comentarios.json -c 4
```
*(Backward-compatible alias: `descargar_contenido.js` delegates to `descargar_media_post.js`. See [Documentation/GUIA_MULTIMEDIA.md](Documentation/GUIA_MULTIMEDIA.md) for full details.)*

### Stage 4 — Consolidate Unified Dataset (`consolidar_perfiles.js`)
```bash
# Interactive mode (recommended)
node consolidar_perfiles.js

# Explicit files
node consolidar_perfiles.js --input posts.json,comments.json,descargas/<dataset>/master.json

# Filter by ART period or minimum activity threshold
node consolidar_perfiles.js --anio 2026 --mes 1 --min 2 --out perfiles_usuarios.json
```
- Uses element-by-element streaming plus **32 temporary disk partitions** (`os.tmpdir()`) and byte-offset assembly to process multi-GB datasets without hitting V8's 512 MB string limit or exhausting RAM.
- Keeps `[deleted]` / `[removed]` contributions under `es_anonimo: true` so feeds and comment trees stay intact without creating individual profile pages for deleted accounts.

### Streaming Validator (`validar_json.js`)
```bash
node validar_json.js resultados/consolidados/<run>/perfiles_usuarios.json
```

---

## 4. Offline Web Viewer (`viewer/index.html`)

Open `viewer/index.html` directly in any modern browser (`file://` or HTTP, zero bundler required — modularized across `viewer/js/*.js` and `viewer/styles/*.css`) and load your consolidated `perfiles_usuarios.json`. Every screen includes an in-app **`❓ Ayuda`** contextual guide.

| Section | Capabilities | Detailed Guide (Spanish) |
| :--- | :--- | :--- |
| **🗂️ Feed & Global Controls** | Streaming JSON loader (`>= 32 MB`) with instant **`✕ Cancel`** (`Esc`), 2-step `Armar Feed` builder with automatic JSON date-range detection (`ART UTC-3`), unified Omnibox (multi-word accent-insensitive title search + `u/` user lookup + 5-item history), 5 instant sort modes (*Newest*, *Oldest*, *Top Score*, *Most Commented*, *Most Controversial*), Google Photos-style floating month/year indicator, reconstructed comment trees with **live inline images, native Giphy GIFs & Reddit emotes**, **Strict Offline Mode (`Offline: ON/OFF`)**, and 4 visual presets (`Original`, `Editorial`, `OSINT`, `Nordic`) in Light/Dark mode. | [Documentation/GUIA_FEED.md](Documentation/GUIA_FEED.md) |
| **🕒 Subreddit Activity** | Dual dropdown view (**Daily `7×24` stacked Posts/Comments heatmaps** with 3-hour peak/valley windows and marginal totals + **Natural Calendar heatmap** auto-switching between monthly cards for `< 1 year` and 12-month yearly almanacs for `≥ 1 year`), independent Posts/Comments toggles (`posts/comments` split display), relative `min(>0)..max` scale, and hybrid filters synced with the Feed. | [Documentation/GUIA_ACTIVIDAD.md](Documentation/GUIA_ACTIVIDAD.md) |
| **👤 User Profiles** | Individual user profile card accessible from the Omnibox or any `u/author` link, live multi-subreddit checkboxes with real-time recalculation, 5 KPIs (*Total Score*, *Total Activity*, *Posts*, *Comments*, *Average Score*), active flairs, filterable timeline with parent-reply context (`parent_id`) and live inline comment media, plus smart **`← Back`** scroll restoration. | [Documentation/GUIA_PERFILES.md](Documentation/GUIA_PERFILES.md) |

---

## 5. Automated Testing & CI

All tests run 100% offline using Node.js's built-in test runner (`node:test` + `node:assert`) against synthetic fixtures (`tests/fixtures/mini_perfiles.json`):

```bash
# Run the full test suite (syntax, scrapers, media downloaders, pipeline, modular DOM/CSS/JS contract, FAQ, activity)
node tests/run_all_tests.js

# Run only suites affected by changed files
node tests/run_all_tests.js --changed
```

GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs `--changed` on pull requests and the full suite on pushes across **Node.js 20, 22, and 24**.

---

## 6. Documentation Map

- **[README.md](README.md):** Main entry point & quick start in Spanish.
- **[Documentation/GUIA_MULTIMEDIA.md](Documentation/GUIA_MULTIMEDIA.md):** Optional concurrent post & comment media downloaders (Spanish).
- **[Documentation/GUIA_FEED.md](Documentation/GUIA_FEED.md):** Feed, Omnibox, comment trees, inline media & Strict Offline Mode guide (Spanish).
- **[Documentation/GUIA_ACTIVIDAD.md](Documentation/GUIA_ACTIVIDAD.md):** Weekly `7×24` & Natural Calendar subreddit activity heatmaps guide (Spanish).
- **[Documentation/GUIA_PERFILES.md](Documentation/GUIA_PERFILES.md):** User Profiles, KPIs & timeline traceability guide (Spanish).
- **[CHANGELOG.md](CHANGELOG.md):** Chronological release history.

---

## ☕ Support the Project

If you find this toolkit useful, you can support its development here:

👉 **[https://tecito.app/old_papaya_500](https://tecito.app/old_papaya_500)**
