# Acesso Max sem restrição de horário

A janela de acesso se aplica ao início de uma atividade. A API pode devolver
um resultado salvo sem repetir a geração, mesmo fora dessa janela.

## Critérios de acesso

- **Plano gratuito.** A [regra de horário](../lib/contracts/operating-hours.ts)
  permite gerar temas, iniciar correções e criar simulados a partir das 7h e
  encerra o acesso às 23h30, em `America/Sao_Paulo`. A edição de rascunhos e
  o OCR não dependem dessa janela.
- **Max.** O [servidor](../lib/server/study-access.ts) consulta a assinatura no
  banco. O acesso integral exige plano Max, estado `active` ou `trialing` e
  validade futura. Agendar o cancelamento para o fim do período não revoga
  antecipadamente o acesso vigente. Veja a [regra da assinatura](../lib/server/subscriptions.ts).
- **Recuperação na API.** Após a autenticação e o controle de frequência, o
  servidor procura a correção ou a tentativa registrada antes de consultar o
  plano. Se o horário impedir uma nova correção, responde com 403 e libera a
  reserva do `submissionId` para uma nova tentativa.
- **Interface.** A [indicação de acesso](../lib/client/use-operating-hours.ts)
  é vinculada ao usuário e ao vencimento. A aba visível consulta
  `/api/assinatura/status` a cada minuto e ao recuperar foco ou visibilidade.
  Uma falha temporária preserva a última indicação válida até expirar. O servidor
  continua responsável por autorizar cada operação.

Ao verificar a recuperação, separe a resposta da API do estado dos botões.
Fora do horário gratuito, a interface pode bloquear o reenvio de uma correção
ou a retomada da preparação de um simulado mesmo quando a API já tem o registro.

## Verificação histórica

Registro de 08/10/2026, incorporado em `2bec021`. A mudança preservou os limites
dos dois planos. Na revisão, eram três gerações de tema, cinco correções e cinco
criações de simulado por minuto, além de dez leituras de imagem por hora. Não
houve alteração de esquema, preço ou cobrança.

- Passaram 172 testes com `npm run test:systems`, incluindo validade do Max,
  bloqueio fora do horário, limites, recuperação, liberação da reserva e
  interpretação das respostas de assinatura.
- `npm run lint`, `npx tsc --noEmit` e `npm run build` passaram, incluindo a
  geração do sitemap.
- A regressão do [status de assinatura](../tests/systems/subscription-status.test.ts)
  distinguiu falha temporária de autenticação (503) de sessão ausente ou rejeitada
  (`authenticated: false`).
- Passaram 11 cenários de navegador sem registro de `pageerror`. Foram exercitados
  os dois planos em horários distintos, ações do Max de madrugada, expiração por
  tempo, foco e visibilidade, troca de usuário, validade inválida, renovação,
  cancelamento, falha de rede e resposta inválida.

A autenticação e as APIs foram simuladas. A execução não usou assinantes ou
gravações de produção nem chamadas reais a Groq, Gemini ou Stripe. Esses resultados
não confirmam a versão implantada ou o estado atual de assinaturas.
