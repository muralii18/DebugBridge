import { getDbPool, isDatabaseConfigured } from '../config/database';
import { AppError } from '../utils/AppError';
import { BugSimilaritySearchInput } from '../validators/bug.validator';
import { BugPriority, BugSeverity, BugStatus } from '../validators/bug.validator';
import {
  MlSimilaritySearchRequest,
  MlSimilaritySearchResponse,
  searchSimilarBugsInMlService,
} from './mlClient.service';

export const MAX_PROJECT_SIMILARITY_CANDIDATES = 500;

interface CandidateBugRow {
  id: string;
  issue_key: string;
  title: string;
  description: string | null;
  module_name: string | null;
  status: BugStatus;
  severity: BugSeverity;
  priority: BugPriority;
  created_at: Date | string;
}

export interface ProjectSimilarBugMatch {
  bugId: string;
  issueKey: string;
  title: string;
  status: BugStatus;
  severity: BugSeverity;
  priority: BugPriority;
  score: number;
  createdAt: string;
}

export interface ProjectBugSimilarityResult {
  matches: ProjectSimilarBugMatch[];
  evaluatedCandidates: number;
  totalMatches: number;
}

const toIso = (val: Date | string): string =>
  val instanceof Date ? val.toISOString() : new Date(val).toISOString();

const composeBugComparisonText = (parts: Array<string | null | undefined>): string =>
  parts
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter((part) => part.length > 0)
    .join('\n');

export type MlSimilarityInvoker = (
  payload: MlSimilaritySearchRequest
) => Promise<MlSimilaritySearchResponse>;

/**
 * Fetches authorized, non-deleted candidate bugs strictly within the specified
 * workspace & project and delegates sparse TF-IDF/cosine ranking to the Python ML service.
 */
export const findSimilarBugsInProject = async (
  params: {
    projectId: string;
    workspaceId: string;
    input: BugSimilaritySearchInput;
  },
  mlInvoker: MlSimilarityInvoker = (payload) => searchSimilarBugsInMlService(payload)
): Promise<ProjectBugSimilarityResult> => {
  if (!isDatabaseConfigured()) {
    throw new AppError('Database is not configured.', 500);
  }
  const pool = getDbPool();
  if (!pool) {
    throw new AppError('Database connection pool unavailable.', 500);
  }

  const queryText = composeBugComparisonText([
    params.input.title,
    params.input.description,
    params.input.expectedResult,
    params.input.actualResult,
    params.input.moduleName,
  ]);

  if (queryText.length < 3) {
    throw new AppError(
      'Provide a bug title or description of at least 3 characters to check similarity.',
      400
    );
  }

  const rowsRes = await pool.query<CandidateBugRow>(
    `
    SELECT
      br.id,
      br.issue_key,
      br.title,
      br.description,
      br.module_name,
      br.status,
      br.severity,
      br.priority,
      br.created_at
    FROM bug_reports br
    JOIN projects p
      ON p.id = br.project_id
     AND p.workspace_id = br.workspace_id
    JOIN workspaces w
      ON w.id = br.workspace_id
    WHERE br.project_id = $1
      AND br.workspace_id = $2
      AND br.deleted_at IS NULL
      AND p.archived_at IS NULL
      AND w.archived_at IS NULL
      AND ($3::uuid IS NULL OR br.id <> $3::uuid)
    ORDER BY br.updated_at DESC, br.created_at DESC
    LIMIT $4
    `,
    [
      params.projectId,
      params.workspaceId,
      params.input.excludeBugId ?? null,
      MAX_PROJECT_SIMILARITY_CANDIDATES,
    ]
  );

  if (rowsRes.rows.length === 0) {
    return {
      matches: [],
      evaluatedCandidates: 0,
      totalMatches: 0,
    };
  }

  const candidateMap = new Map<string, CandidateBugRow>();
  const mlCandidates = rowsRes.rows.map((row) => {
    candidateMap.set(row.id, row);
    return {
      bug_id: row.id,
      description: composeBugComparisonText([
        row.title,
        row.description,
        row.module_name,
      ]),
    };
  });

  const mlResponse = await mlInvoker({
    query_description: queryText,
    candidates: mlCandidates,
    exclude_bug_id: params.input.excludeBugId,
    top_k: params.input.topK,
    min_similarity: params.input.minSimilarity,
  });

  const hydratedMatches: ProjectSimilarBugMatch[] = [];
  for (const match of mlResponse.matches) {
    const dbRow = candidateMap.get(match.bug_id);
    if (!dbRow) {
      // Defensive guard: ignore any bug ID that did not originate from this project query
      continue;
    }
    hydratedMatches.push({
      bugId: dbRow.id,
      issueKey: dbRow.issue_key,
      title: dbRow.title,
      status: dbRow.status,
      severity: dbRow.severity,
      priority: dbRow.priority,
      score: match.score,
      createdAt: toIso(dbRow.created_at),
    });
  }

  return {
    matches: hydratedMatches,
    evaluatedCandidates: mlResponse.evaluated_candidates,
    totalMatches: hydratedMatches.length,
  };
};
