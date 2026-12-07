# ToolPulse

Search engine for software tools. Next.js app on Vercel, with a Neon Postgres database
(pgvector for meaning-based search, pg_trgm for keyword matching).
Smart search (query rewriting, re-ranking, tool enrichment) uses OpenAI (`gpt-4o` by default, set with `OPENAI_MODEL`).

## Setup

1. Create a Neon database (Vercel > Storage > Neon) and connect it to the project. This adds `DATABASE_URL`.
2. Run `schema.sql` once on the database (Neon SQL editor, or `psql "$DATABASE_URL" -f schema.sql`).
   Warning: it drops and recreates the `tools` and `alternatives` tables.
3. Copy `.env.local.example` to `.env.local` and fill it in.
4. Load tools: `bun run ingest` (reads the Notion export), or restore a data dump.
5. Start the app: `bun run dev`.

## Maintenance scripts

- `bun run verify` : row counts and a sample.
- `bun run reembed` : fill in missing search text and embeddings.
- `bun run verify-reembed` : check search text coverage and smoke-test search.
