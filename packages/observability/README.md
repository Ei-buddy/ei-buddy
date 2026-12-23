# observability

Leva o erro inesperado para fora do servidor, sem dado pessoal.

**Estado:** 🟢 em uso por `api`, `worker`, `web` e `mobile` · `NR-401`, `NR-403`, `NR-407`,
[ADR-0018](../../docs/decisoes/adr/0018-sentry-e-posthog.md)

## Responsabilidade

Receber um erro e alguns ids, montar um evento só com o que pode sair e entregar ao
Sentry. Avisar o time no Discord quando o erro exige ação imediata (NR-405). E medir
quanto cada rota, provedor e fila demora (NR-407).

**O que não faz:** decidir se um erro é inesperado (é do app), gravar log ou contar
cliques, que é da api ([`usage-events`](../../apps/api/README.md#eventos-de-uso), NR-412).

## Fronteiras

|                       |                                                                              |
| --------------------- | ---------------------------------------------------------------------------- |
| **Depende de**        | `contracts`, `@sentry/node`, `@sentry/core`                                  |
| **Proibido importar** | `core`, `db`, `domain`, `agent` — regra `observabilidade-nao-importa-nucleo` |
| **Quem depende**      | só os apps — regra `nucleo-nao-conhece-observabilidade`                      |

| Entrada          | O que tem                                                                                                                                            | Quem usa          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `.`              | a porta `ErrorReporter`, a lista (`createBeforeSend`), o portão                                                                                      | qualquer app      |
| `./node`         | `createErrorReporter`, `createTeamAlerts`, `createDiscordChannel`, `reportCrashes`, `createPerformanceMonitor`, `readResponseTimes`, `readIncidents` | `api`, `worker`   |
| `./client`       | `createClientErrorReporter`: o erro de tela, sem SDK                                                                                                 | `web`, `mobile`   |
| `./relay`        | `createErrorRelay`: do servidor do site para o Sentry                                                                                                | servidor do `web` |
| `./test-support` | o Sentry e o Discord de mentira, que guardam os bytes                                                                                                | testes            |

As entradas `.` e `./client` não carregam SDK nenhum.

Os imports internos terminam em `.ts`, e não em `.js`: o bundler do Next não acha o
`.ts` por trás de um `.js`, e o site usa este código em tempo de execução.

## O erro do site e do app

```
navegador ─┐
           ├─► POST /api/erros (servidor do site) ─► Sentry
aparelho  ─┘
```

A tela monta o evento com a mesma lista e o entrega ao **nosso** servidor. Ele confere
tudo de novo (`reviewEvent`: a rota é pública), põe a empresa e o usuário da sessão,
carimba o ambiente e envia. Assim o Sentry não vê o IP de quem usa, a chave não sai do
servidor, e o site e o app ganham 4 KB em vez de uns 20 a 30 KB de SDK (gzip).

Sem rede, o erro espera em memória (até 10). Nada vai para disco, cookie ou
`localStorage`. Até 10 erros por minuto por tela aberta; a rota aceita 20 por minuto por
endereço e 120 no total.

O **código do erro** que `capture` devolve é o `event_id` do Sentry.

### Mapas de código

`scripts/source-maps.mjs` envia os mapas e os **apaga** do build. O Sentry acha o mapa
pela versão e pelo nome do arquivo, que `src/stack-frames.ts` (`PUBLISHED_FILES`) escreve:
mudar um lado sem o outro volta a mostrar código minificado.

## O que sai

É uma lista do que **pode** sair, em `src/allowed-event.ts`. O evento é remontado do
zero: o que o SDK acrescentar sozinho não está na lista, então não vai.

| Campo                                                     | Formato aceito                           |
| --------------------------------------------------------- | ---------------------------------------- |
| ferramenta do Buddy                                       | `create_sale`, nunca o que ela recebeu   |
| serviço, ambiente, versão                                 | valores conhecidos; a versão é o commit  |
| rota **modelo** e método, ou fila, tentativa e teto       | `/customers/:id`, nunca a URL pedida     |
| `requestId`, `companyId`, `userId`, referência do job     | só UUID                                  |
| `digest` do Next, que liga a tela ao erro do servidor     | só número                                |
| tipo do erro                                              | o nome da classe                         |
| código do Postgres, tabela e restrição; provedor e status | nomes e números do nosso código          |
| stack                                                     | arquivo a partir da raiz, função e linha |

**A mensagem do erro não sai.** Ela cita o e-mail repetido, o CPF recusado, a frase
que a lojista mandou. No lugar vai o código (`sqlstate=23505 table=customers`). O
texto do próprio motor (`Cannot read properties of undefined`) sai sem os valores.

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
| `incident-log.ts`        | quando cada erro novo e cada job descartado aconteceu, para a semana  |

Rota, fila ou ferramenta nova de venda, nota ou cobrança fora da lista reprova
`critical-operations.test.ts`, na api e no worker. Sistema fora do ar, worker parado e fila
atrasada são do vigia externo, `scripts/vigia.mjs`.

### O que quebrou na semana (NR-406)

`readIncidents(redis, { from, to })` devolve os erros novos, os jobs descartados por fila e em
quantas horas api **e** worker estavam contando. Nunca lança: Redis fora, ou ninguém contando,
é `no_data`. No Redis ficam só a impressão digital do erro (90 dias), o nome da fila e a hora
(35 dias). A contagem liga e desliga com o webhook, como os alertas, e vale em todo ambiente:
"novo" aqui inclui a falha em venda, nota ou cobrança, que avisa na hora.

## Tempo de resposta (NR-407)

São duas medidas independentes, em `src/performance/`:

|                | Tempo de resposta                    | Traço                                         |
| -------------- | ------------------------------------ | --------------------------------------------- |
| O que responde | "qual é o p95 desta rota na semana?" | "onde esta requisição gastou o tempo?"        |
| Quanto entra   | **todas** as respostas               | uma em cada dez (`SENTRY_TRACES_SAMPLE_RATE`) |
| Onde fica      | Redis, contagem por faixa e por hora | Sentry                                        |
| Sem Sentry     | continua                             | não existe                                    |
| Guardado por   | 35 dias                              | o prazo do plano do Sentry                    |

A gravação é a cada 15 s, fora da requisição. Com o Redis fora, a soma espera em memória
(até 48 horas). Um processo morto à força perde os últimos 15 s.

### Ler o p95 de um período

```ts
const reading = await readResponseTimes(redis, {
  from: new Date('2026-12-14T03:00:00Z'), // segunda, 0h em Brasília
  to: new Date('2026-12-21T03:00:00Z'), // a segunda seguinte, que não entra
})
if (reading.status === 'no_data') return 'sem dado' // Redis fora, ou nada medido
const over = reading.times.filter(({ status }) => status === 'over')
```

Nunca lança e nunca espera mais de 5 s. Cada item tem `kind` (`route`, `provider`, `job`
ou `buddy`), `name`, `count`, `p95Ms`, `target` e `status` (`within`, `over` ou
`no_target`). `p95Ms` é o **teto da faixa** em que o p95 caiu, então se escreve "até
500 ms"; `Infinity` é acima de 60 s. As metas são tetos de faixa: dentro ou fora é exato.
`count` baixo pesa pouco: em cinco respostas, uma lenta já é o p95. `measuredHours` diz
em quantas horas houve medida.

Na mão: `pnpm --filter @na-regua/api tempos-de-resposta`.

### Metas

Ficam só em `response-time-targets.ts`, copiadas dos
[requisitos](../../docs/produto/requisitos-nao-funcionais.md); um teste compara os dois.
Provedor, fila, `POST /agent/messages` e `POST /webhooks/whatsapp` não têm meta própria. A
do Buddy (RNF-006) é medida por resposta, em `buddy`: `answer` e `proposal`.

### O que sai no traço

A lista é `allowed-trace.ts`, separada da do erro. Saem a rota modelo ou a fila, o método, o
status HTTP, o nome da função do caso de uso, o nome do provedor, os tempos e o
`requestId`. O id do traço **é** o `requestId` sem hifens. Loja e usuário não saem: o log
tem os dois. Nenhum passo de banco: SQL não sai.

| Passo         | De onde vem                                                         |
| ------------- | ------------------------------------------------------------------- |
| `handler`     | toda rota, sozinho                                                  |
| `use_case`    | `traced(registerSale)(deps, ctx, input)`; no Buddy, toda ferramenta |
| `http.client` | todo `fetch` do processo, sozinho (`provider-calls.ts`)             |
| `email`       | `withEmailDelivery`                                                 |

Provedor novo nasce medido como `other`; o servidor dele entra na lista de
`provider-calls.ts`. Fila nova leva `...queueTrace()` nas opções do `add`, e o job continua o
traço de quem o pediu.

### A cota

O Sentry inclui 5 milhões de spans por mês, no plano grátis e no Team
([preços](https://sentry.io/pricing/), consultado em 22/12/2026), e a própria requisição
conta como um. Com 4 por requisição e 10% de amostra: 5.000.000 ÷ (4 × 0,1) = 12,5 milhões
de requisições por mês, umas 400 mil por dia. Acima disso, baixe a taxa. Cada traço para em 50 passos.

### Quanto custa

`pnpm --filter @na-regua/api medir:instrumentacao` compara a mesma rota com e sem medida. O
teto é 20 ms no p95 (SC-007). Fica fora da CI, porque tempo em máquina dividida oscila.

## Quando não envia

`sentryOffReason` diz por quê, e o app registra na subida: sem chave, chave ilegível,
chave fora da União Europeia, ou produção sem o Sentry em `OPERADORES_DECLARADOS`
(`contracts`), que é o portão da política de privacidade (NR-402). Os traços seguem os
mesmos portões, e `SENTRY_TRACES_SAMPLE_RATE=0` desliga só eles.

## Testes

```bash
pnpm --filter @na-regua/observability test
```

Usam o SDK de verdade com um transporte falso, e varrem o envelope **inteiro** que
iria pela rede, com CPF, telefone, e-mail, nome e valor. Um teste sobe um servidor
local e confere também o pedido HTTP. Teste que só confere que `report` foi chamado
não prova nada aqui.

## Variáveis de ambiente

`SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_TRACES_SAMPLE_RATE`, `DEPLOY_TAG`, `DISCORD_ALERTS_WEBHOOK_URL` e
`SENTRY_ORG_SLUG`, lidas pelo app
([`ambientes.md`](../../docs/engenharia/ambientes.md)).
