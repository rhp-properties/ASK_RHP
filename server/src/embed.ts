import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers'
import { cpus } from 'node:os'
import { resolve } from 'node:path'

// Local embedding model (runs inside this service; no text leaves the machine).
// The model is downloaded once into cache/models and reused afterwards.
env.cacheDir = resolve(process.env.MODEL_CACHE ?? 'cache/models')

export const EMBED_MODEL = 'Xenova/all-MiniLM-L6-v2'
export const DIM = 384

// Setting the thread count explicitly was ~3x faster than the library default in testing.
const THREADS = Number(process.env.EMBED_THREADS ?? Math.max(2, Math.floor(cpus().length / 2)))
const BATCH_SIZE = 8

let extractor: Promise<FeatureExtractionPipeline> | null = null

function getExtractor() {
  extractor ??= pipeline('feature-extraction', EMBED_MODEL, {
    session_options: { intraOpNumThreads: THREADS, interOpNumThreads: 1 },
  }).catch((err) => {
    extractor = null
    throw err
  }) as Promise<FeatureExtractionPipeline>
  return extractor
}

// Returns one L2-normalised vector per text, packed into a single Float32Array (texts × DIM),
// so cosine similarity is just a dot product.
export async function embed(texts: string[], batchSize = BATCH_SIZE): Promise<Float32Array> {
  const model = await getExtractor()
  const out = new Float32Array(texts.length * DIM)
  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize)
    const result = await model(batch, { pooling: 'mean', normalize: true })
    out.set(result.data as Float32Array, i * DIM)
  }
  return out
}

export const warmUp = () => getExtractor().then(() => undefined)
