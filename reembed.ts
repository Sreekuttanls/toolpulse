import { pipeline } from '@huggingface/transformers';
import { connect, loadEnv, toVector } from './script_db';

// Re-embeds all existing tools with LLM-enriched search_text.
// Idempotent: skips rows that already have a non-empty search_text.
// Run: bun reembed.ts

const env = loadEnv();
// Imported after loadEnv() so utils/llm.ts sees OPENAI_* from .env.local
const { enrichTool } = await import('./utils/llm');
const { buildSearchText } = await import('./utils/enrich');
const sql = connect(env);
let generateEmbedding: EmbedFn | null = null;

type EmbedFn = (text: string) => Promise<number[]>;
type PipeFn = (text: string, options?: { pooling?: string; normalize?: boolean }) => Promise<{ data: ArrayLike<number> }>;

async function initModel() {
    console.log('Loading local embedding model (all-MiniLM-L6-v2)...');
    const pipe = (await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2')) as unknown as PipeFn;
    generateEmbedding = async (text: string) => {
        const output = await pipe(text, { pooling: 'mean', normalize: true });
        return Array.from(output.data);
    };
    console.log('Model loaded!');
}

interface ToolRow {
    id: string;
    name: string | null;
    tagline: string | null;
    description: string | null;
    search_text: string | null;
    categories: string[] | null;
}

async function main() {
    await initModel();

    console.log('Fetching tools...');
    const all = (await sql.query(
        'select id, name, tagline, description, search_text, categories from tools order by created_at asc'
    )) as ToolRow[];

    console.log(`Found ${all.length} tools.`);

    const toProcess = all.filter((t) => !t.search_text || t.search_text.trim() === '');
    console.log(`${toProcess.length} tools need enrichment (${all.length - toProcess.length} already done).`);

    let processed = 0;
    let failed = 0;

    for (const tool of toProcess) {
        const name = tool.name || '';
        const tagline = tool.tagline || '';
        const description = tool.description || '';
        console.log(`Enriching: ${name}`);

        try {
            const enrichment = await enrichTool(name, tagline, description);
            const searchText = buildSearchText(name, tagline, description, enrichment);
            const embedding = await generateEmbedding!(searchText);

            const mergedCategories = [...new Set([...(tool.categories || []), ...(enrichment?.categories || [])])].slice(0, 10);

            await sql.query(
                'update tools set search_text = $1, embedding = $2::vector, categories = $3::text[] where id = $4',
                [searchText, toVector(embedding), mergedCategories, tool.id]
            );
            processed++;
        } catch (err) {
            console.error(`Failed to process ${name}:`, err);
            failed++;
        }
    }

    console.log(`✅ Reembed Complete! Enriched ${processed} tools, failed ${failed}.`);
}

main();