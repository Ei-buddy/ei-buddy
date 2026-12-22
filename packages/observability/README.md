# observability

Leva o erro inesperado para fora do servidor, sem dado pessoal.

**Estado:** 🟢 em uso por `api` e `worker` · `NR-301`,
[ADR-0018](../../docs/decisoes/adr/0018-sentry-e-posthog.md)

## Responsabilidade

Receber um erro e alguns ids, montar um evento só com o que pode sair e entregar ao
Sentry. E avisar o time no Discord quando o erro exige ação imediata (NR-305).

**O que não faz:** decidir se um erro é inesperado (é do app), gravar log, medir
tempo (NR-307) ou contar cliques (NR-312).

## Fronteiras

|                       |                                                                              |
| --------------------- | ---------------------------------------------------------------------------- |
| **Depende de**        | `contracts`, `@sentry/node`                                                  |
| **Proibido importar** | `core`, `db`, `domain`, `agent` — regra `observabilidade-nao-importa-nucleo` |
| **Quem depende**      | só os apps — regra `nucleo-nao-conhece-observabilidade`                      |

| Entrada          | O que tem                                                                          | Quem usa        |
| ---------------- | ---------------------------------------------------------------------------------- | --------------- |
| `.`              | a porta `ErrorReporter`, a lista (`createBeforeSend`), o portão                    | qualquer app    |
| `./node`         | `createErrorReporter`, `createTeamAlerts`, `createDiscordChannel`, `reportCrashes` | `api`, `worker` |
| `./test-support` | o Sentry e o Discord de mentira, que guardam os bytes                              | testes          |

A entrada `.` não carrega SDK nenhum.

## O que sai

É uma lista do que **pode** sair, em `src/allowed-event.ts`. O evento é remontado do
zero: o que o SDK acrescentar sozinho não está na lista, então não vai.

| Campo                                                     | Formato aceito                           |
| --------------------------------------------------------- | ---------------------------------------- |
| ferramenta do Buddy                                       | `create_sale`, nunca o que ela recebeu   |
| serviço, ambiente, versão                                 | valores conhecidos; a versão é o commit  |
| rota **modelo** e método, ou fila, tentativa e teto       | `/customers/:id`, nunca a URL pedida     |
| `requestId`, `companyId`, `userId`, referência do job     | só UUID                                  |
| tipo do erro                                              | o nome da classe                         |
| código do Postgres, tabela e restrição; provedor e status | nomes e números do nosso código          |
| stack                                                     | arquivo a partir da raiz, função e linha |

**A mensagem do erro não sai.** Ela cita o e-mail repetido, o CPF recusado, a frase
que a lojista mandou. No lugar vai o código (`sqlstate=23505 table=customers`). O
texto do próprio Node (`Cannot read properties of undefined`) sai sem os valores.

Campo novo entra na lista com um formato e com um teste.

## O que avisa no Discord

`src/alerts/` decide, e não uma regra no Sentry: assim o alerta tem teste e continua valendo
com o Sentry fora do ar ou sem conta.

| Arquivo                  | O que decide                                                          |
| ------------------------ | --------------------------------------------------------------------- |
| `critical-operations.ts` | as rotas, filas e ferramentas que avisam na primeira falha            |
| `error-identity.ts`      | o que é "o mesmo erro": área, tipo, código da falha e ponto do código |
| `alert-throttle.ts`      | um por hora, no Redis; com ele fora, na memória do processo           |
| `alert-message.ts`       | o texto, só com o que passou pela lista acima                         |
| `discord-channel.ts`     | o envio, com três tentativas em até 2 minutos                         |

Rota, fila ou ferramenta nova de venda, nota ou cobrança fora da lista reprova
`critical-operations.test.ts`, na api e no worker. Sistema fora do ar, worker parado e fila
atrasada são do vigia externo, `scripts/vigia.mjs`.

## Quando não envia

`sentryOffReason` diz por quê, e o app registra na subida: sem chave, chave ilegível,
chave fora da União Europeia, ou produção sem o Sentry em `OPERADORES_DECLARADOS`
(`contracts`), que é o portão da política de privacidade (NR-302).

## Testes

```bash
pnpm --filter @na-regua/observability test
```

Usam o SDK de verdade com um transporte falso, e varrem o envelope **inteiro** que
iria pela rede, com CPF, telefone, e-mail, nome e valor. Um teste sobe um servidor
local e confere também o pedido HTTP. Teste que só confere que `report` foi chamado
não prova nada aqui.

## Variáveis de ambiente

`SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `DEPLOY_TAG`, `DISCORD_ALERTS_WEBHOOK_URL` e
`SENTRY_ORG_SLUG`, lidas pelo app
([`ambientes.md`](../../docs/engenharia/ambientes.md)).
