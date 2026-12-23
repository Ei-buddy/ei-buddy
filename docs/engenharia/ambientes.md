# Ambientes e variáveis

Os ambientes do sistema e a matriz completa de variáveis de ambiente.

---

## Ambientes

| Ambiente       | Para quê                    | Dados                               | Provedores externos |
| -------------- | --------------------------- | ----------------------------------- | ------------------- |
| **local**      | desenvolvimento na máquina  | descartáveis, gerados               | modo `fake`         |
| **staging**    | validação antes de produção | sintéticos, nunca cópia de produção | homologação/sandbox |
| **production** | clientes reais              | reais                               | produção            |

> [!WARNING]
> **Dado de produção nunca é copiado para staging ou local.** Não é excesso de
> zelo: contém CPF, telefone e valor de venda de pessoas reais
> ([RNF-034](../produto/requisitos-nao-funcionais.md), LGPD). Precisa de massa
> realista? gere sintética a partir do schema.

**Staging e production** rodam na VPS
([ADR-0015](../decisoes/adr/0015-vps-docker-compose.md)). O domínio público de produção é
**eibuddy.com.br** ([ADR-0011](../decisoes/adr/0011-eibuddy-nome-e-dominio.md)).
Staging, se existir, é outra máquina — nunca cópia de dado de produção.

## Regras

| Regra                                                                | Requisito                                          |
| -------------------------------------------------------------------- | -------------------------------------------------- |
| Segredo nunca em código, `.env` versionado ou log                    | [RNF-022](../produto/requisitos-nao-funcionais.md) |
| `.env.example` só com nomes e valores falsos                         | —                                                  |
| Desenvolvedor nunca usa credencial de produção                       | [RNF-070](../produto/requisitos-nao-funcionais.md) |
| Variável nova entra **no mesmo PR** em `.env.example` e nesta página | checklist do PR                                    |
| Aplicação **falha ao subir** se faltar variável obrigatória          | falhar cedo, não na primeira requisição            |
| Segredo rotacionado a cada 90 dias, ou imediatamente sob suspeita    | —                                                  |

O último item merece ênfase: **suspeita de vazamento é motivo suficiente para
rotacionar**. Não se investiga primeiro para decidir depois.

---

## Matriz de variáveis

Legenda: **Obr.** obrigatória · **Seg.** é segredo (nunca em log, nunca versionada)

### Aplicação

| Variável    | Obr. | Seg. | local                   | Descrição                                                                                           |
| ----------- | :--: | :--: | ----------------------- | --------------------------------------------------------------------------------------------------- |
| `NODE_ENV`  |  ✅  |      | `development`           | `development` \| `production` \| `test`                                                             |
| `LOG_LEVEL` |      |      | `debug`                 | `debug` \| `info` \| `warn` \| `error`                                                              |
| `TZ`        |      |      | `America/Sao_Paulo`     | fuso de exibição. Armazenamento é sempre UTC                                                        |
| `API_PORT`  |      |      | `3333`                  | porta da api                                                                                        |
| `API_URL`   |  ✅  |      | `http://localhost:3333` | URL base da api, usada por web e mobile                                                             |
| `WEB_URL`   |      |      | `http://localhost:3000` | Onde a web mora; vai nos links dos e-mails (NR-014). Em produção, o deploy grava a pública (NR-253) |
| `WEB_PORT`  |      |      | `3000`                  | porta da web                                                                                        |

### Dados

| Variável                                        | Obr. | Seg. | local                                                 | Descrição                                     |
| ----------------------------------------------- | :--: | :--: | ----------------------------------------------------- | --------------------------------------------- |
| `DATABASE_URL`                                  |  ✅  |  🔒  | `postgresql://naregua:naregua@localhost:5432/naregua` | conexão da aplicação — **sujeita a RLS**      |
| `DATABASE_MIGRATION_URL`                        |  ✅  |  🔒  | `postgresql://naregua_migrator:...`                   | papel com `BYPASSRLS`, **só** para migrations |
| `REDIS_URL`                                     |  ✅  |  🔒  | `redis://localhost:6379`                              | filas e cache                                 |
| `POSTGRES_USER` / `_PASSWORD` / `_DB` / `_PORT` |      |  🔒  | `naregua` / `naregua` / `naregua` / `5432`            | lidos pelo `docker-compose.yml` local         |
| `REDIS_PORT`                                    |      |      | `6379`                                                | idem                                          |

**Dois papéis de banco, de propósito:** a aplicação roda sob RLS e não pode
enxergar dados de outra empresa nem por engano; migrations precisam enxergar
tudo. Um papel só significaria abrir mão do isolamento —
[`dados.md`](../arquitetura/dados.md#multi-tenant).

### Autenticação — [DEC-008](../decisoes/README.md#dec-008)

| Variável        | Obr. | Seg. | local                    | Descrição                                   |
| --------------- | :--: | :--: | ------------------------ | ------------------------------------------- |
| `AUTH_PROVIDER` |  ✅  |      | `fake`                   | `fake` \| provedor escolhido                |
| `JWT_SECRET`    |  ✅  |  🔒  | valor de desenvolvimento | assinatura de token. **Trocar em produção** |

### PSP e assinatura — Asaas · [ADR-0004](../decisoes/adr/0004-asaas.md)

Detalhes em [`integracoes/asaas.md`](../arquitetura/integracoes/asaas.md).
Subconta por lojista: [ADR-0005](../decisoes/adr/0005-subconta-asaas-nao-baas.md).
Split nas vendas: [DEC-018](../decisoes/README.md#dec-018) (aberta — não enviar
`split[]` até fechar).

| Variável                     | Obr. | Seg. | local                              | Descrição                                                                                                                                                                |
| ---------------------------- | :--: | :--: | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PAYMENTS_PROVIDER`          |  ✅  |      | `fake`                             | `fake` \| `asaas`                                                                                                                                                        |
| `BILLING_PROVIDER`           |      |      | `fake`                             | `fake` \| `asaas` — mensalidade na conta-pai                                                                                                                             |
| `ASAAS_BASE_URL`             |      |      | `https://api-sandbox.asaas.com/v3` | sandbox ou produção                                                                                                                                                      |
| `ASAAS_API_KEY`              |      |  🔒  | vazio                              | chave da **conta-pai**                                                                                                                                                   |
| `ASAAS_AMBIENTE`             |      |      | vazio (`NODE_ENV` decide)          | `sandbox` ou `producao`; no deploy vem da variable do Environment do GitHub, padrão `sandbox`                                                                            |
| `BILLING_TRIAL_DAYS`         |      |      | vazio                              | dias de teste grátis (QST-002: 16). Com os três seguintes: os quatro ou nenhum                                                                                           |
| `BILLING_TRIAL_WARNING_DAYS` |      |      | vazio                              | antecedência do aviso de fim do teste e de vencimento (6)                                                                                                                |
| `BILLING_GRACE_DAYS`         |      |      | vazio                              | tolerância depois do vencimento (8)                                                                                                                                      |
| `BILLING_TRIAL_PLAN`         |      |      | vazio                              | plano do teste (`completo`)                                                                                                                                              |
| `BILLING_BLOCK_WARNING_DAYS` |      |      | vazio (0)                          | dias de aviso reforçado depois da tolerância e antes do bloqueio (6): bloqueia na soma                                                                                   |
| `ASAAS_USER_AGENT`           |      |      | vazio                              | identificar a aplicação                                                                                                                                                  |
| `ASAAS_WEBHOOK_AUTH_TOKEN`   |      |  🔒  | vazio                              | `authToken` dos webhooks da conta-pai                                                                                                                                    |
| `ASAAS_WEBHOOK_BASE_URL`     |      |      | vazio                              | api: endereço PÚBLICO (https) de onde o Asaas avisa da mensalidade (NR-266). No deploy de produção é `https://api.eibuddy.com.br`; nos outros, a variable do Environment |
| `ASAAS_WALLET_ID`            |      |      | vazio                              | `walletId` da pai — só se DEC-018 escolher Split                                                                                                                         |

Chave da subconta e `authToken` do webhook por lojista **não** são env global:
vão ao cofre, referenciados pelo satélite de integração da empresa.

### WhatsApp — Meta Cloud API · [ADR-0014](../decisoes/adr/0014-meta-cloud-api.md)

Detalhes em [`integracoes/meta-cloud-api.md`](../arquitetura/integracoes/meta-cloud-api.md).

| Variável                   | Obr. | Seg. | local  | Descrição                                                                                                 |
| -------------------------- | :--: | :--: | ------ | --------------------------------------------------------------------------------------------------------- |
| `WHATSAPP_PROVIDER`        |  ✅  |      | `fake` | `fake` \| `meta`                                                                                          |
| `WHATSAPP_API_TOKEN`       |      |  🔒  | vazio  | Bearer de envio. Obrigatório se `provider=meta`. Não confere o webhook                                    |
| `WHATSAPP_PHONE_NUMBER_ID` |      |      | vazio  | ID Graph do número da plataforma                                                                          |
| `WHATSAPP_WEBHOOK_SECRET`  |      |  🔒  | vazio  | App Secret do HMAC `X-Hub-Signature-256` — não é o `WHATSAPP_API_TOKEN`                                   |
| `WHATSAPP_VERIFY_TOKEN`    |      |  🔒  | vazio  | String do handshake `GET` do webhook (cadastrada no painel)                                               |
| `WHATSAPP_API_BASE_URL`    |      |      | vazio  | Endereço da API da Meta. Só muda para usar o Fake WhatsApp (NR-418). Vazio = `https://graph.facebook.com` |

O **ID da conta WhatsApp Business** não é variável de ambiente: o adapter usa
só o Phone Number ID. No deploy, os três segredos vêm de secrets do Environment e
o Phone Number ID de uma variable; com os quatro, o provider vira `meta` (NR-286).

O deploy **não repassa** `WHATSAPP_API_BASE_URL`, de propósito: com `NODE_ENV=production`,
qualquer endereço que não seja o oficial impede a api de subir, porque ele receberia o
token de envio e a conversa das lojas.

### Fiscal — [DEC-004](../decisoes/README.md#dec-004)

| Variável                 | Obr. | Seg. | local           | Descrição                                                                                                                                                                                                                                                                                     |
| ------------------------ | :--: | :--: | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FISCAL_PROVIDER`        |  ✅  |      | `fake`          | api e worker: `fake` \| `focusnfe`. A api decide por ela se consulta e cancela a NFS-e na Focus (NR-246); no deploy é `focusnfe` quando há o token da revenda                                                                                                                                 | provedor escolhido |
| `FISCAL_API_TOKEN`       |      |  🔒  | vazio           | —                                                                                                                                                                                                                                                                                             |
| `FISCAL_ENVIRONMENT`     |      |      | `homologacao`   | `homologacao` \| `producao`                                                                                                                                                                                                                                                                   |
| `FISCAL_AMBIENTE`        |      |      | `homologacao`   | api e worker: em que ambiente da Focus consultar e emitir (NR-183). Cada nota guarda o seu, e só valem as do ambiente em uso (NR-264). `producao` só no Environment `production` — o deploy recusa fora dele                                                                                  |
| `FOCUS_REVENDA_TOKEN`    |      |  🔒  | vazio           | token principal da revenda EiBuddy na Focus; a api cadastra a empresa de cada loja (NR-183). No deploy vem do secret do Environment                                                                                                                                                           |
| `FOCUS_WEBHOOK_BASE_URL` |      |      | vazio           | api: endereço PÚBLICO (https) de onde a Focus avisa da NFS-e (NR-245). No deploy de produção é `https://api.eibuddy.com.br`; nos outros, a variable do Environment. Vazio = sem aviso, só a consulta do worker                                                                                |
| `SECRETS_KEY`            |      |  🔒  | vazio           | cifra os segredos de cada loja no banco (certificado A1, token da Focus, chave do Asaas da loja); 32 bytes em base64 (`openssl rand -base64 32`). Sem ela a emissão fiscal fica desligada. No deploy vem do secret do Environment, e nunca substitui uma chave que o servidor já tem (NR-234) |
| `ARQUIVOS_DIR`           |      |      | `.dev/arquivos` | api: pasta das fotos de produto e dos anexos de chamado (NR-285). Em produção o compose monta `/var/lib/na-regua/arquivos` do host                                                                                                                                                            |

O **certificado digital A1** não é variável de ambiente: é dado por empresa,
cifrado em repouso com chave separada do banco
([RNF-024](../produto/requisitos-nao-funcionais.md)). É o segredo mais perigoso
do sistema — ver [`seguranca.md`](../arquitetura/seguranca.md#certificado-digital-a1--tratamento-especial).

### Open Finance — [DEC-005](../decisoes/README.md#dec-005)

| Variável                | Obr. | Seg. | local  | Descrição                   |
| ----------------------- | :--: | :--: | ------ | --------------------------- |
| `BANKING_PROVIDER`      |  ✅  |      | `fake` | `fake` \| provedor \| `ofx` |
| `BANKING_CLIENT_ID`     |      |  🔒  | vazio  | —                           |
| `BANKING_CLIENT_SECRET` |      |  🔒  | vazio  | —                           |

### Agente / LLM — [ADR-0010](../decisoes/adr/0010-mastra-e-gpt-4o-mini.md)

| Variável                         | Obr. | Seg. | local                                | Descrição                                                                                                                                                                                      |
| -------------------------------- | :--: | :--: | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENAI_API_KEY`                 |      |  🔒  | vazio                                | opcional no parse; obrigatória só para o assistente montar. No deploy vem do secret do Environment (NR-286)                                                                                    |
| `AGENT_MODEL`                    |      |      | `openai/gpt-6-luna`                  | formato Mastra `provedor/modelo`; trocar só com a avaliação `pnpm --filter @na-regua/agent eval --run`                                                                                         |
| `AGENT_HARNESS`                  |      |      | ausente                              | `1` libera o Studio (`/api/agents`) em produção (staging). Não toca o assistente da web/WhatsApp                                                                                               |
| `AGENT_STUDIO_PRESETS`           |      |      | `packages/agent/studio/presets.json` | path do JSON de presets do Studio (NR-121). Ausente/vazio = esse default. IDs reais fora do git                                                                                                |
| `AGENT_MONTHLY_BUDGET_USD_CENTS` |      |      | —                                    | teto por empresa e por mês, em centavos de dólar; vazio = sem teto. Substitui `AGENT_MONTHLY_BUDGET_CENTS`, sem efeito desde a NR-409 ([RNF-073](../produto/requisitos-nao-funcionais.md))     |
| `USD_BRL_RATE`                   |      |      | —                                    | reais por dólar, com ponto (`5.40`), entre 1 e 100. Converte o custo de IA da M7 (NR-410). Vazio = M7 sem dado; a api nunca consulta câmbio. Trocar o valor recalcula também os meses passados |

São dois porteiros (NR-254). `motivoDoAgenteIndisponivel` decide o
assistente do lojista (web e WhatsApp) só pela `OPENAI_API_KEY`: sem ela,
`/agent/messages` responde 503 e o webhook não chama o agente.
`motivoDoStudioIndisponivel` soma a isso o `AGENT_HARNESS`: em produção sem
`AGENT_HARNESS=1` o Studio **não** monta (`/api/agents` = 404). Presets
inválidos: a API segue; só o adapter do Studio fica de fora. Copiar
`packages/agent/studio/presets.example.json` → `presets.json` (gitignored)
ou apontar `AGENT_STUDIO_PRESETS` para outro arquivo. Script: `pnpm studio`.

Configuração de IA **não derruba a API**. Em produção sem `mastra` + chave, o
assistente sobe desligado: `/agent/messages` responde `503 UNAVAILABLE` e o log
avisa na subida. Venda, financeiro, estoque e CRM seguem normais — mesmo
critério de `SECRETS_KEY` na emissão fiscal. Recusa de boot fica só para falha
de segurança (RLS furada, `AUTH_PROVIDER=fake`).

### E-mail — NR-014, NR-114

| Variável               | Obr. | Seg. | local   | Descrição                                                                                      |
| ---------------------- | :--: | :--: | ------- | ---------------------------------------------------------------------------------------------- |
| `EMAIL_PROVIDER`       |      |      | `log`   | `log` \| `smtp`. Em produção com `log`, **nenhum e-mail sai** (o log nem escreve o corpo)      |
| `SMTP_HOST`            |      |      | vazio   | obrigatório com `smtp`. Local: `localhost` com o Mailpit (perfil `full`)                       |
| `SMTP_PORT`            |      |      | `587`   | `587` STARTTLS · `465` TLS (com `SMTP_SECURE=true`) · `1025` Mailpit                           |
| `SMTP_USER`            |      |  🔒  | vazio   | —                                                                                              |
| `SMTP_PASSWORD`        |      |  🔒  | vazio   | —                                                                                              |
| `SMTP_FROM`            |      |      | vazio   | remetente; obrigatório com `smtp` — sem ele a api cai para `log` e avisa na subida             |
| `SMTP_SECURE`          |      |      | `false` | TLS na conexão (porta 465)                                                                     |
| `AVISO_PARCEIRO_EMAIL` |      |      | vazio   | quem recebe o aviso de nova candidatura de Parceiro. Vazio = sem aviso; a fila do painel segue |

### Erros — [ADR-0018](../decisoes/adr/0018-sentry-e-posthog.md)

| Variável                     | Obr. | Seg. | local                     | Descrição                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | :--: | :--: | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SENTRY_DSN`                 |      |  🔒  | vazio                     | api, worker e servidor do site: para onde vão os erros inesperados (NR-401). O navegador e o app não a recebem: mandam o erro ao site, que repassa (NR-403). Vazio = desligado, e nada mais muda. Só aceita chave da região da União Europeia (`…de.sentry.io`). Em produção só envia com a política de privacidade que cita o Sentry no ar (NR-402). No deploy vem do secret do Environment                                                 |
| `SENTRY_ENVIRONMENT`         |      |      | vazio (`NODE_ENV` decide) | `development` \| `test` \| `dev` \| `staging` \| `production`. O deploy grava o nome do Environment: a VM de dev também roda com `NODE_ENV=production`. Valor desconhecido vale `production`                                                                                                                                                                                                                                                 |
| `SENTRY_TRACES_SAMPLE_RATE`  |      |      | vazio (`0.1`)             | api e worker: quantas requisições viram traço no Sentry, de 0 a 1 (NR-407). `0` desliga só os traços; valor fora disso também, com aviso no log. Só vale com `SENTRY_DSN`. O tempo de resposta por rota é contado sempre, no Redis, sem depender dela. No deploy vem da variable de mesmo nome do Environment                                                                                                                                |
| `DEPLOY_TAG`                 |      |      | vazio                     | commit que gerou a imagem; vira a versão do erro. O `infra/deploy.sh` define e o compose repassa, também ao site — não se preenche à mão                                                                                                                                                                                                                                                                                                     |
| `DISCORD_ALERTS_WEBHOOK_URL` |      |  🔒  | vazio                     | api, worker e vigia externo: canal do time que recebe os alertas imediatos (NR-405) e, em produção, o resumo de segunda-feira ([NR-406](../../infra/README.md#resumo-da-semana-no-discord-nr-406)). Vazio = desligado. Formato `https://discord.com/api/webhooks/ID/TOKEN`; fora de produção aceita também um destino falso em `http://127.0.0.1`. No deploy vem do secret, que fica no **repositório**, porque o vigia roda sem Environment |
| `SENTRY_ORG_SLUG`            |      |      | vazio                     | só para o alerta ter link: o `NOME` de `https://NOME.sentry.io`. Vazio = o alerta leva só o link da Plataforma. No deploy vem da variable `SENTRY_ORG`, a mesma dos mapas de código                                                                                                                                                                                                                                                          |

Os mapas de código (NR-403) usam três valores que só existem no **deploy** e no build do
app, e nunca em container nenhum. Sem os três, o erro chega com o código minificado:

| Variável            | Seg. | Onde                                                            |
| ------------------- | :--: | --------------------------------------------------------------- |
| `SENTRY_AUTH_TOKEN` |  🔒  | secret do Environment (site) e do repositório (app)             |
| `SENTRY_ORG`        |      | variable, nos mesmos dois lugares: o nome curto da organização  |
| `SENTRY_PROJECT`    |      | variable, nos mesmos dois lugares: o nome curto do projeto      |
| `SOURCE_MAPS`       |      | argumento do build do site; o compose põe `yes` quando há token |

No app, `EXPO_PUBLIC_RELEASE` é o commit do pacote e **liga** o envio. O workflow
`Build — mobile` a define; no desenvolvimento ela fica vazia e nada é enviado.

O que sai é uma lista fechada, em
[`packages/observability`](../../packages/observability/README.md).

### Eventos de uso — [ADR-0018](../decisoes/adr/0018-sentry-e-posthog.md)

Só a api e o worker as leem (NR-412, NR-413). O site e o app mandam o evento para a api e não
têm chave nenhuma.

| Variável               | Obr. | Seg. | local                              | Descrição                                                                                                                                                                                                               |
| ---------------------- | :--: | :--: | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `USAGE_EVENTS_ENABLED` |      |      | `false`                            | o interruptor geral: só `true` liga. No deploy vem da variable de mesmo nome do Environment, e apagá-la desliga                                                                                                         |
| `POSTHOG_PROJECT_KEY`  |      |  🔒  | vazio                              | a chave de **envio** do projeto (`phc_…`). A pessoal (`phx_…`) é recusada: ela lê e apaga. Em produção só envia com a política de privacidade que cita o PostHog no ar (NR-402). No deploy vem do secret do Environment |
| `POSTHOG_HOST`         |      |      | vazio (`https://eu.i.posthog.com`) | não se preenche. Fora de produção aceita um destino falso em `http://127.0.0.1`; qualquer outro endereço desliga o envio                                                                                                |
| `POSTHOG_DELETION_KEY` |      |  🔒  | vazio                              | a chave que **apaga** os eventos da loja encerrada (`phx_…`, NR-416). Lê e apaga o projeto inteiro: só na api. Em produção fica no `infra/.env`, e não no `.env.production`                                             |
| `POSTHOG_PROJECT_ID`   |      |      | vazio                              | o número do projeto, que a chave acima exige. Fica no mesmo arquivo                                                                                                                                                     |

O que sai é a lista de
[`usage-catalog.ts`](../../packages/contracts/src/usage/usage-catalog.ts), a mesma que a
política de privacidade publica.

### Webhooks em desenvolvimento

| Variável             | Obr. | Seg. | local | Descrição                                     |
| -------------------- | :--: | :--: | ----- | --------------------------------------------- |
| `PUBLIC_WEBHOOK_URL` |      |      | vazio | URL do túnel — provedores recusam `localhost` |

### Serviços opcionais (perfil `full`)

| Variável                                | local                    | Descrição            |
| --------------------------------------- | ------------------------ | -------------------- |
| `MINIO_USER` / `MINIO_PASSWORD`         | `naregua` / `naregua123` | object storage local |
| `MINIO_PORT` / `MINIO_CONSOLE_PORT`     | `9000` / `9001`          | —                    |
| `MAILPIT_SMTP_PORT` / `MAILPIT_UI_PORT` | `1025` / `8025`          | e-mail local         |

---

## Modo `fake`

Todo adapter aceita `*_PROVIDER=fake` e responde de forma determinística, sem
rede.

Isso é decisão de arquitetura, não conveniência:

| Benefício                                                     | Consequência                                                             |
| ------------------------------------------------------------- | ------------------------------------------------------------------------ |
| O sistema sobe local sem credencial nenhuma                   | ninguém precisa de conta em fornecedor para trabalhar                    |
| Ninguém tem motivo para pôr credencial de produção na máquina | [RNF-070](../produto/requisitos-nao-funcionais.md) fica fácil de cumprir |
| Teste de integração roda na CI sem segredo                    | pipeline mais simples e mais rápido                                      |
| Trabalho não espera decisão de fornecedor                     | destrava as decisões de provedor que ainda estão abertas                 |

Regra: **o adapter falso implementa a mesma porta**, inclusive os caminhos de
erro. Falso que só devolve sucesso esconde exatamente o que precisa ser testado.

`PROVIDER_FAULTS=1` (vazia por padrão, api e worker) deixa um teste derrubar ou atrasar
os provedores falsos: [`testes.md`](testes.md#provedor-fora-do-ar-ou-lento). Só `1` liga;
em produção, com `1` o processo não sobe.

## Gestão de segredos

| Ambiente             | Onde ficam                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| local                | `.env`, no `.gitignore`, com valores de mentira                                                |
| staging / production | `.env.production` na VPS, fora do git — [ADR-0015](../decisoes/adr/0015-vps-docker-compose.md) |
| CI                   | GitHub Secrets, por ambiente, com aprovação para produção                                      |

### Se vazar

1. **Rotacione imediatamente** — antes de investigar
2. Revogue o segredo antigo no provedor
3. Verifique log de acesso do provedor
4. Registre o incidente ([`seguranca.md`](../arquitetura/seguranca.md#resposta-a-incidentes))
5. Análise de causa raiz, sem procurar culpado

## Documentos relacionados

- [Setup](setup.md) — como configurar o ambiente local
- [CI/CD](ci-cd.md) — variáveis nos pipelines
- [Segurança](../arquitetura/seguranca.md) — gestão de segredos
- [`.env.example`](../../.env.example) — o arquivo em si
