import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const FILTRO = fileURLToPath(new URL('../infra/mascarar-log.sed', import.meta.url))
const DIAGNOSTICO = fileURLToPath(
  new URL('../.github/workflows/diagnostico-vps.yml', import.meta.url),
)

const mascarar = (texto) =>
  execFileSync('sed', ['-E', '-f', FILTRO], { input: `${texto}\n`, encoding: 'utf8' }).slice(0, -1)

test('o nome buscado e o token da URL nao saem; o caminho fica', () => {
  assert.equal(
    mascarar('"url":"/clientes?busca=Maria%20Souza&page=1","host":"api"'),
    '"url":"/clientes?busca=***&page=***","host":"api"',
  )
  assert.equal(mascarar('GET /redefinir?token=abc.def-123 200'), 'GET /redefinir?token=*** 200')
})

test('o erro do Postgres fica, o valor da linha nao', () => {
  const log = [
    '2026-12-22 03:10:02.303 UTC [26] ERROR:  duplicate key value violates unique constraint "users_email"',
    '2026-12-22 03:10:02.303 UTC [26] DETAIL:  Key (email)=(maria@loja.com.br) already exists.',
    "2026-12-22 03:10:02.303 UTC [26] STATEMENT:  INSERT INTO customers (name) VALUES ('Maria')",
    "\tWHERE name = 'Maria'",
    '2026-12-22 03:10:03.000 UTC [26] ERROR:  invalid input syntax for type uuid: "Maria"',
  ].join('\n')
  const saida = mascarar(log)
  assert.doesNotMatch(saida, /maria/i)
  assert.match(saida, /unique constraint "users_email"/)
  assert.match(saida, /invalid input syntax for type uuid: \*\*\*/)
  assert.equal(saida.split('\n').length, 5)
})

test('valor dentro do erro que a api registra', () => {
  const saida = mascarar(
    String.raw`{"level":50,"err":{"detail":"Key (document)=(529.982.247-25) already exists.","message":"invalid input syntax for type uuid: \"Maria\""}}`,
  )
  assert.doesNotMatch(saida, /529|Maria/)
  assert.match(saida, /Key \(document\)=\(\*\*\*\)/)
  assert.doesNotMatch(mascarar('Failed query: select 1 params: Maria,42'), /Maria/)
})

test('e-mail, documento, telefone, endereco e credencial', () => {
  for (const [entrada, proibido] of [
    ['enviado a maria.souza+x@loja.com.br ok', /maria|loja/],
    ['cpf 529.982.247-25 e 52998224725', /529/],
    ['cnpj 11.222.333/0001-81 e 11222333000181', /222/],
    ['fone (51) 99876-5432, +55 51 99876-5432 e 5551998765432', /9876/],
    ['"remoteAddress":"203.0.113.7","remotePort":1', /203/],
    ['"X-Forwarded-For":["203.0.113.7"]', /203/],
    ['authorization: Bearer aaa.bbb-ccc', /aaa|bbb/],
  ]) {
    assert.doesNotMatch(mascarar(entrada), proibido, entrada)
  }
})

test('o que serve ao diagnostico passa intacto', () => {
  for (const linha of [
    '{"level":30,"time":1797910814082,"reqId":"73736f74-6791-46d8-b354-56c3890272b7","res":{"statusCode":200},"responseTime":24.22}',
    'eibuddy-api:ea46cfff  1.41GB  8 minutes ago',
    'node --import file:///app/node_modules/.pnpm/tsx@4.23.15/node_modules/tsx/dist/preflight.cjs',
    'cpu some avg10=9.89 avg60=6.86 avg300=11.70 total=9807740476',
    '"reqId":"c4599926-1234-4889-aa3f-91bfea3cc2b3"',
    '"reqId":"0b9f2f1e-1234-4889-aa3f-551998765432"',
    'base-20261222T031001Z',
    '/dev/mapper/ubuntu--vg-lv--1   52G   22G   29G  43% /',
    '1:M 22 Dec 2026 02:40:55.647 * Background saving terminated with success',
  ]) {
    assert.equal(mascarar(linha), linha)
  }
})

// O filtro so vale se todo log do diagnostico passar por ele.
test('o diagnostico manda toda a saida pelo filtro', () => {
  const passo = readFileSync(DIAGNOSTICO, 'utf8')
  assert.match(passo, /set -o pipefail/)
  assert.match(passo, /bash -s" <<'DIAGNOSTICO' \| sed -E -f infra\/mascarar-log\.sed/)
})
