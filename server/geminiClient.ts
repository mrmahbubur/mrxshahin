import { GoogleGenAI, ThinkingLevel, type Schema } from '@google/genai';
import { getGeminiApiKey } from './env.ts';

export const TEXT_MODELS = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'] as const;
export type GeminiTextModel = (typeof TEXT_MODELS)[number];

export type AiErrorCategory =
  | 'permission'
  | 'not_found'
  | 'rate_limit'
  | 'timeout'
  | 'server'
  | 'bad_request'
  | 'empty_or_invalid'
  | 'unknown';

export interface ClassifiedAiError {
  category: AiErrorCategory;
  retryableSameModel: boolean;
  fallbackToNextModel: boolean;
  cooldownMs: number;
  retryWaitMs: number | null;
  summary: string;
}

const BASE_SPACING_MS = 1600;
const MAX_SPACING_MS = 5500;

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey = '';

const modelCooldownUntil: Record<string, number> = {};
const modelRateLimitStreak: Record<string, number> = {};
let currentSpacingMs = BASE_SPACING_MS;
let geminiTextQueue: Promise<void> = Promise.resolve();
let lastGeminiCallAt = 0;

export function getSharedGeminiClient(): GoogleGenAI | null {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    cachedClient = null;
    cachedApiKey = '';
    return null;
  }
  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

export function getAvailableGeminiTextModels(
  preferredModels: readonly string[] = TEXT_MODELS
): string[] {
  const now = Date.now();
  return preferredModels.filter((m) => now >= (modelCooldownUntil[m] ?? 0));
}

export function hasAvailableGeminiTextModel(): boolean {
  if (!getGeminiApiKey()) return false;
  return getAvailableGeminiTextModels().length > 0;
}

export function getGeminiPipelineHealth(): {
  configured: boolean;
  spacingMs: number;
  availableModels: string[];
  cooldowns: Record<string, number>;
} {
  const now = Date.now();
  const cooldowns: Record<string, number> = {};
  for (const model of TEXT_MODELS) {
    const remaining = Math.max(0, (modelCooldownUntil[model] ?? 0) - now);
    if (remaining > 0) cooldowns[model] = remaining;
  }
  return {
    configured: Boolean(getGeminiApiKey()),
    spacingMs: currentSpacingMs,
    availableModels: getAvailableGeminiTextModels(),
    cooldowns,
  };
}

export function summarizeAiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: string } };
      if (parsed?.error?.message) {
        return parsed.error.message.split('\n')[0].slice(0, 180);
      }
    } catch {
      // ignore non-JSON payload
    }
  }
  return raw.split('\n')[0].slice(0, 180);
}

export function extractRetryWaitMs(err: unknown): number | null {
  const raw = err instanceof Error ? err.message : String(err);
  const retryDelayMatch = raw.match(/retryDelay["']?\s*:\s*["']?(\d+(?:\.\d+)?)s/i);
  if (retryDelayMatch) {
    const sec = Number(retryDelayMatch[1]);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(120_000, Math.max(1000, Math.ceil(sec * 1000)));
    }
  }
  const retryInMatch = raw.match(/retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*(?:s|sec|seconds)/i);
  if (retryInMatch) {
    const sec = Number(retryInMatch[1]);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(120_000, Math.max(1000, Math.ceil(sec * 1000)));
    }
  }
  return null;
}

export function classifyAiError(err: unknown, modelName?: string): ClassifiedAiError {
  const summary = summarizeAiError(err);
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  const errName = err instanceof Error ? err.name : '';
  const retryWaitMs = extractRetryWaitMs(err);

  if (
    msg.includes('limit: 0') ||
    msg.includes('403') ||
    msg.includes('permission_denied') ||
    msg.includes('permission') ||
    msg.includes('api key not valid') ||
    msg.includes('not configured')
  ) {
    return {
      category: 'permission',
      retryableSameModel: false,
      fallbackToNextModel: true,
      cooldownMs: 60 * 60 * 1000,
      retryWaitMs: null,
      summary,
    };
  }

  if (
    msg.includes('404') ||
    msg.includes('not_found') ||
    msg.includes('is not found') ||
    msg.includes('does not exist')
  ) {
    return {
      category: 'not_found',
      retryableSameModel: false,
      fallbackToNextModel: true,
      cooldownMs: 6 * 60 * 60 * 1000,
      retryWaitMs: null,
      summary,
    };
  }

  if (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('high demand')
  ) {
    const streak = modelName ? modelRateLimitStreak[modelName] ?? 0 : 0;
    const expCooldown = Math.min(8 * 60 * 1000, 60 * 1000 * Math.pow(2, Math.min(streak, 3)));
    const cooldownMs = Math.max(retryWaitMs ?? 0, expCooldown);
    return {
      category: 'rate_limit',
      retryableSameModel: false,
      fallbackToNextModel: true,
      cooldownMs,
      retryWaitMs: retryWaitMs ? Math.min(6000, retryWaitMs) : 1500,
      summary,
    };
  }

  if (
    errName === 'AbortError' ||
    errName === 'TimeoutError' ||
    msg.includes('aborted') ||
    msg.includes('timeout') ||
    msg.includes('etimedout')
  ) {
    return {
      category: 'timeout',
      retryableSameModel: true,
      fallbackToNextModel: true,
      cooldownMs: 25 * 1000,
      retryWaitMs: 900,
      summary,
    };
  }

  if (
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('unavailable') ||
    msg.includes('internal') ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed')
  ) {
    return {
      category: 'server',
      retryableSameModel: true,
      fallbackToNextModel: true,
      cooldownMs: 30 * 1000,
      retryWaitMs: 1100,
      summary,
    };
  }

  if (msg.includes('400') || msg.includes('invalid_argument') || msg.includes('thinking')) {
    return {
      category: 'bad_request',
      retryableSameModel: false,
      fallbackToNextModel: true,
      cooldownMs: 5 * 60 * 1000,
      retryWaitMs: 400,
      summary,
    };
  }

  return {
    category: 'unknown',
    retryableSameModel: false,
    fallbackToNextModel: true,
    cooldownMs: 20 * 1000,
    retryWaitMs: 600,
    summary,
  };
}

export function enqueueGeminiRequest<T>(task: () => Promise<T>): Promise<T> {
  const run = geminiTextQueue.then(async () => {
    const elapsed = Date.now() - lastGeminiCallAt;
    if (elapsed < currentSpacingMs) {
      await new Promise((r) => setTimeout(r, currentSpacingMs - elapsed));
    }
    lastGeminiCallAt = Date.now();
    return task();
  });

  geminiTextQueue = run.then(
    () => undefined,
    () => undefined
  );

  return run;
}

function recordModelSuccess(model: string): void {
  modelRateLimitStreak[model] = 0;
  delete modelCooldownUntil[model];
  currentSpacingMs = Math.max(BASE_SPACING_MS, currentSpacingMs - 250);
}

function recordModelFailure(model: string, classified: ClassifiedAiError): void {
  if (classified.category === 'rate_limit') {
    modelRateLimitStreak[model] = (modelRateLimitStreak[model] ?? 0) + 1;
    currentSpacingMs = Math.min(MAX_SPACING_MS, currentSpacingMs + 900);
  }
  if (classified.cooldownMs > 0) {
    modelCooldownUntil[model] = Math.max(
      modelCooldownUntil[model] ?? 0,
      Date.now() + classified.cooldownMs
    );
  }
}

function parseJsonResponseText<T>(rawText: string): T {
  const trimmed = rawText.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(unfenced) as T;
}

export async function generateStructuredJson<T>(options: {
  contents: string;
  systemInstruction: string;
  responseSchema: Schema;
  timeoutMs?: number;
  preferredModels?: readonly string[];
  maxTransientRetriesPerModel?: number;
}): Promise<
  | { ok: true; data: T; model: string; attempts: number }
  | { ok: false; reason: string; attempts: number; code: 'no_key' | 'cooldown' | 'exhausted' }
> {
  const ai = getSharedGeminiClient();
  if (!ai) {
    return {
      ok: false,
      reason: 'GEMINI_API_KEY not configured',
      attempts: 0,
      code: 'no_key',
    };
  }

  const models = getAvailableGeminiTextModels(options.preferredModels ?? TEXT_MODELS);
  if (models.length === 0) {
    return {
      ok: false,
      reason: 'Gemini text models in temporary RPM cooldown; grounded authoring active',
      attempts: 0,
      code: 'cooldown',
    };
  }

  const timeoutMs = options.timeoutMs ?? 18_000;
  const maxRetries = options.maxTransientRetriesPerModel ?? 1;
  let attempts = 0;
  let lastReason = 'Gemini unavailable';

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const thinkingLevel =
      model === 'gemini-3.5-flash-lite' ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW;

    for (let retry = 0; retry <= maxRetries; retry++) {
      attempts++;
      try {
        const response = await enqueueGeminiRequest(() =>
          ai.models.generateContent({
            model,
            contents: options.contents,
            config: {
              abortSignal: AbortSignal.timeout(timeoutMs),
              thinkingConfig: { thinkingLevel },
              systemInstruction: options.systemInstruction,
              responseMimeType: 'application/json',
              responseSchema: options.responseSchema,
            },
          })
        );

        const rawText = response.text?.trim();
        if (!rawText) {
          lastReason = `Gemini (${model}) returned an empty response`;
          if (retry < maxRetries) {
            await new Promise((r) => setTimeout(r, 700));
            continue;
          }
          break;
        }

        const parsed = parseJsonResponseText<T>(rawText);
        recordModelSuccess(model);
        return { ok: true, data: parsed, model, attempts };
      } catch (err) {
        const classified = classifyAiError(err, model);
        lastReason = classified.summary;

        if (classified.retryableSameModel && retry < maxRetries) {
          const jitter = Math.floor(Math.random() * 450);
          const wait = (classified.retryWaitMs ?? 900) + jitter;
          await new Promise((r) => setTimeout(r, wait));
          continue;
        }

        recordModelFailure(model, classified);
        if (!classified.fallbackToNextModel) {
          return { ok: false, reason: lastReason, attempts, code: 'exhausted' };
        }
        break;
      }
    }

    if (i < models.length - 1) {
      await new Promise((r) => setTimeout(r, 600));
    }
  }

  return { ok: false, reason: lastReason, attempts, code: 'exhausted' };
}
