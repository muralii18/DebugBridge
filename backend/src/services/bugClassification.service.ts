import { AppError } from '../utils/AppError';
import { BugClassificationInput } from '../validators/bug.validator';
import {
  classifyBugInMlService,
  MlBugClassificationRequest,
  MlBugClassificationResponse,
} from './mlClient.service';

export interface BugCategoryPrediction {
  category: string;
  confidence: number;
}

export interface ProjectBugClassificationResult {
  status: 'classified' | 'uncertain';
  predictedCategory: string | null;
  topCandidateCategory: string | null;
  confidence: number;
  isUncertain: boolean;
  uncertaintyReason: string | null;
  predictions: BugCategoryPrediction[];
  trainedOnSyntheticData: boolean;
}

export type MlClassificationInvoker = (
  payload: MlBugClassificationRequest
) => Promise<MlBugClassificationResponse>;

/**
 * Delegates advisory bug category classification to the Python FastAPI service
 * for an authorized project context without persisting or mutating bug records.
 */
export const classifyBugForProject = async (
  params: {
    projectId: string;
    workspaceId: string;
    input: BugClassificationInput;
  },
  mlInvoker: MlClassificationInvoker = (payload) => classifyBugInMlService(payload)
): Promise<ProjectBugClassificationResult> => {
  if (!params.projectId || !params.workspaceId) {
    throw new AppError('Authorized project and workspace context required.', 401);
  }

  try {
    const mlResponse = await mlInvoker({
      title: params.input.title,
      description: params.input.description,
      expected_result: params.input.expected_result,
      actual_result: params.input.actual_result,
      top_k: params.input.top_k,
    });

    return {
      status: mlResponse.status,
      predictedCategory: mlResponse.predicted_category,
      topCandidateCategory: mlResponse.top_candidate_category,
      confidence: mlResponse.confidence,
      isUncertain: mlResponse.is_uncertain,
      uncertaintyReason: mlResponse.uncertainty_reason ?? null,
      predictions: mlResponse.predictions.map((item) => ({
        category: item.category,
        confidence: item.confidence,
      })),
      trainedOnSyntheticData: Boolean(mlResponse.trained_on_synthetic_data ?? true),
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError('Unable to process bug classification request.', 500);
  }
};
