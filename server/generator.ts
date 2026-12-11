import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  addLog,
  createPost,
  ensureUniqueSlug,
  getPostById,
  getSetting,
  getSiteById,
  updatePost,
} from './db.ts';
import { getGeminiApiKey } from './env.ts';
import { emitPublicPostPublished, emitPublicPostUpdated } from './events.ts';
import { sanitizePostHtml, slugify } from './security.ts';
import {
  escapeHtmlText,
  estimateReadingTime,
  extractPlainText,
  formatEditorialTitle,
  formatMetaDescription,
  formatSummaryText,
  normalizeSpaces,
  truncateAtWordBoundary,
} from './textUtils.ts';
import { generatePostThumbnail } from './thumbnails.ts';
import type { ChangeReport, PostRecord, PostStatus } from './types.ts';

interface GeneratedArticlePayload {
  title: string;
  slug: string;
  metaDescription: string;
  summary: string;
  tags: string[];
  contentHtml: string;
}

function getAiClient(): GoogleGenAI {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function resolveEditorialCategory(siteName: string, report?: ChangeReport): string {
  const hay = `${siteName} ${report?.currentTitle || ''} ${report?.reason || ''}`.toLowerCase();
  if (/\biptv\b|channel|streaming|live tv/.test(hay) && !/\bapk\b/.test(hay)) {
    return 'Channels & Streaming';
  }
  if (/\bapps?\s*store\b|\bapk\b|private\s*c\s*n|pcn|download/.test(hay)) {
    return 'Apps & Software';
  }
  if (/\bblogger\b|tech blog|mrxshahin\.blogspot|how to\b|troubleshooting|guides\b/.test(hay) || siteName.toLowerCase() === 'mrxshahin') {
    return 'Blogs & Guides';
  }
  if (/camellia\s*ai|avatar|assistant|concierge|\bai\b/.test(hay)) {
    return 'AI & New Features';
  }
  if (/charity|foundation|shop|e-commerce|catalog/.test(hay)) {
    return 'Shop & Community';
  }
  return 'Services & Platforms';
}

function buildGenerationPrompt(report: ChangeReport): string {
  return `You are the senior technical & product editor for M R S Auto Blog.
Write an engaging, reader-friendly editorial article covering the new features, blog posts, apps, channels, services, or releases observed on the destination below.

CRITICAL EDITORIAL & FACTUALITY RULES:
1. FOCUS ONLY ON USER-FACING VALUE: new features, inventions, blog guides, apps/APKs, streaming channels, products, and services.
2. NEVER write posts about GitHub commits or systemic developer plumbing (no commit logs/SHAs, Vite/Webpack/esbuild conflicts, dependency bumps, CI workflows, CSS refactors, or robotic telemetry like "3 new section heading(s)" or "similarity 14.6%").
3. ONLY use facts explicitly present in the MONITORING DATA below. NEVER invent features, numbers, dates, or quotes.
4. When rich data is available, aim for 700 to 1,300 words in clean semantic HTML.

REQUIRED HTML STRUCTURE (inside contentHtml):
- Use clean semantic HTML tags only: <h2>, <h3>, <p>, <ul>, <ol>, <li>, <blockquote>, <a href="...">, <strong>, <em>, <code>.
- Do NOT include an <h1> tag in contentHtml (the post page renders the H1 title separately).
- Include these clear sections as <h2> headings:
  1. Overview (what launched or what readers/users can explore right now)
  2. New Features, Channels, Apps & Highlights (concrete capabilities and releases from the report)
  3. Latest Guides, Offerings & Highlights (grounded in observed feeds, apps, channels, or sections)
  4. Why It Matters for Users (practical benefits based strictly on observed features)
  5. Visit the Site (include a clear link <a href="${report.siteUrl}">${report.siteName}</a>)
  6. Summary (brief editorial wrap-up)

MONITORING DATA:
${JSON.stringify(
  {
    siteName: report.siteName,
    siteUrl: report.siteUrl,
    isInitialDiscovery: report.isInitial,
    changeReason: report.reason,
    currentTitle: report.currentTitle,
    currentMetaDescription: report.currentMetaDescription,
    newPages: report.newPages.slice(0, 20),
    newHeadings: report.newHeadings.slice(0, 25),
    newNavItems: report.newNavItems.slice(0, 20),
    newLinks: report.newLinks.slice(0, 20),
    newRssItems: report.newRssItems.slice(0, 10),
    newGithubReleases: report.newGithubReleases.slice(0, 5),
    beforeSummary: report.beforeSummary,
    afterSummary: report.afterSummary,
    textDiffSnippet: report.textDiffSnippet,
    currentHeadings: report.currentHeadings.slice(0, 30),
    currentMainTextExcerpt: report.currentMainTextExcerpt.slice(0, 6000),
  },
  null,
  2
)}

OUTPUT REQUIREMENTS:
- title: Compelling SEO headline (45-68 characters).
- slug: URL-safe lowercase kebab-case slug.
- metaDescription: Accurate SEO meta description (120-158 characters).
- summary: Exactly 2 crisp sentences summarizing the update for the post card.
- tags: 3 to 5 relevant lowercase tags.
- contentHtml: Complete sanitized-ready editorial HTML body.`;
}

function isTransientAiError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  const errName = err instanceof Error ? err.name : '';
  return (
    errName === 'AbortError' ||
    errName === 'TimeoutError' ||
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('429') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('aborted') ||
    msg.includes('timeout') ||
    msg.includes('etimedout') ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed') ||
    msg.includes('not configured')
  );
}

function formatShortDateText(rawDate: string): string {
  if (!rawDate) return '';
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return rawDate;
  return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function buildGroundedFallbackArticle(report: ChangeReport): GeneratedArticlePayload {
  const siteNameEsc = escapeHtmlText(report.siteName);
  const siteUrlEsc = escapeHtmlText(report.siteUrl);
  const pageTitle = normalizeSpaces(report.currentTitle) || report.siteName;
  const rawMetaDesc = normalizeSpaces(report.currentMetaDescription);
  const safeMetaDesc = /free apk hosting service for upload and download apps/i.test(rawMetaDesc)
    ? ''
    : rawMetaDesc;
  const pageDesc =
    safeMetaDesc ||
    normalizeSpaces(report.textDiffSnippet) ||
    normalizeSpaces(report.currentMainTextExcerpt.split(/[.!?]+/).slice(0, 2).join('. ')) ||
    `${report.siteName} live web monitoring baseline and capability index.`;

  const uiNoiseHeadings = new Set([
    pageTitle.toLowerCase(),
    report.siteName.toLowerCase(),
    'search this blog',
    'pages',
    'posts',
    'pinned post',
    'menu',
    'home',
    'navigation',
  ]);
  const filteredHeadings = report.currentHeadings
    .map((h) => normalizeSpaces(h.text))
    .filter((t) => t.length >= 4 && !uiNoiseHeadings.has(t.toLowerCase()));
  const meaningfulHeading = filteredHeadings[0] || normalizeSpaces(report.newRssItems[0]?.title || '');

  const combinedHeadline = report.isInitial
    ? pageTitle.length < 18 && meaningfulHeading
      ? `${report.siteName}: ${meaningfulHeading}`
      : pageTitle.toLowerCase().startsWith(report.siteName.toLowerCase())
        ? pageTitle
        : report.siteName.length > 28 && pageTitle.length >= 24
          ? `${pageTitle} · ${report.siteName}`
          : `${report.siteName}: ${pageTitle}`
    : report.newRssItems[0]?.title
      ? `${report.siteName}: ${report.newRssItems[0].title}`
      : report.newHeadings[0]
        ? `${report.siteName}: ${report.newHeadings[0]} & Featured Highlights`
        : pageTitle.toLowerCase().startsWith(report.siteName.toLowerCase())
          ? `${pageTitle} — Latest Features & Updates`
          : `${report.siteName}: ${pageTitle} — Latest Features & Updates`;
  const rawTitle = formatEditorialTitle(combinedHeadline, 96);
  const title = rawTitle.length >= 16 ? rawTitle : formatEditorialTitle(`${report.siteName}: ${pageTitle}`, 96);

  const slug = slugify(`${report.siteName}-${report.isInitial ? 'spotlight' : 'features-update'}`);
  const firstSummarySentence = report.isInitial
    ? pageTitle.toLowerCase().includes(report.siteName.toLowerCase())
      ? `${pageTitle} is now featured on M R S Auto Blog.`
      : `${report.siteName} features ${pageTitle}.`
    : `Explore the latest updates on ${report.siteName}: ${report.reason}.`;
  const remainingBudget = Math.max(120, 278 - firstSummarySentence.length);
  const secondSummarySentence =
    pageDesc.length > 20
      ? formatSummaryText(pageDesc, remainingBudget)
      : `Discover verified apps, channels, guides, and tools available directly on ${report.siteName}.`;
  const summary = formatSummaryText(`${firstSummarySentence} ${secondSummarySentence}`, 285);
  const normalizedSiteToken = report.siteName.toLowerCase().replace(/\s+/g, '');
  const normalizedDescToken = pageDesc.toLowerCase().replace(/\s+/g, '');
  const metaCandidate =
    normalizedDescToken.includes(normalizedSiteToken) || pageDesc.length >= 125
      ? pageDesc
      : `${report.siteName} — ${pageDesc}`;
  const metaDescription = formatMetaDescription(metaCandidate, 158);

  // Extract distinct observed innovation statements & facts from live text
  const rawInnovationSource = /free apk hosting service for upload and download apps/i.test(report.currentMetaDescription)
    ? report.currentMainTextExcerpt
    : `${report.currentMetaDescription}. ${report.currentMainTextExcerpt}`;
  const innovationSentences = Array.from(
    new Set(
      rawInnovationSource
        .split(/(?<=[.!?])\s+/)
        .map((s) => normalizeSpaces(s))
        .filter(
          (s) =>
            s.length >= 28 &&
            s.length <= 320 &&
            !/^(English|Sign In|Free APK hosting service|Offers integration solutions)/i.test(s)
        )
    )
  ).slice(0, 8);

  const innovationListHtml =
    innovationSentences.length > 0
      ? `<ul>\n${innovationSentences.map((s) => `      <li>${escapeHtmlText(s)}</li>`).join('\n')}\n    </ul>`
      : `<p>${escapeHtmlText(pageDesc)}</p>`;

  // RSS Feed & Published Guides Section (real links, dates, summaries)
  let rssSectionHtml = '';
  if (report.newRssItems.length > 0) {
    const items = report.newRssItems
      .slice(0, 10)
      .map((item) => {
        const titleHtml = item.link
          ? `<a href="${escapeHtmlText(item.link)}"><strong>${escapeHtmlText(item.title)}</strong></a>`
          : `<strong>${escapeHtmlText(item.title)}</strong>`;
        const dateStr = formatShortDateText(item.pubDate);
        const dateHtml = dateStr ? ` <em>(${escapeHtmlText(dateStr)})</em>` : '';
        const sumHtml = item.summary ? ` — ${escapeHtmlText(truncateAtWordBoundary(item.summary, 220))}` : '';
        return `<li>${titleHtml}${dateHtml}${sumHtml}</li>`;
      })
      .join('\n      ');
    rssSectionHtml = `
    <h3>Published Dispatches &amp; Feed Releases</h3>
    <p>Live syndication checks discovered ${report.newRssItems.length} active feed ${report.newRssItems.length === 1 ? 'entry' : 'entries'} from ${siteNameEsc}:</p>
    <ul>
      ${items}
    </ul>`;
  }

  // Public App / Version Releases Section (excludes commits)
  let githubSectionHtml = '';
  if (report.newGithubReleases.length > 0) {
    const relItems = report.newGithubReleases
      .slice(0, 5)
      .map((rel) => {
        const tagLink = rel.url
          ? `<a href="${escapeHtmlText(rel.url)}"><strong>${escapeHtmlText(rel.tagName)}</strong></a>`
          : `<strong>${escapeHtmlText(rel.tagName)}</strong>`;
        const bodyTxt = rel.body ? ` — ${escapeHtmlText(truncateAtWordBoundary(rel.body, 200))}` : '';
        return `<li>Release ${tagLink}: ${escapeHtmlText(rel.name)}${bodyTxt}</li>`;
      })
      .join('\n      ');

    githubSectionHtml = `
    <h3>Latest Public Releases</h3>
    <ul>
      ${relItems}
    </ul>`;
  }

  // Structural Headings & Indexed Pages
  let structureSectionHtml = '';
  if (filteredHeadings.length > 0 || report.newPages.length > 0 || report.newNavItems.length > 0) {
    const navLine =
      report.newNavItems.length > 0
        ? `<p><strong>Observed Navigation Structure:</strong> ${report.newNavItems
            .slice(0, 12)
            .map((n) => escapeHtmlText(n))
            .join(' · ')}.</p>`
        : '';
    const headingItems = filteredHeadings
      .slice(0, 10)
      .map((h) => `<li>${escapeHtmlText(h)}</li>`)
      .join('\n      ');
    const pageItems = report.newPages
      .slice(0, 8)
      .map((u) => `<li><a href="${escapeHtmlText(u)}"><code>${escapeHtmlText(u)}</code></a></li>`)
      .join('\n      ');
    structureSectionHtml = `
    ${navLine}
    ${headingItems ? `<h3>Highlights &amp; Available Sections</h3><ul>\n      ${headingItems}\n    </ul>` : ''}
    ${pageItems ? `<h3>Featured Pages &amp; Sections</h3><ul>\n      ${pageItems}\n    </ul>` : ''}`;
  }

  // Linked Destinations discovered on the page
  const externalLinks = report.newLinks
    .filter((l) => l.text && l.text.length >= 3 && !l.href.includes('upload-apk.com/login') && !l.href.includes('upload-apk.com/register'))
    .slice(0, 8);
  const linkedResourcesHtml =
    externalLinks.length > 0
      ? `<h3>Quick Links &amp; Related Resources</h3>
    <ul>
      ${externalLinks
        .map((l) => `<li><a href="${escapeHtmlText(l.href)}">${escapeHtmlText(l.text)}</a></li>`)
        .join('\n      ')}
    </ul>`
      : '';

  const excerptClean = truncateAtWordBoundary(report.currentMainTextExcerpt, 480);
  const excerptHtml =
    excerptClean && excerptClean.length >= 60
      ? `<blockquote><p>${escapeHtmlText(excerptClean)}${report.currentMainTextExcerpt.length > 480 ? '…' : ''}</p></blockquote>`
      : '';

  const rawHtml = `
    <h2>Overview</h2>
    <p>${
      report.isInitial
        ? `<strong>${siteNameEsc}</strong> (<a href="${siteUrlEsc}">${siteUrlEsc}</a>) is live with <strong>${escapeHtmlText(pageTitle)}</strong>. Below is a clear walkthrough of its newest features, apps, channels, guides, and offerings available right now.`
        : `New user-facing updates are now live on <strong>${siteNameEsc}</strong> (<a href="${siteUrlEsc}">${siteUrlEsc}</a>): <strong>${escapeHtmlText(report.reason)}</strong>.`
    }</p>

    <h2>Features, Channels &amp; Highlights</h2>
    ${innovationListHtml}
    ${excerptHtml}

    <h2>Latest Releases, Posts &amp; Additions</h2>
    ${rssSectionHtml || githubSectionHtml ? `${rssSectionHtml}${githubSectionHtml}` : `<p>Featured experience on <strong>${escapeHtmlText(pageTitle)}</strong>: ${escapeHtmlText(pageDesc)}</p>`}

    <h2>What You Can Explore</h2>
    ${structureSectionHtml || `<p>${escapeHtmlText(pageDesc)}</p>`}
    ${linkedResourcesHtml}

    <h2>Why It Matters</h2>
    <p>From interactive apps and live streaming channels to step-by-step tech guides and digital services, ${siteNameEsc} delivers practical tools built directly for everyday visitors and users.</p>

    <h2>Visit ${siteNameEsc}</h2>
    <p>Try the latest features, apps, channels, and updates directly at <a href="${siteUrlEsc}">${siteNameEsc}</a>.</p>

    <h2>Summary</h2>
    <p>M R S Auto Blog continuously tracks new features, blog posts, apps, and channels across ${siteNameEsc} so readers stay up to date as new experiences go live.</p>
  `;

  const category = resolveEditorialCategory(report.siteName, report);
  const tags = Array.from(
    new Set(
      [
        slugify(report.siteName),
        slugify(category),
        report.isInitial ? 'featured' : 'new-features',
        report.newRssItems.length > 0 ? 'blogs' : '',
        'releases',
      ].filter(Boolean)
    )
  ).slice(0, 5);

  return {
    title,
    slug,
    metaDescription,
    summary,
    tags,
    contentHtml: sanitizePostHtml(rawHtml),
  };
}

const TEXT_MODELS = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'] as const;
const modelCooldownUntil: Record<string, number> = {};
let geminiTextQueue: Promise<void> = Promise.resolve();
let lastGeminiTextCallAt = 0;

function scheduleGeminiTextCall<T>(task: () => Promise<T>): Promise<T> {
  const run = geminiTextQueue.then(async () => {
    const elapsed = Date.now() - lastGeminiTextCallAt;
    const minSpacingMs = 1600;
    if (elapsed < minSpacingMs) {
      await new Promise((r) => setTimeout(r, minSpacingMs - elapsed));
    }
    lastGeminiTextCallAt = Date.now();
    return task();
  });
  geminiTextQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function summarizeAiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: string } };
      if (parsed?.error?.message) {
        return parsed.error.message.split('\n')[0].slice(0, 180);
      }
    } catch {
      // ignore non-JSON
    }
  }
  return raw.split('\n')[0].slice(0, 180);
}

function extractRetryWaitMs(err: unknown): number | null {
  const raw = err instanceof Error ? err.message : String(err);
  const match = raw.match(/retryDelay["']?\s*:\s*["']?(\d+(?:\.\d+)?)s/i);
  if (!match) return null;
  const sec = Number(match[1]);
  if (!Number.isFinite(sec) || sec <= 0) return null;
  return Math.min(8000, Math.ceil(sec * 1000));
}

async function callGeminiForArticle(
  report: ChangeReport
): Promise<{ article: GeneratedArticlePayload; usedAiAuthoring: boolean; fallbackReason?: string }> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    return {
      article: buildGroundedFallbackArticle(report),
      usedAiAuthoring: false,
      fallbackReason: 'GEMINI_API_KEY not configured',
    };
  }

  const availableModels = TEXT_MODELS.filter((m) => Date.now() >= (modelCooldownUntil[m] ?? 0));
  if (availableModels.length === 0) {
    return {
      article: buildGroundedFallbackArticle(report),
      usedAiAuthoring: false,
      fallbackReason: 'Gemini text models in temporary RPM cooldown; grounded authoring active',
    };
  }

  const ai = getAiClient();
  const prompt = buildGenerationPrompt(report);
  let response: Awaited<ReturnType<typeof ai.models.generateContent>> | null = null;
  let lastErr: unknown;

  for (let i = 0; i < availableModels.length; i++) {
    const model = availableModels[i];
    const thinkingLevel = model === 'gemini-3.5-flash-lite' ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW;
    try {
      response = await scheduleGeminiTextCall(() =>
        ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            abortSignal: AbortSignal.timeout(18000),
            thinkingConfig: { thinkingLevel },
            systemInstruction:
              'You are an objective editorial technology journalist. Never fabricate metrics, features, or quotes. Output valid JSON matching the requested schema.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                slug: { type: Type.STRING },
                metaDescription: { type: Type.STRING },
                summary: { type: Type.STRING },
                tags: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                contentHtml: { type: Type.STRING },
              },
              required: ['title', 'slug', 'metaDescription', 'summary', 'tags', 'contentHtml'],
            },
          },
        })
      );
      break;
    } catch (err) {
      lastErr = err;
      if (!isTransientAiError(err)) {
        throw err;
      }
      const rawLower = (err instanceof Error ? err.message : String(err)).toLowerCase();
      if (rawLower.includes('limit: 0') || rawLower.includes('403') || rawLower.includes('permission')) {
        modelCooldownUntil[model] = Date.now() + 60 * 60 * 1000;
      } else if (
        rawLower.includes('429') ||
        rawLower.includes('quota') ||
        rawLower.includes('resource_exhausted')
      ) {
        modelCooldownUntil[model] = Date.now() + 60 * 1000;
      } else if (rawLower.includes('aborted') || rawLower.includes('timeout')) {
        modelCooldownUntil[model] = Date.now() + 20 * 1000;
      }
      if (i < availableModels.length - 1) {
        const retryWait = extractRetryWaitMs(err) ?? 1200;
        await new Promise((r) => setTimeout(r, retryWait));
      }
    }
  }

  if (!response) {
    const reason = summarizeAiError(lastErr || 'Gemini unavailable');
    return {
      article: buildGroundedFallbackArticle(report),
      usedAiAuthoring: false,
      fallbackReason: reason,
    };
  }

  const rawText = response.text?.trim();
  if (!rawText) {
    return {
      article: buildGroundedFallbackArticle(report),
      usedAiAuthoring: false,
      fallbackReason: 'Gemini returned an empty response',
    };
  }

  let parsed: Partial<GeneratedArticlePayload>;
  try {
    parsed = JSON.parse(rawText) as Partial<GeneratedArticlePayload>;
  } catch {
    return {
      article: buildGroundedFallbackArticle(report),
      usedAiAuthoring: false,
      fallbackReason: 'Gemini returned invalid JSON payload',
    };
  }

  if (!parsed.title || !parsed.contentHtml) {
    return {
      article: buildGroundedFallbackArticle(report),
      usedAiAuthoring: false,
      fallbackReason: 'Gemini JSON response missing required fields',
    };
  }

  const cleanAiTitle = formatEditorialTitle(String(parsed.title), 96);
  const cleanAiSummary = formatSummaryText(
    String(parsed.summary || parsed.metaDescription || cleanAiTitle),
    285
  ) || `${cleanAiTitle}.`;
  const cleanAiMeta = formatMetaDescription(
    String(parsed.metaDescription || cleanAiSummary || cleanAiTitle),
    158
  );

  return {
    usedAiAuthoring: true,
    article: {
      title: cleanAiTitle,
      slug: slugify(parsed.slug || cleanAiTitle),
      metaDescription: cleanAiMeta,
      summary: cleanAiSummary,
      tags: Array.isArray(parsed.tags)
        ? parsed.tags.map((t) => normalizeSpaces(String(t)).toLowerCase()).filter(Boolean).slice(0, 6)
        : [slugify(report.siteName)],
      contentHtml: sanitizePostHtml(String(parsed.contentHtml)),
    },
  };
}

export async function generateAndSavePostFromReport(report: ChangeReport): Promise<PostRecord> {
  const site = await getSiteById(report.siteId);
  const draftMode = (await getSetting('draft_mode')) === 'true';
  const status: PostStatus = draftMode ? 'draft' : 'published';

  const { article, usedAiAuthoring, fallbackReason: authoringFallback } = await callGeminiForArticle(report);
  const uniqueSlug = await ensureUniqueSlug(article.slug);
  const readingTimeMinutes = estimateReadingTime(article.contentHtml);

  const thumbResult = await generatePostThumbnail({
    title: article.title,
    siteName: report.siteName,
    slug: uniqueSlug,
    themeColor: site?.themeColor,
    sourceImageUrl: report.heroImageUrl,
    sourceImageUrls: report.candidateHeroImageUrls,
  });

  if (thumbResult.source === 'ai-image') {
    await addLog({
      level: 'success',
      siteId: report.siteId,
      siteName: report.siteName,
      action: 'thumbnail_generated',
      message: `Generated Gemini 16:9 thumbnail for "${article.title}"`,
    });
  } else if (thumbResult.source === 'live-og-image') {
    await addLog({
      level: 'info',
      siteId: report.siteId,
      siteName: report.siteName,
      action: 'thumbnail_generated',
      message: `Composited live site preview 16:9 thumbnail for "${article.title}"`,
      details: thumbResult.fallbackReason,
    });
  } else {
    await addLog({
      level: 'info',
      siteId: report.siteId,
      siteName: report.siteName,
      action: 'thumbnail_fallback',
      message: `Generated editorial SVG/PNG thumbnail for "${article.title}"`,
      details: thumbResult.fallbackReason,
    });
  }

  const post = await createPost({
    siteId: report.siteId,
    siteName: report.siteName,
    siteUrl: report.siteUrl,
    title: article.title,
    slug: uniqueSlug,
    metaDescription: article.metaDescription,
    summary: article.summary,
    contentHtml: article.contentHtml,
    tags: article.tags,
    category: resolveEditorialCategory(report.siteName, report),
    changeHash: report.changeHash,
    changeReport: report,
    status,
    readingTimeMinutes,
    thumbnailUrl: `/thumbnails/${uniqueSlug}.png`,
    thumbnailData: thumbResult.buffer,
  });

  await addLog({
    level: usedAiAuthoring ? 'success' : 'info',
    siteId: report.siteId,
    siteName: report.siteName,
    action: usedAiAuthoring ? 'post_generated' : 'post_generated_fallback',
    message: `${status === 'draft' ? 'Drafted' : 'Published'} post "${post.title}"${usedAiAuthoring ? '' : ' (grounded editorial fallback)'}`,
    details: authoringFallback
      ? `Slug: ${post.slug} (${post.readingTimeMinutes} min read) | AI fallback: ${authoringFallback}`
      : `Slug: ${post.slug} (${post.readingTimeMinutes} min read)`,
  });

  emitPublicPostPublished(post);
  return post;
}

export async function regeneratePostContent(postId: number): Promise<PostRecord> {
  const existing = await getPostById(postId);
  if (!existing) {
    throw new Error('Post not found');
  }

  const site = existing.siteId ? await getSiteById(existing.siteId) : null;

  const report: ChangeReport = existing.changeReport ?? {
    siteId: existing.siteId ?? 0,
    siteName: existing.siteName,
    siteUrl: existing.siteUrl,
    isInitial: true,
    meaningful: true,
    reason: 'Manual regeneration from saved post context',
    changeHash: existing.changeHash,
    newPages: [],
    removedPages: [],
    newHeadings: [],
    removedHeadings: [],
    newNavItems: [],
    newLinks: [],
    newRssItems: [],
    newGithubCommits: [],
    newGithubReleases: [],
    beforeSummary: '',
    afterSummary: existing.summary,
    textDiffSnippet: existing.summary,
    currentTitle: existing.title,
    currentMetaDescription: existing.metaDescription,
    currentHeadings: [],
    currentMainTextExcerpt: extractPlainText(existing.contentHtml).slice(0, 4000),
  };

  const { article, usedAiAuthoring, fallbackReason: authoringFallback } = await callGeminiForArticle(report);
  const readingTimeMinutes = estimateReadingTime(article.contentHtml);

  const thumbResult = await generatePostThumbnail({
    title: article.title,
    siteName: existing.siteName,
    slug: existing.slug,
    themeColor: site?.themeColor,
    sourceImageUrl: report.heroImageUrl,
    sourceImageUrls: report.candidateHeroImageUrls,
  });

  const updated = await updatePost(postId, {
    title: article.title,
    metaDescription: article.metaDescription,
    summary: article.summary,
    tags: article.tags,
    contentHtml: article.contentHtml,
    readingTimeMinutes,
    thumbnailData: thumbResult.buffer,
  });

  if (!updated) throw new Error('Failed to update post');

  await addLog({
    level: usedAiAuthoring ? 'success' : 'info',
    siteId: existing.siteId,
    siteName: existing.siteName,
    action: 'post_regenerated',
    message: `Regenerated post "${updated.title}"${usedAiAuthoring ? '' : ' (grounded editorial fallback)'}`,
    details: authoringFallback,
  });

  emitPublicPostUpdated(updated);
  return updated;
}

export async function regeneratePostThumbnailOnly(postId: number): Promise<PostRecord> {
  const existing = await getPostById(postId);
  if (!existing) {
    throw new Error('Post not found');
  }
  const site = existing.siteId ? await getSiteById(existing.siteId) : null;

  const thumbResult = await generatePostThumbnail({
    title: existing.title,
    siteName: existing.siteName,
    slug: existing.slug,
    themeColor: site?.themeColor,
    sourceImageUrl: existing.changeReport?.heroImageUrl,
    sourceImageUrls: existing.changeReport?.candidateHeroImageUrls,
  });

  const updated = await updatePost(postId, {
    thumbnailData: thumbResult.buffer,
  });
  if (!updated) throw new Error('Failed to update thumbnail');

  await addLog({
    level: thumbResult.usedAiImage ? 'success' : 'info',
    siteId: existing.siteId,
    siteName: existing.siteName,
    action: 'thumbnail_regenerated',
    message: `Regenerated thumbnail for "${updated.title}"`,
    details: thumbResult.fallbackReason,
  });

  emitPublicPostUpdated(updated);
  return updated;
}
