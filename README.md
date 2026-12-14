# AprovIA

Com a AprovIA, estudantes se preparam para o ENEM praticando redação, resolvendo
simulados e acompanhando o próprio desempenho. A plataforma também reúne notícias
sobre educação. O feedback da IA orienta os estudos. Ele não substitui a correção
de um professor ou os materiais oficiais e não garante nota ou aprovação.

[Acessar a AprovIA](https://aproviaedu.vercel.app) · [Desenvolvimento local](#desenvolvimento-local) · [Arquitetura](#arquitetura) · [Contribuir](CONTRIBUTING.md) · [Segurança](SECURITY.md)

## Como usar

- **Redação** — Em `/redacao`, escolha um tema ou gere uma proposta com textos de
  apoio. Digite a redação ou revise a transcrição de uma foto antes de aplicá-la.
  Para enviar pelo editor, escreva de 100 a 500 palavras, com até 5.000 caracteres.
  A correção traz comentários por competência ou uma justificativa de fuga ao tema.
- **Questões** — Em `/questoes`, escolha de uma a cinco disciplinas. Cada uma
  acrescenta dez questões de cinco alternativas. O simulado identifica o ano
  das provas do ENEM e distingue os originais da AprovIA dos demais exercícios
  gerados por IA. Use a navegação numerada para revisar pendências. O gabarito
  e as explicações aparecem após a finalização.
- **Conta** — Em `/conta`, consulte as estatísticas, as redações corrigidas e os
  resumos dos simulados recentes. A nota de um simulado considera todas as questões.
  A taxa de acerto acumulada considera apenas as respondidas.
- **Notícias** — Em `/noticias`, pesquise o acervo de artigos aprovados ou peça
  uma síntese com as fontes da resposta.

Entre com e-mail e senha ou com Google para praticar. No plano gratuito, o acesso
a novas correções, temas e simulados abre às 7h e fecha às 23h30, no horário de
Brasília. O Max libera essas ações 24 horas por dia enquanto o acesso estiver
vigente, inclusive no teste de sete dias para contas elegíveis. Os limites de
frequência valem para ambos os planos. Consulte a oferta em `/planos`. As doações
em `/doacao` são independentes da assinatura.

### Recuperação do trabalho

O navegador guarda a redação em `localStorage` e o simulado em `sessionStorage`.
Após uma falha de conexão ou expiração da sessão, use a mesma conta, o mesmo
navegador e o mesmo endereço do site. Para retomar o simulado, mantenha a aba
original aberta. A tentativa vale por 24 horas. Após uma falha, retome a
preparação ou repita a finalização com as respostas do primeiro envio.
Recarregar a página não envia a prova. Se o salvamento local da redação falhar,
copie o texto antes de sair. Sair da conta
explicitamente invalida os rascunhos em todas as abas dessa origem.

## Desenvolvimento local

Use Git, npm e **Node.js 24.x**, conforme o [manifesto](package.json).
Os comandos de banco local e de medição de desempenho também exigem Docker.

1. Na raiz do projeto, execute `npm ci` para instalar as versões fixadas.
   O script `prepare` também configura os [hooks de segurança](SECURITY.md#local-hooks).
2. Se ainda não existir, crie `.env.local` a partir de [.env.example](.env.example).
   Use um projeto Supabase de desenvolvimento com [esquema compatível](#banco-de-dados).
   Substitua os valores de exemplo e configure apenas as integrações em uso.
3. Execute `npm run dev` e acesse [localhost:3000](http://localhost:3000).
   Reinicie o servidor após alterar as variáveis de ambiente.

Após a instalação, `npm run test:systems` e `npm run test:security` podem ser
executados sem credenciais de serviços externos.

### Variáveis de ambiente

Somente valores destinados ao navegador podem usar o prefixo `NEXT_PUBLIC_`.
Mantenha as demais credenciais no servidor. Para autenticação, autorize no
Supabase os retornos para `/auth/callback` e `/reset-password` nas origens usadas.
Habilite o provedor Google se quiser testar esse login.

| Recurso | Configuração |
| --- | --- |
| Supabase | `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_ANON_KEY` configuram os clientes de sessão. O servidor usa `SUPABASE_SERVICE_ROLE_KEY` para operações privilegiadas, inclusive a leitura do acervo de notícias. |
| Origens | `NEXT_PUBLIC_SITE_URL` e `SITE_URL` acrescentam origens confiáveis à [validação das requisições](lib/server/request-origin.ts). Ajuste os exemplos à origem do servidor local. |
| IA textual | `GROQ_API_KEY` atende redações, temas, questões e notícias. `GROQ_MODEL` seleciona o modelo principal. Para habilitar o modelo alternativo, configure `GROQ_FALLBACK_API_KEY` e, se necessário, `GROQ_FALLBACK_MODEL`. |
| Tentativas de IA | `GROQ_MAX_ATTEMPTS` limita a uma ou duas chamadas no total por operação, incluindo eventual uso do provedor alternativo. Nos simulados, o limite vale por lote. |
| Simulados | `QUIZ_CREATION_PAUSED=true` suspende novas tentativas. A [recuperação e a correção](docs/questoes.md#implantação-e-reversão) continuam disponíveis. |
| Transcrição de fotos | `GEMINI_API_KEY` habilita o reconhecimento de texto (OCR) com Gemini. |
| Administração de notícias | `ADMIN_ALLOWED_EMAILS` lista os e-mails autorizados, separados por vírgulas. A importação usa `NEWSAPI_API_KEY`. Para usar `NEWSAPI_KEY`, remova a primeira variável do ambiente. Deixá-la vazia impede o uso da alternativa. |
| Stripe | `STRIPE_SECRET_KEY` configura o cliente e `STRIPE_WEBHOOK_SECRET` valida os eventos. Para o Max, configure também `STRIPE_MAX_PRICE_ID` com o preço mensal recorrente e habilite o portal do cliente. |

### Comandos

| Comando | Finalidade |
| --- | --- |
| `npm run dev` | Iniciar o Next.js com Turbopack. |
| `npm run lint` | Executar o ESLint. |
| `npm run typecheck` | Verificar tipos sem emitir arquivos. |
| `npm run test:systems` | Executar os testes Vitest de contratos, fluxos e integrações simuladas. |
| `npm run db:local` | Inicializar ou atualizar o Supabase local de desenvolvimento. |
| `npm run test:database` | Aplicar as migrações e verificar a atualização de dados legados em ambiente descartável. |
| `npm run quiz:import -- …` | Conferir e importar [questões oficiais](docs/questoes.md#importação-de-questões-oficiais) e [originais](docs/questoes.md#importação-de-originais). A simulação é o padrão. |
| `npm run quiz:benchmark` | Medir a montagem de simulados em um Supabase descartável com IA simulada. |
| `npm run build` | Compilar o Next.js e gerar `public/sitemap.xml` e `public/robots.txt`. |
| `npm run start` | Servir a compilação local de produção. |
| `npm run setup:security` | Configurar os hooks sem reinstalar dependências. |
| `npm run test:security` | Testar as proteções de publicação em ambientes locais descartáveis. |
| `npm run verify:open-source` | Verificar a árvore de trabalho e o conteúdo do índice Git. |
| `npm run verify:history-clean` | Verificar o histórico alcançável e os metadados Git. |
| `npm run release:public-tree` | Exportar o conteúdo aprovado do índice para um diretório novo fora do repositório, sem publicá-lo. |

## Arquitetura

O [App Router do Next.js 16](app/) reúne páginas React 19 e [Route Handlers](app/api/)
no mesmo projeto TypeScript. A interface usa Tailwind CSS e
[tokens semânticos](app/styles/tokens.css) no tema exclusivamente escuro.
Navegador e servidor compartilham [contratos Zod](lib/contracts/).

- **Identidade e acesso.** O Supabase Auth mantém a sessão por cookies. O servidor
  verifica o usuário e a autorização para cada operação protegida. Como o cliente
  administrativo ignora as políticas de segurança por linha (RLS), o servidor
  restringe os dados ao titular ou à permissão administrativa aplicável.
- **Estudo.** Após verificar a sessão e os limites de frequência, a API recupera
  envios já registrados antes de consultar o plano ou chamar a IA. Na
  [redação](lib/server/essay/), o `submissionId` identifica o texto e o tema. No
  [simulado](lib/server/quiz/), o `requestId` identifica a solicitação para um
  conjunto de disciplinas. Alterar esses dados e reutilizar o ID gera conflito.
  O servidor valida as respostas estruturadas da IA antes de gravá-las.
- **Simulados.** A meta por disciplina é combinar sete itens revisados do ENEM
  e três exercícios de IA. O gratuito prioriza os originais permanentes da
  AprovIA. O Max busca gerar três exercícios novos por disciplina. Os originais
  cobrem lacunas do acervo oficial e falhas de geração. A proporção depende da
  cobertura e da disponibilidade dos serviços. Sem acervo aprovado, todas as
  questões podem ser de IA. O [motor de questões](docs/questoes.md) só emite
  simulados completos e dispensa consultas a sites de provas durante o uso.
- **Notícias.** A [administração](app/noticias/admin/) exige uma conta autorizada
  para importar e moderar artigos. A [consulta pública](lib/db/repositories/news.ts)
  filtra o acervo pelo estado de aprovação.
- **Pagamentos.** O Stripe Checkout processa doações e assinaturas. O
  [webhook compartilhado](app/api/doacao/webhook/route.ts) verifica a assinatura
  sobre o corpo original e usa uma operação atômica para evitar processamento
  duplicado. A contratação do Max e o portal exigem e-mail confirmado.
  O acesso ao Max depende do estado e da validade da assinatura no banco.

### Banco de dados

As [migrações SQL](supabase/migrations/) registram a evolução do PostgreSQL.
Para desenvolvimento, `npm run db:local` cria uma pilha Supabase isolada,
executa os pré-requisitos de desenvolvimento em `supabase/development/` e
aplica o histórico versionado. `npm run test:database` repete a inicialização
em uma porta própria e verifica uma base vazia e uma base legada representativa.
Esses arquivos são auxiliares locais e não devem ser enviados para um banco
remoto. Use uma base sem dados de produção.
Os [tipos gerados](types/supabase.ts) descrevem a interface esperada pelo código.

Em um ambiente existente, siga a [ordem de implantação](docs/questoes.md#implantação-e-reversão).
A [migração do catálogo](supabase/migrations/20261213090000_hybrid_quiz_engine.sql)
preserva tentativas anteriores de quatro ou cinco alternativas. A
[migração dos originais](supabase/migrations/20261214163000_permanent_quiz_originals.sql)
mantém os dados de tabelas e gráficos na versão da questão. O banco corrige as
versões emitidas e atualiza as estatísticas por gatilhos. A limpeza do cache
remove apenas exercícios temporários vencidos e sem vínculo com tentativas.

### Implantação

- Verifique se a hospedagem suporta Node.js e os prazos `maxDuration` das rotas
  de estudo. Disponibilize os valores públicos na compilação e os segredos no
  ambiente de execução. Revise os artefatos antes de publicá-los.
- Confira o domínio em [site.ts](lib/constants/site.ts) e na [configuração do sitemap](next-sitemap.config.js).
  O [proxy](proxy.ts) redireciona do domínio anterior apenas requisições `GET` e
  `HEAD` de [conteúdo público permitido](lib/contracts/site-routing.ts).
  Autenticação, estudo e pagamentos mantêm a origem da sessão. Na Vercel, a
  validação de origem também considera `VERCEL_URL` e `VERCEL_PROJECT_PRODUCTION_URL`.
- Configure o Stripe para enviar os eventos de [doações](lib/server/donations.ts)
  e [assinaturas](lib/server/subscriptions.ts) a `/api/doacao/webhook`. Verifique
  se o preço configurado coincide com a [oferta exibida](lib/constants/subscriptions.ts).

## Privacidade e colaboração

A correção envia o texto à Groq. Para gerar questões, a aplicação informa apenas
a disciplina, a quantidade, uma semente aleatória e as instruções de geração.
No OCR, o servidor envia a imagem ao Gemini e a
aplicação não salva a foto no rascunho nem no banco. O servidor registra eventos
operacionais de estudo. A [telemetria opcional](app/components/privacy/ConsentAwareTelemetry.tsx)
do navegador só ativa Vercel Analytics e Speed Insights com consentimento,
quando `NODE_ENV` é `production` e `VERCEL` é `1`. Consulte a política em `/privacidade`.

Consulte o [guia de contribuição](CONTRIBUTING.md) para validação e publicação.
Relate vulnerabilidades em privado conforme a [política de segurança](SECURITY.md).
Os [registros de QA](docs/) descrevem verificações de versões anteriores.
O repositório não distribui provas nem autorizações para reutilizar seus conteúdos.

Distribuído sob a [licença MIT](LICENSE).
