import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { verifyAllActiveAds } from '../server/adsService.ts';
import { runAutonomousCycle } from '../server/aiController.ts';
import {
  closeDb,
  getCategoriesWithCounts,
  getSiteById,
  getThumbnailDataBySlug,
  initDb,
  listActiveAds,
  listAllPublishedPostsForFeed,
  listSites,
} from '../server/db.ts';
import { escapeXml, validateSlug } from '../server/security.ts';
import {
  renderSeoHtmlDocument,
  type SeoPageInput,
  type SeoPostItem,
  type SeoSiteContext,
} from '../server/seoRenderer.ts';
import { categoryToSlug } from '../server/textUtils.ts';
import { buildFallbackThumbnailPng, getThumbnailCachePath } from '../server/thumbnails.ts';

function getArgValue(prefix: string): string | null {
  const arg = process.argv.find((item) => item.startsWith(prefix));
  return arg ? arg.slice(prefix.length).trim() : null;
}

function toSummaryItem<T extends { contentHtml?: string }>(post: T): Omit<T, 'contentHtml'> {
  const { contentHtml: _omit, ...rest } = post;
  return rest;
}

function extractRouteBaseHref(baseUrl: string): string {
  try {
    const pathname = new URL(baseUrl).pathname || '/';
    return pathname.endsWith('/') ? pathname : `${pathname}/`;
  } catch {
    return '/';
  }
}

function writePreRenderedRouteHtml(options: {
  targetDir: string;
  relativeOutputPath: string;
  routePath: string;
  baseTemplateHtml: string;
  isRelativeAssetBuild: boolean;
  ctx: SeoSiteContext;
  page: SeoPageInput;
}): void {
  const {
    targetDir,
    relativeOutputPath,
    routePath,
    baseTemplateHtml,
    isRelativeAssetBuild,
    ctx,
    page,
  } = options;

  const segments = relativeOutputPath.split('/').filter(Boolean);
  const depth = Math.max(0, segments.length - 1);
  let templateForDepth = baseTemplateHtml;
  let routeCtx = ctx;

  if (isRelativeAssetBuild) {
    const relRoot = depth === 0 ? './' : '../'.repeat(depth);
    if (depth > 0) {
      templateForDepth = baseTemplateHtml
        .replace(/(href|src|content)="\.\//g, `$1="${relRoot}`)
        .replace(
          '</head>',
          `<script>window.__MRS_STATIC_ROUTE__=${JSON.stringify(routePath)};window.__MRS_REL_ROOT__=${JSON.stringify(relRoot)};</script>\n  </head>`
        );
    }
    routeCtx = {
      ...ctx,
      routeBaseHref: relRoot,
    };
  }

  const renderedHtml = renderSeoHtmlDocument(templateForDepth, routeCtx, page);
  const outPath = path.join(targetDir, relativeOutputPath);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, renderedHtml, 'utf8');
}

async function main(): Promise<void> {
  const seedIfEmpty = process.argv.includes('--seed-if-empty');
  const syncPublic = process.argv.includes('--sync-public');
  const outDirArg = getArgValue('--out-dir=') || 'dist';
  const rawSiteUrl =
    getArgValue('--site-url=') || process.env.SITE_URL || 'https://mrs-auto-blog.github.io';
  const baseUrl = rawSiteUrl.replace(/\/+$/, '');

  const targetDir = path.resolve(process.cwd(), outDirArg);
  if (!fs.existsSync(targetDir)) {
    throw new Error(`${outDirArg}/ directory not found. Run Vite build before exporting static files.`);
  }

  await initDb();

  try {
    let posts = await listAllPublishedPostsForFeed(200);
    if (posts.length === 0 && seedIfEmpty) {
      console.log('No cached posts found; running live monitoring cycle for static export...');
      try {
        await runAutonomousCycle('startup');
      } catch (err) {
        console.warn('Live monitoring cycle completed with partial warnings:', err);
      }
      posts = await listAllPublishedPostsForFeed(200);
    }

    try {
      await verifyAllActiveAds(true);
    } catch (err) {
      console.warn('Affiliate ad link verification completed with warnings during export:', err);
    }

    const [categories, ads, sites] = await Promise.all([
      getCategoriesWithCounts(),
      listActiveAds(),
      listSites(),
    ]);

    const staticDataDir = path.join(targetDir, 'static-data');
    const staticCategoriesDir = path.join(staticDataDir, 'categories');
    const staticPostsDir = path.join(staticDataDir, 'posts');
    const thumbnailsDir = path.join(targetDir, 'thumbnails');
    fs.mkdirSync(staticDataDir, { recursive: true });
    fs.mkdirSync(staticCategoriesDir, { recursive: true });
    fs.mkdirSync(staticPostsDir, { recursive: true });
    fs.mkdirSync(thumbnailsDir, { recursive: true });

    let exportedPosts = posts.map((p) => ({
      id: p.id,
      siteId: p.siteId,
      siteName: p.siteName,
      siteUrl: p.siteUrl,
      title: p.title,
      slug: p.slug,
      metaDescription: p.metaDescription,
      summary: p.summary,
      contentHtml: p.contentHtml,
      tags: p.tags,
      category: p.category,
      status: p.status,
      readingTimeMinutes: p.readingTimeMinutes,
      thumbnailUrl: p.thumbnailUrl,
      publishedAt: p.publishedAt,
      updatedAt: p.updatedAt,
      createdAt: p.createdAt,
    }));

    let exportedCategories = categories;

    // Preserve pre-bundled static snapshot in targetDir if live CI runners hit empty scrapes
    const existingPostsFile = path.join(staticDataDir, 'posts.json');
    if (exportedPosts.length === 0 && fs.existsSync(existingPostsFile)) {
      try {
        const prebuilt = JSON.parse(fs.readFileSync(existingPostsFile, 'utf8')) as {
          posts?: typeof exportedPosts;
          categories?: typeof exportedCategories;
        };
        if (Array.isArray(prebuilt.posts) && prebuilt.posts.length > 0) {
          exportedPosts = prebuilt.posts;
          if (Array.isArray(prebuilt.categories) && prebuilt.categories.length > 0) {
            exportedCategories = prebuilt.categories;
          }
          console.log(`Preserved ${exportedPosts.length} pre-bundled static fallback post(s).`);
        }
      } catch {
        // ignore invalid pre-existing JSON
      }
    }

    const exportedAt = new Date().toISOString();
    const lastUpdatedIso =
      exportedPosts[0]?.updatedAt || exportedPosts[0]?.publishedAt || exportedAt;
    const summaryPosts = exportedPosts.map((p) => toSummaryItem(p));

    // Write full legacy bundle + split JSON payloads so initial page load avoids full contentHtml
    fs.writeFileSync(
      existingPostsFile,
      JSON.stringify({
        posts: exportedPosts,
        categories: exportedCategories,
        exportedAt,
      }),
      'utf8'
    );

    fs.writeFileSync(
      path.join(staticDataDir, 'index.json'),
      JSON.stringify({
        posts: summaryPosts,
        categories: exportedCategories,
        totalSites: sites.length,
        lastUpdated: lastUpdatedIso,
        exportedAt,
      }),
      'utf8'
    );

    for (const cat of exportedCategories) {
      const catSlug = categoryToSlug(cat.category);
      const catSummaries = summaryPosts.filter(
        (p) => p.category.toLowerCase() === cat.category.toLowerCase()
      );
      fs.writeFileSync(
        path.join(staticCategoriesDir, `${catSlug}.json`),
        JSON.stringify({
          category: cat.category,
          posts: catSummaries,
          exportedAt,
        }),
        'utf8'
      );
    }

    for (const post of exportedPosts) {
      const safeSlug = validateSlug(post.slug);
      const related = summaryPosts
        .filter((p) => p.id !== post.id)
        .sort((a, b) => {
          const aMatch = a.category === post.category ? 0 : 1;
          const bMatch = b.category === post.category ? 0 : 1;
          if (aMatch !== bMatch) return aMatch - bMatch;
          return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime();
        })
        .slice(0, 3);

      fs.writeFileSync(
        path.join(staticPostsDir, `${safeSlug}.json`),
        JSON.stringify({
          post,
          related,
          exportedAt,
        }),
        'utf8'
      );
    }

    let exportedAds = ads.map((ad) => ({
      id: ad.id,
      slot: ad.slot,
      advertiserName: ad.advertiserName,
      displayDomain: ad.displayDomain,
      categoryLabel: ad.categoryLabel,
      headline: ad.headline,
      description: ad.description,
      ctaLabel: ad.ctaLabel,
      targetUrl: ad.targetUrl,
    }));

    const existingAdsFile = path.join(staticDataDir, 'ads.json');
    if (exportedAds.length === 0 && fs.existsSync(existingAdsFile)) {
      try {
        const prebuiltAds = JSON.parse(fs.readFileSync(existingAdsFile, 'utf8')) as {
          ads?: typeof exportedAds;
        };
        if (Array.isArray(prebuiltAds.ads) && prebuiltAds.ads.length > 0) {
          exportedAds = prebuiltAds.ads;
          console.log(`Preserved ${exportedAds.length} pre-bundled static fallback ad(s).`);
        }
      } catch {
        // ignore invalid pre-existing ads JSON
      }
    } else {
      fs.writeFileSync(
        existingAdsFile,
        JSON.stringify({
          ads: exportedAds,
          exportedAt,
        }),
        'utf8'
      );
    }

    // Export 16:9 PNG thumbnails for every published post
    for (const post of posts) {
      try {
        const safeSlug = validateSlug(post.slug);
        const destPath = path.join(thumbnailsDir, `${safeSlug}.png`);
        const cachePath = getThumbnailCachePath(safeSlug);

        if (fs.existsSync(cachePath) && fs.statSync(cachePath).size > 100) {
          fs.copyFileSync(cachePath, destPath);
          continue;
        }

        const record = await getThumbnailDataBySlug(safeSlug);
        if (record?.data && record.data.length > 100) {
          fs.writeFileSync(destPath, record.data);
          continue;
        }

        const site = post.siteId ? await getSiteById(post.siteId) : null;
        const fallbackPng = await buildFallbackThumbnailPng(
          post.title,
          post.siteName,
          safeSlug,
          site?.themeColor
        );
        fs.writeFileSync(destPath, fallbackPng);
      } catch (err) {
        console.warn(`Skipped thumbnail export for ${post.slug}:`, err);
      }
    }

    // Ensure OG cover & brand icon assets exist in targetDir
    for (const staticPublicFile of [
      'og-cover.png',
      'favicon.ico',
      'favicon.svg',
      'favicon-32x32.png',
      'apple-touch-icon.png',
      'icon-192.png',
      'icon-512.png',
      'site.webmanifest',
    ]) {
      const srcPublic = path.resolve(process.cwd(), 'public', staticPublicFile);
      const destPublic = path.join(targetDir, staticPublicFile);
      if (fs.existsSync(srcPublic) && !fs.existsSync(destPublic)) {
        fs.copyFileSync(srcPublic, destPublic);
      }
    }

    if (syncPublic) {
      const publicDir = path.resolve(process.cwd(), 'public');
      fs.mkdirSync(path.join(publicDir, 'static-data'), { recursive: true });
      fs.mkdirSync(path.join(publicDir, 'thumbnails'), { recursive: true });
      fs.cpSync(staticDataDir, path.join(publicDir, 'static-data'), { recursive: true, force: true });
      fs.cpSync(thumbnailsDir, path.join(publicDir, 'thumbnails'), { recursive: true, force: true });
      console.log(`Synced split static snapshot + thumbnails into public/.`);
    }

    // Pre-render static HTML routes so search engines and AI crawlers get full content without JS
    const indexPath = path.join(targetDir, 'index.html');
    if (fs.existsSync(indexPath)) {
      const rawBuiltHtml = fs.readFileSync(indexPath, 'utf8');
      // Save un-prerendered shell as 404.html before injecting homepage SSR markup
      fs.writeFileSync(path.join(targetDir, '404.html'), rawBuiltHtml, 'utf8');

      const isRelativeAssetBuild =
        rawBuiltHtml.includes('./assets/') || rawBuiltHtml.includes('./rss.xml');
      const ctx: SeoSiteContext = {
        baseUrl,
        routeBaseHref: isRelativeAssetBuild ? './' : extractRouteBaseHref(baseUrl),
        totalPosts: exportedPosts.length,
        totalSites: sites.length,
        categories: exportedCategories,
        ads: exportedAds,
        lastUpdatedIso,
      };

      const seoPosts: SeoPostItem[] = exportedPosts;

      writePreRenderedRouteHtml({
        targetDir,
        relativeOutputPath: 'index.html',
        routePath: '/',
        baseTemplateHtml: rawBuiltHtml,
        isRelativeAssetBuild,
        ctx,
        page: { kind: 'home', posts: seoPosts.slice(0, 9) },
      });

      const trustPages: Array<{
        output: string;
        routePath: string;
        page: SeoPageInput;
      }> = [
        { output: 'about/index.html', routePath: '/about', page: { kind: 'about', posts: seoPosts } },
        { output: 'guides/index.html', routePath: '/guides', page: { kind: 'guides' } },
        { output: 'disclosure/index.html', routePath: '/disclosure', page: { kind: 'disclosure' } },
        { output: 'privacy/index.html', routePath: '/privacy', page: { kind: 'privacy' } },
        { output: 'terms/index.html', routePath: '/terms', page: { kind: 'terms' } },
        { output: 'contact/index.html', routePath: '/contact', page: { kind: 'contact' } },
      ];

      for (const tp of trustPages) {
        writePreRenderedRouteHtml({
          targetDir,
          relativeOutputPath: tp.output,
          routePath: tp.routePath,
          baseTemplateHtml: rawBuiltHtml,
          isRelativeAssetBuild,
          ctx,
          page: tp.page,
        });
      }

      for (const cat of exportedCategories) {
        const catSlug = categoryToSlug(cat.category);
        const catPosts = seoPosts.filter(
          (p) => p.category.toLowerCase() === cat.category.toLowerCase()
        );
        writePreRenderedRouteHtml({
          targetDir,
          relativeOutputPath: `category/${catSlug}/index.html`,
          routePath: `/category/${catSlug}`,
          baseTemplateHtml: rawBuiltHtml,
          isRelativeAssetBuild,
          ctx,
          page: { kind: 'category', category: cat.category, posts: catPosts },
        });
      }

      for (const post of seoPosts) {
        const safeSlug = validateSlug(post.slug);
        const related = seoPosts
          .filter((p) => p.id !== post.id)
          .sort((a, b) => {
            const aMatch = a.category === post.category ? 0 : 1;
            const bMatch = b.category === post.category ? 0 : 1;
            if (aMatch !== bMatch) return aMatch - bMatch;
            return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime();
          })
          .slice(0, 3);

        writePreRenderedRouteHtml({
          targetDir,
          relativeOutputPath: `post/${safeSlug}/index.html`,
          routePath: `/post/${safeSlug}`,
          baseTemplateHtml: rawBuiltHtml,
          isRelativeAssetBuild,
          ctx,
          page: { kind: 'post', post, related },
        });
      }
    }

    // Export RSS 2.0 Feed
    const rssItemsXml = exportedPosts
      .slice(0, 40)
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

    const latestTs = new Date(lastUpdatedIso).toUTCString();
    const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>M R S Auto Blog</title>
    <link>${escapeXml(baseUrl)}</link>
    <description>Automated editorial publication tracking updates and innovations across monitored websites.</description>
    <language>en-us</language>
    <lastBuildDate>${latestTs}</lastBuildDate>
    <atom:link href="${escapeXml(baseUrl)}/rss.xml" rel="self" type="application/rss+xml" />
${rssItemsXml}
  </channel>
</rss>`;
    fs.writeFileSync(path.join(targetDir, 'rss.xml'), rssXml, 'utf8');

    // Export XML Sitemap
    const staticRoutes = [
      { path: '/', changefreq: 'hourly', priority: '1.0', lastmod: lastUpdatedIso },
      { path: '/about', changefreq: 'monthly', priority: '0.6', lastmod: lastUpdatedIso },
      { path: '/guides', changefreq: 'weekly', priority: '0.7', lastmod: lastUpdatedIso },
      { path: '/disclosure', changefreq: 'monthly', priority: '0.5', lastmod: lastUpdatedIso },
      { path: '/privacy', changefreq: 'monthly', priority: '0.4', lastmod: lastUpdatedIso },
      { path: '/terms', changefreq: 'monthly', priority: '0.4', lastmod: lastUpdatedIso },
      { path: '/contact', changefreq: 'monthly', priority: '0.5', lastmod: lastUpdatedIso },
    ];
    const categoryRoutes = exportedCategories.map((cat) => {
      const latestInCat = exportedPosts.find(
        (p) => p.category.toLowerCase() === cat.category.toLowerCase()
      );
      return {
        path: `/category/${categoryToSlug(cat.category)}`,
        changefreq: 'daily',
        priority: '0.8',
        lastmod: latestInCat?.updatedAt || latestInCat?.publishedAt || lastUpdatedIso,
      };
    });

    const sitemapUrls = [
      ...staticRoutes.map(
        (r) =>
          `  <url>\n    <loc>${escapeXml(`${baseUrl}${r.path}`)}</loc>\n    <lastmod>${new Date(r.lastmod).toISOString()}</lastmod>\n    <changefreq>${r.changefreq}</changefreq>\n    <priority>${r.priority}</priority>\n  </url>`
      ),
      ...categoryRoutes.map(
        (c) =>
          `  <url>\n    <loc>${escapeXml(`${baseUrl}${c.path}`)}</loc>\n    <lastmod>${new Date(c.lastmod).toISOString()}</lastmod>\n    <changefreq>${c.changefreq}</changefreq>\n    <priority>${c.priority}</priority>\n  </url>`
      ),
      ...exportedPosts.map(
        (p) =>
          `  <url>\n    <loc>${escapeXml(`${baseUrl}/post/${p.slug}`)}</loc>\n    <lastmod>${new Date(p.updatedAt).toISOString()}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>\n    <image:image>\n      <image:loc>${escapeXml(`${baseUrl}/thumbnails/${p.slug}.png`)}</image:loc>\n      <image:title>${escapeXml(p.title)}</image:title>\n    </image:image>\n  </url>`
      ),
    ].join('\n');

    const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${sitemapUrls}
</urlset>`;
    fs.writeFileSync(path.join(targetDir, 'sitemap.xml'), sitemapXml, 'utf8');

    // Export robots.txt permitting search and AI crawlers without listing private/admin paths
    const robotsTxt = [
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
    ].join('\n');
    fs.writeFileSync(path.join(targetDir, 'robots.txt'), robotsTxt, 'utf8');

    fs.writeFileSync(path.join(targetDir, '.nojekyll'), '', 'utf8');

    console.log(
      `Static export complete: ${exportedPosts.length} post(s), ${exportedCategories.length} categories, ${exportedAds.length} ad(s), pre-rendered HTML routes, split static JSON, thumbnails, rss.xml, sitemap.xml, robots.txt, 404.html, and .nojekyll written to ${outDirArg}/.`
    );
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error('Static export failed:', err);
  process.exit(1);
});
