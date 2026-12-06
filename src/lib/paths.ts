import type { CategoryCount, FullPost, PublicAd, PublicPostSummary } from '../types';

interface StaticIndexPayload {
  posts: PublicPostSummary[];
  categories?: CategoryCount[];
  totalSites?: number;
  lastUpdated?: string | null;
}

interface StaticPostsPayload {
  posts: FullPost[];
  categories?: CategoryCount[];
}

let staticModeDetected = false;
let cachedStaticIndex: StaticIndexPayload | null = null;
let cachedStaticPosts: StaticPostsPayload | null = null;
const cachedStaticPostMap = new Map<string, { post: FullPost; related: PublicPostSummary[] }>();
let cachedStaticAds: PublicAd[] | null = null;

export function categoryToSlug(category: string): string {
  const slug = category
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'general';
}

export function resolveCategoryFromParam(rawParam: string, categories: CategoryCount[]): string {
  if (!rawParam || rawParam.toLowerCase() === 'all') return 'all';
  let decoded = rawParam;
  try {
    decoded = decodeURIComponent(rawParam);
  } catch {
    decoded = rawParam;
  }
  const lower = decoded.toLowerCase();
  const matched = categories.find(
    (c) => c.category.toLowerCase() === lower || categoryToSlug(c.category) === lower
  );
  return matched ? matched.category : decoded;
}

export function getBasePath(): string {
  const raw = (import.meta.env.BASE_URL || '/').trim();
  if (!raw || raw === '/') return '/';
  if (raw === './' || raw === '.') return './';
  const withLeading = raw.startsWith('/') ? raw : `/${raw}`;
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`;
}

export function isRelativeBase(): boolean {
  return getBasePath() === './';
}

interface RelativeStaticWindow extends Window {
  __MRS_REL_ROOT__?: string;
  __MRS_STATIC_ROUTE__?: string;
}

export function withBase(appPath: string): string {
  if (!appPath) return getBasePath();
  if (/^(?:https?:|mailto:|tel:|data:)/i.test(appPath)) {
    return appPath;
  }
  const base = getBasePath();
  const clean = appPath.startsWith('/') ? appPath.slice(1) : appPath;
  if (base === './') {
    const relRoot =
      typeof window !== 'undefined' && (window as RelativeStaticWindow).__MRS_REL_ROOT__
        ? String((window as RelativeStaticWindow).__MRS_REL_ROOT__)
        : './';
    return clean ? `${relRoot}${clean}` : relRoot;
  }
  return `${base}${clean}`;
}

export function toRouteHref(appPath: string): string {
  if (!isRelativeBase()) {
    return withBase(appPath);
  }
  if (appPath.startsWith('/#')) {
    return appPath.slice(1); // e.g. "#labels"
  }
  if (appPath.startsWith('#')) {
    return appPath;
  }
  const clean = appPath.startsWith('/') ? appPath : `/${appPath}`;
  return `#${clean}`;
}

export function stripBase(pathname: string): string {
  let clean = pathname || '/';
  const base = getBasePath();
  if (base !== '/' && base !== './') {
    const trimmedBase = base.slice(0, -1);
    if (clean === trimmedBase || clean === base) {
      clean = '/';
    } else if (clean.startsWith(base)) {
      clean = `/${clean.slice(base.length)}`;
    }
  }
  if (clean.endsWith('/index.html')) {
    clean = clean.slice(0, -'/index.html'.length) || '/';
  }
  return clean.startsWith('/') ? clean : `/${clean}`;
}

export function getRouteFromWindow(): { pathname: string; searchQuery: string } {
  if (typeof window === 'undefined') return { pathname: '/', searchQuery: '' };

  if (isRelativeBase() && window.location.hash.startsWith('#/')) {
    const rawRoute = window.location.hash.slice(1);
    const qIdx = rawRoute.indexOf('?');
    const pathPart = qIdx >= 0 ? rawRoute.slice(0, qIdx) : rawRoute;
    const queryPart = qIdx >= 0 ? rawRoute.slice(qIdx + 1) : '';
    const params = new URLSearchParams(queryPart);
    return {
      pathname: pathPart || '/',
      searchQuery: params.get('q') || '',
    };
  }

  const params = new URLSearchParams(window.location.search);
  const staticRoute = (window as RelativeStaticWindow).__MRS_STATIC_ROUTE__;
  return {
    pathname: isRelativeBase() ? staticRoute || '/' : stripBase(window.location.pathname || '/'),
    searchQuery: params.get('q') || '',
  };
}

export function updateSearchInUrl(baseRoute: string, query: string): void {
  if (typeof window === 'undefined') return;
  const suffix = query ? `?q=${encodeURIComponent(query)}` : '';
  const target = `${baseRoute}${suffix}`;
  if (isRelativeBase()) {
    window.history.replaceState({}, '', `#${target}`);
    return;
  }
  window.history.replaceState({}, '', `${withBase(target)}${window.location.hash}`);
}

export function isStaticMode(): boolean {
  return staticModeDetected;
}

class StaticHostResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaticHostResponseError';
  }
}

async function fetchJsonStrict<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    cache: 'no-store',
    headers: {
      'Cache-Control': 'no-cache',
      Pragma: 'no-cache',
    },
  });
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (res.status === 404 || res.status === 405 || (res.ok && !contentType.includes('application/json'))) {
    throw new StaticHostResponseError(`Static-host style response (${res.status})`);
  }
  if (!res.ok || !contentType.includes('application/json')) {
    throw new Error(`Unavailable JSON response (${res.status})`);
  }
  return (await res.json()) as T;
}

async function loadStaticIndexPayload(): Promise<StaticIndexPayload> {
  if (cachedStaticIndex) return cachedStaticIndex;
  try {
    const payload = await fetchJsonStrict<StaticIndexPayload>(withBase('/static-data/index.json'));
    cachedStaticIndex = {
      posts: Array.isArray(payload.posts) ? payload.posts : [],
      categories: Array.isArray(payload.categories) ? payload.categories : [],
      totalSites: typeof payload.totalSites === 'number' ? payload.totalSites : undefined,
      lastUpdated: payload.lastUpdated ?? null,
    };
    return cachedStaticIndex;
  } catch {
    const legacy = await loadStaticPostsPayload();
    cachedStaticIndex = {
      posts: legacy.posts,
      categories: legacy.categories,
    };
    return cachedStaticIndex;
  }
}

async function loadStaticPostsPayload(): Promise<StaticPostsPayload> {
  if (cachedStaticPosts) return cachedStaticPosts;
  const payload = await fetchJsonStrict<StaticPostsPayload>(withBase('/static-data/posts.json'));
  cachedStaticPosts = {
    posts: Array.isArray(payload.posts) ? payload.posts : [],
    categories: Array.isArray(payload.categories) ? payload.categories : [],
  };
  return cachedStaticPosts;
}

function buildCategoriesFromPosts(posts: PublicPostSummary[]): CategoryCount[] {
  const counts = new Map<string, number>();
  for (const post of posts) {
    counts.set(post.category, (counts.get(post.category) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));
}

export async function fetchPostsWithFallback(options: {
  category?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<{
  posts: PublicPostSummary[];
  total: number;
  page: number;
  totalPages: number;
  categories: CategoryCount[];
}> {
  const page = Math.max(1, options.page ?? 1);
  const limit = Math.min(50, Math.max(1, options.limit ?? 9));
  const category = options.category?.trim() || '';
  const search = options.search?.trim() || '';

  let confirmedStaticHost = staticModeDetected;
  if (!staticModeDetected) {
    try {
      const params = new URLSearchParams({
        page: String(page),
        limit: String(limit),
      });
      if (category && category.toLowerCase() !== 'all') params.set('category', category);
      if (search) params.set('search', search);

      const data = await fetchJsonStrict<{
        posts: PublicPostSummary[];
        total: number;
        page: number;
        totalPages: number;
        categories: CategoryCount[];
      }>(withBase(`/api/posts?${params.toString()}`));
      staticModeDetected = false;
      return data;
    } catch (err) {
      if (err instanceof StaticHostResponseError) {
        confirmedStaticHost = true;
      }
      // Fall back cleanly to pre-exported static snapshot (e.g. GitHub Pages)
    }
  }

  const staticPayload = await loadStaticIndexPayload();
  if (confirmedStaticHost) {
    staticModeDetected = true;
  }

  const allPosts = staticPayload.posts;
  const categories =
    staticPayload.categories && staticPayload.categories.length > 0
      ? staticPayload.categories
      : buildCategoriesFromPosts(allPosts);

  const resolvedCategory = resolveCategoryFromParam(category, categories);
  const searchLower = search.toLowerCase();
  const filtered = allPosts.filter((p) => {
    if (
      resolvedCategory &&
      resolvedCategory.toLowerCase() !== 'all' &&
      p.category.toLowerCase() !== resolvedCategory.toLowerCase() &&
      categoryToSlug(p.category) !== resolvedCategory.toLowerCase()
    ) {
      return false;
    }
    if (searchLower) {
      const haystack = `${p.title} ${p.summary} ${p.siteName} ${p.tags.join(' ')}`.toLowerCase();
      if (!haystack.includes(searchLower)) return false;
    }
    return true;
  });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const offset = (safePage - 1) * limit;

  return {
    posts: filtered.slice(offset, offset + limit),
    total,
    page: safePage,
    totalPages,
    categories,
  };
}

export async function fetchPostBySlugWithFallback(
  slug: string
): Promise<{ post: FullPost; related: PublicPostSummary[] }> {
  let confirmedStaticHost = staticModeDetected;
  if (!staticModeDetected) {
    try {
      const data = await fetchJsonStrict<{ post: FullPost; related: PublicPostSummary[] }>(
        withBase(`/api/posts/${encodeURIComponent(slug)}`)
      );
      staticModeDetected = false;
      return data;
    } catch (err) {
      if (err instanceof StaticHostResponseError) {
        confirmedStaticHost = true;
      }
      // Fall back cleanly to static snapshot
    }
  }

  const cachedSingle = cachedStaticPostMap.get(slug);
  if (cachedSingle) {
    if (confirmedStaticHost) staticModeDetected = true;
    return cachedSingle;
  }

  try {
    const singlePayload = await fetchJsonStrict<{ post: FullPost; related: PublicPostSummary[] }>(
      withBase(`/static-data/posts/${encodeURIComponent(slug)}.json`)
    );
    if (singlePayload?.post) {
      if (confirmedStaticHost) staticModeDetected = true;
      const result = {
        post: singlePayload.post,
        related: Array.isArray(singlePayload.related) ? singlePayload.related : [],
      };
      cachedStaticPostMap.set(slug, result);
      return result;
    }
  } catch {
    // Fall back to full posts bundle if split post JSON is not available
  }

  const staticPayload = await loadStaticPostsPayload();
  if (confirmedStaticHost) {
    staticModeDetected = true;
  }

  const post = staticPayload.posts.find((p) => p.slug === slug);
  if (!post) {
    throw new Error('Dispatch not found');
  }

  const related = staticPayload.posts
    .filter((p) => p.id !== post.id)
    .sort((a, b) => {
      const aMatch = a.category === post.category ? 0 : 1;
      const bMatch = b.category === post.category ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime();
    })
    .slice(0, 3);

  const fallbackResult = { post, related };
  cachedStaticPostMap.set(slug, fallbackResult);
  return fallbackResult;
}

export async function fetchAdsWithFallback(): Promise<PublicAd[]> {
  let confirmedStaticHost = staticModeDetected;
  if (!staticModeDetected) {
    try {
      const data = await fetchJsonStrict<{ ads?: PublicAd[] }>(withBase('/api/ads'));
      staticModeDetected = false;
      return Array.isArray(data.ads) ? data.ads : [];
    } catch (err) {
      if (err instanceof StaticHostResponseError) {
        confirmedStaticHost = true;
      }
      // Fall back cleanly to static ads snapshot
    }
  }

  if (cachedStaticAds) return cachedStaticAds;
  try {
    const data = await fetchJsonStrict<{ ads?: PublicAd[] }>(withBase('/static-data/ads.json'));
    if (confirmedStaticHost) {
      staticModeDetected = true;
    }
    cachedStaticAds = Array.isArray(data.ads) ? data.ads : [];
    return cachedStaticAds;
  } catch {
    return [];
  }
}
