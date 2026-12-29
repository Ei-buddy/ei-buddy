# Estratégia de testes

O que testar em cada camada — e, tão importante quanto, **o que não testar**.

---

## Princípio

> Teste é para você mudar o código sem medo. Se um teste não te dá coragem de
> refatorar, ele está custando manutenção sem pagar nada de volta.

O corolário desconfortável: **teste que só verifica que uma função foi chamada
não prova nada.** Ele quebra quando você refatora e passa quando o
comportamento está errado — exatamente o oposto do que se quer.

## A pirâmide, por camada

```
        ┌──────────────────────┐
        │  E2E — poucos        │  fluxo de venda completo, no navegador
        ├──────────────────────┤
        │  Integração — alguns │  caso de uso + Postgres real
        ├──────────────────────┤
        │  Unidade — muitos    │  domain e money, sem I/O
        └──────────────────────┘
```

| Módulo           | Tipo predominante                   | Cobertura mínima                                             | Por quê                                         |
| ---------------- | ----------------------------------- | ------------------------------------------------------------ | ----------------------------------------------- |
| `money`          | unidade + propriedade               | **90%** ([RNF-068](../produto/requisitos-nao-funcionais.md)) | erro aqui contamina tudo                        |
| `domain`         | unidade + propriedade               | **90%**                                                      | é a regra de negócio; é barato testar           |
| `contracts`      | unidade                             | 80%                                                          | schema errado passa dado errado adiante         |
| `core`           | integração com banco real           | **70%**                                                      | é onde transação e autorização vivem            |
| `db`             | integração                          | —                                                            | testado através de `core` + testes de RLS       |
| adapters         | contrato + falso                    | —                                                            | contra sandbox do provedor, fora da CI          |
| `agent`          | unidade nas tools + integração      | —                                                            | interpretação testada por casos gravados        |
| `api`            | integração de rota                  | —                                                            | contrato HTTP, autenticação, contexto           |
| `worker`         | integração de job                   | —                                                            | reprocessamento e descarte                      |
| `web` / `mobile` | componente + E2E do caminho crítico | —                                                            | tela muda muito; teste de tela envelhece rápido |

## Testes de unidade

Onde: `domain`, `money`, `contracts`.

Rápidos (milissegundos), sem banco, sem rede, sem relógio.

```ts
it('distribui o resto sem perder centavo', () => {
  const parcelas = Money.parse('100.00').allocate(3)
  expect(parcelas.map((p) => p.toDecimalString())).toEqual(['33.34', '33.33', '33.33'])
  expect(Money.sum(parcelas).equals(Money.parse('100.00'))).toBe(true)
})
```

### Testes de propriedade onde há dinheiro

Para regra financeira, exemplo isolado não basta. Verifique a **invariante**
sobre uma faixa:

```ts
it('soma sempre bate, para qualquer valor e qualquer numero de parcelas', () => {
  for (let cents = 0; cents <= 200; cents++) {
    for (let parts = 1; parts <= 12; parts++) {
      const total = Money.fromCents(cents)
      expect(Money.sum(total.allocate(parts)).cents).toBe(total.cents)
    }
  }
})
```

Este teste é real e está em [`packages/money`](../../packages/money/README.md).
Ele prova [RNF-045](../produto/requisitos-nao-funcionais.md) de um jeito que
três exemplos escolhidos a dedo nunca provariam.

Use a mesma abordagem para: divisão de parcelas, cálculo de imposto,
arredondamento de tarifa, rateio de desconto.

## Testes de integração

Onde: `core`, `db`, `api`, `worker`.

**Contra um Postgres de verdade**, subido em container — nunca contra banco
fingido. O motivo: metade do que queremos testar (transação, RLS, restrição de
integridade, concorrência) simplesmente não existe num banco fingido.

```ts
it('registra venda, baixa estoque e cria recebivel na mesma transacao', async () => {
  const before = await inventoryOf(product.id)
  await registerSale(deps, ctx, input)
  expect(await inventoryOf(product.id)).toBe(before - 2)
  expect(await receivablesOf(sale.id)).toHaveLength(3)
})

it('nao deixa estado parcial quando a transacao falha', async () => {
  const before = await inventoryOf(product.id)
  await expect(registerSale(deps, ctx, inputQueFalhaNoFim)).rejects.toThrow()
  expect(await inventoryOf(product.id)).toBe(before) // RNF-046
})
```

Cada teste roda em transação revertida ao final, ou em base descartável. Testes
não podem depender da ordem em que rodam.

### Testes de isolamento — obrigatórios

O teste mais importante do sistema inteiro:

```ts
it('nao enxerga dado de outra empresa', async () => {
  const outra = await createCompany()
  const venda = await createSale({ companyId: outra.id })

  await withTenant(minhaEmpresa.id, async () => {
    expect(await findSale(venda.id)).toBeNull() // 404, nunca 403
  })
})

it('falha quando nao ha empresa no contexto', async () => {
  await expect(withoutTenant(() => listSales())).rejects.toThrow() // RF-121
})
```

[RNF-021](../produto/requisitos-nao-funcionais.md) exige isolamento **imposto
pelo banco**. Sem esse teste, "temos RLS" é fé, não fato — e a ameaça T1 de
[`seguranca.md`](../arquitetura/seguranca.md#modelo-de-ameaças) é existencial.

## Testes de contrato — adapters

Provedor externo não entra na CI: é lento, instável, custa dinheiro e às vezes
exige credencial.

| Camada              | Onde roda         | O quê                                                    |
| ------------------- | ----------------- | -------------------------------------------------------- |
| Contrato da porta   | CI                | o adapter falso e o real satisfazem a **mesma** suíte    |
| Contra sandbox      | manual / agendado | valida contra o ambiente de homologação do provedor      |
| Contrato de webhook | CI                | corpo gravado do provedor real, validado contra o parser |

O terceiro é o que mais paga. Guarde o corpo real de um webhook e teste contra
ele — inclusive os casos que a documentação da
[PagMaxx](../arquitetura/integracoes/pagmaxx.md#6-detalhes-que-geram-bug-se-ignorados)
avisa que existem: `type` nulo, `payment.approved` que nunca chega, `amount`
como decimal.

```ts
it('trata evento com type nulo sem quebrar', () => {
  expect(parseWebhook(eventoComTypeNulo)).toEqual({ ignored: true })
})

it('converte amount decimal para centavos sem passar por float', () => {
  expect(parsePayment({ amount: 129.9 }).amount.cents).toBe(12990n)
})
```

## Testes E2E

Poucos, e **só do caminho crítico**:

1. Onboarding → primeira venda
2. Venda completa com código de barras → pagamento → recebível
3. Cobrança pelo WhatsApp → link de pagamento → baixa por webhook

E2E é caro de manter e instável por natureza. Cada teste novo precisa se
justificar contra esse custo. Três testes E2E confiáveis valem mais que trinta
que falham aleatoriamente — porque suíte que falha à toa deixa de ser lida, e
aí não serve para nada.

### Onde eles rodam hoje — NR-049

| Fluxo                                           | Onde                                                                                                                     |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 1 — Onboarding → primeira venda                 | **Navegador** — [`e2e/1-onboarding-primeira-venda.spec.ts`](../../e2e/1-onboarding-primeira-venda.spec.ts)               |
| 2 — Código de barras → pagamento → recebível    | **Navegador** — [`e2e/2-codigo-de-barras-ate-o-recebivel.spec.ts`](../../e2e/2-codigo-de-barras-ate-o-recebivel.spec.ts) |
| 3 — WhatsApp → link de pagamento → webhook      | API — [`cobranca-ate-a-baixa.test.ts`](../../apps/api/src/e2e/cobranca-ate-a-baixa.test.ts)                              |
| 8 — Serviço vendido → NFS-e autorizada (NR-246) | **Navegador** — [`e2e/8-nfse-da-venda.spec.ts`](../../e2e/8-nfse-da-venda.spec.ts)                                       |

**Navegador** (Playwright, `pnpm test:e2e`): tela → BFF → api → Postgres, tudo
de verdade. O cadastro do fluxo 1 é feito pela tela; o que é só preparação (o
produto, a loja do fluxo 2) entra pela api, para o teste ler como o fluxo que
prova. O leitor de código usa a entrada manual — a CI não tem câmera.

Na CI é o job **E2E navegador**: sobe o mesmo banco do `.env.example` (com os
papéis do script de init, porque a api recusa superusuário), faz o build do
web e deixa o `webServer` do `playwright.config.ts` subir api, web e worker. Uma nova
tentativa, só na CI; teste que precisa de mais que isso está quebrado.

O **fluxo 8** (NFS-e, NR-246) é o único que precisa do worker: a NFS-e é
assíncrona, e quem envia e consulta é a fila. O emissor é o falso
(`FISCAL_PROVIDER=fake`, "processando" no envio e "autorizada" na primeira
consulta). O certificado é o A1 de teste, então o job gera uma `SECRETS_KEY` de
descarte. O código IBGE da cidade vem da BrasilAPI de verdade, como em produção.

Localmente, com `pnpm dev` no ar: `pnpm test:e2e`. Na sessão de nuvem,
`PW_CHROMIUM_PATH=/opt/pw-browsers/chromium pnpm test:e2e`.

**API** (`apps/api/src/e2e/`): o fluxo 3 continua aqui porque o ENVIO pelo
WhatsApp ainda é o remetente falso (a NR-046 é o adapter real); incluí-lo no
navegador exercitaria mock. Os fluxos 1 e 2 também seguem aqui, mais baratos,
cobrindo o que a tela não mostra (liquido, tarifa, cancelamento, devolução).

A conversa da lojista com o Buddy (`conversa-pelo-whatsapp.test.ts`) usa o
[Fake WhatsApp](../../packages/whatsapp/README.md#fake-whatsapp) no lugar da Meta e o
modelo dublê; webhook, adapter, agente e Postgres são os de verdade. As falhas da
Meta (duplicata, atraso, recusa, queda) estão em `whatsapp-com-falhas.test.ts`.

## Telas do app — NR-432 e NR-433

O app tem dois executores, os dois no `pnpm test`: a lógica (`src/**/*.test.ts`) no vitest
e as telas (`apps/mobile/test/screens/*.test.tsx`) no Jest, com o preset `jest-expo`, que é
o que sabe rodar React Native sem aparelho.

Para mais um teste de tela, copie [`produto-novo.test.tsx`](../../apps/mobile/test/screens/produto-novo.test.tsx):

1. `signIn()`, se a tela exige sessão, e `fakeApi.serve({ 'GET /rota': reply(corpo) })` com
   tudo o que ela pede. Rota não declarada reprova o teste. `HEADER_ROUTES` atende o cabeçalho.
2. `const { user, screen } = await renderScreen('rota', Tela, { destinations: ['inicio'] })`.
3. Ache por texto, papel ou rótulo e toque com `user`. O `Alert` do sistema se lê e se toca
   por `nativeAlert`.
4. Cubra o estado normal, o vazio e o de erro (`refusal` e `offline`), e confira que o
   digitado continua lá.

Não troque módulo nosso por dublê: o que se falsifica é a rede e o que só existe no aparelho
([`setup.ts`](../../apps/mobile/test/jest/setup.ts)). Bug do produto ainda não corrigido fica em
`it.failing`, com o motivo no comentário.

```bash
pnpm --filter @na-regua/mobile exec jest pdv
```

O cache de transformação fica em `apps/mobile/node_modules/.cache/jest`, e a CI o guarda
entre execuções: sem ele, transformar o React Native é a maior parte do tempo.

## Provedor fora do ar ou lento

Pagamento, nota, banco, e-mail e mensalidade falsos caem e atrasam com o sistema no ar.
Suba api e worker com `PROVIDER_FAULTS=1` (no `.env`, ou no ambiente do processo; a
campanha de QA já liga); sem ela, nada muda. O teste liga e desliga a falha pelo Redis, sem reiniciar nada:

```ts
import { connectProviderFaults } from '@na-regua/provider-faults/control'

const provedores = await connectProviderFaults() // REDIS_URL, o mesmo da api
await provedores.goDown('fiscal', companyId)
// ... a venda fecha, e a nota fica pendente
expect(await provedores.hits('fiscal', companyId)).toBeGreaterThan(0)
await provedores.comeBack('fiscal', companyId)
await provedores.close() // no afterEach: desliga o que este teste ligou
```

- **`hits` maior que zero é obrigatório no teste.** Sem ele, esquecer `PROVIDER_FAULTS`
  deixa o teste verde sem queda nenhuma.
- **Em paralelo**, cada teste derruba só a própria loja (em `email`, o próprio
  destinatário). `EVERYONE` atinge todas, e pede execução em série.
- A falha usa o erro e o prazo do adapter verdadeiro. Vence sozinha em 10 minutos.

Opções, limites e o que impede o uso em produção:
[`packages/provider-faults`](../../packages/provider-faults/README.md).

## Campanha de QA — suíte completa, só a mando

São duas suítes no navegador. O E2E acima é o caminho crítico e roda em todo PR. A
campanha ([spec 015](../../specs/015-qa-evals/spec.md)) cobre cinco jornadas em sete
condições, mais a verificação básica das demais telas, no desktop e em tela de celular
Android, e **nunca roda em PR, em push nem agendada**. Rode antes de promover `dev` para `main` com mudança grande.

**No GitHub:** _Actions → Campanha de QA → Run workflow_, com a jornada e a tela. A matriz
sai no resumo da rodada; gravações e capturas ficam no artefato por 7 dias.

**Na sua máquina**, com a infra no ar, o `.env` pronto (com `SECRETS_KEY`, ou o aviso de pagamento
responde "não configurada") e o banco migrado:

```bash
pnpm qa                                          # tudo
pnpm qa --journey primeira-venda --screen celular
pnpm qa --journey demais-telas                   # so a verificacao basica das telas
pnpm qa -- --headed                              # o que vem depois de -- vai para o Playwright
pnpm qa:test                                     # os testes da própria campanha
```

O comando faz o build do web e sobe api, Buddy, web e worker em portas próprias (3933, 3934 e
3900), com todos os provedores falsos, mesmo que o seu `.env` tenha chaves. As lojas de teste ficam no
banco do `.env`. Para repetir rápido enquanto escreve um teste, use o `pnpm dev` aberto:
`E2E_BASE_URL=http://localhost:3000 pnpm qa`. Aí valem os provedores do seu `.env`.

O Buddy da campanha (`apps/api/src/local-chat/campaign-server.ts`) atende o assistente e o
webhook do WhatsApp com o modelo dublê, e repassa o resto à api. O teste derruba ou segura o
modelo com a fixture `model`, e cada teste sobe o Fake WhatsApp na porta 3935 com `whatsApp`,
as duas em `qa/journeys/buddy-support.ts`. Por isso a jornada `buddy` não roda com `E2E_BASE_URL`.

O relatório fica em `qa/output/report/report.md`:

| Na matriz         | Significa                                                      | A rodada |
| ----------------- | -------------------------------------------------------------- | -------- |
| passou            | todos os casos da célula passaram                              | verde    |
| **ERRO NOVO**     | falhou, e nenhum registro explica                              | vermelha |
| conhecido TRI-xxx | falhou como o registro diz                                     | verde    |
| CORRIGIDO TRI-xxx | o erro conhecido parou: tire a marca e feche o registro        | verde    |
| instável          | falhou e passou na segunda tentativa; se repetir, vira TRI-xxx | verde    |
| não se aplica     | com o motivo escrito                                           | verde    |
| não terminou      | a rodada parou antes                                           | vermelha |
| não coberta       | ainda não há teste                                             | verde    |
| não rodou         | a rodada tinha filtro extra, ou nem começou                    | —        |

### Demais telas — NR-428

Cada tela do site abre nos dois tamanhos, e nela se confere: erro no console (`console.error`,
erro de script e pedido que voltou com erro), a mesma acessibilidade das jornadas e a rolagem
lateral. A lista **sai dos arquivos de rota** (`page.tsx` e `not-found.tsx` em
`apps/web/src/app`), então tela nova entra sozinha: sem `[id]` no endereço, ela é aberta como
visitante, lojista (`/app`) ou Super Admin (`/app/plataforma`).

Tela com `[id]` pede uma receita em
[`screens-support.ts`](../../qa/journeys/screens-support.ts), que diz qual dado abrir. Sem a
receita, o relatório mostra **sem verificação** na linha dela. A rodada continua verde.

Para o Super Admin, a campanha grava a concessão direto no banco (a api só deixa um Super Admin
criar outro) e a apaga no fim do caso.

### Acrescentar uma célula

1. Abra `qa/journeys/<jornada>.spec.ts`, ou crie, com os nomes de [`qa/matrix.ts`](../../qa/matrix.ts).
2. Escreva o teste com `cell`. Ele roda sozinho nas duas telas. Cada caso cria a própria loja.

   ```ts
   test(
     'clicar duas vezes em fechar gera uma venda',
     cell({ journey: 'pdv', condition: 'clique-duplo' }),
     async ({ page }) => {
       await lojaNova(page.request)
       // ...
       await checkAccessibility(page, 'pagamento')
       expect(await query('select ...', [cnpj])).toEqual([...])
     },
   )
   ```

3. Em cada tela percorrida, chame `checkAccessibility` com a tela pronta e antes do próximo
   clique: contraste, rótulo, foco do teclado e rolagem lateral. Ela não para a jornada.
4. Confira o que ficou gravado com `query`, que só lê.
5. Rode `pnpm qa --journey <jornada>`.

Uma célula pode ter vários testes; vale o pior resultado. O modelo é
[`primeira-venda.spec.ts`](../../qa/journeys/primeira-venda.spec.ts).

**Achou um erro?** Registre em [`triagem/`](../processo/triagem.md) e cite-o no teste. S1 e
falha de segurança não esperam: veja a triagem.

```ts
cell({
  journey: 'pdv',
  condition: 'clique-duplo',
  known: [{ triage: 'TRI-xxx', error: 'duas vendas', screens: ['celular'] }],
})
```

`error` é um trecho da mensagem com que o teste falha hoje. Se ele falhar por outro motivo, conta
como erro novo. Registro que não existe reprova a rodada, e `test.fail()` direto também.

**Não faz sentido?** `notApplicable({ journey, condition, reason })`.

## Evals do Buddy

Medem se o modelo real acerta, em `packages/agent/eval/cases/`. Custam dinheiro e só
rodam quando alguém manda: `pnpm --filter @na-regua/agent eval` mostra a estimativa, e
`--run` roda. O `pnpm test` cobre só o executor, com o modelo dublê e a rede bloqueada.
Como rodar e escrever um caso: [`packages/agent`](../../packages/agent/README.md#testes-e-avaliação-spec-013).

**No GitHub:** _Actions → Evals do Buddy → Run workflow_, que compara com a rodada
anterior. Como criar a chave, quanto custa e como ler:
[pelo botão no GitHub](../../packages/agent/README.md#pelo-botão-no-github).

## O que não testar

| Não teste                            | Por quê                                |
| ------------------------------------ | -------------------------------------- |
| Que uma função foi chamada           | testa implementação, não comportamento |
| Getter, setter, construtor trivial   | não tem o que dar errado               |
| Biblioteca de terceiro               | não é seu código                       |
| Detalhe de tela que muda toda semana | custo de manutenção maior que o valor  |
| Que o TypeScript funciona            | o compilador já testou                 |

## Dados de teste

| Regra                                                      | Motivo                                                    |
| ---------------------------------------------------------- | --------------------------------------------------------- |
| Fábricas com padrão sensato, sobrescrevendo só o relevante | o teste mostra o que importa                              |
| Nunca copiar dado de produção                              | LGPD ([RNF-034](../produto/requisitos-nao-funcionais.md)) |
| CPF/CNPJ de teste válidos, mas reconhecivelmente falsos    | evita confusão com dado real                              |
| Data e hora **injetadas**, nunca `new Date()` no teste     | teste de vencimento não pode depender do dia em que roda  |

```ts
const sale = saleFactory({ items: [{ productId, quantity: 2 }] }) // resto é padrão
```

## Rodando

```bash
pnpm test                              # tudo (afetados, via turbo)
pnpm --filter @na-regua/money test     # um pacote
pnpm --filter @na-regua/money test -- --watch
```

Testes de integração exigem a infra local no ar (`pnpm infra:up`).

## Piso de cobertura

O mínimo da [RNF-068](../produto/requisitos-nao-funcionais.md) vive no
`vitest.config.ts` de cada pacote, não num passo separado da CI — quem roda
`pnpm test` na máquina vê a mesma reprovação que veria no PR. Portão que só
existe no servidor é portão descoberto tarde.

| Pacote      | Piso | De onde vem      |
| ----------- | ---: | ---------------- |
| `money`     |  90% | RNF-068          |
| `domain`    |  90% | RNF-068          |
| `core`      |  70% | RNF-068          |
| `contracts` |  80% | README do pacote |
| `env`       |  80% | README do pacote |

Ficam fora da medição os barris (`src/index.ts`) e os arquivos só de tipo:
não têm lógica, contariam 0% sem que exista o que testar e puxariam o número
para baixo sem significado.

## Na CI

| Verificação                                      | Bloqueia PR              |
| ------------------------------------------------ | ------------------------ |
| Testes de unidade e integração                   | ✅                       |
| Cobertura abaixo do mínimo em `domain` e `money` | ✅                       |
| Checagem de tipos                                | ✅                       |
| Fronteiras (`pnpm boundaries`)                   | ✅                       |
| Formatação                                       | ✅                       |
| Testes contra sandbox de provedor                | ❌ agendado, fora do PR  |
| E2E                                              | ✅ só no caminho crítico |
| Campanha de QA                                   | ❌ só a mando            |

Detalhes em [`ci-cd.md`](ci-cd.md).

## Estado atual

| Módulo      | Testes                                                          | Cobertura |
| ----------- | --------------------------------------------------------------- | --------: |
| `money`     | ✅ 40, incluindo propriedade sobre 2.412 combinações de divisão |      100% |
| `domain`    | ✅ 31                                                           |    98,61% |
| `contracts` | ✅ 79, quase todos de rejeição                                  |    99,22% |
| `env`       | ✅ 23                                                           |      100% |
| `core`      | ✅ 16 — só `AppError`; os casos de uso ainda não existem        |      100% |
| `api`       | ✅ 21 — borda HTTP: erro, contexto e validação                  |         — |
| `ui`        | ✅ 24 — contraste WCAG dos tokens                               |         — |
| `web`       | ✅ 35 — deriva entre `globals.css` e os tokens                  |         — |
| Demais      | 🔴 nenhum — os módulos ainda são placeholder                    |         — |

## Documentos relacionados

- [Requisitos não funcionais](../produto/requisitos-nao-funcionais.md) — o que precisa ser verificado
- [Princípios](../arquitetura/principios.md) — por que `domain` puro é testável
- [CI/CD](ci-cd.md) — onde cada teste roda
