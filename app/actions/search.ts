'use server';

import { sql, toVector } from '@/utils/db';
import { understandQuery, rerankResults } from '@/utils/cerebras';
import type { QueryUnderstanding } from '@/utils/cerebras';

export interface Tool {
    id: string;
    name: string;
    tagline: string | null;
    description: string;
    website_url: string;
    search_text: string | null;
    similarity?: number;
    matchReason?: string;
}

interface HybridRow {
    id: string;
    name: string;
    tagline: string | null;
    description: string;
    website_url: string;
    search_text: string | null;
    similarity?: number;
}

const HYBRID_MATCH_COUNT = 20;

// Broad Category Mapping
const CATEGORY_GROUPS: Record<string, string[]> = {
    "Video & Audio": [
        "AI Avatar for video generation", "AI Product Video", "AI Video",
        "Ai Video and Motion Design", "Film Making", "Screen Recording for Demos",
        "Video Creation", "Voice to text"
    ],
    "Sales & CRM": [
        "AI CRM", "AI Native GTM", "AI Recruiting Agent", "Email Sending",
        "Free Scrapers", "Hiring GTM", "Sales", "Monitoring Web for our name mentions",
        "Pricing API", "Reddit Marketing", "pitch simulation", "Pitch simulation"
    ],
    "Development": [
        "AI Internal tools builder", "AI Web Scraping", "AI Website builder",
        "AI internal tool developer", "API for all LLMs", "Build LLM Apps fast",
        "Coding tools", "Making App enterprise ready", "No code tool for building internal tools",
        "Open source softwares to start building om", "Serverless Database",
        "Website Integrations", "Add search across website and platform easily"
    ],
    "Productivity": [
        "AI Document editor", "AI Meetings APP", "AI Presentation", "AI Report Document creation",
        "AI Workflow builder", "AI agent in gsheets and excel", "AI for work automation",
        "Advanced Form builder", "Document Signing", "Document signing free( docusign Alternative)",
        "Note Taking App", "Project managhment and Mindmap", "Slack Alternative",
        "Virtual Office", "Workflow Automation", "Workflow automation"
    ],
    "Marketing & SEO": [
        "AI SEO- GEO", "Make peronalised ads and landing page", "Perzonalize website for each website visitor",
        "Reddit Marketing", "Monitoring Web for our name mentions"
    ],
    "Finance & HR": [
        "Ai ACCOUNTING", "Finance", "For Invoicing and collecting payments",
        "Global Payroll", "HR", "Pyament gateway above stripe for ai startups",
        "Payments", "Intelligent forms for hiring"
    ],
    "Support": [
        "AI agents for complaince", "Best Chatbot for customer support",
        "Customer Support AI", "Customer Support and ticket resulution",
        "AI powered assistance to customers"
    ]
};

// Calls the hybrid (semantic + keyword) search function in Postgres.
async function matchHybrid(embedding: number[], queryText: string, matchCount: number): Promise<HybridRow[]> {
    const rows = await sql.query(
        'select * from match_tools_hybrid($1::vector, $2, $3, $4)',
        [toVector(embedding), queryText, 0.3, matchCount]
    );
    return rows as HybridRow[];
}

// Fallback: vector-only matcher.
async function matchVector(embedding: number[], matchCount: number): Promise<HybridRow[]> {
    const rows = await sql.query(
        'select * from match_tools($1::vector, $2, $3)',
        [toVector(embedding), 0.3, matchCount]
    );
    return (rows as Record<string, unknown>[]).map((t) => ({ ...t, search_text: null })) as HybridRow[];
}

// Hybrid semantic + keyword retrieval using the browser-supplied embedding.
// Returns up to `matchCount` raw candidates for the rerank pass to refine.
export async function searchTools(query: string, embedding: number[], matchCount = HYBRID_MATCH_COUNT): Promise<Tool[]> {
    if (!query.trim()) return [];

    try {
        try {
            return (await matchHybrid(embedding, query, matchCount)) as Tool[];
        } catch (err) {
            console.error('Hybrid search error:', err);
            // Fallback to the original vector-only matcher
            return (await matchVector(embedding, matchCount)) as Tool[];
        }
    } catch (err) {
        console.error('Search Action Error:', err);
        return [];
    }
}

// Builds the expanded query text from Cerebras understanding (falls back to the
// raw query). The client embeds the expanded text in the browser.
function buildEnhancedQuery(query: string, understanding: QueryUnderstanding | null): string {
    if (understanding && (understanding.rewritten_query || understanding.hyde_description)) {
        return [
            understanding.rewritten_query,
            understanding.hyde_description,
            ...(understanding.keywords || []),
            ...(understanding.synonyms || [])
        ].filter(Boolean).join(' ');
    }
    return query;
}

// Server action: LLM understands the query and returns its expanded form. The
// client embeds the expanded text in the browser, then calls refineSearch.
export async function getQueryUnderstanding(query: string): Promise<string> {
    if (!query.trim()) return '';
    try {
        const understanding = await understandQuery(query);
        return buildEnhancedQuery(query, understanding);
    } catch (err) {
        console.error('Query understanding failed:', err);
        return query;
    }
}

// Stage 2 refinement: LLM understands the query, reranks candidates — producing
// ordered results with per-tool match reasons. The embedding for the expanded
// query is computed in the browser (never on the server), so no model load here.
// Degrades to plain hybrid candidates if Cerebras is unavailable.
export async function refineSearch(
    query: string,
    embedding: number[],
    queryText: string,
    matchCount = HYBRID_MATCH_COUNT
): Promise<Tool[]> {
    if (!query.trim()) return [];

    try {
        let candidates: HybridRow[];
        try {
            candidates = await matchHybrid(embedding, queryText || query, matchCount);
        } catch (err) {
            console.error('Hybrid search error (refine):', err);
            candidates = await matchVector(embedding, matchCount);
        }

        // Only rerank when we have candidates worth spending tokens on
        if (candidates.length > 1) {
            const ranked = await rerankResults(query, candidates.map((c) => ({
                id: c.id,
                name: c.name,
                tagline: c.tagline,
                description: c.description
            })));

            if (ranked && ranked.length > 0) {
                const reasonMap = new Map(ranked.map((r) => [r.id, r.reason]));
                const ordered = ranked
                    .map((r) => candidates.find((c) => c.id === r.id))
                    .filter((c): c is HybridRow => !!c);
                if (ordered.length > 0) {
                    return ordered.map((c) => ({
                        ...c,
                        matchReason: reasonMap.get(c.id)
                    }));
                }
            }
        }

        // Cerebras unavailable or returned no ranking → return raw hybrids
        return candidates.slice(0, 10).map((c) => ({ ...c }));
    } catch (err) {
        console.error('Refine Search Error:', err);
        return [];
    }
}

export async function getCategories(): Promise<string[]> {
    // Return fixed broad categories
    return Object.keys(CATEGORY_GROUPS).sort();
}

export async function getTools(category?: string): Promise<Tool[]> {
    try {
        let rows: unknown[];
        if (category && category !== 'All') {
            // Broad category: match any of its specific tags; otherwise match the exact tag
            const tags = CATEGORY_GROUPS[category] ?? [category];
            rows = await sql.query(
                'select id, name, tagline, description, website_url, search_text from tools where categories && $1::text[] limit 50',
                [tags]
            );
        } else {
            rows = await sql.query(
                'select id, name, tagline, description, website_url, search_text from tools limit 50'
            );
        }
        return rows as Tool[];
    } catch (error) {
        console.error('Error fetching tools:', error);
        return [];
    }
}
