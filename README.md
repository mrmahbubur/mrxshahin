# M R S Auto Blog

An automated full-stack editorial blog platform that continuously monitors linked websites from `https://mrxshahin.ai.studio` and manually configured sites, detects meaningful updates and new releases, generates factual blog posts via Gemini (`gemini-4-hydrogen`), creates 16:9 editorial thumbnails with title overlays (`sharp`), and publishes automatically or into Draft review mode.

## Features

- **Automatic Hub Discovery**: Fetches `https://mrxshahin.ai.studio` on each monitoring run and extracts outbound links to keep monitored sites up to date.
- **Multi-Signal Website Monitoring**: Extracts page title, meta description, headings, navigation items, main text, links, images, `sitemap.xml`, RSS/Atom feeds, and optional GitHub repository commits/releases.
- **Noise-Filtered Change Detection**: Normalizes timestamps, visitor counters, cookie banners, and whitespace before hashing and diffing so trivial updates never trigger duplicate posts.
- **Gemini Authoring & 16:9 Thumbnails**: Generates grounded 800–1,500 word HTML articles (`gemini-4-hydrogen`), sanitizes all HTML before storage, and composites readable 16:9 PNG thumbnails (`/thumbnails/<slug>.png`) using Gemini image generation (`gemini-3.1-flash-lite-image`) with an automatic SVG-to-PNG fallback.
- **Persistent Storage**: Uses PostgreSQL via `DATABASE_URL` in production (including binary thumbnail storage so images survive ephemeral container redeploys) and falls back automatically to SQLite (`./data/autoblog.db`) for local development.
- **Public Blog & Real-Time Feeds**: Responsive light/dark editorial frontend showing only published blog posts with live Server-Sent Events (`/api/posts/stream`) so newly generated posts and affiliate ad placements appear on the site automatically in real time without page reloads, GitHub commits, or Render redeploys. Includes category filtering, search, pagination, table of contents, related posts, Open Graph tags, `/privacy`, `/terms`, `/contact`, `/rss.xml`, `/sitemap.xml`, `robots.txt`, and `/health`.
- **Hidden Rate-Limited Admin Console (`ADMIN_PATH`, default `/admin-mrs`)**: Password-protected dashboard (`noindex`) to add/pause/remove sites, manage and verify affiliate ad placements (with live impression/click/CTR metrics), run manual checks, toggle Draft vs. Auto-Publish mode, edit or regenerate posts/thumbnails, and inspect the Activity Log.
- **Security Hardening**: `helmet` security headers (CSP, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, production HSTS), production HTTPS redirects, origin-verified CORS, `express-rate-limit` on public, contact, and admin routes, `zod` server-side request validation, SSRF-protected outbound fetches, HTML sanitization (`sanitize-html`), and parameterized SQL queries.

## Local Setup

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Configure environment variables**

   Copy `.env.example` to `.env` and fill in your values:

   ```bash
   cp .env.example .env
   ```

   If `DATABASE_URL` is omitted locally, the server automatically creates a local SQLite database at `./data/autoblog.db`.

3. **Run in development mode**

   ```bash
   npm run dev
   ```

   The Express server with Vite middleware runs at `http://localhost:3000`.

4. **Build and run in production mode**

   ```bash
   npm run build
   npm start
   ```

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | Yes | — | Server-side Gemini API key for post and thumbnail generation. |
| `DATABASE_URL` | Production | SQLite fallback | PostgreSQL connection string (persists sites, snapshots, posts, logs, and PNG thumbnails across redeploys). |
| `ADMIN_PASSWORD` | Recommended | First-run setup | Password for the hidden admin console. If omitted on first launch, the admin route shows a one-time setup form. |
| `ADMIN_PATH` | No | `/admin-mrs` | Hidden URL path for the admin console (tagged `noindex` and omitted from `robots.txt`). |
| `SESSION_SECRET` | Recommended | Ephemeral key | HMAC secret (`>=16` chars) used to sign admin session tokens across restarts. |
| `GITHUB_TOKEN` | No | — | Optional GitHub token for higher API rate limits when monitoring GitHub repositories. |
| `CHECK_INTERVAL_MINUTES` | No | `1` | Monitoring interval in minutes for automatic real-time change detection. |
| `CHECK_INTERVAL_SECONDS` | No | — | Optional sub-minute polling interval in seconds (min `15`; overrides `CHECK_INTERVAL_MINUTES` when set). |
| `SITE_URL` | Production | Request origin | Canonical public URL (e.g. `https://blog.example.com`) used in `/rss.xml`, `/sitemap.xml`, and Open Graph meta tags. |
| `ALLOWED_ORIGINS` | No | Same-origin | Optional comma-separated list of additional trusted origins allowed by API CORS checks. |
| `PORT` | No | `3000` | HTTP port bound by the Express server (`process.env.PORT`). |

## Deploying on Render

1. **Create a PostgreSQL Database on Render**
   - In the Render Dashboard, create a new **PostgreSQL** instance.
   - Copy its **Internal Database URL** (or External URL if connecting from outside Render).

2. **Create a Web Service on Render**
   - Connect your repository to a new **Web Service** (Runtime: **Node**, Node version `>= 22`).
   - **Build Command**:
     ```bash
     npm install && npm run build
     ```
   - **Start Command**:
     ```bash
     npm start
     ```
   - **Health Check Path**: `/health`

3. **Configure Environment Variables in Render**
   Add the following under **Environment**:
   - `NODE_ENV=production`
   - `GEMINI_API_KEY=<your-gemini-api-key>`
   - `DATABASE_URL=<render-postgres-internal-url>`
   - `ADMIN_PASSWORD=<strong-admin-password>`
   - `ADMIN_PATH=/admin-mrs` (or your preferred secret path)
   - `SESSION_SECRET=<random-secret-at-least-16-chars>`
   - `SITE_URL=https://<your-service>.onrender.com`
   - `CHECK_INTERVAL_MINUTES=1`
   - `GITHUB_TOKEN=<optional-github-pat>`

4. **Verify Deployment**
   - Visit `/health` to confirm `{"status":"ok"}`.
   - New posts generated from monitored site updates are stored directly in PostgreSQL and pushed in real time to visitors via `/api/posts/stream` with no GitHub commits or Render redeploys needed.

## Deploying on GitHub Pages

M R S Auto Blog supports both GitHub Pages deployment modes out of the box:

### Option A: GitHub Actions (Recommended)
1. In your GitHub repository, open **Settings → Pages**.
2. Under **Build and deployment → Source**, select **GitHub Actions**.
3. Optionally add `GEMINI_API_KEY` (and `GITHUB_TOKEN`) under **Settings → Secrets and variables → Actions**.
4. Push to `main` (or run **Actions → Deploy to GitHub Pages → Run workflow**). The workflow configures `VITE_BASE_PATH`, exports live dispatches, 16:9 PNG thumbnails, affiliate ads, `rss.xml`, `sitemap.xml`, `robots.txt`, `404.html`, and `.nojekyll` into `dist/`.

### Option B: Deploy from a Branch (`main` → `/docs` or `/ (root)`)
A pre-built static bundle with relative asset paths and hash routing is included in `docs/` (generated via `npm run build:gh-pages`).
- Select **Deploy from a branch** → **`main`** → **`/docs`** in **Settings → Pages** (if **`/ (root)`** is selected, root `index.html` automatically redirects `.github.io` traffic to `./docs/`).
