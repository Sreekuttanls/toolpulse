import 'server-only';
import { neon } from '@neondatabase/serverless';

// Server-only Neon (Postgres) connection. DATABASE_URL is added to the Vercel
// project automatically when a Neon database is connected under Storage.
// Never import this from a client component.
const url = process.env.DATABASE_URL;
if (!url) {
    throw new Error('DATABASE_URL is not set');
}

export const sql = neon(url);

// pgvector accepts vectors as the text form '[0.1,0.2,...]'.
export function toVector(values: number[]): string {
    return `[${values.join(',')}]`;
}
