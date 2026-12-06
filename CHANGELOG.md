# Changelog

All notable updates to M R S Auto Blog are recorded in this file.

## 2026-12-06 — Live Run-Mode Ads, Admin Controls & Action Verification

- **Real-Time Run-Mode Affiliate Ads**:
  - Added `server/adsService.ts` for concurrent, SSRF-validated affiliate URL verification (`verifySingleAdRecord`, `verifyAdById`, `verifyAllActiveAds`) and live `ads:updated` SSE broadcasts via `/api/posts/stream`.
  - Updated server startup, `POST /api/admin/ads`, `PATCH /api/admin/ads/:id`, `DELETE /api/admin/ads/:id`, `POST /api/admin/ads/verify`, and `POST /api/admin/ads/:id/verify` to verify active links immediately and push updates to connected clients.
  - Updated `HomePage`, `PostPage`, `AdminPage`, and `src/lib/paths.ts` to sync active ads over SSE in real time and preserve run-mode impression/click tracking across transient restarts.
  - Removed the legacy `test` runtime environment branch in `server/env.ts` so runtime detection relies strictly on production vs. development state.
- **Admin Ad Console Enhancements**:
  - Added Ad Performance KPI summary (Active Placements, Link Health, Total Impressions, Total Clicks, Aggregate CTR), "Verify All Links", per-ad "Verify", and a full Edit Advertisement modal.
- **Static Export & GitHub Actions**:
  - Updated `scripts/export-static.ts` to verify active ad destinations during export and preserve fallback `ads.json` data when CI runners have empty state.
  - Updated `.github/workflows/deploy.yml` to typecheck (`npm run lint`) and verify `dist/static-data/ads.json`, `dist/static-data/posts.json`, feeds, and SPA fallback artifacts before publishing.

## 2026-11-29 — Security Hardening, Validation & Legal Pages

- **HTTP Security & Transport Hardening**:
  - Added `helmet` middleware with Content Security Policy (`frame-ancestors`, font allowlists, strict object/base/form directives), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and production HSTS.
  - Added production HTTP-to-HTTPS redirect middleware behind reverse proxies.
  - Added origin-verified CORS middleware on `/api` using same-origin host checks and `ALLOWED_ORIGINS`, plus general `/api` rate limiting and strict contact form rate limiting.
  - Sanitized internal 500 error responses to avoid exposing stack or database internals while logging server errors cleanly.
- **Server-Side Input Validation**:
  - Created `server/validation.ts` with `zod` schemas validating public query parameters, contact submissions, admin authentication, site CRUD, post updates, and affiliate ad updates.
  - Standardized post update reading-time computation via `estimateReadingTime` in `server/textUtils.ts`.
- **Legal, Contact & SEO**:
  - Added `/privacy` (Privacy Policy), `/terms` (Terms of Service), and `/contact` (Editorial Contact form + publisher links) pages with footer navigation and dual Express/GitHub Pages routing.
  - Included `/privacy`, `/terms`, and `/contact` in both live and static `sitemap.xml` exports and emitted `robots.txt` without exposing hidden admin paths.
- **Editorial Text & RSS Improvements**:
  - Added `<lastBuildDate>` to live and static RSS 2.0 feeds.
  - Extracted shared `normalizeSpaces`, `countWords`, and boundary-aware title/summary truncation helpers into `server/textUtils.ts`.
