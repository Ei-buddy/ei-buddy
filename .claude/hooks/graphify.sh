#!/bin/bash
# Repassa o hook do Claude Code para o graphify, que lembra o agente de
# consultar o grafo (`graphify query`) antes de sair lendo e buscando arquivo.
#
# O graphify e opcional: quem nao instalou (`uv tool install graphifyy`) ou a
# sessao na nuvem nao tem o comando, e sem este desvio cada Read, Grep, Glob e
# Bash mostraria um "command not found". Sem `graphify-out/graph.json` ele
# tambem nao faz nada.
#
# Uso: graphify.sh <search|read|compact> — o JSON do hook chega pelo stdin.
#
# `graphify claude install` reescreve os hooks em `.claude/settings.json`
# chamando o `graphify` direto. Se alguem rodar de novo, volte para este script.

command -v graphify >/dev/null 2>&1 || exit 0
exec graphify hook-guard "$@"
