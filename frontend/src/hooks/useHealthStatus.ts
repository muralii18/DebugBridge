import { useCallback, useEffect, useState } from 'react';
import { fetchHealthStatus } from '../services/api';
import { HealthApiResponse } from '../types/dashboard';

export interface UseHealthStatusResult {
  health: HealthApiResponse | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

/**
 * Polls the backend GET /api/health endpoint on mount and on manual refresh.
 */
export const useHealthStatus = (): UseHealthStatusResult => {
  const [health, setHealth] = useState<HealthApiResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState<number>(0);

  const refresh = useCallback(() => {
    setTick((prev) => prev + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetchHealthStatus(controller.signal)
      .then((data) => {
        setHealth(data);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        setHealth(null);
        setError(err instanceof Error ? err.message : 'Backend unavailable');
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [tick]);

  return { health, loading, error, refresh };
};
