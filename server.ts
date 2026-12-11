import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import {
  broadcastActiveAds,
  verifyAdById,
  verifyAllActiveAds,
} from './server/adsService.ts';
import {
  getAiControlStatus,
  getRecommendedIntervalMinutes,
  runAiMaintenanceAndControl,
  runAutonomousCycle,
  setAiAutopilotEnabled,
} from './server/aiController.ts';
import {
  addLog,
  claimAdminPasswordHashAtomic,
  closeDb,
  createAd,
  createManualSite,
  deleteAd,
  deletePost,
  deleteSite,
  getAdminStats,
  getDbEngine,
  getPostById,
  getPostBySlug,
  getRelatedPosts,
  getSetting,
  getThumbnailDataBySlug,
  initDb,
  listActiveAds,
  listAllAds,
  listAllPosts,
  listAllPublishedPostsForFeed,
  listLogs,
  listPostsMissingThumbnails,
  listPublishedPosts,
  listSites,
  getCategoriesWithCounts,
  getSiteById,
  recordAdClick,
  recordAdImpression,
  setPostThumbnail,
  setSetting,
  updateAd,
  updatePost,
  updateSite,
} from './server/db.ts';
import {
  getAdminPassword,
  getAllowedOrigins,
  resolveRuntimeEnvironment,
} from './server/env.ts';
import {
  emitPublicPostDeleted,
  emitPublicPostUpdated,
  subscribePublicPostEvents,
  toPublicAdPayload,
} from './server/events.ts';
import { regeneratePostContent, regeneratePostThumbnailOnly } from './server/generator.ts';
import { checkSingleSite, isCheckRunning, syncHubSitesOnly } from './server/monitor.ts';
import {
  escapeXml,
  hashPassword,
  signSessionToken,
  validateSlug,
  verifyEnvPassword,
  verifyPasswordHash,
  verifySessionToken,
} from './server/security.ts';
import { renderSeoHtmlDocument, type SeoSiteContext } from './server/seoRenderer.ts';
import { categoryToSlug, estimateReadingTime } from './server/textUtils.ts';
import { buildFallbackThumbnailPng, getThumbnailCachePath, saveThumbnailToDiskCache } from './server/thumbnails.ts';
import {
  authBootstrapSchema,
  authLoginSchema,
  booleanFlagSchema,
  checkSiteBodySchema,
  contactSubmissionSchema,
  createAdSchema,
  createSiteSchema,
  formatZodError,
  isRequestSameOrigin,
  parsePositiveIntId,
  postsQuerySchema,
  updateAdSchema,
  updatePostSchema,
  updateSiteSchema,
} from './server/validation.ts';

const RUNTIME = resolveRuntimeEnvironment();
const PORT = RUNTIME.port;
const IS_PROD = RUNTIME.isProd;
const ADMIN_PATH = RUNTIME.adminPath;
const ALLOWED_ORIGINS = getAllowedOrigins(RUNTIME.publicBaseUrl);

function isAdminHtmlRequest(reqPath: string): boolean {
  const cleanPath = reqPath.split('?')[0].replace(/\/+/g, '/').replace(/\/+$/, '') || '/';
  return cleanPath === ADMIN_PATH || cleanPath.startsWith(`${ADMIN_PATH}/`);
}

function escapeForInlineScript(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function injectAdminRouteIntoHtml(html: string): string {
  const safePathJson = escapeForInlineScript(ADMIN_PATH);
  const adminMeta = `
    <title>Admin Console – M R S Auto Blog</title>
    <meta name="robots" content="noindex, nofollow" />
    <script>window.__MRS_ADMIN_PATH__ = ${safePathJson};</script>
  `;
  return html
    .replace(/<title>[\s\S]*?<\/title>/gi, '')
    .replace(/<meta\s+[^>]*name=["'](?:description|robots)["'][^>]*>/gi, '')
    .replace(/<meta\s+[^>]*property=["']og:[^"']*["'][^>]*>/gi, '')
    .replace(/<meta\s+[^>]*name=["']twitter:[^"']*["'][^>]*>/gi, '')
    .replace(/<link\s+[^>]*rel=["']canonical["'][^>]*>/gi, '')
    .replace(/<link\s+[^>]*type=["']application\/rss\+xml["'][^>]*>/gi, '')
    .replace(/<script\s+type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi, '')
    .replace('</head>', `${adminMeta}\n  </head>`);
}

function resolveBaseUrl(req: express.Request): string {
  if (RUNTIME.publicBaseUrl) {
    return RUNTIME.publicBaseUrl;
  }
  const forwardedProto = String(req.get('x-forwarded-proto') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const proto =
    forwardedProto === 'http' || forwardedProto === 'https'
      ? forwardedProto
      : req.protocol || 'http';
  const rawHost = String(req.get('x-forwarded-host') || req.get('host') || `localhost:${PORT}`)
    .split(',')[0]
    .trim();
  const host = rawHost || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

const PUBLIC_BRAND_ASSETS: Array<{
  route: string;
  file: string;
  contentType: string;
  cacheControl: string;
}> = [
  {
    route: '/site.webmanifest',
    file: 'site.webmanifest',
    contentType: 'application/manifest+json; charset=utf-8',
    cacheControl: 'public, max-age=3600',
  },
  {
    route: '/favicon.ico',
    file: 'favicon.ico',
    contentType: 'image/x-icon',
    cacheControl: 'public, max-age=86400',
  },
  {
    route: '/favicon.svg',
    file: 'favicon.svg',
    contentType: 'image/svg+xml; charset=utf-8',
    cacheControl: 'public, max-age=86400',
  },
  {
    route: '/favicon-32x32.png',
    file: 'favicon-32x32.png',
    contentType: 'image/png',
    cacheControl: 'public, max-age=86400',
  },
  {
    route: '/apple-touch-icon.png',
    file: 'apple-touch-icon.png',
    contentType: 'image/png',
    cacheControl: 'public, max-age=86400',
  },
  {
    route: '/icon-192.png',
    file: 'icon-192.png',
    contentType: 'image/png',
    cacheControl: 'public, max-age=86400',
  },
  {
    route: '/icon-512.png',
    file: 'icon-512.png',
    contentType: 'image/png',
    cacheControl: 'public, max-age=86400',
  },
  {
    route: '/og-cover.png',
    file: 'og-cover.png',
    contentType: 'image/png',
    cacheControl: 'public, max-age=3600',
  },
];

function isMissingStaticAssetRequest(reqPath: string): boolean {
  const cleanPath = reqPath.split('?')[0].toLowerCase();
  if (
    cleanPath.startsWith('/assets/') ||
    cleanPath.startsWith('/static-data/') ||
    cleanPath.startsWith('/src/') ||
    cleanPath.startsWith('/node_modules/')
  ) {
    return true;
  }
  const ext = path.posix.extname(cleanPath);
  return Boolean(ext && ext !== '.html');
}

async function injectRouteSeoAndPreRender(
  templateHtml: string,
  reqPath: string,
  baseUrl: string
): Promise<{ html: string; status: number; canonicalUrl: string | null; robotsTag: string | null }> {
  const parsedUrl = new URL(reqPath, 'http://localhost');
  const cleanPath = parsedUrl.pathname.replace(/\/+/g, '/').replace(/\/+$/, '') || '/';
  const searchQuery = (parsedUrl.searchParams.get('q') || '').trim();
  const ext = path.posix.extname(cleanPath);
  if (ext && ext !== '.html') {
    return { html: templateHtml, status: 404, canonicalUrl: null, robotsTag: 'noindex, nofollow' };
  }

  const [categories, sites, recentPosts, rawAds] = await Promise.all([
    getCategoriesWithCounts(),
    listSites(),
    listAllPublishedPostsForFeed(20),
    listActiveAds(),
  ]);

  const totalPosts = categories.reduce((sum, item) => sum + item.count, 0);
  const lastUpdatedIso =
    recentPosts[0]?.updatedAt || recentPosts[0]?.publishedAt || new Date().toISOString();

  const ctx: SeoSiteContext = {
    baseUrl,
    routeBaseHref: '/',
    totalPosts,
    totalSites: sites.length,
    categories,
    ads: rawAds.map(toPublicAdPayload),
    lastUpdatedIso,
  };

  const cleanBase = baseUrl.replace(/\/+$/, '');
  const postMatch = cleanPath.match(/^\/post\/([a-z0-9-]+)$/i);
  if (postMatch) {
    const safeSlug = postMatch[1].toLowerCase();
    const post = await getPostBySlug(safeSlug, false);
    if (!post) {
      return { html: templateHtml, status: 404, canonicalUrl: null, robotsTag: 'noindex, nofollow' };
    }
    const related = await getRelatedPosts(post.id, post.category, 3);
    return {
      html: renderSeoHtmlDocument(templateHtml, ctx, { kind: 'post', post, related }),
      status: 200,
      canonicalUrl: `${cleanBase}/post/${post.slug}`,
      robotsTag: null,
    };
  }

  const categoryMatch = cleanPath.match(/^\/category\/([^/]+)$/i);
  if (categoryMatch) {
    let decoded = categoryMatch[1];
    try {
      decoded = decodeURIComponent(categoryMatch[1]);
    } catch {
      decoded = categoryMatch[1];
    }
    const lower = decoded.toLowerCase();
    const matched = categories.find(
      (c) => c.category.toLowerCase() === lower || categoryToSlug(c.category) === lower
    );
    if (!matched) {
      return { html: templateHtml, status: 404, canonicalUrl: null, robotsTag: 'noindex, nofollow' };
    }
    const catSlug = categoryToSlug(matched.category);
    const catFeed = await listPublishedPosts({ category: matched.category, page: 1, limit: 24 });
    return {
      html: renderSeoHtmlDocument(templateHtml, ctx, {
        kind: 'category',
        category: matched.category,
        posts: catFeed.posts,
        searchQuery,
      }),
      status: 200,
      canonicalUrl: `${cleanBase}/category/${catSlug}`,
      robotsTag: searchQuery ? 'noindex, follow' : null,
    };
  }

  if (cleanPath === '/about') {
    return {
      html: renderSeoHtmlDocument(templateHtml, ctx, { kind: 'about', posts: recentPosts }),
      status: 200,
      canonicalUrl: `${cleanBase}/about`,
      robotsTag: null,
    };
  }
  if (cleanPath === '/guides') {
    return {
      html: renderSeoHtmlDocument(templateHtml, ctx, { kind: 'guides' }),
      status: 200,
      canonicalUrl: `${cleanBase}/guides`,
      robotsTag: null,
    };
  }
  if (cleanPath === '/disclosure') {
    return {
      html: renderSeoHtmlDocument(templateHtml, ctx, { kind: 'disclosure' }),
      status: 200,
      canonicalUrl: `${cleanBase}/disclosure`,
      robotsTag: null,
    };
  }
  if (cleanPath === '/privacy') {
    return {
      html: renderSeoHtmlDocument(templateHtml, ctx, { kind: 'privacy' }),
      status: 200,
      canonicalUrl: `${cleanBase}/privacy`,
      robotsTag: null,
    };
  }
  if (cleanPath === '/terms') {
    return {
      html: renderSeoHtmlDocument(templateHtml, ctx, { kind: 'terms' }),
      status: 200,
      canonicalUrl: `${cleanBase}/terms`,
      robotsTag: null,
    };
  }
  if (cleanPath === '/contact') {
    return {
      html: renderSeoHtmlDocument(templateHtml, ctx, { kind: 'contact' }),
      status: 200,
      canonicalUrl: `${cleanBase}/contact`,
      robotsTag: null,
    };
  }
  if (cleanPath === '/') {
    return {
      html: renderSeoHtmlDocument(templateHtml, ctx, {
        kind: 'home',
        posts: recentPosts.slice(0, 9),
        searchQuery,
      }),
      status: 200,
      canonicalUrl: `${cleanBase}/`,
      robotsTag: searchQuery ? 'noindex, follow' : null,
    };
  }

  return { html: templateHtml, status: 404, canonicalUrl: null, robotsTag: 'noindex, nofollow' };
}

async function backfillMissingThumbnails(): Promise<void> {
  try {
    const missing = await listPostsMissingThumbnails();
    for (const item of missing) {
      try {
        const safeSlug = validateSlug(item.slug);
        const site = item.siteId ? await getSiteById(item.siteId) : null;
        const pngBuffer = await buildFallbackThumbnailPng(
          item.title,
          item.siteName,
          safeSlug,
          site?.themeColor
        );
        saveThumbnailToDiskCache(safeSlug, pngBuffer);
        await setPostThumbnail(item.id, `/thumbnails/${safeSlug}.png`, pngBuffer);
      } catch (err) {
        console.warn(`Thumbnail backfill skipped for post ${item.id}:`, err);
      }
    }
  } catch (err) {
    console.warn('Thumbnail startup backfill warning:', err);
  }
}

async function startServer(): Promise<void> {
  const dbEngine = await initDb();
  await backfillMissingThumbnails();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Enforce HTTPS redirect in production behind reverse proxies (excluding local checks & /health)
  if (IS_PROD) {
    app.use((req, res, next) => {
      if (req.path === '/health') {
        next();
        return;
      }
      const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
        .split(',')[0]
        .trim()
        .toLowerCase();
      const host = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
      const isLocalHost = host.startsWith('localhost') || host.startsWith('127.0.0.1');
      if (forwardedProto === 'http' && host && !isLocalHost) {
        res.redirect(301, `https://${host}${req.originalUrl}`);
        return;
      }
      next();
    });
  }

  // HTTP Security Headers via Helmet (iframe-safe for Google AI Studio preview & Google Fonts)
  app.use(
    helmet({
      xFrameOptions: false,
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      strictTransportSecurity: IS_PROD
        ? { maxAge: 31536000, includeSubDomains: true }
        : false,
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
          connectSrc: IS_PROD
            ? ["'self'", 'https://fonts.googleapis.com', 'https://fonts.gstatic.com']
            : ["'self'", 'ws:', 'wss:', 'https://fonts.googleapis.com', 'https://fonts.gstatic.com'],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: [
            "'self'",
            'https://aistudio.google.com',
            'https://*.google.com',
            'https://*.googleusercontent.com',
          ],
          upgradeInsecureRequests: null,
        },
      },
    })
  );

  app.use(express.json({ limit: '1mb' }));
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err instanceof SyntaxError && 'body' in err) {
        res.status(400).json({ error: 'Invalid JSON request body.' });
        return;
      }
      next(err);
    }
  );

  const activeSseClients = new Set<express.Response>();

  function setStrictNoCacheHeaders(res: express.Response): void {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Surrogate-Control', 'no-store');
  }

  // Health Check (minimal response with no internal details)
  app.get('/health', (_req, res) => {
    setStrictNoCacheHeaders(res);
    res.json({ status: 'ok' });
  });

  // Robots.txt permitting search and AI crawlers without disclosing hidden admin paths
  app.get('/robots.txt', (req, res) => {
    const baseUrl = resolveBaseUrl(req);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    setStrictNoCacheHeaders(res);
    res.send(
      [
        'User-agent: Googlebot',
        'Allow: /',
        '',
        'User-agent: Bingbot',
        'Allow: /',
        '',
        'User-agent: OAI-SearchBot',
        'Allow: /',
        '',
        'User-agent: PerplexityBot',
        'Allow: /',
        '',
        'User-agent: ClaudeBot',
        'Allow: /',
        '',
        'User-agent: Applebot',
        'Allow: /',
        '',
        'User-agent: *',
        'Allow: /',
        'Disallow: /api/',
        '',
        `Sitemap: ${baseUrl}/sitemap.xml`,
        '',
      ].join('\n')
    );
  });

  // Explicit Brand, Manifest & Social Asset Routing (works consistently across dev and prod)
  for (const asset of PUBLIC_BRAND_ASSETS) {
    app.get(asset.route, (_req, res) => {
      const distAssetPath = path.join(RUNTIME.distDir, asset.file);
      const publicAssetPath = path.resolve(process.cwd(), 'public', asset.file);
      const targetPath =
        IS_PROD && fs.existsSync(distAssetPath)
          ? distAssetPath
          : fs.existsSync(publicAssetPath)
            ? publicAssetPath
            : null;
      if (!targetPath) {
        res.status(404).type('text/plain').send('Asset not found');
        return;
      }
      res.setHeader('Content-Type', asset.contentType);
      res.setHeader('Cache-Control', asset.cacheControl);
      res.sendFile(targetPath);
    });
  }

  // Persistent / Cached Thumbnail Serving
  app.get('/thumbnails/:filename', async (req, res) => {
    const raw = req.params.filename;
    if (!raw.endsWith('.png')) {
      res.status(404).type('text/plain').send('Not found');
      return;
    }
    let safeSlug: string;
    try {
      safeSlug = validateSlug(raw.slice(0, -4));
    } catch {
      res.status(400).type('text/plain').send('Invalid thumbnail name');
      return;
    }

    try {
      const cachePath = getThumbnailCachePath(safeSlug);
      if (fs.existsSync(cachePath) && fs.statSync(cachePath).size > 100) {
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'public, max-age=300, must-revalidate');
        res.sendFile(cachePath);
        return;
      }

      const record = await getThumbnailDataBySlug(safeSlug);
      if (!record) {
        res.status(404).type('text/plain').send('Thumbnail not found');
        return;
      }

      let pngBuffer = record.data && record.data.length > 100 ? record.data : null;
      if (!pngBuffer) {
        pngBuffer = await buildFallbackThumbnailPng(record.title, record.siteName, safeSlug);
        await setPostThumbnail(record.id, `/thumbnails/${safeSlug}.png`, pngBuffer);
      }

      saveThumbnailToDiskCache(safeSlug, pngBuffer);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=300, must-revalidate');
      res.send(pngBuffer);
    } catch (err) {
      console.error('Thumbnail serve error:', err);
      res.status(500).type('text/plain').send('Error serving thumbnail');
    }
  });

  // RSS 2.0 Feed
  app.get('/rss.xml', async (req, res) => {
    try {
      const baseUrl = resolveBaseUrl(req);
      const posts = await listAllPublishedPostsForFeed(40);
      const itemsXml = posts
        .map((post) => {
          const link = `${baseUrl}/post/${post.slug}`;
          const thumb = `${baseUrl}/thumbnails/${post.slug}.png`;
          return `    <item>
      <title>${escapeXml(post.title)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${new Date(post.publishedAt).toUTCString()}</pubDate>
      <category>${escapeXml(post.category)}</category>
      <description>${escapeXml(post.summary)}</description>
      <enclosure url="${escapeXml(thumb)}" type="image/png" length="0" />
      <media:thumbnail url="${escapeXml(thumb)}" width="1280" height="720" />
      <media:content url="${escapeXml(thumb)}" medium="image" type="image/png" width="1280" height="720" />
    </item>`;
        })
        .join('\n');

      const latestTs = posts.length > 0 ? new Date(posts[0].updatedAt || posts[0].publishedAt).toUTCString() : new Date().toUTCString();
      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>M R S Auto Blog</title>
    <link>${escapeXml(baseUrl)}</link>
    <description>Automated editorial publication tracking updates and innovations across monitored websites.</description>
    <language>en-us</language>
    <lastBuildDate>${latestTs}</lastBuildDate>
    <atom:link href="${escapeXml(baseUrl)}/rss.xml" rel="self" type="application/rss+xml" />
${itemsXml}
  </channel>
</rss>`;

      res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
      setStrictNoCacheHeaders(res);
      res.send(xml);
    } catch (err) {
      res.status(500).send('Error generating RSS feed');
    }
  });

  // XML Sitemap
  app.get('/sitemap.xml', async (req, res) => {
    try {
      const baseUrl = resolveBaseUrl(req);
      const [posts, categories] = await Promise.all([
        listAllPublishedPostsForFeed(500),
        getCategoriesWithCounts(),
      ]);
      const latestArchiveIso =
        posts[0]?.updatedAt || posts[0]?.publishedAt || new Date().toISOString();

      const staticRoutes = [
        { path: '/', changefreq: 'hourly', priority: '1.0', lastmod: latestArchiveIso },
        { path: '/about', changefreq: 'monthly', priority: '0.6', lastmod: latestArchiveIso },
        { path: '/guides', changefreq: 'weekly', priority: '0.7', lastmod: latestArchiveIso },
        { path: '/disclosure', changefreq: 'monthly', priority: '0.5', lastmod: latestArchiveIso },
        { path: '/privacy', changefreq: 'monthly', priority: '0.4', lastmod: latestArchiveIso },
        { path: '/terms', changefreq: 'monthly', priority: '0.4', lastmod: latestArchiveIso },
        { path: '/contact', changefreq: 'monthly', priority: '0.5', lastmod: latestArchiveIso },
      ];

      const categoryRoutes = categories.map((cat) => {
        const latestInCat = posts.find(
          (p) => p.category.toLowerCase() === cat.category.toLowerCase()
        );
        return {
          path: `/category/${categoryToSlug(cat.category)}`,
          changefreq: 'daily',
          priority: '0.8',
          lastmod: latestInCat?.updatedAt || latestInCat?.publishedAt || latestArchiveIso,
        };
      });

      const urlsXml = [
        ...staticRoutes.map(
          (r) =>
            `  <url>\n    <loc>${escapeXml(`${baseUrl}${r.path}`)}</loc>\n    <lastmod>${new Date(r.lastmod).toISOString()}</lastmod>\n    <changefreq>${r.changefreq}</changefreq>\n    <priority>${r.priority}</priority>\n  </url>`
        ),
        ...categoryRoutes.map(
          (c) =>
            `  <url>\n    <loc>${escapeXml(`${baseUrl}${c.path}`)}</loc>\n    <lastmod>${new Date(c.lastmod).toISOString()}</lastmod>\n    <changefreq>${c.changefreq}</changefreq>\n    <priority>${c.priority}</priority>\n  </url>`
        ),
        ...posts.map(
          (p) =>
            `  <url>\n    <loc>${escapeXml(`${baseUrl}/post/${p.slug}`)}</loc>\n    <lastmod>${new Date(p.updatedAt).toISOString()}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>\n    <image:image>\n      <image:loc>${escapeXml(`${baseUrl}/thumbnails/${p.slug}.png`)}</image:loc>\n      <image:title>${escapeXml(p.title)}</image:title>\n    </image:image>\n  </url>`
        ),
      ].join('\n');

      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urlsXml}
</urlset>`;

      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      setStrictNoCacheHeaders(res);
      res.send(xml);
    } catch (err) {
      console.error('Sitemap generation error:', err);
      res.status(500).send('Error generating sitemap');
    }
  });

  const publicApiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 180,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.path === '/posts/stream' || req.path.startsWith('/admin'),
    message: { error: 'Too many requests, please slow down.' },
  });

  const contactLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many contact submissions. Please wait 15 minutes before trying again.' },
  });

  // Origin-restricted CORS, strict no-store caching, and rate limiting across API routes
  app.use('/api', (req, res, next) => {
    const originHeader = req.get('origin');
    if (originHeader) {
      if (!isRequestSameOrigin(req, originHeader, ALLOWED_ORIGINS)) {
        res.status(403).json({ error: 'Origin not allowed.' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    setStrictNoCacheHeaders(res);
    next();
  }, publicApiLimiter);

  // ---------------- Public Blog API ----------------

  app.get('/api/posts', async (req, res) => {
    const parsedQuery = postsQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      res.status(400).json({ error: formatZodError(parsedQuery.error) });
      return;
    }

    try {
      const { category, search, page, limit } = parsedQuery.data;

      const categories = await getCategoriesWithCounts();
      let resolvedCategory: string | undefined = undefined;
      if (category && category.toLowerCase() !== 'all') {
        const lower = category.toLowerCase();
        const matched = categories.find(
          (c) => c.category.toLowerCase() === lower || categoryToSlug(c.category) === lower
        );
        resolvedCategory = matched ? matched.category : category;
      }

      const feed = await listPublishedPosts({
        category: resolvedCategory,
        search: search || undefined,
        page,
        limit,
      });

      const publicPosts = feed.posts.map((p) => ({
        id: p.id,
        siteName: p.siteName,
        siteUrl: p.siteUrl,
        title: p.title,
        slug: p.slug,
        metaDescription: p.metaDescription,
        summary: p.summary,
        tags: p.tags,
        category: p.category,
        readingTimeMinutes: p.readingTimeMinutes,
        thumbnailUrl: p.thumbnailUrl,
        publishedAt: p.publishedAt,
        updatedAt: p.updatedAt,
      }));

      res.json({
        posts: publicPosts,
        total: feed.total,
        page: feed.page,
        totalPages: feed.totalPages,
        categories,
      });
    } catch (err) {
      console.error('Public posts list error:', err);
      res.status(500).json({ error: 'Failed to load posts' });
    }
  });

  // Real-time Server-Sent Events stream for newly published/updated public posts and active ads
  app.get('/api/posts/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write('retry: 3000\n: connected\n\n');
    activeSseClients.add(res);

    const unsubscribe = subscribePublicPostEvents((event) => {
      try {
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      } catch {
        // ignore broken pipe; cleanup fires on close
      }
    });

    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(heartbeat);
        unsubscribe();
        activeSseClients.delete(res);
      }
    }, 20000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
      activeSseClients.delete(res);
    });
  });

  app.get('/api/posts/:slug', async (req, res) => {
    try {
      const safeSlug = validateSlug(req.params.slug);
      const post = await getPostBySlug(safeSlug, false);
      if (!post) {
        res.status(404).json({ error: 'Post not found' });
        return;
      }
      const related = await getRelatedPosts(post.id, post.category, 3);
      res.json({
        post: {
          id: post.id,
          siteName: post.siteName,
          siteUrl: post.siteUrl,
          title: post.title,
          slug: post.slug,
          metaDescription: post.metaDescription,
          summary: post.summary,
          contentHtml: post.contentHtml,
          tags: post.tags,
          category: post.category,
          readingTimeMinutes: post.readingTimeMinutes,
          thumbnailUrl: post.thumbnailUrl,
          publishedAt: post.publishedAt,
          updatedAt: post.updatedAt,
        },
        related: related.map((r) => ({
          id: r.id,
          siteName: r.siteName,
          siteUrl: r.siteUrl,
          title: r.title,
          slug: r.slug,
          metaDescription: r.metaDescription,
          summary: r.summary,
          tags: r.tags,
          category: r.category,
          readingTimeMinutes: r.readingTimeMinutes,
          thumbnailUrl: r.thumbnailUrl,
          publishedAt: r.publishedAt,
          updatedAt: r.updatedAt,
        })),
      });
    } catch {
      res.status(404).json({ error: 'Post not found' });
    }
  });

  // ---------------- Public Affiliate Ads API ----------------

  const adMetricsLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 180,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests' },
  });

  app.get('/api/ads', async (_req, res) => {
    try {
      const ads = await listActiveAds();
      res.json({
        ads: ads.map(toPublicAdPayload),
      });
    } catch {
      res.status(500).json({ error: 'Failed to load advertisements' });
    }
  });

  app.post('/api/ads/:id/impression', adMetricsLimiter, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid ad ID' });
      return;
    }
    try {
      const updated = await recordAdImpression(id);
      if (!updated) {
        res.status(404).json({ error: 'Ad not found' });
        return;
      }
      res.json({ recorded: true });
    } catch (err) {
      console.error('Ad impression error:', err);
      res.status(500).json({ error: 'Failed to record impression' });
    }
  });

  app.post('/api/ads/:id/click', adMetricsLimiter, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid ad ID' });
      return;
    }
    try {
      const updated = await recordAdClick(id);
      if (!updated) {
        res.status(404).json({ error: 'Ad not found' });
        return;
      }
      res.json({ recorded: true });
    } catch (err) {
      console.error('Ad click error:', err);
      res.status(500).json({ error: 'Failed to record click' });
    }
  });

  // ---------------- Public Editorial Contact API ----------------

  app.post('/api/contact', contactLimiter, async (req, res) => {
    const parsed = contactSubmissionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    // Honeypot field for automated spam bots
    if (parsed.data.website && parsed.data.website.trim().length > 0) {
      res.status(200).json({ received: true });
      return;
    }

    try {
      const safeName = parsed.data.name.replace(/[\r\n]+/g, ' ');
      const safeSubject = parsed.data.subject.replace(/[\r\n]+/g, ' ');
      await addLog({
        level: 'info',
        action: 'contact_inquiry',
        message: `Editorial inquiry from ${safeName}: "${safeSubject}" (${parsed.data.message.length} chars)`,
      });
      res.status(201).json({ received: true });
    } catch (err) {
      console.error('Contact submission error:', err);
      res.status(500).json({ error: 'Failed to submit inquiry. Please try again later.' });
    }
  });

  // ---------------- Admin Auth & Rate-Limited API ----------------

  const adminApiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many admin requests, please slow down.' },
  });

  const adminAuthLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 15,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many authentication attempts, please wait 15 minutes.' },
  });

  app.use('/api/admin', adminApiLimiter);

  async function resolveAuthMode(): Promise<'env' | 'claimed' | 'bootstrap'> {
    if (getAdminPassword()) return 'env';
    const claimed = await getSetting('admin_password_hash');
    return claimed ? 'claimed' : 'bootstrap';
  }

  function extractBearer(req: express.Request): string | null {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) return null;
    return auth.slice(7).trim() || null;
  }

  app.get('/api/admin/auth/status', async (req, res) => {
    try {
      const mode = await resolveAuthMode();
      const token = extractBearer(req);
      const authenticated = token ? verifySessionToken(token) : false;
      res.json({ mode, authenticated });
    } catch {
      res.status(500).json({ error: 'Failed to check auth status' });
    }
  });

  app.post('/api/admin/auth/bootstrap', adminAuthLimiter, async (req, res) => {
    try {
      const mode = await resolveAuthMode();
      if (mode !== 'bootstrap') {
        res.status(403).json({ error: 'Admin password is already configured.' });
        return;
      }

      const parsed = authBootstrapSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: formatZodError(parsed.error) });
        return;
      }

      const hashed = hashPassword(parsed.data.password);
      const claimed = await claimAdminPasswordHashAtomic(hashed);
      if (!claimed) {
        res.status(403).json({ error: 'Admin password was already claimed.' });
        return;
      }

      await addLog({
        level: 'info',
        action: 'admin_bootstrap',
        message: 'Initial admin password configured via first-run setup',
      });

      const session = signSessionToken();
      res.json(session);
    } catch (err) {
      console.error('Admin bootstrap error:', err);
      res.status(500).json({ error: 'Bootstrap setup failed.' });
    }
  });

  app.post('/api/admin/auth/login', adminAuthLimiter, async (req, res) => {
    try {
      const parsed = authLoginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: formatZodError(parsed.error) });
        return;
      }

      const password = parsed.data.password;
      const envPass = getAdminPassword();
      let valid = false;

      if (envPass) {
        valid = verifyEnvPassword(password, envPass);
      } else {
        const storedHash = await getSetting('admin_password_hash');
        if (!storedHash) {
          res.status(403).json({ error: 'Admin password not initialized yet.' });
          return;
        }
        valid = verifyPasswordHash(password, storedHash);
      }

      if (!valid) {
        await addLog({
          level: 'warn',
          action: 'admin_login_failed',
          message: 'Failed admin authentication attempt',
        });
        res.status(401).json({ error: 'Invalid admin password.' });
        return;
      }

      await addLog({
        level: 'info',
        action: 'admin_login',
        message: 'Admin session authenticated',
      });

      const session = signSessionToken();
      res.json(session);
    } catch (err) {
      console.error('Admin login error:', err);
      res.status(500).json({ error: 'Authentication failed.' });
    }
  });

  const requireAdmin: express.RequestHandler = (req, res, next) => {
    const token = extractBearer(req);
    if (!token || !verifySessionToken(token)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    next();
  };

  app.get('/api/admin/dashboard', requireAdmin, async (_req, res) => {
    try {
      const [stats, sites, posts, logs, aiControl, ads] = await Promise.all([
        getAdminStats(),
        listSites(),
        listAllPosts(),
        listLogs(150),
        getAiControlStatus(),
        listAllAds(),
      ]);
      res.json({
        stats,
        sites,
        posts,
        logs,
        ads,
        checkInProgress: isCheckRunning(),
        aiControl,
      });
    } catch (err) {
      console.error('Admin dashboard error:', err);
      res.status(500).json({ error: 'Failed to load dashboard.' });
    }
  });

  app.post('/api/admin/check-now', requireAdmin, async (_req, res) => {
    try {
      const result = await runAutonomousCycle('manual');
      res.json(result);
    } catch (err) {
      console.error('Manual monitoring check error:', err);
      res.status(500).json({ error: 'Monitoring check failed.' });
    }
  });

  app.post('/api/admin/ai/run-maintenance', requireAdmin, async (_req, res) => {
    try {
      const aiControl = await runAiMaintenanceAndControl('manual');
      res.json({ aiControl });
    } catch (err) {
      console.error('AI maintenance error:', err);
      res.status(500).json({ error: 'AI maintenance failed.' });
    }
  });

  app.post('/api/admin/ai/autopilot', requireAdmin, async (req, res) => {
    const parsed = booleanFlagSchema('enabled').safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }
    try {
      const aiControl = await setAiAutopilotEnabled(Boolean(parsed.data.enabled));
      res.json({ aiControl });
    } catch (err) {
      console.error('AI autopilot toggle error:', err);
      res.status(500).json({ error: 'Failed to update AI autopilot.' });
    }
  });

  app.post('/api/admin/sync-hub', requireAdmin, async (_req, res) => {
    try {
      const result = await syncHubSitesOnly();
      res.json(result);
    } catch (err) {
      console.error('Hub sync error:', err);
      res.status(500).json({ error: 'Hub sync failed.' });
    }
  });

  app.post('/api/admin/settings/draft-mode', requireAdmin, async (req, res) => {
    const parsed = booleanFlagSchema('draftMode').safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }
    try {
      const draftMode = Boolean(parsed.data.draftMode);
      await setSetting('draft_mode', draftMode ? 'true' : 'false');
      await addLog({
        level: 'info',
        action: 'settings_updated',
        message: `Publishing mode set to ${draftMode ? 'Draft mode (review first)' : 'Auto-publish'}`,
      });
      res.json({ draftMode });
    } catch (err) {
      console.error('Draft mode setting error:', err);
      res.status(500).json({ error: 'Failed to update draft mode.' });
    }
  });

  app.post('/api/admin/sites', requireAdmin, async (req, res) => {
    const parsed = createSiteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    try {
      const site = await createManualSite({
        name: parsed.data.name,
        url: parsed.data.url,
        rssUrl: parsed.data.rssUrl ?? null,
        sitemapUrl: parsed.data.sitemapUrl ?? null,
        githubRepo: parsed.data.githubRepo ?? null,
      });

      await addLog({
        level: 'info',
        siteId: site.id,
        siteName: site.name,
        action: 'site_added',
        message: `Added monitored site "${site.name}" (${site.url})`,
      });

      res.status(201).json({ site });
    } catch (err) {
      console.error('Create site error:', err);
      res.status(400).json({ error: 'Failed to add site. Ensure URL is unique and valid.' });
    }
  });

  app.patch('/api/admin/sites/:id', requireAdmin, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid site ID' });
      return;
    }

    const parsed = updateSiteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    try {
      const patch: Record<string, unknown> = {};
      if (parsed.data.name !== undefined) patch.name = parsed.data.name;
      if (parsed.data.url !== undefined) patch.url = parsed.data.url;
      if (parsed.data.rssUrl !== undefined) patch.rssUrl = parsed.data.rssUrl;
      if (parsed.data.sitemapUrl !== undefined) patch.sitemapUrl = parsed.data.sitemapUrl;
      if (parsed.data.githubRepo !== undefined) patch.githubRepo = parsed.data.githubRepo;
      if (parsed.data.active !== undefined) patch.active = parsed.data.active;

      const site = await updateSite(id, patch);
      if (!site) {
        res.status(404).json({ error: 'Site not found' });
        return;
      }
      res.json({ site });
    } catch (err) {
      console.error('Update site error:', err);
      res.status(400).json({ error: 'Failed to update site.' });
    }
  });

  app.post('/api/admin/sites/:id/check', requireAdmin, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid site ID' });
      return;
    }

    const parsed = checkSiteBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    try {
      const result = await checkSingleSite(id, { forcePost: parsed.data.forcePost });
      res.json(result);
    } catch (err) {
      console.error('Single site check error:', err);
      res.status(500).json({ error: 'Site check failed.' });
    }
  });

  app.delete('/api/admin/sites/:id', requireAdmin, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid site ID' });
      return;
    }

    try {
      const ok = await deleteSite(id);
      if (!ok) {
        res.status(404).json({ error: 'Site not found' });
        return;
      }
      res.json({ deleted: true });
    } catch (err) {
      console.error('Delete site error:', err);
      res.status(500).json({ error: 'Failed to delete site.' });
    }
  });

  app.patch('/api/admin/posts/:id', requireAdmin, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid post ID' });
      return;
    }

    const parsed = updatePostSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    try {
      const existing = await getPostById(id);
      if (!existing) {
        res.status(404).json({ error: 'Post not found' });
        return;
      }

      const patch: Parameters<typeof updatePost>[1] = {};
      if (parsed.data.title !== undefined) patch.title = parsed.data.title;
      if (parsed.data.slug !== undefined) patch.slug = parsed.data.slug;
      if (parsed.data.metaDescription !== undefined) patch.metaDescription = parsed.data.metaDescription;
      if (parsed.data.summary !== undefined) patch.summary = parsed.data.summary;
      if (parsed.data.category !== undefined) patch.category = parsed.data.category;
      if (parsed.data.tags !== undefined) patch.tags = parsed.data.tags;
      if (parsed.data.status !== undefined) patch.status = parsed.data.status;
      if (parsed.data.contentHtml !== undefined) {
        patch.contentHtml = parsed.data.contentHtml;
        patch.readingTimeMinutes = estimateReadingTime(parsed.data.contentHtml);
      }

      const updated = await updatePost(id, patch);
      if (updated) {
        emitPublicPostUpdated(updated);
      }
      res.json({ post: updated });
    } catch (err) {
      console.error('Update post error:', err);
      res.status(400).json({ error: 'Failed to update post.' });
    }
  });

  app.post('/api/admin/posts/:id/regenerate', requireAdmin, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid post ID' });
      return;
    }

    try {
      const post = await regeneratePostContent(id);
      res.json({ post });
    } catch (err) {
      console.error('Post regeneration error:', err);
      res.status(500).json({ error: 'Post regeneration failed.' });
    }
  });

  app.post('/api/admin/posts/:id/regenerate-thumbnail', requireAdmin, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid post ID' });
      return;
    }

    try {
      const post = await regeneratePostThumbnailOnly(id);
      res.json({ post });
    } catch (err) {
      console.error('Thumbnail regeneration error:', err);
      res.status(500).json({ error: 'Thumbnail regeneration failed.' });
    }
  });

  app.delete('/api/admin/posts/:id', requireAdmin, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid post ID' });
      return;
    }

    try {
      const existing = await getPostById(id);
      const ok = await deletePost(id);
      if (!ok) {
        res.status(404).json({ error: 'Post not found' });
        return;
      }
      emitPublicPostDeleted(id, existing?.slug);
      res.json({ deleted: true });
    } catch (err) {
      console.error('Delete post error:', err);
      res.status(500).json({ error: 'Failed to delete post.' });
    }
  });

  app.post('/api/admin/ads', requireAdmin, async (req, res) => {
    const parsed = createAdSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    try {
      const data = parsed.data;
      const created = await createAd({
        slot: data.slot,
        advertiserName: data.advertiserName,
        displayDomain: data.displayDomain || data.targetUrl.hostname,
        categoryLabel: data.categoryLabel || 'Partner Offer',
        headline: data.headline,
        description: data.description || `${data.advertiserName} affiliate partner spotlight.`,
        ctaLabel: data.ctaLabel || 'Visit Offer',
        targetUrl: data.targetUrl.url,
        sortOrder: data.sortOrder,
        active: data.active,
      });

      const verified = created.active ? (await verifyAdById(created.id)).ad ?? created : created;
      if (!created.active) {
        await broadcastActiveAds();
      }

      await addLog({
        level: 'info',
        action: 'ad_created',
        message: `Added affiliate ad "${verified.advertiserName}" (${verified.slot})`,
      });
      res.status(201).json({ ad: verified });
    } catch (err) {
      console.error('Create ad error:', err);
      res.status(400).json({ error: 'Failed to create advertisement.' });
    }
  });

  app.post('/api/admin/ads/verify', requireAdmin, async (_req, res) => {
    try {
      const result = await verifyAllActiveAds(true);
      res.json(result);
    } catch (err) {
      console.error('Verify all ads error:', err);
      res.status(500).json({ error: 'Failed to verify advertisements.' });
    }
  });

  app.post('/api/admin/ads/:id/verify', requireAdmin, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid ad ID' });
      return;
    }

    try {
      const result = await verifyAdById(id);
      if (!result.ad) {
        res.status(404).json({ error: 'Advertisement not found' });
        return;
      }
      res.json(result);
    } catch (err) {
      console.error('Verify single ad error:', err);
      res.status(500).json({ error: 'Failed to verify advertisement.' });
    }
  });

  app.patch('/api/admin/ads/:id', requireAdmin, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid ad ID' });
      return;
    }

    const parsed = updateAdSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    try {
      const patch: Parameters<typeof updateAd>[1] = {};
      const data = parsed.data;
      if (data.slot !== undefined) patch.slot = data.slot;
      if (data.advertiserName !== undefined) patch.advertiserName = data.advertiserName;
      if (data.displayDomain !== undefined) patch.displayDomain = data.displayDomain;
      if (data.categoryLabel !== undefined) patch.categoryLabel = data.categoryLabel;
      if (data.headline !== undefined) patch.headline = data.headline;
      if (data.description !== undefined) patch.description = data.description;
      if (data.ctaLabel !== undefined) patch.ctaLabel = data.ctaLabel;
      if (data.targetUrl !== undefined) patch.targetUrl = data.targetUrl;
      if (data.active !== undefined) patch.active = data.active;
      if (data.sortOrder !== undefined) patch.sortOrder = data.sortOrder;

      const updated = await updateAd(id, patch);
      if (!updated) {
        res.status(404).json({ error: 'Advertisement not found' });
        return;
      }

      const shouldVerify =
        updated.active && (data.targetUrl !== undefined || data.active === true || updated.lastStatus === 'pending');
      const finalAd = shouldVerify ? (await verifyAdById(updated.id)).ad ?? updated : updated;
      if (!shouldVerify) {
        await broadcastActiveAds();
      }

      res.json({ ad: finalAd });
    } catch (err) {
      console.error('Update ad error:', err);
      res.status(400).json({ error: 'Failed to update advertisement.' });
    }
  });

  app.delete('/api/admin/ads/:id', requireAdmin, async (req, res) => {
    const id = parsePositiveIntId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid ad ID' });
      return;
    }

    try {
      const ok = await deleteAd(id);
      if (!ok) {
        res.status(404).json({ error: 'Advertisement not found' });
        return;
      }
      await broadcastActiveAds();
      res.json({ deleted: true });
    } catch (err) {
      console.error('Delete ad error:', err);
      res.status(500).json({ error: 'Failed to delete advertisement.' });
    }
  });

  // ---------------- Frontend Serving & Dynamic Post SEO ----------------

  // Normalize trailing slashes on canonical page routes cleanly (301 redirect)
  app.get('*', (req, res, next) => {
    if (
      req.path.length > 1 &&
      req.path.endsWith('/') &&
      !req.path.startsWith('/api/') &&
      !req.path.startsWith('/@') &&
      !isMissingStaticAssetRequest(req.path)
    ) {
      const trimmedPath = req.path.replace(/\/+$/, '') || '/';
      const qIndex = req.originalUrl.indexOf('?');
      const query = qIndex >= 0 ? req.originalUrl.slice(qIndex) : '';
      res.redirect(301, `${trimmedPath}${query}`);
      return;
    }
    next();
  });

  if (!IS_PROD) {
    const publicDir = path.resolve(process.cwd(), 'public');
    app.use('/static-data', express.static(path.join(publicDir, 'static-data'), { index: false }));

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);

    app.get('*', async (req, res, next) => {
      if (req.originalUrl.startsWith('/api/') || req.originalUrl.startsWith('/thumbnails/')) {
        next();
        return;
      }
      if (isMissingStaticAssetRequest(req.originalUrl)) {
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      try {
        const templatePath = path.resolve(process.cwd(), 'index.html');
        let template = fs.readFileSync(templatePath, 'utf-8');
        template = await vite.transformIndexHtml(req.originalUrl, template);

        let responseStatus = 200;
        if (isAdminHtmlRequest(req.originalUrl)) {
          template = injectAdminRouteIntoHtml(template);
          res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        } else {
          const rendered = await injectRouteSeoAndPreRender(
            template,
            req.originalUrl,
            resolveBaseUrl(req)
          );
          template = rendered.html;
          responseStatus = rendered.status;
          if (rendered.canonicalUrl) {
            res.setHeader('Link', `<${rendered.canonicalUrl}>; rel="canonical"`);
          }
          if (rendered.robotsTag) {
            res.setHeader('X-Robots-Tag', rendered.robotsTag);
          }
        }

        res.status(responseStatus).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(template);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        next(err);
      }
    });
  } else {
    const distDir = RUNTIME.distDir;
    if (!RUNTIME.hasBuiltDist) {
      console.warn('Production mode active, but dist/index.html was not found. Run "npm run build" before starting.');
    }
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        immutable: true,
        maxAge: '1y',
      })
    );
    app.use(express.static(distDir, { index: false }));

    app.get('*', async (req, res) => {
      if (isMissingStaticAssetRequest(req.originalUrl)) {
        res.status(404).type('text/plain').send('Not found');
        return;
      }
      try {
        const indexPath = path.join(distDir, 'index.html');
        let html = fs.readFileSync(indexPath, 'utf-8');
        let responseStatus = 200;

        if (isAdminHtmlRequest(req.originalUrl)) {
          html = injectAdminRouteIntoHtml(html);
          res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        } else {
          const rendered = await injectRouteSeoAndPreRender(
            html,
            req.originalUrl,
            resolveBaseUrl(req)
          );
          html = rendered.html;
          responseStatus = rendered.status;
          if (rendered.canonicalUrl) {
            res.setHeader('Link', `<${rendered.canonicalUrl}>; rel="canonical"`);
          }
          if (rendered.robotsTag) {
            res.setHeader('X-Robots-Tag', rendered.robotsTag);
          }
        }

        res
          .status(responseStatus)
          .set({
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache',
          })
          .send(html);
      } catch {
        res.status(500).type('text/plain').send('Frontend build not found. Run npm run build first.');
      }
    });
  }

  // ---------------- Autonomous Backend AI Scheduler ----------------

  let intervalHandle: ReturnType<typeof setInterval> | null = null;
  let adaptiveTimer: ReturnType<typeof setTimeout> | null = null;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let shuttingDown = false;

  const scheduleNextAdaptiveCycle = async () => {
    if (shuttingDown || RUNTIME.checkIntervalSeconds !== null) return;
    let nextMinutes = RUNTIME.checkIntervalMinutes;
    try {
      nextMinutes = await getRecommendedIntervalMinutes();
    } catch {
      nextMinutes = RUNTIME.checkIntervalMinutes;
    }
    const delayMs = Math.max(1, nextMinutes) * 60 * 1000;
    adaptiveTimer = setTimeout(async () => {
      try {
        await runAutonomousCycle('scheduler');
      } catch (err) {
        console.error('Scheduled autonomous AI cycle error:', err);
      } finally {
        void scheduleNextAdaptiveCycle();
      }
    }, delayMs);
  };

  if (RUNTIME.checkIntervalSeconds !== null) {
    const intervalSec = RUNTIME.checkIntervalSeconds;
    intervalHandle = setInterval(() => {
      runAutonomousCycle('scheduler').catch((err) => {
        console.error('Scheduled autonomous AI cycle error:', err);
      });
    }, intervalSec * 1000);
  }

  const cadenceLabel =
    RUNTIME.checkIntervalSeconds !== null
      ? `${RUNTIME.checkIntervalSeconds}s`
      : 'AI-adaptive (1-15m)';

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `M R S Auto Blog listening on http://0.0.0.0:${PORT} (mode: ${IS_PROD ? 'production' : 'development'}, DB: ${getDbEngine()}, controller: AI autonomous, cadence: ${cadenceLabel})`
    );

    // Verify active affiliate ads immediately on startup, then run hub sync & monitoring
    startupTimer = setTimeout(async () => {
      try {
        await Promise.allSettled([
          verifyAllActiveAds(false),
          runAutonomousCycle('startup'),
        ]);
      } catch (err) {
        console.error('Initial startup autonomous AI error:', err);
      } finally {
        void scheduleNextAdaptiveCycle();
      }
    }, 1500);
  });

  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down gracefully...`);

    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    if (intervalHandle) {
      clearInterval(intervalHandle);
      intervalHandle = null;
    }
    if (adaptiveTimer) {
      clearTimeout(adaptiveTimer);
      adaptiveTimer = null;
    }

    for (const sseRes of activeSseClients) {
      try {
        sseRes.end();
      } catch {
        // ignore closed streams
      }
    }
    activeSseClients.clear();

    const forceTimer = setTimeout(() => {
      console.warn('Graceful shutdown timed out; forcing exit.');
      process.exit(1);
    }, 8000);
    forceTimer.unref();

    server.close(async () => {
      try {
        await closeDb();
      } catch (err) {
        console.error('Error closing database:', err);
      } finally {
        clearTimeout(forceTimer);
        process.exit(0);
      }
    });
    server.closeIdleConnections?.();
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
