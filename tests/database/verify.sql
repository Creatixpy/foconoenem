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
  hybrid_attempt public.quiz_attempts;
  hybrid_result public.quiz_results;
  hybrid_ids uuid[];
  hybrid_answers jsonb := '{}'::jsonb;
  row_record record;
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
  if exists (
    select from pg_class c where c.relnamespace = 'public'::regnamespace
      and c.relname in ('generated_questions', 'quiz_attempts', 'quiz_attempt_questions', 'quiz_results')
      and (has_table_privilege('service_role', c.oid, 'insert,update,truncate,trigger')
        or (c.relname in ('generated_questions', 'quiz_attempt_questions')
            and has_table_privilege('service_role', c.oid, 'delete')))
  ) then
    raise exception 'Service role may bypass canonical quiz writes';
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
  select * into strict issued
  from public.quiz_attempts
  where consumed_at is null and disciplines = array['Matemática'];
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
  if not exists (select 1 from public.get_balanced_questions_by_alternative_count(array['Matemática'], 5) where id = five.id)
      or five.id = legacy.id
  then raise exception 'Wrong catalog for new quizzes'; end if;

  if not (select allowed from public.consume_rate_limit(student::text, '/test', 1, 1))
  then raise exception 'First request denied'; end if;
  if (select allowed from public.consume_rate_limit(student::text, '/test', 1, 1))
  then raise exception 'Quota not enforced'; end if;

  select attempt.* into strict hybrid_attempt
  from public.quiz_attempts attempt
  where cardinality(attempt.disciplines) = 5
    and attempt.user_id = student
  order by attempt.created_at desc
  limit 1;
  select array_agg(attempt_question.question_id order by attempt_question.position)
  into strict hybrid_ids
  from public.quiz_attempt_questions attempt_question
  where attempt_question.attempt_id = hybrid_attempt.id;
  if cardinality(hybrid_ids) <> 50
     or (select count(*) from public.quiz_attempt_questions where attempt_id = hybrid_attempt.id) <> 50
     or exists (
       select 1 from (
         select question.discipline, count(*) as count
         from public.quiz_attempt_questions link
         join public.generated_questions question on question.id = link.question_id
         where link.attempt_id = hybrid_attempt.id
         group by question.discipline
       ) composition where composition.count <> 10
     )
  then raise exception 'Hybrid attempt composition is not 50 with ten per discipline'; end if;

  for row_record in select question_id from unnest(hybrid_ids) question_id loop
    hybrid_answers := hybrid_answers || jsonb_build_object(row_record.question_id::text, 'A');
  end loop;
  hybrid_result := public.submit_quiz_attempt(hybrid_attempt.id, student, hybrid_answers);
  if hybrid_result.total_questions <> 50 or hybrid_result.correct_answers <> 50
     or jsonb_array_length(hybrid_result.questions_data) <> 50
     or jsonb_array_length(hybrid_result.answers_data) <> 50
     or (public.submit_quiz_attempt(hybrid_attempt.id, student, hybrid_answers)).id <> hybrid_result.id
  then raise exception 'Hybrid grading or replay changed'; end if;

  if (select count(*) from public.generated_questions where id = any(hybrid_ids) and source_type = 'authentic') <> 35
     or (select count(*) from public.generated_questions where id = any(hybrid_ids) and source_type = 'ai') <> 15
  then raise exception 'Hybrid provenance composition changed'; end if;

  if hybrid_result.questions_data #>> '{0,sourceType}' <> 'authentic'
    or hybrid_result.questions_data #>> '{0,sourceYear}' <> '2026'
    or hybrid_result.questions_data #>> '{0,explanation}' <> 'A primeira opção atende às condições propostas.'
    or hybrid_result.questions_data #>> '{7,sourceType}' <> 'ai'
    or hybrid_result.questions_data::text like '%snapshotsAllowed%'
    or not exists (select from public.user_statistics where user_id = student
                   and total_simulados = 3 and total_questoes_respondidas = 52
                   and total_acertos = 51 and total_fisica = 10 and total_matematica = 12)
  then raise exception 'Incorrect attribution, revision or statistics'; end if;

  update public.configuracoes set valor = (now() - interval '13 hours')::text
  where chave = 'maintenance:generated_questions:last_run_at';
  if not (select ran and deleted = 1 from public.run_maintenance_task('generated_questions'))
    or (select ran from public.run_maintenance_task('generated_questions'))
  then raise exception 'Cleanup or throttle changed'; end if;
  if not exists (select from public.get_quiz_catalog_questions(array['Matemática'], student)
                 where (question).fingerprint = 'permanent-fixture')
    or exists (select from public.generated_questions where source_type = 'ai'
               and created_at < now() - interval '30 days' and discipline = 'Química')
  then raise exception 'Invalid cache retention'; end if;
  select * into strict issued from public.quiz_attempts where disciplines = array['Física'];
  select jsonb_object_agg(question_id, 'E') into hybrid_answers
    from public.quiz_attempt_questions where attempt_id = issued.id;
  result := public.submit_quiz_attempt(issued.id, student, hybrid_answers);
  if result.total_questions <> 3 or result.correct_answers <> 3 or result.score <> 100
    or jsonb_array_length(result.questions_data #> '{0,alternatives}') <> 5
  then raise exception 'Lost a three-question attempt'; end if;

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
