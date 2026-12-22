# Tira dado de pessoa de um log antes de ele ir para um lugar publico — NR-270.
#
# O repositorio e publico, e a saida do GitHub Actions tambem. O log do servidor
# e feito para quem opera: a busca de um cliente leva o nome na URL, e um erro do
# Postgres imprime o valor da linha que falhou. Uso:
#
#   docker logs naregua-api 2>&1 | sed -E -f infra/mascarar-log.sed
#
# Aqui so se MASCARA: nenhuma linha some, para o diagnostico continuar servindo.

# Postgres: estas linhas carregam o comando e os valores. A continuacao de um
# comando de varias linhas comeca com tabulacao.
s/(DETAIL|STATEMENT|CONTEXT|QUERY|PARAMETERS):  .*/\1:  (omitido)/
s/^(([0-9T:.Z-]+ )?)\t.*/\1\t(omitido)/
s/(invalid input [^:]*: )\\?"[^"\\]*\\?"/\1***/g
s/(Key \([^)]*\)=)\([^)]*\)/\1(***)/g
s/(params: ).*/\1***/

# O que vem depois do ? numa URL: busca, codigo de convite, token de senha.
s/([?&][A-Za-z0-9_.%-]+=)[^&" ]*/\1***/g

# Credencial em cabecalho.
s/(Bearer|Basic) [A-Za-z0-9._~+/=-]+/\1 ***/g

# Endereco de quem acessou.
s/("(remoteAddress|remote_ip|client_ip)":")[^"]*"/\1***"/g
s/("(X-Forwarded-For|X-Real-Ip)":\[?")[^"]*"/\1***"/gI

# E-mail, CPF, CNPJ e telefone, com ou sem pontuacao.
s/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/***@***/g
s/\b[0-9]{3}\.[0-9]{3}\.[0-9]{3}-[0-9]{2}\b/***CPF***/g
s/\b[0-9]{2}\.[0-9]{3}\.[0-9]{3}\/[0-9]{4}-[0-9]{2}\b/***CNPJ***/g
# O caractere antes nao pode ser letra, digito nem hifen: um pedaco de uuid
# tambem parece telefone.
s/(^|[^0-9A-Za-z-])(\+?55 ?)?\(?[1-9][0-9]\)? ?9[0-9]{4}[- ][0-9]{4}\b/\1***telefone***/g
s/(^|[^0-9A-Za-z-])(55[1-9][0-9]9?[0-9]{8}|[0-9]{14}|[0-9]{11})\b/\1***numero***/g
