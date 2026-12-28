#!/usr/bin/env bash
#
# Ensaio de restauracao — NR-015, RNF-014.
#
# Restaura o backup mais recente num Postgres DESCARTAVEL e confere que ele
# sobe e responde. Nao toca em nada de producao: container proprio, volume
# proprio, e os dois morrem no fim.
#
#   ./infra/restore-drill.sh
#
# Roda todo mes pelo workflow `restore-drill.yml` — e o historico de execucoes
# dele e o registro que a RNF-014 pede ("mensal, registrado").
#
# ## Por que isto existe
#
# Backup que nunca foi restaurado e uma pasta grande, nao um backup. Os modos
# de falha que so aparecem aqui: base truncada pelo disco cheio, WAL aparado
# demais, permissao errada no diretorio, versao de Postgres que mudou debaixo
# do arquivo.
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/var/backups/na-regua}"
IMAGEM="${IMAGEM_POSTGRES:-postgres:17-alpine}"
# O volume do WAL arquivado, para o ensaio exercitar a recuperacao a ponto no
# tempo, e nao so o base backup. O nome sai do `name:` do compose de producao.
VOLUME_WAL="${VOLUME_WAL:-na-regua-prod_wal-archive}"

CONTAINER="naregua-restore-drill"
VOLUME_ENSAIO="naregua-restore-drill-$(date -u +%Y%m%d%H%M%S)"

# O backup e FISICO: papeis e bancos vem de dentro dele, nao da imagem. Entao
# quem confere precisa ser o superusuario de PRODUCAO — `postgres` pode nem
# existir neste cluster.
le_do_env() { grep -E "^$1=" .env.production 2>/dev/null | head -1 | cut -d= -f2- | tr -d '"'"'"'[:space:]'; }
USUARIO="${POSTGRES_USER:-$(le_do_env POSTGRES_USER)}"
BANCO="${POSTGRES_DB:-$(le_do_env POSTGRES_DB)}"
USUARIO="${USUARIO:-postgres}"
BANCO="${BANCO:-postgres}"

passo() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }

limpar() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  docker volume rm "$VOLUME_ENSAIO" >/dev/null 2>&1 || true
}
# Sai como sair — erro, sucesso ou Ctrl-C —, a maquina nao fica com sobra.
trap limpar EXIT

backup=$(ls -1d "${BACKUP_DIR}"/base-* 2>/dev/null | sort | tail -1 || true)
if [ -z "$backup" ]; then
  echo "Nenhum backup em ${BACKUP_DIR}. O ensaio falha de proposito: nao ha o que restaurar."
  exit 1
fi

passo "Ensaiando ${backup}"

docker volume create "$VOLUME_ENSAIO" >/dev/null

passo 'Desempacotando a base no volume descartavel'
# Dentro de um container, e nao no host: extrair como root no host deixaria os
# arquivos com dono errado e o Postgres recusaria subir por permissao — falha
# do ENSAIO, nao do backup.
docker run --rm \
  -v "$VOLUME_ENSAIO":/destino \
  -v "$backup":/origem:ro \
  "$IMAGEM" sh -c '
    set -e
    tar -xzf /origem/base.tar.gz -C /destino
    if [ -f /origem/pg_wal.tar.gz ]; then
      tar -xzf /origem/pg_wal.tar.gz -C /destino/pg_wal
    fi
    chown -R postgres:postgres /destino
    chmod 700 /destino
  '

passo 'Configurando a recuperacao'
# `recovery.signal` poe o Postgres em modo de recuperacao; o `restore_command`
# le o WAL arquivado. Sem alvo declarado, ele avanca ate o fim do que existir —
# que e exatamente a pergunta do RPO: "ate onde eu consigo voltar?".
docker run --rm \
  -v "$VOLUME_ENSAIO":/destino \
  "$IMAGEM" sh -c '
    set -e
    touch /destino/recovery.signal
    printf "restore_command = %s\n" "'"'"'cp /wal/%f %p'"'"'" >> /destino/postgresql.auto.conf
    chown postgres:postgres /destino/recovery.signal /destino/postgresql.auto.conf
  '

passo 'Lendo os limites do servidor de origem'
# A recuperacao aborta se algum destes limites for MENOR que o do servidor que
# gerou o WAL — e a producao sobe com `max_connections=200`, na linha de comando
# do compose, que nao vem dentro do backup. O ensaio falhou assim em novembro e
# dezembro de 2026 (NR-317). Os valores saem do proprio backup: se o compose
# mudar, o ensaio acompanha sozinho.
controle=$(docker run --rm -v "$VOLUME_ENSAIO":/dados:ro "$IMAGEM" pg_controldata /dados)
LIMITES=()
while IFS='|' read -r rotulo parametro; do
  valor=$(printf '%s\n' "$controle" | sed -n "s/^${rotulo} setting: *//p")
  if ! [[ "$valor" =~ ^[0-9]+$ ]]; then
    echo "O pg_controldata nao informou ${parametro}. A versao do Postgres mudou?"
    exit 1
  fi
  echo "${parametro}=${valor}"
  LIMITES+=(-c "${parametro}=${valor}")
done <<'ROTULOS'
max_connections|max_connections
max_worker_processes|max_worker_processes
max_wal_senders|max_wal_senders
max_prepared_xacts|max_prepared_transactions
max_locks_per_xact|max_locks_per_transaction
ROTULOS

passo 'Subindo o Postgres do ensaio'
docker run -d --name "$CONTAINER" \
  -v "$VOLUME_ENSAIO":/var/lib/postgresql/data \
  -v "${VOLUME_WAL}":/wal:ro \
  "$IMAGEM" postgres "${LIMITES[@]}" >/dev/null

desistir() {
  echo "$1 Log:"
  docker logs --tail 60 "$CONTAINER" 2>&1 || true
  exit 1
}

passo 'Esperando terminar a recuperacao'
# Aceitar conexao nao basta: durante a recuperacao o Postgres ja responde, so
# para leitura, com o WAL ainda por aplicar. `pg_is_in_recovery()` vira `f`
# quando ele aplicou tudo o que havia e abriu para escrita.
limite=$((SECONDS + ${ESPERA_S:-600}))
until [ "$(docker exec "$CONTAINER" psql -U "$USUARIO" -d "$BANCO" -tAc 'SELECT pg_is_in_recovery()' 2>/dev/null)" = f ]; do
  # Container que morreu nao volta: esperar o prazo so atrasa a noticia.
  if [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null)" != true ]; then
    desistir 'O Postgres restaurado parou no meio da recuperacao.'
  fi
  if [ "$SECONDS" -ge "$limite" ]; then
    desistir "A recuperacao nao terminou em ${ESPERA_S:-600}s."
  fi
  sleep 3
done
# A resposta a pergunta do RPO, no historico do workflow.
echo "ultima gravacao recuperada: $(docker exec "$CONTAINER" psql -U "$USUARIO" -d "$BANCO" -tAc \
  "SELECT coalesce(pg_last_xact_replay_timestamp()::text, 'nenhuma depois do backup base')")"

passo 'Conferindo o conteudo'
# Subir nao basta: um diretorio vazio tambem sobe. O ensaio so passa se o
# schema e os dados estiverem la.
consulta="
  SELECT
    (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public') AS tabelas,
    (SELECT count(*) FROM schema_migrations) AS migrations;
"
saida=$(docker exec "$CONTAINER" psql -U "$USUARIO" -d "$BANCO" -tA -c "$consulta" 2>&1) || {
  echo "A consulta de conferencia falhou: $saida"
  exit 1
}

tabelas=$(printf '%s' "$saida" | cut -d'|' -f1 | tr -d '[:space:]')
migrations=$(printf '%s' "$saida" | cut -d'|' -f2 | tr -d '[:space:]')
echo "tabelas em public: ${tabelas} · migrations aplicadas: ${migrations}"

if [ "${tabelas:-0}" -lt 10 ] || [ "${migrations:-0}" -lt 1 ]; then
  echo 'Restaurou, mas veio vazio demais para ser o banco de producao.'
  exit 1
fi

passo "Ensaio OK — ${backup} restaura e responde"
