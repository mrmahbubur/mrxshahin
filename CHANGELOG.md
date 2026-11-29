# Changelog

All notable updates to M R S Auto Blog are recorded in this file.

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
