import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from '@saved-index/shared/embedding';
import { CATEGORY_NAMES } from '@saved-index/shared/taxonomy';
import { TRANSCRIBE_MODEL } from '@saved-index/shared/transcript';

/**
 * What the "How indexing works" page says about the server. Kept here rather than
 * imported from the Edge Function, which the web app does not bundle; `npm run verify`
 * checks that the two agree, so the page cannot quietly go stale.
 */
export const PIPELINE = {
  decisionsModel: 'gpt-6-luna',
  summaryModel: 'gpt-5.6-luna',
  embeddingModel: EMBEDDING_MODEL,
  embeddingDimensions: EMBEDDING_DIMENSIONS,
  transcribeModel: TRANSCRIBE_MODEL,
  /** Below this probability a category is a guess, and the post is filed as Unknown. */
  minProbability: 0.6,
  /** A second category this likely is kept as "Also in". */
  alsoProbability: 0.25,
  /** An unsure decision that gives the first reader's category this much files it there. */
  agreeProbability: 0.3,
  /** A split vote: each of the top two this likely, and together this much, files under both. */
  splitEach: 0.3,
  splitTotal: 0.8,
  categories: CATEGORY_NAMES.length,
  batchSize: 25,
  /** USD per million tokens (per minute for transcripts), list price. */
  price: { decisionsInput: 0.1, summaryInput: 0.2, summaryOutput: 1.2, embeddings: 0.02, transcribePerMinute: 0.0045 },
} as const;
