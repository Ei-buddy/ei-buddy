# Feature Specification: Observabilidade e analytics

**Feature Branch**: `014-observabilidade-analytics`

**Created**: 2026-12-22

**Status**: Approved

**Input**: User description: "Precisamos trabalhar em observabilidade, analytics e QA. O foco é tornar o sistema mais fácil de manter, fácil de metrificar e com a melhor UX possível." QA e evals ficam na [spec 015](../015-qa-evals/spec.md), que anda em paralelo.

## Clarifications

### Session 2026-12-22

- Q: Qual a ordem? → A: Primeiro saber que quebrou e por quê; depois medir o produto.
- Q: Para quantas lojas? → A: Hoje só o time interno usa, com contas de teste. Nos 3 meses depois da abertura, poucas lojas reais. Vale mais ver onde cada uma travou do que estatística.
- Q: O que pode sair do nosso ambiente? → A: Dado técnico e IDs internos de empresa e usuário. Nunca nome, CPF, telefone, valor, texto de conversa ou gravação de tela.
- Q: Quais ferramentas e qual custo? → A: Sentry para erros, lentidão e tracing; PostHog para cliques. Os dois na região da União Europeia. Teto de cerca de US$ 30 por mês.
- Q: Como coletar cliques? → A: O site e o app enviam à nossa API, que repassa ao PostHog. Sem script nem cookie de terceiro, com uma lista fechada de ações.
- Q: Onde ver os números? → A: Métricas de negócio em uma tela nova da Plataforma; erros no Sentry.
- Q: Para onde vão os alertas? → A: Discord, só para o que exige ação imediata, mais um resumo toda segunda-feira.
- Q: A coleta espera a revisão jurídica? → A: Não. A mudança na política de privacidade faz parte desta spec; o jurídico é avisado e, se pedir, o texto muda depois.
- Q: Avisamos a mudança da política dentro do sistema antes de coletar? → A: Agora não, porque só o time interno usa. Na abertura ao público, sim. A frase da política que promete o aviso fica.

## Problem Statement

Quando algo quebra no EiBuddy, o time só descobre se a lojista reclamar ou se alguém ler o log do servidor. A lojista, por sua vez, fica diante de uma tela que não diz o que fazer. E ninguém sabe responder se as lojas estão usando o sistema, onde elas param no começo, nem quanto o Buddy custa por loja: as metas existem no papel, sem lugar onde vê-las.

## Solution

Todo erro inesperado chega ao time com contexto suficiente para agir, e o que é urgente avisa no Discord na hora. A lojista vê uma tela de erro que explica, permite tentar de novo e abre um chamado com o código certo. Uma tela na Plataforma mostra as métricas do produto e em que etapa cada loja está. O custo do Buddy fica gravado por loja. E os cliques das cinco jornadas mostram onde as pessoas se perdem, sem levar dado pessoal para fora.

## User Stories

1. Como pessoa do time, quero receber todo erro inesperado agrupado, para não ler log à procura dele.
2. Como pessoa do time, quero ver a versão em que o erro começou, para saber qual mudança o causou.
3. Como pessoa do time, quero ir do código do erro ao log da requisição, para reconstruir o que aconteceu.
4. Como pessoa do time, quero saber qual loja foi afetada por um ID interno, para ajudar sem expor o nome dela a terceiros.
5. Como pessoa do time, quero que erro de validação não vire incidente, para não me acostumar a ignorar alertas.
6. Como pessoa do time, quero ver o erro do site e do app no código original, para corrigir sem adivinhar.
7. Como responsável pela operação, quero ser avisado na hora quando venda, nota ou cobrança falhar, para agir antes de a lojista perder dinheiro.
8. Como responsável pela operação, quero ser avisado de fora quando a VPS cair, para o alerta não cair junto.
9. Como responsável pela operação, quero um alerta por problema, e não cem, para continuar lendo o canal.
10. Como pessoa do time, quero um resumo toda segunda-feira, para planejar a semana com o que aconteceu na anterior.
11. Como pessoa do time, quero que o resumo saia mesmo sem novidade, para perceber quando ele quebrar.
12. Como pessoa do time, quero ver o tempo de resposta por rota, para saber o que está lento antes da reclamação.
13. Como pessoa do time, quero ver quanto tempo cada provedor externo tomou, para saber se a lentidão é nossa.
14. Como lojista, quero ler em português o que fazer quando a tela quebra, para continuar atendendo.
15. Como lojista, quero tentar de novo com um toque, para não recomeçar do zero.
16. Como lojista, quero avisar o suporte sem explicar nada técnico, para resolver rápido.
17. Como lojista que usa leitor de tela, quero ouvir a mensagem de erro e alcançar os botões pelo teclado, para não ficar presa.
18. Como atendente do suporte, quero receber o código do erro no chamado, para não pedir print.
19. Como responsável pelo produto, quero ver M1 a M7 em um lugar só, para saber se o produto está funcionando.
20. Como responsável pelo produto, quero ver em que etapa cada loja parou e há quantos dias, para ligar para ela no mesmo dia.
21. Como responsável pelo produto, quero ler a definição ao lado do número, para não discutir o que ele significa.
22. Como responsável pelo produto, quero ver "ainda sem dados" em vez de 0%, para não tirar conclusão errada.
23. Como responsável pelo produto, quero separar as lojas de teste das reais, para o time interno não distorcer os números.
24. Como responsável pelo negócio, quero ver o custo de IA por loja e por mês, para saber se a mensalidade paga a conta.
25. Como responsável pelo negócio, quero que o custo sobreviva a um reinício, para confiar no total do mês.
26. Como responsável pelo produto, quero ver até onde cada venda abandonada chegou, para saber qual passo melhorar.
27. Como pessoa do time, quero que evento fora da lista seja recusado, para ninguém coletar dado novo sem revisão.
28. Como lojista, quero ler na política o que é coletado e para quem vai, para decidir se concordo.
29. Como lojista, quero poder pedir para não ser medida, para usar o sistema do meu jeito.
30. Como lojista que encerrou a conta, quero que meus dados de uso sejam apagados, para não deixar rastro.
31. Como lojista de quando o sistema abrir ao público, quero ser avisada antes de a política mudar, para não ser surpreendida.
32. Como desenvolvedor, quero subir o ambiente sem nenhuma dessas chaves, para trabalhar no primeiro dia.

## Situação atual

| Já existe                                                          | Falta                                                                   |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Log JSON com `requestId`, sem dado pessoal (RNF-034, RNF-058)      | Erro agrupado, com versão e contexto, sem alguém precisar ler o log     |
| `/health` com worker, filas e taxa de erro                         | Latência por rota (RNF-001, RNF-002) e tracing (RNF-060)                |
| Vigia externo a cada 20 minutos, com e-mail do GitHub              | Alerta no canal que o time lê                                           |
| M1 a M7 definidas em [`visao.md`](../../docs/produto/visao.md)     | Qualquer lugar onde vê-las                                              |
| Contador de IA em memória, que conta etapas e zera a cada reinício | Tokens e custo por empresa (RNF-072, M7)                                |
| Mensagens de erro da API em português                              | Tela de erro no site e no app: não há error boundary em nenhum dos dois |

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Saber que quebrou, onde e para quem (Priority: P1)

Uma venda falha às 10h. O time recebe um aviso no Discord com o link do erro. No Sentry, vê a rota, a versão, a empresa e o usuário (só IDs) e o `requestId` que leva ao log.

**Why this priority**: hoje o time só descobre um erro quando a lojista reclama ou alguém lê o log.

**Independent Test**: provocar um erro na api, no worker, no site e no app, com um destino falso no lugar do Sentry, e conferir o que foi enviado.

**Acceptance Scenarios**:

1. **Given** um erro inesperado na api, **When** ele ocorre, **Then** o Sentry recebe o erro com rota, versão, `requestId`, `companyId` e `userId`, e nenhum dado pessoal.
2. **Given** um job que esgotou as tentativas, **When** ele vai para o descarte, **Then** o erro chega ao Sentry com a fila, a tentativa e a referência do job.
3. **Given** um erro esperado, como validação ou permissão negada, **When** ele ocorre, **Then** ele não vira erro no Sentry.
4. **Given** uma falha do banco que cita o e-mail de uma pessoa, **When** ela é enviada, **Then** o e-mail não sai do nosso ambiente.
5. **Given** o Sentry fora do ar ou sem chave configurada, **When** ocorre um erro, **Then** a requisição responde como hoje e o log continua sendo gravado.

---

### User Story 2 - Ser avisado só do que importa (Priority: P1)

O time recebe no Discord o que exige ação imediata, e toda segunda-feira um resumo do resto.

**Why this priority**: alerta demais é ignorado, e aí é como não ter alerta.

**Independent Test**: simular cada condição com um Discord falso e contar as mensagens.

**Acceptance Scenarios**:

1. **Given** uma falha inesperada ao registrar venda, emitir nota ou cobrar, **When** ela acontece uma única vez, **Then** sai um alerta imediato.
2. **Given** o mesmo erro se repetindo 100 vezes em uma hora, **When** os alertas são avaliados, **Then** sai um alerta, e não 100.
3. **Given** o worker parado ou a api fora do ar, **When** o vigia externo percebe, **Then** o alerta sai no Discord sem depender da nossa VPS.
4. **Given** uma semana sem incidente, **When** chega a segunda-feira, **Then** ele sai mesmo assim. O silêncio significa que o próprio resumo quebrou.

---

### User Story 3 - Não ficar presa em uma tela quebrada (Priority: P1)

Uma tela quebra enquanto a lojista atende. Ela lê, em português, que algo deu errado, tenta de novo com um toque ou abre um chamado que já leva o código do erro.

**Why this priority**: hoje o erro de tela não tem tratamento próprio, e a lojista não sabe o que fazer nem o que contar ao suporte.

**Independent Test**: forçar o erro de uma tela no site e no app e percorrer os dois botões.

**Acceptance Scenarios**:

1. **Given** uma tela que quebra, **When** a falha acontece, **Then** aparecem uma mensagem em português, "Tentar de novo" e "Avisar o suporte", e o menu continua funcionando no site.
2. **Given** a tela de erro, **When** ela toca em "Avisar o suporte", **Then** o chamado é aberto com a tela e o código do erro, sem ela digitar nada técnico.
3. **Given** o código no chamado, **When** o time o busca no Sentry, **Then** encontra aquele erro.
4. **Given** a api também fora do ar, **When** ela tenta abrir o chamado, **Then** a tela diz que o aviso não foi enviado e mostra o código para informar depois.

---

### User Story 4 - Ver se cada loja está dando certo (Priority: P2)

Quem cuida do produto abre "Métricas" na Plataforma e vê M1 a M7 e, para cada loja, em que etapa ela está entre o cadastro e a primeira venda.

**Why this priority**: com poucas lojas, ver que uma parou no cadastro de produtos permite ligar para ela no mesmo dia.

**Independent Test**: com lojas sintéticas em etapas diferentes, conferir cada número contra a conta feita à mão.

**Acceptance Scenarios**:

1. **Given** uma loja com cadastro completo e sem produto há 3 dias, **When** a tela abre, **Then** ela aparece parada em "primeiro produto", há 3 dias.
2. **Given** uma métrica sem dado suficiente, **When** a tela abre, **Then** ela mostra "ainda sem dados", e nunca 0%.
3. **Given** qualquer percentual, **When** ele aparece, **Then** a contagem vem junto, como "2 de 3 lojas".
4. **Given** um usuário que não é Super Admin, **When** tenta abrir a tela ou a rota, **Then** o acesso é negado.

---

### User Story 5 - Saber quanto o Buddy custa por loja (Priority: P2)

O time vê, por loja e por mês, mensagens, tokens, custo e tempo de resposta do Buddy.

**Why this priority**: o RNF-072 limita o custo a 15% da mensalidade, e hoje não há como saber se ele é cumprido.

**Independent Test**: enviar mensagens com o modelo dublê, que devolve um consumo conhecido, reiniciar a api e conferir os totais.

**Acceptance Scenarios**:

1. **Given** uma mensagem respondida em 3 etapas, **When** o turno termina, **Then** fica gravado um registro com a soma das 3 etapas e o modelo usado.
2. **Given** um reinício da api, **When** o mês é consultado, **Then** o total continua lá.
3. **Given** um modelo sem preço cadastrado, **When** ele é usado, **Then** os tokens são gravados e o custo aparece como "sem preço", e nunca como zero.
4. **Given** uma falha ao gravar o consumo, **When** ela ocorre, **Then** a lojista recebe a resposta normalmente.

---

### User Story 6 - Entender onde a lojista se perde (Priority: P3)

O time vê no PostHog o caminho nas cinco jornadas: telas visitadas, ações iniciadas, concluídas e abandonadas.

**Why this priority**: explica o porquê do que a História 4 mostra, mas só vale depois dela.

**Independent Test**: percorrer uma jornada no site e no app com um PostHog falso e conferir os eventos.

**Acceptance Scenarios**:

1. **Given** uma venda iniciada e abandonada, **When** o time olha a jornada, **Then** vê até que ação aquela loja chegou.
2. **Given** um evento fora da lista ou com campo extra, **When** ele chega à api, **Then** é recusado e nada é repassado.
3. **Given** o PostHog fora do ar, **When** a lojista usa o sistema, **Then** ela não percebe nada.
4. **Given** uma empresa que pediu para não ser medida, **When** ela usa o sistema, **Then** nenhum evento dela é repassado.

---

### User Story 7 - Saber o que é coletado (Priority: P3)

A lojista lê na política de privacidade o que medimos, para quê, por quanto tempo e quem recebe.

**Why this priority**: libera a História 6.

**Independent Test**: comparar o texto da política com a lista de eventos e de destinos do código.

**Acceptance Scenarios**:

1. **Given** a política ainda não atualizada em produção, **When** a lojista usa o sistema, **Then** nenhum clique dela é repassado.
2. **Given** a política atual, que diz não usar cookie de análise, **When** a coleta liga, **Then** a frase continua verdadeira.
3. **Given** o sistema aberto ao público, **When** a política muda, **Then** a lojista vê um aviso com o link antes de a mudança valer.

### Edge Cases

- Erro antes do login: enviado sem empresa nem usuário.
- Aparelho sem internet: o app descarta eventos de clique e nunca atrasa a sincronização de vendas por causa deles.
- Loja que nunca vendeu: aparece no funil e fica fora do tempo médio de M3.
- Sessão de Super Admin dentro de uma loja: não conta como uso da loja.
- Lojas de teste do time: marcadas como teste. A tela "Métricas" mostra as reais por padrão e tem um filtro para ver as de teste, que hoje são todas.
- Virada do dia e do mês: sempre no fuso da loja, com as funções que já existem.
- Cota do Sentry ou do PostHog esgotada: o sistema segue; o resumo de segunda-feira avisa.

## Requirements _(mandatory)_

### Functional Requirements

**Erros e desempenho** (RNF-001 a RNF-003, RNF-006, RNF-054, RNF-060, RNF-064)

- **FR-001**: api, worker, site e app MUST enviar erros inesperados ao Sentry, com ambiente e versão ligada ao commit.
- **FR-002**: Todo erro da api MUST levar o `requestId` que aparece na resposta e no log.
- **FR-003**: O envio MUST partir de uma lista do que pode sair. Corpo de requisição, parâmetros de busca digitados, cabeçalhos, cookies, IP e valores de linha do banco MUST NOT sair.
- **FR-004**: Mapas de código MUST ser enviados ao Sentry no build e MUST NOT ficar públicos no site.
- **FR-005**: O tracing MUST cobrir requisição, caso de uso e provedor externo, usando rota modelo (`/clientes/:id`), nunca a URL real.
- **FR-006**: O time MUST conseguir ver o p95 por rota, o tempo de registrar venda e o tempo de resposta do Buddy.
- **FR-007**: Falha, lentidão ou falta de chave do Sentry, do PostHog ou do Discord MUST NOT mudar a resposta nem derrubar um processo. Sem chave, tudo sobe com o destino falso (RNF-070).

**Alertas** (RNF-009, RNF-061)

- **FR-008**: MUST gerar alerta imediato no Discord: sistema fora do ar, worker parado, fila com atraso maior que 5 minutos, falha inesperada em venda, nota ou cobrança, taxa de erro acima de 2% e erro novo em produção.
- **FR-009**: Falha inesperada em venda, nota ou cobrança MUST alertar já na primeira ocorrência, porque com poucas lojas os 2% nunca seriam atingidos.
- **FR-010**: O mesmo erro MUST NOT gerar mais de um alerta por hora.
- **FR-011**: O alerta de sistema fora do ar MUST partir do vigia externo, e não da VPS.
- **FR-012**: O resumo semanal MUST sair toda segunda-feira às 8h de Brasília, sobre a semana anterior (segunda a domingo), com erros novos, jobs descartados, p95 fora da meta, custo de IA e lojas paradas no funil.
- **FR-013**: Mensagem no Discord MUST NOT conter nome de loja, de pessoa ou valor de venda; usa ID interno e link.

**Tela de erro** (RNF-054, RNF-056)

- **FR-014**: Site e app MUST ter tela de erro própria, em português, com "Tentar de novo", "Avisar o suporte" e o código do erro.
- **FR-015**: O chamado aberto por ela MUST levar código, tela e versão, e MUST NOT levar o conteúdo que estava na tela.
- **FR-016**: A tela de erro MUST funcionar no leitor de tela e só com o teclado.

**Custo de IA** (RNF-006, RNF-072, RNF-073)

- **FR-017**: Cada turno do Buddy MUST gravar empresa, canal, modelo, etapas, tokens de entrada, de entrada em cache e de saída, custo, duração e desfecho. O texto da conversa MUST NOT ser gravado aqui.
- **FR-018**: O custo MUST ser um inteiro em milionésimos de dólar: um turno custa menos de um centavo, e centavos arredondariam para zero.
- **FR-019**: O preço MUST ser o vigente no momento do turno; mudar a tabela MUST NOT alterar o passado.
- **FR-020**: O teto por empresa que já existe MUST passar a usar o valor gravado e continuar desligado por padrão.

**Métricas do produto** (M1 a M7)

- **FR-021**: A Plataforma MUST ter a tela "Métricas", só para Super Admin, com M1 a M7 e o funil por loja.
- **FR-022**: As métricas MUST ser calculadas em `core`, a partir dos dados do nosso banco, e MUST NOT depender do PostHog.
- **FR-023**: A leitura entre lojas MUST passar pelo acesso de plataforma já auditado (RF-131) e devolver só contagens, datas e o nome da loja.
- **FR-024**: As definições MUST ser as da tabela abaixo e aparecer na tela junto do número.

| #   | Definição                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------- |
| M1  | Lojas com ao menos uma venda entre o 24º e o 30º dia, sobre as lojas com 30 dias ou mais                      |
| M2  | Vendas registradas pelo WhatsApp, sobre todas as vendas do período                                            |
| M3  | Mediana do tempo entre a criação da conta e a primeira venda                                                  |
| M4  | Vendas por loja ativa por semana                                                                              |
| M5  | Turnos do Buddy que terminaram em resposta ou gravação, sem correção da dona nem falha, sobre todos os turnos |
| M6  | Assinaturas canceladas ou bloqueadas no mês, sobre as ativas no início dele                                   |
| M7  | Custo de IA da loja no mês, em reais por uma cotação configurada, sobre a mensalidade dela                    |

- **FR-025**: O funil MUST ter as etapas conta criada, dados da empresa completos, primeiro produto, primeira venda e venda na segunda semana, com a data de cada uma e os dias parados.

**Cliques** (M3, M4)

- **FR-026**: Site e app MUST enviar eventos à nossa api, que valida contra um schema em `contracts` e repassa ao PostHog. A identidade MUST vir da sessão, nunca do corpo.
- **FR-027**: O site MUST NOT carregar script do PostHog nem gravar cookie ou armazenamento local para medir. Os testes de `cookies.test.ts` que proíbem isso MUST continuar valendo.
- **FR-028**: Cada evento MUST ter só nome, tela (rota modelo), plataforma, versão, hora e IDs internos. MUST NOT haver campo de texto livre.
- **FR-029**: A lista inicial MUST ser a abaixo, mais "tela vista". Evento novo entra por PR, no mesmo schema.

| Jornada        | Eventos                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------ |
| Primeira venda | cadastro iniciado, cadastro concluído, empresa completada, produto criado, tutorial pulado |
| PDV            | venda iniciada, item adicionado, pagamento escolhido, venda concluída, venda abandonada    |
| Cobrar cliente | cobrança iniciada, cobrança enviada, cobrança recusada                                     |
| Emitir nota    | nota pedida, nota autorizada, nota recusada, nota corrigida                                |
| Buddy          | conversa aberta, proposta aceita, proposta recusada                                        |
| Todas          | tela de erro vista, chamado aberto pela tela de erro                                       |

- **FR-030**: Evento que o servidor já sabe, como venda concluída ou nota autorizada, MUST sair do servidor, para contar também o que vem do WhatsApp.
- **FR-031**: Antes do login, só "cadastro iniciado" é aceito, sem identificador e com limite por IP.
- **FR-032**: MUST existir um interruptor geral e um por empresa. O pedido para não ser medido chega pelo Suporte.

**Privacidade** (RNF-031, RNF-034, RNF-036, DEC-016)

- **FR-033**: A política de privacidade MUST declarar, no site e onde o app a mostra: os dados de uso e de erro coletados, a finalidade, a base legal (legítimo interesse, art. 7º, IX), Sentry e PostHog como operadores, o tratamento fora do Brasil, os prazos e como pedir para não ser medido.
- **FR-034**: O aviso de mudança da política dentro do sistema MUST existir antes da abertura ao público, e a frase da política que o promete MUST ser mantida. Enquanto só o time interno usa o sistema, a coleta pode ligar sem ele.
- **FR-035**: A coleta de cliques MUST ficar desligada em produção até a política com a FR-033 estar no ar. O envio de erros exige que ela já cite o Sentry.
- **FR-036**: Erros MUST ser guardados por até 90 dias e cliques por até 12 meses. Se o plano contratado guardar por menos tempo, vale o dele.
- **FR-037**: MUST existir uma operação que apague do PostHog os eventos de uma empresa, usada quando a conta for encerrada, com registro na auditoria.
- **FR-038**: A DEC-016 MUST registrar que o texto foi publicado antes da revisão jurídica, com a data e o que falta validar.

### Key Entities _(include if feature involves data)_

- **Turno de IA**: uma resposta do Buddy, com empresa, canal, modelo, etapas, tokens, custo, duração e desfecho. Tem `company_id` e RLS.
- **Preço de modelo**: valores de entrada, cache e saída por modelo, com início de vigência.
- **Evento de uso**: ação da lista fechada. Só passa pela api; não fica no nosso banco.
- **Etapa da loja**: calculada a partir dos cadastros e das vendas; não é gravada.
- **Alerta**: condição, gravidade, link e última vez que saiu.

## Implementation Decisions

- **Portas em `core`, adapters fora.** Aviso ao time e envio de eventos são portas com adapter falso e real, montados em `composition.ts`. O Sentry é iniciado por cada app, porque precisa subir antes do resto; `core` e `domain` não o conhecem.
- **ADR nova** para Sentry e PostHog no primeiro PR, com o motivo de não hospedar na VPS: falta de disco e queda junto com o que ela vigia.
- **Sentry Team** (US$ 26 a 29 por mês): pela tabela de preços, o plano grátis é de um usuário e não manda alerta por integração. Confirmar o Discord no período de teste, antes de assinar. Se não servir, um webhook próprio repassa o alerta.
- **PostHog grátis** (até 1 milhão de eventos por mês), com localização por IP desligada.
- **Região da União Europeia nos dois**: a ANPD a reconhece como destino adequado (Resolução nº 32/2026). Confirmar no cadastro que o plano do Sentry a oferece; a região se escolhe ao criar a conta.
- **Entrega em quatro fatias**, cada uma útil sozinha: (A) erros, alertas e tela de erro, com a parte da política que os cita; (B) p95 e tracing; (C) custo de IA e tela de métricas; (D) política completa e cliques.
- **Um vocabulário só**: os nomes de evento entram no [glossário](../../docs/produto/glossario.md), em inglês no código.

## Testing Decisions

- Teste bom aqui confere **o que saiu do sistema**, e não que uma função foi chamada.
- **Costura principal**: a api por HTTP, com destinos falsos de erro, evento e aviso, no mesmo estilo dos testes de rota atuais.
- **Dado pessoal**: um teste envia CPF, telefone, e-mail, nome e valor por todos os caminhos e varre o que chegou a cada destino. Ele bloqueia o merge.
- **Métricas**: casos de uso contra Postgres real, com lojas sintéticas e relógio injetado. Inclui teste de que só a Plataforma lê entre lojas.
- **Tela de erro**: um fluxo no navegador para o site. No app, teste de componente, conforme a spec 015.
- **Política**: um teste compara os operadores e eventos declarados com os do código, como `cookies.test.ts` faz com os cookies.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: Falha em venda, nota ou cobrança chega ao Discord em até 2 minutos.
- **SC-002**: A partir do código informado pela lojista, o time acha o erro em até 1 minuto.
- **SC-003**: Zero dado pessoal no Sentry, no PostHog e no Discord, no teste automático e em uma revisão manual depois de 30 dias.
- **SC-004**: Até 5 alertas imediatos por semana em operação normal. Acima disso, a regra é revista.
- **SC-005**: M1 a M7 e o funil batem com a conta manual em 100% dos casos de teste.
- **SC-006**: O custo de IA do mês fica a até 5% da fatura da OpenAI.
- **SC-007**: A instrumentação soma no máximo 20 ms ao p95 da api.
- **SC-008**: Depois de 30 dias de medição, o time confirma ou ajusta as metas dos RNF-001 a RNF-006.
- **SC-009**: Custo mensal das ferramentas de até US$ 30.

## Fora de escopo

- Gravação de tela, teste A/B e captura automática de cliques.
- Painel de infraestrutura (CPU, memória, disco) e agregação de logs fora da VPS.
- Preencher as outras lacunas da política, como razão social, encarregado e demais operadores: seguem na DEC-016.
- Mudar as metas M1 a M7 (QST-007).

## Assumptions

- As definições de M1, M4, M5 e M6 são propostas desta spec; `visao.md` só dá o nome e o alvo. Produto confirma na revisão.
- O pedido para não ser medido, pelo Suporte, foi incluído porque a base legal é o legítimo interesse. O jurídico pode pedir um controle na tela.
- Preços consultados em 2026-12-22 e sujeitos a mudança.
- As contas do Sentry, do PostHog e o webhook do Discord são criados por uma pessoa do time.
