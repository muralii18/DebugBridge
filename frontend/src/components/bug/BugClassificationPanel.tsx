import React from 'react';
import {
  AlertCircle,
  HelpCircle,
  Info,
  Loader2,
  RefreshCw,
  Tag,
  X,
} from 'lucide-react';
import { BugClassificationPredictionResult } from '../../types/bug';
import { Badge, BadgeTone } from '../ui/Badge';
import { Button } from '../ui/Button';

interface BugClassificationPanelProps {
  loading: boolean;
  result: BugClassificationPredictionResult | null;
  error: string | null;
  onRetry: () => void;
  onClear?: () => void;
  canRetry: boolean;
}

const CATEGORY_LABELS: Record<string, string> = {
  authentication_authorization: 'Authentication & Authorization',
  api_backend_errors: 'API & Backend Errors',
  database_issues: 'Database Issues',
  ui_frontend_issues: 'UI & Frontend Issues',
  performance_issues: 'Performance Issues',
  security_issues: 'Security Issues',
  file_upload_storage: 'File Upload & Storage',
  realtime_communication: 'Real-Time Communication',
  other_unclassified: 'Other / Unclassified',
};

const UNCERTAINTY_MESSAGES: Record<string, string> = {
  below_confidence_threshold:
    'Confidence was too low across categories to recommend a single category reliably.',
  low_margin:
    'Multiple categories scored very closely with no clear leading category.',
  no_known_tokens:
    'The description uses terms not recognized by the current synthetic baseline model.',
  empty_input:
    'Not enough readable technical keywords remained after text normalization.',
};

export const formatCategoryLabel = (category: string): string =>
  CATEGORY_LABELS[category] ??
  category
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');

const formatConfidencePercent = (confidence: number): number => {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(confidence) ? confidence : 0));
  return Math.round(clamped * 100);
};

const getConfidenceTone = (percentage: number): BadgeTone => {
  if (percentage >= 25) return 'violet';
  if (percentage >= 15) return 'cyan';
  return 'neutral';
};

export const BugClassificationPanel: React.FC<BugClassificationPanelProps> = ({
  loading,
  result,
  error,
  onRetry,
  onClear,
  canRetry,
}) => {
  if (!loading && !error && !result) {
    return null;
  }

  return (
    <div
      data-testid="bug-classification-panel"
      className="rounded-xl border border-white/[0.10] bg-[#11182A]/75 p-4"
      aria-live="polite"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Tag className="h-4 w-4 text-[#22D3EE]" />
          <h3 className="text-xs font-semibold text-[#F8FAFC]">
            Suggested Bug Classification
          </h3>
          {result && !loading && (
            <Badge
              tone={result.isUncertain ? 'warning' : 'violet'}
              data-testid="classification-status-badge"
            >
              {result.isUncertain ? 'Uncertain' : 'Advisory Match'}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-2">
          {result?.trainedOnSyntheticData && !loading && (
            <span
              data-testid="classification-synthetic-badge"
              className="text-[11px] text-[#718096]"
            >
              Advisory only · trained on synthetic data
            </span>
          )}
          {onClear && !loading && (
            <button
              type="button"
              aria-label="Dismiss classification suggestion"
              onClick={onClear}
              className="rounded-md p-1 text-[#718096] transition-colors hover:bg-white/[0.06] hover:text-[#F8FAFC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {loading && (
        <div
          data-testid="classification-loading"
          className="mt-3 flex items-center gap-2 text-xs text-[#A1AFC4]"
        >
          <Loader2 className="h-4 w-4 animate-spin text-[#22D3EE]" />
          <span>Analyzing bug title and description for category suggestions...</span>
        </div>
      )}

      {!loading && error && (
        <div
          role="alert"
          data-testid="classification-error"
          className="mt-3 flex flex-col gap-2 rounded-lg border border-[#FBBF24]/30 bg-[#FBBF24]/10 px-3.5 py-2.5 text-xs text-[#FBBF24] sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-medium">{error}</p>
              <p className="mt-0.5 text-[11px] text-[#FBBF24]/85">
                You can still save and submit your bug report normally.
              </p>
            </div>
          </div>

          {canRetry && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="classification-retry-btn"
              onClick={onRetry}
              className="shrink-0"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </Button>
          )}
        </div>
      )}

      {!loading && !error && result && !result.isUncertain && result.predictedCategory && (
        <div data-testid="classification-confident" className="mt-3 space-y-3">
          <div className="flex flex-col gap-2 rounded-lg border border-[#8B5CF6]/30 bg-[#8B5CF6]/10 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-[11px] uppercase tracking-wide text-[#C4B5FD]">
                Predicted Category
              </p>
              <p
                data-testid="classification-predicted-category"
                className="mt-0.5 text-sm font-semibold text-[#F8FAFC]"
              >
                {formatCategoryLabel(result.predictedCategory)}
              </p>
            </div>
            <Badge
              tone={getConfidenceTone(formatConfidencePercent(result.confidence))}
              data-testid="classification-confidence-badge"
            >
              {formatConfidencePercent(result.confidence)}% confidence
            </Badge>
          </div>

          {result.predictions.length > 0 && (
            <div data-testid="classification-alternatives-list" className="space-y-1.5">
              <p className="text-[11px] font-medium text-[#A1AFC4]">
                Ranked category candidates
              </p>
              <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                {result.predictions.map((item) => {
                  const pct = formatConfidencePercent(item.confidence);
                  return (
                    <li
                      key={item.category}
                      data-testid="classification-candidate-item"
                      className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#151E33]/85 px-3 py-2 text-xs"
                    >
                      <span className="truncate font-medium text-[#F8FAFC]">
                        {formatCategoryLabel(item.category)}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-[#22D3EE]">
                        {pct}%
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <p
            data-testid="classification-advisory-note"
            className="flex items-start gap-1.5 text-[11px] text-[#718096]"
          >
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#A1AFC4]" />
            <span>
              Advisory suggestion only — review before triaging. This defect category is distinct from free-form Module / component paths and is not automatically saved.
            </span>
          </p>
        </div>
      )}

      {!loading && !error && result && result.isUncertain && (
        <div data-testid="classification-uncertain" className="mt-3 space-y-3">
          <div className="flex items-start gap-2 rounded-lg border border-[#FBBF24]/25 bg-[#FBBF24]/10 px-3.5 py-2.5 text-xs text-[#FBBF24]">
            <HelpCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-medium">
                Model could not confidently classify this bug
              </p>
              <p
                data-testid="classification-uncertainty-reason"
                className="mt-0.5 text-[11px] text-[#FBBF24]/85"
              >
                {(result.uncertaintyReason &&
                  UNCERTAINTY_MESSAGES[result.uncertaintyReason]) ||
                  'The classifier could not determine a clear category. Continue submitting your bug report normally.'}
              </p>
            </div>
          </div>

          {result.predictions.length > 0 ? (
            <div data-testid="classification-tentative-list" className="space-y-1.5">
              <p className="text-[11px] font-medium text-[#A1AFC4]">
                Tentative alternatives (not confident)
              </p>
              <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                {result.predictions.map((item) => {
                  const pct = formatConfidencePercent(item.confidence);
                  return (
                    <li
                      key={item.category}
                      data-testid="classification-candidate-item"
                      className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#151E33]/75 px-3 py-2 text-xs"
                    >
                      <span className="truncate text-[#A1AFC4]">
                        {formatCategoryLabel(item.category)}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-[#718096]">
                        {pct}%
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p
              data-testid="classification-empty"
              className="text-xs text-[#A1AFC4]"
            >
              No category alternatives matched this description. You can continue saving your bug report normally.
            </p>
          )}
        </div>
      )}
    </div>
  );
};
