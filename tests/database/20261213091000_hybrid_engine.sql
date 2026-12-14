-- Fictional text, keys and review evidence, disposable database only.
do $$
declare
  subjects text[] := array['Matemática','Português','Química','Física','Geografia'];
  student uuid := (select user_id from public.user_profiles);
  request uuid := gen_random_uuid();
  original public.quiz_attempts;
  source jsonb;
  item jsonb;
  proposal jsonb := '[]';
  reviewed jsonb;
  review_id uuid;
  ids uuid[];
  question public.generated_questions;
  examined record;
  n integer;
  booklet text;
begin
  for i in 1..5 loop
    booklet := case when i in (2,5) then 'D1_CD1' else 'D2_CD5' end;
    for j in 1..10 loop
      n := (array[135,5,90,100,45])[i] + j;
      item := jsonb_build_object(
        'discipline', subjects[i], 'text', 'Texto fictício para validação ' || md5(n::text),
        'topic', 'Assunto ' || j, 'explanation', 'A primeira opção atende às condições propostas.',
        'alternatives', '[
          {"id":"A","text":"2","isCorrect":true},{"id":"B","text":"3","isCorrect":false},
          {"id":"C","text":"4","isCorrect":false},{"id":"D","text":"5","isCorrect":false},
          {"id":"E","text":"6","isCorrect":false}
        ]'::jsonb
      );
      if j <= 7 then
        source := jsonb_build_object(
          'exam', 'ENEM', 'year', 2026, 'edition', 'impresso', 'booklet', booklet, 'number', n,
          'provider', 'inep', 'digest', repeat(md5(n::text), 2), 'answer', 'A', 'explanationAnswer', 'A',
          'sourceUrl', 'https://download.inep.gov.br/enem/provas_e_gabaritos/2026_PV_impresso_' || booklet || '.pdf',
          'keyUrl', 'https://download.inep.gov.br/enem/provas_e_gabaritos/2026_GB_impresso_' || booklet || '.pdf',
          'credit', 'Material de teste', 'rights', 'Fictitious local fixture only',
          'reviewed', true, 'snapshotsAllowed', true, 'textOnly', true,
          'printDigest', repeat('a', 64), 'reuseAllowed', true, 'explanationReviewed', true
        );
        item := item || jsonb_build_object('revision', 1, 'provenance', source);
        select * into strict examined from public.import_quiz_questions(jsonb_build_array(item, item));
        if examined.inserted <> 1 or examined.duplicates <> 1 then raise exception 'Import not idempotent'; end if;
        select * into strict question from public.generated_questions where content = item ->> 'text';
        if i = 1 and j = 1 then
          reviewed := item;
          review_id := question.id;
        end if;
        proposal := proposal || jsonb_build_array(question.id);
      else
        proposal := proposal || jsonb_build_array(item || '{"provider":"primary","model":"mock"}'::jsonb);
      end if;
    end loop;
  end loop;

  -- A 31-day-old eligible exam item must survive cleanup and remain selectable.
  insert into public.generated_questions (
    discipline, content, alternatives, explanation, created_at, fingerprint, source_type, source_key, provenance
  ) values (
    'Matemática', 'Quanto vale a metade de quatro?', reviewed -> 'alternatives', 'A metade de quatro é dois.',
    now() - interval '31 days', 'permanent-fixture', 'authentic', 'ENEM:2026:impresso:D2_CD5:175',
    jsonb_set(reviewed -> 'provenance', '{number}', '175')
  );

  set local role service_role;
  if not exists (
    select from public.get_quiz_catalog_questions(array['Português'],student) c
    where length((c.question).content) = 8000 and length((c.question).explanation) = 6000
  ) then raise exception 'Long legacy question was lost during migration'; end if;
  original := public.issue_quiz_attempt(student, request, subjects, proposal);
  select array_agg(question_id order by position) into ids from public.quiz_attempt_questions where attempt_id = original.id;
  if original.id <> (public.issue_quiz_attempt(student, request, subjects, '[]')).id
    or original.id <> (public.create_quiz_attempt(student, request, array(select unnest(ids) order by 1))).id
    or not exists (select from public.get_quiz_catalog_questions(subjects, student) c
                   where (c.question).id = review_id and recently_seen)
  then raise exception 'Noncanonical replay or missing exposure'; end if;
  begin
    perform public.issue_quiz_attempt(student, request, array['Português'], proposal);
    raise exception 'Accepted a conflicting discipline set';
  exception when sqlstate 'P0005' then null;
  end;
  begin
    perform public.issue_quiz_attempt(student, gen_random_uuid(), subjects, proposal);
    raise exception 'Fresh AI silently reused';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.create_quiz_attempt(student, gen_random_uuid(), ids[1:9]);
    raise exception 'Issued an incomplete quiz';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.create_quiz_attempt(student, gen_random_uuid(), ids[1:9] || ids[11]);
    raise exception 'Accepted an invalid discipline split';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.create_quiz_attempt(student, gen_random_uuid(), ids[1:9] || ids[1]);
    raise exception 'Repeated the same question';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.issue_quiz_attempt(student, gen_random_uuid(), subjects,
      jsonb_build_array(item || '{"provider":"primary","model":"mock","text":"Uma questão temporária da transação inválida."}'::jsonb)
      || proposal);
    raise exception 'Accepted over fifty questions';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.issue_quiz_attempt(student, gen_random_uuid(), subjects,
      jsonb_set(proposal, '{0}', item || '{"provider":"primary","model":"mock","text":"Uma questão temporária da transação inválida."}'::jsonb));
    raise exception 'Accepted partially duplicated AI';
  exception when invalid_parameter_value then null;
  end;
  if exists (select from public.generated_questions where content = 'Uma questão temporária da transação inválida.')
    then raise exception 'Leaked an AI draft after transaction failure'; end if;
  begin
    perform public.import_quiz_questions(jsonb_build_array(jsonb_set(reviewed, '{provenance,answer}', '"B"')));
    raise exception 'Accepted an unverified answer';
  exception when invalid_parameter_value then null;
  end;
  if (select duplicates from public.import_quiz_questions(
      jsonb_build_array(jsonb_set(reviewed, '{provenance,provider}', '"maritaca"')))) <> 1
     or (select duplicates from public.import_quiz_questions(
      jsonb_build_array(jsonb_set(reviewed, '{provenance,booklet}', '"D2_CD6"')))) <> 1
  then raise exception 'Cross-provider or booklet duplicate'; end if;
  begin
    perform public.import_quiz_questions(jsonb_build_array(
      jsonb_set(reviewed || '{"revision":2}', '{provenance,snapshotsAllowed}', 'false')
    ));
    raise exception 'Accepted missing reuse rights';
  exception when check_violation then null;
  end;
  begin
    perform public.upsert_generated_question(reviewed - 'provenance' - 'revision'
      || jsonb_build_object('text', (reviewed ->> 'text') || ' agora'));
    raise exception 'Accepted a near-copy of the exam item';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.import_quiz_questions(jsonb_build_array(reviewed || '{"explanation":"Mudança sem revisão explícita."}'));
    raise exception 'Changed an issued explanation';
  exception when invalid_parameter_value then null;
  end;
  perform public.import_quiz_questions(jsonb_build_array(reviewed || jsonb_build_object(
    'revision', 2, 'explanation', 'Explicação editorial revisada para esta questão.'
  )));
  if exists (select from public.get_quiz_catalog_questions(subjects, student) c where (c.question).id = review_id)
    or not exists (select from public.generated_questions where id = review_id and verification_status = 'retired'
                   and explanation = reviewed ->> 'explanation')
  then raise exception 'Revised content changed the old version'; end if;
  -- A later verification supersedes a previous cache hit, without rewriting it.
  item := jsonb_set(reviewed, '{provenance,number}', '160') ||
    jsonb_build_object('text', 'Em um exemplo de aritmética elementar, quanto vale um mais um?');
  question := public.upsert_generated_question(item - 'provenance' - 'revision');
  if (select inserted from public.import_quiz_questions(jsonb_build_array(item))) <> 1
  then raise exception 'An AI cache row prevented exam ingestion'; end if;
  if not exists (select from public.generated_questions where id = question.id
                 and verification_status = 'retired' and source_type = 'ai')
  then raise exception 'Duplicate AI row was not retired intact'; end if;
  -- A second booklet with the same CO_ITEM is a duplicate even when its text differs.
  item := jsonb_set(reviewed, '{provenance,number}', '161')
    || jsonb_build_object('text', 'Identifique o menor número par positivo dentre as opções.');
  item := jsonb_set(item, '{provenance,itemId}', '"7654321"');
  if (select inserted from public.import_quiz_questions(jsonb_build_array(item))) <> 1
  then raise exception 'Missing official item'; end if;
  item := jsonb_set(item, '{provenance,number}', '162')
    || jsonb_build_object('text', 'Outra transcrição da mesma questão em prova diferente.');
  if (select duplicates from public.import_quiz_questions(jsonb_build_array(item))) <> 1
  then raise exception 'Repeated CO_ITEM'; end if;
  begin
    perform public.create_quiz_attempt(student, gen_random_uuid(), ids[1:10]);
    raise exception 'Issued a retired question';
  exception when invalid_parameter_value then null;
  end;
  reset role;
  begin
    update public.generated_questions set explanation = 'Uma mudança sem autorização.' where id = ids[2];
    raise exception 'Allowed mutation of an issued row';
  exception when invalid_parameter_value then null;
  end;
end
$$;
