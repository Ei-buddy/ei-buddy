# Domain docs

Contexto único. Onde uma skill disser `GLOSSARY.md` ou `docs/adr/`, use:

| A skill diz   | Aqui é                      |
| ------------- | --------------------------- |
| `GLOSSARY.md` | `docs/produto/glossario.md` |
| `docs/adr/`   | `docs/decisoes/adr/`        |

Não crie `GLOSSARY.md`, `GLOSSARY-MAP.md` nem `docs/adr/`.

- **Antes de explorar**: leia o glossário, as ADRs da área e `docs/arquitetura/principios.md`.
- **Glossário**: um termo de negócio, um identificador em inglês. Termo novo entra na tabela no mesmo PR, no formato que ela já usa.
- **ADR**: copie `0000-template.md`. ADR aceita não se reescreve; uma nova a substitui.
- **Decisão em aberto**: vira `DEC-xxx` em `docs/decisoes/README.md`.
- **Conflito com uma ADR**: aponte de forma explícita, nunca contorne em silêncio.
