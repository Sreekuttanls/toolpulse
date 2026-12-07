// Shared by the maintenance scripts (ingest, reembed, verify). Not used by the web app.
import { neon } from '@neondatabase/serverless';
import fs from 'fs';
import path from 'path';

export function loadEnv(): Record<string, string> {
    const envFile = fs.readFileSync(path.join(__dirname, '.env.local'), 'utf8');
    return Object.fromEntries(
        envFile
            .split('\n')
            .filter((l) => l.trim() && !l.startsWith('#'))
            .map((line) => {
                const i = line.indexOf('=');
                return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
            })
    );
}

export function connect(env = loadEnv()) {
    const url = env['DATABASE_URL'];
    if (!url) {
        console.error('Missing DATABASE_URL. Please check .env.local');
        process.exit(1);
    }
    return neon(url);
}

export const toVector = (values: number[]) => `[${values.join(',')}]`;
