import { pipeline } from '@huggingface/transformers';
import fs from 'fs';
import path from 'path';
import { connect, loadEnv, toVector } from './script_db';

// Load environment variables from .env.local
const env = loadEnv();
// Imported after loadEnv() so utils/llm.ts sees OPENAI_* from .env.local
const { enrichTool } = await import('./utils/llm');
const { buildSearchText } = await import('./utils/enrich');
const sql = connect(env);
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
                const enrichment = await enrichTool(name, '', description);
                const searchText = buildSearchText(name, '', description, enrichment);
                const embedding = await generateEmbedding!(searchText);

                try {
                    await sql.query(
                        `insert into tools (name, website_url, description, categories, search_text, embedding)
                         values ($1, $2, $3, $4::text[], $5, $6::vector)`,
                        [name, url, description, [currentCategory], searchText, toVector(embedding)]
                    );
                    processedCount++;
                } catch (error) {
                    console.error(`Error inserting ${name}:`, error);
                }
            } catch (err) {
                console.error(`Failed to process ${name}:`, err);
            }
        }
    }

    console.log(`✅ Ingestion Complete! Processed ${processedCount} tools.`);
}

parseAndIngest();