import { AppError } from '../utils/AppError';

export type AutomationErrorCode =
  | 'AUTOMATION_CONFIG_ERROR'
  | 'AUTOMATION_VALIDATION_ERROR'
  | 'AUTOMATION_SECURITY_ERROR'
  | 'AUTOMATION_TIMEOUT_ERROR'
  | 'AUTOMATION_STEP_ERROR'
  | 'AUTOMATION_BROWSER_ERROR';

export class AutomationError extends AppError {
  public readonly code: AutomationErrorCode;

  constructor(
    message: string,
    code: AutomationErrorCode,
    statusCode = 500
  ) {
    super(message, statusCode, true);
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class AutomationConfigError extends AutomationError {
  constructor(message: string) {
    super(message, 'AUTOMATION_CONFIG_ERROR', 500);
  }
}

export class AutomationValidationError extends AutomationError {
  constructor(message: string) {
    super(message, 'AUTOMATION_VALIDATION_ERROR', 400);
  }
}

export class AutomationSecurityError extends AutomationError {
  constructor(message: string) {
    super(message, 'AUTOMATION_SECURITY_ERROR', 403);
  }
}

export class AutomationTimeoutError extends AutomationError {
  constructor(message: string) {
    super(message, 'AUTOMATION_TIMEOUT_ERROR', 504);
  }
}

export class AutomationStepExecutionError extends AutomationError {
  constructor(message: string) {
    super(message, 'AUTOMATION_STEP_ERROR', 422);
  }
}

export class AutomationBrowserError extends AutomationError {
  constructor(message: string) {
    super(message, 'AUTOMATION_BROWSER_ERROR', 503);
  }
}
