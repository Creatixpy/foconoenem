# Redação e recuperação de rascunhos

Registro histórico de 30/09/2026, incorporado em `d743cb5`. A revisão alterou a
experiência de escrita, a apresentação do salvamento e a navegação da conta.
Preservou os contratos de correção, os limites de entrada, os provedores e a
idempotência. Não adicionou dependências, tabelas, migrações ou APIs.

## Verificações automatizadas

- `npm run test:systems` passou com 61 testes em 6 arquivos e dados controlados.
- `npm run lint` e `npm run build` passaram com Next.js 16.2.6 e TypeScript.
  A revisão do sitemap confirmou o domínio canônico e a exclusão de páginas
  privadas e de autenticação.
- Passaram os 16 testes de `npm run test:security`, além de
  `npm run verify:open-source`, `npm run verify:history-clean` e `git diff --check`.

Os testes verificaram o horário de salvamento somente após uma gravação bem-sucedida,
a leitura de rascunhos antigos sem data, a falta de espaço, os limites de palavras
e caracteres e a apresentação dos requisitos. A cobertura de navegação incluiu
histórico na URL, dispensa e expiração de avisos, URLs canônicas e redirecionamentos
públicos sem inicialização de sessão.

## Interface e recuperação

Passaram 18 cenários finais em Chromium isolado com componentes e CSS do projeto,
identidade simulada e respostas controladas das APIs. Não foram registradas
exceções JavaScript nos cenários principais. O ambiente de testes ficou fora do
repositório.

| Área | Cenários exercitados |
| --- | --- |
| Rascunhos | Editor vazio sem indicação falsa de salvamento, tema sem redação, horário da gravação, restauração após recarregar e confirmação ou cancelamento do descarte. |
| Entrada e envio | Contador com anúncio discreto, estado inicial com zero palavras, texto acima do limite sem truncamento, motivo do bloqueio e envio por clique ou teclado. |
| Tema | Navegação por setas, troca de modo durante a geração, textos de apoio longos sem recorte e foco no editor após a geração. |
| Correção | Entrada bloqueada durante o envio, nova tentativa com o mesmo `submissionId` e limpeza do rascunho após salvar o resultado. |
| OCR | Foto visível na revisão, confirmação e cancelamento da substituição, rejeição de HEIC e reutilização da foto após falha de conexão ou resposta 429. |
| Sessão | Troca de usuário, expiração, logout explícito, formato antigo, armazenamento corrompido ou indisponível e `beforeunload` apenas para trabalho não salvo. |
| Navegação | Voltar e avançar preservando parâmetros da assinatura, menu da conta com Escape e foco, barra móvel fixa na leitura e no fluxo da página durante a edição. |

Em larguras de 320, 390, 768, 1024 e 1440 px, não houve rolagem horizontal
indevida. O axe não apontou violações A/AA nos estados avaliados. A revisão
incluiu orientação horizontal, redistribuição do conteúdo em 320 × 256 px, campos
com fonte de 16 px, teclado e capturas de 320 e 1440 px. Foram corrigidos o
contraste dos links do rodapé compacto e o deslocamento da barra ao iniciar o OCR.

## Metadados e origem

O servidor Next.js local confirmou títulos sem duplicar a marca e URLs canônicas
por página. Os testes cobriram a leitura do host de entrada quando a URL interna
era normalizada, prevenção de redirecionamento em ciclo e retorno de autenticação
sem código na mesma origem. Login e recuperação continuaram acessíveis no domínio
anterior.

A ativação do redirecionamento público dependia da verificação dos dois domínios
no mesmo projeto de produção. O [proxy](../proxy.ts) e a
[regra de rotas públicas](../lib/contracts/site-routing.ts) definem o comportamento
no código. O redirecionamento 301 preserva a consulta e se limita a `GET` e `HEAD`
de conteúdo permitido, sem transferir sessões ou rascunhos entre origens.

## Limites

O teste não confirmou chamadas reais à Groq ou ao Gemini, gravação remota de
resultados, login completo, OAuth, entrega de e-mail ou pagamento pelo Stripe.
A verificação administrativa das URLs de retorno permitidas ficou incompleta.
Não foram testados teclados virtuais de aparelhos físicos nem leitores de tela
com usuários.
