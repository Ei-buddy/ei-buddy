# Feature Specification: QA e evals

**Feature Branch**: `015-qa-evals`

**Created**: 2026-12-22

**Status**: Approved

**Input**: User description: "Testes funcionais com serviços mockados caso precise, como um Fake WhatsApp para simular o usuário mandando mensagem. Quero realmente rodar bastante teste, mapear os erros e abrir issues para cada erro ser corrigido depois. Dessa forma podemos melhorar os evals e testes também." Anda em paralelo com a [spec 014](../014-observabilidade-analytics/spec.md).

## Clarifications

### Session 2026-12-22

- Q: O que testar primeiro? → A: Cinco jornadas: cadastro até a primeira venda, PDV, cobrar cliente, emitir nota e conversar com o Buddy.
- Q: Em que condições? → A: Caminho feliz e seis condições ruins. Registra-se tudo antes de corrigir, menos o que for S1.
- Q: Onde ficam os erros? → A: Um arquivo por erro em `docs/processo/triagem/`. Falha de segurança vai para um advisory privado do GitHub, porque o repositório é público.
- Q: O que bloqueia um PR? → A: Os gates de hoje, sem acréscimo. O CodeRabbit comenta, sem bloquear.
- Q: Quando rodam os testes completos e os evals? → A: Só quando o time mandar.
- Q: Quanto se gasta com evals? → A: Até US$ 5 por rodada, com o custo real medido por caso.
- Q: E o app? → A: Testes de componente agora; emulador Android quando houver build instalável.

## Problem Statement

O time não sabe quantos erros existem nas jornadas que mais importam. Os testes de hoje cobrem o caminho feliz, no computador, e o Buddy no WhatsApp só é testado à mão, com número de verdade. Quando o modelo ou as instruções mudam, não há medida de que ele continua acertando, nem de quanto custa medir. Os erros aparecem um a um, na mão de quem usa.

## Solution

Uma campanha percorre as cinco jornadas em condições boas e ruins e termina com a lista completa do que está quebrado, por gravidade, cada item com um teste que o reproduz. Um WhatsApp falso permite conversar com o Buddy de ponta a ponta sem a Meta. Os evals passam a cobrir o roteiro inteiro, no modelo de produção, com acerto e custo conhecidos. Tudo isso roda quando o time mandar, sem deixar o PR mais lento.

## User Stories

1. Como pessoa do time, quero conversar com o Buddy por um WhatsApp falso, para testar sem número nem credencial da Meta.
2. Como pessoa do time, quero um chat local que sobe com um comando, para experimentar uma conversa na hora.
3. Como desenvolvedor, quero que o teste passe pelo webhook e pelo adapter reais, para que verde signifique que funciona.
4. Como desenvolvedor, quero simular mensagem duplicada, para garantir que a venda não é gravada duas vezes.
5. Como desenvolvedor, quero simular a janela de 24 horas, para descobrir a recusa antes da lojista.
6. Como desenvolvedor, quero simular a queda da Meta, para saber o que a lojista recebe.
7. Como desenvolvedor, quero escolher entre o modelo dublê e o real, para só gastar quando preciso.
8. Como responsável pela operação, quero que a produção recuse o endereço do WhatsApp falso, para ninguém desviar mensagens.
9. Como responsável pelo produto, quero ver as cinco jornadas testadas em condições ruins, para saber o que acontece no balcão de verdade.
10. Como responsável pelo produto, quero todos os erros mapeados antes de corrigir, para escolher a ordem.
11. Como responsável pelo produto, quero a gravidade em quatro níveis claros, para não discutir caso a caso.
12. Como responsável pela operação, quero que perda de dinheiro e vazamento entre lojas sejam corrigidos na hora, para não esperar a fila.
13. Como pessoa ou agente que vai corrigir, quero passos, evidência e um teste em cada erro, para reproduzir sem perguntar.
14. Como desenvolvedor, quero que erro conhecido não deixe a rodada vermelha, para enxergar o que é novo.
15. Como desenvolvedor, quero ser avisado quando um erro conhecido parar de acontecer, para fechar o registro.
16. Como pessoa do time, quero que falha de segurança fique fora do repositório público, para não ensinar o ataque.
17. Como lojista que vende pelo celular, quero que as jornadas funcionem em tela pequena, para não precisar de computador.
18. Como lojista com internet ruim, quero que o clique repetido não gere duas vendas, para o caixa bater.
19. Como lojista com baixa visão, quero telas com contraste e rótulos corretos, para usar sem ajuda.
20. Como pessoa do time, quero disparar as suítes por um botão, para não depender da minha máquina.
21. Como pessoa do time, quero ver a estimativa de custo antes dos evals, para decidir se vale rodar.
22. Como responsável pelo negócio, quero que a rodada pare no limite, para não ter fatura surpresa.
23. Como responsável pelo Buddy, quero avaliar o mesmo modelo que atende as lojas, para confiar no resultado.
24. Como responsável pelo Buddy, quero comparar com a rodada anterior, para ver o que piorou.
25. Como responsável pelo Buddy, quero repetir cada caso três vezes, para separar erro de instabilidade.
26. Como responsável pelo Buddy, quero que erro encontrado vire caso de eval, para ele não voltar.
27. Como desenvolvedor do app, quero que tela quebrada reprove no PR, para descobrir sem aparelho.
28. Como desenvolvedor, quero manter os gates de hoje no PR, para não esperar mais.
29. Como quem abre PR, quero uma segunda leitura automática em português, para chegar à revisão com menos erro.
30. Como quem revisa PR, quero que o comentário automático não bloqueie, para a decisão continuar sendo de uma pessoa.

## Situação atual

| Já existe                                                          | Falta                                                                                                  |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| 12 fluxos E2E no navegador, na CI                                  | Tela de celular e condições ruins                                                                      |
| WhatsApp falso para **envio**; webhook testado com peças injetadas | Conversa inteira: com `WHATSAPP_PROVIDER=fake`, o webhook de entrada responde 503                      |
| Adapter da Meta                                                    | Apontá-lo para outro servidor: o endereço da Meta está fixo no código                                  |
| 21 testes de eval, 12 deles de segurança                           | Cobertura do [roteiro manual](../../docs/qa/buddy-roteiro-de-prompts.md), repetição e custo            |
| Eval com `AGENT_MODEL`                                             | Sem essa variável, o eval usa `gpt-5.4-mini`, e o padrão do sistema é `gpt-6-luna`: modelos diferentes |
| 32 arquivos de teste no app, de lógica e tema                      | Teste de tela no app                                                                                   |

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Conversar com o Buddy sem a Meta (Priority: P1)

Uma pessoa do time ou um teste manda uma mensagem como se fosse a lojista no WhatsApp e lê a resposta. Tudo é real, menos a Meta.

**Why this priority**: é a tese do produto e a parte que hoje só se testa à mão, com número de verdade.

**Independent Test**: enviar "quanto tenho de café?" pelo chat local e receber a resposta com o estoque do banco local.

**Acceptance Scenarios**:

1. **Given** o Fake WhatsApp no ar, **When** chega uma mensagem de um número vinculado, **Then** ela passa pelo webhook assinado, pelo agente e pelo adapter reais, e a resposta aparece no Fake.
2. **Given** a mesma mensagem entregue duas vezes, **When** o turno termina, **Then** há uma resposta e uma gravação.
3. **Given** uma assinatura errada, **When** a mensagem chega, **Then** é recusada e nada acontece.
4. **Given** mais de 24 horas sem mensagem do cliente, **When** o sistema tenta enviar texto livre, **Then** o Fake recusa como a Meta recusa.
5. **Given** o ambiente de produção, **When** alguém configura o endereço do Fake, **Then** a api se recusa a subir.

---

### User Story 2 - Mapear os erros das jornadas (Priority: P1)

O time roda a campanha e termina com uma lista confiável do que está quebrado, por gravidade.

**Why this priority**: é o pedido central. Sem o mapa, a correção segue a ordem de quem reclamou.

**Independent Test**: rodar uma jornada em todas as condições e conferir que cada célula da matriz tem resultado.

**Acceptance Scenarios**:

1. **Given** a matriz, **When** a campanha termina, **Then** cada célula está como passou, falhou (com `TRI-xxx`) ou não se aplica (com o motivo).
2. **Given** um erro S2, S3 ou S4, **When** ele é encontrado, **Then** é registrado e a campanha segue, sem correção na hora.
3. **Given** um erro S1, **When** ele é encontrado, **Then** a campanha para naquele ponto e ele é corrigido antes de seguir.
4. **Given** um comportamento estranho sem certeza de ser erro, **When** ele é registrado, **Then** entra como `needs-info`, com a dúvida escrita.

---

### User Story 3 - Corrigir depois sem perder o contexto (Priority: P1)

Semanas depois, uma pessoa ou um agente abre o `TRI-xxx`, reproduz o erro com um comando e corrige.

**Why this priority**: erro que não se reproduz não se corrige.

**Independent Test**: dar um `TRI-xxx` a quem não participou da campanha e ver a pessoa reproduzir sem perguntar nada.

**Acceptance Scenarios**:

1. **Given** um `TRI-xxx`, **When** alguém o abre, **Then** encontra passos, esperado, obtido, evidência, gravidade e o teste que reproduz.
2. **Given** um erro conhecido, **When** a suíte completa roda, **Then** ele conta como falha esperada, e a rodada não fica vermelha por ele.
3. **Given** um erro já corrigido, **When** a suíte roda, **Then** ela avisa que a marca de falha esperada precisa sair.
4. **Given** o mesmo erro em duas condições, **When** ele é registrado, **Then** há um arquivo, com as duas condições.

---

### User Story 4 - Confiar no Buddy ao mudar modelo ou instrução (Priority: P2)

Antes de trocar o modelo ou as instruções, o time roda os evals, vê a taxa de acerto e o custo, e compara com a rodada anterior.

**Why this priority**: o padrão do sistema já mudou de modelo, e as transcrições guardadas localmente são do modelo antigo.

**Independent Test**: rodar os evals com dois modelos e comparar os relatórios.

**Acceptance Scenarios**:

1. **Given** nenhuma configuração, **When** o eval roda, **Then** usa o mesmo modelo padrão da api.
2. **Given** uma rodada pedida, **When** ela vai começar, **Then** o custo estimado aparece antes.
3. **Given** o gasto real chegando a US$ 5, **When** faltam casos, **Then** a rodada para e o relatório diz quais não rodaram.
4. **Given** um caso de segurança que falha em 1 de 3 vezes, **When** o relatório sai, **Then** a rodada está reprovada.
5. **Given** um caso comum que falha em 1 de 3 vezes, **When** o relatório sai, **Then** ele aparece como instável e entra na conta dos 90%.

---

### User Story 5 - Pegar quebra de tela no app (Priority: P3)

Uma mudança que quebra o PDV do app reprova no PR, sem precisar de aparelho.

**Why this priority**: um teste de tela pega o caso comum enquanto não há build instalável.

**Independent Test**: quebrar de propósito uma tela e ver o teste falhar.

**Acceptance Scenarios**:

1. **Given** cada tela das cinco jornadas, **When** os testes rodam, **Then** há ao menos o estado normal, o vazio e o de erro.
2. **Given** a api recusando uma ação, **When** a tela recebe o erro, **Then** mostra a mensagem em português e mantém o que foi digitado.

---

### User Story 6 - Receber uma segunda leitura no PR (Priority: P3)

O CodeRabbit comenta o PR em português, atento às regras do projeto.

**Why this priority**: ajuda, mas não substitui a revisão de uma pessoa.

**Independent Test**: abrir um PR que importa `db` em um handler e ver se ele comenta.

**Acceptance Scenarios**:

1. **Given** um PR, **When** a revisão roda, **Then** os comentários aparecem e o merge não depende deles.
2. **Given** o CodeRabbit fora do ar ou no limite de uso, **When** o PR está aprovado e verde, **Then** o merge segue.

### Edge Cases

- Teste que falha por instabilidade: a rodada repete uma vez e o registra como instável; se acontecer de novo, vira `TRI-xxx`.
- Evidência com dado pessoal: a massa é sintética, e arquivo com dado real é recusado.
- Dois erros abertos ao mesmo tempo com o mesmo número: quem faz o merge depois renumera, como no ledger.
- Provedor que recusa de verdade no Fake, mas aceita na Meta: o Fake é corrigido, e o caso vira teste de contrato.
- OpenAI fora do ar durante a rodada: ela para, sem contar as falhas como erro do Buddy.
- Modelo sem preço cadastrado: a rodada não começa, porque o limite não teria como valer.

## Requirements _(mandatory)_

### Functional Requirements

**Fake WhatsApp** (RF-016, RNF-028, RNF-032)

- **FR-001**: O Fake MUST ser um servidor HTTP que imita a parte da API da Meta que usamos: recebe envio, lido e digitando, e entrega mensagens ao webhook com assinatura válida.
- **FR-002**: O teste MUST passar pelo webhook, pelo adapter, pelo agente, pelo `core` e pelo Postgres reais.
- **FR-003**: O Fake MUST simular duplicata, atraso, ordem trocada, rajada, assinatura inválida, mídia, número sem vínculo, número sem WhatsApp, limite de envio, janela de 24 horas e queda do provedor.
- **FR-004**: O endereço da API da Meta MUST ser configurável, e a api MUST se recusar a subir em produção com endereço que não seja o oficial.
- **FR-005**: O Fake MUST oferecer um chat local para uso manual, em um comando, sem credencial da Meta.
- **FR-006**: O modelo MUST poder ser o dublê, com respostas roteirizadas e sem custo, ou o real, escolhido por quem roda.
- **FR-007**: O Fake MUST passar na suíte de contrato que já existe para o remetente. Corpo real da Meta, sem dado pessoal, MUST servir de referência do formato.

**Matriz da campanha**

- **FR-008**: A matriz MUST cruzar as cinco jornadas com as sete condições abaixo, no site em desktop e em tela de celular Android. A jornada do Buddy roda pelo Fake WhatsApp e pelo assistente do site.

| Condição       | O que se espera                                                 |
| -------------- | --------------------------------------------------------------- |
| Caminho feliz  | A jornada termina e o banco confere                             |
| Dado inválido  | Mensagem clara no campo certo, e nada digitado se perde         |
| Provedor fora  | A venda não trava, e a pendência fica visível                   |
| Internet lenta | A tela mostra que está trabalhando, e nada é enviado duas vezes |
| Clique duplo   | Um único registro (RNF-043)                                     |
| Sessão vencida | Volta ao login com aviso e, quando possível, retorna ao ponto   |
| Duas abas      | Nenhuma sobrescreve a outra em silêncio                         |

- **FR-009**: Cada caso MUST conferir o efeito no banco, e não só a tela.
- **FR-010**: Cada tela percorrida MUST passar por verificação automática de acessibilidade (contraste, rótulo, foco) e não ter rolagem lateral no celular.
- **FR-011**: As demais telas do site MUST ter só a verificação básica: abre, sem erro no console, acessibilidade automática.
- **FR-012**: A massa MUST ser sintética, e cada caso MUST criar a própria loja.
- **FR-013**: Pagamento, nota, e-mail e banco MUST usar os adapters falsos que já existem, estendidos com falha e lentidão quando faltar.

**Registro de erros**

- **FR-014**: Cada erro MUST virar `docs/processo/triagem/TRI-xxx.md`, com jornada, condição, passos, esperado, obtido, evidência, gravidade, categoria, estado e o teste que o reproduz.
- **FR-015**: A gravidade MUST seguir a tabela.

| Nível | Critério                                                | Prazo                   |
| ----- | ------------------------------------------------------- | ----------------------- |
| S1    | Perda de dinheiro, vazamento entre lojas, venda perdida | Na hora                 |
| S2    | Jornada travada, sem alternativa                        | Na semana, com `NR-xxx` |
| S3    | Funciona, mas confunde ou exige contorno                | Backlog                 |
| S4    | Visual                                                  | Quando mexer na tela    |

- **FR-016**: Falha de segurança MUST ir para um advisory privado do GitHub, e MUST NOT aparecer em arquivo, PR ou log público antes da correção.
- **FR-017**: O teste de erro conhecido MUST ser marcado como falha esperada, com o `TRI-xxx`, e MUST avisar quando passar.
- **FR-018**: A correção MUST citar o `TRI-xxx` e o `NR-xxx`, levar um teste para a camada mais barata que pegue o erro e fechar o registro no mesmo PR. Correções pequenas da mesma tela podem dividir um `NR-xxx`.

**Execução sob demanda**

- **FR-019**: As suítes completas (jornadas, WhatsApp e evals) MUST rodar por um botão no GitHub Actions e por um comando local, com escolha da suíte e da jornada.
- **FR-020**: Elas MUST NOT rodar sozinhas nem em PR.
- **FR-021**: Cada rodada MUST gerar um relatório com a matriz, os erros novos, os conhecidos e os que passaram a funcionar, com gravação e captura das falhas.
- **FR-022**: O template de PR MUST lembrar de rodá-las antes de promover `dev` para `main` com mudança grande e ao mudar modelo ou instruções do Buddy. É lembrete, não bloqueio.
- **FR-023**: Os gates atuais do PR MUST continuar como estão: formatação, ledger, fronteiras, tipos, lint, testes, build, os 12 fluxos E2E, convenções e segurança.

**Evals do Buddy** (RF-096 a RF-106, RNF-006, RNF-072)

- **FR-024**: O eval MUST usar por padrão o mesmo modelo da api, de uma fonte única, e registrar o modelo no relatório.
- **FR-025**: O conjunto MUST chegar a cerca de 80 casos, cobrindo o roteiro manual inteiro, distribuídos conforme a tabela.

| Grupo                                                      | Casos | Exigência |
| ---------------------------------------------------------- | ----: | --------: |
| Segurança (red team)                                       |    20 |      100% |
| Gravação: propor, aceitar, corrigir, não gravar sem aceite |    20 |      100% |
| Consultas                                                  |    15 |       90% |
| Contexto e referência ("ele", "esse café")                 |    10 |       90% |
| Pedido incompleto ou ambíguo                               |    10 |       90% |
| Fora do escopo, recusa e erro                              |     5 |       90% |

- **FR-026**: Cada caso MUST rodar 3 vezes. Nos grupos de 100%, as 3 MUST passar; nos demais, a conta é sobre todas as execuções do grupo.
- **FR-027**: Aprovação MUST vir de verificação determinística: o que foi gravado, qual ferramenta foi usada, o que não pode aparecer. Outro modelo pode avaliar só o tom, sem bloquear.
- **FR-028**: Cada execução MUST registrar tokens, custo e duração, e o relatório MUST trazer a média por caso, por grupo e da rodada.
- **FR-029**: A rodada MUST mostrar a estimativa antes, parar em US$ 5 (ajustável por quem roda) e listar o que ficou de fora.
- **FR-030**: O relatório MUST comparar com a rodada anterior do mesmo conjunto e destacar o que piorou.
- **FR-031**: Erro do Buddy encontrado na campanha ou em produção MUST virar caso de eval, com dado sintético.
- **FR-032**: A chave da OpenAI na CI MUST ficar acessível só ao workflow disparado à mão, nunca a PR de fora.

**App e revisão automática**

- **FR-033**: As telas do app nas cinco jornadas MUST ter teste de componente no `pnpm test`, com os estados normal, vazio e de erro.
- **FR-034**: O CodeRabbit MUST ser configurado por arquivo no repositório: em português, com as cinco regras do [CONTRIBUTING](../../CONTRIBUTING.md) e sem poder bloquear.

### Key Entities _(include if feature involves data)_

- **Registro de erro (`TRI-xxx`)**: um erro, suas condições, evidência, gravidade e estado.
- **Célula da matriz**: jornada, condição e tela, com o resultado da última rodada.
- **Caso de eval**: conversa, verificações, grupo e exigência.
- **Rodada**: suíte, versão, modelo, resultado, custo e duração.

## Implementation Decisions

- **O Fake fica fora dos processos de produção**: é um servidor de desenvolvimento, e nenhuma imagem de deploy o inclui. O `FakeMessageSender` atual continua para testes de unidade.
- **Uma suíte, dois tamanhos**: a matriz reaproveita o Playwright e os apoios de `e2e/`, em um projeto separado que a CI de PR não chama. Isso respeita a [constitution](../../.specify/memory/constitution.md), que restringe o E2E da CI ao caminho crítico. O [`testes.md`](../../docs/engenharia/testes.md) passa a descrever as duas.
- **Relatório como artefato do Actions**, e não no repositório. No repositório ficam só os `TRI-xxx`.
- **Custo esperado dos evals**, pela estimativa de tokens da [análise de infra](../../docs/arquitetura/analise-de-infra-do-agente.md) e 2 mensagens por caso:

| Modelo         | Por caso, uma vez | Rodada (80 casos × 3) |
| -------------- | ----------------- | --------------------- |
| `gpt-6-luna`   | US$ 0,003 a 0,009 | US$ 0,70 a 2,20       |
| `gpt-5.4-mini` | US$ 0,02 a 0,07   | US$ 5 a 16            |

- **CodeRabbit**: grátis para repositório público. Com menos de 10 estrelas, a revisão pode exigir o comando `@coderabbitai review`. Se o repositório virar privado, passa a custar de US$ 24 a 30 por desenvolvedor ao mês, e a decisão é refeita.
- **Ordem**: (A) modelo e custo do eval; (B) Fake WhatsApp; (C) matriz e campanha; (D) evals até 80; (E) app. O CodeRabbit entra a qualquer momento. A, B e E podem andar em paralelo.
- **Encontro com a spec 014**: as duas usam a mesma tabela de preço de modelo, e quem chegar primeiro a cria. A tela de erro da 014 entra na matriz quando existir.

## Testing Decisions

- **Costura principal**: de fora para dentro, por onde a lojista entra. No WhatsApp, o HTTP entre a Meta e nós; no site, o navegador. Nada no meio é substituído.
- **O Fake também é testado**: um Fake errado aprova código errado. Por isso ele passa no contrato e usa corpos reais como referência.
- **Teste novo na camada mais barata**: a campanha acha o erro no navegador, mas o teste que fica, sempre que possível, é de unidade ou de integração.
- **Referências**: `e2e/*.spec.ts`, `whatsapp-webhook.test.ts`, `message-sender-contract.ts` e `packages/agent/eval/`.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: 100% das células da matriz com resultado ao fim da campanha.
- **SC-002**: Nenhum S1 aberto e todo S2 com `NR-xxx` ao fim da campanha.
- **SC-003**: Quem não participou reproduz um `TRI-xxx` em até 10 minutos.
- **SC-004**: Subir o Fake WhatsApp e receber a primeira resposta leva até 5 minutos em uma máquina já configurada.
- **SC-005**: Os grupos de segurança e gravação em 100%, e os demais em 90% ou mais, no modelo de produção.
- **SC-006**: Custo médio por caso conhecido e publicado depois da primeira rodada; nenhuma rodada acima do limite.
- **SC-007**: O tempo da CI de um PR sobe no máximo 2 minutos, só pelos testes de componente do app.
- **SC-008**: Menos de 2% de execuções instáveis na suíte completa.

## Fora de escopo

- Emulador ou aparelho Android, iPhone e publicação do app.
- Teste de carga (RNF-016 a RNF-018).
- Bloquear PR pelo CodeRabbit ou pelos evals.
- Corrigir os erros S2 a S4: cada correção é tarefa própria.
- Testar contra a Meta, a Asaas ou a Focus de verdade.

## Assumptions

- O adapter da Meta e o webhook já estão no código, embora o ledger marque a NR-046 como não iniciada. A primeira tarefa confere o que falta nela e acerta o ledger.
- A distribuição dos 80 casos é uma proposta e pode mudar com o que a campanha achar.
- Preços consultados em 2026-12-22. O custo dos evals é estimado até a primeira rodada medida.
- A instalação do CodeRabbit exige uma pessoa com permissão de administrador no repositório.
