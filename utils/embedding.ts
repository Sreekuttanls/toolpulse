import { pipeline } from '@huggingface/transformers';

type EmbedFn = (text: string, options?: { pooling?: string; normalize?: boolean }) => Promise<{ data: ArrayLike<number> }>;

// Client-side, browser-only embedding for search. Runs all-MiniLM-L6-v2 in the
// browser (WebGPU with WASM fallback) so no model download/load happens on the
// Vercel server cold-start. Same model + dims (384) as the ingestion pipeline,
// so vectors remain comparable.
let pipe: EmbedFn | null = null;

async function getPipeline(): Promise<EmbedFn> {
    if (!pipe) {
        pipe = (await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
            device: 'webgpu',
            dtype: 'fp32',
        } as never)) as unknown as EmbedFn;
    }
    return pipe;
}

export async function getBrowserEmbedding(text: string): Promise<number[]> {
    const p = await getPipeline();
    const output = await p(text, { pooling: 'mean', normalize: true });
    return Array.from(output.data as Float32Array);
}