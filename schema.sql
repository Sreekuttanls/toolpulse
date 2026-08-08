-- Enable pgvector extension to work with embeddings
create extension if not exists vector;

-- Enable trigram similarity for hybrid (keyword + semantic) search
create extension if not exists pg_trgm;

-- Reset Schema (CAUTION: Deletes existing data)
drop table if exists alternatives;
drop table if exists tools;

-- Tools Table
create table tools (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  tagline text,
  description text, -- Rich description for AI matching
  pricing_model text, -- 'Freemium', 'Paid', 'Open Source', 'Free'
  website_url text,
  logo_url text,
  categories text[],
  search_text text, -- Enriched search material (tags, aliases, keywords, description)
  embedding vector(384), -- 384 dimensions for all-MiniLM-L6-v2 (Local Embedding)
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

-- Contextual Alternatives Table
create table alternatives (
  tool_id uuid references tools(id) on delete cascade,
  alternative_tool_id uuid references tools(id) on delete cascade,
  context_label text, -- e.g. "Cheaper", "Better for Enterprise"
  reasoning text, -- "Choose X over Y because..."
  primary key (tool_id, alternative_tool_id)
);

-- Search Function (Cosine Similarity)
create or replace function match_tools (
  query_embedding vector(384),
  match_threshold float,
  match_count int
)
returns table (
  id uuid,
  name text,
  tagline text,
  description text,
  website_url text,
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
    1 - (tools.embedding <=> query_embedding) as similarity
  from tools
  where 1 - (tools.embedding <=> query_embedding) > match_threshold
  order by tools.embedding <=> query_embedding
  limit match_count;
end;
$$;

-- HNSW index for fast vector similarity (approximate nearest neighbor)
create index if not exists tools_embedding_hnsw
  on tools using hnsw (embedding vector_cosine_ops);

-- GIN trigram indexes for fast keyword matching
create index if not exists tools_name_trgm on tools using gin (name gin_trgm_ops);
create index if not exists tools_tagline_trgm on tools using gin (tagline gin_trgm_ops);
create index if not exists tools_description_trgm on tools using gin (description gin_trgm_ops);

-- Hybrid Search Function (Semantic Cosine + Keyword Trigram)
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
