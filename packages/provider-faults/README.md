# provider-faults

Derruba ou atrasa os provedores falsos com o sistema no ar, para teste.

**Estado:** 🟢 em uso · `NR-422`, [spec 015](../../specs/015-qa-evals/spec.md) FR-013

## Como funciona

O teste escreve a falha no Redis (`./control`). A api e o worker, quando sobem com
`PROVIDER_FAULTS=1`, consultam o Redis a cada chamada a um provedor falso. São
processos separados, e nenhum reinicia.

O erro não é imitado: a chamada vai ao adapter **verdadeiro** com a rede trocada, e por
isso o tipo, a mensagem e o prazo são os dele.

| Provedor   | O que cai                                                    | Alvo         | Prazo |
| ---------- | ------------------------------------------------------------ | ------------ | ----: |
| `payments` | o link da cobrança que o Buddy manda ao cliente              | `companyId`  |  15 s |
| `fiscal`   | NFC-e e NFS-e: emitir (worker), consultar e cancelar (api)   | `companyId`  |  20 s |
| `banking`  | a importação do extrato, antes de gravar                     | `companyId`  |  15 s |
| `email`    | todo e-mail da api e do worker com `EMAIL_PROVIDER=log`      | destinatário |  10 s |
| `billing`  | assinar, trocar de plano, cancelar e ver a fatura (só a api) | `companyId`  |  15 s |

## Controle

| Função                                              | O que faz                                                                                    |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `goDown(provedor, alvo)`                            | conexão recusada                                                                             |
| `goDown(provedor, alvo, { afterProcessing: true })` | o provedor fez, e a resposta se perdeu: o caso da cobrança e da nota em dobro                |
| `slowDown(provedor, alvo, ms)`                      | processa e demora a responder; acima do prazo, quem chamou desiste e o provedor já processou |
| `comeBack(provedor, alvo)`                          | volta ao normal                                                                              |
| `hits(provedor, alvo)`                              | quantas chamadas a falha atingiu desde que foi ligada                                        |
| `close()`                                           | desliga só o que este controle ligou, e fecha a conexão                                      |

`EVERYONE` no lugar do alvo atinge todas as lojas do mesmo Redis. A falha vence em 10
minutos (`ttlMs` muda). Valor inválido no Redis, ou Redis fora, conta como nenhuma falha.

## Limites

- **Banco:** o extrato entra por arquivo e não há adapter de rede para copiar (NR-048). O
  erro é o `ErroDeIntegracao` comum, e o prazo é o dos outros.
- **Pagamento:** com `PROVIDER_FAULTS=1` a cobrança usa o gateway falso no lugar do
  Asaas, mesmo sem falha ligada. O webhook continua sendo o do Asaas.
- **Mensalidade no worker:** a varredura não tem provedor falso, e por isso não cai.
- **Resposta 5xx:** só há queda de conexão e demora.
- Os falsos guardam cobrança e assinatura na memória do processo: reiniciar a api as esquece.

## Por que não liga em produção

1. A api e o worker não sobem com `NODE_ENV=production` e `PROVIDER_FAULTS=1`.
2. A composição só carrega o pacote fora de produção, e o pacote se recusa a montar nela.
3. O `.dockerignore` deixa `src/` fora das imagens (`scripts/fake-fora-da-imagem.test.mjs`).
4. `pnpm boundaries` reprova quem o importar fora da composição, ou com `import` estático.

Não há rota HTTP: quem liga a falha precisa de acesso ao Redis.
