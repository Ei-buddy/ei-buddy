# Triagem

Pedidos e erros que ainda não são tarefa. Quando ficam prontos, ganham um `NR-xxx` no [ledger](task-ledger.md). Labels: [triage-labels.md](../agents/triage-labels.md).

Cada um é um arquivo `docs/processo/triagem/TRI-xxx.md`, com o próximo número livre. Um arquivo por registro evita conflito entre branches.

O repositório é público: não registre dado de cliente nem segredo. **Falha de segurança não entra aqui**: abra um advisory privado no GitHub.

## Formato

```markdown
# TRI-001 — Título

- Categoria: bug | enhancement
- Estado: needs-triage
- Gravidade: S1 | S2 | S3 | S4 (só em bug)
- Ledger: —

## O que acontece

Passos, esperado, obtido, evidência e o teste que reproduz.

## Comentários

Em ordem de data.
```

## Gravidade

| Nível | Critério                                                | Prazo                   |
| ----- | ------------------------------------------------------- | ----------------------- |
| S1    | perda de dinheiro, vazamento entre lojas, venda perdida | na hora                 |
| S2    | jornada travada, sem alternativa                        | na semana, com `NR-xxx` |
| S3    | funciona, mas confunde ou exige contorno                | backlog                 |
| S4    | visual                                                  | quando mexer na tela    |

## Backlog S3 e S4

Revisado em 2026-12-23 (NR-435). O que mais atrapalha a loja vem primeiro. Quem corrige tira a linha.

| #   | Registro                      | O que atrapalha                                                                                                      |
| --- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 1   | [TRI-033](triagem/TRI-033.md) | venda dividida em dois dinheiros com troco não fecha                                                                 |
| 2   | [TRI-022](triagem/TRI-022.md) | sem internet ou sem sessão, o leitor diz que o produto não existe                                                    |
| 3   | [TRI-014](triagem/TRI-014.md) | sessão vencida não leva ao login nem avisa                                                                           |
| 4   | [TRI-018](triagem/TRI-018.md) | aviso de falta de estoque aparece como "[object Object]"                                                             |
| 5   | [TRI-025](triagem/TRI-025.md) | apagar a quantidade tira o produto do carrinho                                                                       |
| 6   | [TRI-029](triagem/TRI-029.md) | no app, a busca do PDV mostra a lista antiga quando a rede cai                                                       |
| 7   | [TRI-090](triagem/TRI-090.md) | dois caixas com os mesmos produtos: uma venda dá erro e precisa de novo toque                                        |
| 8   | [TRI-101](triagem/TRI-101.md) | o texto do Buddy pode dizer um total diferente do que ele grava                                                      |
| 9   | [TRI-037](triagem/TRI-037.md) | cliente que pediu para não receber ainda pode ser cobrado                                                            |
| 10  | [TRI-042](triagem/TRI-042.md) | nota já cancelada continua na tela como válida                                                                       |
| 11  | [TRI-043](triagem/TRI-043.md) | a venda não diz que a nota está em contingência                                                                      |
| 12  | [TRI-044](triagem/TRI-044.md) | recusa da NFS-e não diz onde preencher o código                                                                      |
| 13  | [TRI-041](triagem/TRI-041.md) | falta o XML da nota cancelada                                                                                        |
| 14  | [TRI-006](triagem/TRI-006.md) | resposta do Buddy se perde se a api reinicia na queda da Meta ([NR-442](../../specs/015-qa-evals/tickets/NR-442.md)) |
| 15  | [TRI-005](triagem/TRI-005.md) | mensagem com mais de 3 minutos de atraso some sem registro                                                           |
| 16  | [TRI-001](triagem/TRI-001.md) | contato do WhatsApp sem telefone não fala com o Buddy                                                                |
| 17  | [TRI-003](triagem/TRI-003.md) | mensagens seguidas podem ser lidas fora de ordem                                                                     |
| 18  | [TRI-019](triagem/TRI-019.md) | um centavo a menos libera o botão, e o servidor recusa                                                               |
| 19  | [TRI-013](triagem/TRI-013.md) | cadastro repetido depois de queda manda procurar o administrador                                                     |
| 20  | [TRI-102](triagem/TRI-102.md) | gravar a empresa dá erro na tela quando o serviço de CEP demora                                                      |
| 21  | [TRI-012](triagem/TRI-012.md) | no celular, o teclado passa pelo menu fechado                                                                        |
| 22  | [TRI-091](triagem/TRI-091.md) | com uma janela aberta, o teclado vai para a página de trás                                                           |
| 23  | [TRI-072](triagem/TRI-072.md) | busca de fornecedores não mostra o foco                                                                              |
| 24  | [TRI-010](triagem/TRI-010.md) | texto da busca do topo com pouco contraste                                                                           |
| 25  | [TRI-100](triagem/TRI-100.md) | no celular, a mensagem passageira cobre o botão de confirmar                                                         |
| 26  | [TRI-070](triagem/TRI-070.md) | no app, o aceite da política nova fica escondido                                                                     |
| 27  | [TRI-027](triagem/TRI-027.md) | rotina diária perde o dia se o worker reiniciar na hora                                                              |
| 28  | [TRI-004](triagem/TRI-004.md) | falha de entrega avisada depois pela Meta é ignorada                                                                 |
| 29  | [TRI-002](triagem/TRI-002.md) | dois erros da Meta são traduzidos errado                                                                             |
| 30  | [TRI-007](triagem/TRI-007.md) | turno recusado pela OpenAI fica sem custo conhecido                                                                  |
| 31  | [TRI-054](triagem/TRI-054.md) | toque em botão do WhatsApp não é lido; hoje o Buddy não manda botão                                                  |
| 32  | [TRI-055](triagem/TRI-055.md) | só teste: a janela do Fake não reabre depois de 24 horas                                                             |
| 33  | [TRI-098](triagem/TRI-098.md) | faturamento por mês soma o desconto inteiro de venda devolvida em parte                                              |
| 34  | [TRI-015](triagem/TRI-015.md) | S4: o aviso de "já tem cadastro" pisca                                                                               |
| 35  | [TRI-092](triagem/TRI-092.md) | S4: a mensagem do canto cobre o "Entendi" dos cookies                                                                |
| 36  | [TRI-099](triagem/TRI-099.md) | S4: no celular, o rótulo "Pagamento" passa por cima do passo 4                                                       |
| 37  | [TRI-071](triagem/TRI-071.md) | S4: sem escolher a loja, não dá para ver o aceite pendente                                                           |
| 38  | [TRI-011](triagem/TRI-011.md) | S4: mês antigo em Métricas conta lojas de hoje                                                                       |
| 39  | [TRI-028](triagem/TRI-028.md) | melhoria: Métricas não mostra o ID da loja                                                                           |
