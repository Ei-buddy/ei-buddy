# usage-events

O envio dos eventos de uso ao PostHog, só com o que a lista permite.

**Estado:** 🟢 em uso pela `api` e pelo `worker` · `NR-412`, `NR-413`

## Responsabilidade

Dizer se o envio pode ser ligado, conferir cada evento na saída e entregá-lo em lote, sem
fazer ninguém esperar.

**O que não faz:** decidir quando um evento acontece, nem se a loja é medida. Isso é de `core`.

## Fronteiras

|                       |                                                                                  |
| --------------------- | -------------------------------------------------------------------------------- |
| **Implementa**        | `UsageEventSink`, declarada por [`core`](../core/README.md)                      |
| **Depende de**        | `contracts` e `posthog-node`                                                     |
| **Proibido importar** | `core`, `db`, `domain` — regra `adapter-nao-importa-core`                        |
| **Quem depende**      | só `api` e `worker` — regra `envio-de-eventos-so-no-servidor`. Site e app, nunca |

Morava em `apps/api`. Virou pacote quando o worker passou a contar a nota autorizada e a
recusada: um app não importa o outro, e duas cópias do filtro divergiriam.

## O que tem aqui

- `posthog-gate.ts`: o portão. Desligado, sem chave, chave de leitura ou servidor fora da
  União Europeia: não liga, e diz por quê. Em produção exige a política de privacidade que
  cita o PostHog no ar.
- `posthog-sink.ts`: o filtro da saída e o envio. A pessoa (`distinct_id`) é a **loja**; quem
  usou vai em `user_id`.
- `test-support`: um PostHog falso que guarda tudo o que chega pela rede, e que também sabe
  travar.

## Variáveis de ambiente

`USAGE_EVENTS_ENABLED`, `POSTHOG_PROJECT_KEY` e `POSTHOG_HOST` — as mesmas nos dois processos
(`usageEventsEnvShape`, em [`packages/env`](../env/README.md)). O interruptor desliga os dois.
