# Issue tracker: task ledger

O backlog é `docs/processo/task-ledger.md`. Não crie GitHub Issues.

| O quê             | Onde                               | Referência |
| ----------------- | ---------------------------------- | ---------- |
| Pedido ou erro    | `docs/processo/triagem/TRI-xxx.md` | `TRI-xxx`  |
| Tarefa            | linha em `task-ledger.md`          | `NR-xxx`   |
| Spec              | `specs/NNN-slug/spec.md`           | `NNN`      |
| Detalhe da tarefa | `specs/NNN-slug/tickets/NR-xxx.md` | `NR-xxx`   |

`#123` é sempre um PR. **PRs as a request surface: no.**

## Publicar uma tarefa

1. Use o próximo `NR-xxx` livre, conferindo também branches e PRs abertos. ID nunca é reaproveitado.
2. Acrescente a linha na tabela da sprint corrente, com todas as colunas.
   - `Est`: dias inteiros, no máximo 2. Acima disso, quebre a tarefa.
   - `Dep`: os `NR-xxx` que bloqueiam esta.
   - `US/RF`: obrigatório.
   - `Status`: ⬜ se dá para começar; 🚧 só com a `DEC-xxx` em `Bloq`, ou se uma dependência está 🚧.
3. Se houver spec, escreva o que construir e os critérios de aceite em `tickets/NR-xxx.md`.
4. Atualize Painel, Carga por trilha e, se for o caso, Bloqueios por decisão.
5. Rode `pnpm ledger:csv`, `pnpm format` e `pnpm ledger:check`.

## Publicar uma spec

Crie `specs/NNN-slug/spec.md` com o próximo número livre. A spec não recebe label; as tarefas dela é que entram no ledger.

## Buscar, assumir e concluir

- **Buscar**: a linha do `NR-xxx`, o arquivo em `tickets/` e a spec, se existirem.
- **Pronta para pegar**: ⬜ com todas as `Dep` em ✅.
- **Assumir**: 🟨 e branch `<tipo>/NR-xxx-<slug>`.
- **Concluir**: ✅ no mesmo PR que entrega, com `Refs: NR-xxx` no commit.
- **Comentar**: no PR; antes dele, em `tickets/NR-xxx.md` ou no arquivo `TRI-xxx`.

## Wayfinding operations

- **Map**: `.scratch/<esforco>/map.md`.
- **Child ticket**: `.scratch/<esforco>/issues/NN-<slug>.md`, com `Type:`, `Status:` e `Blocked by:`.
- **Frontier**: arquivos abertos, sem bloqueio e não assumidos; o menor número primeiro.
- **Claim / Resolve**: `Status: claimed` antes de começar; depois `## Answer`, `Status: resolved` e um link no mapa.
- O que virar trabalho de verdade entra no ledger como `NR-xxx`.
