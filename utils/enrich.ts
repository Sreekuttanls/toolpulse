import { enrichTool, Enrichment } from '@/utils/llm';

// Builds the enriched search-text string used for hybrid keyword matching and
// embedding. Always falls back gracefully to the raw text if the AI service is
// unavailable so ingest/submission never hard-fails.
export function buildSearchText(name: string, tagline: string, description: string, enrichment: Enrichment | null): string {
    const parts = [name, tagline, description];
    if (enrichment) {
        const { categories, tags, aliases, search_terms } = enrichment;
        parts.push(
            ...categories,
            ...search_terms,
            ...tags,
            ...aliases
        );
    }
    return parts.filter(Boolean).join(' ').slice(0, 2000);
}

export { enrichTool };