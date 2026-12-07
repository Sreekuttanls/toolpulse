// Shared by the maintenance scripts (ingest, reembed, verify). Not used by the web app.
import { neon } from '@neondatabase/serverless';
import fs from 'fs';
import path from 'path';

export function loadEnv(): Record<string, string> {
    const envFile = fs.readFileSync(path.join(__dirname, '.env.local'), 'utf8');
    const env: Record<string, string> = Object.fromEntries(
        envFile
            .split('\n')
            .filter((l) => l.trim() && !l.startsWith('#'))
            .map((line) => {
                const i = line.indexOf('=');
                return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
            })
    );
    // Shared helpers (utils/llm.ts) read process.env
    for (const [k, v] of Object.entries(env)) if (!(k in process.env)) process.env[k] = v;
    return env;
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
