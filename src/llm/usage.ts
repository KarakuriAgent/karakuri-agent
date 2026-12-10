import type { LanguageModelUsage } from 'ai';

export interface PromptCacheUsageSummary {
  inputTokens: number;
  cachedInputTokens?: number | undefined;
  uncachedInputTokens?: number | undefined;
  cacheHitPercent?: number | undefined;
  /** False when the backend did not return any cache-token field (distinguishes unreported from 0%). */
  cacheReported?: boolean | undefined;
  /** First-step metrics for multi-step turns (measures true inter-turn prefix reuse). */
  firstStepInputTokens?: number | undefined;
  firstStepCachedInputTokens?: number | undefined;
  firstStepCacheHitPercent?: number | undefined;
  outputTokens?: number | undefined;
}

export interface UsageStepLike {
  usage?: Partial<LanguageModelUsage> | null | undefined;
  response?: { body?: unknown } | null | undefined;
}

export interface GenerateTextUsageLike {
  totalUsage?: Partial<LanguageModelUsage> | null | undefined;
  usage?: Partial<LanguageModelUsage> | null | undefined;
  steps?: readonly UsageStepLike[] | null | undefined;
}

function asNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function extractCachedTokensFromRawUsage(raw: unknown): number | undefined {
  if (typeof raw !== 'object' || raw == null) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  const promptDetails = record['prompt_tokens_details'];
  if (typeof promptDetails === 'object' && promptDetails != null) {
    const cached = asNonNegativeNumber((promptDetails as Record<string, unknown>)['cached_tokens']);
    if (cached != null) {
      return cached;
    }
  }
  const inputDetails = record['input_tokens_details'];
  if (typeof inputDetails === 'object' && inputDetails != null) {
    const cached = asNonNegativeNumber((inputDetails as Record<string, unknown>)['cached_tokens']);
    if (cached != null) {
      return cached;
    }
  }
  return (
    asNonNegativeNumber(record['prompt_cache_hit_tokens'])
    ?? asNonNegativeNumber(record['cached_tokens'])
  );
}

function extractBodyUsage(responseBody: unknown): unknown {
  if (typeof responseBody !== 'object' || responseBody == null) {
    return undefined;
  }
  return (responseBody as Record<string, unknown>)['usage'];
}

interface ResolvedStepUsage {
  inputTokens: number;
  outputTokens?: number | undefined;
  cachedInputTokens?: number | undefined;
  cacheReported: boolean;
}

function resolveSingleUsage(
  usage: Partial<LanguageModelUsage> | null | undefined,
  responseBody?: unknown,
): ResolvedStepUsage | null {
  if (usage == null) {
    return null;
  }

  const inputTokens = asNonNegativeNumber(usage.inputTokens);
  if (inputTokens == null) {
    return null;
  }

  // Prefer explicit raw fields from response.body.usage (retains provider-specific keys like
  // prompt_cache_hit_tokens that @ai-sdk/openai's Zod schema strips) and usage.raw, because
  // @ai-sdk/openai coerces absent prompt_tokens_details.cached_tokens to 0.
  const rawCached = (
    extractCachedTokensFromRawUsage(extractBodyUsage(responseBody))
    ?? extractCachedTokensFromRawUsage(usage.raw)
  );
  const sdkCached = (
    asNonNegativeNumber(usage.inputTokenDetails?.cacheReadTokens)
    ?? asNonNegativeNumber(usage.cachedInputTokens)
  );

  let cachedInputTokens: number | undefined;
  let cacheReported = false;
  if (rawCached != null) {
    cachedInputTokens = Math.min(rawCached, inputTokens);
    cacheReported = true;
  } else if (sdkCached != null && sdkCached > 0) {
    cachedInputTokens = Math.min(sdkCached, inputTokens);
    cacheReported = true;
  }

  const outputTokens = asNonNegativeNumber(usage.outputTokens);
  return {
    inputTokens,
    ...(outputTokens != null ? { outputTokens } : {}),
    ...(cachedInputTokens != null ? { cachedInputTokens } : {}),
    cacheReported,
  };
}

function computeHitPercent(cached: number, input: number): number | undefined {
  if (input <= 0) {
    return undefined;
  }
  return Number(((cached / input) * 100).toFixed(1));
}

/**
 * Extracts prompt token usage and KV-cache hit rate from a single `LanguageModelUsage`
 * (optionally with raw HTTP `responseBody` to recover provider-specific keys).
 * Distinguishes unreported cache metrics (`cacheReported: false`) from genuine `0%` hits.
 */
export function summarizePromptCacheUsage(
  usage: Partial<LanguageModelUsage> | null | undefined,
  responseBody?: unknown,
): PromptCacheUsageSummary | null {
  const resolved = resolveSingleUsage(usage, responseBody);
  if (resolved == null) {
    return null;
  }

  if (!resolved.cacheReported || resolved.cachedInputTokens == null) {
    return {
      inputTokens: resolved.inputTokens,
      cacheReported: false,
      ...(resolved.outputTokens != null ? { outputTokens: resolved.outputTokens } : {}),
    };
  }

  const hitPercent = computeHitPercent(resolved.cachedInputTokens, resolved.inputTokens);
  return {
    inputTokens: resolved.inputTokens,
    cachedInputTokens: resolved.cachedInputTokens,
    uncachedInputTokens: resolved.inputTokens - resolved.cachedInputTokens,
    ...(hitPercent != null ? { cacheHitPercent: hitPercent } : {}),
    ...(resolved.outputTokens != null ? { outputTokens: resolved.outputTokens } : {}),
  };
}

/**
 * Extracts prompt cache usage from a `generateText()` result across all steps.
 * Inspects per-step `usage.raw` and `response.body.usage` (which `totalUsage` drops) and,
 * for multi-step turns, also reports `firstStep*` metrics to expose inter-turn prefix reuse.
 */
export function summarizeGenerateTextCacheUsage(
  result: GenerateTextUsageLike | null | undefined,
): PromptCacheUsageSummary | null {
  if (result == null) {
    return null;
  }

  const resolvedSteps = (result.steps ?? [])
    .map((step) => resolveSingleUsage(step.usage, step.response?.body))
    .filter((entry): entry is ResolvedStepUsage => entry != null);

  if (resolvedSteps.length === 0) {
    return summarizePromptCacheUsage(result.totalUsage ?? result.usage);
  }

  const totalInput = resolvedSteps.reduce((sum, step) => sum + step.inputTokens, 0);
  const anyOutput = resolvedSteps.some((step) => step.outputTokens != null);
  const totalOutput = anyOutput
    ? resolvedSteps.reduce((sum, step) => sum + (step.outputTokens ?? 0), 0)
    : undefined;
  const anyCacheReported = resolvedSteps.some((step) => step.cacheReported);

  const first = resolvedSteps[0]!;
  const multiStepFirst = resolvedSteps.length > 1
    ? {
        firstStepInputTokens: first.inputTokens,
        ...(first.cacheReported && first.cachedInputTokens != null
          ? {
              firstStepCachedInputTokens: first.cachedInputTokens,
              ...(computeHitPercent(first.cachedInputTokens, first.inputTokens) != null
                ? { firstStepCacheHitPercent: computeHitPercent(first.cachedInputTokens, first.inputTokens) }
                : {}),
            }
          : {}),
      }
    : {};

  if (!anyCacheReported) {
    return {
      inputTokens: totalInput,
      cacheReported: false,
      ...multiStepFirst,
      ...(totalOutput != null ? { outputTokens: totalOutput } : {}),
    };
  }

  const totalCached = Math.min(
    resolvedSteps.reduce((sum, step) => sum + (step.cachedInputTokens ?? 0), 0),
    totalInput,
  );
  const totalHitPercent = computeHitPercent(totalCached, totalInput);

  return {
    inputTokens: totalInput,
    cachedInputTokens: totalCached,
    uncachedInputTokens: totalInput - totalCached,
    ...(totalHitPercent != null ? { cacheHitPercent: totalHitPercent } : {}),
    ...multiStepFirst,
    ...(totalOutput != null ? { outputTokens: totalOutput } : {}),
  };
}
