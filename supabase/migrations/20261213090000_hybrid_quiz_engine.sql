-- Keep issued rows (including legacy four-choice questions) immutable. A reviewed
-- correction gets a new ID. Only the newest approved revision can be selected.
create extension if not exists pg_trgm with schema extensions;

alter table public.generated_questions
  add column source_type text not null default 'ai' check (source_type in ('ai', 'authentic')),
  add column provenance jsonb not null default '{"provider":"legacy"}',
  add column source_key text,
  add column revision integer not null default 1 check (revision > 0),
  add column verification_status text not null default 'approved'
    check (verification_status in ('approved', 'retired')),
  add column content_key text generated always as (
    encode(extensions.digest(
      jsonb_array_length(alternatives)::text || ':' || private.normalize_catalog_text(content),
      'sha256'
    ), 'hex')
  ) stored;

-- An official identity is independent of the dataset that transcribed it.
alter table public.generated_questions add constraint generated_questions_provenance check (
  jsonb_typeof(provenance) = 'object' and (
    (source_type = 'ai' and source_key is null and provenance ->> 'provider' in ('legacy', 'groq'))
    or (source_type = 'authentic'
      and source_key = concat_ws(':', 'ENEM', provenance ->> 'year', provenance ->> 'edition',
                                 provenance ->> 'booklet', provenance ->> 'number')
      and (provenance ->> 'provider' = 'inep'
        or (provenance ->> 'provider' = 'enem-dev' and (provenance ->> 'year')::integer <= 2023)
        or (provenance ->> 'provider' = 'maritaca' and (provenance ->> 'year')::integer between 2022 and 2024))
      and provenance ->> 'exam' = 'ENEM'
      and jsonb_typeof(provenance -> 'year') = 'number'
      and (provenance ->> 'year')::integer between 2020 and 2099
      and provenance ->> 'edition' = 'impresso'
      and ((provenance ->> 'booklet' ~ '^D1_CD[1-4]$' and (provenance ->> 'number')::integer between 6 and 90)
        or (provenance ->> 'booklet' ~ '^D2_CD[5-8]$' and (provenance ->> 'number')::integer between 91 and 180))
      and case
        when (provenance ->> 'number')::integer <= 45 then discipline = 'Português'
        when (provenance ->> 'number')::integer <= 90 then discipline = 'Geografia'
        when (provenance ->> 'number')::integer <= 135 then discipline in ('Física','Química')
        else discipline = 'Matemática'
      end
      and (not (provenance ? 'itemId') or provenance ->> 'itemId' ~ '^[0-9]+$')
      and ((provenance ->> 'year')::integer >= 2026 or provenance ? 'itemId')
      and provenance ->> 'printDigest' ~ '^[0-9a-f]{64}$'
      and provenance ->> 'digest' ~ '^[0-9a-f]{64}$'
      and provenance ->> 'sourceUrl' = 'https://download.inep.gov.br/enem/provas_e_gabaritos/'
        || (provenance ->> 'year') || '_PV_' || (provenance ->> 'edition') || '_' || (provenance ->> 'booklet') || '.pdf'
      and provenance ->> 'keyUrl' = replace(provenance ->> 'sourceUrl', '_PV_', '_GB_')
      and jsonb_typeof(provenance -> 'rights') = 'string'
      and length(btrim(provenance ->> 'rights')) between 10 and 500
      and jsonb_typeof(provenance -> 'credit') = 'string'
      and length(btrim(provenance ->> 'credit')) between 3 and 300
      and provenance ->> 'credit' !~* 'gabarito|resposta|correta|explicação|[[:cntrl:]]|https?:|<'
      and provenance -> 'reuseAllowed' = 'true'::jsonb
      and provenance -> 'explanationReviewed' = 'true'::jsonb
      and provenance -> 'reviewed' = 'true'::jsonb
      and provenance -> 'snapshotsAllowed' = 'true'::jsonb
      and provenance -> 'textOnly' = 'true'::jsonb
      and jsonb_array_length(alternatives) = 5
    )
  ) is true
);

-- Historical duplicates stay linked to their original attempts. Reordered
-- alternatives, a different provider or a new classification do not create a new stem.
with ranked as (
  select id, row_number() over (partition by content_key order by created_at desc, id) as n
  from public.generated_questions
)
update public.generated_questions q set verification_status = 'retired'
from ranked r where q.id = r.id and r.n > 1;

create unique index quiz_active_content on public.generated_questions (content_key)
  where verification_status = 'approved';
create unique index quiz_source_revision on public.generated_questions (source_key, revision)
  where source_key is not null;
create unique index quiz_active_item on public.generated_questions ((provenance ->> 'year'), (provenance ->> 'itemId'))
  where source_type = 'authentic' and verification_status = 'approved' and provenance ? 'itemId';
create index quiz_official_sample on public.generated_questions (discipline, id)
  where source_type = 'authentic' and verification_status = 'approved';
create index quiz_ai_sample on public.generated_questions (discipline, id) include (created_at)
  where source_type = 'ai' and verification_status = 'approved' and jsonb_array_length(alternatives) = 5;
-- GIN stores trigrams separately even for 8,000-character stems. Keep the
-- lookup independent of choice count and of a pending list of recent writes.
create index quiz_text_similarity on public.generated_questions using gin (content extensions.gin_trgm_ops)
  with (fastupdate = off);

create function private.guard_quiz_version()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.verification_status <> 'approved' or new.verification_status <> 'retired'
     or (to_jsonb(old) - 'verification_status' - 'content_key')
        is distinct from (to_jsonb(new) - 'verification_status' - 'content_key') then
    raise exception 'immutable_question_version' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_quiz_version() from public, anon, authenticated;
create trigger guard_quiz_version before update on public.generated_questions
  for each row execute function private.guard_quiz_version();

-- Validate the issuance contract separately from the legacy four-choice constraint.
create function private.valid_quiz_item(q public.generated_questions)
returns boolean language sql immutable set search_path = '' as $$
  select jsonb_array_length(q.alternatives) = 5
    and coalesce(length(q.topic), 0) <= 200 and coalesce(length(q.difficulty), 0) <= 50
    and (select count(*) = 5 from jsonb_array_elements(q.alternatives) with ordinality a(v, n)
         where v ->> 'id' = substr('ABCDE', n::integer, 1)
           and jsonb_typeof(v -> 'isCorrect') = 'boolean'
           and jsonb_typeof(v -> 'text') = 'string' and length(v ->> 'text') between 1 and 1000
           and v - 'id' - 'text' - 'isCorrect' = '{}'::jsonb);
$$;
revoke all on function private.valid_quiz_item(public.generated_questions) from public, anon, authenticated;

-- The old RPC remains AI-only. Idempotent reuse never promotes an AI row
-- or updates its explanation. A fresh generation must be a new insertion.
create function private.save_quiz_ai(p_question jsonb, fresh boolean)
returns public.generated_questions language plpgsql set search_path = '' as $$
declare
  q public.generated_questions;
  stem text := btrim(p_question ->> 'text');
  choices jsonb := p_question -> 'alternatives';
  subject text := btrim(p_question ->> 'discipline');
  hash text := private.question_fingerprint(subject, stem, choices);
begin
  if p_question ?| array['sourceType', 'provenance', 'source_key', 'media']
     or (fresh and (coalesce(length(p_question ->> 'model'), 0) not between 1 and 120
                  or coalesce(p_question ->> 'provider', '') not in ('primary', 'fallback'))) then
    raise exception 'invalid_ai_provenance' using errcode = '22023';
  end if;
  if not fresh then
    select * into q from public.generated_questions where fingerprint = hash and source_type = 'ai';
    if found then return q; end if;
  end if;
  -- An offline import must not slip between the copy check and insertion.
  perform pg_advisory_xact_lock_shared(hashtextextended('quiz_catalog_import', 0));
  if exists (
    select from public.generated_questions
    where source_type = 'authentic' and content operator(extensions.%) stem
  ) then
    raise exception 'possible_exam_copy' using errcode = '22023';
  end if;

  insert into public.generated_questions
    (discipline, content, alternatives, explanation, topic, difficulty, fingerprint, provenance)
  values (subject, stem, choices, btrim(p_question ->> 'explanation'),
          nullif(btrim(p_question ->> 'topic'), ''), nullif(btrim(p_question ->> 'difficulty'), ''), hash,
          case when fresh then jsonb_build_object('provider', 'groq', 'model', p_question ->> 'model',
                                                  'route', p_question ->> 'provider')
               else '{"provider":"legacy"}'::jsonb end)
  on conflict do nothing returning * into q;
  if not found then
    if not fresh then
      select * into q from public.generated_questions where fingerprint = hash and source_type = 'ai';
      if found then return q; end if;
    end if;
    raise exception 'duplicate_generated_question' using errcode = '22023';
  end if;
  if not private.valid_quiz_item(q) then
    raise exception 'invalid_generated_question' using errcode = '22023';
  end if;
  return q;
end;
$$;
revoke all on function private.save_quiz_ai(jsonb, boolean) from public, anon, authenticated;

create or replace function public.upsert_generated_question(p_question jsonb)
returns public.generated_questions language sql security definer
set search_path = '' set pg_trgm.similarity_threshold = '0.80' as $$
  select private.save_quiz_ai(p_question, false);
$$;

-- Reviews live outside the repository. A resubmission must match the same
-- version exactly, including the key, credit and editorial explanation.
create function public.import_quiz_questions(p_items jsonb)
returns table(inserted integer, duplicates integer)
language plpgsql security definer set search_path = ''
set pg_trgm.similarity_threshold = '0.80' as $$
declare
  item jsonb;
  evidence jsonb;
  identity_key text;
  version_number integer;
  prior public.generated_questions;
  saved public.generated_questions;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 20
     or octet_length(p_items::text) > 1000000 then
    raise exception 'invalid_import_batch' using errcode = '22023';
  end if;
  inserted := 0;
  duplicates := 0;
  -- Serialize the small offline review batches, never the normal read path.
  perform pg_advisory_xact_lock(hashtextextended('quiz_catalog_import', 0));
  for item in select value from jsonb_array_elements(p_items) loop
    evidence := item -> 'provenance';
    identity_key := concat_ws(':', 'ENEM', evidence ->> 'year', evidence ->> 'edition',
                              evidence ->> 'booklet', evidence ->> 'number');
    version_number := (item ->> 'revision')::integer;
    if (evidence ->> 'answer') is distinct from (
      select a ->> 'id' from jsonb_array_elements(item -> 'alternatives') a where a -> 'isCorrect' = 'true'
    ) or coalesce(evidence ->> 'answer', '') not in ('A','B','C','D','E')
      or evidence ->> 'explanationAnswer' is distinct from evidence ->> 'answer'
      or item ? 'media' or evidence ? 'media' then
      raise exception 'unverified_quiz_answer' using errcode = '22023';
    end if;

    select * into prior from public.generated_questions
    where source_key = identity_key order by revision desc limit 1 for update;
    if prior.revision = version_number then
      -- Independent datasets may submit the very same booklet item.
      if prior.provenance ->> 'provider' is distinct from evidence ->> 'provider'
        and prior.content = item ->> 'text' and prior.alternatives = item -> 'alternatives'
        and prior.discipline = item ->> 'discipline' then
        duplicates := duplicates + 1;
        continue;
      end if;
      if prior.provenance is distinct from evidence
         or prior.content is distinct from item ->> 'text'
         or prior.alternatives is distinct from item -> 'alternatives'
         or prior.explanation is distinct from item ->> 'explanation'
         or prior.discipline is distinct from item ->> 'discipline'
         or prior.topic is distinct from item ->> 'topic'
         or prior.difficulty is distinct from item ->> 'difficulty' then
        raise exception 'conflicting_quiz_revision' using errcode = '22023';
      end if;
      duplicates := duplicates + 1;
      continue;
    end if;
    if version_number is distinct from coalesce(prior.revision, 0) + 1 then
      raise exception 'invalid_quiz_revision' using errcode = '22023';
    end if;

    if exists (
      select from public.generated_questions q
      where q.verification_status = 'approved' and q.source_type = 'authentic' and q.id is distinct from prior.id
        and (q.content operator(extensions.%) (item ->> 'text')
          or (q.provenance ? 'itemId'
              and q.provenance ->> 'year' = evidence ->> 'year'
              and q.provenance ->> 'itemId' = evidence ->> 'itemId'))
    ) then
      if prior.id is not null then
        raise exception 'conflicting_quiz_item' using errcode = '22023';
      end if;
      duplicates := duplicates + 1;
      continue;
    end if;
    -- A newly verified exam takes precedence over a matching cached exercise.
    -- Preserve the previous AI attribution and key on already-issued attempts.
    update public.generated_questions set verification_status = 'retired'
    where source_type = 'ai' and verification_status = 'approved'
      and alternatives -> 4 is not null and content operator(extensions.%) (item ->> 'text');
    update public.generated_questions set verification_status = 'retired'
    where id = prior.id and verification_status = 'approved';
    insert into public.generated_questions (
      discipline, content, alternatives, explanation, topic, difficulty,
      source_type, provenance, source_key, revision, fingerprint
    ) values (
      item ->> 'discipline', item ->> 'text', item -> 'alternatives', item ->> 'explanation',
      item ->> 'topic', item ->> 'difficulty', 'authentic', evidence, identity_key,
      version_number, encode(extensions.digest(item::text, 'sha256'), 'hex')
    ) returning * into saved;
    if not private.valid_quiz_item(saved) then
      raise exception 'invalid_quiz_item' using errcode = '22023';
    end if;
    inserted := inserted + 1;
  end loop;
  return next;
end;
$$;
revoke all on function public.import_quiz_questions(jsonb) from public, anon, authenticated;
grant execute on function public.import_quiz_questions(jsonb) to service_role;

-- Old clients must never receive an exam item as a generated question.
create or replace function public.get_balanced_questions_by_alternative_count(
  p_disciplines text[], p_alternative_count integer, p_limit_per_discipline integer default 20
)
returns setof public.generated_questions language sql security definer set search_path = '' as $$
  select q.*
  from (select distinct unnest(p_disciplines[1:5]) as subject) d
  cross join lateral (
    select * from public.generated_questions
    where discipline = d.subject and source_type = 'ai' and verification_status = 'approved'
      and p_alternative_count in (4, 5) and jsonb_array_length(alternatives) = p_alternative_count
      and created_at >= now() - interval '30 days'
    order by created_at desc, id limit greatest(1, least(p_limit_per_discipline, 100))
  ) q;
$$;

-- Two indexed ranges around a random pivot avoid sorting the entire exam bank.
-- Topic/difficulty balancing happens over these bounded windows in the service.
create function public.get_quiz_catalog_questions(p_disciplines text[], p_user_id uuid)
returns table (question public.generated_questions, recently_seen boolean)
language sql security definer set search_path = '' as $$
  with recent as materialized (
    select distinct l.question_id
    from (select id from public.quiz_attempts where user_id = p_user_id
          order by created_at desc limit 20) a
    join public.quiz_attempt_questions l on l.attempt_id = a.id
  ), subjects as materialized (
    select d.subject, gen_random_uuid() as pivot
    from (select distinct unnest(p_disciplines[1:5]) as subject) d
  ), candidates as (
    select q.* from subjects d cross join lateral (
      (select * from public.generated_questions
       where discipline = d.subject and source_type = 'authentic' and verification_status = 'approved'
         and id >= d.pivot order by id limit 40)
      union all
      (select * from public.generated_questions
       where discipline = d.subject and source_type = 'authentic' and verification_status = 'approved'
         and id < d.pivot order by id limit 40)
      limit 40
    ) q
    union all
    select q.* from subjects d cross join lateral (
      (select * from public.generated_questions
       where discipline = d.subject and source_type = 'ai' and verification_status = 'approved'
         and jsonb_array_length(alternatives) = 5 and created_at >= now() - interval '30 days'
         and id >= d.pivot order by id limit 40)
      union all
      (select * from public.generated_questions
       where discipline = d.subject and source_type = 'ai' and verification_status = 'approved'
         and jsonb_array_length(alternatives) = 5 and created_at >= now() - interval '30 days'
         and id < d.pivot order by id limit 40)
      limit 40
    ) q
  ), ranked as (
    select c::public.generated_questions as question, r.question_id is not null as seen,
           row_number() over (partition by c.discipline, c.source_type
                              order by r.question_id is not null, random()) as position
    from candidates c left join recent r on r.question_id = c.id
    where private.valid_quiz_item(c::public.generated_questions)
  )
  select question, seen from ranked where position <= 16;
$$;
revoke all on function public.get_quiz_catalog_questions(text[], uuid) from public, anon, authenticated;
grant execute on function public.get_quiz_catalog_questions(text[], uuid) to service_role;

-- Replays bind to the requested discipline set, never to a random second draw.
create or replace function public.create_quiz_attempt(
  p_user_id uuid, p_request_id uuid, p_question_ids uuid[], p_ttl_minutes integer default 1440
)
returns public.quiz_attempts language plpgsql security definer set search_path = '' as $$
declare
  attempt public.quiz_attempts;
  subjects text[];
  total integer := coalesce(cardinality(p_question_ids), 0);
begin
  if p_user_id is null or p_request_id is null or total not between 1 and 50
     or p_ttl_minutes is null or p_ttl_minutes not between 5 and 1440 then
    raise exception 'invalid_quiz_parameters' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_request_id::text, 0));
  select * into attempt from public.quiz_attempts
  where user_id = p_user_id and request_id = p_request_id for update;

  -- Hold the selected versions through attachment so retirement/cleanup cannot
  -- race eligibility checks. Duplicate IDs and missing rows both reduce the count.
  perform id from public.generated_questions where id = any(p_question_ids) order by id for share;
  if (select count(*) from public.generated_questions where id = any(p_question_ids)) <> total then
    raise exception 'invalid_quiz_questions' using errcode = '22023';
  end if;
  select array_agg(distinct discipline order by discipline) into subjects
  from public.generated_questions where id = any(p_question_ids);

  if attempt.id is not null then
    if not (attempt.disciplines @> subjects and attempt.disciplines <@ subjects) then
      raise exception 'quiz_request_conflict' using errcode = 'P0005';
    end if;
    return attempt;
  end if;

  if total <> 10 * cardinality(subjects) or exists (
    select from public.generated_questions q where q.id = any(p_question_ids)
    group by q.discipline
    having count(*) <> 10 or bool_or(q.verification_status <> 'approved'
      or not private.valid_quiz_item(q)
      or (q.source_type = 'ai' and q.created_at < now() - interval '30 days'))
  ) then
    raise exception 'invalid_quiz_composition' using errcode = '22023';
  end if;
  insert into public.quiz_attempts (user_id, request_id, disciplines, expires_at)
  values (p_user_id, p_request_id, subjects, now() + make_interval(mins => p_ttl_minutes))
  returning * into attempt;
  insert into public.quiz_attempt_questions (attempt_id, question_id, position)
  select attempt.id, question_id, (ordinality - 1)::smallint
  from unnest(p_question_ids) with ordinality selected(question_id, ordinality);
  return attempt;
end;
$$;

-- Existing IDs and fresh AI payloads are finalized together. On a concurrent
-- replay, ignore all losing proposals before inserting any generated content.
create function public.issue_quiz_attempt(
  p_user_id uuid, p_request_id uuid, p_disciplines text[], p_items jsonb
)
returns public.quiz_attempts language plpgsql security definer
set search_path = '' set pg_trgm.similarity_threshold = '0.80' as $$
declare
  attempt public.quiz_attempts;
  item jsonb;
  ids uuid[] := '{}';
begin
  if p_user_id is null or p_request_id is null or coalesce(cardinality(p_disciplines), 0) not between 1 and 5
     or array_position(p_disciplines, null) is not null then
    raise exception 'invalid_quiz_request' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_request_id::text, 0));
  select * into attempt from public.quiz_attempts
  where user_id = p_user_id and request_id = p_request_id for update;
  if attempt.id is null then
    if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 10 and 50
       or octet_length(p_items::text) > 4000000 then
      raise exception 'invalid_quiz_payload' using errcode = '22023';
    end if;
    for item in select value from jsonb_array_elements(p_items) loop
      if jsonb_typeof(item) = 'string' then
        ids := array_append(ids, (item #>> '{}')::uuid);
      else
        ids := array_append(ids, (private.save_quiz_ai(item, true)).id);
      end if;
    end loop;
    attempt := public.create_quiz_attempt(p_user_id, p_request_id, ids);
  end if;
  if not (attempt.disciplines @> p_disciplines and attempt.disciplines <@ p_disciplines) then
    raise exception 'quiz_request_conflict' using errcode = 'P0005';
  end if;
  return attempt;
end;
$$;
revoke all on function public.issue_quiz_attempt(uuid, uuid, text[], jsonb) from public, anon, authenticated;
grant execute on function public.issue_quiz_attempt(uuid, uuid, text[], jsonb) to service_role;
-- All writes go through the owner functions, except account deletion. Attempt
-- links cascade when the account's attempts are deleted.
revoke all on public.generated_questions, public.quiz_attempts, public.quiz_attempt_questions,
  public.quiz_results from service_role;
grant select on public.generated_questions, public.quiz_attempts, public.quiz_attempt_questions,
  public.quiz_results to service_role;
grant delete on public.quiz_attempts, public.quiz_results to service_role;

-- Keep the original lock, answer validation, scoring and result/statistics write.
-- Copy only public attribution into results, never private rights or review data.
create or replace function public.submit_quiz_attempt(
  p_attempt_id uuid,
  p_user_id uuid,
  p_selected_answers jsonb
)
returns public.quiz_results
language plpgsql
security definer
set search_path = ''
as $$
declare
  attempt_row public.quiz_attempts;
  result_row public.quiz_results;
  questions_snapshot jsonb;
  answers_snapshot jsonb;
  total_count integer;
  correct_count integer;
  unanswered_count integer;
  wrong_count integer;
  calculated_score integer;
begin
  if jsonb_typeof(p_selected_answers) is distinct from 'object' then
    raise exception 'invalid_answer_map' using errcode = 'P0004';
  end if;

  select * into attempt_row
  from public.quiz_attempts
  where id = p_attempt_id and user_id = p_user_id
  for update;

  if not found then
    raise exception 'quiz_attempt_not_found' using errcode = 'P0002';
  end if;

  if attempt_row.consumed_at is not null and attempt_row.quiz_result_id is not null then
    select * into result_row
    from public.quiz_results
    where id = attempt_row.quiz_result_id and user_id = p_user_id;
    if found then return result_row; end if;
  end if;

  if attempt_row.expires_at <= now() then
    raise exception 'quiz_attempt_expired' using errcode = 'P0003';
  end if;

  if exists (
    select 1
    from jsonb_object_keys(p_selected_answers) submitted(question_id)
    where not exists (
      select 1
      from public.quiz_attempt_questions attempt_question
      where attempt_question.attempt_id = p_attempt_id
        and attempt_question.question_id::text = submitted.question_id
    )
  ) then
    raise exception 'answer_for_unknown_question' using errcode = 'P0004';
  end if;

  if exists (
    select 1
    from public.quiz_attempt_questions attempt_question
    join public.generated_questions question on question.id = attempt_question.question_id
    cross join lateral (
      select nullif(btrim(p_selected_answers ->> question.id::text), '') selected_id
    ) submitted
    where attempt_question.attempt_id = p_attempt_id
      and submitted.selected_id is not null
      and not exists (
        select 1
        from jsonb_array_elements(question.alternatives) alternative
        where alternative ->> 'id' = submitted.selected_id
      )
  ) then
    raise exception 'invalid_selected_answer' using errcode = 'P0004';
  end if;

  with evaluated as (
    select
      attempt_question.position,
      question.id,
      question.discipline,
      question.content,
      question.explanation,
      question.alternatives,
      question.source_type,
      question.provenance,
      nullif(btrim(p_selected_answers ->> question.id::text), '') selected_id,
      coalesce((
        select (alternative ->> 'isCorrect')::boolean
        from jsonb_array_elements(question.alternatives) alternative
        where alternative ->> 'id' = nullif(btrim(p_selected_answers ->> question.id::text), '')
        limit 1
      ), false) is_correct
    from public.quiz_attempt_questions attempt_question
    join public.generated_questions question on question.id = attempt_question.question_id
    where attempt_question.attempt_id = p_attempt_id
  )
  select
    jsonb_agg(
      jsonb_build_object(
        'id', id,
        'discipline', discipline,
        'text', content,
        'explanation', explanation,
        'alternatives', alternatives,
        'sourceType', source_type,
        'sourceYear', provenance -> 'year',
        'sourceCredit', provenance -> 'credit'
      ) order by position
    ),
    jsonb_agg(
      jsonb_build_object(
        'question_id', id,
        'selected_alternative_id', selected_id,
        'is_correct', is_correct
      ) order by position
    ),
    count(*)::integer,
    count(*) filter (where selected_id is not null and is_correct)::integer,
    count(*) filter (where selected_id is null)::integer
  into questions_snapshot, answers_snapshot, total_count, correct_count, unanswered_count
  from evaluated;

  if total_count < 1 then
    raise exception 'quiz_attempt_has_no_questions' using errcode = 'P0004';
  end if;

  wrong_count := total_count - correct_count - unanswered_count;
  calculated_score := round((correct_count::numeric / total_count::numeric) * 100)::integer;

  insert into public.quiz_results (
    user_id,
    total_questions,
    correct_answers,
    wrong_answers,
    unanswered_questions,
    score,
    disciplines,
    questions_data,
    answers_data
  )
  values (
    p_user_id,
    total_count,
    correct_count,
    wrong_count,
    unanswered_count,
    calculated_score,
    attempt_row.disciplines,
    questions_snapshot,
    answers_snapshot
  )
  returning * into result_row;

  update public.quiz_attempts
  set consumed_at = now(), quiz_result_id = result_row.id
  where id = p_attempt_id;

  return result_row;
end;
$$;

-- Leave permanent exam versions out of temporary cache retention.
create or replace function public.run_maintenance_task(p_task text)
returns table(ran boolean, deleted integer, ran_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  config_key text := 'maintenance:' || p_task || ':last_run_at';
  previous_value text;
  previous_run timestamptz;
  minimum_interval interval;
  deleted_rows integer := 0;
  current_run timestamptz := now();
begin
  minimum_interval := case p_task
    when 'rate_limits' then interval '15 minutes'
    when 'analytics_events' then interval '6 hours'
    when 'cached_themes' then interval '12 hours'
    when 'quiz_attempts' then interval '12 hours'
    when 'generated_questions' then interval '12 hours'
    when 'essay_submissions' then interval '12 hours'
    else null
  end;

  if minimum_interval is null then
    raise exception 'unknown_maintenance_task' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(config_key, 0));

  select valor
  into previous_value
  from public.configuracoes
  where chave = config_key;

  if previous_value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ]' then
    begin
      previous_run := previous_value::timestamptz;
    exception when data_exception then
      -- A malformed stored timestamp must not block maintenance permanently.
      previous_run := null;
    end;
  end if;

  if previous_run is not null and current_run - previous_run < minimum_interval then
    return query select false, 0, previous_run;
    return;
  end if;

  if p_task = 'rate_limits' then
    delete from public.rate_limits where window_start < current_run - interval '1 hour';
  elsif p_task = 'analytics_events' then
    delete from public.analytics_events where created_at < current_run - interval '90 days';
  elsif p_task = 'cached_themes' then
    delete from public.cached_themes where created_at < current_run - interval '7 days';
  elsif p_task = 'quiz_attempts' then
    delete from public.quiz_attempts
    where (consumed_at is null and expires_at < current_run - interval '1 day')
       or (consumed_at is not null and consumed_at < current_run - interval '7 days');
  elsif p_task = 'generated_questions' then
    delete from public.generated_questions question
    where question.source_type = 'ai'
      and question.created_at < current_run - interval '30 days'
      and not exists (
        select 1 from public.quiz_attempt_questions attempt_question
        where attempt_question.question_id = question.id
      );
  else
    delete from public.essay_submissions
    where updated_at < current_run - interval '7 days';
  end if;

  get diagnostics deleted_rows = row_count;

  insert into public.configuracoes (chave, valor)
  values (config_key, to_char(current_run at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
  on conflict (chave) do update set valor = excluded.valor;

  return query select true, deleted_rows, current_run;
end;
$$;

revoke all on function public.run_maintenance_task(text) from public, anon, authenticated;
grant execute on function public.run_maintenance_task(text) to service_role;
