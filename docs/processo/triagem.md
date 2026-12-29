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

| #   | Registro | O que atrapalha |
| --- | -------- | --------------- |
