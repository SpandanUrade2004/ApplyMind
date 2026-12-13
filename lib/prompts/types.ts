import type { z } from 'zod';
import type { PromptTaskId } from '../types';

/** A versioned, fixed prompt for one LLM task (section 9.2). */
export interface PromptSpec<Input, Output> {
  id: PromptTaskId;
  version: string;
  system: string;
  buildPrompt: (input: Input) => string;
  schema: z.ZodType<Output>;
  /**
   * Deterministic checks the schema cannot express (e.g. "option must be one of the given options").
   * Returns human-readable problems; empty = valid. Used for the single retry in runTask.
   */
  validate?: (input: Input, output: Output) => string[];
}

export const UNSURE_RULE = 'If unsure, return low confidence; never invent facts.';
