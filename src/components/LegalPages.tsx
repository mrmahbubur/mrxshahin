import { ArrowLeft, BookOpen, CheckCircle2, ExternalLink, FileText, Info, Mail, Megaphone, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  categoryToSlug,
  fetchAdsWithFallback,
  fetchPostsWithFallback,
  isStaticMode,
  toRouteHref,
  withBase,
} from '../lib/paths';
import { updateClientSeo } from '../lib/seo';
import type { CategoryCount, PublicAd } from '../types';
import { SponsoredAdUnit } from './SponsoredAdUnit';

export type LegalPageKind = 'about' | 'privacy' | 'terms' | 'disclosure' | 'contact' | 'guides';

interface LegalPageProps {
  kind: LegalPageKind;
  onNavigate: (path: string) => void;
}

interface ArchiveStatsState {
  totalPosts: number;
  categories: CategoryCount[];
  ads: PublicAd[];
  lastUpdatedIso: string;
}

const PAGE_SEO: Record<LegalPageKind, { title: string; description: string; path: string }> = {
  about: {
    title: 'About Us – M R S Auto Blog',
    description: 'Learn how M R S Auto Blog monitors websites and publishes verified dispatches across AI tools, apps, streaming channels, and guides.',
    path: '/about',
  },
  privacy: {
    title: 'Privacy Policy – M R S Auto Blog',
    description: 'Read the M R S Auto Blog Privacy Policy detailing minimal security telemetry, contact form handling, and outbound partner links.',
    path: '/privacy',
  },
  terms: {
    title: 'Terms of Service – M R S Auto Blog',
    description: 'Review M R S Auto Blog Terms of Service covering live source attribution, partner disclosures, and acceptable publication use.',
    path: '/terms',
  },
  disclosure: {
    title: 'Affiliate Disclosure – M R S Auto Blog',
    description: 'Transparent affiliate and advertising disclosure for M R S Auto Blog, explaining sponsored partner links, commissions, and editorial independence.',
    path: '/disclosure',
  },
  contact: {
    title: 'Contact – M R S Auto Blog',
    description: 'Contact the M R S Auto Blog editorial desk for site corrections, source updates, syndication questions, or affiliate partnership inquiries.',
    path: '/contact',
  },
  guides: {
    title: 'Guides Template – M R S Auto Blog',
    description: 'Reusable guide and comparison template for M R S Auto Blog with direct answers, step-by-step instructions, author attribution, and update dates.',
    path: '/guides',
  },
};

function formatDisplayDate(iso: string): string {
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

export function LegalPages({ kind, onNavigate }: LegalPageProps) {
  const [stats, setStats] = useState<ArchiveStatsState>({
    totalPosts: 0,
    categories: [],
    ads: [],
    lastUpdatedIso: new Date().toISOString(),
  });

  useEffect(() => {
    const seo = PAGE_SEO[kind];
    updateClientSeo({
      title: seo.title,
      description: seo.description,
      canonicalPath: seo.path,
    });
  }, [kind]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetchPostsWithFallback({ page: 1, limit: 1 }),
      fetchAdsWithFallback(),
    ])
      .then(([postsData, adsData]) => {
        if (cancelled) return;
        const latestDate = postsData.posts[0]?.updatedAt || postsData.posts[0]?.publishedAt || new Date().toISOString();
        setStats({
          totalPosts: postsData.total,
          categories: postsData.categories || [],
          ads: adsData,
          lastUpdatedIso: latestDate,
        });
      })
      .catch(() => {
        // leave default fallback stats silently
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const navItems: Array<{ kind: LegalPageKind; path: string; label: string }> = [
    { kind: 'about', path: '/about', label: 'About' },
    { kind: 'guides', path: '/guides', label: 'Guides Template' },
    { kind: 'disclosure', path: '/disclosure', label: 'Affiliate Disclosure' },
    { kind: 'privacy', path: '/privacy', label: 'Privacy Policy' },
    { kind: 'terms', path: '/terms', label: 'Terms' },
    { kind: 'contact', path: '/contact', label: 'Contact' },
  ];

  return (
    <main className="mx-auto max-w-4xl px-4 sm:px-6 py-10 sm:py-14">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800 pb-5">
        <a
          href={toRouteHref('/')}
          onClick={(e) => {
            e.preventDefault();
            onNavigate('/');
          }}
          className="inline-flex items-center gap-2 text-sm font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Latest Dispatches
        </a>

        <nav aria-label="Trust and editorial pages" className="flex flex-wrap items-center gap-4 text-xs font-medium">
          {navItems.map((item) => (
            <a
              key={item.kind}
              href={toRouteHref(item.path)}
              onClick={(e) => {
                e.preventDefault();
                onNavigate(item.path);
              }}
              aria-current={kind === item.kind ? 'page' : undefined}
              className={`transition-colors ${
                kind === item.kind
                  ? 'text-zinc-950 dark:text-white underline underline-offset-4 decoration-blue-600'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
              }`}
            >
              {item.label}
            </a>
          ))}
        </nav>
      </div>

      {kind === 'about' && <AboutPageContent stats={stats} onNavigate={onNavigate} />}
      {kind === 'disclosure' && <DisclosurePageContent stats={stats} onNavigate={onNavigate} />}
      {kind === 'guides' && <GuidesTemplateContent onNavigate={onNavigate} />}
      {kind === 'privacy' && <PrivacyPolicyContent lastUpdatedIso={stats.lastUpdatedIso} onNavigate={onNavigate} />}
      {kind === 'terms' && <TermsOfServiceContent lastUpdatedIso={stats.lastUpdatedIso} onNavigate={onNavigate} />}
      {kind === 'contact' && <ContactPageContent />}
    </main>
  );
}

function AboutPageContent({
  stats,
  onNavigate,
}: {
  stats: ArchiveStatsState;
  onNavigate: (path: string) => void;
}) {
  return (
    <article className="space-y-8 text-zinc-700 dark:text-zinc-300 leading-relaxed">
      <header className="space-y-3">
        <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-400">
          <Info className="h-4 w-4" />
          About This Publication
        </div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">
          About M R S Auto Blog
        </h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Last updated:{' '}
          <time dateTime={stats.lastUpdatedIso}>{formatDisplayDate(stats.lastUpdatedIso)}</time>
        </p>
      </header>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          1. Who Runs M R S Auto Blog &amp; Why It Exists
        </h2>
        <p>
          M R S Auto Blog is an independent editorial publication connected to the{' '}
          <a
            href="https://mrxshahin.ai.studio"
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-700 dark:text-blue-400 underline underline-offset-2"
          >
            M R S project hub (mrxshahin.ai.studio)
          </a>
          . It monitors public web releases, RSS/Atom feeds, sitemaps, and repository updates to publish concise, source-linked dispatches on software launches, AI tools, apps, streaming channels, and guides.
        </p>
        {stats.totalPosts > 0 && (
          <p>
            The live archive currently indexes{' '}
            <strong className="font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
              {stats.totalPosts}
            </strong>{' '}
            published {stats.totalPosts === 1 ? 'dispatch' : 'dispatches'} across{' '}
            <strong className="font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
              {stats.categories.length}
            </strong>{' '}
            topic categories, calculated directly from the database.
          </p>
        )}
      </section>

      {stats.categories.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
            2. Topics Covered
          </h2>
          <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            {stats.categories.map((cat) => (
              <li
                key={cat.category}
                className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#131822] px-4 py-3 flex items-center justify-between"
              >
                <a
                  href={toRouteHref(`/category/${categoryToSlug(cat.category)}`)}
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate(`/category/${categoryToSlug(cat.category)}`);
                  }}
                  className="font-medium text-blue-700 dark:text-blue-400 hover:underline"
                >
                  {cat.category}
                </a>
                <span className="font-mono text-xs text-zinc-500 tabular-nums">
                  {cat.count} {cat.count === 1 ? 'post' : 'posts'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          3. Grounded Source Verification &amp; Transparency
        </h2>
        <p>
          Every dispatch cites the live website or repository snapshot it summarizes. We do not publish fabricated customer counts, invented product reviews, or unverified star ratings. Partner placements and monetization rules are documented on our{' '}
          <a
            href={toRouteHref('/disclosure')}
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/disclosure');
            }}
            className="text-blue-700 dark:text-blue-400 underline underline-offset-2"
          >
            Affiliate &amp; Advertising Disclosure
          </a>{' '}
          page.
        </p>
        <div className="rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 bg-white dark:bg-[#131822] p-4 text-xs text-zinc-600 dark:text-zinc-400">
          [ADD YOUR OWN EXPERIENCE HERE: Add your publisher biography, editorial workflow notes, or direct contact email if you want readers and search engines to see additional background.]
        </div>
      </section>
    </article>
  );
}

function DisclosurePageContent({
  stats,
  onNavigate,
}: {
  stats: ArchiveStatsState;
  onNavigate: (path: string) => void;
}) {
  return (
    <article className="space-y-8 text-zinc-700 dark:text-zinc-300 leading-relaxed">
      <header className="space-y-3">
        <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-400">
          <Megaphone className="h-4 w-4" />
          Advertising &amp; Partner Links
        </div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">
          Affiliate &amp; Advertising Disclosure
        </h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Last updated:{' '}
          <time dateTime={stats.lastUpdatedIso}>{formatDisplayDate(stats.lastUpdatedIso)}</time>
        </p>
      </header>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          1. Affiliate Partnerships
        </h2>
        <p>
          M R S Auto Blog includes clearly labeled sponsored recommendations and affiliate partner links alongside editorial dispatches. When you click an affiliate link and complete a qualifying purchase or action on a partner website, M R S Auto Blog may earn an affiliate commission at no extra cost to you.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          2. Link Labeling &amp; Editorial Independence
        </h2>
        <ul className="list-disc pl-6 space-y-2">
          <li>
            <strong>Explicit Disclosure:</strong> Every partner card displays a visible <em>Sponsored</em> label and a direct link back to this disclosure.
          </li>
          <li>
            <strong>Crawler &amp; Security Attributes:</strong> All outbound affiliate and partner links use{' '}
            <code className="font-mono text-xs">rel=&quot;sponsored noopener noreferrer&quot;</code>.
          </li>
          <li>
            <strong>Editorial Separation:</strong> Monitored website dispatches are generated from observable source updates and are not paid placements unless explicitly marked.
          </li>
        </ul>
      </section>

      {stats.ads.length > 0 && (
        <section className="space-y-4">
          <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
            3. Active Partner Placements ({stats.ads.length})
          </h2>
          <div className="space-y-4">
            {stats.ads.map((ad) => (
              <SponsoredAdUnit key={ad.id} ad={ad} variant="inline" onNavigate={onNavigate} />
            ))}
          </div>
        </section>
      )}
    </article>
  );
}

function GuidesTemplateContent({ onNavigate }: { onNavigate: (path: string) => void }) {
  return (
    <article className="space-y-8 text-zinc-700 dark:text-zinc-300 leading-relaxed">
      <header className="space-y-3 border-b border-zinc-200 dark:border-zinc-800 pb-6">
        <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-400">
          <BookOpen className="h-4 w-4" />
          Reusable Guides Page Template
        </div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">
          [GUIDE TITLE: Clear How-To or Honest Comparison]
        </h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Author: <strong className="text-zinc-700 dark:text-zinc-200">[AUTHOR NAME]</strong> · Published:{' '}
          <span>[YYYY-MM-DD]</span> · Last updated: <span>[YYYY-MM-DD]</span>
        </p>
      </header>

      <section className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#131822] p-5 space-y-2">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          Direct Answer
        </h2>
        <p className="text-sm">
          [DIRECT 2 TO 3 SENTENCE ANSWER EXPLAINING WHO THIS GUIDE IS FOR AND THE MAIN TAKEAWAY.]
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          Step-by-Step Walkthrough
        </h2>
        <ol className="list-decimal pl-6 space-y-2 text-sm">
          <li>[STEP 1: Describe the exact first action using real tool or product names.]</li>
          <li>[STEP 2: Add your own verified screenshot or photo with explicit width, height, and descriptive alt text.]</li>
          <li>[STEP 3: Explain how to verify the outcome and link to official documentation.]</li>
        </ol>
        <div className="rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 p-4 text-xs text-zinc-500 dark:text-zinc-400">
          [ADD YOUR OWN EXPERIENCE HERE: Insert hands-on notes, real measurements, or local caveats without inventing claims.]
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          Comparison Table Template
        </h2>
        <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#131822]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 dark:border-zinc-800 text-zinc-500">
              <tr>
                <th className="px-4 py-3 font-semibold">Option</th>
                <th className="px-4 py-3 font-semibold">Best For</th>
                <th className="px-4 py-3 font-semibold">Key Requirement / Spec</th>
                <th className="px-4 py-3 font-semibold">Source Link</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              <tr>
                <td className="px-4 py-3 font-medium">[OPTION A NAME]</td>
                <td className="px-4 py-3">[REAL USE CASE]</td>
                <td className="px-4 py-3">[VERIFIED SPEC OR PRICE]</td>
                <td className="px-4 py-3">[OFFICIAL URL]</td>
              </tr>
              <tr>
                <td className="px-4 py-3 font-medium">[OPTION B NAME]</td>
                <td className="px-4 py-3">[REAL USE CASE]</td>
                <td className="px-4 py-3">[VERIFIED SPEC OR PRICE]</td>
                <td className="px-4 py-3">[OFFICIAL URL]</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="text-xs text-zinc-500">
          Looking for live published guides? Browse the{' '}
          <a
            href={toRouteHref('/category/blogs-and-guides')}
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/category/blogs-and-guides');
            }}
            className="text-blue-700 dark:text-blue-400 underline"
          >
            Blogs &amp; Guides archive
          </a>
          .
        </p>
      </section>
    </article>
  );
}

function PrivacyPolicyContent({
  lastUpdatedIso,
  onNavigate,
}: {
  lastUpdatedIso: string;
  onNavigate: (path: string) => void;
}) {
  return (
    <article className="space-y-8 text-zinc-700 dark:text-zinc-300 leading-relaxed">
      <header className="space-y-3">
        <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-400">
          <ShieldCheck className="h-4 w-4" />
          Privacy &amp; Data Handling
        </div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">
          Privacy Policy
        </h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Last updated: <time dateTime={lastUpdatedIso}>{formatDisplayDate(lastUpdatedIso)}</time>
        </p>
      </header>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          1. Overview &amp; Data Minimization
        </h2>
        <p>
          M R S Auto Blog is a public editorial publication that documents software releases, web platform updates, and technical guides. We collect only the minimum information required to serve pages reliably, protect the service from abuse, and respond to voluntary inquiries.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          2. Information We Process
        </h2>
        <ul className="list-disc pl-6 space-y-2">
          <li>
            <strong>Server &amp; Security Telemetry:</strong> Standard HTTP request metadata (such as IP address for short-lived rate limiting and transport security) is processed transiently in server memory to mitigate automated abuse and maintain availability.
          </li>
          <li>
            <strong>Voluntary Contact Submissions:</strong> When you submit a message through our{' '}
            <a
              href={toRouteHref('/contact')}
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/contact');
              }}
              className="text-blue-700 dark:text-blue-400 underline underline-offset-2"
            >
              Contact page
            </a>
            , your name, subject, and message metadata are recorded so our editorial team can review and address your inquiry. Do not include sensitive personal, financial, or account credentials in contact messages.
          </li>
          <li>
            <strong>No Reader Tracking Cookies or Payments:</strong> M R S Auto Blog does not require reader accounts, does not set behavioral advertising cookies, and never collects or stores payment card numbers.
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          3. Affiliate &amp; Outbound Links
        </h2>
        <p>
          Dispatches and clearly labeled partner placements link to external websites and partner platforms (see our{' '}
          <a
            href={toRouteHref('/disclosure')}
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/disclosure');
            }}
            className="text-blue-700 dark:text-blue-400 underline underline-offset-2"
          >
            Affiliate Disclosure
          </a>
          ). Clicking an outbound link leaves M R S Auto Blog, and any interactions on third-party sites are governed by their respective privacy policies. Aggregate, non-identifying impression and click counters may be recorded for active partner placements.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          4. Security Safeguards &amp; Contact
        </h2>
        <p>
          All traffic in production is served over HTTPS with strict transport and content security headers, server-side input validation, and parameterized database queries. If you have questions about data handling or would like an inquiry removed, please reach out via our{' '}
          <a
            href={toRouteHref('/contact')}
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/contact');
            }}
            className="text-blue-700 dark:text-blue-400 underline underline-offset-2"
          >
            Contact page
          </a>
          .
        </p>
      </section>
    </article>
  );
}

function TermsOfServiceContent({
  lastUpdatedIso,
  onNavigate,
}: {
  lastUpdatedIso: string;
  onNavigate: (path: string) => void;
}) {
  return (
    <article className="space-y-8 text-zinc-700 dark:text-zinc-300 leading-relaxed">
      <header className="space-y-3">
        <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-400">
          <FileText className="h-4 w-4" />
          Publication Guidelines
        </div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">
          Terms of Service
        </h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Last updated: <time dateTime={lastUpdatedIso}>{formatDisplayDate(lastUpdatedIso)}</time>
        </p>
      </header>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          1. Editorial Purpose &amp; Attribution
        </h2>
        <p>
          M R S Auto Blog publishes informational dispatches derived from publicly accessible websites, feeds, and release notes. Each dispatch cites the originating live source. Trademarks, product names, and external websites remain the property of their respective owners.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          2. Affiliate &amp; Partner Disclosures
        </h2>
        <p>
          Certain placements on M R S Auto Blog are marked as partner offers or sponsored links (detailed on our{' '}
          <a
            href={toRouteHref('/disclosure')}
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/disclosure');
            }}
            className="text-blue-700 dark:text-blue-400 underline underline-offset-2"
          >
            Affiliate Disclosure
          </a>
          ). Clicking these links may support the publication through affiliate commissions at no additional cost to readers. Editorial coverage remains grounded in observable product capabilities and verified updates.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          3. Acceptable Use
        </h2>
        <p>
          You agree not to attempt unauthorized access to administrative endpoints, bypass rate limits, inject malicious payloads, or scrape API endpoints in a manner that degrades service availability for other readers. Standard syndication access is provided via our public RSS feed and XML sitemap.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          4. Accuracy &amp; Corrections
        </h2>
        <p>
          Content is provided on an &ldquo;as-is&rdquo; basis for informational purposes. Although dispatches are verified against live source snapshots at publication time, external websites change frequently. To request a factual correction or source update, please send a note through our{' '}
          <a
            href={toRouteHref('/contact')}
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/contact');
            }}
            className="text-blue-700 dark:text-blue-400 underline underline-offset-2"
          >
            Contact page
          </a>
          .
        </p>
      </section>
    </article>
  );
}

function ContactPageContent() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [website, setWebsite] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const staticOnly = isStaticMode();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitted(false);

    if (staticOnly) {
      setError('Static archive previews do not process form submissions directly. Please reach out via mrxshahin.ai.studio.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(withBase('/api/contact'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, subject, message, website }),
      });
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.toLowerCase().includes('application/json')) {
        throw new Error('Contact form endpoint is unavailable on this static host. Please visit mrxshahin.ai.studio.');
      }
      const data = (await res.json()) as { received?: boolean; error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Could not send message. Please check your input.');
      }
      setSubmitted(true);
      setName('');
      setEmail('');
      setSubject('');
      setMessage('');
      setWebsite('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit message.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-8">
      <header className="space-y-3">
        <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-400">
          <Mail className="h-4 w-4" />
          Editorial &amp; Technical Desk
        </div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">
          Contact Us
        </h1>
        <p className="text-base text-zinc-600 dark:text-zinc-400 max-w-2xl leading-relaxed">
          Have a factual correction, site submission, syndication question, or partnership inquiry? Send a message below or connect through the main portfolio hub.
        </p>
      </header>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
        <div className="md:col-span-2 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#131822] p-6 sm:p-8 shadow-sm">
          {submitted && (
            <div
              role="status"
              className="mb-6 flex items-start gap-3 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 p-4 text-sm text-emerald-900 dark:text-emerald-200"
            >
              <CheckCircle2 className="h-5 w-5 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
              <div>
                <p className="font-semibold">Inquiry received</p>
                <p className="text-emerald-800 dark:text-emerald-300 mt-0.5">
                  Thank you for writing to M R S Auto Blog. Our editorial team reviews incoming notes regularly.
                </p>
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-6 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-4 text-sm text-red-800 dark:text-red-200"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="contact-name" className="block text-xs font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-400 mb-1.5">
                  Your Name
                </label>
                <input
                  id="contact-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-[#FAF9F6] dark:bg-[#0B0E14] px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="contact-email" className="block text-xs font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-400 mb-1.5">
                  Reply Email
                </label>
                <input
                  id="contact-email"
                  type="email"
                  required
                  maxLength={160}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-[#FAF9F6] dark:bg-[#0B0E14] px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 focus:border-blue-600 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="contact-subject" className="block text-xs font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-400 mb-1.5">
                Subject
              </label>
              <input
                id="contact-subject"
                type="text"
                required
                minLength={3}
                maxLength={140}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Editorial correction, site submission, or partnership inquiry"
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-[#FAF9F6] dark:bg-[#0B0E14] px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 focus:border-blue-600 focus:outline-none"
              />
            </div>

            <div className="hidden" aria-hidden="true">
              <label htmlFor="contact-website">Website</label>
              <input
                id="contact-website"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="contact-message" className="block text-xs font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-400 mb-1.5">
                Message
              </label>
              <textarea
                id="contact-message"
                required
                minLength={10}
                maxLength={2000}
                rows={5}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Share details, source URLs, or context for your inquiry..."
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-[#FAF9F6] dark:bg-[#0B0E14] px-3.5 py-2.5 text-sm text-zinc-900 dark:text-zinc-100 focus:border-blue-600 focus:outline-none"
              />
              <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                10–2,000 characters. Validated and rate-limited on the server.
              </p>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center justify-center rounded-lg bg-zinc-900 dark:bg-zinc-100 px-5 py-2.5 text-sm font-semibold text-white dark:text-zinc-950 hover:bg-zinc-800 dark:hover:bg-white disabled:opacity-60 transition-colors min-h-[42px]"
            >
              {submitting ? 'Sending...' : 'Send Message'}
            </button>
          </form>
        </div>

        <aside className="space-y-4">
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#131822] p-6 space-y-3">
            <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              Publisher Hub
            </h2>
            <p className="text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
              M R S Auto Blog monitors and documents launches connected to the M R S project hub.
            </p>
            <a
              href="https://mrxshahin.ai.studio"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-700 dark:text-blue-400 hover:underline"
            >
              mrxshahin.ai.studio
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              [ADD PUBLIC CONTACT EMAIL HERE IF USING DIRECT MAILTO]
            </p>
          </div>

          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#131822] p-6 space-y-2 text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
            <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              Source Corrections
            </h2>
            <p>
              To request an update or removal of a monitored domain summary, include the exact article URL and target domain in your message.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
