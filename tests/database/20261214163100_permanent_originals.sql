-- Fictional fixture, rolled back at the end so legacy statistics stay exact.
do $$
declare
  student uuid := (select user_id from public.user_profiles);
  item jsonb;
  changed jsonb;
  invalid jsonb;
  visual jsonb := '{"kind":"bars","caption":"Exemplo","columns":["Grupo","Pontos"],"rows":[["Um","2"],["Dois","4"]]}';
  candidate jsonb;
  row_id uuid;
  ids uuid[] := '{}';
  issued public.quiz_attempts;
  graded public.quiz_results;
  old_id uuid;
  first_item jsonb;
begin
  for i in 1..10 loop
    item := jsonb_build_object(
      'text', 'Identificador fictício ' || repeat(md5('grid' || i), 2) || '. Qual é o menor valor?',
      'discipline', 'Geografia', 'topic', 'Indicadores', 'difficulty', 'fácil', 'revision', 1,
      'alternatives', '[
        {"id":"A","text":"1","isCorrect":false},{"id":"B","text":"2","isCorrect":true},
        {"id":"C","text":"3","isCorrect":false},{"id":"D","text":"4","isCorrect":false},
        {"id":"E","text":"5","isCorrect":false}
      ]'::jsonb,
      'explanation', 'O primeiro grupo tem apenas dois pontos.',
      'provenance', jsonb_build_object(
        'originalId', 'G' || (800 + i), 'provider', 'aprovia', 'author', 'openai-codex',
        'skill', 'CH-H6', 'review', 'ai', 'reviewed', true, 'answer', 'B',
        'digest', repeat(md5('review' || i), 2), 'visual', visual
      )
    );
    if i = 1 then
      insert into public.generated_questions (
        discipline, content, alternatives, topic, difficulty, explanation,
        provenance, source_key, source_type, created_at, fingerprint
      ) values (
        item ->> 'discipline', item ->> 'text', item -> 'alternatives', item ->> 'topic',
        item ->> 'difficulty', item ->> 'explanation', item -> 'provenance', 'AprovIA:G801',
        'original', now() - interval '180 days', encode(extensions.digest(item::text,'sha256'),'hex')
      ) returning id into old_id;
      first_item := item;
    else
      set local role service_role;
      if (select inserted from public.import_quiz_originals(jsonb_build_array(item))) <> 1 then
        raise exception 'Did not persist original';
      end if;
      reset role;
    end if;
    if (select duplicates from public.import_quiz_originals(jsonb_build_array(item))) <> 1
      then raise exception 'Incorrect original replay'; end if;
    select id into strict row_id from public.generated_questions where content = item ->> 'text';
    ids := array_append(ids, row_id);
  end loop;
  set local role service_role;
  perform public.run_maintenance_task('generated_questions');
  if (select count(*) from public.get_quiz_catalog_questions(array['Geografia'],student) c
    where (c.question).id = any(ids)) <> 10
    or exists (select from public.get_balanced_questions_by_alternative_count(array['Geografia'],5)
              where id = any(ids))
  then raise exception 'Permanent original lost or misclassified as temporary'; end if;
  issued := public.issue_quiz_attempt(student, gen_random_uuid(), array['Geografia'], to_jsonb(ids));

  changed := jsonb_set(first_item || '{"revision":2}', '{provenance,visual,rows,1,1}', '"6"');
  foreach invalid in array array[
    first_item || '{"explanation":"Mudança conflitante sem nova versão."}',
    first_item || '{"revision":4}',
    changed || '{"media":"unknown"}',
    changed || '{"text":"Qual é o valor mínimo? Gabarito B."}',
    changed || '{"text":"Qual é o valor? <img src=x>"}',
    changed || '{"topic":"//example.test/file"}',
    changed || '{"explanation":"A comparação está em file:/local."}',
    jsonb_set(changed, '{alternatives,0,text}', '"Resposta correta: B"'),
    jsonb_set(changed, '{alternatives,0,text}', '"<iframe>"'),
    jsonb_set(changed, '{provenance,answer}', '"A"'),
    jsonb_set(changed, '{provenance,reviewed}', 'false'),
    jsonb_set(changed, '{provenance,skill}', '"LC-H6"'),
    jsonb_set(changed, '{provenance,exam}', '"ENEM"'),
    jsonb_set(changed, '{provenance,provider}', '"inep"'),
    jsonb_set(changed, '{provenance,visual,kind}', '"html"'),
    jsonb_set(changed, '{provenance,visual,caption}', '"<iframe>"'),
    jsonb_set(changed, '{provenance,visual,caption}', '"//example.test/"'),
    jsonb_set(changed, '{provenance,visual,caption}', '"Resposta B"'),
    jsonb_set(changed, '{provenance,visual,caption}', '"\u202eTabela"'),
    jsonb_set(changed, '{provenance,visual,caption}', '" Dados"'),
    jsonb_set(changed, '{provenance,visual,columns,0}', '"Dados.svg"'),
    jsonb_set(changed, '{provenance,visual,rows,0,0}', '"Correta"'),
    jsonb_set(changed, '{provenance,visual,rows,1,1}', 'null'),
    jsonb_set(changed, '{provenance,visual,rows,1}', '["Dois"]'),
    jsonb_set(changed, '{provenance,visual,rows,1,1}', '"-5"'),
    jsonb_set(changed, '{provenance,visual,rows,1,0}', '"Um"'),
    jsonb_set(changed, '{provenance,visual,extra}', '"url"')
  ] loop
    begin
      perform public.import_quiz_originals(jsonb_build_array(invalid));
      raise exception 'Invalid original was accepted';
    exception when check_violation or invalid_parameter_value then null;
    end;
  end loop;
  candidate := jsonb_set(item, '{provenance,originalId}', '"G900"');
  begin
    perform public.import_quiz_originals(jsonb_build_array(changed,
      jsonb_set(candidate,'{text}',to_jsonb((item ->> 'text') || ' aqui'))));
    raise exception 'Near-copy accepted';
  exception when invalid_parameter_value then null;
  end;
  if not exists (select from public.generated_questions where id = old_id and verification_status = 'approved')
    then raise exception 'Original batch was not atomic'; end if;
  begin
    perform public.upsert_generated_question(jsonb_set(item - 'provenance' - 'revision',
      '{text}', to_jsonb((item ->> 'text') || ' novamente')));
    raise exception 'Provider copied an original';
  exception when invalid_parameter_value then null;
  end;
  perform public.import_quiz_originals(jsonb_build_array(changed));
  begin
    perform public.create_quiz_attempt(student, gen_random_uuid(), ids);
    raise exception 'Retired original issued again';
  exception when invalid_parameter_value then null;
  end;
  graded := public.submit_quiz_attempt(issued.id, student, jsonb_build_object(old_id::text, 'B'));
  if graded.score <> 10 or graded.questions_data #>> '{0,sourceType}' <> 'original'
    or graded.questions_data #> '{0,sourceVisual}' is distinct from visual
    or graded.questions_data::text ~ 'digest|originalId|openai-codex|reviewed'
    or graded is distinct from public.submit_quiz_attempt(issued.id, student, '{}'::jsonb)
    or (select count(*) from public.generated_questions where source_key = 'AprovIA:G801') <> 2
  then raise exception 'Changed original snapshot or replay'; end if;
  reset role;
  raise exception 'Rollback fictional originals' using errcode = 'Z0101';
exception when sqlstate 'Z0101' then null;
end
$$;
