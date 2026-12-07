'use server';

import { pipeline } from '@huggingface/transformers';
import { sql, toVector } from '@/utils/db';
import { enrichTool } from '@/utils/cerebras';
import { buildSearchText } from '@/utils/enrich';
import { revalidatePath } from 'next/cache';

type PipeFn = (text: string, options?: { pooling?: string; normalize?: boolean }) => Promise<{ data: ArrayLike<number> }>;

async function getEmbedding(text: string) {
    console.log('Generating embedding for submission...');
    try {
        const pipe = (await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
            device: 'cpu',
            // Vercel file system is read-only except for /tmp
            cache_dir: '/tmp'
        } as never)) as unknown as PipeFn;
        const output = await pipe(text, { pooling: 'mean', normalize: true });
        console.log('Embedding generated successfully');
        return Array.from(output.data);
    } catch (error) {
        console.error('Submission Embedding Error:', error);
        throw error;
    }
}

export type SubmitState = {
    message?: string;
    error?: string;
    success?: boolean;
};

// Helper to extract name from URL
function extractNameFromUrl(url: string): string {
    try {
        // Ensure protocol exists for URL parsing
        const validUrl = url.startsWith('http') ? url : `https://${url}`;
        const urlObj = new URL(validUrl);
        const hostname = urlObj.hostname.replace(/^www\./, '');
        // Take the first part of the domain (e.g., "google" from "google.com")
        const namePart = hostname.split('.')[0];
        // Capitalize first letter
        return namePart.charAt(0).toUpperCase() + namePart.slice(1);
    } catch {
        return 'Untitled Tool';
    }
}

export async function submitTool(prevState: SubmitState, formData: FormData): Promise<SubmitState> {
    let name = formData.get('name') as string;
    const url = formData.get('url') as string;
    const description = formData.get('description') as string;
    const tagline = formData.get('tagline') as string;
    const categoryStr = formData.get('categories') as string;

    // 1. Validate Mandatory Fields
    if (!url || !description) {
        return { error: 'URL and Description are required.' };
    }

    // 2. Auto-generate Name if missing
    if (!name || name.trim() === '') {
        name = extractNameFromUrl(url);
    }

    try {
        // 3. Generate Embedding from enriched search text
        // Try LLM enrichment (best-effort; degrade gracefully if it fails)
        let enrichment = null;
        try {
            enrichment = await enrichTool(name, tagline || '', description);
        } catch (err) {
            console.error('Enrichment failed, using raw text:', err);
        }
        const searchText = buildSearchText(name, tagline || '', description, enrichment);
        const embedding = await getEmbedding(searchText);

        // 4. Process Categories
        // Split by comma if provided, else default to 'Uncategorized'
        const categories = categoryStr
            ? categoryStr.split(',').map(c => c.trim()).filter(c => c.length > 0)
            : [];

        // Merge LLM-derived categories when present
        const enrichedCategories = [...new Set([...categories, ...(enrichment?.categories ?? [])])].slice(0, 10);

        // 5. Insert into the database
        try {
            await sql.query(
                `insert into tools (name, website_url, description, tagline, categories, search_text, embedding)
                 values ($1, $2, $3, $4, $5::text[], $6, $7::vector)`,
                [
                    name,
                    url,
                    description,
                    tagline || description.substring(0, 100), // Fallback tagline
                    enrichedCategories,
                    searchText,
                    toVector(embedding)
                ]
            );
        } catch (error) {
            console.error('Submission DB Error:', error);
            return { error: 'Failed to save tool. Please try again.' };
        }

        revalidatePath('/'); // Refresh home page data
        return { success: true, message: `Tool "${name}" submitted successfully!` };

    } catch (err) {
        console.error('Submission Error:', err);
        return { error: 'An unexpected error occurred.' };
    }
}
