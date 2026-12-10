import { describe, expect, it } from 'vitest';

import {
  summarizeGenerateTextCacheUsage,
  summarizePromptCacheUsage,
} from '../src/llm/usage.js';

describe('summarizePromptCacheUsage', () => {
  it('returns null when usage or inputTokens is absent', () => {
    expect(summarizePromptCacheUsage(undefined)).toBeNull();
    expect(summarizePromptCacheUsage(null)).toBeNull();
    expect(summarizePromptCacheUsage({ outputTokens: 10 })).toBeNull();
  });

  it('computes cache hit rate from positive inputTokenDetails.cacheReadTokens', () => {
    expect(summarizePromptCacheUsage({
      inputTokens: 10_000,
      outputTokens: 120,
      inputTokenDetails: {
        cacheReadTokens: 9_250,
        noCacheTokens: 750,
        cacheWriteTokens: 0,
      },
    })).toEqual({
      inputTokens: 10_000,
      cachedInputTokens: 9_250,
      uncachedInputTokens: 750,
      cacheHitPercent: 92.5,
      outputTokens: 120,
    });
  });

  it('distinguishes unreported cache metrics from genuine 0% hits (@ai-sdk/openai default 0)', () => {
    // @ai-sdk/openai coerces absent prompt_tokens_details to cacheReadTokens: 0
    expect(summarizePromptCacheUsage({
      inputTokens: 4_000,
      outputTokens: 80,
      inputTokenDetails: {
        cacheReadTokens: 0,
        noCacheTokens: 4_000,
        cacheWriteTokens: undefined,
      },
      raw: { prompt_tokens: 4_000, completion_tokens: 80 },
    })).toEqual({
      inputTokens: 4_000,
      cacheReported: false,
      outputTokens: 80,
    });

    // When backend explicitly reports cached_tokens: 0, emit genuine 0%
    expect(summarizePromptCacheUsage({
      inputTokens: 4_000,
      outputTokens: 80,
      inputTokenDetails: {
        cacheReadTokens: 0,
        noCacheTokens: 4_000,
        cacheWriteTokens: undefined,
      },
      raw: {
        prompt_tokens: 4_000,
        prompt_tokens_details: { cached_tokens: 0 },
      },
    })).toEqual({
      inputTokens: 4_000,
      cachedInputTokens: 0,
      uncachedInputTokens: 4_000,
      cacheHitPercent: 0,
      outputTokens: 80,
    });
  });

  it('recovers provider-specific fields (e.g. prompt_cache_hit_tokens) from response body even when SDK defaulted cacheReadTokens to 0', () => {
    expect(summarizePromptCacheUsage(
      {
        inputTokens: 2_000,
        inputTokenDetails: {
          cacheReadTokens: 0,
          noCacheTokens: 2_000,
          cacheWriteTokens: undefined,
        },
        raw: { prompt_tokens: 2_000 },
      },
      { usage: { prompt_tokens: 2_000, prompt_cache_hit_tokens: 1_600 } },
    )).toEqual({
      inputTokens: 2_000,
      cachedInputTokens: 1_600,
      uncachedInputTokens: 400,
      cacheHitPercent: 80,
    });
  });

  it('clamps cached tokens to inputTokens', () => {
    expect(summarizePromptCacheUsage({
      inputTokens: 500,
      cachedInputTokens: 600,
    })).toEqual({
      inputTokens: 500,
      cachedInputTokens: 500,
      uncachedInputTokens: 0,
      cacheHitPercent: 100,
    });
  });
});

describe('summarizeGenerateTextCacheUsage', () => {
  it('inspects per-step usage.raw and response.body when totalUsage drops raw, and reports firstStep metrics on multi-step turns', () => {
    expect(summarizeGenerateTextCacheUsage({
      totalUsage: {
        inputTokens: 6_000,
        outputTokens: 150,
        inputTokenDetails: { cacheReadTokens: 0, noCacheTokens: 6_000, cacheWriteTokens: undefined },
        // totalUsage in AI SDK v6 omits raw
      },
      steps: [
        {
          usage: {
            inputTokens: 2_000,
            outputTokens: 50,
            inputTokenDetails: { cacheReadTokens: 0, noCacheTokens: 2_000, cacheWriteTokens: undefined },
          },
          response: { body: { usage: { prompt_cache_hit_tokens: 1_000 } } },
        },
        {
          usage: {
            inputTokens: 4_000,
            outputTokens: 100,
            inputTokenDetails: { cacheReadTokens: 0, noCacheTokens: 4_000, cacheWriteTokens: undefined },
          },
          response: { body: { usage: { prompt_cache_hit_tokens: 3_800 } } },
        },
      ],
    })).toEqual({
      inputTokens: 6_000,
      cachedInputTokens: 4_800,
      uncachedInputTokens: 1_200,
      cacheHitPercent: 80,
      firstStepInputTokens: 2_000,
      firstStepCachedInputTokens: 1_000,
      firstStepCacheHitPercent: 50,
      outputTokens: 150,
    });
  });

  it('marks cacheReported: false when no step reported cache fields', () => {
    expect(summarizeGenerateTextCacheUsage({
      steps: [
        {
          usage: {
            inputTokens: 3_000,
            outputTokens: 40,
            inputTokenDetails: { cacheReadTokens: 0, noCacheTokens: 3_000, cacheWriteTokens: undefined },
            raw: { prompt_tokens: 3_000 },
          },
        },
      ],
    })).toEqual({
      inputTokens: 3_000,
      cacheReported: false,
      outputTokens: 40,
    });
  });
});
