# Triage labels

| Label             | Significado                          | No ledger         |
| ----------------- | ------------------------------------ | ----------------- |
| `needs-triage`    | falta avaliar                        | —                 |
| `needs-info`      | aguarda resposta de quem pediu       | —                 |
| `ready-for-agent` | especificado, um agente pode pegar   | ganha `NR-xxx` ⬜ |
| `ready-for-human` | especificado, precisa de uma pessoa  | ganha `NR-xxx` ⬜ |
| `wontfix`         | não será feito, com o motivo escrito | —                 |

Categorias: `bug` e `enhancement`.

O label fica na linha `Estado:` do arquivo `docs/processo/triagem/TRI-xxx.md` ([formato](../processo/triagem.md)). Nunca o escreva no ledger: o `ledger:check` só aceita ⬜ 🟨 🚧 ✅.

Tarefa criada direto por `to-tickets` já está pronta e não precisa de entrada na triagem.
