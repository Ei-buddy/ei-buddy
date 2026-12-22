#!/usr/bin/env bash
# Instala o app num simulador de iPhone, abre e confere que continua de pe.
#
#   abrir-no-iphone.sh <EiBuddy.app> <pasta-da-prova>
#
# O simulador nao deixa ler os botoes da tela sem um projeto de teste a parte.
# Aqui a prova e o processo vivo depois de 20 s e a foto da tela na pasta.
set -euo pipefail

PACOTE="$1"
PROVA="$2"
APP=br.com.eibuddy.app
mkdir -p "$PROVA"

aparelho=$(xcrun simctl list devices available --json | python3 -c '
import json, sys
todos = [a for r, l in json.load(sys.stdin)["devices"].items() if "iOS" in r for a in l]
print(next(a["udid"] for a in reversed(todos) if a["name"].startswith("iPhone")))')
trap 'xcrun simctl shutdown "$aparelho" > /dev/null 2>&1 || true' EXIT

xcrun simctl boot "$aparelho"
xcrun simctl bootstatus "$aparelho" -b
xcrun simctl install "$aparelho" "$PACOTE"
xcrun simctl launch "$aparelho" "$APP"
sleep 20
xcrun simctl io "$aparelho" screenshot "$PROVA/abertura.png"
xcrun simctl spawn "$aparelho" log show --last 2m --style compact \
  --predicate 'process == "EiBuddy"' > "$PROVA/registro.txt" || true

if ! xcrun simctl spawn "$aparelho" launchctl list | grep -q "$APP"; then
  echo '::error::O app fechou sozinho ao abrir.'
  tail -n 60 "$PROVA/registro.txt"
  exit 1
fi
echo 'O app abriu e continua em execucao.'
