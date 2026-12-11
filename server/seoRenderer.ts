import {
  categoryToSlug,
  countWords,
  escapeHtmlText,
  extractPlainText,
  formatMetaDescription,
  truncateAtWordBoundary,
} from './textUtils.ts';
import type { PublicAd } from './types.ts';

export interface SeoCategoryCount {
  category: string;
  count: number;
}

export interface SeoPostItem {
  id: number;
  siteName: string;
  siteUrl: string;
  title: string;
  slug: string;
  metaDescription: string;
  summary: string;
  contentHtml?: string;
  tags: string[];
  category: string;
  readingTimeMinutes: number;
  thumbnailUrl: string;
  publishedAt: string;
  updatedAt: string;
}

export interface SeoSiteContext {
  baseUrl: string;
  routeBaseHref?: string;
  totalPosts: number;
  totalSites: number;
  categories: SeoCategoryCount[];
  ads: PublicAd[];
  lastUpdatedIso: string;
}

export type SeoPageInput =
  | { kind: 'home'; posts: SeoPostItem[]; searchQuery?: string }
  | { kind: 'category'; category: string; posts: SeoPostItem[]; searchQuery?: string }
  | { kind: 'post'; post: SeoPostItem; related: SeoPostItem[] }
  | { kind: 'about'; posts: SeoPostItem[] }
  | { kind: 'contact' }
  | { kind: 'privacy' }
  | { kind: 'terms' }
  | { kind: 'disclosure' }
  | { kind: 'guides' };

const OWNER_HUB_URL = 'https://mrxshahin.ai.studio';
const SITE_NAME = 'M R S Auto Blog';

function escapeAttr(val: string): string {
  return escapeHtmlText(val);
}

function formatReadableDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

function formatTitleWithBrand(rawTitle: string, suffix = ` – ${SITE_NAME}`, maxLen = 60): string {
  const normalized = rawTitle.trim().replace(/\s+/g, ' ');
  const withoutExistingSuffix = normalized.endsWith(suffix)
    ? normalized.slice(0, -suffix.length).trim()
    : normalized;
  const combined = `${withoutExistingSuffix}${suffix}`;
  if (combined.length <= maxLen) return combined;
  const budget = Math.max(24, maxLen - suffix.length);
  const clipped = truncateAtWordBoundary(withoutExistingSuffix, budget);
  return `${clipped || withoutExistingSuffix.slice(0, budget).trim()}${suffix}`;
}

function fitMetaDescription(raw: string): string {
  const formatted = formatMetaDescription(raw, 158);
  if (formatted.length >= 115) return formatted;
  const suffix = ' Read grounded website updates, release summaries, and guides on M R S Auto Blog.';
  const base = formatted ? `${formatted.replace(/\.+$/, '')}.` : `${SITE_NAME}.`;
  return formatMetaDescription(`${base}${suffix}`, 158);
}

function resolveRouteHref(ctx: SeoSiteContext, routePath: string): string {
  const prefix = ctx.routeBaseHref || '/';
  const clean = routePath.startsWith('/') ? routePath.slice(1) : routePath;
  if (prefix === './') {
    return clean ? `./${clean}` : './';
  }
  const normalizedPrefix = prefix.endsWith('/') ? prefix : `${prefix}/`;
  return `${normalizedPrefix}${clean}`;
}

function resolveAbsoluteUrl(baseUrl: string, routePath: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = routePath.startsWith('/') ? routePath : `/${routePath}`;
  return cleanPath === '/' ? `${cleanBase}/` : `${cleanBase}${cleanPath}`;
}

function buildPageHeaderHtml(ctx: SeoSiteContext, activeRoute: string): string {
  const navLinks = [
    { label: 'Dispatches', path: '/' },
    { label: 'Guides Template', path: '/guides' },
    { label: 'About', path: '/about' },
    { label: 'Disclosure', path: '/disclosure' },
    { label: 'Contact', path: '/contact' },
  ];

  const linksHtml = navLinks
    .map((item) => {
      const aria = activeRoute === item.path ? ' aria-current="page"' : '';
      return `<a href="${escapeAttr(resolveRouteHref(ctx, item.path))}"${aria} class="hover:text-zinc-900 dark:hover:text-zinc-100">${escapeHtmlText(item.label)}</a>`;
    })
    .join('\n          ');

  return `<header class="border-b border-zinc-200 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-[#0B0E14]">
      <div class="mx-auto flex max-w-6xl items-center justify-between gap-6 px-4 sm:px-6 h-16">
        <a href="${escapeAttr(resolveRouteHref(ctx, '/'))}" class="font-display text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">${SITE_NAME}</a>
        <nav aria-label="Main navigation" class="flex flex-wrap items-center gap-5 text-sm font-medium text-zinc-600 dark:text-zinc-400">
          ${linksHtml}
          <a href="${escapeAttr(resolveRouteHref(ctx, '/rss.xml'))}" class="hover:text-zinc-900 dark:hover:text-zinc-100">RSS Feed</a>
        </nav>
      </div>
    </header>`;
}

function buildPageFooterHtml(ctx: SeoSiteContext): string {
  const footerLinks = [
    { label: 'Latest Dispatches', path: '/' },
    { label: 'About', path: '/about' },
    { label: 'Guides Template', path: '/guides' },
    { label: 'Affiliate Disclosure', path: '/disclosure' },
    { label: 'Privacy Policy', path: '/privacy' },
    { label: 'Terms', path: '/terms' },
    { label: 'Contact', path: '/contact' },
  ];

  return `<footer class="border-t border-zinc-200 dark:border-zinc-800 bg-[#FAF9F6] dark:bg-[#0B0E14]">
      <div class="mx-auto max-w-6xl px-4 sm:px-6 py-10 text-zinc-600 dark:text-zinc-400 space-y-6">
        <div class="flex flex-col md:flex-row md:items-start md:justify-between gap-6">
          <div class="max-w-lg space-y-2">
            <p class="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">${SITE_NAME}</p>
            <p class="text-sm leading-relaxed">Independent editorial publication tracking ${ctx.totalPosts} published dispatches across ${ctx.categories.length} topic labels and ${ctx.totalSites} monitored sources.</p>
            <p class="text-xs"><a href="${OWNER_HUB_URL}" target="_blank" rel="noopener noreferrer" class="text-blue-700 dark:text-blue-400 hover:underline">M R S Publisher Hub (${OWNER_HUB_URL.replace(/^https?:\/\//, '')})</a></p>
          </div>
          <nav aria-label="Footer navigation" class="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
            ${footerLinks
              .map(
                (item) =>
                  `<a href="${escapeAttr(resolveRouteHref(ctx, item.path))}" class="hover:text-zinc-950 dark:hover:text-white">${escapeHtmlText(item.label)}</a>`
              )
              .join('\n            ')}
          </nav>
        </div>
        <div class="border-t border-zinc-200/80 dark:border-zinc-800/80 pt-4 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <p>${SITE_NAME} · Dispatches grounded in live source snapshots.</p>
          <p>Last archive update: <time datetime="${escapeAttr(ctx.lastUpdatedIso)}">${escapeHtmlText(formatReadableDate(ctx.lastUpdatedIso))}</time></p>
        </div>
      </div>
    </footer>`;
}

function buildPartnerBlockHtml(ctx: SeoSiteContext, ads: PublicAd[]): string {
  if (ads.length === 0) return '';
  const items = ads
    .map(
      (ad) => `<aside aria-label="${escapeAttr(`Sponsored partner: ${ad.advertiserName}`)}" class="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#131822] p-5 space-y-2">
        <p class="text-xs uppercase tracking-wider text-zinc-500">Sponsored Partner · <a href="${escapeAttr(resolveRouteHref(ctx, '/disclosure'))}" class="underline">Affiliate Disclosure</a> · ${escapeHtmlText(ad.displayDomain)}</p>
        <h3 class="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-50"><a href="${escapeAttr(ad.targetUrl)}" target="_blank" rel="sponsored noopener">${escapeHtmlText(ad.headline)}</a></h3>
        <p class="text-sm text-zinc-600 dark:text-zinc-300">${escapeHtmlText(ad.description)}</p>
        <p class="text-xs font-medium"><a href="${escapeAttr(ad.targetUrl)}" target="_blank" rel="sponsored noopener">${escapeHtmlText(ad.ctaLabel)} (${escapeHtmlText(ad.advertiserName)})</a></p>
      </aside>`
    )
    .join('\n');
  return `<section aria-label="Partner Recommendations" class="space-y-4">${items}</section>`;
}

function buildCategoryLinksHtml(ctx: SeoSiteContext, activeCategory?: string): string {
  const allLink = `<a href="${escapeAttr(resolveRouteHref(ctx, '/'))}" class="px-3 py-1.5 text-xs font-medium rounded-lg">${activeCategory ? 'All Dispatches' : '<strong>All Dispatches</strong>'} (${ctx.totalPosts})</a>`;
  const catLinks = ctx.categories
    .map((cat) => {
      const href = resolveRouteHref(ctx, `/category/${categoryToSlug(cat.category)}`);
      const isCurrent = activeCategory && activeCategory.toLowerCase() === cat.category.toLowerCase();
      return `<a href="${escapeAttr(href)}"${isCurrent ? ' aria-current="page"' : ''} class="px-3 py-1.5 text-xs font-medium rounded-lg">${escapeHtmlText(cat.category)} (${cat.count})</a>`;
    })
    .join('\n        ');

  return `<nav aria-label="Topic categories" class="flex flex-wrap items-center gap-2 border-b border-zinc-200 dark:border-zinc-800 pb-4">
        ${allLink}
        ${catLinks}
      </nav>`;
}

function buildPostCardHtml(ctx: SeoSiteContext, post: SeoPostItem, eager = false): string {
  const postHref = resolveRouteHref(ctx, `/post/${post.slug}`);
  const catHref = resolveRouteHref(ctx, `/category/${categoryToSlug(post.category)}`);
  const thumbSrc = resolveRouteHref(ctx, post.thumbnailUrl);

  return `<article class="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#131822] overflow-hidden">
          <a href="${escapeAttr(postHref)}">
            <img src="${escapeAttr(thumbSrc)}" alt="${escapeAttr(post.title)}" width="1280" height="720" loading="${eager ? 'eager' : 'lazy'}" class="aspect-video w-full object-cover" />
          </a>
          <div class="p-5 space-y-2.5">
            <div class="text-xs text-zinc-500">
              <a href="${escapeAttr(catHref)}" class="text-blue-700 font-medium">${escapeHtmlText(post.category)}</a> ·
              <time datetime="${escapeAttr(post.publishedAt)}">${escapeHtmlText(formatReadableDate(post.publishedAt))}</time> ·
              <span>${post.readingTimeMinutes} min read</span>
            </div>
            <h2 class="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-50">
              <a href="${escapeAttr(postHref)}">${escapeHtmlText(post.title)}</a>
            </h2>
            <p class="text-sm text-zinc-600 dark:text-zinc-300">${escapeHtmlText(post.summary)}</p>
            <p class="text-xs font-medium"><a href="${escapeAttr(postHref)}">Read full dispatch: ${escapeHtmlText(post.title)}</a></p>
          </div>
        </article>`;
}

function buildCategoryInsightsHtml(ctx: SeoSiteContext, category: string, catPosts: SeoPostItem[]): string {
  const siteNames = Array.from(new Set(catPosts.map((p) => p.siteName))).slice(0, 6);
  const latestUpdate = catPosts[0]?.updatedAt || ctx.lastUpdatedIso;
  const rowsHtml = catPosts
    .slice(0, 8)
    .map(
      (p) => `<tr>
          <td class="py-2 pr-4"><a href="${escapeAttr(resolveRouteHref(ctx, `/post/${p.slug}`))}" class="text-blue-700 hover:underline">${escapeHtmlText(p.title)}</a></td>
          <td class="py-2 pr-4">${escapeHtmlText(p.siteName)}</td>
          <td class="py-2 pr-4">${p.readingTimeMinutes} min</td>
          <td class="py-2"><time datetime="${escapeAttr(p.updatedAt)}">${escapeHtmlText(formatReadableDate(p.updatedAt))}</time></td>
        </tr>`
    )
    .join('\n');

  return `<section class="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#131822] p-6 space-y-5">
        <div class="space-y-2">
          <p class="text-sm text-zinc-700 dark:text-zinc-300 leading-relaxed">
            This archive tracks ${catPosts.length} verified ${catPosts.length === 1 ? 'dispatch' : 'dispatches'} in <strong>${escapeHtmlText(category)}</strong>${siteNames.length > 0 ? ` covering ${escapeHtmlText(siteNames.join(', '))}` : ''}. Every entry is derived directly from live source pages, feeds, or release notes and shows its observed update date.
          </p>
          <p class="text-xs text-zinc-500">Last updated: <time datetime="${escapeAttr(latestUpdate)}">${escapeHtmlText(formatReadableDate(latestUpdate))}</time> · ${catPosts.length} total articles</p>
        </div>

        <div class="space-y-1.5">
          <h2 class="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">Who this section is for &amp; how to evaluate entries</h2>
          <p class="text-sm text-zinc-600 dark:text-zinc-300">Readers comparing software capabilities, release updates, and documented platform features in ${escapeHtmlText(category)} can review the table below or open each full dispatch to inspect its cited external website.</p>
          <p class="text-xs text-zinc-500">[ADD YOUR OWN EXPERIENCE HERE: Optional editorial overview or hands-on buying guidance for ${escapeHtmlText(category)}]</p>
        </div>

        <div class="overflow-x-auto">
          <table class="w-full text-left text-xs border-collapse">
            <thead>
              <tr class="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
                <th class="py-2 pr-4 font-semibold">Dispatch</th>
                <th class="py-2 pr-4 font-semibold">Monitored Source</th>
                <th class="py-2 pr-4 font-semibold">Reading Time</th>
                <th class="py-2 font-semibold">Last Updated</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-zinc-200/70 dark:divide-zinc-800/70">
              ${rowsHtml}
            </tbody>
          </table>
        </div>

        <div class="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
          <h2 class="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">Frequently Asked Questions</h2>
          <div class="space-y-2 text-sm">
            <div>
              <h3 class="font-semibold text-zinc-900 dark:text-zinc-100">How are ${escapeHtmlText(category)} dispatches created?</h3>
              <p class="text-zinc-600 dark:text-zinc-300">Dispatches are generated from live source snapshots, RSS/Atom feeds, sitemaps, and public repository notes when meaningful changes occur.</p>
            </div>
            <div>
              <h3 class="font-semibold text-zinc-900 dark:text-zinc-100">How often is this topic archive updated?</h3>
              <p class="text-zinc-600 dark:text-zinc-300">Counts and timestamps reflect live database records; the latest update in ${escapeHtmlText(category)} was recorded on ${escapeHtmlText(formatReadableDate(latestUpdate))}.</p>
            </div>
          </div>
        </div>
      </section>`;
}

function buildTrustBodyHtml(ctx: SeoSiteContext, page: Exclude<SeoPageInput, { kind: 'home' | 'category' | 'post' }>): string {
  if (page.kind === 'about') {
    const categoryNames = ctx.categories.map((c) => `${c.category} (${c.count})`).join(', ');
    return `<article class="mx-auto max-w-4xl px-4 sm:px-6 py-10 space-y-6">
        <header class="space-y-2 border-b border-zinc-200 dark:border-zinc-800 pb-5">
          <p class="text-xs font-semibold uppercase tracking-wider text-blue-700">About This Publication</p>
          <h1 class="font-display text-3xl sm:text-4xl font-bold text-zinc-900 dark:text-zinc-50">About ${SITE_NAME}</h1>
          <p class="text-sm text-zinc-500">Last updated: <time datetime="${escapeAttr(ctx.lastUpdatedIso)}">${escapeHtmlText(formatReadableDate(ctx.lastUpdatedIso))}</time></p>
        </header>
        <section class="space-y-3">
          <h2 class="font-display text-xl font-semibold">Who runs ${SITE_NAME} &amp; why it exists</h2>
          <p class="text-sm leading-relaxed">${SITE_NAME} is an editorial monitoring publication connected to the M R S project hub (<a href="${OWNER_HUB_URL}" target="_blank" rel="noopener noreferrer" class="text-blue-700 underline">mrxshahin.ai.studio</a>). It tracks ${ctx.totalSites} monitored websites and feeds, turning real product releases, web platform updates, and documented changes into readable dispatches.</p>
          <p class="text-sm leading-relaxed">At this build, the archive contains ${ctx.totalPosts} published dispatches organized across ${ctx.categories.length} categories: ${escapeHtmlText(categoryNames)}.</p>
        </section>
        <section class="space-y-3">
          <h2 class="font-display text-xl font-semibold">Editorial verification standards</h2>
          <p class="text-sm leading-relaxed">Dispatches rely exclusively on observed live website signals, RSS feeds, sitemaps, and public repository releases. We do not publish invented user reviews, synthetic star ratings, or fabricated metrics. Outbound partner placements are disclosed on our <a href="${escapeAttr(resolveRouteHref(ctx, '/disclosure'))}" class="text-blue-700 underline">Affiliate Disclosure page</a>.</p>
          <p class="text-sm text-zinc-600 dark:text-zinc-400">[ADD YOUR OWN EXPERIENCE HERE: Owner bio, editorial background, and direct editorial email if desired.]</p>
        </section>
      </article>`;
  }

  if (page.kind === 'disclosure') {
    return `<article class="mx-auto max-w-4xl px-4 sm:px-6 py-10 space-y-6">
        <header class="space-y-2 border-b border-zinc-200 dark:border-zinc-800 pb-5">
          <p class="text-xs font-semibold uppercase tracking-wider text-blue-700">Advertising &amp; Partnerships</p>
          <h1 class="font-display text-3xl sm:text-4xl font-bold text-zinc-900 dark:text-zinc-50">Affiliate &amp; Advertising Disclosure</h1>
          <p class="text-sm text-zinc-500">Last updated: <time datetime="${escapeAttr(ctx.lastUpdatedIso)}">${escapeHtmlText(formatReadableDate(ctx.lastUpdatedIso))}</time></p>
        </header>
        <section class="space-y-3 text-sm leading-relaxed">
          <h2 class="font-display text-xl font-semibold">How sponsored &amp; affiliate placements work</h2>
          <p>${SITE_NAME} displays clearly labeled sponsored partner units alongside editorial coverage. Clicking a sponsored affiliate link may earn the publication a referral commission from partner networks such as Mitgo/Admitad at no extra cost to you.</p>
          <p>All outbound affiliate and advertising links use <code>rel="sponsored noopener"</code> and include a visible Sponsored label with a link back to this disclosure. Active partner units currently number ${ctx.ads.length}.</p>
        </section>
        ${buildPartnerBlockHtml(ctx, ctx.ads)}
      </article>`;
  }

  if (page.kind === 'guides') {
    return `<article class="mx-auto max-w-4xl px-4 sm:px-6 py-10 space-y-6">
        <header class="space-y-2 border-b border-zinc-200 dark:border-zinc-800 pb-5">
          <p class="text-xs font-semibold uppercase tracking-wider text-blue-700">Guides Section Template</p>
          <h1 class="font-display text-3xl sm:text-4xl font-bold text-zinc-900 dark:text-zinc-50">[GUIDE TITLE: Clear How-To or Buyer Comparison]</h1>
          <p class="text-sm text-zinc-500">Author: [AUTHOR NAME] · Published: [YYYY-MM-DD] · Last updated: [YYYY-MM-DD]</p>
        </header>
        <section class="space-y-2">
          <h2 class="font-display text-xl font-semibold">Direct Answer</h2>
          <p class="text-sm leading-relaxed">[DIRECT 2 TO 3 SENTENCE ANSWER SUMMARIZING THE RECOMMENDATION AND WHO IT FITS BEST.]</p>
        </section>
        <section class="space-y-2">
          <h2 class="font-display text-xl font-semibold">Step-by-Step Instructions</h2>
          <ol class="list-decimal pl-5 space-y-1.5 text-sm">
            <li>[STEP 1: ADD VERIFIED ACTIONABLE STEP AND YOUR OWN PHOTO OR SCREENSHOT]</li>
            <li>[STEP 2: ADD YOUR OWN EXPERIENCE HERE]</li>
            <li>[STEP 3: VERIFY RESULT AND LINK RELATED SOURCES]</li>
          </ol>
        </section>
        <section class="space-y-2">
          <h2 class="font-display text-xl font-semibold">Comparison Summary</h2>
          <p class="text-xs text-zinc-500">[ADD YOUR OWN COMPARISON ROWS USING REAL SPECS, PRICING, AND DATES]</p>
        </section>
      </article>`;
  }

  if (page.kind === 'contact') {
    return `<article class="mx-auto max-w-4xl px-4 sm:px-6 py-10 space-y-6">
        <header class="space-y-2 border-b border-zinc-200 dark:border-zinc-800 pb-5">
          <p class="text-xs font-semibold uppercase tracking-wider text-blue-700">Editorial &amp; Technical Desk</p>
          <h1 class="font-display text-3xl sm:text-4xl font-bold text-zinc-900 dark:text-zinc-50">Contact ${SITE_NAME}</h1>
        </header>
        <section class="space-y-3 text-sm leading-relaxed">
          <h2 class="font-display text-xl font-semibold">Reach the editorial desk</h2>
          <p>To submit a site correction, request removal of a domain summary, or discuss partnerships, use the interactive contact form on the live site or reach us via the main M R S hub at <a href="${OWNER_HUB_URL}" target="_blank" rel="noopener noreferrer" class="text-blue-700 underline">mrxshahin.ai.studio</a>.</p>
          <p class="text-xs text-zinc-500">Public editorial email placeholder: [ADD PUBLIC CONTACT EMAIL HERE IF USING DIRECT MAILTO]</p>
        </section>
      </article>`;
  }

  if (page.kind === 'privacy') {
    return `<article class="mx-auto max-w-4xl px-4 sm:px-6 py-10 space-y-5">
        <header class="space-y-2 border-b border-zinc-200 dark:border-zinc-800 pb-5">
          <p class="text-xs font-semibold uppercase tracking-wider text-blue-700">Privacy &amp; Data Handling</p>
          <h1 class="font-display text-3xl sm:text-4xl font-bold text-zinc-900 dark:text-zinc-50">Privacy Policy</h1>
          <p class="text-sm text-zinc-500">Last updated: <time datetime="${escapeAttr(ctx.lastUpdatedIso)}">${escapeHtmlText(formatReadableDate(ctx.lastUpdatedIso))}</time></p>
        </header>
        <section class="space-y-2 text-sm leading-relaxed">
          <h2 class="font-display text-xl font-semibold">Overview &amp; Data Minimization</h2>
          <p>${SITE_NAME} does not require reader accounts, sets no behavioral advertising cookies, and processes contact inquiries and short-lived rate-limit telemetry solely to serve the publication safely. Outbound partner links are disclosed on our <a href="${escapeAttr(resolveRouteHref(ctx, '/disclosure'))}" class="text-blue-700 underline">Affiliate Disclosure page</a>.</p>
        </section>
      </article>`;
  }

  return `<article class="mx-auto max-w-4xl px-4 sm:px-6 py-10 space-y-5">
      <header class="space-y-2 border-b border-zinc-200 dark:border-zinc-800 pb-5">
        <p class="text-xs font-semibold uppercase tracking-wider text-blue-700">Publication Guidelines</p>
        <h1 class="font-display text-3xl sm:text-4xl font-bold text-zinc-900 dark:text-zinc-50">Terms of Service</h1>
        <p class="text-sm text-zinc-500">Last updated: <time datetime="${escapeAttr(ctx.lastUpdatedIso)}">${escapeHtmlText(formatReadableDate(ctx.lastUpdatedIso))}</time></p>
      </header>
      <section class="space-y-2 text-sm leading-relaxed">
        <h2 class="font-display text-xl font-semibold">Editorial Attribution &amp; Acceptable Use</h2>
        <p>${SITE_NAME} publishes informational summaries citing monitored external websites. Partner links carry <code>rel="sponsored noopener"</code> and may earn referral commissions as described in our <a href="${escapeAttr(resolveRouteHref(ctx, '/disclosure'))}" class="text-blue-700 underline">Affiliate Disclosure</a>.</p>
      </section>
    </article>`;
}

export function renderSeoHtmlDocument(
  templateHtml: string,
  ctx: SeoSiteContext,
  page: SeoPageInput
): string {
  const homeUrl = resolveAbsoluteUrl(ctx.baseUrl, '/');
  const orgId = `${homeUrl}#organization`;
  const websiteId = `${homeUrl}#website`;
  const defaultSocialImage = resolveAbsoluteUrl(ctx.baseUrl, '/og-cover.png');

  let title = `${SITE_NAME} – Website Updates & Tech Dispatches`;
  let description = fitMetaDescription(
    `Editorial archive tracking ${ctx.totalPosts} verified dispatches across ${ctx.categories.length} topics including AI features, software apps, streaming, and guides.`
  );
  let canonicalUrl = homeUrl;
  let ogType: 'website' | 'article' = 'website';
  let ogImage = defaultSocialImage;
  let ogImageAlt = `${SITE_NAME} – Website Updates & Tech Dispatches`;
  let imageWidth = '1200';
  let imageHeight = '630';
  let activeRoute = '/';
  let robotsContent =
    'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
  let articleMetaTags = '';
  let ldObjects: Array<Record<string, unknown>> = [];
  let mainHtml = '';

  const organizationSchema = {
    '@type': 'Organization',
    '@id': orgId,
    name: SITE_NAME,
    url: homeUrl,
    sameAs: [OWNER_HUB_URL],
    logo: {
      '@type': 'ImageObject',
      url: defaultSocialImage,
      width: 1200,
      height: 630,
    },
  };

  const websiteSchema = {
    '@type': 'WebSite',
    '@id': websiteId,
    name: SITE_NAME,
    url: homeUrl,
    inLanguage: 'en-US',
    publisher: { '@id': orgId },
    potentialAction: {
      '@type': 'SearchAction',
      target: `${homeUrl}?q={search_term_string}`,
      'query-input': 'required name=search_term_string',
    },
  };

  if (page.kind === 'home') {
    const visiblePosts = page.posts.slice(0, 9);
    const featured = visiblePosts[0] || null;
    const isSearch = Boolean(page.searchQuery?.trim());
    if (isSearch) {
      robotsContent = 'noindex, follow';
      title = formatTitleWithBrand(`Search: ${page.searchQuery!.trim()}`);
    }
    const h1Text = isSearch
      ? `Search results for "${page.searchQuery!.trim()}"`
      : featured
        ? featured.title
        : 'Dispatches on product releases, web updates, and technical innovations';

    ldObjects = [
      organizationSchema,
      websiteSchema,
      {
        '@type': 'CollectionPage',
        url: canonicalUrl,
        name: title,
        description,
        inLanguage: 'en-US',
        dateModified: ctx.lastUpdatedIso,
        isPartOf: { '@id': websiteId },
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: visiblePosts.length,
          itemListElement: visiblePosts.map((p, idx) => ({
            '@type': 'ListItem',
            position: idx + 1,
            url: resolveAbsoluteUrl(ctx.baseUrl, `/post/${p.slug}`),
            name: p.title,
          })),
        },
      },
    ];

    mainHtml = `<main class="mx-auto max-w-6xl px-4 sm:px-6 py-8 space-y-10">
        <section class="space-y-4 border-b border-zinc-200 dark:border-zinc-800 pb-8">
          <p class="text-xs font-semibold uppercase tracking-wider text-blue-700">${SITE_NAME} · ${ctx.totalPosts} Verified Dispatches · ${ctx.categories.length} Topics · ${ctx.totalSites} Monitored Sources</p>
          <h1 class="font-display text-3xl sm:text-4xl font-bold text-zinc-900 dark:text-zinc-50">${escapeHtmlText(h1Text)}</h1>
          <p class="text-base text-zinc-600 dark:text-zinc-300">${escapeHtmlText(featured && !isSearch ? featured.summary : description)}</p>
          <p class="text-xs text-zinc-500">Archive last updated: <time datetime="${escapeAttr(ctx.lastUpdatedIso)}">${escapeHtmlText(formatReadableDate(ctx.lastUpdatedIso))}</time></p>
          ${featured && !isSearch ? `<p class="text-sm font-medium"><a href="${escapeAttr(resolveRouteHref(ctx, `/post/${featured.slug}`))}">Read Featured Dispatch</a></p>` : ''}
        </section>
        ${buildCategoryLinksHtml(ctx)}
        <section aria-label="Latest Dispatches" class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          ${visiblePosts.map((p, i) => buildPostCardHtml(ctx, p, i === 0)).join('\n          ')}
        </section>
        ${buildPartnerBlockHtml(ctx, ctx.ads)}
      </main>`;
  } else if (page.kind === 'category') {
    const catSlug = categoryToSlug(page.category);
    activeRoute = `/category/${catSlug}`;
    const isSearch = Boolean(page.searchQuery?.trim());
    if (isSearch) {
      robotsContent = 'noindex, follow';
    }
    title = formatTitleWithBrand(page.category);
    const latestCategoryUpdate = page.posts[0]?.updatedAt || ctx.lastUpdatedIso;
    description = fitMetaDescription(
      `Browse ${page.posts.length} verified dispatches in ${page.category} on ${SITE_NAME}, updated ${formatReadableDate(latestCategoryUpdate)}.`
    );
    canonicalUrl = resolveAbsoluteUrl(ctx.baseUrl, activeRoute);

    ldObjects = [
      organizationSchema,
      websiteSchema,
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: homeUrl },
          { '@type': 'ListItem', position: 2, name: page.category, item: canonicalUrl },
        ],
      },
      {
        '@type': 'CollectionPage',
        url: canonicalUrl,
        name: title,
        description,
        inLanguage: 'en-US',
        dateModified: latestCategoryUpdate,
        isPartOf: { '@id': websiteId },
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: page.posts.length,
          itemListElement: page.posts.map((p, idx) => ({
            '@type': 'ListItem',
            position: idx + 1,
            url: resolveAbsoluteUrl(ctx.baseUrl, `/post/${p.slug}`),
            name: p.title,
          })),
        },
      },
      {
        '@type': 'FAQPage',
        mainEntity: [
          {
            '@type': 'Question',
            name: `How are ${page.category} dispatches created?`,
            acceptedAnswer: {
              '@type': 'Answer',
              text: 'Dispatches are generated from live source snapshots, RSS/Atom feeds, sitemaps, and public repository notes when meaningful changes occur.',
            },
          },
          {
            '@type': 'Question',
            name: 'How often is this topic archive updated?',
            acceptedAnswer: {
              '@type': 'Answer',
              text: `Counts and timestamps reflect live database records; the latest update in ${page.category} was recorded on ${formatReadableDate(latestCategoryUpdate)}.`,
            },
          },
        ],
      },
    ];

    mainHtml = `<main class="mx-auto max-w-6xl px-4 sm:px-6 py-8 space-y-8">
        <nav aria-label="Breadcrumb" class="text-xs text-zinc-500">
          <a href="${escapeAttr(resolveRouteHref(ctx, '/'))}">Home</a> / <span>${escapeHtmlText(page.category)}</span>
        </nav>
        <header class="space-y-2 border-b border-zinc-200 dark:border-zinc-800 pb-6">
          <p class="text-xs font-semibold uppercase tracking-wider text-blue-700">Topic Archive · ${page.posts.length} ${page.posts.length === 1 ? 'Dispatch' : 'Dispatches'}</p>
          <h1 class="font-display text-3xl sm:text-4xl font-bold text-zinc-900 dark:text-zinc-50">${escapeHtmlText(page.category)}</h1>
        </header>
        ${buildCategoryLinksHtml(ctx, page.category)}
        ${buildCategoryInsightsHtml(ctx, page.category, page.posts)}
        <section aria-label="Category Dispatches" class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          ${page.posts.map((p, i) => buildPostCardHtml(ctx, p, i === 0)).join('\n          ')}
        </section>
        ${buildPartnerBlockHtml(ctx, ctx.ads)}
      </main>`;
  } else if (page.kind === 'post') {
    const p = page.post;
    const catSlug = categoryToSlug(p.category);
    activeRoute = `/post/${p.slug}`;
    title = formatTitleWithBrand(p.title);
    description = fitMetaDescription(p.metaDescription || p.summary);
    canonicalUrl = resolveAbsoluteUrl(ctx.baseUrl, activeRoute);
    ogType = 'article';
    ogImage = resolveAbsoluteUrl(ctx.baseUrl, p.thumbnailUrl || `/thumbnails/${p.slug}.png`);
    ogImageAlt = p.title;
    imageWidth = '1280';
    imageHeight = '720';

    const wordCount = p.contentHtml
      ? Math.max(80, countWords(extractPlainText(p.contentHtml)))
      : p.readingTimeMinutes * 220;

    articleMetaTags = [
      `    <meta property="article:published_time" content="${escapeAttr(p.publishedAt)}" />`,
      `    <meta property="article:modified_time" content="${escapeAttr(p.updatedAt)}" />`,
      `    <meta property="article:section" content="${escapeAttr(p.category)}" />`,
      ...p.tags
        .slice(0, 6)
        .map((tag) => `    <meta property="article:tag" content="${escapeAttr(tag)}" />`),
    ].join('\n');

    ldObjects = [
      organizationSchema,
      websiteSchema,
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: homeUrl },
          {
            '@type': 'ListItem',
            position: 2,
            name: p.category,
            item: resolveAbsoluteUrl(ctx.baseUrl, `/category/${catSlug}`),
          },
          { '@type': 'ListItem', position: 3, name: p.title, item: canonicalUrl },
        ],
      },
      {
        '@type': 'BlogPosting',
        headline: p.title,
        description,
        image: {
          '@type': 'ImageObject',
          url: ogImage,
          width: 1280,
          height: 720,
        },
        url: canonicalUrl,
        mainEntityOfPage: {
          '@type': 'WebPage',
          '@id': canonicalUrl,
        },
        inLanguage: 'en-US',
        isAccessibleForFree: true,
        articleSection: p.category,
        keywords: p.tags.join(', '),
        wordCount,
        timeRequired: `PT${Math.max(1, p.readingTimeMinutes)}M`,
        datePublished: p.publishedAt,
        dateModified: p.updatedAt,
        author: { '@id': orgId },
        publisher: { '@id': orgId },
        isPartOf: { '@id': websiteId },
        about: {
          '@type': 'WebSite',
          name: p.siteName,
          url: p.siteUrl,
        },
      },
    ];

    const relatedHtml =
      page.related.length > 0
        ? `<section aria-label="Related Dispatches" class="border-t border-zinc-200 dark:border-zinc-800 pt-8 space-y-4">
          <h2 class="font-display text-2xl font-semibold">Related Dispatches</h2>
          <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
            ${page.related.map((item) => buildPostCardHtml(ctx, item, false)).join('\n            ')}
          </div>
        </section>`
        : '';

    mainHtml = `<main class="mx-auto max-w-5xl px-4 sm:px-6 py-10 space-y-10">
        <nav aria-label="Breadcrumb" class="text-xs text-zinc-500">
          <a href="${escapeAttr(resolveRouteHref(ctx, '/'))}">Home</a> /
          <a href="${escapeAttr(resolveRouteHref(ctx, `/category/${catSlug}`))}">${escapeHtmlText(p.category)}</a> /
          <span>${escapeHtmlText(p.title)}</span>
        </nav>
        <article class="space-y-6">
          <header class="space-y-3">
            <p class="text-xs text-zinc-500">
              <a href="${escapeAttr(resolveRouteHref(ctx, `/category/${catSlug}`))}" class="text-blue-700 font-semibold">${escapeHtmlText(p.category)}</a> ·
              Published <time datetime="${escapeAttr(p.publishedAt)}">${escapeHtmlText(formatReadableDate(p.publishedAt))}</time> ·
              Last updated <time datetime="${escapeAttr(p.updatedAt)}">${escapeHtmlText(formatReadableDate(p.updatedAt))}</time> ·
              <span>${p.readingTimeMinutes} min read</span>
            </p>
            <h1 class="font-display text-3xl sm:text-5xl font-bold text-zinc-900 dark:text-zinc-50">${escapeHtmlText(p.title)}</h1>
            <p class="text-lg text-zinc-600 dark:text-zinc-300">${escapeHtmlText(p.summary)}</p>
            <p class="text-xs"><a href="${escapeAttr(p.siteUrl)}" target="_blank" rel="noopener noreferrer" class="text-blue-700 underline">Visit cited source: ${escapeHtmlText(p.siteName)}</a></p>
          </header>
          <figure>
            <img src="${escapeAttr(resolveRouteHref(ctx, p.thumbnailUrl))}" alt="${escapeAttr(p.title)}" width="1280" height="720" loading="eager" class="aspect-video w-full rounded-xl object-cover" />
          </figure>
          <div class="article-prose max-w-prose text-zinc-800 dark:text-zinc-200">
            ${p.contentHtml || ''}
          </div>
        </article>
        ${buildPartnerBlockHtml(ctx, ctx.ads)}
        ${relatedHtml}
      </main>`;
  } else {
    const pageDefs: Record<
      Exclude<SeoPageInput['kind'], 'home' | 'category' | 'post'>,
      { path: string; title: string; desc: string; schemaType: string }
    > = {
      about: {
        path: '/about',
        title: formatTitleWithBrand('About Us'),
        desc: fitMetaDescription(
          `Learn how ${SITE_NAME} monitors ${ctx.totalSites} websites and publishes ${ctx.totalPosts} grounded dispatches across ${ctx.categories.length} topic categories.`
        ),
        schemaType: 'AboutPage',
      },
      contact: {
        path: '/contact',
        title: formatTitleWithBrand('Contact'),
        desc: fitMetaDescription(
          `Contact the ${SITE_NAME} editorial desk for site corrections, source updates, syndication questions, or affiliate partnership inquiries.`
        ),
        schemaType: 'ContactPage',
      },
      privacy: {
        path: '/privacy',
        title: formatTitleWithBrand('Privacy Policy'),
        desc: fitMetaDescription(
          `Read the ${SITE_NAME} Privacy Policy detailing minimal security telemetry, contact form handling, and outbound partner links.`
        ),
        schemaType: 'WebPage',
      },
      terms: {
        path: '/terms',
        title: formatTitleWithBrand('Terms of Service'),
        desc: fitMetaDescription(
          `Review ${SITE_NAME} Terms of Service covering live source attribution, partner disclosures, and acceptable publication use.`
        ),
        schemaType: 'WebPage',
      },
      disclosure: {
        path: '/disclosure',
        title: formatTitleWithBrand('Affiliate Disclosure'),
        desc: fitMetaDescription(
          `Transparent affiliate and advertising disclosure for ${SITE_NAME}, explaining sponsored partner links, commissions, and editorial independence.`
        ),
        schemaType: 'WebPage',
      },
      guides: {
        path: '/guides',
        title: formatTitleWithBrand('Guides Template'),
        desc: fitMetaDescription(
          `Reusable guide and comparison template for ${SITE_NAME} with direct answers, step-by-step instructions, author attribution, and update dates.`
        ),
        schemaType: 'WebPage',
      },
    };

    const meta = pageDefs[page.kind];
    activeRoute = meta.path;
    title = meta.title;
    description = meta.desc;
    canonicalUrl = resolveAbsoluteUrl(ctx.baseUrl, activeRoute);

    ldObjects = [
      organizationSchema,
      websiteSchema,
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: homeUrl },
          { '@type': 'ListItem', position: 2, name: meta.title.replace(` – ${SITE_NAME}`, ''), item: canonicalUrl },
        ],
      },
      {
        '@type': meta.schemaType,
        url: canonicalUrl,
        name: meta.title,
        description: meta.desc,
        inLanguage: 'en-US',
        dateModified: ctx.lastUpdatedIso,
        isPartOf: { '@id': websiteId },
      },
    ];

    mainHtml = `<main class="flex-1">${buildTrustBodyHtml(ctx, page)}</main>`;
  }

  const ldJson = JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': ldObjects,
  }).replace(/</g, '\\u003c');

  const metaBlock = `
    <title>${escapeAttr(title)}</title>
    <meta name="description" content="${escapeAttr(description)}" />
    <meta name="robots" content="${escapeAttr(robotsContent)}" />
    <link rel="canonical" href="${escapeAttr(canonicalUrl)}" />
    <meta property="og:type" content="${ogType}" />
    <meta property="og:locale" content="en_US" />
    <meta property="og:site_name" content="${SITE_NAME}" />
    <meta property="og:title" content="${escapeAttr(title)}" />
    <meta property="og:description" content="${escapeAttr(description)}" />
    <meta property="og:url" content="${escapeAttr(canonicalUrl)}" />
    <meta property="og:image" content="${escapeAttr(ogImage)}" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="${imageWidth}" />
    <meta property="og:image:height" content="${imageHeight}" />
    <meta property="og:image:alt" content="${escapeAttr(ogImageAlt)}" />
${articleMetaTags ? `${articleMetaTags}\n` : ''}    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeAttr(title)}" />
    <meta name="twitter:description" content="${escapeAttr(description)}" />
    <meta name="twitter:image" content="${escapeAttr(ogImage)}" />
    <meta name="twitter:image:alt" content="${escapeAttr(ogImageAlt)}" />
    <script type="application/ld+json">${ldJson}</script>`;

  const cleanedHead = templateHtml
    .replace(/<title>[\s\S]*?<\/title>/gi, '')
    .replace(/<meta\s+[^>]*name=["'](?:description|robots)["'][^>]*>/gi, '')
    .replace(/<meta\s+[^>]*property=["'](?:og|article):[^"']*["'][^>]*>/gi, '')
    .replace(/<meta\s+[^>]*name=["']twitter:[^"']*["'][^>]*>/gi, '')
    .replace(/<link\s+[^>]*rel=["']canonical["'][^>]*>/gi, '')
    .replace(/<script\s+type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi, '')
    .replace('</head>', `${metaBlock}\n  </head>`);

  const preRenderedRoot = `<div id="root"><div class="min-h-screen flex flex-col bg-[#FAF9F6] dark:bg-[#0B0E14] text-zinc-900 dark:text-zinc-100">${buildPageHeaderHtml(ctx, activeRoute)}${mainHtml}${buildPageFooterHtml(ctx)}</div></div>`;

  return cleanedHead.replace(/<div\s+id=["']root["']><\/div>/i, preRenderedRoot);
}
