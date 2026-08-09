import { createClient } from '@supabase/supabase-js';
import { pipeline } from '@huggingface/transformers';
import { OpenAI } from 'openai';
import fs from 'fs';
import path from 'path';

// Re-embeds all existing tools with LLM-enriched search_text.
// Idempotent: skips rows that already have a non-empty search_text.
// Run: bun reembed.ts

const envFile = fs.readFileSync(path.join(__dirname, '.env.local'), 'utf8');
const env = Object.fromEntries(
    envFile.split('\n').filter(Boolean).map(line => line.split('='))
);

const supabaseUrl = env['NEXT_PUBLIC_SUPABASE_URL'];
const supabaseKey = env['NEXT_PUBLIC_SUPABASE_ANON_KEY'];
const cerebrasKey = env['CEREBRAS_API_KEY'];
const cerebrasModel = env['CEREBRAS_MODEL'] || 'gpt-oss-120b';
const cerebrasEffort = (env['CEREBRAS_REASONING_EFFORT'] || 'low') as 'none' | 'low' | 'medium' | 'high';
const cerebrasSeed = Number(env['CEREBRAS_SEED'] || '42');
const cerebrasTemperature = Number(env['CEREBRAS_TEMPERATURE'] || '0.1');

if (!supabaseUrl || !supabaseKey) {
    console.error('Missing environment variables. Please check .env.local');
    process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseKey);
const cerebras = cerebrasKey ? new OpenAI({ apiKey: cerebrasKey, baseURL: 'https://api.cerebras.ai/v1' }) : null;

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

async function enrichWithLLM(name: string, tagline: string, description: string) {
    if (!cerebras) return null;
    try {
        const response = await cerebras.chat.completions.create({
            model: cerebrasModel,
            temperature: cerebrasTemperature,
            max_tokens: 600,
            seed: stableSeed(name),
            response_format: { type: 'json_object' },
            reasoning_effort: cerebrasEffort,
            messages: [
                {
                    role: 'system',
                    content: `You extract search metadata for a developer tool directory.
Given a tool's name, tagline and description, return JSON with exactly these keys:
{
  "categories": ["1-3", "broad", "categories"],
  "tags": ["6-10", "specific", "feature", "or", "domain", "tags"],
  "aliases": ["alternative", "names", "or", "ways", "people", "refer", "to", "it"],
  "search_terms": ["phrases", "someone", "would", "search", "to", "find", "this"]
}
The tags and search_terms must surface implicit capabilities not literally stated (e.g. a "canvas for agents" should also produce "code editor", "ai designer", "designer for agents").
Return ONLY valid JSON.`
                },
                { role: 'user', content: `Name: ${name}\nTagline: ${tagline || ''}\nDescription: ${description}` }
            ]
        });
        const content = response.choices?.[0]?.message?.content;
        if (!content) return null;
        return JSON.parse(content) as EnrichedTool;
    } catch (err) {
        console.error('Cerebras enrichment failed for ' + name + ':', err);
        return null;
    }
}

interface EnrichedTool {
    categories?: string[];
    tags?: string[];
    aliases?: string[];
    search_terms?: string[];
}

interface ToolRow {
    id: string;
    name: string | null;
    tagline: string | null;
    description: string | null;
    search_text: string | null;
    categories: string[] | null;
}

function buildSearchText(name: string, tagline: string, description: string, enrichment: EnrichedTool | null): string {
    const parts = [name, tagline, description];
    if (enrichment) {
        parts.push(
            ...(enrichment.categories || []),
            ...(enrichment.search_terms || []),
            ...(enrichment.tags || []),
            ...(enrichment.aliases || [])
        );
    }
    return parts.filter(Boolean).join(' ').slice(0, 2000);
}

// Stable, input-derived seed (mirrors utils/cerebras.ts).
function stableSeed(text: string): number {
    let h = 0;
    for (let i = 0; i < text.length; i++) {
        h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
    }
    return (Math.abs(h) ^ cerebrasSeed) % 2147483647;
}

async function main() {
    await initModel();

    console.log('Fetching tools...');
    const all: ToolRow[] = [];
    let from = 0;
    const pageSize = 500;

    // Paginate through all rows (max 1000 per query)
    while (true) {
        const { data, error } = await supabase
            .from('tools')
            .select('id, name, tagline, description, search_text, categories')
            .order('created_at', { ascending: true })
            .range(from, from + pageSize - 1);
        if (error) {
            console.error('Fetch error:', error);
            process.exit(1);
        }
        if (!data || data.length === 0) break;
        all.push(...data);
        from += data.length;
        if (data.length < pageSize) break;
    }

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
            const enrichment = await enrichWithLLM(name, tagline, description);
            const searchText = buildSearchText(name, tagline, description, enrichment);
            const embedding = await generateEmbedding!(searchText);

            const mergedCategories = [...new Set([...(tool.categories || []), ...(enrichment?.categories || [])])].slice(0, 10);

            const { error } = await supabase
                .from('tools')
                .update({ search_text: searchText, embedding: embedding, categories: mergedCategories })
                .eq('id', tool.id);

            if (error) {
                console.error(`Update error for ${name}:`, error.message);
                failed++;
            } else {
                processed++;
            }
        } catch (err) {
            console.error(`Failed to process ${name}:`, err);
            failed++;
        }
    }

    console.log(`✅ Reembed Complete! Enriched ${processed} tools, failed ${failed}.`);
}

main();