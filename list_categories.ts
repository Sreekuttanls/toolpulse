import { connect } from './script_db';

const sql = connect();

async function listCategories() {
    const rows = await sql.query('select categories from tools');
    const allTags = rows.flatMap((d) => (d.categories as string[] | null) || []);
    const uniqueTags = Array.from(new Set(allTags)).sort();
    console.log(JSON.stringify(uniqueTags, null, 2));
}

listCategories();
