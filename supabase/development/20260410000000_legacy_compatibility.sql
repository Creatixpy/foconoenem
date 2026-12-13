-- Fail before any changes if the local-only prerequisite did not run.
drop schema aprovia_bootstrap;

-- These columns are referenced by the historical moderation policies before
-- the legacy tables are dropped. The timestamp triggers belong to retained tables.
alter table public.community_posts add column status text, add column last_activity_at timestamptz;
alter table public.community_comments add column status text;

create trigger trg_essay_results_updated_at before update on public.essay_results
  for each row execute function public.update_updated_at_column();
create trigger trg_configuracoes_updated_at before update on public.configuracoes
  for each row execute function public.update_updated_at_column();
create trigger trg_noticias_updated_at before update on public.noticias
  for each row execute function public.update_updated_at_column();

-- The 2026-01 schema conflicts with the replacement tables created by the
-- April catalog and July attempt migrations. Never replace populated tables.
do $$
begin
  if exists (select from public.quiz_attempts)
    or exists (select from public.quiz_answers)
    or exists (select from public.generated_questions)
  then
    raise exception 'Development setup cannot replace existing quiz data';
  end if;
  drop table public.quiz_answers;
  drop table public.quiz_attempts;
  drop table public.generated_questions;
end
$$;

-- The original numeric(5,2) cannot represent an essay average of 1000.
alter table public.quiz_results alter column created_at set not null;
alter table public.user_statistics
  alter column media_nota_redacao type numeric,
  alter column media_competencia1 type numeric,
  alter column media_competencia2 type numeric,
  alter column media_competencia3 type numeric,
  alter column media_competencia4 type numeric,
  alter column media_competencia5 type numeric,
  alter column taxa_acerto type numeric,
  alter column ultima_atualizacao set not null,
  alter column total_redacoes set not null,
  alter column total_simulados set not null,
  alter column total_questoes_respondidas set not null,
  alter column total_acertos set not null,
  alter column total_erros set not null,
  alter column acertos_matematica set not null,
  alter column total_matematica set not null,
  alter column acertos_portugues set not null,
  alter column total_portugues set not null,
  alter column acertos_quimica set not null,
  alter column total_quimica set not null,
  alter column acertos_fisica set not null,
  alter column total_fisica set not null,
  alter column acertos_geografia set not null,
  alter column total_geografia set not null;

-- Before the April RLS reconciliation, retire the permissive legacy policies
-- (including the one referencing the soon-to-be-removed community columns).
-- Keep RLS enabled. The following migrations add the owner and approved-news rules.
do $$
declare
  legacy record;
begin
  for legacy in
    select tablename, policyname from pg_policies
    where schemaname = 'public' and tablename in (
      'analytics_events', 'cached_themes', 'configuracoes', 'essay_results', 'noticias',
      'quiz_results', 'rate_limits', 'user_profiles', 'user_statistics'
    )
  loop
    execute format('drop policy %I on public.%I', legacy.policyname, legacy.tablename);
  end loop;
end
$$;

create policy analytics_events_service on public.analytics_events to service_role using (true) with check (true);
create policy cached_themes_manage on public.cached_themes to service_role using (true) with check (true);
create policy configuracoes_manage on public.configuracoes to service_role using (true) with check (true);
create policy configuracoes_select on public.configuracoes for select to authenticated using (true);
create policy essay_results_service on public.essay_results to service_role using (true) with check (true);
create policy noticias_manage on public.noticias to service_role using (true) with check (true);
create policy quiz_results_service on public.quiz_results to service_role using (true) with check (true);
create policy rate_limits_service on public.rate_limits to service_role using (true) with check (true);
create policy user_profiles_delete on public.user_profiles for delete to service_role using (true);
create policy user_statistics_service on public.user_statistics to service_role using (true) with check (true);

create index idx_analytics_events_user on public.analytics_events (user_id);
create index idx_essay_results_created on public.essay_results (created_at desc);
