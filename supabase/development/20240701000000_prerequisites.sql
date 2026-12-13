-- Local Supabase only. Earlier migrations assume these objects already exist.
-- Never put this file in the deployment migration directory.
do $$
begin
  if exists (select from pg_tables where schemaname = 'public')
    or exists (select from auth.users)
  then
    raise exception 'Development prerequisites require an empty Supabase database';
  end if;
end
$$;

-- Scope the compatibility step to a fresh local bootstrap.
create schema aprovia_bootstrap;

create table public.user_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  nome_completo text,
  avatar_url text,
  bio text,
  objetivo text,
  ano_enem smallint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create type public.event_type_enum as enum (
  'essay_submitted', 'essay_viewed', 'theme_generated', 'theme_cached',
  'quiz_started', 'quiz_completed', 'page_view', 'error_occurred'
);

create table public.analytics_events (
  id uuid primary key default extensions.uuid_generate_v4(),
  event_type public.event_type_enum not null,
  metadata jsonb not null default '{}',
  user_id uuid references auth.users(id) on delete set null,
  user_agent text,
  user_ip text,
  created_at timestamptz not null default now()
);
create index idx_analytics_events_type on public.analytics_events (event_type, created_at desc);

create table public.cached_themes (
  id uuid primary key default extensions.uuid_generate_v4(),
  tema text not null,
  texto_apoio1 text not null,
  texto_apoio2 text not null,
  usado_count integer not null default 0,
  created_at timestamptz not null default now()
);
create index idx_cached_themes_usado on public.cached_themes (usado_count, created_at desc);

create table public.configuracoes (
  id uuid primary key default gen_random_uuid(),
  chave text not null unique,
  valor text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.essay_results (
  id uuid primary key default extensions.uuid_generate_v4(),
  nota smallint not null check (nota between 0 and 1000),
  competencia1 jsonb not null,
  competencia2 jsonb not null,
  competencia3 jsonb not null,
  competencia4 jsonb not null,
  competencia5 jsonb not null,
  feedback_geral text not null,
  ponto_fortes text[] not null default '{}',
  pontos_a_melhorar text[] not null default '{}',
  redacao_original text not null,
  origem text not null check (origem in ('IA', 'Simulação')),
  tema text,
  texto_apoio1 text,
  texto_apoio2 text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.noticias (
  id uuid primary key default extensions.uuid_generate_v4(),
  slug text not null unique,
  titulo text not null,
  conteudo text not null,
  resumo text not null,
  tags text[] not null default '{}',
  autor text,
  imagem_url text,
  data_publicacao timestamptz not null default now(),
  destaque boolean not null default false,
  status text not null default 'pendente' check (status in ('pendente', 'aprovado', 'rejeitado')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_noticias_destaque on public.noticias (destaque, data_publicacao desc);
create index idx_noticias_published_at on public.noticias (data_publicacao desc);
create index idx_noticias_status on public.noticias (status);

create table public.rate_limits (
  id uuid primary key default extensions.uuid_generate_v4(),
  identifier text not null,
  endpoint text not null,
  request_count integer not null default 1,
  window_start timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index idx_rate_limits_identifier_endpoint on public.rate_limits (identifier, endpoint, window_start);

alter table public.user_profiles enable row level security;
alter table public.essay_results enable row level security;
alter table public.analytics_events enable row level security;
alter table public.cached_themes enable row level security;
alter table public.configuracoes enable row level security;
alter table public.noticias enable row level security;
alter table public.rate_limits enable row level security;
