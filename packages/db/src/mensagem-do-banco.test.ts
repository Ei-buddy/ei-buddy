import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { mensagemDoBanco } from './mensagem-do-banco.js'

/** As frases das funcoes SQL chegam a tela com acento — NR-277. */

const recusas = (arquivo: string) =>
  [
    ...readFileSync(new URL(`./migrations/${arquivo}`, import.meta.url), 'utf8').matchAll(
      /RAISE EXCEPTION '([^']+)'/g,
    ),
  ].map((m) => m[1] ?? '')

/* Quem usa o sistema nao ve estas: as do cupom ficam no servidor, a de Super
   Admin ja foi barrada em `core`, e a da decisao e erro de programa. */
const NAO_VAO_PARA_A_TELA = /[Cc]upom|Super Admin|^Decisao/

describe('mensagemDoBanco', () => {
  it.each(['0009_conexao_entre_usuarios.sql', '0014_conta_de_parceiro_e_cupons.sql'])(
    'toda recusa de %s que chega a tela tem acento',
    (arquivo) => {
      const visiveis = recusas(arquivo).filter((frase) => !NAO_VAO_PARA_A_TELA.test(frase))
      expect(visiveis.length).toBeGreaterThan(4)
      for (const frase of visiveis) {
        expect(mensagemDoBanco(frase)).not.toMatch(
          /\b(nao|ja|voce|possivel|obrigatoria|propria|conexao|so)\b/i,
        )
      }
    },
  )

  it('frase desconhecida passa como veio', () => {
    expect(mensagemDoBanco('Este pedido expirou.')).toBe('Este pedido expirou.')
  })
})
