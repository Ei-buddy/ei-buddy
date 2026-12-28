---
adr: 0018
titulo: Sentry para erros e PostHog para uso, na União Europeia
status: aceita
data: 2026-12-22
decisores:
  - Produto
  - Trilha 2 — Plataforma & Integrações
substitui: null
substituida_por: null
---

# ADR-0018 — Sentry para erros e PostHog para uso, na União Europeia

|                       |                                                                           |
| --------------------- | ------------------------------------------------------------------------- |
| **Status**            | Aceita                                                                    |
| **Data**              | 2026-12-22                                                                |
| **Decisores**         | Produto · Trilha 2                                                        |
| **Decisão de origem** | [spec 014](../../../specs/014-observabilidade-analytics/spec.md) (NR-401) |

## Contexto

Hoje um erro em produção só existe no log do container, dentro da VPS, com teto
de 30 MB por serviço. O time descobre pela lojista. Também não sabemos quais telas
são usadas nem onde alguém desiste.

Precisamos de um lugar que receba os erros, agrupe os iguais e avise, e de outro
que conte o uso. As forças em conflito:

- **Dado pessoal.** Um erro carrega CPF, telefone e valor na mensagem, no stack e
  na linha que o Postgres recusou ([RNF-034](../../produto/requisitos-nao-funcionais.md)).
  Mandar para fora é tratamento de dado por um operador, e a política de
  privacidade precisa dizer isso.
- **Uma VPS só** ([ADR-0015](0015-vps-docker-compose.md)), que já parou deploy por
  falta de disco (NR-227).
- **Custo.** Teto de cerca de US$ 30 por mês para as duas ferramentas.

## Opções consideradas

### Opção A — Sentry e PostHog contratados, na região da União Europeia

| Prós                                                                                                | Contras                                                         |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Continua de pé quando a VPS cai, que é quando mais importa                                          | Dado sai do país: exige política e uma lista fechada do que sai |
| Nada a instalar, atualizar ou guardar                                                               | Custo mensal e dois fornecedores a mais                         |
| A ANPD reconhece a União Europeia como destino adequado (Resolução nº 32/2026, conforme a spec 014) | A região se escolhe ao criar a conta e não muda depois          |

### Opção B — As mesmas ferramentas hospedadas na nossa VPS

| Prós                     | Contras                                                                      |
| ------------------------ | ---------------------------------------------------------------------------- |
| O dado não sai do Brasil | Disputam disco e memória com o banco da lojista, e disco já faltou           |
| Sem mensalidade          | **Caem junto com o que vigiam**: na queda da VPS não haveria erro nem alerta |
|                          | Mais serviços para atualizar e fazer backup                                  |

Uma segunda VPS resolveria a queda conjunta, e trocaria a mensalidade por outra
mais o trabalho de operar.

### Opção C — A mesma escolha, na região dos Estados Unidos

| Prós                       | Contras                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------ |
| É a região padrão dos dois | A transferência dependeria de outro mecanismo da LGPD (art. 33), com contrato e revisão jurídica |

### Opção D — Só o log, enviado para fora da VPS

| Prós                | Contras                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------- |
| Uma mudança pequena | Não agrupa erros iguais nem mostra uso. O log inteiro teria mais dado pessoal que o erro |

## Decisão

**Escolhemos a opção A.** Sentry para erros, plano Team; PostHog para uso, plano
grátis até 1 milhão de eventos por mês, com localização por IP desligada. Os dois
na região da União Europeia.

O que pesou foi não hospedar na VPS: ela não tem disco sobrando, e uma vigia que
cai junto com o que vigia não serve.

Abdicamos de manter esse dado no Brasil. Em troca, quatro limites:

1. **Só sai o que está na lista do que pode sair.** O evento é remontado campo a
   campo em [`packages/observability`](../../../packages/observability/README.md).
   A mensagem do erro nunca sai: vai o código e o nome da restrição no lugar dela.
2. **A chave precisa ser da União Europeia.** Outra região deixa o envio desligado,
   e o deploy recusa a chave.
3. **Em produção, o envio de erros só liga com a política que cita o Sentry**
   (NR-402). A trava é código, e não combinado: `OPERADORES_DECLARADOS`.
4. **Nenhuma das duas pode afetar a lojista.** Sem chave ou com o fornecedor fora
   do ar, a resposta é a mesma e o log continua.

Esta ADR registra o PostHog junto porque as duas escolhas foram feitas juntas, pelos
mesmos motivos. A NR-412 o ligou com mais duas decisões:

5. **O SDK fica só no servidor.** O site e o app mandam o evento para a api, que põe a loja e a
   pessoa da sessão e repassa. O worker envia o que só ele sabe: o desfecho da nota (NR-413). Nenhum programa do PostHog chega ao navegador ou ao app.
6. **No PostHog, a pessoa é a loja.** O `distinct_id` é o id da empresa, e quem usou vai como
   propriedade, os dois só como uuid. O funil é por loja, e apagar uma loja (NR-416) é apagar
   um `distinct_id`, sem levar os eventos de quem trabalha em outra.

A NR-416 acrescentou uma:

7. **A chave que apaga é outra, opcional, e só a api a tem.** O PostHog só apaga com uma chave
   que também lê o projeto. Ela fica fora do arquivo de ambiente que os outros serviços leem, com
   o menor escopo e um projeto só. Um comando rodado à mão tiraria a chave do servidor, mas
   também o login de Super Admin, que é o que dá nome a quem apagou.

## Consequências

### Positivas

- O erro chega com rota ou fila, versão, `requestId`, loja e usuário, e a lojista
  não precisa ligar para o time saber
- O aviso não depende da máquina que caiu

### Negativas

- A mensagem do erro não aparece no Sentry. Quem investiga às vezes precisa do
  `requestId` para achar o resto no log do servidor
- Cerca de US$ 26 a 29 por mês com o Sentry (preço consultado em 22/12/2026)
- Mais dois fornecedores na política de privacidade e no contrato com eles
- A imagem da api e a do worker crescem com o SDK

### Neutras

- `core` e `domain` não conhecem nenhum dos dois: quem relata o erro é o app

## Impacto na documentação

Atualizados **no mesmo PR** desta ADR:

- [x] `docs/arquitetura/principios.md` e `modulos.md`
- [x] README de `packages/observability`, `apps/api` e `apps/worker`
- [x] Configuração da CI: duas regras no `.dependency-cruiser.cjs`
- [x] `docs/engenharia/ambientes.md`
- [ ] Política de privacidade — NR-402, que é o que liga o envio em produção

## Quando revisitar

- A conta das duas ferramentas passar de US$ 30 por mês
- A ANPD mudar o reconhecimento da União Europeia
- Um dos dois encerrar a região, ou mudar o que o plano oferece
- Aparecer dado pessoal em um evento: a lista falhou, e o envio para até ela mudar
