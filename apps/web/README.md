# web

Next.js — backoffice, catálogo público e landing.

**Estado:** 🟡 scaffold do Next.js · `NR-013`, `NR-072`, `NR-074`, `NR-075`, `NR-076`

## Responsabilidade

O que é melhor em tela grande: relatórios, conciliação bancária, cadastros em
lote, gestão de assinatura. Mais o catálogo público e a landing.

**O que não faz:** regra de negócio. Fala com a API por HTTP.

## Fronteiras

|                       |                                                              |
| --------------------- | ------------------------------------------------------------ |
| **Depende de**        | `ui`, `contracts`, `money`, `observability` + a API por HTTP |
| **Proibido importar** | `core`, `db`, `domain`                                       |

## Superfícies

| Superfície               | Público           | Autenticação |
| ------------------------ | ----------------- | ------------ |
| Backoffice               | lojista, contador | ✅           |
| Catálogo público da loja | cliente final     | ❌           |
| Landing                  | visitante         | ❌           |

O catálogo é público e por empresa: cuidado redobrado para não vazar dado de
outra loja nem informação interna (custo, margem, estoque exato).

## Pacotes internos precisam de transpilação

Os pacotes do workspace exportam TypeScript direto de `src/` (padrão _internal
packages_), então o `next.config.ts` declara:

```ts
transpilePackages: [
  '@na-regua/ui',
  '@na-regua/contracts',
  '@na-regua/money',
  '@na-regua/observability',
]
```

Sem isso o build quebra. O ganho: não existe passo de build entre editar um
pacote e ver a mudança no aplicativo.

## Tipos de rota

O Next 16 gera `LayoutProps` e `PageProps` em `.next/types`. Num checkout limpo
esses tipos não existem ainda, e `tsc --noEmit` falha. Por isso o script de
typecheck roda `next typegen` antes:

```json
"typecheck": "next typegen && tsc --noEmit"
```

## Variáveis de ambiente

`API_URL`, `WEB_PORT`. Nada com prefixo público pode conter segredo. O servidor lê também
`SENTRY_DSN`, `SENTRY_ENVIRONMENT` e `DEPLOY_TAG`
([`ambientes.md`](../../docs/engenharia/ambientes.md)).

## Erros

Uma tela que quebra chama `captureScreenError(erro)`, de `src/lib/error-capture.ts`, e
recebe o código do erro. É o único ponto de captura do navegador. O que ninguém tratou
já é capturado (`src/instrumentation-client.ts`), e o que quebra no servidor do Next
também (`src/instrumentation.ts`).

As telas de erro (`error.tsx`, `app/error.tsx` e `global-error.tsx`) mostram esse código e
"Avisar o suporte" (`src/lib/screen-report.ts`), que abre um chamado comum só com o código,
a rota modelo e a versão. O fluxo está em `e2e/17-tela-de-erro.spec.ts`.

Tela nova entra em `SCREENS`, em `src/lib/route-model.ts`; um teste cobra. O caminho até
o Sentry e o que sai estão em
[`packages/observability`](../../packages/observability/README.md).

## Eventos de uso

A tela registra o que a pessoa fez com `trackUsage(nome)`, de `src/lib/usage-events.ts`, ou com
`useTrackOnOpen(nome)`, quando o evento é a própria tela aparecer (NR-413). Só com os nomes de
origem `screen` do [catálogo](../../packages/contracts/src/usage/usage-catalog.ts): o que o
servidor sabe, como a venda concluída, sai do servidor.

Os eventos esperam na memória da aba e vão em lote para `/api/uso`, que os repassa à api. Sem
script de terceiro, sem cookie e sem nada guardado no aparelho. O lote que falha se perde: medir
não pode atrapalhar quem vende.

**Venda abandonada** é a iniciada e não concluída que a pessoa limpou, deixou saindo da tela ou
perdeu fechando a aba (`src/lib/sale-usage.ts`). A última ação é o evento anterior, na mesma
loja. Se a venda pode ter sido gravada, ela não conta como abandonada.

## Desenvolvimento

```bash
pnpm --filter @na-regua/web dev    # http://localhost:3000
```
