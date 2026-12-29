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

| #   | Registro                      | O que atrapalha                                                |
| --- | ----------------------------- | -------------------------------------------------------------- |
| 1   | [TRI-014](triagem/TRI-014.md) | sessão vencida não leva ao login nem avisa                     |
| 2   | [TRI-012](triagem/TRI-012.md) | no celular, o teclado passa pelo menu fechado                  |
| 3   | [TRI-091](triagem/TRI-091.md) | com uma janela aberta, o teclado vai para a página de trás     |
| 4   | [TRI-072](triagem/TRI-072.md) | busca de fornecedores não mostra o foco                        |
| 5   | [TRI-010](triagem/TRI-010.md) | texto da busca do topo com pouco contraste                     |
| 6   | [TRI-100](triagem/TRI-100.md) | no celular, a mensagem passageira cobre o botão de confirmar   |
| 7   | [TRI-070](triagem/TRI-070.md) | no app, o aceite da política nova fica escondido               |
| 8   | [TRI-092](triagem/TRI-092.md) | S4: a mensagem do canto cobre o "Entendi" dos cookies          |
| 9   | [TRI-099](triagem/TRI-099.md) | S4: no celular, o rótulo "Pagamento" passa por cima do passo 4 |
| 10  | [TRI-071](triagem/TRI-071.md) | S4: sem escolher a loja, não dá para ver o aceite pendente     |
