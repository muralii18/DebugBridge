import { z } from 'zod';
import { AutomationValidationError } from './errors';
import { AutomationRunInput, AutomationStepInput } from './types';

const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

const safeString = (maxLen: number, label: string) =>
  z
    .string({ error: `${label} must be a string.` })
    .trim()
    .min(1, `${label} cannot be empty.`)
    .max(maxLen, `${label} must be at most ${maxLen} characters long.`)
    .refine(
      (val) => !CONTROL_CHAR_RE.test(val),
      `${label} contains invalid control characters.`
    );

const optionalBoundedText = (maxLen: number, label: string) =>
  z
    .string({ error: `${label} must be a string.` })
    .trim()
    .max(maxLen, `${label} must be at most ${maxLen} characters long.`)
    .refine(
      (val) => !CONTROL_CHAR_RE.test(val),
      `${label} contains invalid control characters.`
    )
    .optional();

const baseStepFields = {
  stepOrder: z.number().int().min(1).max(1000).optional(),
  sourceStepId: z.string().uuid('Invalid sourceStepId format.').optional(),
  instruction: optionalBoundedText(1000, 'Instruction'),
  expectedResult: optionalBoundedText(1000, 'Expected result'),
  actualResult: optionalBoundedText(1000, 'Actual result'),
};

const navigateStepSchema = z
  .object({
    ...baseStepFields,
    action: z.literal('navigate'),
    url: safeString(2048, 'Navigation URL'),
  })
  .strict();

const clickStepSchema = z
  .object({
    ...baseStepFields,
    action: z.literal('click'),
    selector: safeString(300, 'Click selector'),
  })
  .strict();

const fillStepSchema = z
  .object({
    ...baseStepFields,
    action: z.literal('fill'),
    selector: safeString(300, 'Fill selector'),
    value: z
      .string({ error: 'Fill value must be a string.' })
      .max(2000, 'Fill value must be at most 2000 characters long.')
      .refine(
        (val) => !CONTROL_CHAR_RE.test(val),
        'Fill value contains invalid control characters.'
      ),
    sensitive: z.boolean().optional(),
  })
  .strict();

const selectOptionStepSchema = z
  .object({
    ...baseStepFields,
    action: z.literal('select_option'),
    selector: safeString(300, 'Select selector'),
    value: safeString(200, 'Option value'),
  })
  .strict();

const pressKeyStepSchema = z
  .object({
    ...baseStepFields,
    action: z.literal('press_key'),
    key: z
      .string({ error: 'Key must be a string.' })
      .trim()
      .min(1, 'Key cannot be empty.')
      .max(40, 'Key must be at most 40 characters long.')
      .regex(/^[A-Za-z0-9_+\-]+$/, 'Key contains unsupported characters.'),
    selector: safeString(300, 'Key target selector').optional(),
  })
  .strict();

const waitForVisibleStepSchema = z
  .object({
    ...baseStepFields,
    action: z.literal('wait_for_visible'),
    selector: safeString(300, 'Wait selector'),
  })
  .strict();

const captureScreenshotStepSchema = z
  .object({
    ...baseStepFields,
    action: z.literal('capture_screenshot'),
    label: safeString(100, 'Screenshot label')
      .regex(/^[a-zA-Z0-9._-]+$/, 'Screenshot label must be alphanumeric.')
      .optional(),
  })
  .strict();

const assertVisibleStepSchema = z
  .object({
    ...baseStepFields,
    action: z.literal('assert_visible'),
    selector: safeString(300, 'Assertion selector'),
  })
  .strict();

const assertTextStepSchema = z
  .object({
    ...baseStepFields,
    action: z.literal('assert_text'),
    selector: safeString(300, 'Text assertion selector'),
    expectedText: safeString(1000, 'Expected text'),
  })
  .strict();

export const automationStepSchema = z.discriminatedUnion('action', [
  navigateStepSchema,
  clickStepSchema,
  fillStepSchema,
  selectOptionStepSchema,
  pressKeyStepSchema,
  waitForVisibleStepSchema,
  captureScreenshotStepSchema,
  assertVisibleStepSchema,
  assertTextStepSchema,
]);

export const automationExecutionOptionsSchema = z
  .object({
    perStepTimeoutMs: z.number().int().min(100).max(30_000).optional(),
    maxExecutionMs: z.number().int().min(200).max(120_000).optional(),
    captureScreenshotPerStep: z.boolean().optional(),
    captureScreenshotOnFailure: z.boolean().optional(),
    captureFinalScreenshot: z.boolean().optional(),
    captureTrace: z.boolean().optional(),
  })
  .strict()
  .optional();

export const validateAutomationRunInput = (
  input: unknown,
  maxSteps: number
): AutomationRunInput => {
  const schema = z
    .object({
      runId: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid runId format.')
        .optional(),
      steps: z
        .array(automationStepSchema, {
          error: 'steps must be an array of reproduction actions.',
        })
        .min(1, 'At least one reproduction step is required.')
        .max(maxSteps, `Reproduction run cannot exceed ${maxSteps} steps.`),
      options: automationExecutionOptionsSchema,
    })
    .strict();

  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const message = firstIssue
      ? `${firstIssue.path.join('.') || 'input'}: ${firstIssue.message}`
      : 'Invalid automation reproduction steps.';
    throw new AutomationValidationError(message);
  }

  return {
    runId: parsed.data.runId,
    steps: parsed.data.steps as AutomationStepInput[],
    options: parsed.data.options,
  };
};
