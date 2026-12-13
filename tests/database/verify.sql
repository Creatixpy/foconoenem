-- Only run against the disposable test project created by test:database.
do $$
declare
  student uuid;
  legacy public.generated_questions;
  issued public.quiz_attempts;
  result public.quiz_results;
  replay public.quiz_results;
  essay public.essay_submissions;
  five public.generated_questions;
begin
  if exists (
    select from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
    and (not c.relrowsecurity or has_table_privilege('anon', c.oid, 'select,insert,update,delete')
      or has_table_privilege('authenticated', c.oid, 'select,insert,update,delete'))
  ) or exists (
    select from pg_proc p where p.pronamespace = 'public'::regnamespace
    and (has_function_privilege('anon', p.oid, 'execute')
      or has_function_privilege('authenticated', p.oid, 'execute'))
  ) then
    raise exception 'RLS or client privileges are unsafe';
  end if;

  set local role service_role;
  select user_id into strict student from public.user_profiles;
  select * into strict essay from public.essay_submissions where user_id = student;
  if (public.claim_essay_submission(essay.submission_id, student, essay.input_fingerprint) ->> 'resultId')::uuid
       is distinct from essay.result_id
     or public.claim_essay_submission(essay.submission_id, gen_random_uuid(), essay.input_fingerprint) ->> 'state' <> 'conflict'
     or not exists (select from public.essay_results where id = essay.result_id and nota = 1000)
     or not exists (select from public.user_statistics where user_id = student and media_nota_redacao = 1000)
  then raise exception 'Essay ownership, replay or statistics changed'; end if;

  select * into strict legacy from public.get_balanced_questions(array['Matemática']);
  select * into strict issued from public.quiz_attempts where consumed_at is null;
  select * into strict result from public.quiz_results;
  if result.score <> 0 or result.answers_data #>> '{0,selected_alternative_id}' <> 'B'
     or jsonb_array_length(result.questions_data #> '{0,alternatives}') <> 4
     or (public.create_quiz_attempt(student, issued.request_id, array[legacy.id])).id <> issued.id
  then raise exception 'Existing result or attempt changed'; end if;

  begin
    perform public.submit_quiz_attempt(issued.id, gen_random_uuid(), '{}'::jsonb);
    raise exception 'Accepted a different owner';
  exception when sqlstate 'P0002' then null;
  end;
  result := public.submit_quiz_attempt(issued.id, student, jsonb_build_object(legacy.id::text, 'A'));
  replay := public.submit_quiz_attempt(issued.id, student, jsonb_build_object(legacy.id::text, 'B'));
  if result.score <> 100 or result is distinct from replay or (select count(*) from public.quiz_results) <> 2
  then raise exception 'Grading or replay changed'; end if;

  five := public.upsert_generated_question(jsonb_build_object(
    'discipline', legacy.discipline, 'text', legacy.content, 'explanation', legacy.explanation,
    'alternatives', legacy.alternatives || '[{"id":"E","text":"6","isCorrect":false}]'::jsonb
  ));
  if (select array_agg(id) from public.get_balanced_questions_by_alternative_count(array['Matemática'], 5))
      is distinct from array[five.id] or five.id = legacy.id
  then raise exception 'Wrong catalog for new quizzes'; end if;

  if not (select allowed from public.consume_rate_limit(student::text, '/test', 1, 1))
  then raise exception 'First request denied'; end if;
  if (select allowed from public.consume_rate_limit(student::text, '/test', 1, 1))
  then raise exception 'Quota not enforced'; end if;

  -- The account route must release references before deleting graded work.
  delete from public.essay_submissions where user_id = student;
  delete from public.quiz_attempts where user_id = student;
  delete from public.essay_results where user_id = student;
  delete from public.quiz_results where user_id = student;
  if exists (select from public.essay_results where user_id = student)
     or exists (select from public.quiz_results where user_id = student)
     or exists (select from public.quiz_attempt_questions)
  then raise exception 'Account cleanup left student work behind'; end if;
end
$$;
