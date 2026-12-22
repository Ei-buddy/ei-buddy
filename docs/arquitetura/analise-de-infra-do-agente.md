# Análise de infra do agente

Quanto o Buddy consome de máquina, banco, rede e modelo, e o que isso muda na
escolha de onde hospedar. Estimativa de engenharia a partir do código em
2026-11-16 — não é medição de produção. Onde o número é ordem de grandeza, está
escrito.

Decisões que esta página não reabre: runtime Mastra dentro da API
([ADR-0010](../decisoes/adr/0010-mastra-e-gpt-4o-mini.md)), produção numa VPS
com Compose ([ADR-0015](../decisoes/adr/0015-vps-docker-compose.md)), histórico
nas nossas tabelas ([ADR-0016](../decisoes/adr/0016-memoria-da-conversa-tabelas-nossas.md)),
busca por trigrama e não por vetor
([migration 0027](../../packages/db/src/migrations/0027_recuperacao_auxiliar.sql)).
O desenho do laço está em
[`integracoes/mastra.md`](integracoes/mastra.md).

---

## Conclusão

O agente **não pede máquina própria**. Ele é biblioteca dentro de `apps/api`.
CPU, RAM e disco dele cabem na mesma VPS do Postgres. O custo que decide a
margem é a **fatura da OpenAI**, em dólar, por token.

| O que alguém poderia comprar       | Vale a pena agora?                                                                                                                |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| GPU, vLLM, modelo local            | Não. O turno é espera de HTTPS. A qualidade de tool calling em português é o produto; a GPU não entrega isso                      |
| Processo ou container só do agente | Não. Segunda composição de `ExecutionContext` é o que a arquitetura existe para evitar                                            |
| Serverless / scale-to-zero         | Não. O webhook segura a conexão até o turno acabar (5–15 s). Cold start fura o [RNF-006](../produto/requisitos-nao-funcionais.md) |
| Banco vetorial / embedding         | Não. A desambiguação é `pg_trgm` no Postgres que já existe. Embedding seria custo de modelo sem o caso de uso                     |
| Redis para memória do chat         | Não. O chat já está no Postgres. Redis entra só se um dia houver **mais de um** processo de API                                   |
| PaaS no lugar da VPS               | Não por causa do agente. O perfil (sempre ligado, pouca CPU, request longo) é o que a VPS já é                                    |

Máquina da pilha inteira (api + worker + web + Caddy + Postgres + Redis), não
só do agente:

| Fase                                                                      | Máquina                                      | Por quê                                                                            |
| ------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------- |
| Piloto, dezenas de lojas                                                  | 2 vCPU, 4 GB RAM, 40 GB SSD                  | A API fica ociosa esperando a OpenAI. Os 4 GB são do Postgres e do Node            |
| Algumas centenas de lojas                                                 | 4 vCPU, 8 GB RAM, 80 GB SSD                  | Cache do Postgres e WAL, não o modelo                                              |
| Perto de 1.000 lojas ([RNF-016](../produto/requisitos-nao-funcionais.md)) | A mesma forma, Postgres com mais disco e RAM | Aí se mede concorrência de verdade. Separar o agente continua sendo o último passo |

---

## O que o turno realmente faz

Uma mensagem de texto percorre `processMessage` dentro do processo da API.
Não há fila, não há worker, não há GPU.

```mermaid
flowchart LR
  ZAP["Webhook Meta"] -->|"segura o HTTP até o fim"| API["apps/api<br/>1 processo Node 22"]
  API --> PG[("Postgres<br/>janela, proposta, negócio")]
  API -->|"até 5 idas, em série"| OAI["OpenAI<br/>AGENT_MODEL"]
  API -->|"resposta"| ZAP
```

Números fixos no código, que limitam a conta:

| Teto                             | Valor     | Onde                                                                   |
| -------------------------------- | --------- | ---------------------------------------------------------------------- |
| Etapas de modelo por mensagem    | 5         | `MAXIMO_DE_ETAPAS` em `buddy-brain.ts`                                 |
| Mensagens de histórico no prompt | 12        | [ADR-0016](../decisoes/adr/0016-memoria-da-conversa-tabelas-nossas.md) |
| Idle que zera o contexto         | 2 h       | mesma ADR                                                              |
| Tools no agente                  | 35        | 14 leitura, 15 proposta, 2 aceite, 4 recusa                            |
| Retenção do corpo da mensagem    | 30 dias   | ADR-0016                                                               |
| Confirmação pendente             | 5 min     | `CONFIRMATION_TTL_MS`                                                  |
| Pausa da rajada no WhatsApp      | 3 s       | `PAUSA_DA_RAJADA_MS` — soma no tempo percebido, não gasta modelo       |
| Foto / áudio                     | 0 chamada | Frase fixa, sem modelo                                                 |

O modelo configurado hoje é `openai/gpt-6-luna` (`AGENT_MODEL` em
`packages/env`). A prosa antiga da ADR-0010 e de `mastra.md` ainda cita
`gpt-4o-mini` e `gpt-5.4-mini`. A string que a API sobe é a do env. Trocar
modelo não muda CPU nem RAM; muda a fatura, na tabela de preço abaixo.

A busca auxiliar (NR-120) **não chama modelo**. É `pg_trgm` + `unaccent` em
`retrieval_chunks`, um trecho por produto ou cliente, sem preço e sem saldo.

---

## Processamento

O turno é I/O. Entre uma etapa e outra o processo está em `await` da OpenAI e,
no meio, de uma ou duas queries. Zod valida o argumento da tool; `domain`
calcula dinheiro em microssegundos. Nada disso enche CPU.

Concorrência real: **um turno em voo por loja e por interlocutor** (a rajada
do WhatsApp serializa). Lojas diferentes andam em paralelo, no mesmo event
loop. Não há thread por conversa.

| Carga                                        |              Turnos simultâneos | CPU da API                               |
| -------------------------------------------- | ------------------------------: | ---------------------------------------- |
| 50 lojas, horário de balcão, ~1 msg/min cada |                        de 0 a 5 | irrelevante perto de 2 vCPU              |
| 1.000 lojas × 40 msgs/dia                    | média 0,5/s; pico na casa de 10 | ainda I/O. O Postgres sente antes da API |

O gargalo de tempo é outro: as etapas são **em série**. Duas etapas a ~1 s
mais a pausa de 3 s do Zap já encostam nos 5 s de consulta do
[RNF-006](../produto/requisitos-nao-funcionais.md). Cinco etapas encostam nos
8 s da ação. Hospedar a API mais perto da OpenAI (EUA) tira dezenas de
milissegundos e afasta o Postgres; não compensa. A API fica ao lado do banco,
como o Compose já faz.

O webhook só devolve 200 quando o turno termina (`await sequencia.conclusao`).
Se o p95 passar da janela em que a Meta reenvia, o mesmo turno pode correr
duas vezes. O teto para agir é p95 acima de ~15 s de forma persistente: aí o
webhook responde 200 e o turno vai para o worker, na fila Redis que já existe.
Antes disso é complexidade sem fila cheia.

---

## Memória

Não há limite de RAM no `docker-compose.prod.yml`. Ordem de grandeza, não
medida neste ambiente:

| O quê                                                           | RAM                                                                       |
| --------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Processo da API com Fastify, Mastra e as 35 tools já carregadas | algumas centenas de MB. Sobe uma vez, na subida                           |
| Cada turno em voo                                               | o JSON do laço. Poucos MB. Vinte ao mesmo tempo não mudam o tamanho da VM |
| Mapa do sequenciador do WhatsApp                                | um punhado de strings por rajada aberta                                   |
| `InMemoryAiUsageCounter`                                        | um inteiro por empresa por mês                                            |

Os dois mapas moram **no processo**. Reinício zera o contador de uso (a
conversa não: ela está no Postgres). Um segundo réplica da API parte a rajada
do Zap ao meio e faz o teto de IA divergir entre processos. Enquanto a
produção for um container `naregua-api`, isso está certo. Escalar na
horizontal exige levar esses dois mapas para o Redis antes de subir a segunda
réplica — não exige outro serviço de agente.

---

## Disco e Postgres

O agente grava pouco, e o que grava expira.

Por turno: uma linha em `conversations` (reusada), duas em `messages`
(lojista + Buddy, com o snapshot `tool_calls` jsonb) e, só quando há proposta,
uma linha em `confirmations`.

Conta para 1.000 lojas, 40 turnos/dia, 30 dias de retenção, ~1,5 KB por
mensagem com o snapshot, índice em cima na casa de 1,5×:

```
1.000 × 40 × 30 × 2 × 1,5 KB × 1,5 ≈ 5 GB
```

Cinco gigabytes no mesmo volume do Postgres. Não é motivo para outro banco.

`retrieval_chunks`: uma linha de texto por produto ou cliente. Mil lojas com
2.000 produtos e 500 clientes, ~200 bytes, ficam perto de **0,5 GB** com o
índice GIN. Um vetor de 1.536 dimensões no lugar do trigrama multiplicaria
isso por mais de dez e passaria a cobrar embedding. A porta em `core` já
permite trocar o adapter no dia em que o trigrama falhar com lojista real;
até lá o disco de vetor não entra.

O WAL de 16 MB a cada 15 min (~1,5 GB/dia antes do `backup.sh` aparar) é da
**aplicação inteira**, já precificado na ADR-0015. Venda, estoque e nota
dominam esse volume. O chat é ruído perto disso.

Redis: o agente não lê nem escreve. O Redis da VM continua sendo fila do
worker (nota, cobrança, lembrete). Não dimensionar Redis pelo chat.

---

## Rede

| Destino  | O que sai                                                                                                | Volume                                    |
| -------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| OpenAI   | Instruções, schemas das tools, janela de 12, resultado das tools. Sem XML, sem lista inteira de clientes | dezenas a poucas centenas de KB por turno |
| Meta     | Texto da resposta, read, typing                                                                          | kilobytes                                 |
| Postgres | localhost na rede do Compose                                                                             | não sai da VM                             |

Mil lojas × 40 turnos × 30 dias × 100 KB ≈ **120 GB/mês** de saída para a
OpenAI. Largura de banda de VPS (1–4 TB) cobre com folga. O dado de conversa
sai do Brasil: a OpenAI é subprocessador ([ADR-0010](../decisoes/adr/0010-mastra-e-gpt-4o-mini.md),
DEC-016). Endpoint com residência de dados, para modelo lançado a partir de
2026-03-05, custa **+10%** na tabela oficial — decisão jurídica, não de
máquina.

---

## Fatura do modelo

Preço **Standard**, contexto curto (≤ 272K; o nosso turno fica na casa de
20 mil tokens), por 1 milhão de tokens. Fonte: tabela oficial da OpenAI em
2026-11-16
([pricing](https://developers.openai.com/api/docs/pricing)).

| Modelo         |  Entrada | Entrada em cache |    Saída | Papel aqui                                    |
| -------------- | -------: | ---------------: | -------: | --------------------------------------------- |
| `gpt-6-luna`   | US$ 0,10 |         US$ 0,01 | US$ 0,50 | **o default do env**                          |
| `gpt-4o-mini`  | US$ 0,15 |        US$ 0,075 | US$ 0,60 | modelo inicial da ADR-0010                    |
| `gpt-5.4-mini` | US$ 0,75 |        US$ 0,075 | US$ 4,50 | citado na revisão da ADR; ~8× o luna na saída |
| `gpt-5.4-nano` | US$ 0,20 |         US$ 0,02 | US$ 1,25 | não está no caminho                           |

Modo Fast dobra. Não usar: o RNF-006 se ganha com menos etapas, não com fila
prioritária.

### Tokens por turno

Ordem de grandeza, contada do fonte (instruções ~6 mil caracteres de
português; 35 schemas Zod). O `usage` devolvido pela API passou a ser gravado por
turno na tabela `ai_turns` (NR-308); quando houver volume, troque esta estimativa
pelo número medido.

| Pedaço                                        | Tokens        | Viaja toda etapa?                       |
| --------------------------------------------- | ------------- | --------------------------------------- |
| Instruções do Buddy                           | ~2 mil        | sim; prefixo estável, candidato a cache |
| Schemas das 35 tools                          | ~8 a 12 mil   | sim; é a maior parte do prefixo         |
| Data, nome, resumo de entidades, janela de 12 | 0,5 a 3 mil   | sim, e muda a cada turno                |
| Resultado de uma tool                         | 0,2 a 1,5 mil | só nas etapas seguintes                 |
| Saída (frase curta ou tool call)              | 50 a 150      | —                                       |

Dois perfis usados na conta abaixo. “Com cache” assume que a OpenAI reconhece
o prefixo (instruções + schemas) repetido. Isso depende do Mastra mandar o
prefixo byte a byte igual; **ainda não medimos a taxa de acerto**. Por isso
as duas colunas.

| Perfil                          | Etapas | Entrada total | Saída |  Sem cache |  Com cache |
| ------------------------------- | -----: | ------------: | ----: | ---------: | ---------: |
| Consulta (“quanto vendi hoje?”) |      2 |       ~28 mil |  ~200 | US$ 0,0029 | US$ 0,0008 |
| Ação média (achar + propor)     |      3 |       ~44 mil |  ~280 | US$ 0,0046 | US$ 0,0014 |
| Venda com ida e volta no teto   |      5 |       ~78 mil |  ~470 | US$ 0,0080 | US$ 0,0026 |

### Por loja, por mês

Premissa de uso, enquanto não há piloto ([QST-003](../decisoes/README.md#qst-003)):
**40 turnos por dia**, 30 dias, mistura 75% consulta / 20% ação média / 5%
teto de 5 etapas. Loja muda o número em linha reta: o dobro de mensagens, o
dobro da fatura.

|                  | `gpt-6-luna` sem cache | `gpt-6-luna` com cache | `gpt-5.4-mini` com cache |
| ---------------- | ---------------------: | ---------------------: | -----------------------: |
| US$ / loja / mês |                   4,20 |                   1,20 |                    ~9,50 |
| R$ / loja / mês  |                     23 |                   6,50 |                      ~52 |

O real usa **R$ 5,50 por dólar** só como régua. A fatura chega em dólar. Uma
loja que fala 200 vezes por dia multiplica a linha por cinco
(~US$ 6 com cache no luna, ~US$ 21 sem cache).

Mil lojas no luna com cache: **~US$ 1.200/mês** de modelo. A VPS, no mesmo
mês, continua na casa das dezenas de dólares. A partir de algumas dezenas de
lojas ativas, a OpenAI é mais de 90% do custo atribuível ao agente.

### Cabe no RNF-072?

[RNF-072](../produto/requisitos-nao-funcionais.md) é 15% da mensalidade, e a
mensalidade ainda é [QST-002](../decisoes/README.md#qst-002). Teto em reais,
nesta régua de câmbio:

| Mensalidade | Teto de IA (15%) | Luna com cache (R$ 6,50) | Luna sem cache (R$ 23) | 5.4-mini com cache (R$ 52) |
| ----------: | ---------------: | :----------------------- | :--------------------- | :------------------------- |
|       R$ 49 |             R$ 7 | cabe                     | estoura                | estoura                    |
|       R$ 79 |            R$ 12 | cabe                     | estoura                | estoura                    |
|      R$ 149 |            R$ 22 | cabe                     | no limite              | estoura                    |

Ler a tabela assim: **ficar no `gpt-6-luna` é o que faz o teto ser
plausível**. Subir para `gpt-5.4-mini` por qualidade de português só fecha a
conta se a mensalidade for alta ou se o uso real for bem menor que 40
turnos/dia. A troca continua sendo a string `AGENT_MODEL` mais a avaliação
`pnpm --filter @na-regua/agent eval` — não é migração de infra.

O contador que existe hoje **não serve para esta conta**.
`InMemoryAiUsageCounter` soma etapas, compara com
`AGENT_MONTHLY_BUDGET_CENTS` e esquece tudo no restart. O nome da variável
fala em centavos; o código conta chamadas de modelo. Quem preencher o teto
achando que é dinheiro bloqueia a loja cedo demais ou tarde demais. O custo por
turno já fica em `ai_turns` (NR-308), com os preços desta página em
`MODEL_PRICES`, de `packages/core`; ligar o teto a ele é a NR-309. Para conferir
a fatura, a fonte continua sendo o painel da OpenAI, uma chave por ambiente.

---

## O que a VM precisa ter por causa do agente

Quase nada além do que a ADR-0015 já lista.

| Item                 | Exigência                                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Processo             | o `api` que já está no Compose. Sem serviço novo                                                                  |
| Saída HTTPS          | `api.openai.com` (e a Graph API da Meta, que o canal já exige)                                                    |
| Segredo              | `OPENAI_API_KEY` no `.env.production`, fora do git. Sem a chave a API sobe e o assistente responde indisponível   |
| Porteiro de produção | `AGENT_HARNESS` **não** liga o agente do lojista. Liga o harness HTTP e o Studio. Produção do lojista é o webhook |
| Relógio              | o mês do teto e o “hoje” do prompt usam `America/Sao_Paulo`                                                       |
| Disco                | os ~5 GB de `messages` no pico das 1.000 lojas cabem no volume do Postgres                                        |

Não entra no compose de produção: Studio, `mastra dev`, porta 4111, MinIO por
causa do agente, extensão `pgvector`.

---

## Quando esta página mente

A conta muda, e a página deve ser refeita, se:

- o piloto mostrar uso longe de 40 turnos/dia;
- a taxa de cache do prefixo for ~0% (a coluna “sem cache” vira a verdade);
- `AGENT_MODEL` deixar de ser `gpt-6-luna`;
- o p95 do turno passar de ~15 s e o webhook for para a fila;
- o trigrama falhar a ponto de entrar embedding;
- a OpenAI mudar a tabela. O link está no topo da seção de preço; o número
  desta página é de 2026-11-16.

Até lá, a decisão de hospedagem do agente é a decisão que já está tomada: uma
VPS, o agente dentro da API, o modelo fora.
