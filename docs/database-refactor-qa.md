# Integração do banco com o site

Registro histórico de 08/10/2026, incorporado em `65630db`. A refatoração separou
a persistência dos controladores HTTP e padronizou o uso dos clientes Supabase,
os prazos de execução e o tratamento de falhas. Os resultados abaixo se referem
a essa revisão. Para preparar um ambiente hoje, consulte o
[guia do banco de dados](../README.md#banco-de-dados).

## Escopo da refatoração

A meta era alterar pelo menos 60% dos módulos de integração existentes na base
`d743cb5`. Entraram na contagem os arquivos TypeScript de [lib/db](../lib/db/)
e [lib/supabase](../lib/supabase/) e os módulos de [lib/server](../lib/server/)
com chamadas diretas a `.from()` ou `.rpc()`. Dos 17 módulos originais, 14 mudaram
(82,35%), incluindo os sete das duas primeiras pastas. A contagem excluiu os
novos módulos de persistência. Não houve medição comparativa de latência ou
disponibilidade.

| Área | Decisão verificada na revisão |
| --- | --- |
| Clientes | Reutilizar o cliente administrativo sem sessão até mudar a configuração. Isolar clientes SSR e cookies por requisição. |
| Transporte | Propagar o cancelamento e limitar cada operação HTTP a 8 s, incluindo a leitura do corpo, sem repetir escritas automaticamente. |
| Consultas | Usar `runQuery` para erros tipados e o prazo total, inclusive a espera entre tentativas do SDK. O prazo padrão era de 8 s, com 4 s por consulta na recuperação de simulados e no controle de frequência. |
| Persistência | Filtrar registros pelo titular ou pela aprovação da notícia, ordenar de forma estável e distinguir uma consulta sem resultados de uma falha de leitura. |
| Escritas em lote | Aguardar as gravações iniciadas antes de devolver uma falha. Preservar a identidade das tentativas e os resultados já salvos. |
| Sessão e auditoria | Preservar cookies e cabeçalhos de cache na renovação. Na manutenção, compartilhar o prazo da operação com a auditoria. |

O trabalho nos fluxos de estudo e a correção da janela de manutenção estão no
[registro de redações e questões](study-refactor-qa.md). Naquela revisão, a
inspeção pelo Supabase MCP confirmou que as 46 migrações locais correspondiam
às remotas. Os tipos foram regenerados e conferidos com o esquema público.
A integração não exigiu outra alteração remota de esquema ou dados. Esse registro
não atesta a sincronização de ambientes posteriores.

## Verificações registradas

| Comando | Resultado na época |
| --- | --- |
| `npm run test:systems` | Passaram 128 testes em 16 arquivos. |
| `npm run lint` | Passou. |
| `npm run build` | Passaram a compilação do Next.js, a verificação de tipos e a geração do sitemap. |
| `npm run test:security` | Passaram 16 testes. |
| `npm run verify:open-source` | Passaram a árvore de trabalho e o índice examinados. |
| `npm run verify:history-clean` | Passou para o histórico examinado. |
| `git diff --check` | Passou. |

Os testes usaram o SDK do Supabase com `fetch` controlado ou dados em memória.
Cobriram cancelamento durante a leitura do corpo, espera por `Retry-After`,
isolamento de sessão, renovação de cookies, titularidade, consultas sem resultado
ou com múltiplos registros, falhas de gravação e limites de frequência.

Passaram 21 cenários de navegador com autenticação e APIs simuladas, incluindo
redação, questões, rascunhos, troca de usuário, logout, nova tentativa de OCR,
cinco larguras de tela e acessibilidade. Dois cenários excederam o prazo de
navegação na primeira execução e passaram com menor concorrência.

## Evidência remota e limites

A inspeção pela CLI da Vercel registrou integração com Git e produção associada
à branch `main`. A consulta pública de notícias exercitou a leitura do banco remoto.
Artigos existentes retornaram 200 e um inexistente retornou 404. Também foram
observadas as barreiras de autenticação. Para identificar uma publicação, confira
o SHA e o ambiente de destino além do estado `READY`.

A verificação não cobriu login real, escritas autenticadas nem chamadas reais
a Groq, Gemini ou Stripe.

## Contexto atual

Este registro preserva os resultados da revisão original. A inicialização atual usa
`npm run test:database`, que também verifica os pré-requisitos locais e a base
legada representativa. Para os simulados atuais, consulte o
[guia do catálogo](questoes.md). Os números e versões acima são históricos.
