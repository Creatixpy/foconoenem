# Refatoração de redações e questões

Registro histórico de 08/10/2026, incorporado em `65630db`. A revisão separou
interface, orquestração e persistência sem alterar contratos públicos, planos,
provedores, dependências ou critérios de nota. As verificações locais, os testes
com respostas controladas e as observações de produção têm escopos distintos.
Os resultados abaixo não identificam a versão hoje em produção.

## Decisões de arquitetura

| Fluxo | Decisão e motivo |
| --- | --- |
| Redação | Separar a apresentação do estado do editor e carregar o envio de fotos sob demanda com `next/dynamic`. Resolver o tema pelo proprietário e salvar a versão usada na correção. O mesmo `submissionId` e conteúdo recuperam o resultado ou a justificativa de fuga ao tema sem outra análise. |
| Simulado | Separar [estado e envio](../app/questoes/use-quiz-workflow.ts) da [validação HTTP](../app/questoes/quiz-api.ts). Recuperar a tentativa por `requestId` antes de carregar a assinatura ou chamar a IA. Repetir a finalização com o mesmo `attemptId` e as respostas do primeiro envio. |
| Geração de questões | Ler plano e catálogo em paralelo para novas tentativas. Gerar até duas disciplinas por vez, parar de agendar na primeira falha e aguardar as operações iniciadas. Usar os IDs devolvidos pelo banco após a deduplicação. |
| Banco | Preservar a gravação transacional dos resultados. Limitar consultas e chamadas de função a 8 s nos repositórios de estudo, com 4 s por consulta de recuperação de tentativa. |
| Manutenção | Usar `after()` para limpar registros de envio, questões e tentativas e gravar eventos de geração de tema e correção. A manutenção e sua auditoria compartilhavam 8 s. A inserção de eventos tinha 4 s. |
| Temas | Executar a limpeza em paralelo à consulta do plano e antes da seleção, para evitar reutilizar temas vencidos. |
| OCR | Interromper requisições canceladas antes de chamar outro modelo. Cada modelo tinha 25 s e uma tentativa, sem repetições internas do SDK. |

Na geração estruturada de texto, o limite de duas chamadas valia para cada
operação de geração. Uma correção com tema manual podia gerar os textos de apoio
e depois analisar a redação. Os prazos das funções HTTP abrangiam essas etapas.

## Verificações locais

Os totais abaixo são da execução de estudo. A mesma revisão inclui o
[registro da integração do banco](database-refactor-qa.md), que relata uma
execução de escopo maior. Os totais não devem ser somados.

| Comando | Resultado registrado |
| --- | --- |
| `npm run test:systems` | Passaram 102 testes em 11 arquivos com dados em memória e provedores simulados. |
| `npm run lint` | Passou, inclusive após os ajustes de rastreamento de arquivos. |
| `npm run build` | Passou com Next.js 16.2.6, verificação de tipos e sitemap no domínio canônico. |
| `npm run test:security` | Passaram 16 testes. |
| `npm run verify:open-source` e `npm run verify:history-clean` | Passaram para a árvore, o índice e o histórico examinados. |
| `vercel build --prod` | A Vercel CLI 54.20.1 gerou `.vercel/output` com Next.js 16.2.6. |
| `vercel build --prod --standalone` | A compilação final passou, incluindo `npm run build` e a verificação de tipos. |

A cobertura incluiu reutilização de resultados sem IA, colisões de identificadores,
titularidade dos temas, tentativas sem gabarito, regras dos planos, deduplicação,
concorrência, interrupção após falha e integridade dos resultados. Também foram
testados o cancelamento de consultas, métricas e auditorias e a troca de modelo
no OCR.

### Servidor local da Vercel

Os artefatos daquela compilação indicavam `nodejs22.x`. Os valores de
`maxDuration` eram 180 s para `/api/corrigir`, 120 s para `/api/gerar-tema`,
300 s para `/api/questoes` e 120 s para `/api/ocr`.

O servidor local da CLI recebeu inicialmente respostas 403 para a própria origem.
As variáveis de desenvolvimento do projeto vinculado substituíam os valores
locais de `SITE_URL` e `NEXT_PUBLIC_SITE_URL`. Um arquivo de configuração
temporário externo ao repositório alinhou ambas à origem do proxy local, sem
mudar a validação da aplicação. Com `vercel dev`, passaram nove verificações.

| Requisição | Resultado local |
| --- | --- |
| `GET /` | 200 |
| `GET /redacao` e `GET /questoes` sem sessão | 307 para login |
| POST sem sessão em `/api/corrigir`, `/api/gerar-tema`, `/api/ocr` e `/api/questoes` | 401 com `not_authenticated` e origem local válida |
| `PATCH /api/questoes` sem sessão | 401 com `not_authenticated` |
| `POST /api/corrigir` com origem externa | 403 com `forbidden_origin` |

### Navegador com respostas controladas

Passaram 21 cenários em navegador isolado com os componentes do projeto,
autenticação simulada e respostas controladas.

| Grupo | Cobertura |
| --- | --- |
| Redação, 12 cenários | Sete fluxos de tema, editor, correção, rascunho e OCR, além de cinco larguras (320, 390, 768, 1024 e 1440 px) com avaliação pelo axe. |
| Redação, 4 cenários complementares | Troca de usuário, sessão e logout, rascunhos antigos ou corrompidos, proteção ao sair, nova tentativa de OCR após 429, orientação horizontal, redistribuição de conteúdo e fontes de pelo menos 16 px nos campos. |
| Questões, 5 cenários | Teclado e revisão, resposta perdida com PATCH idêntico após recarregar sem novo POST, erros 404 e 410, sessão e troca de usuário. |

Nos 12 cenários iniciais de redação e nos cinco de questões, não houve erros
JavaScript registrados. Nos quatro complementares, as asserções passaram sem
coleta global de erros do console.

## Correção da janela de manutenção

A função de manutenção reconhecia datas com `T`, mas gravava a saída de
`timestamptz::text` com espaço entre data e hora. O último horário podia ser
ignorado e a limpeza podia se repetir em cada chamada. A
[migração corretiva](../supabase/migrations/20261008050718_fix_maintenance_timestamp_throttle.sql)
aceita ambos os separadores, trata valores inválidos e grava a data em UTC no
formato ISO com precisão de microssegundos. A assinatura da função e os tipos
do Supabase permaneceram iguais.

Os testes em PostgreSQL 16.15 isolado, com dados descartáveis, confirmaram os
intervalos e critérios de retenção das seis tarefas, a leitura dos formatos
antigos e inválidos, as permissões, a reversão de transações e a preservação
dos resultados históricos. Em 12 sessões simultâneas, uma executou a tarefa e
as outras 11 respeitaram a janela.

Na operação remota registrada, foram revisados o esquema, as políticas de
segurança por linha e as permissões de dez tabelas, a unicidade de
`configuracoes.chave` e o histórico de migrações. A aplicação via Supabase MCP
alterou somente a função. A conferência posterior encontrou o corpo revisado,
`SECURITY DEFINER`, `search_path` vazio e execução restrita a `postgres` e
`service_role`. O histórico anterior foi preservado e os diagnósticos não
indicaram novos problemas. Nenhum teste de escrita ou limpeza foi executado no
banco remoto.

## Publicação registrada em 08/10/2026

Após a compilação com as [exclusões do Next.js](../next.config.ts), a revisão
do pacote isolado levou à remoção de arquivos locais de ambiente, referências
a eles e diagnósticos. A preparação preservou os links e os aliases de funções
e dependências em `filePathMap`. As referências externas foram recompostas
apenas com arquivos já incluídos no rastreamento.

A CLI publicou o pacote pré-compilado sem atribuir o domínio e depois o promoveu.
A inspeção registrou `READY`, destino `production` e o domínio canônico
[aproviaedu.vercel.app](https://aproviaedu.vercel.app) apontando para essa versão.

Passaram 17 verificações HTTP antes da promoção e outras 17 no domínio público
após a promoção. Foram repetidos os nove casos da tabela local com a origem
correspondente. Os demais cobriram `/login`, `/sitemap.xml`, `/robots.txt`,
`/noticias` e três artigos existentes (200), além de um artigo inexistente (404).
A consulta de logs dessa publicação, limitada a 100 registros em uma janela de
uma hora, não retornou entradas de nível `error`.

Essas observações confirmaram o conteúdo público, a leitura de notícias e as
barreiras HTTP naquela versão. Não cobriram login real, gravação autenticada
de resultados ou chamadas reais à Groq e ao Gemini.
