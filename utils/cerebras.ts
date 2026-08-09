import OpenAI from 'openai';

// --- Centralized model & inference tuning -------------------------------
// All Cerebras calls go through completeJSON, so these env vars (or the
// defaults below) control every request. Override in .env.local / Vercel.
export const CEREBRAS_MODEL = process.env.CEREBRAS_MODEL || 'gpt-oss-120b';
// gpt-oss-120b supports reasoning_effort: 'none' | 'low' | 'medium' | 'high'.
export const CEREBRAS_REASONING_EFFORT = (process.env.CEREBRAS_REASONING_EFFORT || 'medium') as 'none' | 'low' | 'medium' | 'high';
export const CEREBRAS_SEED = Number(process.env.CEREBRAS_SEED || '42');
const DEFAULT_TEMPERATURE = Number(process.env.CEREBRAS_TEMPERATURE || '0.1');

let client: OpenAI | null = null;

function getClient(): OpenAI | null {
    const apiKey = process.env.CEREBRAS_API_KEY;
    if (!apiKey) {
        console.warn('CEREBRAS_API_KEY is not set; Cerebras features disabled.');
        return null;
    }
    if (!client) {
        client = new OpenAI({
            apiKey,
            baseURL: 'https://api.cerebras.ai/v1',
        });
    }
    return client;
}

type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;

type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';

interface CompletionOptions {
    maxTokens?: number;
    // Stable per-input seed so identical inputs produce identical JSON, while
    // different inputs vary (avoids cross-request surprises).
    seed?: number;
    reasoningEffort?: ReasoningEffort;
}

// Structured JSON output helper. Seeded + low temperature for determinism,
// with optional per-call reasoning effort so we can spend more inference on
// the quality-critical paths (query understanding, reranking) and less on
// bulk ingest enrichment.
async function completeJSON<T>(messages: ChatMessage[], options: CompletionOptions = {}): Promise<T | null> {
    const c = getClient();
    if (!c) return null;
    const {
        maxTokens = 800,
        seed = CEREBRAS_SEED,
        reasoningEffort = CEREBRAS_REASONING_EFFORT,
    } = options;
    try {
        const response = await c.chat.completions.create({
            model: CEREBRAS_MODEL,
            messages,
            temperature: DEFAULT_TEMPERATURE,
            max_tokens: maxTokens,
            seed,
            response_format: { type: 'json_object' },
            reasoning_effort: reasoningEffort,
        });
        const content = response.choices?.[0]?.message?.content;
        if (!content) return null;
        return JSON.parse(content) as T;
    } catch (err) {
        console.error('Cerebras completion error:', err);
        return null;
    }
}

export interface QueryUnderstanding {
    intent: string;
    rewritten_query: string;
    keywords: string[];
    synonyms: string[];
    hyde_description: string;
    category_hint: string;
}

// Stage 1: understand + expand the user's query into retrieval-ready signals.
export async function understandQuery(query: string): Promise<QueryUnderstanding | null> {
    const system = `You are a search-understanding engine for a developer tool directory.
Analyze the user's search query and return JSON with exactly these keys:
{
  "intent": "one sentence describing what the user wants to accomplish",
  "rewritten_query": "a cleaner, more descriptive version of the query",
  "keywords": ["array", "of", "6-10", "keywords", "that", "tools", "might", "use"],
  "synonyms": ["alternative", "phrasings", "for", "the", "same", "concept"],
  "hyde_description": "a hypothetical product description (2-3 sentences) of a tool that would perfectly satisfy this query, written like a real SaaS description",
  "category_hint": "one broad category from: Video & Audio, Sales & CRM, Development, Productivity, Marketing & SEO, Finance & HR, Support (or 'General')"
}
Return ONLY valid JSON.`;

    return completeJSON<QueryUnderstanding>(
        [
            { role: 'system', content: system },
            { role: 'user', content: query },
        ],
        // Quality-critical: spend reasoning budget here.
        { seed: stableSeed(query), reasoningEffort: 'high' }
    );
}

export interface RerankedTool {
    id: string;
    name: string;
    reason: string;
}

// Stage 3: LLM second-pass reranker over the raw candidate list.
export async function rerankResults(query: string, candidates: { id: string; name: string; tagline?: string | null; description?: string }[]): Promise<RerankedTool[] | null> {
    const list = candidates
        .map((t) => `- id: ${t.id}\n  name: ${t.name}\n  tagline: ${t.tagline || ''}\n  description: ${(t.description || '').slice(0, 300)}`)
        .join('\n');

    const system = `You are a meticulous tool-recommendation reranker.
The user searched for: "${query}"
Below is a ranked list of candidate tools. Re-order them so the most relevant appear first, drop irrelevant ones, and return the top 10 or fewer.

Return JSON with exactly this shape:
{ "ranked": [ { "id": "tool-id", "reason": "one short sentence why this tool fits the query" } ] }
Return ONLY valid JSON. Do not invent tool ids.`;

    return completeJSON<{ ranked: RerankedTool[] }>(
        [
            { role: 'system', content: system },
            { role: 'user', content: `Candidate tools:\n${list}` },
        ],
        { maxTokens: 1200, seed: stableSeed(query), reasoningEffort: 'high' }
    ).then((r) => r?.ranked ?? null);
}

export interface Enrichment {
    categories: string[];
    tags: string[];
    aliases: string[];
    search_terms: string[];
}

// Index-time enrichment: extract searchable material from raw tool text.
export async function enrichTool(name: string, tagline: string, description: string): Promise<Enrichment | null> {
    const system = `You extract search metadata for a developer tool directory.
Given a tool's name, tagline and description, return JSON with exactly these keys:
{
  "categories": ["1-3", "broad", "categories"],
  "tags": ["6-10", "specific", "feature", "or", "domain", "tags"],
  "aliases": ["alternative", "names", "or", "ways", "people", "refer", "to", "it"],
  "search_terms": ["phrases", "someone", "would", "search", "to", "find", "this"]
}
The tags and search_terms must surface implicit capabilities not literally stated (e.g. a "canvas for agents" should also produce "code editor", "ai designer", "designer for agents").
Return ONLY valid JSON.`;

    return completeJSON<Enrichment>(
        [
            { role: 'system', content: system },
            {
                role: 'user',
                content: `Name: ${name}\nTagline: ${tagline || ''}\nDescription: ${description}`,
            },
        ],
        // Bulk ingest path: lean reasoning keeps throughput high.
        { maxTokens: 600, seed: stableSeed(name), reasoningEffort: 'low' }
    );
}

// Stable, input-derived seed so identical requests produce identical JSON
// while different inputs vary.
function stableSeed(text: string): number {
    let h = 0;
    for (let i = 0; i < text.length; i++) {
        h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
    }
    return (Math.abs(h) ^ CEREBRAS_SEED) % 2147483647;
}