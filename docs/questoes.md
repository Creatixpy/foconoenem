# Simulados, provas do ENEM e originais da AprovIA

A [seleção](../lib/server/quiz/service.ts) busca combinar, por disciplina, sete
itens revisados do ENEM e três exercícios de IA. A meta fica no
[contrato compartilhado](../lib/contracts/quiz.ts). O banco exige dez questões
distintas por disciplina, de uma a cinco disciplinas, com alternativas A–E e
uma única correta. Mudar esse total exige outra migração.

| Origem em `generated_questions` | Exibição e retenção |
| --- | --- |
| `authentic` | Prova do ENEM com ano e crédito conferidos. Permanente. |
| `original` | “AprovIA · Original gerada por IA”. Revisão editorial por IA, sem endosso do Inep. Permanente. |
| `ai` | “Gerada por IA”. Exercício temporário, disponível por até 30 dias. A limpeza preserva os vínculos com tentativas. |

- O banco considera até 128 originais, 40 oficiais e 40 temporárias por
  disciplina. Devolve até 16 por origem e disciplina, priorizando as ausentes
  das últimas 20 tentativas. A seleção varia assunto e dificuldade editorial
  quando disponíveis. Dificuldade e nota percentual não são parâmetros da TRI.
- **Gratuito.** Após selecionar até sete oficiais, preenche as vagas restantes
  com originais. Só depois usa exercícios temporários ou pede geração.
- **Max.** Os originais cobrem a falta de oficiais até completar sete. O Max
  pede três novos exercícios, ou mais se ainda houver vagas. Não reutiliza o
  cache temporário. Se a geração falhar, os dois planos podem completar o
  simulado com originais e depois com outras oficiais.
- Com dez originais válidas por disciplina, mesmo uma área sem oficiais
  funciona durante uma indisponibilidade do provedor. Se faltarem itens para
  concluir qualquer disciplina, a API responde com 503 sem emitir um simulado
  parcial. Repita com o mesmo identificador.
- O servidor verifica a sessão, a origem, o limite de frequência e, para
  novas tentativas, o plano e o horário. A emissão grava exercícios e vínculos
  em uma transação. O mesmo usuário e `requestId` recuperam a ordem gravada.
  Trocar o conjunto de disciplinas com esse ID resulta em 409.
- Antes da correção, o navegador recebe o enunciado, a disciplina, as opções,
  a identificação da questão, a origem pública e o eventual visual. A versão
  emitida fica vinculada à tentativa pelo ID. O servidor corrige essa versão,
  inclusive em simulados antigos. Uma nova finalização devolve o primeiro
  resultado, com as explicações da AprovIA e os dados visuais da versão emitida.

## Fontes e permissões

Nenhuma prova acompanha o repositório. Mantenha arquivos, autorizações e
pareceres em área privada fora do projeto. Acesso público e licença de código
não asseguram direitos sobre passagens, figuras ou a reprodução no histórico
do aluno. Só aprove um item com autorização documentada para o uso pretendido,
incluindo exibição, atribuição e cópias persistentes. Em caso de dúvida,
mantenha-o fora da importação.

| Origem | Entrada e condições |
| --- | --- |
| [ENEM.dev](https://docs.enem.dev/introduction) | Use uma revisão fixa do [acervo em lote](https://github.com/yunger7/enem-api), com `--source enem-dev --input /caminho/public`. O leitor aceita `ANO/questions/N/details.json`. Respeite a GPL-2.0 aplicável ao projeto e os [limites da API](https://docs.enem.dev/rate-limits). O importador não chama a API. |
| [Maritaca AI](https://huggingface.co/datasets/maritaca-ai/enem) | Para 2022–2024, use `--source maritaca --input /caminho/ano.jsonl`, uma linha original por questão. Dê prioridade a 2024. Observe a [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0), preserve avisos e identifique modificações ao redistribuir. Em pesquisa, cite [Pires et al.](https://arxiv.org/abs/2311.14169) e [Nunes et al.](https://arxiv.org/abs/2303.17003). |
| [INEP](https://www.gov.br/inep/pt-br/areas-de-atuacao/avaliacao-e-exames-educacionais/enem/provas-e-gabaritos) | As provas e os gabaritos oficiais determinam o conteúdo e a resposta em todas as fontes. Use `--source inep` para extrair candidatos do caderno, inclusive em 2025 e 2026. Uma transcrição local opcional em `--input` usa JSONL com `year`, `number`, `text`, `alternatives` (cinco textos em ordem) e `answer` (A–E). |

A triagem do ENEM.dev alcança 2009–2023. A aprovação exige o formato impresso
regular desde 2020, com identificação e endereços oficiais compatíveis. Use
`D1_CD1` a `D1_CD4` para posições 6–90 ou `D2_CD5` a `D2_CD8` para 91–180.
Ficam de fora as opções de língua estrangeira e as versões adaptadas que
divergem da prova regular. Confira cada nova edição antes de habilitá-la.

## Importação de questões oficiais

1. Obtenha a prova e o gabarito da mesma edição e cor no INEP. Confira os
   endereços e a versão dos documentos. Nos [microdados](https://www.gov.br/inep/pt-br/acesso-a-informacao/dados-abertos/microdados/enem),
   use apenas o CSV de itens em UTF-8 separado por ponto e vírgula. Identifique
   os códigos `CO_PROVA` das áreas pelo caderno, cor e gabarito. Informe
   `--metadata` e `--codes` até 2025 e sempre que houver dados nas edições
   posteriores. Não use registros de participantes.
2. Converta os PDFs com Poppler e execute a triagem. Exemplo para o segundo
   dia de 2025, com `DIR` apontando para a pasta privada.

```sh
pdftotext -raw "$DIR/2025_PV_impresso_D2_CD5.pdf" "$DIR/prova.txt"
pdftotext -layout "$DIR/2025_GB_impresso_D2_CD5.pdf" "$DIR/gabarito.txt"
set -- --source inep --year 2025 --booklet D2_CD5 \
  --exam "$DIR/prova.txt" --key "$DIR/gabarito.txt" \
  --metadata "$DIR/itens.csv" --codes 1472,1484
npm run quiz:import -- "$@" --dry-run --list
```

3. Revise visualmente cada candidato no PDF. `pending` indica triagem,
   nunca aprovação. Exclua questões anuladas, abandonadas, ambíguas ou com
   passagens ausentes, gráficos, tabelas, imagens ou fórmulas que percam
   significado em texto simples. Confira A–E e a explicação sem alterar
   a prova. O importador compara todo o texto, inclusive a ordem das opções.
   A área e a habilidade do item ajudam a revisão. Confirme a disciplina
   específica, por exemplo Física ou Química em Ciências da Natureza.
4. Crie um arquivo JSON privado com uma lista de aprovações conforme o
   [esquema de revisão](../scripts/quiz-catalog/review.mjs). Cada entrada usa
   o `digest` da triagem, `number` da prova oficial, `booklet`, `revision` a partir
   de 1, `discipline`, `topic`, `difficulty` opcional, `explanation` e
   `explanationAnswer`. Registre a base e a referência da autorização em
   `rights` e a atribuição pública em `credit`, sem gabarito ou dados pessoais.
   Confirme individualmente `reviewed`, `textOnly`, `reuseAllowed`,
   `snapshotsAllowed` e `explanationReviewed` com `true`. Se faltar evidência,
   omita a entrada. Uma aprovação incompatível impede o envio do lote.
5. Confira a simulação. Para gravar, forneça `SUPABASE_URL` e
   `SUPABASE_SERVICE_ROLE_KEY` ao processo por um meio seguro. O exemplo de
   escrita pressupõe o Supabase local de desenvolvimento. Dados fictícios
   bastam para testes. Qualquer escrita remota exige autorização explícita.

```sh
set -- "$@" --reviews "$DIR/revisoes.json"
npm run quiz:import -- "$@" --dry-run
npm run quiz:import -- "$@" --apply --target 127.0.0.1:54321
```

A simulação é local e não detecta conflitos com linhas do banco. O destino
deve coincidir com o host e a porta da URL. O importador aceita apenas
`http://127.0.0.1:PORTA` ou HTTPS no domínio do projeto Supabase, sem
redirecionamentos. Processa até 200 entradas por execução, em transações
de até dez itens com prazo de 15 s. Repita o mesmo comando em caso de dúvida
ou use `--after N` com o último número oficial confirmado para os mesmos arquivos.
A saída informa contagens por disciplina, rejeições, inserções e duplicatas.

O banco compara identidade, revisão, `CO_ITEM` quando disponível, resumo do
enunciado e similaridade textual. Uma correção aprovada usa a próxima revisão
e outro ID. A anterior permanece nas tentativas já emitidas. Revise duplicatas
suspeitas manualmente. A similaridade por trigramas não garante originalidade
semântica nem valida fatos.

## Importação de originais

Guarde o arquivo aprovado, o manifesto por item e as verificações em diretório
privado fora do repositório. Confira a autoria, resolva cada item separadamente,
revise as cinco alternativas e a explicação, confronte a coleção com o acervo
e inspecione cada visual. A soma de verificação vincula a análise à versão.
A qualidade pedagógica exige revisão além da validação de formato.

O [leitor de originais](../scripts/quiz-catalog/originals.mjs) aceita uma lista
JSON UTF-8 de 1 a 1.000 registros, até 4.000.000 de bytes. Cada registro inclui
`id` estável com a inicial da disciplina, `revision` a partir de 1, `skill`
com área e habilidade da matriz, `question` com tema e dificuldade, `visual`
opcional e `review`. Para esta coleção, a revisão usa `author: "openai-codex"`,
`method: "ai"`, `answer`, `approved: true` e `digest` calculado por
`originalDigest` sobre os dados validados. Não reutilize esses créditos para
outra autoria. Este fluxo é independente da aprovação de provas.

O [contrato visual](../lib/contracts/quiz.ts) permite `table` ou `bars`, com
`caption`, 2 a 4 títulos em `columns` e 2 a 10 linhas em `rows`. Cada rótulo
ou valor tem até 60 caracteres de texto simples. Barras exigem duas colunas
e valores inteiros não negativos em texto, com pelo menos um positivo.
O [componente](../app/components/features/quiz/QuizVisual.tsx) mantém os valores
e cabeçalhos acessíveis e usa uma escala linear a partir de zero. Os dados
ficam na versão imutável em `provenance.visual`, sem bucket, HTML ou URL de
imagem. Questões oficiais e temporárias continuam restritas a texto.

Na raiz do projeto, use a mesma configuração segura da importação oficial.
O exemplo de gravação destina-se apenas ao Supabase local.

```sh
set -- --source aprovia --input "$DIR/originals.json"
npm run quiz:import -- "$@" --dry-run
npm run quiz:import -- "$@" --apply --target 127.0.0.1:54321
```

O leitor verifica o arquivo inteiro antes de chamar `import_quiz_originals`
em lotes atômicos de até dez. Só a função de serviço pode importar. O campo
`after` informa **quantos registros do arquivo** foram confirmados. Para
retomar, repita desde o início ou acrescente `--after N` com o último valor
confirmado para o mesmo arquivo, ordem e destino. A mesma revisão e o mesmo
conteúdo contam como duplicata. Alterar o conteúdo mantendo o número da
revisão gera conflito.
Uma correção aprovada requer a revisão seguinte e recebe um novo ID no banco.
Verifique após a carga se os IDs de origem, os resumos, as revisões ativas
e os totais por disciplina coincidem com o manifesto privado.

## Implantação e reversão

1. Teste a [migração híbrida](../supabase/migrations/20261213090000_hybrid_quiz_engine.sql)
   e a [dos originais](../supabase/migrations/20261214163000_permanent_quiz_originals.sql)
   em PostgreSQL 17 com `pgcrypto` e `pg_trgm` em `extensions`. Execute
   `npm run test:database` e, separadamente, `npm run quiz:benchmark`. O segundo
   comando usa dados fictícios e Supabase local. Mede 20 preparações por modo
   após aquecimento, com cache, geração simulada de 25 ms, originais e falha
   do provedor. Não mede a Groq real.
2. Com autorização, confirme o backup, interrompa novas criações e aguarde as
   solicitações em curso. Confira o destino, o histórico e as migrações pendentes.
   Aplique no banco apenas as migrações versionadas autorizadas, em ordem.
   Exclua os auxiliares de desenvolvimento e os testes.
3. Publique inicialmente a versão compatível com `QUIZ_CREATION_PAUSED=true`.
   Valide a retomada e a correção de tentativas anteriores. Importe apenas
   lotes autorizados e confira a cobertura e os créditos por disciplina.
   Sem acervo, uma tentativa de 50 questões pode exigir 15 lotes de IA.
   Confira cotas, modelos, duração e região da função antes de habilitar a criação.
4. Desative a pausa e valide os dois planos. Teste a emissão, a restauração e
   a correção de uma tentativa com visual. Monitore `quiz.prepared`,
   `quiz.unavailable` e `quiz.invalid_catalog_items` por duração, tamanho,
   proporção de fontes e falhas. Para reverter, reative a pausa e mantenha
   uma versão capaz de ler e corrigir 50 questões com as três origens e os
   visuais. Preserve o esquema, as versões e os resultados. Evite clientes
   antigos que possam descartar dados de questões já emitidas.

A [rota](../app/api/questoes/route.ts) usa Node.js, reserva 240 s para a
preparação dentro de 300 s e limita a entrada a 8 KiB. A [geração](../lib/server/quiz/generator.ts)
executa no máximo duas disciplinas simultâneas e até quatro questões por chamada,
com orçamento de até 8.300 tokens de saída. O SDK tem prazo de 30 s e nenhuma
repetição automática. A [política de tentativas](../lib/ai/retry.ts) permite
até duas chamadas por lote. O cancelamento interrompe o trabalho pendente.
