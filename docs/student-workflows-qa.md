# Recuperação do trabalho em Questões, Redação e Notícias

Registro histórico de 30/09/2026, revisado em `5e95bbd`. A mudança tratou da
recuperação após falhas, do isolamento por usuário e da navegação. Manteve os
formatos das APIs, os provedores, as dependências e o esquema do banco.
Para validar uma nova alteração, consulte os
[critérios por área](../CONTRIBUTING.md#manual-qa-by-area).

## Verificações automatizadas

| Comando | Resultado registrado |
| --- | --- |
| `npm run test:systems` | Passaram 33 testes em 4 arquivos com dados em memória e provedores simulados. |
| `npm run lint` e `npx tsc --noEmit` | Passaram. |
| `npm run build` | Passou com Next.js 16.2.6 e Turbopack, incluindo a verificação de tipos, 33 páginas e o sitemap. |
| `npm run verify:open-source` | Passou para a árvore examinada. |
| `git diff --check` | Passou. |
| `npm run verify:history-clean` | O registro indicava a exigência antes da publicação, mas não informou o resultado. |

Os testes cobriram isolamento e descarte de rascunhos, invalidação entre abas,
falhas de armazenamento, preservação de IDs e respostas, tempo de espera,
limites de entrada, horário de São Paulo e controle de consultas concorrentes.
No detalhe da notícia, verificaram falha de artigos relacionados, sanitização,
serviço indisponível e resposta 404 para artigo inexistente.

Uma compilação intermediária falhou ao resolver as fontes no Turbopack. Depois
de encerrar o servidor local e isolar os artefatos de `.next/`, a compilação
limpa passou sem mudar o layout ou as fontes. As diferenças incidentais em
`public/sitemap.xml` e `public/robots.txt` foram revisadas e retiradas da alteração.

## Navegador com respostas controladas

Passaram 19 cenários em Chromium isolado, sem exceções JavaScript. O ambiente
externo ao repositório usou componentes e CSS do projeto, autenticação simulada
e respostas controladas das APIs.

| Área | Cenários exercitados |
| --- | --- |
| Questões | Botões de opção por teclado, retorno à questão anterior, contagem e revisão da primeira pendência. Repetição do mesmo PATCH sem novo POST após perda da resposta e recarga da página. Recuperação de 404 e 410, troca de usuário, expiração e logout. |
| Redação | Recuperação de texto e tema, isolamento por usuário, expiração e descarte confirmado. Reenvio com o mesmo `submissionId` e limpeza após salvar. Troca para tema manual durante a geração, textos de apoio expansíveis, limites sem truncamento, bloqueio durante a correção e justificativa de fuga ao tema. |
| OCR | Conexão perdida e resposta 429, espera e nova tentativa com a mesma foto, comparação com o original, substituição confirmada e cancelamento sem perder a revisão. |
| Notícias | Erro de busca distinto de resultado vazio, acionamento da síntese, termo e modo na URL, voltar e avançar. Descarte de respostas atrasadas, limpeza durante a busca, paginação sem perder posição nem duplicar artigos, alternativa ao bloqueio da área de transferência e leitura de conteúdo formatado. |
| Acessibilidade e armazenamento | Edição com armazenamento corrompido ou indisponível, ordem do foco e preferência por movimento reduzido. |

Outros quatro cenários passaram. Eles cobriram falha dos destaques com e sem
conteúdo inicial, atualização do horário a cada minuto ou no retorno do foco e
logout entre abas sem gravações tardias. Os cenários afetados pelo ajuste dos
botões da redação em 320 px foram repetidos.

No servidor Next.js local com compilação de produção, passaram três cenários
adicionais de busca. Eles cobriram erro, resultado vazio, ação de resumo,
consultas antigas, limpeza e histórico de `/noticias/pesquisa`. As APIs continuaram
simuladas e o perfil recusou métricas opcionais.

A revisão cobriu larguras de 320, 390, 768, 1024 e 1440 px, orientação horizontal
de 844 × 390 px e ampliação do texto a 200%. Não houve rolagem horizontal indevida
e os campos mantiveram fontes de pelo menos 16 px. A revisão também incluiu
navegação por teclado e a árvore de acessibilidade dos controles de seleção.

## Limites

A execução não cobriu login real, persistência remota autenticada, chamadas a
Groq ou Gemini, leitores de tela reais, zoom nativo do navegador, dispositivos
físicos ou outros navegadores. A [validação de publicação](../CONTRIBUTING.md#publication)
é independente desses resultados. Evidências de incidentes devem permanecer
privadas conforme a [política de segurança](../SECURITY.md).
