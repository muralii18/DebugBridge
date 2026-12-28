import {
  AUTOMATION_ACTION_TYPES,
  AutomationActionType,
  AutomationExecutionOptions,
  AutomationStepInput,
  BugReproductionRunPayload,
} from '../types/bug';

export interface ReproductionStepDraft {
  id: string;
  action: AutomationActionType;
  selector: string;
  url: string;
  value: string;
  sensitive: boolean;
  key: string;
  expectedText: string;
  label: string;
  instruction: string;
}

export interface ReproductionOptionsDraft {
  perStepTimeoutMs: string;
  maxExecutionMs: string;
  captureScreenshotPerStep: boolean;
  captureScreenshotOnFailure: boolean;
  captureFinalScreenshot: boolean;
  captureTrace: boolean;
}

export const ACTION_METADATA: Record<
  AutomationActionType,
  {
    label: string;
    description: string;
    needsSelector: boolean;
    needsUrl: boolean;
    needsValue: boolean;
    needsKey: boolean;
    needsExpectedText: boolean;
    allowsLabel: boolean;
  }
> = {
  navigate: {
    label: 'Navigate to URL',
    description: 'Open another page on the same approved target host.',
    needsSelector: false,
    needsUrl: true,
    needsValue: false,
    needsKey: false,
    needsExpectedText: false,
    allowsLabel: false,
  },
  click: {
    label: 'Click Element',
    description: 'Click a button, link, or interactive control.',
    needsSelector: true,
    needsUrl: false,
    needsValue: false,
    needsKey: false,
    needsExpectedText: false,
    allowsLabel: false,
  },
  fill: {
    label: 'Fill Input',
    description: 'Enter text into a form input or textarea.',
    needsSelector: true,
    needsUrl: false,
    needsValue: true,
    needsKey: false,
    needsExpectedText: false,
    allowsLabel: false,
  },
  select_option: {
    label: 'Select Option',
    description: 'Choose an option value in a <select> element.',
    needsSelector: true,
    needsUrl: false,
    needsValue: true,
    needsKey: false,
    needsExpectedText: false,
    allowsLabel: false,
  },
  press_key: {
    label: 'Press Key',
    description: 'Send a keyboard key press (e.g. Enter, Tab, Escape).',
    needsSelector: false,
    needsUrl: false,
    needsValue: false,
    needsKey: true,
    needsExpectedText: false,
    allowsLabel: false,
  },
  wait_for_visible: {
    label: 'Wait for Visible',
    description: 'Wait until a matching element becomes visible.',
    needsSelector: true,
    needsUrl: false,
    needsValue: false,
    needsKey: false,
    needsExpectedText: false,
    allowsLabel: false,
  },
  capture_screenshot: {
    label: 'Capture Screenshot',
    description: 'Capture an explicit PNG screenshot at this point.',
    needsSelector: false,
    needsUrl: false,
    needsValue: false,
    needsKey: false,
    needsExpectedText: false,
    allowsLabel: true,
  },
  assert_visible: {
    label: 'Assert Visible',
    description: 'Verify that the target element is currently visible.',
    needsSelector: true,
    needsUrl: false,
    needsValue: false,
    needsKey: false,
    needsExpectedText: false,
    allowsLabel: false,
  },
  assert_text: {
    label: 'Assert Text',
    description: 'Verify that an element contains the expected text.',
    needsSelector: true,
    needsUrl: false,
    needsValue: false,
    needsKey: false,
    needsExpectedText: true,
    allowsLabel: false,
  },
};

export const createStepDraft = (
  action: AutomationActionType = 'assert_visible',
  overrides: Partial<Omit<ReproductionStepDraft, 'id' | 'action'>> = {}
): ReproductionStepDraft => ({
  id:
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `step-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  action,
  selector: '',
  url: '',
  value: '',
  sensitive: false,
  key: 'Enter',
  expectedText: '',
  label: '',
  instruction: '',
  ...overrides,
});

export const DEFAULT_OPTIONS_DRAFT: ReproductionOptionsDraft = {
  perStepTimeoutMs: '',
  maxExecutionMs: '',
  captureScreenshotPerStep: false,
  captureScreenshotOnFailure: true,
  captureFinalScreenshot: true,
  captureTrace: false,
};

export const formatEvidenceBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const KEY_RE = /^[A-Za-z0-9_+-]+$/;
const LABEL_RE = /^[a-zA-Z0-9._-]+$/;

const parseHttpUrl = (raw: string): URL | null => {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

export interface ValidatedReproductionFormResult {
  payload?: BugReproductionRunPayload;
  targetUrlError?: string;
  stepErrors: Record<string, string>;
  formError?: string;
}

export const validateAndBuildReproductionPayload = (
  targetUrlRaw: string,
  drafts: ReproductionStepDraft[],
  optionsDraft: ReproductionOptionsDraft
): ValidatedReproductionFormResult => {
  const stepErrors: Record<string, string> = {};
  const trimmedTarget = targetUrlRaw.trim();

  let targetUrlError: string | undefined;
  let parsedTarget: URL | null = null;

  if (!trimmedTarget) {
    targetUrlError = 'Target application URL is required.';
  } else if (trimmedTarget.length > 2048 || CONTROL_CHAR_RE.test(trimmedTarget)) {
    targetUrlError = 'Target URL must be at most 2048 characters without control characters.';
  } else {
    parsedTarget = parseHttpUrl(trimmedTarget);
    if (!parsedTarget) {
      targetUrlError =
        'Enter a valid http:// or https:// URL without embedded credentials.';
    }
  }

  if (drafts.length === 0) {
    return {
      targetUrlError,
      stepErrors,
      formError: 'Add at least one structured browser action before running reproduction.',
    };
  }

  if (drafts.length > 25) {
    return {
      targetUrlError,
      stepErrors,
      formError: 'Automated reproduction runs support at most 25 steps.',
    };
  }

  const builtSteps: AutomationStepInput[] = [];

  for (let i = 0; i < drafts.length; i += 1) {
    const draft = drafts[i];
    if (!AUTOMATION_ACTION_TYPES.includes(draft.action)) {
      stepErrors[draft.id] = 'Unsupported browser action selected.';
      continue;
    }

    const trimmedInstruction = draft.instruction.trim();
    if (trimmedInstruction.length > 1000 || CONTROL_CHAR_RE.test(trimmedInstruction)) {
      stepErrors[draft.id] =
        'Step note must be at most 1000 characters without control characters.';
      continue;
    }

    const baseFields = {
      stepOrder: i + 1,
      ...(trimmedInstruction ? { instruction: trimmedInstruction } : {}),
    };

    const selector = draft.selector.trim();
    if (selector.length > 300 || CONTROL_CHAR_RE.test(selector)) {
      stepErrors[draft.id] = 'CSS selector must be at most 300 valid characters.';
      continue;
    }

    switch (draft.action) {
      case 'navigate': {
        const navUrl = draft.url.trim();
        if (!navUrl || navUrl.length > 2048 || CONTROL_CHAR_RE.test(navUrl)) {
          stepErrors[draft.id] = 'Navigate action requires a valid target URL.';
          break;
        }
        const parsedNav = parseHttpUrl(navUrl);
        if (!parsedNav) {
          stepErrors[draft.id] =
            'Navigate URL must be a valid http:// or https:// URL without credentials.';
          break;
        }
        if (
          parsedTarget &&
          parsedNav.host.toLowerCase() !== parsedTarget.host.toLowerCase()
        ) {
          stepErrors[draft.id] =
            'Navigate steps within a run must match the target host.';
          break;
        }
        builtSteps.push({ ...baseFields, action: 'navigate', url: navUrl });
        break;
      }

      case 'click':
      case 'wait_for_visible':
      case 'assert_visible': {
        if (!selector) {
          stepErrors[draft.id] = 'CSS selector cannot be empty.';
          break;
        }
        builtSteps.push({ ...baseFields, action: draft.action, selector });
        break;
      }

      case 'fill': {
        if (!selector) {
          stepErrors[draft.id] = 'Input CSS selector cannot be empty.';
          break;
        }
        if (draft.value.length > 2000) {
          stepErrors[draft.id] = 'Fill value must be at most 2000 characters.';
          break;
        }
        builtSteps.push({
          ...baseFields,
          action: 'fill',
          selector,
          value: draft.value,
          ...(draft.sensitive ? { sensitive: true } : {}),
        });
        break;
      }

      case 'select_option': {
        const optionValue = draft.value.trim();
        if (!selector) {
          stepErrors[draft.id] = 'Select CSS selector cannot be empty.';
          break;
        }
        if (!optionValue || optionValue.length > 200 || CONTROL_CHAR_RE.test(optionValue)) {
          stepErrors[draft.id] = 'Option value is required (1–200 characters).';
          break;
        }
        builtSteps.push({
          ...baseFields,
          action: 'select_option',
          selector,
          value: optionValue,
        });
        break;
      }

      case 'press_key': {
        const key = draft.key.trim();
        if (!key || key.length > 40 || !KEY_RE.test(key)) {
          stepErrors[draft.id] =
            'Key must use letters, digits, underscores, +, or - (e.g. Enter, Tab).';
          break;
        }
        builtSteps.push({
          ...baseFields,
          action: 'press_key',
          key,
          ...(selector ? { selector } : {}),
        });
        break;
      }

      case 'capture_screenshot': {
        const label = draft.label.trim();
        if (label && (label.length > 100 || !LABEL_RE.test(label))) {
          stepErrors[draft.id] =
            'Screenshot label may only contain letters, numbers, dots, underscores, or hyphens.';
          break;
        }
        builtSteps.push({
          ...baseFields,
          action: 'capture_screenshot',
          ...(label ? { label } : {}),
        });
        break;
      }

      case 'assert_text': {
        const expectedText = draft.expectedText.trim();
        if (!selector) {
          stepErrors[draft.id] = 'Target CSS selector cannot be empty.';
          break;
        }
        if (
          !expectedText ||
          expectedText.length > 1000 ||
          CONTROL_CHAR_RE.test(expectedText)
        ) {
          stepErrors[draft.id] = 'Expected text is required (1–1000 characters).';
          break;
        }
        builtSteps.push({
          ...baseFields,
          action: 'assert_text',
          selector,
          expectedText,
        });
        break;
      }
    }
  }

  const options: AutomationExecutionOptions = {
    captureScreenshotPerStep: optionsDraft.captureScreenshotPerStep,
    captureScreenshotOnFailure: optionsDraft.captureScreenshotOnFailure,
    captureFinalScreenshot: optionsDraft.captureFinalScreenshot,
    captureTrace: optionsDraft.captureTrace,
  };

  let optionsError: string | undefined;
  if (optionsDraft.perStepTimeoutMs.trim()) {
    const num = Number(optionsDraft.perStepTimeoutMs.trim());
    if (!Number.isInteger(num) || num < 100 || num > 30000) {
      optionsError = 'Per-step timeout must be an integer between 100 and 30000 ms.';
    } else {
      options.perStepTimeoutMs = num;
    }
  }

  if (!optionsError && optionsDraft.maxExecutionMs.trim()) {
    const num = Number(optionsDraft.maxExecutionMs.trim());
    if (!Number.isInteger(num) || num < 200 || num > 120000) {
      optionsError = 'Max execution timeout must be an integer between 200 and 120000 ms.';
    } else {
      options.maxExecutionMs = num;
    }
  }

  if (targetUrlError || Object.keys(stepErrors).length > 0 || optionsError) {
    return {
      targetUrlError,
      stepErrors,
      formError:
        optionsError ||
        targetUrlError ||
        'Review highlighted reproduction action errors before submitting.',
    };
  }

  return {
    stepErrors,
    payload: {
      targetUrl: trimmedTarget,
      steps: builtSteps,
      options,
    },
  };
};
