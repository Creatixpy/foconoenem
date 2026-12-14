-- Existing three-question attempt, retained across the hybrid upgrade.
do $$
declare
  student uuid := (select user_id from public.user_profiles);
  items uuid[] := '{}';
  question public.generated_questions;
begin
  if to_regprocedure('public.issue_quiz_attempt(uuid,uuid,text[],jsonb)') is not null then
    raise exception 'Upgrade fixture ran too late';
  end if;
  for n in 1..3 loop
    question := public.upsert_generated_question(jsonb_build_object(
      'discipline', 'Física', 'text', 'Questão legada de Física número ' || n,
      'explanation', 'A força é proporcional à aceleração.',
      'alternatives', '[
        {"id":"A","text":"1 N","isCorrect":false},{"id":"B","text":"2 N","isCorrect":false},
        {"id":"C","text":"3 N","isCorrect":false},{"id":"D","text":"4 N","isCorrect":false},
        {"id":"E","text":"5 N","isCorrect":true}
      ]'::jsonb
    ));
    items := array_append(items, question.id);
  end loop;
  perform public.create_quiz_attempt(student, gen_random_uuid(), items);
  -- Same stem, different classification and an expired, unused AI row.
  perform public.upsert_generated_question(jsonb_build_object(
    'discipline', 'Química', 'text', question.content, 'explanation', question.explanation,
    'alternatives', question.alternatives
  ));
  update public.generated_questions set created_at = now() - interval '31 days'
    where id = items[1] or discipline = 'Química';
  -- A long existing stem must fit the new similarity index during an upgrade.
  perform public.upsert_generated_question(jsonb_build_object(
    'discipline', 'Português',
    'text', (select string_agg(md5(i::text), '' order by i) from generate_series(1,250) i),
    'explanation', repeat('a',6000), 'alternatives', question.alternatives
  ));
end
$$;
