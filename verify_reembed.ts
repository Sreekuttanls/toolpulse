import { connect, toVector } from './script_db';

// Verifies that search_text enrichment + embeddings exist after reembed.ts.
// Also runs a smoke test of the hybrid search function using a fake 384-dim query vector.
// Run: bun verify_reembed.ts

const sql = connect();

async function verify() {
    console.log('Verifying search_text coverage...');
    const [{ total, enriched }] = await sql.query(
        'select count(*)::int as total, count(search_text)::int as enriched from tools'
    );
    console.log(`Total tools: ${total}`);
    console.log(`With search_text: ${enriched} (${total ? ((enriched / total) * 100).toFixed(1) : 0}%)`);

    console.log('Smoke-testing match_tools_hybrid...');
    const fakeEmbedding = new Array(384).fill(0);
    fakeEmbedding[0] = 1; // non-degenerate
    try {
        const results = await sql.query('select * from match_tools_hybrid($1::vector, $2, $3, $4)', [
            toVector(fakeEmbedding),
            'code editor',
            0.0,
            5
        ]);
        console.log('✅ Hybrid search works. Sample:', results);
    } catch (err) {
        console.error('❌ Hybrid search error:', err);
        console.error('Hint: run schema.sql against the Neon database first.');
        process.exit(1);
    }
}

verify();
