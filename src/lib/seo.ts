import { withBase } from './paths';

export interface ClientSeoInput {
  title: string;
  description: string;
  canonicalPath: string;
  ogType?: 'website' | 'article';
  imagePath?: string;
  imageWidth?: string;
  imageHeight?: string;
  imageAlt?: string;
  robots?: string;
  article?: {
    publishedTime: string;
    modifiedTime: string;
    section: string;
    tags?: string[];
  };
  jsonLd?: Record<string, unknown>;
}

function upsertMeta(attr: 'name' | 'property', key: string, content: string): void {
  if (typeof document === 'undefined') return;
  let el = document.head.querySelector(`meta[${attr}="${key}"]`) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function removeMetas(attr: 'name' | 'property', key: string): void {
  if (typeof document === 'undefined') return;
  document.head.querySelectorAll(`meta[${attr}="${key}"]`).forEach((el) => el.remove());
}

function resolveClientAbsoluteUrl(appPath: string): string {
  if (typeof window === 'undefined') return appPath;
  if (/^https?:\/\//i.test(appPath)) return appPath;
  try {
    return new URL(withBase(appPath), window.location.origin).toString();
  } catch {
    return `${window.location.origin}${appPath.startsWith('/') ? appPath : `/${appPath}`}`;
  }
}

export function fitClientTitle(raw: string, maxLen = 60): string {
  const suffix = ' – M R S Auto Blog';
  const clean = raw.replace(/\s+/g, ' ').trim();
  const full = `${clean}${suffix}`;
  if (full.length <= maxLen) return full;
  const budget = Math.max(24, maxLen - suffix.length);
  const sliced = clean.slice(0, budget);
  const space = sliced.lastIndexOf(' ');
  const clipped = space > Math.floor(budget * 0.45) ? sliced.slice(0, space) : sliced;
  return `${clipped.replace(/[,:;\-–—\s]+$/, '').trim()}${suffix}`;
}

export function fitClientDescription(raw: string, maxLen = 158): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen);
  const space = sliced.lastIndexOf(' ');
  const clipped = space > Math.floor(maxLen * 0.45) ? sliced.slice(0, space) : sliced;
  return `${clipped.replace(/[,:;\-–—.\s]+$/, '').trim()}.`;
}

export function updateClientSeo(input: ClientSeoInput): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  const canonicalUrl = resolveClientAbsoluteUrl(input.canonicalPath);
  const imageUrl = resolveClientAbsoluteUrl(input.imagePath || '/og-cover.png');
  const robots =
    input.robots ||
    'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
  const ogType = input.ogType || 'website';
  const imageAlt = input.imageAlt || input.title;

  document.title = input.title;
  upsertMeta('name', 'description', input.description);
  upsertMeta('name', 'robots', robots);

  let canonicalLink = document.head.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
  if (!canonicalLink) {
    canonicalLink = document.createElement('link');
    canonicalLink.setAttribute('rel', 'canonical');
    document.head.appendChild(canonicalLink);
  }
  canonicalLink.setAttribute('href', canonicalUrl);

  upsertMeta('property', 'og:type', ogType);
  upsertMeta('property', 'og:locale', 'en_US');
  upsertMeta('property', 'og:site_name', 'M R S Auto Blog');
  upsertMeta('property', 'og:title', input.title);
  upsertMeta('property', 'og:description', input.description);
  upsertMeta('property', 'og:url', canonicalUrl);
  upsertMeta('property', 'og:image', imageUrl);
  upsertMeta('property', 'og:image:type', 'image/png');
  upsertMeta('property', 'og:image:width', input.imageWidth || '1200');
  upsertMeta('property', 'og:image:height', input.imageHeight || '630');
  upsertMeta('property', 'og:image:alt', imageAlt);

  upsertMeta('name', 'twitter:card', 'summary_large_image');
  upsertMeta('name', 'twitter:title', input.title);
  upsertMeta('name', 'twitter:description', input.description);
  upsertMeta('name', 'twitter:image', imageUrl);
  upsertMeta('name', 'twitter:image:alt', imageAlt);

  removeMetas('property', 'article:published_time');
  removeMetas('property', 'article:modified_time');
  removeMetas('property', 'article:section');
  removeMetas('property', 'article:tag');

  if (ogType === 'article' && input.article) {
    upsertMeta('property', 'article:published_time', input.article.publishedTime);
    upsertMeta('property', 'article:modified_time', input.article.modifiedTime);
    upsertMeta('property', 'article:section', input.article.section);
    for (const tag of (input.article.tags || []).slice(0, 6)) {
      const tagMeta = document.createElement('meta');
      tagMeta.setAttribute('property', 'article:tag');
      tagMeta.setAttribute('content', tag);
      document.head.appendChild(tagMeta);
    }
  }

  if (input.jsonLd) {
    let ldScript = document.head.querySelector(
      'script[type="application/ld+json"]'
    ) as HTMLScriptElement | null;
    if (!ldScript) {
      ldScript = document.createElement('script');
      ldScript.setAttribute('type', 'application/ld+json');
      document.head.appendChild(ldScript);
    }
    ldScript.textContent = JSON.stringify(input.jsonLd);
  }
}
