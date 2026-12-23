# Decisões e perguntas em aberto

O que ainda **não** foi decidido, quem decide, e o que trava enquanto não for
decidido.

Este documento existe porque a alternativa é pior: decisão não tomada vira
decisão tomada por omissão, dentro de um PR, por quem estava com pressa.

---

## Como funciona

Duas coisas diferentes, deliberadamente separadas:

|                        | Resolve-se com                    | Formato                               |
| ---------------------- | --------------------------------- | ------------------------------------- |
| **Decisão** `DEC-xxx`  | uma **escolha** entre opções      | Ver [decisões](#decisões-em-aberto)   |
| **Pergunta** `QST-xxx` | uma **informação** que alguém tem | Ver [perguntas](#perguntas-em-aberto) |

### Ciclo de vida de uma decisão

```
🔴 Aberta ──→ 🟡 Em análise ──→ 🟢 Decidida ──→ ADR em adr/ ──→ sai desta lista
                    │
                    └──→ ⚪ Adiada (com data de revisão)
```

Quando uma `DEC` fecha: escreve-se a ADR em [`adr/`](adr/) usando o
[template](adr/0000-template.md), atualiza-se a documentação afetada **no mesmo
PR**, e a linha sai da tabela de abertas.

### Regras

1. Toda `DEC` tem **dono** e **prazo**. Sem isso ela não é uma decisão pendente,
   é um desejo.
2. Toda tarefa bloqueada no [ledger](../processo/task-ledger.md) referencia a
   `DEC` que a bloqueia.
3. **Bloqueado ≠ parado.** Se a decisão é sobre um provedor externo, a porta
   (interface) e os testes podem ser escritos antes — é para isso que existem os
   adapters ([princípios](../arquitetura/principios.md#3-adapters-isolam-provedores)).
4. Decisão tomada em conversa e não registrada aqui **não foi tomada**.

## Painel

| Estado             | Qtd | Quais                                       |
| ------------------ | --: | ------------------------------------------- |
| 🔴 Aberta          |   5 | DEC-005, 013, 016, 018, 030                 |
| 🟡 Em análise      |   0 | —                                           |
| ⚪ Adiada          |   1 | DEC-014                                     |
| 🟢 Decidida        |  26 | DEC-001–004, 006–012, 015, 019–029, 031–033 |
| ❓ Pergunta aberta |   5 | QST-001, QST-006 a QST-008, QST-012         |

**Respostas de 2026-11-15** (arquivo "Pendências que não são de código",
preenchido): fecharam a QST-002 (preço e prazos), a QST-003 (pilotos), a
QST-004 (entendimento adotado, a validar com especialista) e a QST-005;
revisaram a [DEC-025](#dec-025) (endereço opcional) e abriram as decisões
[DEC-026](#dec-026) a [DEC-032](#dec-032).

**Bloqueando o MVP agora:** nenhuma DEC de assistente — [DEC-011](#dec-011)
fechou na [ADR-0016](adr/0016-memoria-da-conversa-tabelas-nossas.md).
A DEC-003 fechou — [ADR-0014](adr/0014-meta-cloud-api.md): Meta Cloud API.
A DEC-009 fechou — [ADR-0015](adr/0015-vps-docker-compose.md): VPS + Compose.
A DEC-016 não trava código, mas trava **operação comercial**: os documentos
existem e têm lacunas declaradas na própria página.

A DEC-001 fechou — [ADR-0011](adr/0011-eibuddy-nome-e-dominio.md): o produto
é **EiBuddy**, domínio **eibuddy.com.br**; pacotes continuam `@na-regua/*`.
A DEC-007 fechou — [ADR-0010](adr/0010-mastra-e-gpt-4o-mini.md): Mastra como
runtime, `gpt-4o-mini` no começo. A identidade do canal fechou —
[DEC-023](#dec-023) / [ADR-0012](adr/0012-identidade-do-canal-whatsapp.md).
O adapter real do WhatsApp é a [NR-046](../processo/task-ledger.md) (já ⬜).
A memória da conversa fechou — [DEC-011](#dec-011) /
[ADR-0016](adr/0016-memoria-da-conversa-tabelas-nossas.md) (tabelas nossas;
sem Memory Mastra). A NR-062 implementa.
A DEC-008 fechou — [ADR-0002](adr/0002-autenticacao-identidade-propria.md) e
[ADR-0003](adr/0003-better-auth-como-prova-de-identidade.md).
A hospedagem é a VM que já roda: Better Auth auto-hospedado permanece; a
NR-015 preenche backup, PITR e os workflows de deploy.

---

## Decisões em aberto

### DEC-003 — Provedor de WhatsApp

|              |                                                                                                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**   | 🟢 **Decidida — [ADR-0014](adr/0014-meta-cloud-api.md)**                                                                                                          |
| **Dono**     | Trilha 2 — Plataforma & Integrações                                                                                                                               |
| **Prazo**    | **Sprint 2**                                                                                                                                                      |
| **Bloqueia** | — (NR-046 ⬜). Identidade do canal é [DEC-023](#dec-023). Memória da conversa é [DEC-011](#dec-011) / [ADR-0016](adr/0016-memoria-da-conversa-tabelas-nossas.md). |

**Decisão (2026-09-15): Meta Cloud API.**

Um WABA da plataforma, um número de negócio. O celular do owner é o peer
([ADR-0012](adr/0012-identidade-do-canal-whatsapp.md)). `WHATSAPP_PROVIDER=meta`
no adapter real; `fake` no local. Biblioteca não oficial descartada. BSP
abdicado.

Contrato: [`integracoes/meta-cloud-api.md`](../arquitetura/integracoes/meta-cloud-api.md).
A NR-046 implementa o adapter; template fora da janela de 24 h entra nesse
mesmo trabalho, atrás da porta `MessageSender`.

---

### DEC-004 — Provedor de emissão fiscal

|              |                                                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| **Status**   | 🟢 **Decidida — Focus NFe**                                                                                                      |
| **Dono**     | Trilha 2 — Plataforma & Integrações                                                                                              |
| **Prazo**    | **Sprint 2**                                                                                                                     |
| **Bloqueia** | `packages/fiscal` · [RF-045 a RF-054](../produto/requisitos-funcionais.md) · [E5](../produto/user-stories.md#e5--emissão-fiscal) |

**Opções:** provedor de API fiscal (Focus NFe, NFe.io, PlugNotas, eNotas, Tecnospeed)
· integração direta com a SEFAZ.

**Critérios:** cobertura de NFC-e **e** NFS-e (NFS-e é municipal — a cobertura
varia por cidade) · contingência ([RF-052](../produto/requisitos-funcionais.md))
· guarda de XML por 5 anos ([RNF-037](../produto/requisitos-nao-funcionais.md))
· gestão do certificado A1 · qualidade das mensagens de rejeição
([RF-047](../produto/requisitos-funcionais.md)) · custo por nota.

**Recomendação.** Integração direta com a SEFAZ está fora de cogitação para um
time de 3 pessoas: é um projeto inteiro por si só. Escolher provedor, priorizando
NFC-e (MVP) e cobertura de NFS-e nas cidades-alvo.

**Decisão (2026-09-04): Focus NFe.**

O adapter entrou com a [NR-042](../processo/task-ledger.md). Três propriedades
do provedor moldaram o desenho, e estão no código:

- **NFC-e é síncrona** — autoriza ou rejeita na mesma requisição, diferente da
  NF-e. Não há fila nem consulta obrigatória depois.
- **Autenticação é Basic com senha vazia** — `Base64("token:")`. Não é
  cabeçalho de API key.
- **A referência (`ref`) é nossa e é o `saleId`** — única por token, e não
  reutilizável depois que a nota autoriza. Isso dá metade da idempotência que a
  [RNF-043](../produto/requisitos-nao-funcionais.md) exige.

**As credenciais por lojista foram resolvidas** (migration `0015`). Cada empresa
tem seu token Focus NFe e seu certificado A1, os dois cifrados em AES-256-GCM
antes de entrar no banco, em tabela própria e não em `companies` —
[RF-004](../produto/requisitos-funcionais.md). O adapter está ligado à
composição: o worker emite pela fila, e a api apenas **consulta**, porque
reconciliar contingência é leitura. Sem `SECRETS_KEY` a api cai no emissor
falso em vez de lançar; no worker a falta da chave lança, porque lá ela
significaria emitir sem poder.

> Este parágrafo dizia que as credenciais estavam pendentes e que o adapter
> "não está ligado à composição". As três afirmações ficaram desatualizadas, e
> quem consultasse a decisão concluiria que a emissão fiscal não funciona.

**O que continua pendente**, e por motivos diferentes:

| Requisito                         | Estado | Por quê                                                                                                                                                                                                                                                                                                                              |
| --------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `RF-048` DANFE por WhatsApp       | ⬜     | Adapter real é a NR-046 ([ADR-0014](adr/0014-meta-cloud-api.md)); a DEC-003 fechou                                                                                                                                                                                                                                                   |
| `RF-053` retransmissão automática | ⬜     | **Decisão consciente, não pendência de tempo.** A documentação da Focus não define como retransmitir uma nota offline: existe um campo `contingencia_offline_efetivada` que _sugere_ que o provedor resolve sozinho, e sugerir não basta para documento fiscal. Inventar a chamada produziria nota duplicada ou nota que nunca chega |

O caso de uso `reconcileContingency` faz o que dá para fazer com segurança:
**pergunta** o estado de cada nota offline, na ordem em que saíram, e atualiza
a guarda. Funciona sob as duas hipóteses — se o provedor efetiva sozinho, a
reconciliação percebe; se não, as notas seguem visíveis em contingência em vez
de parecerem resolvidas.

Hoje essa pergunta acontece quando alguém abre a tela. Um job periódico faria
a nota se resolver sozinha, e é trabalho pequeno — mas exige uma consulta que
atravessa empresas ("quais têm nota em contingência"), porque a varredura roda
sem lojista na frente.

---

### DEC-005 — Provedor de Open Finance

|              |                                                                                                                                                                         |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**   | 🔴 Aberta                                                                                                                                                               |
| **Dono**     | Trilha 2 — Plataforma & Integrações                                                                                                                                     |
| **Prazo**    | Sprint 4 — só bloqueia [E8](../produto/user-stories.md#e8--bancos--conciliação), que é `SHOULD`                                                                         |
| **Bloqueia** | `packages/banking` · [RF-074, RF-075](../produto/requisitos-funcionais.md) — a importação por arquivo (RF-076, RF-077) **não** depende desta decisão e já está entregue |

**Opções:** agregador (Pluggy, Belvo, Klavi) · integração direta · **apenas
importação de OFX/CSV no MVP**.

**Recomendação.** Começar por OFX/CSV
([RF-076](../produto/requisitos-funcionais.md)), que já entrega conciliação e não
depende de fornecedor nem de certificação. Open Finance entra depois, atrás da
mesma porta `BankStatementProvider`.

---

### <a id="dec-007"></a>DEC-007 — Modelo de LLM e mecanismo de recuperação de informação

|              |                                                                                                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**   | 🟢 **Decidida — [ADR-0010](adr/0010-mastra-e-gpt-4o-mini.md)**                                                                                                                                                      |
| **Dono**     | Trilha 2 — Plataforma & Integrações                                                                                                                                                                                 |
| **Prazo**    | Sprint 3                                                                                                                                                                                                            |
| **Bloqueia** | — (NR-060 ⬜; harness Studio NR-121; canal Meta NR-046 após E11/RAG/NR-113). Identidade do canal é [DEC-023](#dec-023). Memória é [DEC-011](#dec-011) / [ADR-0016](adr/0016-memoria-da-conversa-tabelas-nossas.md). |

**Decisão (2026-09-11): Mastra + OpenAI `gpt-4o-mini` no começo.**

Duas perguntas que costumavam ser confundidas, as duas respondidas:

1. **Qual runtime e qual modelo** — Mastra como biblioteca em `packages/agent`;
   modelo inicial `openai/gpt-4o-mini` (`AGENT_MODEL`). Trocar de modelo é
   configuração; trocar de framework reabre a ADR.
2. **Como o agente acessa o dado** — **tools tipadas geradas de `contracts`**,
   chamando casos de uso de `core`, são a **fonte de verdade** de valor
   (saldo, total, estoque). **RAG entra** como recuperação auxiliar
   ([ADR-0017](adr/0017-rag-com-tools-e-rls.md)): candidatos e trechos, nunca
   o número inventado do chunk. A proibição absoluta de busca semântica da
   [ADR-0010](adr/0010-mastra-e-gpt-4o-mini.md) fica **revisada** por essa ADR.

Contrato: [`integracoes/mastra.md`](../arquitetura/integracoes/mastra.md).
O runtime continua dentro de `apps/api`. O assistente servido precisa de
`OPENAI_API_KEY`; o dublê de teste é só `script()`.
Factory, Workflow e Memory do Mastra **não** entram no caminho do lojista —
só `Agent` + tools atrás de `processMessage`. **Studio** entra como harness
de engenharia ([NR-121](../processo/task-ledger.md); revisão da
[ADR-0010](adr/0010-mastra-e-gpt-4o-mini.md) em 2026-09-16), não como canal
de produção. Memory do Mastra permanece desligada
([ADR-0016](adr/0016-memoria-da-conversa-tabelas-nossas.md)); RAG usa store
nosso ([ADR-0017](adr/0017-rag-com-tools-e-rls.md)).

O que **não** fecha aqui: o denominador do teto de custo
([QST-002](#qst-002) / [RNF-072](../produto/requisitos-nao-funcionais.md)).
A memória da conversa fechou depois — [DEC-011](#dec-011) /
[ADR-0016](adr/0016-memoria-da-conversa-tabelas-nossas.md).
O provedor de WhatsApp fechou — [ADR-0014](adr/0014-meta-cloud-api.md).

---

### DEC-009 — Hospedagem e alvo de deploy

|              |                                                                                     |
| ------------ | ----------------------------------------------------------------------------------- |
| **Status**   | 🟢 **Decidida — [ADR-0015](adr/0015-vps-docker-compose.md)**                        |
| **Dono**     | Trilha 2 — Plataforma & Integrações                                                 |
| **Prazo**    | **Sprint 1**                                                                        |
| **Bloqueia** | — (NR-015 ⬜). PITR, backup testado e workflows de deploy são trabalho, não decisão |

**Decisão (2026-09-15): VPS + Docker Compose**, a VM que já está no ar.

Produção é [`infra/docker-compose.prod.yml`](../../infra/docker-compose.prod.yml)
(Caddy, api, worker, web, Postgres e Redis na rede interna). O compose local
não vai para o servidor. PaaS com Postgres gerenciado foi abdicado neste
recorte: o custo de PITR e de patch passa a ser nosso.

A NR-015 preenche o que a máquina ainda não tem — deploy pelo GitHub Actions,
[RNF-013](../produto/requisitos-nao-funcionais.md), restore mensal,
reversão ≤ 10 min.

---

### <a id="dec-011"></a>DEC-011 — Memória e contexto da conversa

|              |                                                                                                            |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| **Status**   | 🟢 **Decidida — [ADR-0016](adr/0016-memoria-da-conversa-tabelas-nossas.md)**                               |
| **Dono**     | Trilha 2                                                                                                   |
| **Prazo**    | Sprint 3                                                                                                   |
| **Bloqueia** | — (NR-062 ⬜). RF-105, RF-106 · [US-051](../produto/user-stories.md#us-051--manter-o-contexto-da-conversa) |

**Decisão (2026-09-16): tabelas nossas + janela curta; sem Memory Mastra.**

1. **O quê** — turnos recentes para anáfora ("ele", "essa venda"); sem perfil
   de preferências e sem treino de modelo.
2. **Onde** — `conversations` / `messages` / `confirmations` com `company_id`
   e RLS. Memory/Storage do Mastra em `public` continuam desligados. RAG
   (recuperação auxiliar) é [ADR-0017](adr/0017-rag-com-tools-e-rls.md) — não
   substitui este histórico de turnos.
3. **Chave** — por empresa + canal + peer (`wa:${companyId}:${peer}`),
   [ADR-0012](adr/0012-identidade-do-canal-whatsapp.md).
4. **Ativo** — no máximo **12** mensagens no prompt; idle de **2 h** sem
   aplicar anáfora antiga a ação nova ([RF-106](../produto/requisitos-funcionais.md)).
5. **Retenção** — corpos de mensagem **30 dias**, depois expurgo
   ([RNF-035](../produto/requisitos-nao-funcionais.md)).

Contrato: [`integracoes/mastra.md`](../arquitetura/integracoes/mastra.md).
Confirmação persistente continua NR-061; contexto isolado é NR-062.

---

### DEC-012 — Criação de usuário e cupons

|              |                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------ |
| **Status**   | 🟢 Decidida — [ADR-0013](adr/0013-conta-de-parceiro-e-esquema-de-cupons.md)                                        |
| **Dono**     | Produto                                                                                                            |
| **Prazo**    | Sprint 3                                                                                                           |
| **Bloqueia** | [RF-114](../produto/requisitos-funcionais.md), RF-115 · [US-056](../produto/user-stories.md#us-056--aplicar-cupom) |

Herdada da apresentação. Autocadastro existe para os dois tipos de conta
(lojista e Parceiro), sem convite. Indicação entre lojistas existe, separada
da indicação por Parceiro — dois tipos de cupom, nunca escolhidos
explicitamente por quem se cadastra. Desconto ao indicado é sempre
percentual (30%, primeira mensalidade); comissão do Parceiro é percentual e
recorrente; crédito do lojista é período grátis cumulativo, não percentual.
Emitido por autocadastro, com o cupom de Parceiro só ativando após aprovação
de um Super Admin. Ver ADR-0013 para o desenho completo.

**A conta da comissão** (NR-279, aberta na ADR-0013): o percentual do Parceiro
incide sobre o que a loja indicada **pagou**, mensalidade a mensalidade — a
primeira, com o desconto do cupom, rende menos. Mensalidade estornada sai da
conta. O repasse é um Pix feito por fora, e o Super Admin registra. O crédito de
mês grátis do lojista continua só gravado: o produto ainda não oferece cupom de
lojista em tela nenhuma.

---

### DEC-013 — Idioma da descrição dos commits

|              |                                                                                   |
| ------------ | --------------------------------------------------------------------------------- |
| **Status**   | 🔴 Aberta                                                                         |
| **Dono**     | Time                                                                              |
| **Prazo**    | **Antes do primeiro commit de feature**                                           |
| **Bloqueia** | [`git-workflow.md`](../engenharia/git-workflow.md) e a configuração do commitlint |

Tipos e escopos são palavras-chave em inglês em qualquer cenário. A dúvida é só
a descrição.

**Recomendação: PT-BR**, coerente com a escolha de documentação em português —
`feat(core): registrar venda com cálculo de líquido`. Barato mudar agora, caro
depois (histórico inteiro fica misto).

---

### DEC-014 — Versionamento: tag única vs. tag por aplicação

|              |                                                      |
| ------------ | ---------------------------------------------------- |
| **Status**   | ⚪ Adiada — revisar quando houver deploy em produção |
| **Dono**     | Trilha 2                                             |
| **Prazo**    | Antes do primeiro deploy de produção                 |
| **Bloqueia** | Nada hoje                                            |

Pré-MVP usa **tag única `v0.x.y`** no monorepo. Quando os deploys de `api`,
`web` e `mobile` deixarem de ser sincronizados, migrar para tags por aplicação
(`api-v1.2.0`). Hoje seria cerimônia sem retorno.

---

### DEC-016 — Revisão jurídica dos termos de uso e da política de privacidade

|              |                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**   | 🔴 Aberta                                                                                                                                         |
| **Dono**     | Fundadores + jurídico                                                                                                                             |
| **Prazo**    | **Antes de qualquer cadastro real** — o formulário exige o aceite                                                                                 |
| **Bloqueia** | Operação comercial · [RF-125](../produto/requisitos-funcionais.md)–128 na parte de canal de atendimento ao titular · publicação nas lojas de apps |

**Contexto.** A NR-085 criou as três páginas — [termos de
uso](../../apps/web/src/app/termos-de-uso/page.tsx), [política de
privacidade](../../apps/web/src/app/politica-de-privacidade/page.tsx) e
[política de cookies](../../apps/web/src/app/politica-de-cookies/page.tsx). Até
então o formulário de cadastro exigia marcar _"li e aceito"_ com os dois links
apontando para **404**: um aceite que, se questionado, não teria o que exibir.

O que está escrito nelas é o que dá para afirmar a partir do código — quais
tabelas existem, o que a exportação cobre, o que a anonimização preserva e por
quê, como a sessão é guardada. **A política de cookies está completa**, porque é
inventário de fato e é gerada a partir de
[`lib/cookies.ts`](../../apps/web/src/lib/cookies.ts).

**O que falta, e não dá para inferir de código nenhum:**

| Lacuna                                       | Por que só o negócio decide                                                                                                                                                                                                                                                                                 |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Razão social e CNPJ do controlador           | Nome do produto é EiBuddy ([ADR-0011](adr/0011-eibuddy-nome-e-dominio.md)); razão social e CNPJ ainda são da empresa                                                                                                                                                                                        |
| Contato do encarregado (LGPD art. 41)        | Exige uma pessoa designada, não um endereço genérico                                                                                                                                                                                                                                                        |
| Prazo de retenção após encerramento da conta | Escolha de negócio acima do mínimo fiscal, que já são 5 anos                                                                                                                                                                                                                                                |
| Lista completa de operadores                 | Asaas, OpenAI e Meta ([ADR-0014](adr/0014-meta-cloud-api.md)) já são, assim como Focus NFe, BrasilAPI (CEP, CNPJ, NCM e município), Nominatim (endereço da empresa, para a coordenada) e o envio de e-mail; faltam DEC-005 (Open Finance) e o provedor da VPS na [ADR-0015](adr/0015-vps-docker-compose.md) |
| Preço, prazo de pagamento e nível de serviço | [QST-002](#qst-002) — o provedor já é Asaas ([ADR-0004](adr/0004-asaas.md))                                                                                                                                                                                                                                 |
| Limite de responsabilidade, rescisão e foro  | Cláusula contratual; escrita por quem responde por ela                                                                                                                                                                                                                                                      |

**Por que as lacunas estão visíveis na página, e não preenchidas com texto
plausível.** Documento com cara de oficial e conteúdo inventado é pior que a
lacuna declarada: ninguém desconfia de um documento que parece completo. No caso
do limite de responsabilidade, seria pior ainda — prometeria ao lojista uma
proteção que ninguém se comprometeu a dar.

Cada lacuna aparece marcada no ponto exato do documento, e não num aviso geral
no topo, que se aprende a ignorar na segunda visita.

**Sentry e PostHog — 22/12/2026 (NR-402).** A política passou a declarar o envio
de erros e a medição de uso ([spec 014](../../specs/014-observabilidade-analytics/spec.md)).
O texto foi publicado antes da revisão jurídica: a coleta não espera por ela e,
se o jurídico pedir, o texto muda depois. Falta validar:

- o legítimo interesse (art. 7º, IX) como base para o envio de erros e a medição
  de uso, com o teste de balanceamento;
- o pedido para não ser medido só pelo Suporte, ou se precisa de controle na tela;
- o envio de erros continuar para quem pediu para não ser medido;
- o tratamento na União Europeia como transferência internacional (art. 33) e se
  a política precisa citar o fundamento dela (a spec aponta a Resolução ANPD nº
  32/2026, que o texto publicado não cita);
- os contratos de tratamento de dados com Sentry e PostHog;
- os prazos de até 90 dias (erros) e até 12 meses (cliques);
- o canal interno do time no Discord (NR-405), que recebe alertas com ids internos de
  loja e de usuário, sem nome, contato nem valor. A política não o cita: falta dizer
  se id interno basta para tratá-lo como operador;
- se o aceite de novo, pedido por causa da nova versão, basta enquanto o aviso
  prévio de mudança (NR-415) não existe.

**O que esta decisão exige.** Um profissional revisar o que está escrito e
preencher o que está marcado. O material factual já está pronto — a revisão
parte dele, em vez de começar de uma página em branco.

---

### DEC-018 — Split nas vendas Asaas

|              |                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------- |
| **Status**   | 🔴 Aberta                                                                                               |
| **Dono**     | Produto + jurídico                                                                                      |
| **Prazo**    | Antes de enviar `split[]` em produção (não bloqueia o adapter falso nem o Pix)                          |
| **Bloqueia** | Take-rate por venda — não bloqueia Pix, boleto, link nem cartão da [NR-044](../processo/task-ledger.md) |

**Pergunta.** A plataforma tira uma fatia de cada venda Asaas, ou só cobra a
mensalidade na conta-pai?

Insumo: [`split-decision.md`](../arquitetura/integracoes/split-decision.md)
(opções A sem Split, B split na subconta, C cobrança na pai).

Não reabre [ADR-0005](adr/0005-subconta-asaas-nao-baas.md) (não-BaaS vs BaaS).
Quando fechar: ADR nova e o mesmo PR atualiza o adapter.

---

## Perguntas em aberto

> **`pnpm pendencias`** mostra, lendo o ambiente de verdade, quais destas já
> foram respondidas na configuração e quais continuam vazias — com o que cada
> uma destrava e o que exatamente fazer. Esta tabela diz o _porquê_; o comando
> diz o _estado_.

Resolvem-se com informação, não com escolha. Uma pergunta respondida vira
atualização de documento — e às vezes abre uma `DEC`.

| ID                              | Pergunta                                                                                                                                                                                                                                                                                                                                                                             | Para quem          | Por que importa                                                                                    | Prazo      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ | -------------------------------------------------------------------------------------------------- | ---------- |
| <a id="qst-001"></a>**QST-001** | Quantos lojistas se espera nos primeiros 12 meses?                                                                                                                                                                                                                                                                                                                                   | Produto            | Dimensiona [RNF-016/017](../produto/requisitos-nao-funcionais.md) e o custo de [DEC-009](#dec-009) | Sprint 1   |
| <a id="qst-002"></a>**QST-002** | ~~Qual o preço da mensalidade e quantos planos?~~ Respondida em 2026-11-15: três planos — R$ 89,00 (uso completo), R$ 79,00 (com NFS-e ou NFC-e) e R$ 69,00 (sem nota fiscal); teste de 16 dias, aviso 6 dias antes do fim, tolerância de 8 dias e, depois dela, mais 6 dias de aviso antes do bloqueio. **A confirmar:** quem paga R$ 79 × R$ 89 e se os 6 dias finais somam aos 8. | —                  | Encerrada; destrava a NR-063                                                                       | Respondida |
| <a id="qst-003"></a>**QST-003** | ~~Existe lojista-piloto comprometido em usar o MVP?~~ Respondida em 2026-11-15: Thaís e Bianca.                                                                                                                                                                                                                                                                                      | —                  | Encerrada                                                                                          | Respondida |
| <a id="qst-004"></a>**QST-004** | ~~Quem é controlador e quem é operador de dados na LGPD?~~ Entendimento adotado em 2026-11-15, **a validar com advogado ou especialista em LGPD**: nos dados dos clientes das lojas, a loja é controladora e a EiBuddy é operadora; nos dados das próprias lojas (cadastro, cobrança da mensalidade), a EiBuddy é controladora.                                                      | Jurídico           | Validação pendente — ver DEC-016                                                                   | Validar    |
| <a id="qst-005"></a>**QST-005** | ~~Qual contador valida o formato de exportação?~~ Respondida em 2026-11-15: não há contador para validar. O formato segue sem validação externa.                                                                                                                                                                                                                                     | —                  | Encerrada; [RF-087](../produto/requisitos-funcionais.md) segue sem validação real                  | Respondida |
| <a id="qst-006"></a>**QST-006** | As [personas](../produto/personas.md) foram validadas com lojistas reais?                                                                                                                                                                                                                                                                                                            | Produto            | Hoje são inferência a partir da apresentação comercial                                             | Sprint 2   |
| <a id="qst-007"></a>**QST-007** | As metas [M1–M7](../produto/visao.md#métricas-de-sucesso) são realistas?                                                                                                                                                                                                                                                                                                             | Produto            | São hipóteses; meta errada leva a decisão errada                                                   | Sprint 2   |
| <a id="qst-008"></a>**QST-008** | Os alvos numéricos dos [RNFs](../produto/requisitos-nao-funcionais.md) batem com o aparelho e a internet do público-alvo?                                                                                                                                                                                                                                                            | Produto + Trilha 3 | Calibrados por estimativa, não por medição                                                         | Sprint 3   |
| <a id="qst-009"></a>**QST-009** | ~~A PagMaxx pode estender o escopo da API Key?~~ Respondida: Asaas autentica por API Key ([ADR-0004](adr/0004-asaas.md))                                                                                                                                                                                                                                                             | —                  | Encerrada com a troca de PSP                                                                       | Respondida |
| <a id="qst-010"></a>**QST-010** | ~~A PagMaxx tem API de captura presencial?~~ Respondida: Asaas também não; PDV só registra ([ADR-0004](adr/0004-asaas.md))                                                                                                                                                                                                                                                           | —                  | Encerrada — o desenho do PDV não muda                                                              | Respondida |
| <a id="qst-011"></a>**QST-011** | ~~ProComércio é a marca guarda-chuva e este ERP é uma das soluções dela, ou é o nome do próprio ERP?~~ Respondida: o ERP é **EiBuddy** ([ADR-0011](adr/0011-eibuddy-nome-e-dominio.md)); ProComércio não é o nome do produto. Paleta provisória segue em `packages/ui`.                                                                                                              | —                  | Encerrada com a DEC-001                                                                            | Respondida |
| <a id="qst-012"></a>**QST-012** | Já existe conta Asaas de sandbox e acesso para testar `packages/payments`?                                                                                                                                                                                                                                                                                                           | Produto            | Sem sandbox não há como ligar o adapter da [NR-044](../processo/task-ledger.md)                    | Sprint 2   |

---

## Decisões tomadas

Fechadas viram ADR em [`adr/`](adr/). A âncora `DEC-xxx` permanece para os
links que já apontam para cá.

| ADR                                                            | Decisão                                                           | Data       |
| -------------------------------------------------------------- | ----------------------------------------------------------------- | ---------- |
| [ADR-0001](adr/0001-rls-por-linha.md)                          | Isolamento multi-tenant por RLS por linha                         | 2026-09-01 |
| [ADR-0002](adr/0002-autenticacao-identidade-propria.md)        | Identidade e autorização próprias, prova terceirizada             | 2026-09-03 |
| [ADR-0003](adr/0003-better-auth-como-prova-de-identidade.md)   | Better Auth como prova de identidade, em schema próprio           | 2026-09-08 |
| [ADR-0004](adr/0004-asaas.md)                                  | Asaas como PSP das vendas e da assinatura SaaS                    | 2026-09-04 |
| [ADR-0005](adr/0005-subconta-asaas-nao-baas.md)                | Subconta Asaas não-BaaS por lojista; KYC fora do caminho crítico  | 2026-09-04 |
| [ADR-0006](adr/0006-catalogo-0909-mais-plataforma.md)          | Catálogo 0909 no domínio; identidade, cofre e banco às margens    | 2026-09-09 |
| [ADR-0007](adr/0007-super-admin-por-sessao-auditada.md)        | Super Admin por troca de sessão auditada, não `BYPASSRLS`         | 2026-09-10 |
| [ADR-0008](adr/0008-conexao-entre-usuarios-por-proximidade.md) | Rede B2B por proximidade entra agora, com risco de massa crítica  | 2026-09-10 |
| [ADR-0009](adr/0009-sugestao-de-conexao-por-ramo.md)           | Sugestão de conexão por ramo, sem lista de palavra-chave e sem IA | 2026-09-10 |
| [ADR-0010](adr/0010-mastra-e-gpt-4o-mini.md)                   | Mastra como runtime do agente; `gpt-4o-mini` no começo            | 2026-09-11 |
| [ADR-0011](adr/0011-eibuddy-nome-e-dominio.md)                 | Produto EiBuddy; domínio eibuddy.com.br; pacotes `@na-regua/*`    | 2026-09-11 |
| [ADR-0012](adr/0012-identidade-do-canal-whatsapp.md)           | Identidade do canal WhatsApp pelo celular do owner                | 2026-09-13 |
| [ADR-0013](adr/0013-conta-de-parceiro-e-esquema-de-cupons.md)  | Conta de Parceiro e esquema de cupons                             | 2026-09-13 |
| [ADR-0014](adr/0014-meta-cloud-api.md)                         | Meta Cloud API como provedor de WhatsApp                          | 2026-09-15 |
| [ADR-0015](adr/0015-vps-docker-compose.md)                     | Produção em VPS com Docker Compose                                | 2026-09-15 |
| [ADR-0016](adr/0016-memoria-da-conversa-tabelas-nossas.md)     | Memória da conversa nas tabelas nossas; sem Memory Mastra         | 2026-09-16 |
| [ADR-0017](adr/0017-rag-com-tools-e-rls.md)                    | RAG auxiliar com store nosso; tools/domain são a verdade de valor | 2026-09-16 |
| [ADR-0018](adr/0018-sentry-e-posthog.md)                       | Sentry para erros e PostHog para uso, na União Europeia           | 2026-12-22 |

### <a id="dec-001"></a>DEC-001 — Nome do produto

|             |                                                                |
| ----------- | -------------------------------------------------------------- |
| **Status**  | 🟢 Decidida — [ADR-0011](adr/0011-eibuddy-nome-e-dominio.md)   |
| **Escolha** | **EiBuddy**, domínio **eibuddy.com.br**; pacotes `@na-regua/*` |
| **Data**    | 2026-09-11                                                     |

ZapGestor fica como nome de trabalho da apresentação comercial (fonte bruta).
ProComércio não é o nome do ERP. Paleta e fontes em `packages/ui` continuam
provisórias até existir arte própria.

### <a id="dec-002"></a>DEC-002 — Estratégia multi-tenant

|             |                                                       |
| ----------- | ----------------------------------------------------- |
| **Status**  | 🟢 Decidida — [ADR-0001](adr/0001-rls-por-linha.md)   |
| **Escolha** | RLS por linha (`company_id` + política no PostgreSQL) |
| **Data**    | 2026-09-01                                            |

Consequências no código: [`dados.md`](../arquitetura/dados.md#multi-tenant).
Materialização em `packages/db` (`NR-007`).

### <a id="dec-008"></a>DEC-008 — Autenticação e vínculo do número de WhatsApp

|             |                                                                              |
| ----------- | ---------------------------------------------------------------------------- |
| **Status**  | 🟢 Decidida — [ADR-0002](adr/0002-autenticacao-identidade-propria.md)        |
| **Escolha** | Identidade, papel e sessão são nossos; a prova de identidade entra por porta |
| **Data**    | 2026-09-03                                                                   |

**A segunda pergunta também foi respondida:** o vínculo do número **não** basta
para operação que muda acesso ou tira valor de dentro, e o eixo é **tipo de
ação**, não valor — piso monetário transforma o ataque em aritmética. A tabela
das operações que exigem segundo canal está em
[`seguranca.md`](../arquitetura/seguranca.md#o-que-o-vínculo-do-número-não-autoriza).

**O que a ADR corrigiu:** a documentação afirmava que a confirmação explícita de
`RF-103` contrabalançava o SIM swap. Não contrabalança — ela chega e é
respondida no mesmo canal que o atacante controla. Segue valendo como controle
de usabilidade.

A prova de identidade já é Better Auth auto-hospedado
([ADR-0003](adr/0003-better-auth-como-prova-de-identidade.md)). A
[DEC-009](#dec-009) fechou em VPS, então essa escolha permanece.

### <a id="dec-006"></a>DEC-006 — PSP / adquirente

|             |                                              |
| ----------- | -------------------------------------------- |
| **Status**  | 🟢 Decidida — [ADR-0004](adr/0004-asaas.md)  |
| **Escolha** | Asaas para Pix, boleto, link e cartão online |
| **Data**    | 2026-09-04                                   |

Dinheiro e maquininha: só registro. Sem TEF no recorte.
Contrato: [`integracoes/asaas.md`](../arquitetura/integracoes/asaas.md).
A avaliação anterior da PagMaxx fica em
[`pagmaxx.md`](../arquitetura/integracoes/pagmaxx.md).

### <a id="dec-010"></a>DEC-010 — Cobrança de mensalidade (provedor)

|             |                                             |
| ----------- | ------------------------------------------- |
| **Status**  | 🟢 Decidida — [ADR-0004](adr/0004-asaas.md) |
| **Escolha** | Asaas `/v3/subscriptions` na conta-pai      |
| **Data**    | 2026-09-04                                  |

Preço, trial e tolerância de inadimplência continuam pergunta de produto →
[QST-002](#qst-002). Estado `Restrita`: bloquear escrita, nunca leitura nem
exportação
([`fluxos.md`](../arquitetura/fluxos.md#assinatura-e-bloqueio-por-inadimplência)).

### <a id="dec-015"></a>DEC-015 — Modelo de conta no PSP

|             |                                                                  |
| ----------- | ---------------------------------------------------------------- |
| **Status**  | 🟢 Decidida — [ADR-0005](adr/0005-subconta-asaas-nao-baas.md)    |
| **Escolha** | Subconta Asaas não-BaaS por lojista; KYC fora do caminho crítico |
| **Data**    | 2026-09-04                                                       |

Split por venda (take-rate) **não** entra aqui — [DEC-018](#dec-018).

### <a id="dec-019"></a>DEC-019 — Catálogo PostgreSQL alvo

|             |                                                                          |
| ----------- | ------------------------------------------------------------------------ |
| **Status**  | 🟢 Decidida — [ADR-0006](adr/0006-catalogo-0909-mais-plataforma.md)      |
| **Escolha** | Domínio = `db_0909.sql`; plataforma da main (auth, sessão, cofre, banco) |
| **Data**    | 2026-09-09                                                               |

Baseline novo em `packages/db/src/migrations/`. O arquivo
[`db_0909.sql`](../arquitetura/db_0909.sql) continua documental — não se aplica
com `pnpm db:migrate`. Identidade Better Auth, sessão, cofre fiscal e extrato
**não** são desfeitos. Retrabalho: NR-088 a NR-098.

### <a id="dec-020"></a>DEC-020 — Como o Super Admin (`platform_admin`) atravessa o RLS

|             |                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------- |
| **Status**  | 🟢 Decidida — [ADR-0007](adr/0007-super-admin-por-sessao-auditada.md)                     |
| **Escolha** | "Entrar como" via troca de sessão auditada — não rota paralela, não papel com `BYPASSRLS` |
| **Data**    | 2026-09-10                                                                                |

RNF-025 (2FA para `platform_admin`) e o convite por e-mail (nenhuma
integração de e-mail existe no projeto) ficam de fora desta entrega — ver "O
que fica em aberto" na ADR-0007.

---

### <a id="dec-021"></a>DEC-021 — Conexão entre usuários (rede B2B por proximidade)

|             |                                                                               |
| ----------- | ----------------------------------------------------------------------------- |
| **Status**  | 🟢 Decidida — [ADR-0008](adr/0008-conexao-entre-usuarios-por-proximidade.md)  |
| **Escolha** | Entra agora, não espera a Fase 4 — risco de massa crítica aceito e registrado |
| **Data**    | 2026-09-10                                                                    |

**Histórico.** Esta DEC nasceu ⚪ Adiada: o mesmo motivo que tira
"Marketplace de lojas" do MVP em `docs/produto/escopo-mvp.md` — depende de
massa crítica de lojistas que ainda não existe — se aplicava aqui. Reaberta
no mesmo dia por decisão explícita de quem pediu a funcionalidade, ciente do
risco: a base de usuários pequena continua sendo o motivo pelo qual buscas
por produto específico podem voltar vazias no começo. Ver "Consequências" na
ADR-0008 para o que isso implica em não regredir a decisão por baixa adoção
inicial sem antes medir.

---

### <a id="dec-022"></a>DEC-022 — Como sugerir conexão sem IA

|             |                                                                      |
| ----------- | -------------------------------------------------------------------- |
| **Status**  | 🟢 Decidida — [ADR-0009](adr/0009-sugestao-de-conexao-por-ramo.md)   |
| **Escolha** | Filtragem colaborativa por ramo — sem lista de palavra-chave, sem IA |
| **Data**    | 2026-09-10                                                           |

Sugestão de fornecedor "baseada no negócio" sem exigir busca: se outras
empresas do MESMO ramo (texto livre, comparado sem caixa nem espaço) já tem
conexão ACEITA com uma empresa, ela é sugerida também. Começa vazia até
haver massa crítica de conexões entre pares do mesmo ramo — mesmo risco já
registrado na DEC-021.

---

### <a id="dec-023"></a>DEC-023 — Identidade e recorte do canal WhatsApp

|             |                                                                            |
| ----------- | -------------------------------------------------------------------------- |
| **Status**  | 🟢 Decidida — [ADR-0012](adr/0012-identidade-do-canal-whatsapp.md)         |
| **Escolha** | Celular obrigatório do owner é o vínculo; Fastify + `processMessage`; fake |
| **Data**    | 2026-09-13                                                                 |

O webhook não consulta Better Auth. Não há Workflow Mastra, Channel
`@chat-adapter/whatsapp` nem `MastraServer`. Número desconhecido = silêncio
(RF-095). Chip cola na primeira empresa; só o owner opera; troca no app
substitui. Redis continua fila. WhatsApp é [ADR-0014](adr/0014-meta-cloud-api.md);
memória da conversa é [ADR-0016](adr/0016-memoria-da-conversa-tabelas-nossas.md).
Isolamento cruzado é contexto + RLS, não processor.

---

### <a id="dec-024"></a>DEC-024 — Faturamento: bruto e líquido lado a lado

|             |                                                                |
| ----------- | -------------------------------------------------------------- |
| **Status**  | 🟢 Decidida — NR-141                                           |
| **Escolha** | Mostrar os dois, cada um com o nome que tem, e não escolher um |
| **Data**    | 2026-10-06                                                     |

O QA em cenário real achou "Faturamento" com dois sentidos: Relatórios
mostrava o líquido, e o painel, a IA e o DRE, o bruto. A escolha foi mostrar
os dois em toda tela que fala de faturamento. **Bruto** é o valor das vendas
antes do desconto; **líquido** é o que sobra depois do desconto, do imposto e
da taxa de cartão.

---

### <a id="dec-025"></a>DEC-025 — Cliente sempre com celular

|             |                                                                     |
| ----------- | ------------------------------------------------------------------- |
| **Status**  | 🟢 Decidida — NR-142                                                |
| **Escolha** | CPF/CNPJ, celular e endereço completo obrigatórios em todo cadastro |
| **Data**    | 2026-10-06                                                          |

O web exigia celular e endereço, mas o app e a api aceitavam só o nome. A
regra única passou a ser a do web, e mora no contrato, então vale para web,
app, cadastro rápido do PDV, importação por planilha e IA do WhatsApp. Só o
complemento continua opcional. Quem não quer se identificar compra como
"venda sem cliente", que não cria cadastro. Cliente cadastrado antes da regra
continua existindo, e completa os dados na próxima edição.

**Revisão em 2026-10-07 (NR-149).** O CPF/CNPJ também passou a ser
obrigatório: o cadastro de cliente é um só no web e no app, com os mesmos
requisitos. Antes ele era exigido só no formulário do web.

**Revisão em 2026-11-15 (NR-221).** O **endereço passou a ser opcional**. Salvar o
cliente sem endereço salva e mostra só um aviso: o endereço será necessário
para emitir nota fiscal de serviço. Ao emitir NFS-e no fechamento da venda
para um cliente sem endereço, o sistema pede os dados na hora e já os grava no
cadastro. CPF/CNPJ e celular continuam obrigatórios.

**Revisão em 2026-11-18 (NR-232).** O **CPF passou a ser opcional para pessoa
física**; para empresa, o CNPJ continua obrigatório. Veio de uma usuária em
teste: na venda pela internet não dá para saber o CPF de todo mundo. Sem
documento, o cliente é pessoa física e a nota sai sem identificá-lo. Quando o
CPF é informado, ele é conferido e segue achando cliente repetido. No web, ao
escolher "Pessoa jurídica", o CNPJ é exigido. No app, empresa é quem tem CNPJ.
O celular continua obrigatório.

---

### <a id="dec-026"></a>DEC-026 — Conciliar dá baixa

|             |                                                             |
| ----------- | ----------------------------------------------------------- |
| **Status**  | 🟢 Decidida — implementada na NR-225                        |
| **Escolha** | Conciliar o extrato dá baixa nas contas a pagar e a receber |
| **Data**    | 2026-11-15                                                  |

Antes, conciliar só ligava o lançamento do extrato à conta, e a conta seguia
"em aberto". O fluxo decidido:

1. A loja importa o extrato bancário.
2. O sistema cruza cada lançamento do extrato com as contas a pagar e a
   receber por critérios que coincidem (data prevista, valor etc.).
3. Extrato e contas ficam lado a lado para a pessoa conferir e confirmar cada
   par.
4. No fim, o sistema dá baixa em tudo o que foi confirmado.
5. **A ordem das baixas é a mesma do extrato**, para a pessoa conferir os
   dois e ver que a sequência bate.

Como ficou (NR-225): o extrato guarda a posição de cada linha no arquivo, e a
fila segue data do banco e posição. "Conferir lado a lado" mostra cada linha
com a conta que o sistema casou (valor exato, até 5 dias de diferença, cada
conta para uma linha só). A pessoa marca os pares, escolhe a conta bancária do
extrato e confirma: tudo numa transação, na ordem do extrato, com a baixa na
data do banco. Título já quitado (recebível do cartão) só é ligado. Desfazer a
conciliação estorna a baixa que ela lançou, com o motivo escrito.

---

### <a id="dec-027"></a>DEC-027 — Taxas de recebimento configuráveis

|             |                                                                      |
| ----------- | -------------------------------------------------------------------- |
| **Status**  | 🟢 Decidida — a implementar                                          |
| **Escolha** | Sem tabela fixa: taxa por forma de pagamento, gravada junto da venda |
| **Data**    | 2026-11-15                                                           |

- Loja com Asaas: as tarifas vêm da API do Asaas e ficam gravadas junto da
  venda, para o DRE apurar o líquido certo. O contas a receber já nasce com a
  tarifa descontada.
- Loja sem Asaas: o cadastro das formas de pagamento ganha a taxa de cada uma
  (Pix, débito, crédito à vista, parcelado por número de parcelas), inclusive
  bandeira com taxa diferente.
- Antecipação automática: só um espaço para parametrizar agora; a rotina de
  antecipação fica para uma fase futura.

---

### <a id="dec-028"></a>DEC-028 — Certificado A1 antigo (RC2) lido em modo legado

|             |                                                                      |
| ----------- | -------------------------------------------------------------------- |
| **Status**  | 🟢 Decidida — NR-219                                                 |
| **Escolha** | Ler o A1 antigo em modo legado **só na rotina que lê o certificado** |
| **Data**    | 2026-11-15                                                           |

Alguns A1 vêm com cifra RC2, que o OpenSSL 3 não lê sem o provedor legado.
Ligar o provedor legado na api inteira mudaria a criptografia disponível
para todo o processo; a escolha é limitá-lo à leitura do certificado. Antes,
sem leitura, a tela conferia a senha mas pedia a validade digitada.

**Implementada na NR-219.** A segunda tentativa de leitura roda num processo
do Node à parte, com `--openssl-legacy-provider`, que lê o arquivo e termina;
recebe arquivo e senha pela entrada padrão e sobe com o ambiente vazio.

---

### <a id="dec-029"></a>DEC-029 — Aviso de chamado novo para todos os Super Admins

|             |                                                            |
| ----------- | ---------------------------------------------------------- |
| **Status**  | 🟢 Decidida — NR-220                                       |
| **Escolha** | Todo Super Admin recebe por e-mail o aviso de chamado novo |
| **Data**    | 2026-11-15                                                 |

**Implementada na NR-220.** Um e-mail por Super Admin ativo (ninguém vê o
endereço dos outros), com loja, protocolo, categoria, mensagem e o link da
fila. E-mail que falha não impede o chamado.

---

### <a id="dec-030"></a>DEC-030 — Armazenamento de arquivos

|             |                                                                          |
| ----------- | ------------------------------------------------------------------------ |
| **Status**  | 🟡 Em parte — falta escolher para onde vai a cópia fora do servidor      |
| **Escolha** | Arquivos no disco do servidor (NR-285); cópia na AKA indicada, a definir |
| **Data**    | 2026-11-15, revista em 2026-12-22                                        |

**O que funciona hoje.** A foto do produto e o anexo do chamado ficam numa pasta
do servidor, fora do container. O "Exportar meus dados" baixa na hora e não guarda
nada (NR-284). Nenhum dos três espera contratação.

**Os limites.** Cada foto tem até 2 MB e chega com cerca de 100 KB, porque as
telas a reduzem; cada anexo tem até 5 MB; cada loja guarda até 500 MB. Com menos
de 2 GB livres no disco o envio é recusado, para o banco não parar.

**O que falta.** O servidor é o único lugar onde esses arquivos existem. A cópia
para fora usa o mesmo `BACKUP_REMOTO` do banco (rclone, que fala S3, SFTP e FTP),
e só precisa do destino contratado. Se um dia o disco não bastar, a troca é de um
adapter (`FileStorage`) e uma cópia da pasta: os caminhos no banco não mudam.

---

### <a id="dec-031"></a>DEC-031 — NFS-e: três campos e todos os municípios

|             |                                                          |
| ----------- | -------------------------------------------------------- |
| **Status**  | 🟢 Decidida — a implementar                              |
| **Escolha** | Emissão apta a qualquer município, com três campos novos |
| **Data**    | 2026-11-15                                               |

- **Código de Tributação Nacional** (6 dígitos) — no cadastro da loja.
- **Alíquota do ISS** — no cadastro da loja.
- **NBS** (9 dígitos, o item do serviço) — no cadastro do produto.

Os municípios onde as lojas emitem não são previsíveis: a emissão tem de
servir a todos. Os três campos são os do padrão nacional da NFS-e.

---

### <a id="dec-032"></a>DEC-032 — Publicar em produção sem aprovação no GitHub

|             |                                                                      |
| ----------- | -------------------------------------------------------------------- |
| **Status**  | 🟢 Revista em 2026-12-23 — a aprovação obrigatória foi retirada      |
| **Escolha** | Deploy em produção disparado à mão, sem um segundo clique de ninguém |
| **Data**    | 2026-11-15, revista em 2026-12-23                                    |

**Por que mudou.** A primeira versão pedia a aprovação de Gustavo Guerios em todo
deploy (Environment `production` → Required reviewers). Ligada em 2026-12-22, ela
segurou a primeira publicação por um dia, e também parava as conferências do
servidor e o ensaio mensal do backup, que usam o mesmo Environment. Quem responde
pelo produto preferiu publicar sem ela.

**O que continua valendo:**

- o deploy é disparado à mão (ou por tag `v*`), nunca por push;
- por combinado, só se publica a `main`, com a esteira verde;
- a publicação que falhar devolve a versão anterior.

**O que se perde.** O segundo item é combinado, e não trava: quem tem escrita no
repositório consegue publicar outra branch e alcança os segredos do Environment.
Se isso incomodar, limitar _Settings → Environments → production → Deployment
branches and tags_ a `main` e `v*` fecha essa porta sem trazer a aprovação de volta.

---

### <a id="dec-033"></a>DEC-033 — Super Admin vê a auditoria de todas as lojas

|             |                                                                     |
| ----------- | ------------------------------------------------------------------- |
| **Status**  | 🟢 Decidida — NR-251                                                |
| **Escolha** | Auditoria na Plataforma: a trilha de todas as lojas, só Super Admin |
| **Data**    | 2026-12-01                                                          |

Pedido de quem responde pelo produto: "colocar Auditoria na seção Plataforma,
e que só os Super Admin possam olhar a auditoria de todos os usuários".

**O que muda.** Até aqui a trilha era só da loja (US-061): o Super Admin a lia
depois de entrar numa loja, e a entrada pedia justificativa, que ficava
registrada (ADR-0007). Agora ele também vê, pela Plataforma, quem agiu em
todas as lojas, em que loja, o que fez e quando, sem entrar em nenhuma.

**O que continua.** A auditoria da loja segue igual e só para o dono. A
leitura entre lojas passa só por funções do banco que conferem
`platform_admin_is` (migration 0056), como a fila de chamados. A trilha
continua somente-inserção.

**O que se aceita.** Ler a trilha pela Plataforma não pede justificativa nem
fica registrado na loja, ao contrário de entrar nela. A trilha guarda os
campos que mudaram, e alguns são dados de cliente. Se isso passar a pesar
(LGPD, auditoria externa), o próximo passo é registrar cada consulta da
Plataforma.

## Documentos relacionados

- [ADRs](adr/) — decisões fechadas, com o contexto da época
- [Task Ledger](../processo/task-ledger.md) — o que cada decisão bloqueia
- [Princípios](../arquitetura/principios.md) — o que **não** é negociável
