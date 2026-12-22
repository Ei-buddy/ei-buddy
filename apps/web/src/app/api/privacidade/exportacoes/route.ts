import { encaminharArquivo } from '@/lib/bff'

/**
 * Exportacao completa — NR-086, NR-284, RF-125, RF-126. Devolve o `.zip`.
 *
 * `POST` porque a exportacao GRAVA uma linha na trilha de auditoria. Com `GET`,
 * um pre-carregador de navegador dispararia exportacoes da base inteira sem
 * ninguem clicar.
 */
export async function POST() {
  return encaminharArquivo('/privacidade/exportacoes', 'POST')
}
