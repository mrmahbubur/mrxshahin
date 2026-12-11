import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import {
  addLog,
  countPostsForSite,
  deactivateRemovedHubSite,
  deleteDeadHubSiteIfUnused,
  getLatestSnapshot,
  getSetting,
  getSiteById,
  hasPostWithChangeHash,
  listActiveSites,
  listSites,
  saveSnapshot,
  setSetting,
  updateSiteDiscoveredMetadata,
  updateSiteStatus,
  upsertHubSite,
} from './db.ts';
import { getGithubToken } from './env.ts';
import { generateAndSavePostFromReport } from './generator.ts';
import { normalizeExternalUrl, safeFetchText, validateExternalUrl } from './security.ts';
import {
  countWords,
  extractPlainText,
  normalizeSpaces,
  normalizeTextForDiff,
  tokenJaccardSimilarity,
} from './textUtils.ts';
export { normalizeTextForDiff };
import type {
  ChangeReport,
  GithubActivity,
  GithubCommitEntry,
  GithubReleaseEntry,
  HeadingItem,
  ImageItem,
  LinkItem,
  RssEntry,
  SiteRecord,
  SnapshotRecord,
} from './types.ts';

const DEFAULT_HUB_URL = 'https://mrxshahin.ai.studio';

const IGNORED_HUB_DOMAINS = new Set([
  'twitter.com',
  'x.com',
  'facebook.com',
  'instagram.com',
  'linkedin.com',
  'youtube.com',
  'youtu.be',
  'tiktok.com',
  'discord.gg',
  'discord.com',
  't.me',
  'gravatar.com',
  'bsky.app',
  'mastodon.social',
  'threads.net',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'w3.org',
  'schema.org',
  'uplcm.com',
  's0.wp.com',
  's.wordpress.com',
  'api.microlink.io',
  'www.google.com',
  'google.com',
  'mail.google.com',
  'calendly.com',
  'goodreads.com',
  'www.goodreads.com',
  'react.dev',
  'vite.dev',
  'vitejs.dev',
  'developer.mozilla.org',
  'npmjs.com',
  'www.npmjs.com',
  'cloudflare.com',
]);

let checkInProgress = false;

export function isCheckRunning(): boolean {
  return checkInProgress;
}

const normalizeUrl = normalizeExternalUrl;

const UPPERCASE_SITE_TOKENS = new Set([
  'ai',
  'api',
  'apk',
  'iptv',
  'it',
  'mrs',
  'rss',
  'seo',
  'tv',
  'ui',
  'ux',
]);

function deriveSiteName(anchorText: string, siteUrl: string): string {
  const cleaned = normalizeSpaces(
    anchorText.replace(/[→↗◀▶›»]+/g, ' ').replace(/\s+\d{6,}$/, '')
  );
  const genericWords = new Set(['visit', 'open', 'launch', 'view', 'live', 'demo', 'website', 'link', 'here', 'app', 'try']);
  if (cleaned.length >= 3 && cleaned.length <= 55 && !genericWords.has(cleaned.toLowerCase())) {
    return cleaned;
  }
  try {
    const host = new URL(siteUrl).hostname.replace(/^www\./, '');
    const firstPart = (host.split('.')[0] || host).replace(/-\d{6,}$/, '');
    const formatted = firstPart
      .split(/[-_]+/)
      .filter(Boolean)
      .map((w) => {
        const lower = w.toLowerCase();
        if (UPPERCASE_SITE_TOKENS.has(lower)) {
          return lower === 'mrs' ? 'Mrs' : lower.toUpperCase();
        }
        return w.charAt(0).toUpperCase() + w.slice(1);
      })
      .join(' ');
    return formatted || host;
  } catch {
    return siteUrl;
  }
}

function extractThemeColor($: cheerio.CheerioAPI): string | null {
  const metaTheme = $('meta[name="theme-color"]').attr('content')?.trim();
  if (metaTheme && /^#[0-9a-fA-F]{6}$/.test(metaTheme)) {
    return metaTheme;
  }
  return null;
}

const NOISE_HEADINGS = new Set([
  'search this blog',
  'pages',
  'posts',
  'pinned post',
  'report abuse',
  'archive',
  'labels',
  'menu',
  'navigation',
  'cookie notice',
]);

function collectJsonLdNodes(rawJson: unknown, depth = 0): Record<string, unknown>[] {
  if (depth > 4 || !rawJson || typeof rawJson !== 'object') return [];
  if (Array.isArray(rawJson)) {
    return rawJson.flatMap((entry) => collectJsonLdNodes(entry, depth + 1));
  }
  const obj = rawJson as Record<string, unknown>;
  const collected: Record<string, unknown>[] = [obj];

  for (const nestedKey of ['@graph', 'mainEntity', 'about', 'hasPart', 'itemListElement']) {
    const child = obj[nestedKey];
    if (child && typeof child === 'object') {
      collected.push(...collectJsonLdNodes(child, depth + 1));
    }
  }
  if (obj.item && typeof obj.item === 'object') {
    collected.push(...collectJsonLdNodes(obj.item, depth + 1));
  }
  return collected;
}

function extractJsonLdSignals($: cheerio.CheerioAPI): {
  facts: string[];
  sameAsUrls: string[];
  fallbackTitle: string;
  fallbackDescription: string;
} {
  const facts: string[] = [];
  const sameAsUrls: string[] = [];
  let fallbackTitle = '';
  let fallbackDescription = '';

  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const nodes = collectJsonLdNodes(parsed);
      for (const node of nodes) {
        const headline =
          typeof node.headline === 'string'
            ? normalizeSpaces(node.headline)
            : typeof node.name === 'string'
              ? normalizeSpaces(node.name)
              : '';
        const description =
          typeof node.description === 'string'
            ? normalizeSpaces(node.description)
            : typeof node.abstract === 'string'
              ? normalizeSpaces(node.abstract)
              : '';

        if (!fallbackTitle && headline) fallbackTitle = headline;
        if (!fallbackDescription && description) fallbackDescription = description;

        if (headline && description && headline.toLowerCase() !== description.toLowerCase()) {
          facts.push(`${headline}: ${description}`);
        } else if (description) {
          facts.push(description);
        }

        if (typeof node.applicationCategory === 'string' && normalizeSpaces(node.applicationCategory)) {
          const os =
            typeof node.operatingSystem === 'string' && normalizeSpaces(node.operatingSystem)
              ? ` (${normalizeSpaces(node.operatingSystem)})`
              : '';
          const ver =
            typeof node.softwareVersion === 'string' && normalizeSpaces(node.softwareVersion)
              ? ` v${normalizeSpaces(node.softwareVersion)}`
              : '';
          facts.push(`Application category: ${normalizeSpaces(node.applicationCategory)}${os}${ver}`);
        }

        if (Array.isArray(node.featureList)) {
          for (const f of node.featureList) {
            if (typeof f === 'string' && normalizeSpaces(f)) facts.push(normalizeSpaces(f));
          }
        } else if (typeof node.featureList === 'string' && normalizeSpaces(node.featureList)) {
          facts.push(normalizeSpaces(node.featureList));
        }

        if (Array.isArray(node.knowsAbout)) {
          const topics = node.knowsAbout
            .filter((t): t is string => typeof t === 'string')
            .map((t) => normalizeSpaces(t))
            .filter(Boolean);
          if (topics.length > 0) facts.push(`Focus areas: ${topics.join(', ')}`);
        }

        if (Array.isArray(node.keywords)) {
          const kw = node.keywords
            .filter((k): k is string => typeof k === 'string')
            .map((k) => normalizeSpaces(k))
            .filter(Boolean);
          if (kw.length > 0) facts.push(`Keywords: ${kw.join(', ')}`);
        } else if (typeof node.keywords === 'string' && normalizeSpaces(node.keywords)) {
          facts.push(`Keywords: ${normalizeSpaces(node.keywords)}`);
        }

        if (Array.isArray(node.sameAs)) {
          for (const item of node.sameAs) {
            if (typeof item === 'string' && item.trim()) sameAsUrls.push(item.trim());
          }
        } else if (typeof node.sameAs === 'string' && node.sameAs.trim()) {
          sameAsUrls.push(node.sameAs.trim());
        }
      }
    } catch {
      // ignore malformed JSON-LD blocks
    }
  });

  const normalizedSameAs = sameAsUrls
    .map((url) => {
      try {
        return normalizeUrl(url);
      } catch {
        return '';
      }
    })
    .filter(Boolean);

  return {
    facts: Array.from(new Set(facts.map((f) => normalizeSpaces(f)).filter(Boolean))),
    sameAsUrls: Array.from(new Set(normalizedSameAs)),
    fallbackTitle,
    fallbackDescription,
  };
}

function extractPageSignals(html: string, baseUrl: string): {
  title: string;
  metaDescription: string;
  headings: HeadingItem[];
  mainText: string;
  links: LinkItem[];
  images: ImageItem[];
  navItems: string[];
  discoveredRssUrl: string | null;
  discoveredSitemapUrl: string | null;
  themeColor: string | null;
} {
  const $ = cheerio.load(html);
  const themeColor = extractThemeColor($);

  const jsonLd = extractJsonLdSignals($);

  const title = normalizeSpaces(
    $('title').first().text() ||
      $('meta[property="og:title"]').attr('content') ||
      jsonLd.fallbackTitle ||
      ''
  );
  const metaDescription = normalizeSpaces(
    $('meta[name="description"]').attr('content') ||
      $('meta[property="og:description"]').attr('content') ||
      jsonLd.fallbackDescription ||
      ''
  );

  // Discover feed/sitemap links
  let discoveredRssUrl: string | null = null;
  $('link[rel="alternate"]').each((_, el) => {
    const type = ($(el).attr('type') || '').toLowerCase();
    const href = $(el).attr('href');
    if (href && (type.includes('rss') || type.includes('atom') || type.includes('xml'))) {
      try {
        discoveredRssUrl = normalizeUrl(new URL(href, baseUrl).toString());
      } catch {
        // ignore invalid/blocked href
      }
    }
  });

  let discoveredSitemapUrl: string | null = null;
  $('link[rel="sitemap"]').each((_, el) => {
    const href = $(el).attr('href');
    if (href) {
      try {
        discoveredSitemapUrl = normalizeUrl(new URL(href, baseUrl).toString());
      } catch {
        // ignore invalid/blocked href
      }
    }
  });

  // Nav items
  const navSet = new Set<string>();
  $('header a, nav a').each((_, el) => {
    const t = normalizeSpaces($(el).text());
    if (t && t.length <= 45) navSet.add(t);
  });

  // Headings (exclude sidebar/nav/footer widget chrome)
  const headings: HeadingItem[] = [];
  const seenHeadings = new Set<string>();
  $('h1, h2, h3').each((_, el) => {
    if ($(el).closest('nav, aside, footer, .sidebar, #sidebar, [role="complementary"]').length > 0) {
      return;
    }
    const text = normalizeSpaces($(el).text());
    const level = el.tagName.toLowerCase();
    const key = `${level}:${text}`;
    if (text && text.length <= 180 && !NOISE_HEADINGS.has(text.toLowerCase()) && !seenHeadings.has(key)) {
      seenHeadings.add(key);
      headings.push({ level, text });
    }
  });

  // Images (prioritize og:image / twitter:image and valid hero artwork, excluding tiny UI icons/trackers)
  const isLikelyHeroImageUrl = (rawImgUrl: string): boolean => {
    const lower = rawImgUrl.toLowerCase();
    if (lower.startsWith('data:')) return false;
    if (/\.(?:svg|ico)(?:[?#]|$)/i.test(lower)) return false;
    if (/\/(?:favicon|apple-touch-icon|pwa-|icon-\d|mshots|pixel|spacer|badge|emoji)/i.test(lower)) {
      return false;
    }
    return true;
  };

  const images: ImageItem[] = [];
  const seenImgs = new Set<string>();
  const metaHero =
    $('meta[property="og:image"]').attr('content') ||
    $('meta[name="twitter:image"]').attr('content') ||
    $('meta[property="twitter:image"]').attr('content');
  if (metaHero && !metaHero.startsWith('data:')) {
    try {
      const abs = normalizeUrl(new URL(metaHero, baseUrl).toString());
      if (isLikelyHeroImageUrl(abs)) {
        seenImgs.add(abs);
        images.push({ src: abs, alt: title || 'Site preview' });
      }
    } catch {
      // ignore invalid/blocked meta image
    }
  }

  $('img').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('data-src');
    const alt = normalizeSpaces($(el).attr('alt') || '');
    const widthAttr = Number($(el).attr('width') || 0);
    const heightAttr = Number($(el).attr('height') || 0);
    if (widthAttr > 0 && widthAttr < 160) return;
    if (heightAttr > 0 && heightAttr < 120) return;
    if (src && !src.startsWith('data:')) {
      try {
        const abs = normalizeUrl(new URL(src, baseUrl).toString());
        if (!seenImgs.has(abs) && isLikelyHeroImageUrl(abs)) {
          seenImgs.add(abs);
          images.push({ src: abs, alt });
        }
      } catch {
        // ignore invalid/blocked image URL
      }
    }
  });

  // Links
  const links: LinkItem[] = [];
  const seenLinks = new Set<string>();
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    const text = normalizeSpaces($(el).text());
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) {
      return;
    }
    try {
      const abs = normalizeUrl(new URL(href, baseUrl).toString());
      if (!seenLinks.has(abs)) {
        seenLinks.add(abs);
        links.push({ href: abs, text: text.slice(0, 100) });
      }
    } catch {
      // ignore invalid/blocked URLs
    }
  });

  const metaKeywords = normalizeSpaces($('meta[name="keywords"]').attr('content') || '');
  const structuredFacts = jsonLd.facts;

  // Remove non-content, form, modal, cookie, share, comment & ad/script chrome before extracting main text
  $(
    'form, script, style, noscript, svg, iframe, template, canvas, dialog, [aria-hidden="true"], [role="dialog"], [role="alert"], .ads, .ad-banner, [id*="cookie"], [class*="cookie"], .cookie-banner, .consent, .share-buttons, .post-share-buttons, .blog-pager, #comments, .comments'
  ).remove();

  const mainRoot = $('main, article, [role="main"]').first();
  const rawMainText = (mainRoot.length ? mainRoot.text() : $('body').text()) || '';
  let mainText = normalizeSpaces(
    normalizeTextForDiff(rawMainText)
      .replace(/\bPlease Wait \d+ Seconds Download now with upload apk for free\b/gi, ' ')
      .replace(/\bEnglish(?:\s+English)?\s+Sign In\s+Sign Up\b/gi, ' ')
      .replace(/\bShare\s+Report\s+©?\s*Upload APK\s*-\s*All rights reserved\.?/gi, ' ')
      .replace(/\bShare\s+Post a Comment\s+Read more\b/gi, ' ')
      .replace(/\bSubscribe to:\s*Posts\s*\(Atom\)/gi, ' ')
      .replace(/\bPowered by Blogger\.?/gi, ' ')
      .replace(/\bReport Abuse\b/gi, ' ')
      .replace(/\bMore posts\b/gi, ' ')
  ).slice(0, 30000);
  if (mainText.length < 180 || structuredFacts.length > 0) {
    const isGenericUploadHost = /free apk hosting service for upload and download apps/i.test(metaDescription);
    const cleanedMeta = isGenericUploadHost ? '' : metaDescription;
    const fallbackStructured = Array.from(
      new Set(
        [cleanedMeta, ...structuredFacts, !isGenericUploadHost && metaKeywords ? `Focus & Topics: ${metaKeywords}` : '']
          .map((s) => normalizeSpaces(s))
          .filter(Boolean)
      )
    ).join(' ');
    if (fallbackStructured) {
      const baseText = isGenericUploadHost
        ? normalizeSpaces(
            mainText
              .replace(/Free APK hosting service for Upload and Download apps[^.]*\./gi, ' ')
              .replace(/Offers integration solutions for uploading apks[^.]*\./gi, ' ')
          )
        : mainText;
      mainText = normalizeTextForDiff(
        baseText.length < 80 ? fallbackStructured : `${baseText} ${fallbackStructured}`
      ).slice(0, 30000);
    }
  }

  return {
    title,
    metaDescription,
    headings: headings.slice(0, 80),
    mainText,
    links: links.slice(0, 120),
    images: images.slice(0, 40),
    navItems: Array.from(navSet).slice(0, 40),
    discoveredRssUrl,
    discoveredSitemapUrl,
    themeColor,
  };
}

function isReadableSpaSentence(raw: string): boolean {
  const s = normalizeSpaces(raw);
  if (s.length < 18 || s.length > 360) return false;
  if (/^https?:\/\//i.test(s) || /^[\w./:-]+$/.test(s)) return false;
  if (/[{}[\];=<>]/.test(s)) return false;
  if (countWords(s) < 3) return false;
  return /[a-zA-Z]{3,}/.test(s);
}

async function enrichSpaSignals(
  html: string,
  canonicalPageUrl: string,
  signals: ReturnType<typeof extractPageSignals>
): Promise<void> {
  if (signals.mainText.length >= 450 && signals.headings.length >= 3) {
    return;
  }

  const $ = cheerio.load(html);
  const pageHost = new URL(canonicalPageUrl).hostname.toLowerCase();
  const extraParagraphs: string[] = [];
  const extraHeadings: string[] = [];

  // 1. Inspect Web App Manifest for official app description & shortcuts
  const manifestHref = $('link[rel="manifest"]').attr('href') || '/manifest.webmanifest';
  try {
    const manifestUrl = normalizeUrl(new URL(manifestHref, canonicalPageUrl).toString());
    if (new URL(manifestUrl).hostname.toLowerCase() === pageHost) {
      const mRes = await safeFetchText(manifestUrl, {
        timeoutMs: 7000,
        retries: 0,
        maxBytes: 150_000,
        cacheBust: true,
      });
      const manifest = JSON.parse(mRes.text) as {
        name?: string;
        description?: string;
        shortcuts?: Array<{ name?: string; description?: string }>;
      };
      if (manifest.description && isReadableSpaSentence(manifest.description)) {
        extraParagraphs.push(normalizeSpaces(manifest.description));
      }
      if (Array.isArray(manifest.shortcuts)) {
        for (const sc of manifest.shortcuts.slice(0, 8)) {
          const shortcutName = sc.name ? normalizeSpaces(sc.name) : '';
          if (shortcutName.length >= 3) extraHeadings.push(shortcutName);
          if (sc.description && isReadableSpaSentence(sc.description)) {
            extraParagraphs.push(normalizeSpaces(sc.description));
          }
        }
      }
    }
  } catch {
    // ignore missing or unparseable manifest
  }

  // 2. Inspect module script bundle(s) if static HTML was a minimal SPA shell
  if (signals.mainText.length < 350) {
    const scriptUrls: string[] = [];
    $('script[type="module"][src]').each((_, el) => {
      const src = $(el).attr('src');
      if (!src) return;
      try {
        const abs = normalizeUrl(new URL(src, canonicalPageUrl).toString());
        if (new URL(abs).hostname.toLowerCase() === pageHost && !scriptUrls.includes(abs)) {
          scriptUrls.push(abs);
        }
      } catch {
        // ignore invalid script src
      }
    });

    for (const scriptUrl of scriptUrls.slice(0, 2)) {
      try {
        const jsRes = await safeFetchText(scriptUrl, {
          timeoutMs: 12000,
          retries: 0,
          maxBytes: 1_500_000,
          cacheBust: true,
        });
        const jsText = jsRes.text;

        const fieldRe =
          /(?:title|headline|subtitle|description|summary|tagline|speechNarrative|label)\s*:\s*"([^"\\]{6,320})"/g;
        let m: RegExpExecArray | null;
        while ((m = fieldRe.exec(jsText)) !== null && extraParagraphs.length < 24) {
          const val = normalizeSpaces(m[1]);
          if (/^(title|description|summary|label|placeholder|loading)/i.test(val)) continue;
          if (val.length <= 75 && /^[A-Za-z0-9\s&/+\-–—:.]+$/.test(val) && countWords(val) >= 2) {
            if (!extraHeadings.includes(val)) extraHeadings.push(val);
          } else if (isReadableSpaSentence(val)) {
            extraParagraphs.push(val);
          }
        }
      } catch {
        // ignore unreachable or oversized SPA bundle
      }
    }
  }

  const existingHeadingSet = new Set(signals.headings.map((h) => h.text.toLowerCase()));
  for (const h of extraHeadings.slice(0, 14)) {
    if (!existingHeadingSet.has(h.toLowerCase())) {
      existingHeadingSet.add(h.toLowerCase());
      signals.headings.push({ level: 'h2', text: h });
    }
  }

  const dedupedCopy = Array.from(new Set(extraParagraphs.map((p) => normalizeSpaces(p)).filter(Boolean))).join('. ');
  if (dedupedCopy) {
    signals.mainText = normalizeTextForDiff(
      signals.mainText ? `${signals.mainText}. ${dedupedCopy}` : dedupedCopy
    ).slice(0, 30000);
  }
}

function inferGithubRepoFromUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (host.endsWith('.github.io') && parts.length >= 1) {
      const owner = host.slice(0, -'.github.io'.length);
      const repo = parts[0];
      if (owner && repo) return `${owner}/${repo}`;
    }
    if ((host === 'github.com' || host === 'www.github.com') && parts.length >= 2) {
      return `${parts[0]}/${parts[1].replace(/\.git$/, '')}`;
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

async function fetchSitemapUrls(sitemapUrl: string, depth = 0): Promise<string[]> {
  try {
    const normalizedTarget = normalizeUrl(sitemapUrl);
    const res = await safeFetchText(normalizedTarget, { timeoutMs: 8000, retries: 1, cacheBust: true });
    const $ = cheerio.load(res.text, { xmlMode: true });
    const seen = new Set<string>();
    const urls: string[] = [];
    const childSitemaps: string[] = [];

    $('url > loc').each((_, el) => {
      const loc = $(el).text().trim();
      if (!loc) return;
      try {
        const normalizedLoc = normalizeUrl(new URL(loc, res.finalUrl).toString());
        if (!seen.has(normalizedLoc)) {
          seen.add(normalizedLoc);
          urls.push(normalizedLoc);
        }
      } catch {
        // ignore invalid or blocked sitemap entry
      }
    });

    $('sitemap > loc').each((_, el) => {
      const loc = $(el).text().trim();
      if (!loc) return;
      try {
        const normalizedLoc = normalizeUrl(new URL(loc, res.finalUrl).toString());
        if (normalizedLoc !== normalizedTarget && !childSitemaps.includes(normalizedLoc)) {
          childSitemaps.push(normalizedLoc);
        }
      } catch {
        // ignore invalid or blocked child sitemap entry
      }
    });

    if (depth < 1 && childSitemaps.length > 0) {
      const nestedResults = await Promise.allSettled(
        childSitemaps.slice(0, 3).map((childUrl) => fetchSitemapUrls(childUrl, depth + 1))
      );
      for (const result of nestedResults) {
        if (result.status === 'fulfilled') {
          for (const nestedUrl of result.value) {
            if (!seen.has(nestedUrl)) {
              seen.add(nestedUrl);
              urls.push(nestedUrl);
            }
          }
        }
      }
    }

    if (urls.length === 0) {
      for (const childUrl of childSitemaps) {
        if (!seen.has(childUrl)) {
          seen.add(childUrl);
          urls.push(childUrl);
        }
      }
    }

    return urls.slice(0, 200);
  } catch {
    return [];
  }
}

async function fetchRssItems(rssUrl: string): Promise<RssEntry[]> {
  try {
    const normalizedTarget = normalizeUrl(rssUrl);
    const res = await safeFetchText(normalizedTarget, { timeoutMs: 8000, retries: 1, cacheBust: true });
    const $ = cheerio.load(res.text, { xmlMode: true });
    const items: RssEntry[] = [];

    const normalizeFeedLink = (rawLink: string): string => {
      const trimmed = rawLink.trim();
      if (!trimmed) return '';
      try {
        return normalizeUrl(new URL(trimmed, res.finalUrl).toString());
      } catch {
        return '';
      }
    };

    $('item').each((_, el) => {
      const title = normalizeSpaces($(el).find('title').first().text());
      const link = normalizeFeedLink($(el).find('link').first().text());
      const pubDate = normalizeSpaces($(el).find('pubDate').first().text());
      const desc = extractPlainText($(el).find('description').first().text());
      if (title) {
        items.push({ title, link, pubDate, summary: desc.slice(0, 400) });
      }
    });

    if (items.length === 0) {
      $('entry').each((_, el) => {
        const title = normalizeSpaces($(el).find('title').first().text());
        const link = normalizeFeedLink($(el).find('link').first().attr('href') || '');
        const pubDate = normalizeSpaces($(el).find('updated, published').first().text());
        const desc = extractPlainText($(el).find('summary, content').first().text());
        if (title) {
          items.push({ title, link, pubDate, summary: desc.slice(0, 400) });
        }
      });
    }

    return items.slice(0, 25);
  } catch {
    return [];
  }
}

function parseGithubRepoSlug(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.toLowerCase().endsWith('github.com')) {
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts.length >= 2) {
        return `${parts[0]}/${parts[1].replace(/\.git$/, '')}`;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

async function fetchGithubActivity(githubRepoRaw: string): Promise<GithubActivity | null> {
  const repoSlug = parseGithubRepoSlug(githubRepoRaw);
  if (!repoSlug) return null;

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
  };
  const token = getGithubToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const [releasesSettled, commitsSettled] = await Promise.allSettled([
      safeFetchText(`https://api.github.com/repos/${repoSlug}/releases?per_page=5`, {
        timeoutMs: 8000,
        retries: 1,
        headers,
        cacheBust: false,
      }),
      safeFetchText(`https://api.github.com/repos/${repoSlug}/commits?per_page=8`, {
        timeoutMs: 8000,
        retries: 1,
        headers,
        cacheBust: false,
      }),
    ]);

    const releases: GithubReleaseEntry[] = [];
    if (releasesSettled.status === 'fulfilled') {
      const data = JSON.parse(releasesSettled.value.text) as Array<{
        tag_name?: string;
        name?: string;
        body?: string;
        published_at?: string;
        html_url?: string;
      }>;
      if (Array.isArray(data)) {
        for (const r of data) {
          if (r.tag_name) {
            releases.push({
              tagName: r.tag_name,
              name: r.name || r.tag_name,
              body: (r.body || '').slice(0, 600),
              publishedAt: r.published_at || '',
              url: r.html_url || '',
            });
          }
        }
      }
    }

    const commits: GithubCommitEntry[] = [];
    if (commitsSettled.status === 'fulfilled') {
      const data = JSON.parse(commitsSettled.value.text) as Array<{
        sha?: string;
        html_url?: string;
        commit?: {
          message?: string;
          author?: { name?: string; date?: string };
        };
      }>;
      if (Array.isArray(data)) {
        for (const c of data) {
          if (c.sha && c.commit?.message) {
            commits.push({
              sha: c.sha.slice(0, 7),
              message: normalizeSpaces(c.commit.message.split('\n')[0] || '').slice(0, 200),
              author: c.commit.author?.name || 'Author',
              date: c.commit.author?.date || '',
              url: c.html_url || '',
            });
          }
        }
      }
    }

    if (releasesSettled.status === 'rejected' && commitsSettled.status === 'rejected') {
      return null;
    }

    return { commits, releases };
  } catch {
    return null;
  }
}

function computeSnapshotHash(data: {
  title: string;
  metaDescription: string;
  headings: HeadingItem[];
  mainText: string;
  navItems: string[];
  sitemapUrls: string[];
  rssItems: RssEntry[];
  githubData: GithubActivity | null;
}): string {
  const canonical = JSON.stringify({
    title: data.title,
    metaDescription: data.metaDescription,
    headings: data.headings.map((h) => `${h.level}:${h.text}`),
    mainText: data.mainText,
    navItems: data.navItems,
    sitemapUrls: [...data.sitemapUrls].sort(),
    rssTitles: data.rssItems.map((r) => `${r.title}|${r.link}`),
    githubReleases: data.githubData?.releases.map((r) => r.tagName) ?? [],
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function isSystemicPagePath(rawUrl: string): boolean {
  const lower = rawUrl.toLowerCase();
  return /\/(manifest|sitemap|robots|feed|rss|favicon|sw\.js|service-worker|workbox|assets\/|static-data\/|\.well-known\/)/.test(
    lower
  );
}

function buildChangeReport(
  site: SiteRecord,
  previous: SnapshotRecord | null,
  current: Omit<SnapshotRecord, 'id' | 'createdAt'>,
  siteHasAnyPosts: boolean
): ChangeReport {
  if (!previous) {
    const wordCount = countWords(current.mainText);
    const hasSubstance =
      wordCount >= 10 ||
      (current.metaDescription.length >= 20 && current.title.length >= 4) ||
      current.headings.length >= 2 ||
      current.rssItems.length > 0 ||
      (current.githubData?.releases.length ?? 0) > 0;

    const meaningful = !siteHasAnyPosts && hasSubstance;
    const changeHash = crypto
      .createHash('sha256')
      .update(`initial:${site.id}:${current.contentHash}`)
      .digest('hex');

    return {
      siteId: site.id,
      siteName: site.name,
      siteUrl: site.url,
      isInitial: true,
      meaningful,
      reason: meaningful
        ? `Featured launch & capabilities on ${site.name}`
        : 'Initial snapshot stored (awaiting richer public features or content)',
      changeHash,
      newPages: current.sitemapUrls.filter((u) => !isSystemicPagePath(u)).slice(0, 20),
      removedPages: [],
      newHeadings: current.headings.map((h) => h.text).slice(0, 20),
      removedHeadings: [],
      newNavItems: current.navItems,
      newLinks: current.links.slice(0, 20),
      newRssItems: current.rssItems.slice(0, 10),
      newGithubCommits: current.githubData?.commits ?? [],
      newGithubReleases: current.githubData?.releases ?? [],
      beforeSummary: '',
      afterSummary: current.metaDescription || current.title,
      textDiffSnippet: current.mainText.slice(0, 600),
      currentTitle: current.title,
      currentMetaDescription: current.metaDescription,
      currentHeadings: current.headings,
      currentMainTextExcerpt: current.mainText.slice(0, 6000),
      heroImageUrl: current.images[0]?.src ?? null,
      candidateHeroImageUrls: current.images.map((img) => img.src).slice(0, 4),
    };
  }

  const prevSitemaps = new Set(previous.sitemapUrls);
  const currSitemaps = new Set(current.sitemapUrls);
  const newPages = current.sitemapUrls.filter((u) => !prevSitemaps.has(u) && !isSystemicPagePath(u));
  const removedPages =
    previous.sitemapUrls.length > 0 && current.sitemapUrls.length > 0
      ? previous.sitemapUrls.filter((u) => !currSitemaps.has(u) && !isSystemicPagePath(u)).slice(0, 20)
      : [];

  const prevHeadings = new Set(previous.headings.map((h) => h.text));
  const currHeadings = new Set(current.headings.map((h) => h.text));
  const newHeadings = current.headings
    .map((h) => h.text)
    .filter((t) => !prevHeadings.has(t) && t.length >= 6);
  const removedHeadings = previous.headings.map((h) => h.text).filter((t) => !currHeadings.has(t));

  const prevNav = new Set(previous.navItems);
  const newNavItems = current.navItems.filter((n) => !prevNav.has(n));

  const prevLinks = new Set(previous.links.map((l) => l.href));
  const newLinks = current.links.filter((l) => !prevLinks.has(l.href));

  const prevRssKeys = new Set(previous.rssItems.map((r) => `${r.title}|${r.link}`));
  const newRssItems = current.rssItems.filter((r) => !prevRssKeys.has(`${r.title}|${r.link}`));

  const hadGithubHistory = Boolean(previous.githubData);
  const prevCommitShas = new Set(previous.githubData?.commits.map((c) => c.sha) ?? []);
  const newGithubCommits = hadGithubHistory
    ? (current.githubData?.commits ?? []).filter((c) => !prevCommitShas.has(c.sha))
    : [];

  const prevReleaseTags = new Set(previous.githubData?.releases.map((r) => r.tagName) ?? []);
  const newGithubReleases = hadGithubHistory
    ? (current.githubData?.releases ?? []).filter((r) => !prevReleaseTags.has(r.tagName))
    : [];

  const textSimilarity = tokenJaccardSimilarity(previous.mainText, current.mainText);
  const titleChanged = previous.title !== current.title && current.title.length > 0;
  const metaChanged = previous.metaDescription !== current.metaDescription && current.metaDescription.length > 0;

  // Meaningful user-facing update criteria (ignores GitHub commits, systemic refactors, and trivial copy shifts)
  const significantTextShift =
    textSimilarity < 0.85 && Math.abs(current.mainText.length - previous.mainText.length) > 180;
  const meaningful =
    newRssItems.length > 0 ||
    newGithubReleases.length > 0 ||
    newPages.length > 0 ||
    newHeadings.length >= 2 ||
    newNavItems.length >= 2 ||
    titleChanged ||
    metaChanged ||
    significantTextShift;

  const reasons: string[] = [];
  if (newRssItems.length > 0) {
    reasons.push(
      newRssItems.length === 1
        ? `New blog article: ${newRssItems[0].title}`
        : `${newRssItems.length} new blog articles & feed updates`
    );
  }
  if (newGithubReleases.length > 0) {
    reasons.push(`New release ${newGithubReleases[0].tagName}: ${newGithubReleases[0].name}`);
  }
  if (newHeadings.length >= 2) {
    reasons.push(`New features & highlights: ${newHeadings.slice(0, 2).join(' · ')}`);
  }
  if (newPages.length > 0) {
    reasons.push(
      newPages.length === 1
        ? `New destination launched on ${site.name}`
        : `${newPages.length} new sections launched on ${site.name}`
    );
  }
  if (newNavItems.length >= 2) {
    reasons.push(`New sections added: ${newNavItems.slice(0, 3).join(', ')}`);
  }
  if (titleChanged) reasons.push(`Updated spotlight: ${current.title}`);
  if (metaChanged) reasons.push('Updated product & feature overview');
  if (significantTextShift && reasons.length === 0) {
    reasons.push(`Expanded features, content, and capabilities on ${site.name}`);
  }

  const changeSignature = JSON.stringify({
    newPages: newPages.slice(0, 10),
    newHeadings: newHeadings.slice(0, 10),
    newRssItems: newRssItems.map((r) => r.title).slice(0, 5),
    newGithubReleases: newGithubReleases.map((r) => r.tagName).slice(0, 5),
    title: current.title,
    meta: current.metaDescription,
    textHash: significantTextShift ? current.contentHash : '',
  });

  const changeHash = crypto.createHash('sha256').update(changeSignature).digest('hex');

  const prevSentences = new Set(previous.mainText.split(/[.!?]+/).map((s) => normalizeSpaces(s)).filter((s) => s.length > 20));
  const changedSentences = current.mainText
    .split(/[.!?]+/)
    .map((s) => normalizeSpaces(s))
    .filter((s) => s.length > 20 && !prevSentences.has(s))
    .slice(0, 6);

  return {
    siteId: site.id,
    siteName: site.name,
    siteUrl: site.url,
    isInitial: false,
    meaningful,
    reason: reasons.length > 0 ? reasons.join(' · ') : 'No user-facing feature or content update detected',
    changeHash,
    newPages,
    removedPages,
    newHeadings,
    removedHeadings,
    newNavItems,
    newLinks,
    newRssItems,
    newGithubCommits,
    newGithubReleases,
    beforeSummary: `${previous.title}${previous.metaDescription ? ` — ${previous.metaDescription}` : ''}`,
    afterSummary: `${current.title}${current.metaDescription ? ` — ${current.metaDescription}` : ''}`,
    textDiffSnippet: changedSentences.join('. '),
    currentTitle: current.title,
    currentMetaDescription: current.metaDescription,
    currentHeadings: current.headings,
    currentMainTextExcerpt: current.mainText.slice(0, 6000),
    heroImageUrl: current.images[0]?.src ?? null,
    candidateHeroImageUrls: current.images.map((img) => img.src).slice(0, 4),
  };
}

function isPermanentDeadSiteError(errMsg: string): boolean {
  const lower = errMsg.toLowerCase();
  return (
    /\bhttp\s+(?:404|410)\b/.test(lower) ||
    lower.includes('enotfound') ||
    lower.includes('eai_again') ||
    lower.includes('err_name_not_resolved') ||
    lower.includes('nxdomain')
  );
}

async function verifyCandidateUrlReachable(candidateUrl: string): Promise<boolean> {
  try {
    const valid = validateExternalUrl(candidateUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    try {
      const headRes = await fetch(valid.toString(), {
        method: 'HEAD',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; MRSAutoBlogBot/1.0; +https://mrxshahin.ai.studio)',
        },
      });
      if (headRes.url) validateExternalUrl(headRes.url);
      if (headRes.status >= 200 && headRes.status < 400) return true;
      if (headRes.status !== 405 && headRes.status !== 403 && headRes.status !== 501) {
        return false;
      }
    } finally {
      clearTimeout(timer);
    }

    const getRes = await safeFetchText(valid.toString(), {
      timeoutMs: 6000,
      maxBytes: 64 * 1024,
      retries: 0,
      cacheBust: false,
    });
    return getRes.status >= 200 && getRes.status < 400;
  } catch {
    return false;
  }
}

export async function syncHubSitesOnly(): Promise<{
  discovered: number;
  added: number;
  pruned: number;
  hubUrl: string;
}> {
  const rawHubUrl = (await getSetting('hub_url')) || DEFAULT_HUB_URL;
  const hubUrl = normalizeUrl(rawHubUrl);

  try {
    const res = await safeFetchText(hubUrl, { timeoutMs: 14000, retries: 2, cacheBust: true });
    const resolvedHubUrl = normalizeUrl(res.finalUrl || hubUrl);
    const hubHost = new URL(resolvedHubUrl).hostname.toLowerCase();
    const $ = cheerio.load(res.text);
    const seenUrls = new Set<string>();
    const candidates: Array<{ name: string; url: string; githubRepo: string | null }> = [];

    const addCandidate = (rawHref: string, rawLabel: string) => {
      try {
        const abs = normalizeUrl(new URL(rawHref, resolvedHubUrl).toString());
        const parsed = new URL(abs);
        const host = parsed.hostname.toLowerCase();

        if (host === hubHost) return;
        if (IGNORED_HUB_DOMAINS.has(host) || IGNORED_HUB_DOMAINS.has(host.replace(/^www\./, ''))) return;
        if (host === 'github.com' || host === 'www.github.com') return;

        if (!seenUrls.has(abs)) {
          seenUrls.add(abs);
          const shortTitle = normalizeSpaces(rawLabel.split(/\s+[—–-]\s+/)[0] || rawLabel);
          candidates.push({
            name: deriveSiteName(shortTitle, abs),
            url: abs,
            githubRepo: null,
          });
        }
      } catch {
        // ignore malformed or blocked links
      }
    };

    // 1. Static HTML anchor links
    $('a[href]').each((_, el) => {
      const href = $(el).attr('href');
      const text = $(el).text();
      if (href) addCandidate(href, text);
    });

    // 2. Hub RSS/Atom feed project items (useful for client-rendered SPA hubs)
    const rssHref =
      $('link[rel="alternate"][type*="rss"], link[rel="alternate"][type*="atom"]').first().attr('href') ||
      '/rss.xml';
    try {
      const hubRssUrl = normalizeUrl(new URL(rssHref, resolvedHubUrl).toString());
      const rssEntries = await fetchRssItems(hubRssUrl);
      for (const entry of rssEntries) {
        if (entry.link) addCandidate(entry.link, entry.title);
      }
    } catch {
      // ignore if hub has no RSS
    }

    // 3. Structured JSON-LD sameAs links across @graph / nested entities
    const hubJsonLd = extractJsonLdSignals($);
    for (const sameAsUrl of hubJsonLd.sameAsUrls) {
      addCandidate(sameAsUrl, '');
    }

    // 4. Client-rendered SPA module bundle discovery (extracts JS-rendered project cards & links)
    const moduleScriptSrcs: string[] = [];
    $('script[type="module"][src]').each((_, el) => {
      const src = $(el).attr('src');
      if (!src) return;
      try {
        const absScript = normalizeUrl(new URL(src, resolvedHubUrl).toString());
        if (new URL(absScript).hostname.toLowerCase() === hubHost && !moduleScriptSrcs.includes(absScript)) {
          moduleScriptSrcs.push(absScript);
        }
      } catch {
        // ignore invalid script src
      }
    });

    for (const scriptUrl of moduleScriptSrcs.slice(0, 2)) {
      try {
        const jsRes = await safeFetchText(scriptUrl, {
          timeoutMs: 16000,
          retries: 1,
          maxBytes: 2_000_000,
          cacheBust: true,
        });
        const jsText = jsRes.text;

        const titleFirstRe = /title\s*:\s*["']([^"']{2,70})["'][^}]{0,700}?link\s*:\s*["'](https?:\/\/[^"']+)["']/g;
        let match: RegExpExecArray | null;
        while ((match = titleFirstRe.exec(jsText)) !== null) {
          addCandidate(match[2], match[1]);
        }

        const linkFirstRe = /link\s*:\s*["'](https?:\/\/[^"']+)["'][^}]{0,700}?title\s*:\s*["']([^"']{2,70})["']/g;
        while ((match = linkFirstRe.exec(jsText)) !== null) {
          addCandidate(match[1], match[2]);
        }

        const firstPartyUrlRe =
          /https?:\/\/(?:[a-z0-9-]+\.)?(?:ai\.studio|github\.io|blogspot\.com|wordpress\.com|run\.app)(?:\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=%-]*)?/g;
        const foundUrls = jsText.match(firstPartyUrlRe) || [];
        for (const rawFound of foundUrls) {
          const cleanFound = rawFound.replace(/[),.;'"`\\]+$/, '');
          if (cleanFound.includes('/mshots/') || cleanFound.includes('/p/contact-us')) continue;
          addCandidate(cleanFound, '');
        }
      } catch {
        // ignore unreachable or oversized module bundle
      }
    }

    const existingSites = await listSites();
    const existingByUrl = new Map(existingSites.map((s) => [s.url, s]));

    // Probe all discovered candidates that aren't already verified 'ok' so dead links from HTML/RSS/bundles are never added or re-added
    const finalCandidates: Array<{ name: string; url: string; githubRepo: string | null }> = [];
    const probeQueue = candidates.filter((item) => {
      const existing = existingByUrl.get(item.url);
      if (existing && existing.lastStatus === 'ok') {
        finalCandidates.push(item);
        return false;
      }
      return true;
    });

    if (probeQueue.length > 0) {
      const concurrency = Math.min(5, probeQueue.length);
      let cursor = 0;
      const runProbeWorker = async () => {
        while (cursor < probeQueue.length) {
          const item = probeQueue[cursor++];
          if (!item) break;
          const ok = await verifyCandidateUrlReachable(item.url);
          if (ok) {
            finalCandidates.push(item);
          }
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => runProbeWorker()));
    }

    // Ensure hub itself is included if no external sites were found
    if (finalCandidates.length === 0) {
      finalCandidates.push({
        name: 'M R X Shahin Studio',
        url: resolvedHubUrl,
        githubRepo: null,
      });
    }

    const validCandidateUrls = new Set(finalCandidates.map((c) => c.url));
    let pruned = 0;
    let deactivated = 0;
    for (const existing of existingSites) {
      if (existing.source !== 'hub') continue;

      const missingFromHub = !validCandidateUrls.has(existing.url);
      const permanentlyDead =
        existing.lastStatus === 'error' && isPermanentDeadSiteError(existing.lastError || '');

      if (missingFromHub || permanentlyDead) {
        const deleted = await deleteDeadHubSiteIfUnused(existing.id);
        if (deleted) {
          pruned++;
        } else if (existing.active && (permanentlyDead || existing.lastStatus === 'error')) {
          const deactivatedOk = await deactivateRemovedHubSite(
            existing.id,
            permanentlyDead
              ? existing.lastError || 'Destination unreachable (404/DNS failure)'
              : 'Removed from publisher hub and unreachable'
          );
          if (deactivatedOk) deactivated++;
        }
      }
    }

    let added = 0;
    for (const item of finalCandidates) {
      const result = await upsertHubSite(item);
      if (result.created) added++;
    }

    const extraNotes: string[] = [`${added} newly added`];
    if (pruned > 0) extraNotes.push(`${pruned} dead link(s) pruned`);
    if (deactivated > 0) extraNotes.push(`${deactivated} dead/removed link(s) archived`);

    await addLog({
      level: 'info',
      action: 'hub_sync',
      message: `Synced ${finalCandidates.length} verified site(s) from ${hubUrl} (${extraNotes.join(', ')})`,
    });

    return { discovered: finalCandidates.length, added, pruned, hubUrl };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await addLog({
      level: 'warn',
      action: 'hub_sync',
      message: `Hub sync encountered an error fetching ${hubUrl}`,
      details: errMsg,
    });
    return { discovered: 0, added: 0, pruned: 0, hubUrl };
  }
}

export async function checkSingleSite(
  siteId: number,
  options: { forcePost?: boolean } = {}
): Promise<{ status: 'ok' | 'error'; changed: boolean; postCreated: boolean; message: string }> {
  const site = await getSiteById(siteId);
  if (!site) {
    throw new Error(`Site ${siteId} not found`);
  }

  try {
    const res = await safeFetchText(site.url, { timeoutMs: 22000, retries: 2, cacheBust: true });
    const canonicalPageUrl = normalizeUrl(res.finalUrl || site.url);
    const signals = extractPageSignals(res.text, canonicalPageUrl);
    await enrichSpaSignals(res.text, canonicalPageUrl, signals);

    const origin = new URL(canonicalPageUrl).origin;
    const hostLower = new URL(canonicalPageUrl).hostname.toLowerCase();
    const sitemapTarget = normalizeUrl(site.sitemapUrl || signals.discoveredSitemapUrl || `${origin}/sitemap.xml`);
    const rssTarget = normalizeUrl(
      site.rssUrl ||
        signals.discoveredRssUrl ||
        (hostLower.endsWith('.blogspot.com')
          ? `${origin}/feeds/posts/default?alt=rss`
          : hostLower.endsWith('.wordpress.com')
            ? `${origin}/feed/`
            : `${origin}/rss.xml`)
    );

    const resolvedGithubRepo = site.githubRepo || inferGithubRepoFromUrl(canonicalPageUrl);
    await updateSiteDiscoveredMetadata(site.id, {
      rssUrl: signals.discoveredRssUrl,
      sitemapUrl: signals.discoveredSitemapUrl,
      githubRepo: resolvedGithubRepo,
    });

    let [sitemapUrls, rssItems, githubData] = await Promise.all([
      fetchSitemapUrls(sitemapTarget),
      fetchRssItems(rssTarget),
      resolvedGithubRepo ? fetchGithubActivity(resolvedGithubRepo) : Promise.resolve(null),
    ]);

    if (rssItems.length === 0 && !site.rssUrl && !signals.discoveredRssUrl && rssTarget.endsWith('/rss.xml')) {
      rssItems = await fetchRssItems(normalizeUrl(`${origin}/feed`));
    }

    const contentHash = computeSnapshotHash({
      title: signals.title,
      metaDescription: signals.metaDescription,
      headings: signals.headings,
      mainText: signals.mainText,
      navItems: signals.navItems,
      sitemapUrls,
      rssItems,
      githubData,
    });

    const previousSnapshot = await getLatestSnapshot(site.id);
    const currentSnapshotPayload: Omit<SnapshotRecord, 'id' | 'createdAt'> = {
      siteId: site.id,
      pageUrl: canonicalPageUrl,
      contentHash,
      title: signals.title,
      metaDescription: signals.metaDescription,
      headings: signals.headings,
      mainText: signals.mainText,
      links: signals.links,
      images: signals.images,
      navItems: signals.navItems,
      sitemapUrls,
      rssItems,
      githubData,
    };

    const existingPostCount = await countPostsForSite(site.id);
    const report = buildChangeReport(site, previousSnapshot, currentSnapshotPayload, existingPostCount > 0);

    const shouldPublish = options.forcePost || report.meaningful;
    if (!shouldPublish) {
      if (!previousSnapshot || previousSnapshot.contentHash !== contentHash) {
        await saveSnapshot(currentSnapshotPayload);
      }
      await updateSiteStatus(site.id, 'ok', null, signals.themeColor);
      await addLog({
        level: 'info',
        siteId: site.id,
        siteName: site.name,
        action: 'monitor_check',
        message: `Checked ${site.name} — no meaningful changes`,
      });
      return { status: 'ok', changed: false, postCreated: false, message: 'No meaningful changes' };
    }

    if (!options.forcePost) {
      const duplicate = await hasPostWithChangeHash(site.id, report.changeHash);
      if (duplicate) {
        if (!previousSnapshot || previousSnapshot.contentHash !== contentHash) {
          await saveSnapshot(currentSnapshotPayload);
        }
        await updateSiteStatus(site.id, 'ok', null, signals.themeColor);
        await addLog({
          level: 'info',
          siteId: site.id,
          siteName: site.name,
          action: 'duplicate_skipped',
          message: `Skipped duplicate post for ${site.name} (change already covered)`,
        });
        return { status: 'ok', changed: true, postCreated: false, message: 'Change already covered' };
      }
    } else {
      // Ensure unique changeHash when admin forces generation
      report.changeHash = crypto
        .createHash('sha256')
        .update(`manual:${site.id}:${Date.now()}`)
        .digest('hex');
      report.meaningful = true;
    }

    if (report.newRssItems.length > 0) {
      const articleLinks = report.newRssItems
        .map((r) => r.link)
        .filter((link) => Boolean(link) && link !== canonicalPageUrl)
        .slice(0, 2);

      if (articleLinks.length > 0) {
        const fetchedArticles = await Promise.allSettled(
          articleLinks.map((articleUrl) =>
            safeFetchText(articleUrl, { timeoutMs: 7000, retries: 0, maxBytes: 750_000, cacheBust: false })
          )
        );
        const deepTexts: string[] = [];
        const deepHeroUrls: string[] = [];
        const existingHeadingSet = new Set(report.currentHeadings.map((h) => h.text.toLowerCase()));

        for (const resItem of fetchedArticles) {
          if (resItem.status !== 'fulfilled') continue;
          const articleSignals = extractPageSignals(resItem.value.text, resItem.value.finalUrl || canonicalPageUrl);
          if (articleSignals.mainText) {
            deepTexts.push(`${articleSignals.title ? `${articleSignals.title}: ` : ''}${articleSignals.mainText.slice(0, 2200)}`);
          }
          for (const h of articleSignals.headings.slice(0, 6)) {
            if (!existingHeadingSet.has(h.text.toLowerCase())) {
              existingHeadingSet.add(h.text.toLowerCase());
              report.currentHeadings.push(h);
            }
          }
          for (const img of articleSignals.images.slice(0, 2)) {
            if (!deepHeroUrls.includes(img.src)) deepHeroUrls.push(img.src);
          }
        }

        if (deepTexts.length > 0) {
          report.currentMainTextExcerpt = normalizeSpaces(
            `${deepTexts.join(' — ')} ${report.currentMainTextExcerpt}`
          ).slice(0, 6000);
        }
        if (deepHeroUrls.length > 0) {
          const mergedHeroes = Array.from(
            new Set([...deepHeroUrls, ...(report.candidateHeroImageUrls || [])])
          ).slice(0, 5);
          report.candidateHeroImageUrls = mergedHeroes;
          if (!report.heroImageUrl) {
            report.heroImageUrl = mergedHeroes[0];
          }
        }
      }
    }

    await addLog({
      level: 'info',
      siteId: site.id,
      siteName: site.name,
      action: 'change_detected',
      message: `Detected meaningful update on ${site.name}: ${report.reason}`,
    });

    const post = await generateAndSavePostFromReport(report);
    if (!previousSnapshot || previousSnapshot.contentHash !== contentHash) {
      await saveSnapshot(currentSnapshotPayload);
    }
    await updateSiteStatus(site.id, 'ok', null, signals.themeColor);
    return {
      status: 'ok',
      changed: true,
      postCreated: true,
      message: `Generated post "${post.title}"`,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await updateSiteStatus(site.id, 'error', errMsg);
    if (site.source === 'hub' && isPermanentDeadSiteError(errMsg)) {
      const deleted = await deleteDeadHubSiteIfUnused(site.id);
      if (deleted) {
        await addLog({
          level: 'info',
          siteName: site.name,
          action: 'hub_pruned',
          message: `Pruned dead hub site ${site.name} (${site.url})`,
          details: errMsg,
        });
        return {
          status: 'error',
          changed: false,
          postCreated: false,
          message: `Pruned dead hub site: ${errMsg}`,
        };
      }
    }
    await addLog({
      level: 'error',
      siteId: site.id,
      siteName: site.name,
      action: 'monitor_error',
      message: `Failed checking ${site.name}`,
      details: errMsg,
    });
    return { status: 'error', changed: false, postCreated: false, message: errMsg };
  }
}

export async function runMonitoringCycle(
  trigger: 'scheduler' | 'manual' | 'startup'
): Promise<{
  skipped?: boolean;
  sitesChecked: number;
  postsCreated: number;
  errors: number;
}> {
  if (checkInProgress) {
    return { skipped: true, sitesChecked: 0, postsCreated: 0, errors: 0 };
  }

  checkInProgress = true;
  const startedAt = new Date().toISOString();
  let sitesChecked = 0;
  let postsCreated = 0;
  let errors = 0;

  try {
    await addLog({
      level: 'info',
      action: 'cycle_start',
      message: `Starting monitoring cycle (${trigger})`,
    });

    await syncHubSitesOnly();
    const sites = await listActiveSites();
    const concurrency = Math.min(3, Math.max(1, sites.length));
    let cursor = 0;

    const runWorker = async () => {
      while (cursor < sites.length) {
        const site = sites[cursor++];
        if (!site) break;
        sitesChecked++;
        try {
          const result = await checkSingleSite(site.id);
          if (result.status === 'error') errors++;
          if (result.postCreated) postsCreated++;
        } catch (err) {
          errors++;
          await addLog({
            level: 'error',
            siteId: site.id,
            siteName: site.name,
            action: 'cycle_site_error',
            message: `Unhandled error checking ${site.name}`,
            details: err instanceof Error ? err.message : String(err),
          });
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => runWorker()));

    await setSetting('last_run_at', startedAt);
    await setSetting(
      'last_run_status',
      errors > 0 ? `Completed with ${errors} site error(s)` : 'All monitored sites nominal'
    );

    await addLog({
      level: errors > 0 ? 'warn' : 'success',
      action: 'cycle_complete',
      message: `Monitoring cycle finished: ${sitesChecked} site(s) checked, ${postsCreated} post(s) generated, ${errors} error(s)`,
    });

    return { sitesChecked, postsCreated, errors };
  } finally {
    checkInProgress = false;
  }
}
