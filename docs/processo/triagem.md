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

| #   | Registro                      | O que atrapalha                                                     |
| --- | ----------------------------- | ------------------------------------------------------------------- |
| 1   | [TRI-014](triagem/TRI-014.md) | sessão vencida não leva ao login nem avisa                          |
| 2   | [TRI-101](triagem/TRI-101.md) | o texto do Buddy pode dizer um total diferente do que ele grava     |
| 3   | [TRI-037](triagem/TRI-037.md) | cliente que pediu para não receber ainda pode ser cobrado           |
| 4   | [TRI-042](triagem/TRI-042.md) | nota já cancelada continua na tela como válida                      |
| 5   | [TRI-043](triagem/TRI-043.md) | a venda não diz que a nota está em contingência                     |
| 6   | [TRI-044](triagem/TRI-044.md) | recusa da NFS-e não diz onde preencher o código                     |
| 7   | [TRI-041](triagem/TRI-041.md) | falta o XML da nota cancelada                                       |
| 8   | [TRI-005](triagem/TRI-005.md) | mensagem com mais de 3 minutos de atraso some sem registro          |
| 9   | [TRI-001](triagem/TRI-001.md) | contato do WhatsApp sem telefone não fala com o Buddy               |
| 10  | [TRI-003](triagem/TRI-003.md) | mensagens seguidas podem ser lidas fora de ordem                    |
| 11  | [TRI-013](triagem/TRI-013.md) | cadastro repetido depois de queda manda procurar o administrador    |
| 12  | [TRI-102](triagem/TRI-102.md) | gravar a empresa dá erro na tela quando o serviço de CEP demora     |
| 13  | [TRI-012](triagem/TRI-012.md) | no celular, o teclado passa pelo menu fechado                       |
| 14  | [TRI-091](triagem/TRI-091.md) | com uma janela aberta, o teclado vai para a página de trás          |
| 15  | [TRI-072](triagem/TRI-072.md) | busca de fornecedores não mostra o foco                             |
| 16  | [TRI-010](triagem/TRI-010.md) | texto da busca do topo com pouco contraste                          |
| 17  | [TRI-100](triagem/TRI-100.md) | no celular, a mensagem passageira cobre o botão de confirmar        |
| 18  | [TRI-070](triagem/TRI-070.md) | no app, o aceite da política nova fica escondido                    |
| 19  | [TRI-027](triagem/TRI-027.md) | rotina diária perde o dia se o worker reiniciar na hora             |
| 20  | [TRI-004](triagem/TRI-004.md) | falha de entrega avisada depois pela Meta é ignorada                |
| 21  | [TRI-002](triagem/TRI-002.md) | dois erros da Meta são traduzidos errado                            |
| 22  | [TRI-007](triagem/TRI-007.md) | turno recusado pela OpenAI fica sem custo conhecido                 |
| 23  | [TRI-054](triagem/TRI-054.md) | toque em botão do WhatsApp não é lido; hoje o Buddy não manda botão |
| 24  | [TRI-055](triagem/TRI-055.md) | só teste: a janela do Fake não reabre depois de 24 horas            |
| 25  | [TRI-015](triagem/TRI-015.md) | S4: o aviso de "já tem cadastro" pisca                              |
| 26  | [TRI-092](triagem/TRI-092.md) | S4: a mensagem do canto cobre o "Entendi" dos cookies               |
| 27  | [TRI-099](triagem/TRI-099.md) | S4: no celular, o rótulo "Pagamento" passa por cima do passo 4      |
| 28  | [TRI-071](triagem/TRI-071.md) | S4: sem escolher a loja, não dá para ver o aceite pendente          |
| 29  | [TRI-011](triagem/TRI-011.md) | S4: mês antigo em Métricas conta lojas de hoje                      |
| 30  | [TRI-028](triagem/TRI-028.md) | melhoria: Métricas não mostra o ID da loja                          |
