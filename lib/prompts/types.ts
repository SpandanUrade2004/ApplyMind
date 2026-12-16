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
  /**
   * The entries of an answer that are valid on their own, when the answer as a whole did not pass `validate`
   * (e.g. the model skipped one question). Used if the retry does not produce a fully valid answer.
   */
  salvage?: (input: Input, output: Output) => { output: Output; kept: number };
}

export const UNSURE_RULE = 'If unsure, return low confidence; never invent facts.';
