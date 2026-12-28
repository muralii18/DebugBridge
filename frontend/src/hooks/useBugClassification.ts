import { useCallback, useRef, useState } from 'react';
import { ApiError, classifyProjectBugRequest } from '../services/api';
import { BugClassificationPredictionResult } from '../types/bug';

interface ClassifyRequestParams {
  projectId: string | null | undefined;
  workspaceId: string | null | undefined;
  title: string;
  description: string;
  expectedResult?: string;
  actualResult?: string;
  topK?: number;
}

const mapClassificationErrorMessage = (error: unknown): string => {
  if (!(error instanceof ApiError)) {
    return 'Unable to classify this bug right now. Check your connection and try again.';
  }

  switch (error.statusCode) {
    case 401:
      return 'Your session expired. Sign in again to request category suggestions.';
    case 403:
      return 'You do not have permission to request bug classification for this project.';
    case 404:
      return 'Selected project or workspace could not be found.';
    case 400:
      return error.message || 'Provide both a valid bug title and description first.';
    case 504:
      return 'Classification request timed out. Please retry in a moment.';
    case 502:
    case 503:
      return 'Bug category suggestions are temporarily unavailable.';
    default:
      return error.message || 'Unable to classify this bug right now.';
  }
};

export const useBugClassification = () => {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<BugClassificationPredictionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const clearClassification = useCallback(() => {
    requestIdRef.current += 1;
    setLoading(false);
    setResult(null);
    setError(null);
  }, []);

  const requestClassification = useCallback(
    async (params: ClassifyRequestParams): Promise<void> => {
      if (!params.workspaceId || !params.projectId || loading) {
        return;
      }

      const trimmedTitle = params.title.trim();
      const trimmedDescription = params.description.trim();
      if (!trimmedTitle || !trimmedDescription) {
        setError('Enter both a bug title and description before requesting classification.');
        setResult(null);
        return;
      }

      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;
      setLoading(true);
      setError(null);

      try {
        const res = await classifyProjectBugRequest(
          params.projectId,
          {
            title: trimmedTitle,
            description: trimmedDescription,
            expected_result: params.expectedResult?.trim() || undefined,
            actual_result: params.actualResult?.trim() || undefined,
            top_k: params.topK ?? 3,
          },
          params.workspaceId
        );

        if (requestIdRef.current !== requestId) {
          return;
        }
        setResult(res.classification);
      } catch (err) {
        if (requestIdRef.current !== requestId) {
          return;
        }
        setResult(null);
        setError(mapClassificationErrorMessage(err));
      } finally {
        if (requestIdRef.current === requestId) {
          setLoading(false);
        }
      }
    },
    [loading]
  );

  return {
    loading,
    result,
    error,
    clearClassification,
    requestClassification,
  };
};
