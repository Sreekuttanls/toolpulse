import { connect } from './script_db';

const sql = connect();

async function checkLatestTool() {
    console.log('Checking for latest tool...');
    const rows = await sql.query(
        'select name, website_url, created_at, (embedding is not null) as has_embedding from tools order by created_at desc limit 1'
    );
    if (rows.length > 0) {
        console.log('Latest Tool Found:');
        console.log(rows[0]);
    } else {
        console.log('No tools found in database.');
    }
}

checkLatestTool();
