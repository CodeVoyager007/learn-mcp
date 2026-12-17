// Embeddings: text in, a list of 1,024 numbers out (book lesson 19.13, field
// guide F4).
//
// The question and the passages MUST be embedded by the same model. Each
// model places meaning in its own space: a bge-m3 vector and a vector from
// any other model (or the test embedder below) can have the same length and
// still mean nothing to each other, so comparing them gives a confident but
// random answer. That is why every stored vector records its model, and the
// search only compares vectors from the model it is using.

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const TEST_EMBEDDING_MODEL = "test-hashed-words-v1";
export const DIMENSIONS = 1024;
// bge-m3 takes up to 100 texts per call.
const BATCH = 100;

export interface Embedder {
  // The model name stored beside every vector this embedder makes.
  model: string;
  embed(texts: string[]): Promise<number[][]>;
}

export class EmbeddingError extends Error {}

// Fails loudly unless there is one vector per text and every vector has
// exactly 1,024 finite numbers. A wrong-sized vector would be refused by the
// vector(1024) column anyway, but a question vector never reaches a column:
// without this check a bad one would just quietly find nothing.
export function checkVectors(vectors: unknown, count: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== count) {
    throw new EmbeddingError(`Expected ${count} embeddings, got ${Array.isArray(vectors) ? vectors.length : typeof vectors}`);
  }
  for (const v of vectors) {
    if (!Array.isArray(v) || v.length !== DIMENSIONS || !v.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new EmbeddingError(`Every embedding must have ${DIMENSIONS} numbers`);
    }
  }
  return vectors as number[][];
}

// The real model, through the Worker's AI binding.
export function workersAiEmbedder(ai: Ai): Embedder {
  return {
    model: EMBEDDING_MODEL,
    async embed(texts) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const batch = texts.slice(i, i + BATCH);
        const result = (await ai.run(EMBEDDING_MODEL, { text: batch })) as { data?: unknown };
        out.push(...checkVectors(result?.data, batch.length));
      }
      return out;
    },
  };
}

// The deterministic test embedder, so unit tests and CI need no network and
// no account. It is NOT a model of meaning: it hashes each word (cut to its
// first five letters, a crude stem) into one of the 1,024 slots. Two texts
// are close only when they share words. So it can prove the plumbing
// (dimensions, storage, ranking, the threshold, the company filter), but not
// that "PO" finds "purchase order". Only the real model can show that.
const STOP_WORDS = new Set(
  "a an and are as at be by can do does for from how i if in is it its may me my of on or our than that the their this to we what when which who will with you your".split(" "),
);

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

export function testEmbed(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  const words = text.toLowerCase().match(/[a-z0-9%]+/g) ?? [];
  for (const word of words) {
    if (STOP_WORDS.has(word)) continue;
    const hash = fnv1a(word.slice(0, 5));
    vector[hash % DIMENSIONS] += hash & 0x80000000 ? -1 : 1;
  }
  const norm = Math.hypot(...vector);
  // An empty text still gets a valid (non-zero) vector, so cosine distance
  // is defined; it is close to nothing real.
  if (norm === 0) {
    vector[0] = 1;
    return vector;
  }
  return vector.map((n) => n / norm);
}

export const testEmbedder: Embedder = {
  model: TEST_EMBEDDING_MODEL,
  async embed(texts) {
    return checkVectors(texts.map(testEmbed), texts.length);
  },
};

// The Worker's embedder: the test one only when EMBEDDER is "test" (the
// tests set it), the real model otherwise.
export function embedderFor(env: { AI: Ai; EMBEDDER?: string }): Embedder {
  return env.EMBEDDER === "test" ? testEmbedder : workersAiEmbedder(env.AI);
}

// The lowest similarity (1 - cosine distance) a passage needs to count as an
// answer. Below it, the search abstains. Each embedder has its own scale, so
// each gets its own threshold. The bge-m3 value is tuned with
// `npm run eval:retrieval` (see NOTES.md); the test value is only for tests.
export const SIMILARITY_THRESHOLD: Record<string, number> = {
  [EMBEDDING_MODEL]: 0.5,
  [TEST_EMBEDDING_MODEL]: 0.3,
};

export function thresholdFor(model: string): number {
  const t = SIMILARITY_THRESHOLD[model];
  if (t === undefined) throw new EmbeddingError(`No similarity threshold for ${model}`);
  return t;
}

// pgvector's text form, "[0.1,0.2,...]", sent as a bound parameter and cast
// with ::vector. Never built into the SQL text.
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}
