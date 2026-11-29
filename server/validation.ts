import type { Request } from 'express';
import { z } from 'zod';
import { normalizeExternalUrl, sanitizePostHtml, slugify, validateExternalUrl, validateSlug } from './security.ts';

export function parsePositiveIntId(raw: unknown): number | null {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0 || num > Number.MAX_SAFE_INTEGER) {
    return null;
  }
  return num;
}

export function formatZodError(err: z.ZodError): string {
  const first = err.issues[0];
  if (!first) return 'Invalid request input.';
  const field = first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  return `${field}${first.message}`;
}

export const postsQuerySchema = z.object({
  category: z.string().trim().max(80).optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(9),
});

export const authBootstrapSchema = z.object({
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters.')
    .max(256, 'Password must be 256 characters or fewer.'),
});

export const authLoginSchema = z.object({
  password: z
    .string()
    .min(1, 'Password is required.')
    .max(256, 'Password is too long.'),
});

export const booleanFlagSchema = (fieldName: 'enabled' | 'draftMode') =>
  z.object({
    [fieldName]: z.boolean(),
  });

const optionalNullableExternalUrl = z
  .union([z.string().trim().max(500), z.null(), z.undefined()])
  .transform((val, ctx) => {
    if (val === undefined) return undefined;
    if (val === null || val === '') return null;
    try {
      return normalizeExternalUrl(val);
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        message: err instanceof Error ? err.message : 'Invalid external URL',
      });
      return z.NEVER;
    }
  });

const requiredExternalUrl = z
  .string()
  .trim()
  .min(1, 'URL is required.')
  .max(500, 'URL must be 500 characters or fewer.')
  .transform((val, ctx) => {
    try {
      return normalizeExternalUrl(val);
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        message: err instanceof Error ? err.message : 'Invalid URL',
      });
      return z.NEVER;
    }
  });

const safeTargetUrl = z
  .string()
  .trim()
  .min(1, 'Affiliate URL is required.')
  .max(1000, 'Affiliate URL is too long.')
  .transform((val, ctx) => {
    try {
      const parsed = validateExternalUrl(val);
      return { url: val, hostname: parsed.hostname.replace(/^www\./, '') };
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        message: err instanceof Error ? err.message : 'Invalid affiliate URL',
      });
      return z.NEVER;
    }
  });

const githubRepoPattern = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/;

export const createSiteSchema = z.object({
  name: z.string().trim().min(1, 'Site name is required.').max(120, 'Site name must be 120 characters or fewer.'),
  url: requiredExternalUrl,
  rssUrl: optionalNullableExternalUrl,
  sitemapUrl: optionalNullableExternalUrl,
  githubRepo: z
    .union([z.string().trim().max(160), z.null(), z.undefined()])
    .transform((val, ctx) => {
      if (!val) return null;
      if (!githubRepoPattern.test(val)) {
        ctx.addIssue({ code: 'custom', message: 'GitHub repository must be formatted as owner/repo.' });
        return z.NEVER;
      }
      return val;
    }),
});

export const updateSiteSchema = z.object({
  name: z.string().trim().min(1, 'Site name cannot be empty.').max(120).optional(),
  url: requiredExternalUrl.optional(),
  rssUrl: optionalNullableExternalUrl,
  sitemapUrl: optionalNullableExternalUrl,
  githubRepo: z
    .union([z.string().trim().max(160), z.null(), z.undefined()])
    .transform((val, ctx) => {
      if (val === undefined) return undefined;
      if (val === null || val === '') return null;
      if (!githubRepoPattern.test(val)) {
        ctx.addIssue({ code: 'custom', message: 'GitHub repository must be formatted as owner/repo.' });
        return z.NEVER;
      }
      return val;
    }),
  active: z.boolean().optional(),
});

export const checkSiteBodySchema = z.object({
  forcePost: z.boolean().optional().default(false),
});

export const updatePostSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .transform((val, ctx) => {
      try {
        return validateSlug(slugify(val));
      } catch {
        ctx.addIssue({ code: 'custom', message: 'Invalid slug format.' });
        return z.NEVER;
      }
    })
    .optional(),
  metaDescription: z.string().trim().max(320).optional(),
  summary: z.string().trim().max(1000).optional(),
  category: z.string().trim().min(1).max(80).optional(),
  tags: z
    .array(z.string().trim().min(1).max(50))
    .max(20)
    .transform((arr) => arr.map((item) => item.toLowerCase()))
    .optional(),
  status: z.enum(['published', 'draft']).optional(),
  contentHtml: z
    .string()
    .max(250_000, 'Article HTML exceeds maximum allowed length.')
    .transform((raw) => sanitizePostHtml(raw))
    .optional(),
});

export const createAdSchema = z.object({
  slot: z.enum(['inline', 'sidebar']).optional().default('inline'),
  advertiserName: z.string().trim().min(1, 'Advertiser name is required.').max(100),
  displayDomain: z.string().trim().max(120).optional().default(''),
  categoryLabel: z.string().trim().max(80).optional().default(''),
  headline: z.string().trim().min(1, 'Headline is required.').max(160),
  description: z.string().trim().max(400).optional().default(''),
  ctaLabel: z.string().trim().max(50).optional().default(''),
  targetUrl: safeTargetUrl,
  sortOrder: z.number().int().min(-1000).max(10000).optional().default(0),
  active: z.boolean().optional().default(true),
});

export const updateAdSchema = z.object({
  slot: z.enum(['inline', 'sidebar']).optional(),
  advertiserName: z.string().trim().min(1).max(100).optional(),
  displayDomain: z.string().trim().min(1).max(120).optional(),
  categoryLabel: z.string().trim().min(1).max(80).optional(),
  headline: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().min(1).max(400).optional(),
  ctaLabel: z.string().trim().min(1).max(50).optional(),
  targetUrl: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .transform((val, ctx) => {
      try {
        validateExternalUrl(val);
        return val;
      } catch (err) {
        ctx.addIssue({
          code: 'custom',
          message: err instanceof Error ? err.message : 'Invalid affiliate URL',
        });
        return z.NEVER;
      }
    })
    .optional(),
  sortOrder: z.number().int().min(-1000).max(10000).optional(),
  active: z.boolean().optional(),
});

export const contactSubmissionSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Name must be at least 2 characters.')
    .max(80, 'Name must be 80 characters or fewer.'),
  email: z
    .string()
    .trim()
    .max(160, 'Email must be 160 characters or fewer.')
    .pipe(z.email('Please provide a valid email address.')),
  subject: z
    .string()
    .trim()
    .min(3, 'Subject must be at least 3 characters.')
    .max(140, 'Subject must be 140 characters or fewer.'),
  message: z
    .string()
    .trim()
    .min(10, 'Message must be at least 10 characters.')
    .max(2000, 'Message must be 2000 characters or fewer.'),
  website: z.string().max(100).optional(),
});

export function isRequestSameOrigin(req: Request, originHeader: string, allowedOrigins: string[]): boolean {
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }

  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
    return false;
  }

  const normalizedOrigin = parsedOrigin.origin.toLowerCase();
  if (allowedOrigins.includes(normalizedOrigin)) {
    return true;
  }

  const hostHeader = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim().toLowerCase();
  if (hostHeader && parsedOrigin.host.toLowerCase() === hostHeader) {
    return true;
  }

  return false;
}
