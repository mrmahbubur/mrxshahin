# Website Security & Structure Guide

Nov 29, 2026 · @shahin

Follow these eight steps in order for every website you build in Google AI Studio and publish through GitHub, Render or AI Studio. The two rules that prevent most damage: no secret ever lives in browser code or in a public repo, and the server, not the browser, decides who is allowed to do what.

## Core principles

- **Anything in the browser is public.** HTML, JavaScript and CSS can be read by anyone. Never trust a check that only runs there.
- **Secrets stay on the server.** API keys, database passwords and payment keys go in environment variables, never in code.
- **Verify on the server.** Payments, logins, Client ID access and form data must be checked by a backend you control.
- **Least privilege.** Every key, token and user gets only the access it needs, nothing more.
- **Assume a leak will happen.** Keep keys restricted, rotate them fast, and keep backups so recovery is quick.

## Step 1: Secrets and API keys

A leaked key is the most common and most expensive mistake in AI-built sites, because Gemini, payment and database keys can be abused within minutes.

1. List every key your site uses: Gemini/Google AI, payment, database, email, third-party APIs.
2. Move each one into an environment variable. On Render use the service's Environment tab; in AI Studio use its secrets or settings panel, not the code.
3. Read keys in code only on the server, for example `process.env.GEMINI_API_KEY`.
4. Create a `.env` file for local work and add `.env` to `.gitignore` before your first commit.
5. Create `.env.example` with the variable names only and no values, so the project is documented without leaking anything.
6. Before every push, search the project for `AIza`, `sk-`, `apiKey`, `secret`, `password` and `token`. Remove anything real.
7. Restrict each key in Google Cloud Console: limit it to the specific API it needs, and to your domain or server IP where possible. Set a usage quota and a budget alert.
8. If a key was ever committed or pasted into a public place, treat it as stolen: create a new key, delete the old one, and update your environment variables. Deleting the file from the repo does not remove it from Git history.

**Never** put keys in front-end files, in README text, in screenshots, or in chat messages.

## Step 2: Backend proxy for anything that needs a key

If your page calls the Gemini API, a payment API or a database directly from the browser, the key is exposed. Put a small server in between.

1. The browser sends a request to your own endpoint, such as `/api/generate`.
2. Your server (Node/Express on Render, or a serverless function) adds the secret key and calls the real API.
3. The server returns only the result to the browser.
4. Add **rate limiting** (for example `express-rate-limit`) so one visitor cannot drain your quota.
5. Add **input limits**: maximum text length, allowed file types and sizes.
6. Restrict **CORS** so only your own domain can call the endpoint.
7. Return generic error messages to users and keep detailed errors in server logs only.

If your AI Studio app is front-end only, ask AI Studio to add a Node/Express backend that holds the key, or move the key-using logic into a separate small server project.

## Step 3: GitHub security setup

1. Turn on two-factor authentication for your GitHub account, using an authenticator app rather than SMS.
2. Use **private** repositories for anything with client logic, pricing, or admin features. Public is fine only for pure portfolio code with no secrets.
3. In each repo go to Settings → Code security and enable: Secret scanning, Push protection, Dependabot alerts and Dependabot security updates.
4. Add a `.gitignore` that covers `.env`, `node_modules/`, build folders, logs and any exported data.
5. Protect the `main` branch (Settings → Branches): require a pull request, or at least block force pushes and deletion.
6. Work in a `dev` branch, test there, then merge into `main`. Only `main` is deployed.
7. Use SSH keys or fine-grained personal access tokens with a short expiry. Never share your password or tokens with any tool or person.
8. Review the Settings → Applications page regularly and remove any app you no longer use.
9. Do not commit client files, ID documents, spreadsheets with personal data, or database exports.

## Step 4: Deploying safely from AI Studio, GitHub and Render

1. Build and test in AI Studio, then push the code to a private GitHub repo.
2. Before publishing, run the key search from Step 1 on the exported code.
3. On Render, connect the repo, set the build and start commands, and add every secret in the Environment tab. Do not paste keys into the repo.
4. Turn on auto-deploy only for the `main` branch.
5. Check the live site over `https://` and confirm the padlock shows. Render provides free HTTPS.
6. Open the live site, press F12, and look at the Sources and Network tabs. If you can see a key anywhere, remove it and rotate it.
7. If you use a custom domain, point DNS to Render, turn on HTTPS redirect, and enable domain lock and auto-renew at your registrar.
8. Note that free Render services sleep when idle and first loads are slow. For client-facing sites, consider a paid plan.
9. For static sites on GitHub Pages: remember the whole repo is readable if it is public, and there is no server, so never place any secret in it.

## Step 5: Website hardening

**HTTPS and headers**

- Force HTTPS everywhere and redirect `http://` to `https://`.
- On a Node backend, install `helmet` (`npm i helmet`, then `app.use(helmet())`) to set secure headers automatically.
- Set these headers: `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY` (or CSP `frame-ancestors`), and `Strict-Transport-Security`.

**Input and output**

- Validate every form field on the server: type, length, allowed characters. Use a library such as `zod` or `joi`.
- Never insert user text into the page with `innerHTML`. Use `textContent`, or sanitize with DOMPurify.
- Use parameterized queries for any database. Never build queries by joining strings.
- Limit file uploads by type and size, and never serve uploaded files as executable content.

**Login and access**

- Never write your own password handling if you can avoid it. Use a trusted auth provider (Firebase Auth, Supabase Auth, Auth0) or at least `bcrypt`/`argon2` hashing.
- Keep admin pages behind real server-side login, not a hidden URL or a front-end password check.
- Add login attempt limits and session expiry. Cookies should be `HttpOnly`, `Secure` and `SameSite`.

**Dependencies**

- Run `npm audit` before each deploy and fix high-severity issues.
- Remove packages you do not use. Fewer packages means fewer holes.
- Load third-party scripts only from sources you trust, and use as few as possible.

## Step 6: Strong project structure

A clear structure keeps secrets away from public files and makes every site easy to update and hand over. Use this layout for any site with a backend:

```
project/
  public/            static files: images, favicon, robots.txt
  src/
    components/      reusable UI pieces
    pages/           one file per page or route
    utils/           helper functions
    styles/          CSS
  server/
    index.js         starts the server, sets helmet, CORS, rate limits
    routes/          API routes, for example generate.js, contact.js
    middleware/      auth checks, validation, error handling
    config.js        reads environment variables in one place
  .env               real secrets, local only, never committed
  .env.example       variable names only
  .gitignore
  package.json
  README.md          what the site does, how to run and deploy it
```

Rules to follow:

- Keep UI, logic and configuration in separate files.
- Read environment variables in one file (`config.js`) so you can see every secret the app needs.
- Name branches `main` (live) and `dev` (testing).
- Write a short README with setup steps and the list of required environment variables.
- Keep a `CHANGELOG` or clear commit messages so you can trace and undo a bad change.
- Add `robots.txt` and `sitemap.xml` for SEO, and do not list private or admin paths in `robots.txt`.

## Step 7: Accounts, backups and monitoring

1. Turn on two-factor authentication on GitHub, Render, Google, AI Studio, your domain registrar, and your email. Email is the master key to every other account.
2. Use a password manager and a unique, long password for each service. Save recovery codes offline.
3. Use a separate email address for hosting and domain accounts if you can.
4. Back up code through GitHub, and back up any database or uploaded files on a schedule (weekly at least). Store one copy outside the hosting provider.
5. Set up free uptime monitoring with UptimeRobot so you are alerted if a site goes down.
6. Set budget and usage alerts on Google Cloud and on any paid API.
7. Keep a private note listing each site, its repo, host, domain, environment variables (names only) and renewal dates.
8. Test recovery once: can you rebuild a site from the repo and your notes alone?

## Step 8: Sites with client data, Client IDs and payments

Your services site, with Client ID access and payment verification, carries the highest risk. A front-end-only build is not safe for this.

1. **Client ID access:** generate IDs on the server, make them long and random (not guessable like 1001, 1002), store them in a real database, and check them on the server for every request. Add attempt limits and lock out repeated failures.
2. **Payment verification:** never mark a payment as confirmed from the browser. Use a payment provider's webhook or API, verify the signature on the server, and update the order status only from that verified event.
3. **Payment data:** never store card numbers. Let the payment provider handle card entry.
4. **Client data:** store only what you need, in a database with access control, not in public files, repo folders, or front-end code. Encrypt sensitive fields where possible.
5. **Uploads and documents:** keep them in private storage with access links that expire, not in a public folder.
6. **Admin area:** separate login, strong password, 2FA if available, and logging of every admin action.
7. **Logs:** record logins, failed attempts and payment events, but never log passwords, full card data or secret keys.
8. **Legal pages:** add a Privacy Policy, Terms of Service and a clear contact page. State what data you collect and why.
9. **Database rules:** if you use Firebase or Supabase, write strict security rules so a user can read and write only their own records. Default open rules are a common cause of data leaks.

## Pre-launch checklist

Tick every item before you publish a site or share it with a client.

- [ ] No API keys, passwords or tokens in code, README or Git history
- [ ] `.env` is in `.gitignore`; `.env.example` has names only
- [ ] Keys are restricted in Google Cloud and have quotas and budget alerts
- [ ] Key-using calls go through a backend, with rate limiting
- [ ] Repo is private (or contains nothing sensitive); 2FA, secret scanning and Dependabot are on
- [ ] `main` branch is protected; changes go through `dev` first
- [ ] Site loads over HTTPS only; security headers are set
- [ ] All form input is validated on the server
- [ ] Payments and Client ID checks happen on the server
- [ ] `npm audit` shows no high-severity issues
- [ ] Browser F12 check: no secrets visible in Sources or Network
- [ ] Backup exists and uptime monitoring is on
- [ ] Privacy Policy, Terms and contact page are live

## Monthly maintenance

- [ ] Update dependencies and re-run `npm audit`
- [ ] Review GitHub, Render and Google account activity and connected apps
- [ ] Check API usage and billing for unusual spikes
- [ ] Rotate keys that are old or were shared with anyone
- [ ] Test a backup restore
- [ ] Check domain and SSL renewal dates
