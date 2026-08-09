import { createClient } from '@supabase/supabase-js';
import { pipeline } from '@huggingface/transformers';
import { OpenAI } from 'openai';
import fs from 'fs';
import path from 'path';

// Load environment variables from .env.local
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

// Path to the markdown file
const MARKDOWN_PATH = path.join(__dirname, '../notion_data/Private & Shared/Tools and softwares 71be2b15fb1e4898b9c1d19a8ff80c4e.md');

// Singleton for the extractor pipeline to avoid reloading logic
type PipeFn = (text: string, options?: { pooling?: string; normalize?: boolean }) => Promise<{ data: ArrayLike<number> }>;
type EmbedFn = (text: string) => Promise<number[]>;
let generateEmbedding: EmbedFn | null = null;

async function initModel() {
    console.log('Loading local embedding model (all-MiniLM-L6-v2)...');
    const pipe = (await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2')) as unknown as PipeFn;

    generateEmbedding = (text: string) => pipe(text, { pooling: 'mean', normalize: true }).then(o => Array.from(o.data));
    console.log('Model loaded!');
}

// Best-effort enrichment via Cerebras. Returns null if unavailable/failing.
async function enrichWithLLM(name: string, tagline: string, description: string): Promise<EnrichedTool | null> {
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

// Stable, input-derived seed (mirrors utils/cerebras.ts) so identical inputs
// produce identical JSON while different inputs vary.
function stableSeed(text: string): number {
    let h = 0;
    for (let i = 0; i < text.length; i++) {
        h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
    }
    return (Math.abs(h) ^ cerebrasSeed) % 2147483647;
}

async function parseAndIngest() {
    await initModel();

    console.log('Reading markdown file...');
    const content = fs.readFileSync(MARKDOWN_PATH, 'utf8');
    const lines = content.split('\n');

    let currentCategory = 'General';
    let processedCount = 0;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();

        // Detect Category Layout "### Category Name"
        if (line.startsWith('### ')) {
            currentCategory = line.replace('### ', '').trim();
            continue;
        }

        if (line.startsWith('http') || line.startsWith('[http')) {
            let url = '';
            let name = '';
            let description = '';

            if (line.startsWith('[')) {
                const match = line.match(/\[(.*?)\]\((.*?)\)/);
                if (match) {
                    name = match[1];
                    url = match[2];
                    const afterLink = line.replace(/\[.*?\]\(.*?\)/, '').trim();
                    if (afterLink.startsWith('-')) {
                        description = afterLink.substring(1).trim();
                    }
                }
            } else {
                const parts = line.split(' ');
                url = parts[0];
                description = parts.slice(1).join(' ').replace(/^-/, '').trim();
                name = new URL(url).hostname.replace('www.', '');
            }

            if (!description) {
                description = `${name} is a tool in the ${currentCategory} category.`;
            } else {
                description = `${description} (${currentCategory})`;
            }

            console.log(`Processing: ${name} (${url})`);

            try {
                const enrichment = await enrichWithLLM(name, '', description);
                const searchText = buildSearchText(name, '', description, enrichment);
                const embedding = await generateEmbedding!(searchText);

                const { error } = await supabase.from('tools').insert({
                    name: name,
                    website_url: url,
                    description: description,
                    categories: [currentCategory],
                    search_text: searchText,
                    embedding: embedding
                });

                if (error) {
                    console.error(`Error inserting ${name}:`, error.message);
                } else {
                    processedCount++;
                }
            } catch (err) {
                console.error(`Failed to process ${name}:`, err);
            }
        }
    }

    console.log(`✅ Ingestion Complete! Processed ${processedCount} tools.`);
}

parseAndIngest();