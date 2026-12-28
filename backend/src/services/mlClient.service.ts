import { z } from 'zod';
import { getMlServiceConfig } from '../config/env';
import { AppError } from '../utils/AppError';

export interface MlSimilarityCandidate {
  bug_id: string;
  description: string;
}

export interface MlSimilaritySearchRequest {
  query_description: string;
  candidates: MlSimilarityCandidate[];
  exclude_bug_id?: string;
  top_k?: number;
  min_similarity?: number;
}

export interface MlSimilarityMatch {
  bug_id: string;
  score: number;
}

export interface MlSimilaritySearchResponse {
  status: 'success';
  matches: MlSimilarityMatch[];
  evaluated_candidates: number;
  total_matches: number;
}

export interface MlBugClassificationRequest {
  title: string;
  description: string;
  expected_result?: string;
  actual_result?: string;
  top_k: number;
}

export interface MlBugClassificationPrediction {
  category: string;
  confidence: number;
}

export interface MlBugClassificationResponse {
  status: 'classified' | 'uncertain';
  predicted_category: string | null;
  top_candidate_category: string | null;
  confidence: number;
  is_uncertain: boolean;
  uncertainty_reason?: string | null;
  predictions: MlBugClassificationPrediction[];
  trained_on_synthetic_data?: boolean;
}

const mlSimilarityResponseSchema = z.object({
  status: z.literal('success'),
  matches: z.array(
    z.object({
      bug_id: z.string().min(1),
      score: z.number().finite().min(0).max(1),
    })
  ),
  evaluated_candidates: z.number().int().min(0),
  total_matches: z.number().int().min(0),
});

const mlClassificationResponseSchema = z
  .object({
    status: z.enum(['classified', 'uncertain']),
    predicted_category: z.string().min(1).nullable(),
    top_candidate_category: z.string().min(1).nullable(),
    confidence: z.number().finite().min(0).max(1),
    is_uncertain: z.boolean(),
    uncertainty_reason: z.string().min(1).nullable().optional(),
    predictions: z.array(
      z.object({
        category: z.string().min(1),
        confidence: z.number().finite().min(0).max(1),
      })
    ),
    trained_on_synthetic_data: z.boolean().optional(),
  })
  .refine(
    (data) =>
      (data.status === 'uncertain' &&
        data.is_uncertain === true &&
        data.predicted_category === null) ||
      (data.status === 'classified' &&
        data.is_uncertain === false &&
        data.predicted_category !== null),
    'Inconsistent classification status, uncertainty flag, or predicted category.'
  );

export type FetchLike = typeof fetch;

interface MlPostErrorMessages {
  notConfigured: string;
  timeout: string;
  unavailable: string;
  upstream503Status: 502 | 503;
  upstream503Message: string;
  authFailure: string;
  badPayload: string;
  unexpectedError: string;
  invalidJson: string;
  invalidSchema: string;
}

const postToMlService = async <TResponse>(
  path: string,
  payload: unknown,
  responseSchema: z.ZodType<TResponse>,
  messages: MlPostErrorMessages,
  fetchImpl: FetchLike
): Promise<TResponse> => {
  const { url, apiKey, timeoutMs } = getMlServiceConfig();

  if (!apiKey) {
    throw new AppError(messages.notConfigured, 503);
  }

  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  let response: Response;
  try {
    response = await fetchImpl(`${url}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ML-API-Key': apiKey,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') {
      throw new AppError(messages.timeout, 504);
    }
    throw new AppError(messages.unavailable, 503);
  } finally {
    clearTimeout(timeoutHandle);
  }

  if (!response.ok) {
    if (response.status === 503) {
      throw new AppError(messages.upstream503Message, messages.upstream503Status);
    }
    if (response.status === 401 || response.status === 403) {
      throw new AppError(messages.authFailure, 502);
    }
    if (response.status === 400 || response.status === 422) {
      throw new AppError(messages.badPayload, 502);
    }
    throw new AppError(messages.unexpectedError, 502);
  }

  let rawJson: unknown;
  try {
    rawJson = await response.json();
  } catch {
    throw new AppError(messages.invalidJson, 502);
  }

  const parsed = responseSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new AppError(messages.invalidSchema, 502);
  }

  return parsed.data;
};

/**
 * Calls the internal Python FastAPI similarity search endpoint with a shared
 * internal API key header, bounded timeout, and strict response validation.
 */
export const searchSimilarBugsInMlService = async (
  payload: MlSimilaritySearchRequest,
  fetchImpl: FetchLike = fetch
): Promise<MlSimilaritySearchResponse> =>
  postToMlService(
    '/api/v1/similarity/search',
    payload,
    mlSimilarityResponseSchema,
    {
      notConfigured: 'Bug similarity analysis service is not configured.',
      timeout: 'Bug similarity analysis service timed out.',
      unavailable: 'Bug similarity analysis service is temporarily unavailable.',
      upstream503Status: 502,
      upstream503Message:
        'Bug similarity service authentication or availability check failed.',
      authFailure:
        'Bug similarity service authentication or availability check failed.',
      badPayload: 'Bug similarity service could not process the comparison payload.',
      unexpectedError:
        'Bug similarity analysis service returned an unexpected error.',
      invalidJson: 'Received an invalid JSON payload from similarity service.',
      invalidSchema: 'Received an unexpected response schema from similarity service.',
    },
    fetchImpl
  );

/**
 * Calls the internal Python FastAPI bug classification endpoint with the shared
 * internal API key, configured timeout, and Zod schema validation.
 */
export const classifyBugInMlService = async (
  payload: MlBugClassificationRequest,
  fetchImpl: FetchLike = fetch
): Promise<MlBugClassificationResponse> =>
  postToMlService(
    '/api/v1/classification/predict',
    payload,
    mlClassificationResponseSchema,
    {
      notConfigured: 'Bug classification service is not configured.',
      timeout: 'Bug classification service timed out.',
      unavailable: 'Bug classification service is temporarily unavailable.',
      upstream503Status: 503,
      upstream503Message: 'Bug classification service is currently unavailable.',
      authFailure: 'Bug classification service authentication check failed.',
      badPayload: 'Bug classification service could not process the request payload.',
      unexpectedError: 'Bug classification service returned an unexpected error.',
      invalidJson: 'Received an invalid JSON payload from bug classification service.',
      invalidSchema: 'Received an unexpected response schema from bug classification service.',
    },
    fetchImpl
  );
