import React from 'react';
import {
  AlertCircle,
  ExternalLink,
  Loader2,
  RefreshCw,
  SearchCheck,
  Sparkles,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { BugSimilaritySearchResponse } from '../../types/bug';
import { LiveBugStatusBadge } from '../BugBadges';
import { Badge, BadgeTone } from '../ui/Badge';
import { Button } from '../ui/Button';

interface SimilarBugsPanelProps {
  loading: boolean;
  result: BugSimilaritySearchResponse | null;
  error: string | null;
  onRetry: () => void;
  canRetry: boolean;
}

const formatSimilarityPercentage = (score: number): number => {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(score) ? score : 0));
  return Math.round(clamped * 100);
};

const getScoreTone = (percentage: number): BadgeTone => {
  if (percentage >= 70) return 'warning';
  if (percentage >= 40) return 'violet';
  return 'cyan';
};

export const SimilarBugsPanel: React.FC<SimilarBugsPanelProps> = ({
  loading,
  result,
  error,
  onRetry,
  canRetry,
}) => {
  if (!loading && !error && !result) {
    return null;
  }

  return (
    <div
      data-testid="similar-bugs-panel"
      className="rounded-xl border border-white/[0.10] bg-[#11182A]/75 p-4"
      aria-live="polite"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-[#8B5CF6]" />
          <h3 className="text-xs font-semibold text-[#F8FAFC]">
            Possible similar bugs
          </h3>
          {result && !loading && (
            <Badge tone="neutral">{result.matches.length}</Badge>
          )}
        </div>

        {result && !loading && result.matches.length > 0 && (
          <span className="text-[11px] text-[#718096]">
            Checked {result.evaluatedCandidates} project bug
            {result.evaluatedCandidates === 1 ? '' : 's'} · text similarity only
          </span>
        )}
      </div>

      {loading && (
        <div
          data-testid="similar-bugs-loading"
          className="mt-3 flex items-center gap-2 text-xs text-[#A1AFC4]"
        >
          <Loader2 className="h-4 w-4 animate-spin text-[#8B5CF6]" />
          <span>Searching this project for possible similar bugs...</span>
        </div>
      )}

      {!loading && error && (
        <div
          role="alert"
          data-testid="similar-bugs-error"
          className="mt-3 flex flex-col gap-2 rounded-lg border border-[#FBBF24]/30 bg-[#FBBF24]/10 px-3.5 py-2.5 text-xs text-[#FBBF24] sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-medium">{error}</p>
              <p className="mt-0.5 text-[11px] text-[#FBBF24]/85">
                You can still submit your bug report normally below.
              </p>
            </div>
          </div>

          {canRetry && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="similar-bugs-retry-btn"
              onClick={onRetry}
              className="shrink-0"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </Button>
          )}
        </div>
      )}

      {!loading && !error && result && result.matches.length === 0 && (
        <div
          data-testid="similar-bugs-empty"
          className="mt-3 flex items-center gap-2 rounded-lg border border-white/[0.08] bg-[#151E33]/70 px-3.5 py-2.5 text-xs text-[#A1AFC4]"
        >
          <SearchCheck className="h-4 w-4 shrink-0 text-[#34D399]" />
          <span>
            {result.evaluatedCandidates === 0
              ? 'No existing bugs in this project to compare against yet.'
              : `No possible similar bugs found across ${result.evaluatedCandidates} project bug${
                  result.evaluatedCandidates === 1 ? '' : 's'
                }.`}
          </span>
        </div>
      )}

      {!loading && !error && result && result.matches.length > 0 && (
        <ul
          data-testid="similar-bugs-list"
          className="mt-3 space-y-2"
        >
          {result.matches.map((match) => {
            const pct = formatSimilarityPercentage(match.score);
            return (
              <li
                key={match.bugId}
                data-testid="similar-bug-item"
                className="flex flex-col gap-2.5 rounded-lg border border-white/[0.08] bg-[#151E33]/85 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-[#C4B5FD]">
                      {match.issueKey}
                    </span>
                    <Badge tone={getScoreTone(pct)}>{pct}% match</Badge>
                    <LiveBugStatusBadge status={match.status} />
                  </div>
                  <p className="truncate text-sm font-medium text-[#F8FAFC]">
                    {match.title}
                  </p>
                </div>

                <Link
                  to={`/bugs/${match.bugId}`}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.12] bg-white/[0.05] px-2.5 py-1.5 text-xs font-medium text-[#F8FAFC] transition-colors hover:border-[#8B5CF6]/50 hover:bg-[#8B5CF6]/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
                >
                  <span>Open Bug</span>
                  <ExternalLink className="h-3.5 w-3.5 text-[#A1AFC4]" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
