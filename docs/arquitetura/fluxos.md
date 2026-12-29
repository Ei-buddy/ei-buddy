# Fluxos

Sequências ponta a ponta dos caminhos críticos. Mostram os
[princípios](principios.md) em ação — em especial a convergência dos dois canais
no mesmo caso de uso.

---

## Venda completa

O caminho crítico do produto. Requisitos: RF-027 a RF-044 · RNF-003, RNF-004,
RNF-043, RNF-046.

```mermaid
sequenceDiagram
    autonumber
    actor F as Funcionário
    participant M as apps/mobile
    participant A as apps/api
    participant C as core.registerSale
    participant D as domain
    participant DB as PostgreSQL
    participant Q as fila (Redis)
    participant W as apps/worker
    participant FI as fiscal → SEFAZ

    F->>M: bipa produtos, escolhe cliente e pagamento
    Note over M: carrinho é local — RNF-051<br/>rede instável não trava o balcão
    M->>A: POST /v1/sales + Idempotency-Key
    A->>A: valida com contracts + monta ExecutionContext
    A->>C: registerSale(deps, ctx, input)

    C->>DB: verifica chave de idempotência
    alt chave já usada, mesmo conteúdo
        DB-->>C: venda existente
        C-->>A: 200 com a mesma venda (RNF-043)
    else chave já usada, outro conteúdo
        DB-->>C: venda existente
        C-->>A: 409 com a venda gravada e o que faltou
    else chave nova
        opt venda de um orçamento
            C->>DB: trava o orçamento, recusa se já virou venda (409)
        end
        C->>D: calculateSaleTotals(itens, pagamentos, regras, tarifas)
        D-->>C: bruto, custo, imposto, tarifa, líquido, margem

        rect rgba(90,140,200,0.12)
            Note over C,DB: uma única transação — RNF-046
            C->>DB: grava Sale + SaleItems + Payments
            C->>DB: baixa estoque (InventoryMovement)
            C->>DB: cria Receivable por parcela, com valor líquido
            C->>DB: atualiza carteira do cliente (se wallet)
            C->>DB: marca o orçamento como vendido (se houver)
            C->>DB: grava AuditLog (autor, canal, antes/depois)
        end

        C->>Q: enfileira invoice-issue
        C-->>A: venda registrada
        A-->>M: 201 Created
        Note over M: RNF-003: ≤ 1,5 s<br/>sem esperar a SEFAZ — RNF-004
    end

    Note over DB: o pedido da nota já está gravado,<br/>como "em processamento" (TRI-038)
    Q->>W: consome invoice-issue
    W->>DB: o pedido ainda vale? carimba o envio
    W->>FI: emite NFC-e
    alt autorizada
        FI-->>W: chave de acesso + XML
        W->>DB: grava nota, XML e estado "autorizada"
        W->>Q: enfileira whatsapp-send (DANFE ao cliente)
    else SEFAZ indisponível
        W->>DB: marca "em contingência" (RF-052)
        Note over W: retransmite quando voltar — RF-053
    else rejeitada
        FI-->>W: código de rejeição
        W->>DB: grava rejeição traduzida (RF-047)
        Note over W: a venda continua válida — só a nota falhou
    end
```

**Decisões visíveis aqui:**

1. **A venda fecha antes da nota.** A emissão é assíncrona porque a SEFAZ é
   instável e o balcão não pode parar por causa disso.
2. **Uma transação para tudo que muda valor.** Ou venda, estoque, recebível e
   auditoria mudam juntos, ou nada muda.
3. **A idempotência é verificada antes de qualquer cálculo.** Rede ruim gera
   reenvio; reenvio não pode gerar venda dupla. A chave identifica a tentativa, e
   não o conteúdo: com outro carrinho, o 409 traz em `error.details` a venda que
   entrou e o que ficou de fora (`saleConflictSchema`), e a tela oferece vender só
   o resto, com chave nova. A comparação lê a própria venda gravada, então vale
   também para as antigas.
4. **Um orçamento vira uma venda só.** `quoteId` vai no `POST /sales`, e o
   orçamento fecha na mesma transação. `POST /orcamentos/:id/converter` continua
   para o aplicativo antigo, que vende e marca depois: nesse caminho, a segunda
   venda não é impedida.
5. **Estado visível ao lojista é composto**, não um `status` na venda. Nota,
   recebível e falha de job vivem nas tabelas deles — ver
   [`dados.md`](dados.md#estados-da-venda).
   Falha no `registerSale` = nenhuma linha; falha na SEFAZ/Pix depois = venda
   existe com o estado filho explícito (RF-054, US-025).

### O pedido da nota — TRI-038

A fila só avisa que há um pedido. Quem diz se ele vale é a linha em `invoices` (NFC-e)
ou `service_invoices` (NFS-e).

1. **O pedido entra no banco antes da fila**, com a venda travada, como `processing`.
   Venda estornada ou devolvida não abre pedido.
2. **Antes de cada envio, o worker carimba `last_sent_at`.** Se o estorno retirou o
   pedido (`withdrawn_at`), o carimbo é recusado e nada é enviado.
3. **Quem já enviou uma vez consulta antes de enviar de novo.** A resposta do primeiro
   envio pode ter se perdido com a nota emitida.
4. **"Não saiu" só se grava com certeza**: nada foi enviado, o provedor recusou, ou ele
   diz que não conhece a nota mais de 2 minutos depois do último envio.
5. **Pedido parado não se perde.** `invoice-resume` roda a cada 2 minutos e retoma o que
   ficou sem resposta. Depois da primeira hora, tenta cada nota a cada 15 minutos. Vale
   para a NFC-e; a NFS-e tem a própria sequência de consultas.
6. **O conteúdo sai da venda na hora do envio**, e não do job. Ela pode ter sido devolvida
   em parte na espera (TRI-094). A devolução que chega depois dessa leitura retira o
   pedido, e o carimbo é recusado.

### Venda devolvida em parte — TRI-094, TRI-096

O cliente recebe de volta a parte dos itens **no que ele pagou**, com o desconto da venda:

`(bruto − desconto) × bruto devolvido ÷ bruto`, arredondado ao centavo, meio para cima.

A conta é acumulada, e cada devolução vale a diferença entre o depois e o antes. Assim ela
fecha no centavo em qualquer número de devoluções. A nota leva os itens que ficaram e soma
o cobrado menos esse valor; item todo devolvido não aparece. `sales.returned_amount_cents`
guarda o **preço cheio** do que voltou, e não o que o cliente recebeu.

## Venda pelo WhatsApp

O mesmo caso de uso, outro canal. Requisitos: RF-100 a RF-104. A identidade
do remetente é [ADR-0012](../decisoes/adr/0012-identidade-do-canal-whatsapp.md):
`processMessage` resolve o `peer` para o owner da primeira empresa. Contexto
de conversa (RF-105/106) é [ADR-0016](../decisoes/adr/0016-memoria-da-conversa-tabelas-nossas.md)
(NR-062): tabelas nossas, janela de 12 msgs, idle 2 h.

```mermaid
sequenceDiagram
    autonumber
    actor L as Lojista
    participant WA as Provedor WhatsApp
    participant A as apps/api
    participant AG as packages/agent<br/>processMessage
    participant M as Mastra Agent<br/>generate maxSteps:1
    participant LLM as OpenAI gpt-4o-mini
    participant C as core.registerSale

    L->>WA: "venda pro João: 2 camisetas M a 49,90, pagou no Pix"
    WA->>A: webhook
    A->>A: verifica assinatura do webhook (RNF-028)
    A->>AG: processMessage(channel whatsapp, peer, texto)

    AG->>AG: peer é o celular do owner da primeira empresa? (RF-094, RF-095)
    alt número desconhecido
        AG-->>WA: ignora, sem revelar informação
    end

    Note over AG: RF-105 — histórico recente (ADR-0016); idle 2 h corta anáfora
    AG->>M: decide(texto + tools de contracts)
    M->>LLM: prompt mínimo + schemas
    LLM-->>M: tool call registerSale(args)
    Note over M: execute Mastra = identidade<br/>não grava valor
    M-->>AG: tool + args

    AG->>AG: parseToolArgs (mesmo Zod da rota HTTP)
    alt produto ambíguo / args inválidos
        AG-->>L: "Camiseta M azul ou branca?" (RF-102)
        L->>AG: responde
    end

    rect rgba(200,150,60,0.15)
        Note over AG,L: mutatesValue → confirmação nossa (não HITL Mastra) — RF-103
        AG-->>L: "Venda para João: 2× Camiseta M — R$ 99,80 no Pix. Confirma?"
        alt confirma
            L->>AG: "sim"
        else recusa, ambiguidade ou tempo esgotado
            L->>AG: outra coisa / silêncio
            AG-->>L: cancelado, nada foi criado (RF-104)
        end
    end

    AG->>C: registerSale(deps, ctx{channel:'whatsapp'}, input)
    Note over C: daqui em diante é IDÊNTICO ao fluxo do app:<br/>mesmos cálculos, mesma transação, mesma auditoria
    C-->>AG: venda registrada
    AG-->>L: "Pronto. Venda #1042 — R$ 99,80. Nota sendo emitida."
```

Detalhe do runtime e do que o Mastra **não** faz neste caminho:
[`integracoes/mastra.md`](integracoes/mastra.md).

### Confirmação de ações sensíveis

A regra que separa consulta de ação:

| Tipo de intenção   | Confirmação    | Exemplo                        |
| ------------------ | -------------- | ------------------------------ |
| Leitura            | ❌ não pede    | "quanto vendi hoje?"           |
| Criação de valor   | ✅ obrigatória | lançar venda, lançar conta     |
| Alteração de valor | ✅ obrigatória | mudar preço, alterar recebível |
| Exclusão / estorno | ✅ obrigatória | cancelar venda, estornar baixa |
| Envio a terceiro   | ✅ obrigatória | enviar cobrança ao cliente     |

Uma confirmação pendente expira. Resposta ambígua conta como **não** — o custo
de errar para o lado do "não" é uma pergunta repetida; para o lado do "sim" é um
lançamento financeiro errado.

## Cobrança de cliente inadimplente

Requisitos: RF-068 a RF-072 · RNF-032.

```mermaid
sequenceDiagram
    autonumber
    participant W as apps/worker
    participant C as core
    participant DB as PostgreSQL
    participant WA as whatsapp
    actor CL as Cliente final
    actor L as Lojista

    Note over W: job diário
    W->>C: listOverdueReceivables()
    C->>DB: recebíveis vencidos por empresa
    DB-->>C: lista

    loop cada recebível vencido
        C->>C: cliente tem consentimento? (RNF-032)
        alt sem consentimento
            C->>DB: registra "bloqueado por falta de consentimento"
            Note over C: nunca envia — LGPD
        else com consentimento
            C->>DB: já cobrado hoje?
            alt já cobrado
                Note over C: não reenvia — evita assédio
            else
                C->>WA: envia cobrança (valor, vencimento, origem)
                WA->>CL: mensagem
                C->>DB: registra data e canal do envio (RF-069)
            end
        end
    end

    CL->>L: paga
    L->>C: settleReceivable()
    C->>DB: baixa + atualiza saldo do cliente
    Note over C: cobranças futuras daquele recebível cessam (RF-070)
```

### Baixa: um pagamento entra uma vez

Vale para recebível e pagável, por qualquer caminho: tela, Buddy, aviso de
pagamento e conciliação.

1. **O saldo é lido com a linha travada.** Quem chega ao mesmo tempo espera e lê o
   saldo que sobrou. Estorno, cancelamento e devolução travam o mesmo título.
2. **A ordem das travas é uma só**, senão duas operações se travam uma à outra:
   chave da tentativa → venda ou compra → nota → linha do extrato → títulos, por `id` →
   clientes, por `id` → produtos, por `id`. Quem mexe em vários títulos trava todos
   antes de gravar. O aviso de pagamento não entra nessa regra: baixa cada título numa
   transação própria.
3. **A baixa aceita `idempotency-key`**, como a venda. Repetida com o mesmo
   conteúdo, devolve a baixa já gravada (200, e não 201); com outro, responde 409 e
   diz o que entrou. Sem a chave, que o aplicativo antigo não manda, cada pedido é
   uma baixa. No aviso, a chave é a cobrança mais o título.

## Conciliação bancária

Requisitos: RF-074 a RF-080.

```mermaid
sequenceDiagram
    autonumber
    participant W as apps/worker
    participant BK as banking → Open Finance
    participant C as core
    participant DB as PostgreSQL
    actor L as Lojista

    Note over W: job periódico
    W->>BK: busca transações desde o último marco
    alt consentimento expirado
        BK-->>W: erro de autorização
        W->>C: notifica lojista com link de renovação (RF-075)
        Note over C: conciliações anteriores são preservadas
    else ok
        BK-->>W: transações
        W->>C: importBankTransactions()
        C->>DB: grava ignorando duplicadas por hash externo
    end

    L->>C: abre a conciliação
    C->>DB: busca lançamentos compatíveis por valor e data
    C-->>L: sugestões ordenadas por confiança

    alt sugestão correta
        L->>C: confirma
        C->>DB: marca transação e lançamento como conciliados
    else sem correspondência
        L->>C: cria lançamento a partir da transação (RF-079)
    else conciliação errada já feita
        L->>C: desfaz
        C->>DB: ambos voltam à fila (RF-080)
    end
```

## Assinatura e bloqueio por inadimplência

Requisitos: RF-110 a RF-118.

```mermaid
stateDiagram-v2
    [*] --> Trial: empresa criada
    Trial --> Ativa: plano contratado e pago
    Trial --> Restrita: trial expirado sem plano

    Ativa --> Vencida: cobrança não paga
    Vencida --> Ativa: pagamento confirmado
    Vencida --> Restrita: prazo de tolerância esgotado

    Restrita --> Ativa: pagamento confirmado
    Ativa --> Encerrada: cancelamento pedido, e o período pago acabou
    Trial --> Encerrada: cancelamento pedido, e o teste acabou
    Vencida --> Encerrada: cancelamento pelo lojista
    Restrita --> Encerrada: cancelamento pelo lojista
    Encerrada --> Restrita: escolheu um plano de novo, falta pagar


    note right of Restrita
        Restrita NÃO é bloqueio total:
        • leitura ✅
        • exportação ✅ (RF-126)
        • criar lançamento ❌
        • assistente responde
          informando o bloqueio
    end note
```

O estado `Restrita` é decisão de produto, não limitação técnica: sequestrar o
dado do lojista para forçar pagamento contradiz o princípio 5 da
[visão](../produto/visao.md#princípios-de-produto), e transforma um cliente
inadimplente em detrator.

### O lojista cancela a mensalidade

Requisito: RF-152. Pela tela Assinatura, no site e no app, só pelo dono.

- **Para de cobrar na hora:** a recorrência é removida no Asaas, e com ela as faturas
  pendentes e vencidas.
- **Usa o que pagou:** a loja em dia funciona até o fim do período pago, e a que está em
  teste, até o fim do teste. Até lá o estado continua o mesmo, com `cancelled_at` (quando
  pediu) e `current_period_ends_at` (até quando usa). Quem encerra é a varredura diária.
- **Atrasada ou restrita encerra na hora:** não há período pago para usar.
- **Pode voltar:** escolher um plano antes do fim cria uma recorrência que só vence quando
  o período pago acaba; depois do fim, a loja volta com o pagamento. O desconto do cupom,
  se já saiu numa mensalidade paga, não se repete.

O pedido é gravado antes de falar com o provedor, porque ele avisa "assinatura removida"
segundos depois, e esse aviso não pode tirar da loja o mês pago. Se o provedor recusar, o
pedido é desfeito e a tela diz que não cancelou. Se o processo cair no meio, a varredura do
dia seguinte termina o cancelamento.

## Cancelamento de venda com nota emitida

Requisitos: RF-043, RF-050, RF-051.

```mermaid
flowchart TD
    START([lojista pede cancelamento]) --> HASINV{nota emitida?}

    HASINV -->|não| REVERT
    HASINV -->|pedida, sem resposta| ASK{o provedor<br/>diz o que houve?}
    ASK -->|não saiu| REVERT
    ASK -->|saiu| DEADLINE
    ASK -->|não responde| WAIT[recusa e diz quando<br/>tentar de novo<br/>TRI-038]
    HASINV -->|sim| DEADLINE{dentro do<br/>prazo legal?}

    DEADLINE -->|sim| CANCELNF[cancela na SEFAZ<br/>com justificativa]
    DEADLINE -->|não| REFUSE[recusa o cancelamento<br/>orienta devolução<br/>RF-051]

    CANCELNF --> OK{SEFAZ aceitou?}
    OK -->|não| FAIL[informa o erro<br/>nada é estornado]
    OK -->|sim| REVERT

    REVERT[/"estorno em uma transação:<br/>• estoque volta<br/>• recebíveis cancelados<br/>• carteira restaurada<br/>• auditoria registra quem e por quê"/]
    REVERT --> DONE([venda marcada como cancelada<br/>nunca apagada — RNF-040])

    style REFUSE fill:#7c2d12,color:#fff
    style WAIT fill:#7c2d12,color:#fff
    style FAIL fill:#7c2d12,color:#fff
    style DONE fill:#14532d,color:#fff
```

**A ordem importa:** cancela a nota **antes** de estornar. O contrário deixaria
o sistema estornado e a SEFAZ com nota válida — divergência fiscal que ninguém
percebe até a fiscalização.

**Nota pedida e sem resposta** vale igual para o cancelamento e para a devolução:

- A que nunca foi enviada é retirada na mesma transação do estorno.
- A que já foi enviada pode ter saído. O estorno para os envios e pergunta ao provedor.
  Enquanto ninguém souber, ele é recusado: aceitar e descobrir depois que a nota saiu
  deixaria a loja com nota válida de venda desfeita, e só 30 minutos para cancelá-la.
- **A loja não fica presa:** 24 horas depois do último envio sem resposta, o estorno é
  aceito, e a nota nunca mais é reenviada. A NFC-e continua sendo consultada; se aparecer
  autorizada, `invoice-resume` falha de propósito e o time é avisado. A NFS-e não tem esse
  aviso: o desfecho chega pelo webhook da Focus ou quando alguém abre a venda.

## Onboarding até a primeira venda

Alvo: 15 minutos ([M3](../produto/visao.md#métricas-de-sucesso)).

```mermaid
flowchart LR
    A([baixa o app]) --> B[cadastro por CNPJ<br/>~2 min]
    B --> C[regime tributário<br/>~1 min]
    C --> D{quer emitir<br/>nota agora?}
    D -->|não| F
    D -->|sim| E[certificado A1<br/>~3 min]
    E --> F[cadastra 1 produto<br/>~2 min]
    F --> G[primeira venda<br/>~1 min]
    G --> H([valor percebido])

    C -.->|opcional, depois| I[vincular WhatsApp]
    C -.->|opcional, depois| J[convidar funcionário]
    C -.->|opcional, depois| K[conta bancária]

    style H fill:#14532d,color:#fff
```

Tudo que não está no caminho principal é adiável. O certificado digital é o
maior risco de abandono — por isso é pulável, com a emissão fiscal desativada
até ser configurado.

## Documentos relacionados

- [Princípios](principios.md) — as regras que estes fluxos respeitam
- [Visão geral](visao-geral.md) — os containers envolvidos
- [Dados](dados.md) — as tabelas tocadas por estas transações
- [User Stories](../produto/user-stories.md) — os critérios de aceite
