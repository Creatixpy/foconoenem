-- Reviewed AI originals share the catalog, immutable version IDs, issuance and
-- grading of exam questions. Only 'ai' remains subject to 30-day cache expiry.
-- An optional visual is a small data grid carried by this exact version.

-- A new migration connection may have pg_trgm installed but not loaded.
-- Register its user-settable GUC before declaring functions with SET below.
do $$ begin perform extensions.similarity('', ''); end $$;

create function private.valid_original_text(t text, visible boolean)
returns boolean language sql immutable strict set search_path = '' as $$
  select t <> '' and t !~ '^[[:space:]]|[[:space:]]$'
    and translate(t, E'\n\r', '') !~ U&'[[:cntrl:]\00ad\200b-\200f\202a-\202e\2060-\206f\feff\fffd]'
    and t !~* '//|www\.|(https?|file|ftp|mailto|blob|javascript|vbscript|data):|\.(png|jpe?g|gif|webp|avif|svg)\M|</?[[:alpha:]!?]|!\[|\]\('
    and (not visible or regexp_replace(t, '[[:space:]]+', ' ', 'g') !~*
      'gabarito|iscorrect|explicação|resposta (certa|correta)|resposta *:|\( *correta *\)|(alternativa|opção) correta *(é|:)|(alternativa|letra|opção) [a-e] é (a )?correta|[✓✔✅]');
$$;
revoke all on function private.valid_original_text(text, boolean) from public, anon, authenticated;

create function private.valid_quiz_visual(v jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  columns_count integer;
  cells jsonb;
  bars boolean;
  positive boolean := false;
begin
  if (jsonb_typeof(v) = 'object'
      and v - 'kind' - 'caption' - 'columns' - 'rows' = '{}'::jsonb
      and v ->> 'kind' in ('table', 'bars')
      and jsonb_typeof(v -> 'caption') = 'string'
      and jsonb_typeof(v -> 'columns') = 'array'
      and jsonb_typeof(v -> 'rows') = 'array') is not true then return false; end if;
  columns_count := jsonb_array_length(v -> 'columns');
  bars := v ->> 'kind' = 'bars';
  if columns_count not between 2 and 4 or (bars and columns_count <> 2)
    or jsonb_array_length(v -> 'rows') not between 2 and 10 then return false; end if;

  for cells in select value from jsonb_array_elements(v -> 'rows') loop
    if jsonb_typeof(cells) <> 'array' then return false; end if;
    if jsonb_array_length(cells) <> columns_count then return false; end if;
    if bars then
      if cells ->> 1 !~ '^(0|[1-9][0-9]{0,6})$' then return false; end if;
      positive := positive or cells ->> 1 <> '0';
    end if;
  end loop;

  return (not bars or positive)
    and (select count(distinct private.normalize_catalog_text(c)) from jsonb_array_elements_text(v -> 'columns') c) = columns_count
    and (select count(distinct private.normalize_catalog_text(r ->> 0)) from jsonb_array_elements(v -> 'rows') r)
        = jsonb_array_length(v -> 'rows')
    and not exists (
      select from (
        select v -> 'caption' as label
        union all select value from jsonb_array_elements(v -> 'columns')
        union all select c.value from jsonb_array_elements(v -> 'rows') r
          cross join lateral jsonb_array_elements(r) c
      ) labels where jsonb_typeof(label) <> 'string'
        or length(label #>> '{}') not between 1 and 60
        or not private.valid_original_text(label #>> '{}', true)
        or (label #>> '{}') ~* '[<>[:cntrl:]]|\m(correta|resposta|answer|correct)\M'
    );
end;
$$;
revoke all on function private.valid_quiz_visual(jsonb) from public, anon, authenticated;

-- Preserve the previous exam and temporary-provider checks verbatim.
alter table public.generated_questions
  drop constraint generated_questions_source_type_check,
  add constraint generated_questions_source_type_check check (source_type in ('ai', 'authentic', 'original')),
  drop constraint generated_questions_provenance;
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
    or (source_type = 'original'
      and source_key = 'AprovIA:' || (provenance ->> 'originalId')
      and provenance - array['provider','author','review','reviewed','originalId','skill','answer','digest','visual'] = '{}'::jsonb
      and provenance ->> 'provider' = 'aprovia'
      and provenance ->> 'author' = 'openai-codex'
      and provenance ->> 'review' = 'ai'
      and provenance -> 'reviewed' = 'true'::jsonb
      and provenance ->> 'originalId' ~ '^[MPQFG][0-9]{3,8}$'
      and left(provenance ->> 'originalId', 1) = left(discipline, 1)
      and provenance ->> 'skill' ~ '^(MT|LC|CN|CH)-H([1-9]|[12][0-9]|30)$'
      and left(provenance ->> 'skill', 2) = case discipline
        when 'Matemática' then 'MT' when 'Português' then 'LC' when 'Geografia' then 'CH' else 'CN' end
      and jsonb_typeof(provenance -> 'digest') = 'string'
      and provenance ->> 'digest' ~ '^[0-9a-f]{64}$'
      and provenance ->> 'answer' in ('A','B','C','D','E')
      and alternatives @> jsonb_build_array(jsonb_build_object('id', provenance ->> 'answer', 'isCorrect', true))
      and jsonb_array_length(alternatives) = 5
      and length(btrim(topic)) between 1 and 200
      and difficulty in ('fácil','média','difícil')
      and (not (provenance ? 'visual') or private.valid_quiz_visual(provenance -> 'visual'))
    )
  ) is true
);

create unique index quiz_original_active on public.generated_questions (source_key)
  where source_type = 'original' and verification_status = 'approved';
create index quiz_original_sample on public.generated_questions (discipline, id)
  where source_type = 'original' and verification_status = 'approved';

create function public.import_quiz_originals(p_items jsonb)
returns table(inserted integer, duplicates integer)
language plpgsql security definer set search_path = ''
set pg_trgm.similarity_threshold = '0.80' as $$
declare
  item jsonb;
  evidence jsonb;
  identity_key text;
  version_number integer;
  hash text;
  prior public.generated_questions;
  saved public.generated_questions;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 10
     or octet_length(p_items::text) > 1000000 then
    raise exception 'invalid_original_batch' using errcode = '22023';
  end if;
  inserted := 0;
  duplicates := 0;
  perform pg_advisory_xact_lock(hashtextextended('quiz_catalog_import', 0));
  for item in select value from jsonb_array_elements(p_items) loop
    if (jsonb_typeof(item) = 'object'
        and item - array['discipline','text','alternatives','explanation','topic','difficulty','revision','provenance'] = '{}'::jsonb
        and jsonb_typeof(item -> 'revision') = 'number' and item ->> 'revision' ~ '^[1-9][0-9]{0,9}$'
        and jsonb_typeof(item -> 'discipline') = 'string'
        and jsonb_typeof(item -> 'text') = 'string'
        and jsonb_typeof(item -> 'alternatives') = 'array'
        and jsonb_typeof(item -> 'explanation') = 'string'
        and jsonb_typeof(item -> 'topic') = 'string'
        and jsonb_typeof(item -> 'difficulty') = 'string'
        and jsonb_typeof(item -> 'provenance') = 'object') is not true then
      raise exception 'invalid_original_payload' using errcode = '22023';
    end if;
    evidence := item -> 'provenance';
    identity_key := 'AprovIA:' || (evidence ->> 'originalId');
    version_number := (item ->> 'revision')::integer;
    hash := encode(extensions.digest(item::text, 'sha256'), 'hex');

    select * into prior from public.generated_questions where source_key = identity_key
      order by revision desc limit 1 for update;
    if prior.revision = version_number then
      if prior.fingerprint <> hash or prior.verification_status <> 'approved' then
        raise exception 'conflicting_original_revision' using errcode = '22023';
      end if;
      duplicates := duplicates + 1;
      continue;
    end if;
    if version_number <> coalesce(prior.revision, 0) + 1 or exists (
      select from public.generated_questions q
      where q.source_key is distinct from identity_key
        and q.content operator(extensions.%) (item ->> 'text')
    ) then
      raise exception 'conflicting_quiz_original' using errcode = '22023';
    end if;

    update public.generated_questions set verification_status = 'retired'
      where id = prior.id and verification_status = 'approved';
    insert into public.generated_questions (
      discipline, content, alternatives, explanation, topic, difficulty,
      source_type, provenance, source_key, revision, fingerprint
    ) values (
      item ->> 'discipline', item ->> 'text', item -> 'alternatives', item ->> 'explanation',
      item ->> 'topic', item ->> 'difficulty', 'original', evidence, identity_key, version_number, hash
    ) returning * into saved;
    if not private.valid_quiz_item(saved)
       or not private.valid_original_text(saved.content, true)
       or not private.valid_original_text(saved.topic, false)
       or not private.valid_original_text(saved.explanation, false)
       or exists (select from jsonb_array_elements(saved.alternatives) a
                  where not private.valid_original_text(a ->> 'text', true)) then
      raise exception 'invalid_quiz_original' using errcode = '22023';
    end if;
    inserted := inserted + 1;
  end loop;
  return next;
end;
$$;
revoke all on function public.import_quiz_originals(jsonb) from public, anon, authenticated;
grant execute on function public.import_quiz_originals(jsonb) to service_role;

-- The two existing writers already take the catalog lock. Block a near-copy
-- in either direction without ever reclassifying an original as an exam.
create function private.guard_quiz_original()
returns trigger language plpgsql set search_path = ''
set pg_trgm.similarity_threshold = '0.80' as $$
begin
  if exists (
    select from public.generated_questions q
    where q.source_type = 'original' and q.content operator(extensions.%) new.content
  ) then
    raise exception 'possible_original_copy' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_quiz_original() from public, anon, authenticated;
create trigger guard_quiz_original before insert on public.generated_questions
  for each row when (new.source_type <> 'original') execute function private.guard_quiz_original();

-- Two indexed ranges around a random pivot avoid sorting the entire exam bank.
-- Topic/difficulty balancing happens over these bounded windows in the service.
create or replace function public.get_quiz_catalog_questions(p_disciplines text[], p_user_id uuid)
returns table (question public.generated_questions, recently_seen boolean)
language sql security definer set search_path = '' as $$
  with recent as materialized (
    select l.question_id, max(a.created_at) as last_seen
    from (select id, created_at from public.quiz_attempts where user_id = p_user_id
          order by created_at desc limit 20) a
    join public.quiz_attempt_questions l on l.attempt_id = a.id group by l.question_id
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
    -- The window covers a full initial subject pool. Prefer the least recent
    -- exposure once the user has seen every available question.
    select q.* from subjects d cross join lateral (
      (select * from public.generated_questions
       where discipline = d.subject and source_type = 'original' and verification_status = 'approved'
         and id >= d.pivot order by id limit 128)
      union all
      (select * from public.generated_questions
       where discipline = d.subject and source_type = 'original' and verification_status = 'approved'
         and id < d.pivot order by id limit 128)
      limit 128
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
                              order by r.last_seen nulls first, random()) as position
    from candidates c left join recent r on r.question_id = c.id
    where private.valid_quiz_item(c::public.generated_questions)
  )
  select question, seen from ranked where position <= 16;
$$;
revoke all on function public.get_quiz_catalog_questions(text[], uuid) from public, anon, authenticated;
grant execute on function public.get_quiz_catalog_questions(text[], uuid) to service_role;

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
      ) || case when source_type = 'original' and provenance ? 'visual'
            then jsonb_build_object('sourceVisual', provenance -> 'visual')
            else '{}'::jsonb end order by position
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
