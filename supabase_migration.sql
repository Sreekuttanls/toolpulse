-- Migration: Hybrid search + search_text enrichment
-- Run this against your Supabase project (SQL editor) using a service-role or
-- privileged connection. It does NOT drop existing data.

-- 1. Enable trigram extension
create extension if not exists pg_trgm;

-- 2. Add search_text column to tools
alter table tools add column if not exists search_text text;

-- 3. HNSW index for fast approximate vector similarity
create index if not exists tools_embedding_hnsw
  on tools using hnsw (embedding vector_cosine_ops);

-- 4. GIN trigram indexes for keyword matching
create index if not exists tools_name_trgm on tools using gin (name gin_trgm_ops);
create index if not exists tools_tagline_trgm on tools using gin (tagline gin_trgm_ops);
create index if not exists tools_description_trgm on tools using gin (description gin_trgm_ops);

-- 5. Hybrid search function (keeps the original match_tools intact)
create or replace function match_tools_hybrid (
  query_embedding vector(384),
  query_text text,
  match_threshold float,
  match_count int
)
returns table (
  id uuid,
  name text,
  tagline text,
  description text,
  website_url text,
  search_text text,
  similarity float
)
language plpgsql
as $$
begin
  return query
  select
    tools.id,
    tools.name,
    tools.tagline,
    tools.description,
    tools.website_url,
    tools.search_text,
    (
      0.7 * (1 - (tools.embedding <=> query_embedding))
      + 0.3 * greatest(
        similarity(lower(coalesce(tools.name, '')), lower(query_text)),
        similarity(lower(coalesce(tools.tagline, '')), lower(query_text)),
        similarity(lower(coalesce(tools.description, '')), lower(query_text)),
        similarity(lower(coalesce(tools.search_text, '')), lower(query_text))
      )
    ) as similarity
  from tools
  where
    1 - (tools.embedding <=> query_embedding) > match_threshold
    or similarity(lower(coalesce(tools.name, '')), lower(query_text)) > 0.4
    or similarity(lower(coalesce(tools.search_text, '')), lower(query_text)) > 0.4
  order by (
    0.7 * (1 - (tools.embedding <=> query_embedding))
    + 0.3 * greatest(
      similarity(lower(coalesce(tools.name, '')), lower(query_text)),
      similarity(lower(coalesce(tools.tagline, '')), lower(query_text)),
      similarity(lower(coalesce(tools.description, '')), lower(query_text)),
      similarity(lower(coalesce(tools.search_text, '')), lower(query_text))
    )
  ) desc
  limit match_count;
end;
$$;