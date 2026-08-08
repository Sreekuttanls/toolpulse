import OpenAI from 'openai';

export const CEREBRAS_MODEL = process.env.CEREBRAS_MODEL || 'gpt-oss-120b';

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

// Structured JSON output helper. Seeded + low temperature for determinism.
async function completeJSON<T>(messages: ChatMessage[], maxTokens = 800): Promise<T | null> {
    const c = getClient();
    if (!c) return null;
    try {
        const response = await c.chat.completions.create({
            model: CEREBRAS_MODEL,
            messages,
            temperature: 0.1,
            max_tokens: maxTokens,
            response_format: { type: 'json_object' },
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

    return completeJSON<QueryUnderstanding>([
        { role: 'system', content: system },
        { role: 'user', content: query },
    ]);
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
        1200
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
        600
    );
}
