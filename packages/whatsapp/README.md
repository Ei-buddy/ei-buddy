# whatsapp

Adapter do provedor de WhatsApp.

**Estado:** 🟡 porta e adapter falso prontos (`NR-045`) · 🟡 adapter Meta e rota de webhook na API (`NR-046`, aceite no chip ainda ⬜ — ver [quickstart](../../specs/009-conversa-agente-whatsapp/quickstart.md))

## Responsabilidade

Enviar e receber mensagens, e verificar a assinatura dos webhooks recebidos.

**O que não faz:** decidir regra de negócio. O adapter traduz entre a porta e o
provedor — nada mais.

## Fronteiras

|                       |                                                            |
| --------------------- | ---------------------------------------------------------- |
| **Implementa**        | `MessageSender`, declarada por [`core`](../core/README.md) |
| **Depende de**        | `contracts`, `money`                                       |
| **Proibido importar** | `core`, `db`, `domain` — a seta aponta para dentro         |
| **Quem depende**      | a raiz de composição de `api` e `worker`                   |

A proibição de importar `core` é verificada na CI pela regra
`adapter-nao-importa-core`. Adapter que conhece `core` não é substituível — e
substituibilidade é a única razão de ele existir.

## O que a porta precisa cobrir

| Capacidade                                                        | Requisito                                                                                                                        |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Enviar mensagem de texto e mídia                                  | [RF-015](../../docs/produto/requisitos-funcionais.md)                                                                            |
| Receber webhook com assinatura verificada                         | [RNF-028](../../docs/produto/requisitos-nao-funcionais.md)                                                                       |
| Respeitar consentimento e opt-out                                 | [RF-016](../../docs/produto/requisitos-funcionais.md)                                                                            |
| Vincular número à empresa (celular do owner; a regra é de `core`) | [RF-094](../../docs/produto/requisitos-funcionais.md) · [ADR-0012](../../docs/decisoes/adr/0012-identidade-do-canal-whatsapp.md) |
| Ignorar mensagem de número não vinculado, sem vazar informação    | [RF-095](../../docs/produto/requisitos-funcionais.md)                                                                            |

## Consentimento não é opcional

Enviar mensagem a cliente final **sem consentimento registrado** é sanção da
ANPD e denúncia por spam — ameaça T3 do
[modelo de ameaças](../../docs/arquitetura/seguranca.md#modelo-de-ameaças).
A verificação acontece em `core`, antes de chegar aqui, mas o adapter não deve
oferecer caminho que a contorne.

**Como a porta cumpre isso:** todo pedido de envio carrega `consent`, e o tipo
não permite omitir. Isso **não verifica** consentimento — quem verifica é
`core`, que tem o cadastro do cliente. O que o campo faz é tornar o
esquecimento _inexpressável_: não existe chamada de envio sem declarar a base.

| Base              | Quando vale                                                      |
| ----------------- | ---------------------------------------------------------------- |
| `customer_opt_in` | cliente registrou consentimento; carrega **quando**              |
| `own_user`        | destinatário é a própria lojista — não é marketing para terceiro |
| `service_reply`   | resposta dentro de conversa que o cliente iniciou                |

E a porta **não tem envio em massa**: um método que aceitasse lista de
destinatários seria o caminho mais curto entre este sistema e uma denúncia por
spam. Enviar para muitos é enfileirar muitos envios.

## A janela de atendimento de 24 horas

A regra do provedor que mais surpreende quem nunca integrou: passadas 24 horas
desde a última mensagem **do cliente**, só sai mensagem de modelo aprovado.

Isso volta como `outside_service_window` — uma recusa explícita, e não uma
falha. A distinção importa porque **retentar não resolve**: sem ela, alguém
reenfileira a mesma mensagem para sempre.

O envio de mensagem de modelo **não está na porta** ainda: nome, idioma e
variáveis são do Graph (`type: template`). Entra com `NR-046`, no adapter,
sem vazar o vocabulário da Meta para `core`.

## O adapter não interpreta

Duas coisas que ele deliberadamente **não** decide:

- **se o número está vinculado a uma empresa** ([RF-094](../../docs/produto/requisitos-funcionais.md),
  [ADR-0012](../../docs/decisoes/adr/0012-identidade-do-canal-whatsapp.md)).
  Depende de `users.phone` do owner. E [RF-095](../../docs/produto/requisitos-funcionais.md)
  exige ignorar número não vinculado _sem revelar informação_ — o que significa
  que quem responde não pode ser o adapter.
- **se um texto é pedido de opt-out.** "PARAR" é opt-out? Depende de regra, e
  regra é de `core`. Adapter que interpreta é adapter que precisa ser reescrito
  quando a regra muda.

## O vínculo do número é a credencial

Uma mensagem de texto não carrega credencial. O celular obrigatório do owner
no cadastro faz esse papel
([ADR-0012](../../docs/decisoes/adr/0012-identidade-do-canal-whatsapp.md)) —
com todas as consequências, inclusive a fragilidade a SIM swap. Ver
[`seguranca.md`](../../docs/arquitetura/seguranca.md#autenticação-do-canal-whatsapp).

## Caminho ao vivo (Meta)

Com `WHATSAPP_PROVIDER=meta` e as cinco variáveis preenchidas, a conversa da
dona entra e sai por `GET` e `POST /webhooks/whatsapp` em `apps/api` — handshake
de verificação, `POST` com corpo bruto e HMAC, `readInbound` e envio via
`criarRemetenteMeta`. Quem interpreta vínculo, silêncio e turno do assistente é
`core` + `agent`; este pacote só traduz Graph e webhook.

**Fora desta fatia da NR-046:** cobrança ao cliente final (`sendCustomerCharge`,
fila `whatsapp-send`) e envio de modelo aprovado. Até tarefa própria, o Buddy só
prepara a cobrança e o link, e diz que quem manda é a loja (NR-436). A recusa `outside_service_window` não ganha retentativa com
template aqui.

Detalhe de arquitetura: [`meta-cloud-api.md`](../../docs/arquitetura/integracoes/meta-cloud-api.md).
Aceite manual no número de teste: [quickstart seção 3](../../specs/009-conversa-agente-whatsapp/quickstart.md#3-aceite-no-número-de-teste-manual).

## Modo falso

`WHATSAPP_PROVIDER=fake` responde de forma determinística, sem rede. O sistema
sobe local e na CI sem credencial Meta; o harness `POST /agent/messages` e o
worker de envio seguem no falso. Ambiente com chip de verdade usa `meta` na rota
acima ([ADR-0014](../../docs/decisoes/adr/0014-meta-cloud-api.md)).

**O adapter falso implementa a mesma porta, inclusive os caminhos de erro.**
Falso que só devolve sucesso esconde exatamente o que precisa ser testado.

Aqui isso pesa mais que nas outras portas, porque **nenhuma** das recusas de
envio é falha de infraestrutura: número sem WhatsApp, cliente que bloqueou a
loja, janela de 24 horas, limite de taxa. Todas são resultado, e cada uma pede
tratamento diferente em `core`.

```ts
import { createFakeMessageSender } from '@na-regua/whatsapp'

const remetente = createFakeMessageSender()
const bloqueado = createFakeMessageSender({
  recusas: { '5541999990000': 'blocked_by_recipient' },
})
```

| Opção                   | O que provoca                                                        |
| ----------------------- | -------------------------------------------------------------------- |
| `webhookSecret`         | troca o segredo do HMAC                                              |
| `recusas`               | mapa de número → motivo de recusa                                    |
| `limitePorEmpresa`      | envios permitidos antes de `rate_limited`, **por empresa**           |
| `falhaDeInfraestrutura` | **lança**, porque não é recusa de destinatário — é job para retentar |
| `falhaDePresenca`       | lido ou digitando falham sem lançar; a resposta em texto segue       |

`assinar()`, `corpoDeEntrada()` e `corpoDeRecibo()` são apoio de teste — não
fazem parte da porta. `corpoDeEntrada` monta o corpo **aninhado** que o provedor
manda de verdade (`entry[].changes[].value.messages[]`), e `corpoDeRecibo` monta
o recibo de entrega, que chega no **mesmo endpoint** em `statuses` em vez de
`messages` e precisa ser ignorado — responder 4xx a ele faria o provedor
reentregar para sempre.

> A janela de 24h do falso é indexada pelo número do **cliente**, não pelo par
> (loja, cliente): no recebimento o adapter conhece o número da loja, no envio
> conhece a empresa, e ele não tem como ligar os dois — esse mapa é de `core`
> (RF-094). O adapter real troca isso pelo id de conversa da Cloud API.

## Fake WhatsApp

O modo falso troca o **adapter**. O Fake WhatsApp (`src/fake-meta/`) troca a
**Meta**: é um servidor HTTP que recebe o que o adapter real envia e entrega ao
webhook real a mensagem assinada. Com ele a conversa inteira roda sem credencial.

```ts
import { startFakeMeta } from '@na-regua/whatsapp/fake-meta'

const fake = await startFakeMeta({ phoneNumberId, apiToken, appSecret })
// a api sobe com WHATSAPP_PROVIDER=meta e WHATSAPP_API_BASE_URL=fake.url
await fake.connectWebhook('http://127.0.0.1:3333/webhooks/whatsapp', verifyToken)

await fake.sendText({ from: '5541988887777', text: 'quanto tenho de café?' })
const respostas = await fake.waitForMessages('5541988887777', 1)
```

| Função              | O que faz                                                               |
| ------------------- | ----------------------------------------------------------------------- |
| `connectWebhook`    | handshake `GET`, como o painel da Meta, e guarda o endereço             |
| `sendText`          | escreve como a lojista; `sentAt` permite atrasar                        |
| `sendBatch`         | várias mensagens, ou mensagens e recibos, em uma entrega só             |
| `redeliver`         | entrega de novo o mesmo corpo                                           |
| `deliver`           | entrega um corpo qualquer, assinado                                     |
| `sent`, `presence`  | o que saiu para o WhatsApp, e os sinais de lido e digitando             |
| `waitForMessages`   | espera as respostas a um número                                         |
| `onSent`            | avisa a cada mensagem que sai                                           |
| `onRefused`         | avisa a cada envio recusado                                             |
| `openServiceWindow` | o número escreveu agora, sem passar pelo webhook                        |
| `interceptSend`     | opção de partida: recusa ou atrasa um envio (`graphError` monta o erro) |

O que a Meta faz de ruim:

| Situação             | Como ligar                                                                          |
| -------------------- | ----------------------------------------------------------------------------------- |
| Duplicata            | `redeliver(id)`                                                                     |
| Atraso               | `sendText({ ..., sentAt })`                                                         |
| Rajada               | vários `sendText` com `Promise.all`, porque o webhook só responde depois do turno   |
| Ordem trocada        | na rajada, `sentAt` da segunda antes da primeira                                    |
| Lote                 | `sendBatch(itens, { groupedBy: 'messages' \| 'changes' \| 'entry' })`               |
| Janela de 24 horas   | é regra: só sai texto para quem escreveu há até 24 horas; `advanceTime(ms)` a vence |
| Número sem WhatsApp  | `removeFromWhatsApp(numero)`; `returnToWhatsApp(numero)` desfaz                     |
| Limite de envio      | `limitSends(quantas)`; `limitSends(undefined)` tira                                 |
| Queda                | `goDown()` e `comeBack()`                                                           |
| Falha avisada depois | `sendBatch([{ messageId, to, status: 'failed', errorCode }])`                       |

A Meta recusa na resposta do envio ou depois, em um recibo `failed`. As recusas
do Fake saem na resposta.

Exemplos: `conversa-pelo-whatsapp.test.ts` e `whatsapp-com-falhas.test.ts`, em
`apps/api/src/e2e/`.

**Não vai para produção.** O `.dockerignore` deixa a pasta fora das imagens, o
`pnpm boundaries` reprova código de produção que a importe, e a api não sobe em
produção com `WHATSAPP_API_BASE_URL` diferente do endereço oficial.

O Fake também aceita botões e listas (`type: interactive`), com os limites da
Meta, e entrega o toque neles por `sendBatch`. O Buddy ainda não manda nenhum dos
dois, e o adapter lê o toque como mensagem sem texto.

## Chat local

Uma tela no navegador para conversar com o Buddy, sem credencial da Meta:

```bash
pnpm infra:up      # Postgres e Redis no ar
pnpm db:migrate    # tabelas em dia
pnpm chat:local    # abre em http://127.0.0.1:4020
```

É preciso ter o `.env` do `pnpm setup`. Não é preciso ter o `pnpm dev` no ar, nem
mudar o `.env`: o comando sobe o próprio Fake e a própria rota do webhook, com a
mesma composição da api. Se faltar algo, ele diz o quê e qual comando resolve.

1. Clique em **Criar loja de teste**. Ela nasce pelo cadastro de verdade, com dois
   produtos, e fica na lista nas próximas vezes. Para falar como dona de uma loja
   que já existe no seu banco, digite o celular do cadastro dela.
2. Escreva, ou escolha uma das frases que a tela mostra.
3. Use os botões de **Problemas da Meta** para ver duplicata, queda, limite de
   envio, número sem WhatsApp e janela de 24 horas. O atraso e as mensagens juntas
   ficam em **Como chega**.

| Modelo                          | Custo                          | O que responde                                                    |
| ------------------------------- | ------------------------------ | ----------------------------------------------------------------- |
| dublê (padrão)                  | nenhum                         | frases prontas, com dados reais da loja; o resto recebe uma ajuda |
| `pnpm chat:local --modelo=real` | cobrado na sua conta da OpenAI | tudo; a tela mostra a estimativa por mensagem e o gasto acumulado |

Sem `OPENAI_API_KEY`, o modelo real cai no dublê, e a tela diz isso. Porta ocupada:
`--porta=4021`.

O que se aceita na conversa **grava no banco local**. O comando só usa banco e Redis
em `localhost`, só escuta em 127.0.0.1 e recusa `NODE_ENV=production`. Não o rode com
um túnel aberto para o banco de um servidor: para ele, o túnel parece local. Fora a
OpenAI, quando pedida, nenhum provedor de verdade é chamado. A tela só aceita comando
dela mesma, e não de outro site aberto no navegador.

A tela está em `src/fake-meta/chat/`, e o comando em `apps/api/src/local-chat/`. As
duas pastas ficam fora das imagens de deploy.

## Testes

| Camada                     | Onde roda                                      |
| -------------------------- | ---------------------------------------------- |
| Contrato da porta          | CI — falso e real satisfazem a **mesma** suíte |
| Contra sandbox do provedor | manual ou agendado, fora do PR                 |
| Corpo de webhook gravado   | CI — inclusive os casos estranhos documentados |

A suíte de contrato está em
[`src/message-sender-contract.ts`](src/message-sender-contract.ts) e **não
conhece o falso**, só a porta:

```ts
verificarContratoDoRemetente('FakeMessageSender', () => createFakeMessageSender())
```

Ela não é exportada pelo `index.ts` de propósito — importa `vitest`, que é
dependência de desenvolvimento.

## Presença e texto da conversa

`markRead` e `showTyping` são POST de melhor esforço no mesmo URL de mensagens
do `sendText`, sem `to`. Falha, timeout ou id inválido não lançam e não
impedem a resposta. O falso anota cada chamada em `sinais`, na ordem, com o
id da mensagem e o tipo `read` ou `typing`.

A pausa de 3 segundos que junta textos seguidos da lojista vive no processo
da API — o mesmo limite de um processo do mapa de idempotência do envio.
Duas instâncias podem partir a rajada. Não há variável de ambiente nova.

`formatarTextoWhatsApp` e `dividirRespostaWhatsapp` só apresentam a resposta
no WhatsApp. O assistente do aplicativo não passa por elas.

## Variáveis de ambiente

`WHATSAPP_PROVIDER`, `WHATSAPP_API_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`,
`WHATSAPP_WEBHOOK_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_API_BASE_URL`.

Em desenvolvimento, o webhook exige URL HTTPS pública — `localhost` é recusado.
Use um túnel e coloque a URL em `PUBLIC_WEBHOOK_URL`.

Ver [`ambientes.md`](../../docs/engenharia/ambientes.md).
