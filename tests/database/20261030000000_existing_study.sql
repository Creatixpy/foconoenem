-- Only the disposable test project receives this fixture, before five-choice quizzes.
do $$
declare
  student uuid := gen_random_uuid();
  submission uuid := gen_random_uuid();
  competency jsonb := '{"nota":200,"comentario":"Argumentação bem desenvolvida e consistente."}';
  question_id uuid;
  attempt uuid;
begin
  if to_regprocedure('public.get_balanced_questions_by_alternative_count(text[],integer,integer)') is not null then
    raise exception 'Upgrade fixture ran too late';
  end if;
  insert into auth.users (id, email) values (student, 'student@example.test');
  perform public.claim_essay_submission(submission, student, 'essay-fingerprint');
  perform public.complete_essay_submission(submission, student, 'essay-fingerprint', jsonb_build_object(
    'id', gen_random_uuid(), 'nota', 1000,
    'competencia1', competency, 'competencia2', competency, 'competencia3', competency,
    'competencia4', competency, 'competencia5', competency,
    'feedbackGeral', 'Uma redação com argumentação clara e consistente.',
    'redacaoOriginal', repeat('texto ', 100)
  ));

  question_id := (public.upsert_generated_question(jsonb_build_object(
    'discipline', 'Matemática', 'text', 'Qual é o resultado de um mais um?',
    'explanation', 'A soma de duas unidades é igual a dois.',
    'alternatives', '[
      {"id":"A","text":"2","isCorrect":true}, {"id":"B","text":"3","isCorrect":false},
      {"id":"C","text":"4","isCorrect":false}, {"id":"D","text":"5","isCorrect":false}
    ]'::jsonb
  ))).id;
  attempt := (public.create_quiz_attempt(student, gen_random_uuid(), array[question_id])).id;
  perform public.submit_quiz_attempt(attempt, student, jsonb_build_object(question_id::text, 'B'));
  perform public.create_quiz_attempt(student, gen_random_uuid(), array[question_id]);
end
$$;
