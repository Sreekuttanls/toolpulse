import { connect } from './script_db';

const sql = connect();

async function verify() {
    console.log('Verifying DB connection...');
    try {
        const [{ count }] = await sql.query('select count(*)::int as count from tools');
        console.log(`✅ Success! Found ${count} tools.`);
        const [{ alts }] = await sql.query('select count(*)::int as alts from alternatives');
        console.log(`Found ${alts} alternatives.`);
        const tools = await sql.query('select name from tools limit 3');
        console.log('Sample Tools:', tools);
        if (count === 0) console.warn('⚠️ Query returned 0 rows. Did the data copy run?');
    } catch (err) {
        console.error('❌ DB Error:', err);
        process.exit(1);
    }
}

verify();
