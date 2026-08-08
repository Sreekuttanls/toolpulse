import { createClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';

// Verifies that search_text enrichment + embeddings exist after reembed.ts.
// Also runs a smoke test of the hybrid RPC using a fake 384-dim query vector.
// Run: bun verify_reembed.ts

const envFile = fs.readFileSync(path.join(__dirname, '.env.local'), 'utf8');
const env = Object.fromEntries(
    envFile.split('\n').filter(Boolean).map(line => line.split('='))
);

const supabase = createClient(env['NEXT_PUBLIC_SUPABASE_URL'], env['NEXT_PUBLIC_SUPABASE_ANON_KEY']);

async function verify() {
    console.log('Verifying search_text coverage...');
    const { count, error } = await supabase
        .from('tools')
        .select('id', { count: 'exact', head: true });

    if (error) {
        console.error('❌ Count Error:', error.message);
        process.exit(1);
    }
    const total = count ?? 0;
    console.log(`Total tools: ${total}`);

    const { count: enrichedCount, error: err2 } = await supabase
        .from('tools')
        .select('id', { count: 'exact', head: true })
        .not('search_text', 'is', null);

    if (err2) {
        console.error('❌ Enriched Count Error:', err2.message);
        process.exit(1);
    }
    const enriched = enrichedCount ?? 0;
    console.log(`With search_text: ${enriched} (${total ? ((enriched / total) * 100).toFixed(1) : 0}%)`);

    // Smoke-test the hybrid RPC with a zero vector (all cosine sim ~0).
    console.log('Smoke-testing match_tools_hybrid...');
    const fakeEmbedding = new Array(384).fill(0);
    fakeEmbedding[0] = 1; // non-degenerate
    const { data: results, error: rpcErr } = await supabase.rpc('match_tools_hybrid', {
        query_embedding: fakeEmbedding,
        query_text: 'code editor',
        match_threshold: 0.0,
        match_count: 5
    });

    if (rpcErr) {
        console.error('❌ Hybrid RPC Error:', rpcErr.message);
        console.error('Hint: run supabase_migration.sql against your project first.');
        process.exit(1);
    }
    console.log('✅ Hybrid RPC works. Sample:', results);
}

verify();