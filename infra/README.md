# infra

Ambiente local em Docker Compose, e produção na VPS
([ADR-0015](../docs/decisoes/adr/0015-vps-docker-compose.md)).

**Estado:** ✅ ambiente local · ✅ deploy automatizado · ✅ backup com PITR e ensaio mensal · ⬜ NR-015 (destino remoto do backup e do XML fiscal)

## Ambiente local

```bash
pnpm setup        # copia o .env, sobe tudo e espera ficar saudável
pnpm infra:up     # sobe (Postgres + Redis)
pnpm infra:down   # para, mantendo os dados
pnpm infra:reset  # APAGA os volumes e recria
pnpm infra:psql   # abre o psql
pnpm infra:redis  # abre o redis-cli
pnpm infra:logs   # acompanha os logs
```

### Serviços

| Serviço     | Porta       | Perfil | Para quê                          |
| ----------- | ----------- | ------ | --------------------------------- |
| Postgres 17 | 5432        | padrão | dados de negócio, com RLS         |
| Redis 7     | 6379        | padrão | filas e cache                     |
| MinIO       | 9000 / 9001 | `full` | XMLs fiscais, anexos, exportações |
| Mailpit     | 1025 / 8025 | `full` | ver e-mails sem enviar de verdade |

```bash
docker compose -f infra/docker-compose.yml --profile full up -d
```

Os dois primeiros sobem com `--wait`: o comando só retorna quando o healthcheck
passa. Isso evita a classe de erro em que a aplicação sobe antes do banco e
falha por um motivo que parece outro.

### Inicialização do Postgres

[`postgres/init/01-extensions.sql`](postgres/init/01-extensions.sql) roda **uma
única vez**, na criação do volume:

| O quê                                    | Para quê                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `pgcrypto`                               | geração de UUID no banco                                                                                                             |
| `unaccent`, `pg_trgm`                    | busca de produto e cliente por nome, sem acento e tolerante a erro de digitação ([RF-029](../docs/produto/requisitos-funcionais.md)) |
| papel `naregua_migrator` com `BYPASSRLS` | migrations precisam enxergar todas as linhas; a aplicação não pode                                                                   |

Para reexecutar: `pnpm infra:reset` (apaga os dados locais).

## Variáveis de produção

**Não monte o `.env.production` a partir do `.env.example`.** Ele é o exemplo de
_desenvolvimento_, e entrega valores que a API recusa em produção
(`AUTH_PROVIDER=fake`, `JWT_SECRET=dev-only-…`). Copiar esse arquivo já derrubou
a produção duas vezes — o sintoma é o site carregando e toda chamada de API
falhando, com `502` em `api.eibuddy.com.br`.

```bash
cp .env.production.example .env.production   # na raiz, fora do git
```

[`.env.production.example`](../.env.production.example) lista cada variável com
o que ela muda em relação ao ambiente local e por quê — inclusive as duas que
mais quebram: o provedor de autenticação e o papel do banco em `DATABASE_URL`
(usar o papel com `BYPASSRLS` faz a API **recusar subir**, de propósito).

Migration **não** sai de `docker compose up`: nenhum container a aplica. Quem
aplica é [`deploy.sh`](deploy.sh), e só por isso o deploy automatizado não
sobe código novo contra schema velho. Subindo o compose na mão, o comando
continua sendo seu:

```bash
pnpm db:migrate
```

A outra coisa que não acontece sozinha está na seção seguinte.

## Primeiro Super Admin

Num banco novo **não existe Super Admin**, e `/admin` fica inacessível para
todo mundo: `platform_admin_grant` exige que quem concede já seja Super Admin
([ADR-0007](../docs/decisoes/adr/0007-super-admin-por-sessao-auditada.md)). O
primeiro é a exceção, e sai por um comando:

```bash
# 1. a pessoa cria a conta normalmente pelo site (/criar-conta)
# 2. promova essa conta — uma vez, por banco:
pnpm db:super-admin fulano@empresa.com.br
```

Lê `DATABASE_MIGRATION_URL` (o papel com `BYPASSRLS`), porque `platform_admins`
tem `FORCE ROW LEVEL SECURITY` sem política — a conexão da aplicação não
enxerga nem escreve nela.

O script **recusa** se já houver Super Admin: a partir do segundo, use a tela
`/admin`, que registra quem concedeu. Ele também não cria conta — promove uma
que já existe.

## Produção — VPS + Compose

Alvo: [ADR-0015](../docs/decisoes/adr/0015-vps-docker-compose.md).
**Este `docker-compose.yml` não é para produção** — use
[`docker-compose.prod.yml`](docker-compose.prod.yml) (Caddy, sem porta pública
em Postgres/Redis).

### Deploy

Dispara por tag `v*` ou à mão, pelo
[`deploy.yml`](../.github/workflows/deploy.yml); a sequência que roda na VM é
[`deploy.sh`](deploy.sh) — build marcado com o commit, migrations, `up -d` e
`/health`, com reversão para o commit anterior se algo falhar. Detalhes em
[ci-cd.md](../docs/engenharia/ci-cd.md#deploy--vps-com-compose).

**Cache do build (NR-230).** O `pnpm install` das imagens guarda o store do
pnpm num cache do BuildKit, fora da imagem, que sobrevive entre deploys: só
desce do npm o que mudou no lockfile. E `docs/`, `infra/`, `.github/` e `e2e/`
ficam fora do contexto (`.dockerignore`), então um commit só disso sai inteiro
do cache. Quem zera esse cache é a limpeza por falta de espaço abaixo: o
deploy seguinte baixa tudo de novo e só fica mais lento.

**Cada imagem só com o que a app usa (NR-235).** O install de cada Dockerfile é
`--filter @na-regua/<app>...`: a app e os pacotes do workspace de que ela
depende. Antes as três levavam o workspace inteiro (o app mobile com Expo e
React Native, o Next, as ferramentas da raiz) e o cache de metadados do pnpm:
3,3 GB cada, e o deploy de 18/11 passou duas horas só gravando isso no disco
lento da VPS. Medido no build local: api 1,5 GB, worker 0,6 GB, web 2,2 GB.
Dependência nova que a app use em runtime precisa estar no `package.json`
dela (ou de um pacote do workspace que ela importa), não só na raiz.

**Espaço em disco (NR-227, NR-236, NR-239).** O build exige 10 GB livres.
Abaixo disso, `deploy.sh` apaga o que se reconstrói, em degraus, do que custa
menos refazer para o que custa mais, e mede de novo depois de cada um. Para no
primeiro que bastar:

1. as imagens `eibuddy-*` que nenhum container usa (a versão no ar fica, como
   alvo da reversão);
2. o cache de build menos usado, até sobrarem 4 GB;
3. o cache de build que não está em nenhuma imagem (vai o install do web);
4. todo o cache de build, menos o do pnpm (vão os installs da api e do worker);
5. o cache do pnpm.

A imagem base dos Dockerfiles e os volumes nunca entram. Se mesmo assim
faltar, sai com código 3 sem ter tocado em nada, e o workflow não reverte (não
há o que reverter). Até a NR-239, a limpeza ia direto do degrau 1 para o 4,
mesmo quando as imagens já bastavam. O deploy do NR-238 começou com 8 GB
livres e caiu nesse caminho. Ali não fez diferença, porque o install era novo
de qualquer jeito: 82 minutos (api 33, worker 8, web 41). O web nem baixou
nada, só copiou arquivos no disco lento. Mas o deploy seguinte também
começaria abaixo de 10 GB e perderia a camada do install que o NR-238 criou.

**Rede da VPS (NR-236).** Antes do build, a imagem base (`node:22-alpine`) é
baixada se não estiver na máquina, com até 5 tentativas e espera crescente. Com
ela local, o build nem consulta o Docker Hub. Em 18/11 a limpeza tinha apagado
a base, e o build morreu em 34 s com "TLS handshake timeout". Base que não
desce, ou build que falha, também saem com código 3: as imagens novas nem
existem, e a versão no ar segue a mesma. Basta rodar o deploy de novo.

**Uma imagem por vez (NR-236).** Mesmo com o lockfile congelado e o store
cheio, o pnpm baixa uns 380 MB de metadados do npm por app para conferir o
lockfile. Com o cache de metadados quente (NR-235), o install leva 2 s e não
baixa nada. Por isso o build é feito em sequência (api, worker, web): a
primeira imagem enche o cache, e as outras duas o reaproveitam. Em paralelo,
as três baixavam tudo ao mesmo tempo, e em 18/11 a VPS parou de responder até
ao SSH no meio do build. Volumes nunca entram na limpeza.

**Install só quando a dependência muda (NR-238).** Cada Dockerfile copia
primeiro só os manifestos (o `package.json` de cada pacote, o lockfile e a
config do pnpm), instala, e só depois copia o código. Enquanto nenhuma
dependência muda, a camada do install sai inteira do cache: no build local,
um deploy só de código levou 1 s (api), 2 s (worker) e 33 s (web, que ainda
roda o `next build`). Em 18/11, sem isso, o install levou 30, 8 e 50 minutos.
A imagem do web é só o servidor standalone do Next (`output: 'standalone'`),
com o que ele carrega: 325 MB em vez de 2,2 GB, e roda como o usuário `node`.
Exportar e desempacotar a imagem do web levava 14 minutos por deploy.

O cache do pnpm também ficou mais difícil de perder:

- Depois do deploy, o cache de build fica com até 5 GB, do mais usado para o
  menos usado, e nunca perde o do pnpm. O teto conta o cache do pnpm, mas não
  o apaga. A camada do install conta como usada a cada deploy, porque o código
  novo é copiado em cima dela. Antes da NR-238, a limpeza apagava primeiro
  justamente o store e os metadados do pnpm. Com o teto de 8 GB que a NR-238
  pôs, o cache crescia a cada deploy até o disco ficar abaixo do mínimo.
- Os caches do pnpm são montados com `sharing=locked`. Em 18/11 o build do web
  achou o store ainda preso pelo build do worker e ganhou outro, vazio. Por
  isso baixou tudo de novo. O diagnóstico mostrou os dois stores lado a lado.
  Com `sharing=locked`, um build só abre um store novo quando todos estão
  presos. Os dois que já existiam continuam, até o Docker apagar o que ficar
  48 h sem uso.
- O Docker da VPS apaga sozinho cache montado que passa 48 h sem uso (regra 0
  da limpeza automática dele). Com o install quase sempre no cache, o store
  ficaria parado. Por isso o estágio dos manifestos monta os dois caches a
  cada build, só para contarem como usados.
- Com menos de 6,5 GB livres (20% do disco), o Docker limpa o resto do cache
  de build sozinho.

O diagnóstico mostra o cache de build e essas regras.

Para ver
o que ocupa o disco sem entrar na máquina: **Actions → Diagnostico — VPS**,
que só lê. Os logs dos containers têm teto (3 × 10 MB por serviço).

**Redis que não sobe (NR-229).** O Redis grava tudo num log (AOF) que relê ao
subir. Se esse log corromper — uma escrita pela metade num disco cheio — o
Redis no ar segue normal, com os dados na memória, e o problema só aparece
quando o container é recriado: ele entra em loop de reinício ("Bad file format
reading the append only file") e api, worker e web não sobem. Foi o que
derrubou o deploy **e** a reversão de 17/11. Daí três defesas:

- antes de recriar o Redis, `deploy.sh` reescreve o log a partir da memória
  (`BGREWRITEAOF`) — o container novo lê exatamente o que estava no ar;
- com o Redis já doente, `deploy.sh` para antes do build (código 3, nada
  tocado);
- a reversão usa o `deploy.sh` do commit novo e não rebuilda: as imagens do
  commit anterior já estão na máquina.

Se acontecer mesmo assim: **Actions → Recuperar Redis — VPS**, digitando
`RECUPERAR`. O [`recuperar-redis.sh`](recuperar-redis.sh) confirma que o log
está corrompido e que o retrato da memória (`dump.rdb`, gravado quando o Redis
desliga) está íntegro. Depois guarda cópia de tudo em
`/data/recuperacao-<data>/` no próprio volume, reconstrói o log a partir do
retrato e sobe de novo a versão do `git` da máquina. Não perde dado e não
apaga nada. **Não** apague o log e religue: com o AOF ligado e sem log, o
Redis ignora o `dump.rdb` e sobe vazio. Para ver estado, saúde e log de cada
container: **Diagnostico — VPS**.

**"Pedi nova senha e o e-mail não chegou" (NR-250).** O mesmo diagnóstico
mostra os avisos, erros e e-mails da api e do worker nas últimas 24h. O pedido
aparece como `"msg":"pedido de redefinicao de senha"` com o `resultado`:
`sem-conta` (o e-mail digitado não é o de nenhuma conta), `conta-inativa`, ou
`link-emitido`. No último caso, a linha seguinte é o aceite do servidor de
e-mail (`e-mail entregue ao servidor SMTP`, com a resposta dele). Se o servidor
aceitou e a pessoa não achou o e-mail, ele está no spam. Nenhuma das linhas
leva o endereço.

**Testar o aviso de chamado sem abrir chamado (NR-258).** O workflow
**Testar aviso de chamado — VPS** manda o e-mail de "chamado novo" para todos os
Super Admin, pelo mesmo caminho do chamado de verdade: os mesmos destinatários
(`platform_alert_recipients`) e o mesmo SMTP. Ele roda dentro do container da api
que está no ar e não grava nada; o protocolo começa com `TESTE-`. O resumo do
job diz quantos Super Admin receberam e se algum envio falhou. Depois, confira a
caixa de entrada e o spam de cada um.

Quando falha, o job já diz a causa (NR-259):

- **"Senha do e-mail recusada"**: o Gmail respondeu `535 Username and Password
not accepted`. A senha de app em `SMTP_PASSWORD` foi revogada ou trocada.
  Gere uma senha de app nova na conta do remetente (Conta Google → Segurança →
  Senhas de app; exige verificação em duas etapas), troque o secret
  `SMTP_PASSWORD` do Environment e rode o deploy. Isso derruba **todo** e-mail
  do servidor, inclusive o de nova senha.
- **"Sem SMTP"**: o servidor está em modo log, porque falta o secret.

Até a NR-259, o envio engolia o erro e o aviso contava "0 falhas" com os três
envios recusados. Foi assim que o teste de 21/12 em produção passou verde.

**Contagens sem dado pessoal (NR-258, NR-264).** O **Diagnostico — VPS** mostra
também o `FISCAL_AMBIENTE` em uso, as notas dos últimos 30 dias por ambiente e
situação (NFC-e e NFS-e), quantas lojas têm certificado, cadastro na Focus e CSC,
os chamados abertos, quantos Super Admin recebem o aviso e as assinaturas por
situação. São só números: nenhuma linha leva nome, e-mail,
documento ou valor.

**"Abriram um chamado e o e-mail não chegou" (NR-252).** Mesma seção: o aviso
aparece como `"msg":"aviso de chamado novo"` com o protocolo, quantos Super
Admins receberam e quantos envios falharam, seguido de um `e-mail entregue ao
servidor SMTP` por destinatário. Se nenhum Super Admin estiver ativo, ou se o
aviso não conseguir ler o banco, sai um aviso (`level` 40) com o motivo.

À mão, na própria máquina, é o mesmo caminho:

```bash
cd /opt/na-regua && git fetch origin && git checkout --detach <commit>
DEPLOY_TAG=<commit> ./infra/deploy.sh
```

Para o workflow alcançar a VM, configure no **Environment** `production` (não
em Repository secrets — assim um PR de fork não os alcança):

| Segredo               | O que é                                                                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VPS_HOST`            | endereço da máquina                                                                                                                                                 |
| `VPS_USER`            | usuário do SSH, com permissão de `docker`                                                                                                                           |
| `VPS_SSH_KEY`         | chave privada correspondente à pública no `authorized_keys` da VM                                                                                                   |
| `VPS_KNOWN_HOSTS`     | opcional, e recomendado: `ssh-keyscan <host>`. Sem ele, o deploy confia em quem responder na primeira conexão                                                       |
| `SMTP_PASSWORD`       | opcional: senha do SMTP (no Gmail, a **senha de app**). Com ele, o deploy grava o e-mail no `.env.production`                                                       |
| `SENTRY_DSN`          | opcional: endereço de envio de erros ao Sentry, da região da União Europeia (NR-401). Em produção só liga com a NR-402 no ar                                        |
| `SENTRY_AUTH_TOKEN`   | opcional: token de organização do Sentry que envia os mapas de código do site (NR-403). Precisa das variables `SENTRY_ORG` e `SENTRY_PROJECT`                       |
| `POSTHOG_PROJECT_KEY` | opcional: chave de envio (`phc_…`) do projeto no PostHog (NR-412). Só liga com a variable `USAGE_EVENTS_ENABLED=true` ([abaixo](#eventos-de-uso-no-posthog-nr-412)) |

Um segredo é exceção e fica em **Repository secrets**: `DISCORD_ALERTS_WEBHOOK_URL`, o canal
que recebe os alertas ([abaixo](#alertas-no-discord-nr-405)). O vigia externo roda sem
Environment, e o deploy lê o mesmo. Para a dev avisar em outro canal, crie um secret de mesmo
nome no Environment `dev`. A variable `SENTRY_ORG` (opcional, a mesma dos mapas de código) põe o link do Sentry no
alerta.

E, se a máquina fugir do padrão, as **variables** `VPS_SSH_PORT` (padrão `22`)
e `VPS_DEPLOY_PATH` (padrão `/opt/na-regua`).

### A produção está no ar? (NR-269)

O workflow **Vigia da producao** confere de fora, a cada 20 minutos: o site abre, a api
responde, banco e Redis estão de pé, o worker trabalha, nenhuma fila espera há mais de
5 minutos, os erros 5xx estão abaixo de 2% e o certificado vale por mais de 14 dias.
Quando algo falha, a execução falha e o GitHub manda e-mail a quem cuida do workflow
(quem mexeu por último no arquivo; confira em Settings → Notifications → Actions). Não
depende do nosso e-mail, nem da VPS estar viva.

O que ele lê está em `https://api.eibuddy.com.br/health`: `worker` (`ok`, `parado`),
`filas` (`ok`, `atrasadas`, `falhando`) e `erros` (`ok`, `alta`). São só palavras, porque
o endereço é público. Nenhum deles muda o código HTTP, que o deploy usa.

Com `DISCORD_ALERTS_WEBHOOK_URL`, o vigia avisa também no Discord: uma vez na queda e uma na
volta, sem repetir a cada execução. Antes de avisar de worker parado ou fila atrasada, ele
confere de novo 45 segundos depois, porque um deploy reinicia o worker. Para ver se o canal
funciona, rode o workflow à mão com `testar_canal` marcado.

O GitHub atrasa agendamento em hora de pico. Para alarme de minuto em minuto, aponte um
monitor dedicado (UptimeRobot, por exemplo) para esse mesmo endereço.

### Alertas no Discord (NR-405)

| O que aconteceu                                                                                      | Quem avisa    | Quando                               |
| ---------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------ |
| Falha inesperada em venda, nota ou cobrança                                                          | api ou worker | na primeira vez, em segundos         |
| Processo que caiu                                                                                    | api ou worker | antes de encerrar                    |
| Mais de 2% de erros 5xx em 5 minutos                                                                 | api           | no erro que passou do limite         |
| Erro novo, de qualquer parte (só em produção)                                                        | api ou worker | na primeira vez em 90 dias           |
| Site, api, banco ou Redis fora, worker parado, fila atrasada mais de 5 minutos, certificado vencendo | vigia externo | na volta seguinte, a cada 20 minutos |

O mesmo erro não avisa duas vezes na mesma hora, nem depois de reiniciar. O que conta como
venda, nota ou cobrança está em
[`critical-operations.ts`](../packages/observability/src/alerts/critical-operations.ts). Um job
só avisa quando **para** de tentar: com cinco tentativas, a espera entre elas soma 75 segundos.

A mensagem leva ids internos e links, nunca nome, valor ou o texto do erro. **Não crie regra
de alerta para o Discord dentro do Sentry**: o mesmo erro avisaria duas vezes.

Não chegou nada? Procure `alerta nao chegou ao Discord` ou `alertas no Discord desligados` no
log da api e do worker. Se o endereço vazar, apague o webhook no Discord e troque o secret.

### Resumo da semana no Discord (NR-406)

Toda segunda-feira, às 8h de Brasília, o worker de **produção** manda ao mesmo canal como foi
a semana anterior, de segunda a domingo: jobs descartados, erros novos, tempo acima da meta,
lojas paradas e custo de IA. Usa o mesmo `DISCORD_ALERTS_WEBHOOK_URL`, sem nada a mais para
configurar.

**Sai mesmo sem novidade.** Se segunda passou das 8h e não chegou nada, o resumo quebrou.

| No texto                | O que quer dizer                                                                |
| ----------------------- | ------------------------------------------------------------------------------- |
| "nenhum"                | foi medido, e deu zero                                                          |
| "Sem dado"              | a fonte não respondeu, ou ninguém mediu. **Não** é zero                         |
| "contados só em X"      | a contagem começou no meio da semana, ou a api ou o worker ficou parado         |
| "pelo menos US$ X"      | alguma resposta do Buddy usou modelo sem preço cadastrado; o custo real é maior |
| "menos de 20 respostas" | rota pouco usada: uma resposta lenta sozinha já passa da meta                   |

| Se acontecer                                 | O que o worker faz                                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------- |
| Reiniciar, ou rodar com dois workers         | não repete                                                                      |
| Estar parado às 8h e voltar na segunda       | manda ao subir                                                                  |
| Estar parado a segunda inteira               | não manda sozinho; use o comando abaixo                                         |
| Discord fora                                 | tenta de novo por duas horas e meia; depois, use "Tentar de novo" na tela Filas |
| Cair entre o Discord aceitar e ele registrar | manda de novo: é melhor chegar duas vezes do que nenhuma                        |

Para ver o resumo da semana passada, ou mandar um de teste ao canal, em qualquer ambiente:

```bash
docker exec naregua-worker ./node_modules/.bin/tsx src/bin/weekly-digest.ts            # só mostra
docker exec naregua-worker ./node_modules/.bin/tsx src/bin/weekly-digest.ts --enviar   # manda ao Discord
```

No seu computador, `pnpm --filter @na-regua/worker resumo-da-semana`. O envio à mão chega
marcado como teste e não substitui o de segunda-feira.

Não chegou? Procure `weekly-digest` no log do worker. `skipped` traz o motivo de estar
desligado; `fonte do resumo da semana nao respondeu` diz qual fonte virou "sem dado".

### Eventos de uso no PostHog (NR-412)

Desligados por padrão. Para ligar, uma vez:

1. Crie a organização no PostHog escolhendo **EU Cloud**: a região não muda depois. Fique no
   plano grátis (1 milhão de eventos por mês, guardados por 1 ano). Se um dia houver cartão,
   ponha antes um limite de cobrança: passou dele, o PostHog para de receber em vez de cobrar.
2. Em **Settings → Project → General → IP data capture configuration**, mande descartar o IP.
   Nenhum evento leva IP de quem usa; isto descarta também o endereço do nosso servidor.
3. Copie a chave de envio do projeto (`phc_…`) para o secret `POSTHOG_PROJECT_KEY` do
   Environment `production`, e crie ali a variable `USAGE_EVENTS_ENABLED` com `true`.
4. Faça o deploy. Se o log da api ou do worker disser `eventos de uso desligados`, o motivo vem junto.

Para desligar, mude a variable para `false` e faça o deploy. Na hora, sem deploy: troque a
linha no `.env.production` e recrie os containers da api e do worker.

**Uma loja pediu para não ser medida?** O pedido chega em Suporte e vale para a loja inteira.
Ainda não há botão: com a sessão de Super Admin, `PUT /admin/empresas/<id>/medicao` com
`{"isMeasured": false}`. Vale na hora e fica na auditoria da loja.

Deixe a `dev` desligada. O plano grátis tem um projeto só, e os testes do time se misturariam
ao uso das lojas.

### Apagar os eventos da loja que encerrou a conta (NR-416)

Em **Plataforma → Contas encerradas**, só para Super Admin. A loja aparece ali quando o
encerramento é concluído (`companies.deleted_at` preenchido); loja só desativada não aparece,
porque pode voltar. O que a tela chama de serviço de medição é o PostHog. O botão libera **uma hora depois**, para nenhum evento chegar ao PostHog
depois de apagado.

O PostHog aceita o pedido na hora e apaga em lote, no fim de semana. O pedido precisa chegar uns
dois dias antes; se perder o lote, fica para o seguinte. Conte com até duas semanas, e use
**Conferir** para saber se terminou. Cada pedido fica na auditoria da loja, inclusive o que falhou.

Sem a chave abaixo a tela abre e diz que a exclusão não está configurada. A chave **lê e apaga o
projeto inteiro**, então trate-a como a senha do banco. Para criar:

1. No PostHog, crie uma **conta de serviço** e uma chave dela. Se o plano não oferecer, use uma
   chave pessoal. As duas começam com `phx_`.
2. Escopo: só **Person → Write**. Projeto: só o do EiBuddy, nunca todos. Validade: a mais curta
   que o time consiga renovar.
3. O número do projeto está em **Settings → Project**, e no endereço: `/project/<número>`.
4. No servidor, no `infra/.env` (e **não** no `.env.production`, que o site, o worker e o banco
   também leem):

   ```
   POSTHOG_DELETION_KEY=phx_...
   POSTHOG_PROJECT_ID=12345
   ```

   Deixe o arquivo legível só pelo dono (`chmod 600 infra/.env`) e recrie o container da api.

Encerramento é raro: dá para pôr a chave, apagar, tirar a chave e revogá-la no PostHog. Para
conferir depois é preciso ter uma chave de novo. Se ela vazar, revogue primeiro no PostHog.

### Um pedido falhou de vez (RNF-062)

Nota, XML e aviso tentam cinco vezes, com espera crescente. O que não deu certo fica guardado
e aparece em **Plataforma → Filas**, com a loja e o motivo. Dali se tenta de novo (um ou
todos) ou se descarta. Repetir é seguro: nota já autorizada não sai duas vezes.

### O que roda sozinho todo dia

Quem agenda é o próprio worker (`apps/worker/src/agenda.ts`), no Redis. Horário de Brasília.

| Quando    | O quê                                                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 4h41      | apaga o texto das conversas com mais de 30 dias ([ADR-0016](../docs/decisoes/adr/0016-memoria-da-conversa-tabelas-nossas.md)) |
| 7h17      | mensalidade: confere os pagamentos no Asaas, avisa e restringe                                                                |
| 7h29      | estoque baixo: um e-mail por loja, só com o que caiu abaixo do mínimo desde o último                                          |
| minuto 43 | guarda o XML das notas autorizadas, de hora em hora                                                                           |

A cobrança automática ao cliente da loja (`charge-overdue`) existe e **não** está agendada:
mandar mensagem ao cliente dos outros é decisão do lojista.

### E-mail

Com o secret `SMTP_PASSWORD` no Environment, cada deploy troca no
`.env.production` do servidor só as linhas de e-mail (`EMAIL_PROVIDER`,
`SMTP_*`, `AVISO_PARCEIRO_EMAIL`) — o resto do arquivo continua sendo do
servidor. Sem o secret, o arquivo fica intocado.

Os valores que não são segredo têm padrão no workflow (o Gmail
`eibuddyerp@gmail.com`) e podem ser trocados por **variables** do Environment:
`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_FROM`,
`AVISO_PARCEIRO_EMAIL`. Sem as variáveis de e-mail, produção não envia nada —
nem redefinir senha, nem o aviso de candidatura de Parceiro.

**O endereço dos links (NR-253).** Os links dos e-mails (nova senha, convite,
aviso de Parceiro) usam `WEB_URL`. Cada deploy de produção grava
`WEB_URL='https://eibuddy.com.br'` no `.env.production`; outro endereço vai na
**variable** `WEB_URL` do Environment. Fora de produção, só a variable grava —
sem ela, a linha do servidor fica como está. Sem a linha, a api cai no padrão
de desenvolvimento, e foi assim que o e-mail de nova senha de 01/12 chegou com
link para `http://localhost:3000`. Se acontecer de novo, a subida da api avisa
no log (`endereco da web invalido para e-mail`), e o **Diagnostico — VPS**
mostra.

O clone na VM precisa conseguir `git fetch` sozinho — deploy key de leitura no
repositório, ou credencial já configurada na máquina. Se o SSH do GitHub não
responder, o deploy tenta HTTPS sem credencial, que vale enquanto o repositório for
público (NR-291).

**Servidor de nomes (NR-292).** Na dev os containers perguntam a um servidor de nomes
público (`docker-compose.dns.yml`), porque o da rede dela perde pedidos: a api levava até
20 s para achar a OpenAI, ou não achava. Em produção isso fica desligado. Se o
**Diagnostico — VPS** mostrar o mesmo lá (seção "Traducao de nomes"), a variable
`DNS_PUBLICO=sim` no Environment e um deploy resolvem.

### O Buddy e o WhatsApp (NR-286)

Os dois ligam por secret do Environment `production` mais um deploy, sem ninguém
editar o servidor:

| O quê         | O que cadastrar                                                                                                                                                                                                             |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Buddy (IA)    | secret `OPENAI_API_KEY`. Opcionais: variables `AGENT_MODEL`, `AGENT_MONTHLY_BUDGET_USD_CENTS` (centavos de dólar) e `USD_BRL_RATE` (reais por dólar, ex.: 5.40)                                                             |
| WhatsApp Meta | secrets `WHATSAPP_API_TOKEN`, `WHATSAPP_WEBHOOK_SECRET` e `WHATSAPP_VERIFY_TOKEN`, e a variable `WHATSAPP_PHONE_NUMBER_ID`. [Passo a passo](../docs/arquitetura/integracoes/meta-cloud-api.md#ligar-o-número-passo-a-passo) |

O secret ausente não apaga o que já está no servidor. O WhatsApp só é gravado com os
quatro valores juntos; faltando um, o deploy avisa qual.

Depois de subir, a conferência pergunta de verdade ao modelo e à Meta, e diz a causa:
chave recusada, conta sem crédito, modelo sem acesso, token vencido. Vale também sem
deploy, pelo workflow **Conferir integracoes — VPS**.

### Cobrança da mensalidade (Asaas)

A mensalidade da EiBuddy (NR-063, NR-075) é cobrada pela **nossa** conta no
Asaas. Para ligar em produção é **uma coisa só** (NR-263):

1. Secret `ASAAS_API_KEY` no Environment `production`, com a chave de
   **produção** da conta (começa com `$aact_prod_`).
2. Rodar o deploy.

O resto o deploy faz, e o resumo dele diz como ficou:

| O quê             | Como                                                                                                                                                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ambiente          | sai da própria chave. Chave de produção fora do `production`, ou de teste dentro dele, **para o deploy**                                                                                                                                          |
| Token dos avisos  | gerado no servidor na primeira vez e mantido depois. Nunca passa pelo GitHub nem pelo log                                                                                                                                                         |
| Webhook           | cadastrado (ou acertado) no Asaas a cada deploy: `/webhooks/asaas/plataforma`, com os quatro eventos. Se a fila tinha parado, é religada. O endereço é `https://api.eibuddy.com.br`; fora de produção, só com a variable `ASAAS_WEBHOOK_BASE_URL` |
| Chave Pix         | se a conta não tem nenhuma ativa, uma aleatória é criada                                                                                                                                                                                          |
| Prazos da QST-002 | 16 dias de teste, aviso 6 antes, tolerância de 8 e mais 6 de aviso: o bloqueio vem 14 dias depois do vencimento                                                                                                                                   |

O último passo, **Conferir e-mail, Buddy, WhatsApp e cobrança**, fala com o Asaas e com o Gmail de
verdade. Tudo certo aparece como "Cobranca da mensalidade ligada". Para repetir
sem subir versão nova (depois de mexer no painel do Asaas, por exemplo), use o
workflow **Conferir integracoes — VPS**.

Marcando **ensaiar** nesse workflow, num ambiente com chave de sandbox (a `dev`), ele
percorre a mensalidade inteira no Asaas de teste (NR-268): assina, gera o Pix, aplica
cupom, troca de plano, paga, cadastra webhook e cancela, conferindo cada resposta. Com
chave de produção ele se recusa.

**Para mudar um prazo**, crie a **variable** no Environment e rode o deploy:
`BILLING_TRIAL_DAYS`, `BILLING_TRIAL_WARNING_DAYS`, `BILLING_GRACE_DAYS`,
`BILLING_BLOCK_WARNING_DAYS`, `BILLING_TRIAL_PLAN`. Se os 6 dias finais **não**
somarem aos 8 (a QST-002 deixou a confirmar), é `BILLING_BLOCK_WARNING_DAYS=0`.

**Para desligar**: variable `COBRANCA_DA_MENSALIDADE=desligada` e deploy. Loja nova
volta a nascer liberada. Quem já estava bloqueado continua assim até pagar ou até a
equipe mexer: desligar não perdoa dívida.

Depois de ligado:

- quem se cadastra começa o teste grátis; o dono escolhe o plano em
  **Assinatura** (web), a primeira fatura vence no fim do teste, e o Pix dela é
  pago ali mesmo. O app mostra planos e fatura, e o pagamento fica no site.
- todo dia às 7h17 o worker confere cada loja com o Asaas, move o estado e avisa
  os donos por e-mail: teste acabando, fatura vencendo, atraso, bloqueio próximo
  e bloqueada. O mesmo aviso fica na faixa do painel e na tela principal do app.
- as lojas que já existiam continuam **sem assinatura** ("Liberado") até
  escolherem um plano.
- **Plataforma → Assinaturas** mostra quem está em teste, em dia, atrasado ou
  restrito; o **Diagnostico — VPS** conta as assinaturas por situação.

### Nota fiscal valendo (homologação → produção)

O servidor inteiro emite em **um** ambiente, o da variable `FISCAL_AMBIENTE`.
Sem ela, é `homologacao`: a SEFAZ autoriza, devolve chave e PDF, e a nota é só
um teste. As telas dizem isso em cada nota e em **Empresa** (NR-264).

Antes de virar, teste em homologação com uma loja de verdade:

1. Em **Empresa**: endereço completo, certificado A1 e, para NFC-e, o CSC de
   homologação (gerado no site da SEFAZ do estado). Para NFS-e, o Código de
   Tributação Nacional. A tela mostra se a Focus aceitou o cadastro.
2. Uma venda com mercadoria (NFC-e) e uma com serviço (NFS-e). Emita, abra o PDF
   e cancele uma de cada.
3. O **Diagnostico — VPS** mostra as notas por ambiente e situação, e quantas
   lojas têm certificado, cadastro na Focus e CSC. Só números.

Para virar:

1. **Variable** `FISCAL_AMBIENTE=producao` no Environment `production`.
2. Rodar o deploy. Ele para se o Environment não for o `production`, ou se
   faltar o secret `FOCUS_REVENDA_TOKEN`.
3. Em **Empresa**, o CSC de **produção** (só para NFC-e: o de homologação não
   serve).
4. Emitir uma nota de valor baixo e conferir no site da SEFAZ ou no portal da
   NFS-e.

O que a virada faz sozinha:

- as notas de teste saem das telas, do cancelamento e do imposto do DRE. Ficam no
  banco, marcadas, e a mesma venda pode ter a nota de verdade;
- pedido de teste que tenha sobrado na fila **não** sai como nota real: o worker
  descarta, e a venda continua sem nota até alguém pedir;
- o aviso (webhook) da NFS-e em produção é cadastrado na Focus no primeiro pedido
  de cada loja;
- o XML de cada nota é baixado da Focus e guardado no banco, de hora em hora
  (NR-267). O lojista baixa em **Vendas**, no detalhe da venda.

Para voltar, é a mesma variable com `homologacao`. As notas reais continuam
válidas: seguem travando o estorno da venda e contando no imposto. Mas somem das
telas enquanto o servidor estiver em teste, e só dá para cancelá-las com ele de
volta em produção.

### O ambiente de teste (`dev`)

Outra VM, outro Environment, **mesmos nomes de segredo**. Quem cria o Environment
`dev` no GitHub preenche `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY` e
`VPS_KNOWN_HOSTS` apontando para a máquina de teste — o workflow é o mesmo, e é
o Environment que decide para onde ele vai.

A diferença de comportamento é só o gatilho:

|             | `dev`                   | `main` / tag `v*`           |
| ----------- | ----------------------- | --------------------------- |
| Quando roda | **todo push** na branch | à mão, ou ao publicar a tag |
| Aprovação   | nenhuma                 | nenhuma (DEC-032)           |

Hoje a VM de teste mora num homelab, atrás de NAT e sem porta aberta. O runner
chega nela pela **tailnet** (Tailscale), como nó efêmero com a tag `tag:ci`, e a
ACL da tailnet só deixa essa tag abrir SSH na `tag:eibuddy-dev`. Para isso, o
Environment `dev` tem, além dos quatro acima:

| Nome                 | Tipo     | O que é                                                               |
| -------------------- | -------- | --------------------------------------------------------------------- |
| `VPS_VIA_TAILSCALE`  | variable | `sim` liga o passo "Entrar na tailnet". Produção não tem, e não entra |
| `TS_OAUTH_CLIENT_ID` | segredo  | OAuth client do Tailscale, escopo de auth keys, tag `tag:ci`          |
| `TS_OAUTH_SECRET`    | segredo  | o segredo desse client                                                |

`VPS_HOST` é o IP `100.x` da VM na tailnet.

Na própria VM, `infra/.env` (fora do git; o compose o lê sozinho) troca os
endereços do Caddy, que por padrão são os de produção:

```bash
SITE_WEB=http://<nome-da-vm>.<tailnet>.ts.net   # http:// = sem pedir certificado
SITE_API=http://:8081                           # api não exposta na dev, por ora
CADDY_PORTA_HTTPS=127.0.0.1:8443                # 443 é do Funnel do Tailscale
```

O Funnel (`tailscale funnel status`) escuta em `100.x:443` para o webhook do
WhatsApp. Com o padrão `443:443` o caddy tenta `0.0.0.0:443`, e quem subir
depois falha (`address already in use`). Na dev o site é `http://`, então o 443
do caddy não serve para nada e fica só no loopback.

**A primeira subida numa máquina nova é à mão**, como foi na produção. O
`deploy.sh` roda `db:migrate`, que cria o schema `identidade` (Better Auth) sem
`GRANT` — de propósito, ver `0003_identidade.sql` — e as tabelas dele vêm de
outro comando. Então, uma vez, na VM:

```bash
DEPLOY_TAG=$(git rev-parse HEAD) ./infra/deploy.sh
docker compose -f infra/docker-compose.prod.yml exec postgres \
  psql -U naregua -d naregua -c 'GRANT USAGE, CREATE ON SCHEMA identidade TO naregua_app;'
docker compose -f infra/docker-compose.prod.yml run --rm api pnpm migrar:identidade
```

Sem os dois últimos, a api sobe e o `/health` passa, mas login e cadastro falham.

**Sem o Environment `dev` configurado, o deploy automático falha — e falha
alto, o que é o certo.** Ele não cai em produção por engano: a expressão de
`environment` no workflow trata `dev` explicitamente, antes do `|| 'production'`.
Essa ordem é uma trava, não arrumação.

> **Proteção da branch é passo manual no GitHub**, como a de `main`. Sem ela,
> um push direto em `dev` vai para a VM sem passar por CI nem por revisão — que
> é exatamente o risco que a branch existe para conter. Ver
> [ci-cd.md](../docs/engenharia/ci-cd.md#branch-protection).

### Backup e recuperação

`archive_mode=on` no compose arquiva o WAL, e `archive_timeout=900` força a
troca de segmento a cada 15 min — é isso que dá o RPO da
[RNF-013](../docs/produto/requisitos-nao-funcionais.md). Backup diário sozinho
daria RPO de 24 h.

| Script                                 | Quando              | O que faz                                                      |
| -------------------------------------- | ------------------- | -------------------------------------------------------------- |
| [`backup.sh`](backup.sh)               | diário, por cron    | `pg_basebackup` comprimido, apara os antigos e o WAL já inútil |
| [`restore-drill.sh`](restore-drill.sh) | mensal, pelo GitHub | restaura o mais recente num Postgres descartável e confere     |

No cron da VM, de um usuário que fale com o Docker, no diretório do repo
(`VPS_DEPLOY_PATH`):

```cron
10 3 * * *  cd /opt/na-regua && ./infra/backup.sh >> /var/log/na-regua-backup.log 2>&1
```

O ensaio mensal roda pelo
[`restore-drill.yml`](../.github/workflows/restore-drill.yml), e **o histórico
desse workflow é o registro** que a [RNF-014](../docs/produto/requisitos-nao-funcionais.md)
pede. Era isso ou uma planilha que alguém lembra de preencher — a execução que
falha aparece sozinha.

O ensaio lê do próprio backup os limites do servidor de origem (`max_connections`
e outros quatro) e sobe o Postgres descartável com eles: com um limite menor, a
recuperação aborta (NR-317). Ele só passa depois de aplicar todo o WAL arquivado,
e escreve no log a hora da última gravação recuperada — é o RPO real daquele dia.

> **Backup no mesmo disco não é backup.** Por padrão ele fica só em
> `BACKUP_DIR` (`/var/backups/na-regua`), e o incidente que leva a VM leva os
> dois. Defina `BACKUP_REMOTO` com um destino de [rclone](https://rclone.org)
> — S3, R2, B2, SFTP, tanto faz, e é por isso que é rclone — para o envio
> passar a acontecer no fim de cada backup. **Enquanto isso não existir, a
> RNF-013 continua furada.**

O script termina com erro se o Postgres estiver falhando em arquivar WAL —
backup base sem WAL restaura só até a hora em que foi feito, e o Postgres só
reclama no próprio log.

As fotos de produto e os anexos de chamado (NR-285) ficam em `ARQUIVOS_HOST_DIR`
(`/var/lib/na-regua/arquivos`), no host. O banco guarda só o caminho deles, então
o backup do Postgres **não** os leva: quem os copia é o mesmo envio para
`BACKUP_REMOTO`, na pasta `arquivos/`. O envio só acrescenta; o que a loja apaga
aqui continua lá até a retenção do destino.

Variáveis: `BACKUP_DIR` (onde), `MANTER` (quantos backups base, padrão `7`),
`BACKUP_REMOTO` (destino do rclone), `ARQUIVOS_HOST_DIR` (fotos e anexos).

Espaço: com `archive_timeout` de 15 min, o pior caso é ~1,5 GB de WAL por dia
mesmo com o banco parado (96 segmentos de 16 MB). O `backup.sh` apara o que já
não serve a nenhum backup retido, mas vale olhar o disco depois do primeiro mês.

O que a NR-015 ainda precisa atender na VM:

| Requisito                                                   | O que exige                                                                                                  |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [RNF-009](../docs/produto/requisitos-nao-funcionais.md)     | disponibilidade ≥ 99,5%                                                                                      |
| [RNF-013](../docs/produto/requisitos-nao-funcionais.md)     | ⚠️ WAL e basebackup prontos; falta `BACKUP_REMOTO` — no mesmo disco não conta                                |
| ~~[RNF-014](../docs/produto/requisitos-nao-funcionais.md)~~ | ✅ backup diário por cron e ensaio mensal registrado no workflow                                             |
| [RNF-020](../docs/produto/requisitos-nao-funcionais.md)     | TLS 1.2+ (Caddy); banco e Redis sem exposição pública                                                        |
| [RNF-037](../docs/produto/requisitos-nao-funcionais.md)     | ⚠️ o XML das notas fica no banco (NR-267) e vai junto no backup; falta o backup sair da VM (`BACKUP_REMOTO`) |
| ~~[RNF-064](../docs/produto/requisitos-nao-funcionais.md)~~ | ✅ deploy rastreável ao commit e reversível sem rebuild — ver "Deploy" acima                                 |
| [RNF-074](../docs/produto/requisitos-nao-funcionais.md)     | custo ≤ 8% da mensalidade por empresa ativa                                                                  |

PaaS com Postgres gerenciado foi abdicado neste recorte. Backup não testado
não é backup: o teste mensal é requisito, não boa prática.

## Documentos relacionados

- [Setup](../docs/engenharia/setup.md) — como usar o ambiente local
- [Dados](../docs/arquitetura/dados.md) — RLS, migrations, backup
- [CI/CD](../docs/engenharia/ci-cd.md) — o que falta nos workflows de deploy
