import { describe, expect, it, vi } from 'vitest'
import { criarAvisoDeChamado } from './aviso-de-chamado.js'

/** O e-mail de chamado novo — DEC-029, NR-220. */

const CHAMADO = {
  companyId: 'loja-1',
  ticketId: 'ch-1',
  protocol: '2026-0007',
  subject: 'A nota nao sai',
  category: 'tecnico',
  authorName: 'Dona Marina',
  body: 'Da erro de CSC ao emitir.',
}

function montar(destinatarios: { nome: string; email: string }[], loja: string | null) {
  const enviados: { to: string; subject: string; text: string }[] = []
  const send = vi.fn(async (m: { to: string; subject: string; text: string }) => {
    if (m.to === 'quebra@x.local') throw new Error('SMTP recusou')
    enviados.push(m)
  })
  const aviso = criarAvisoDeChamado({
    email: { send },
    diretorio: { destinatarios: async () => destinatarios, nomeDaLoja: async () => loja },
    webUrl: 'https://app.eibuddy.com.br',
  })
  return { aviso, enviados, send }
}

describe('aviso de chamado novo', () => {
  it('um e-mail por Super Admin, com loja, protocolo, categoria, mensagem e o link', async () => {
    const { aviso, enviados } = montar(
      [
        { nome: 'Ana', email: 'ana@x.local' },
        { nome: 'Bruno', email: 'bruno@x.local' },
      ],
      'Mercadinho da Ana',
    )
    await aviso.chamadoAberto(CHAMADO)

    expect(enviados.map((e) => e.to)).toEqual(['ana@x.local', 'bruno@x.local'])
    expect(enviados[0]?.subject).toBe('Novo chamado 2026-0007 — Mercadinho da Ana: A nota nao sai')
    const texto = enviados[0]?.text ?? ''
    expect(texto).toContain('Mercadinho da Ana abriu um chamado de suporte.')
    expect(texto).toContain('Categoria: Técnico')
    expect(texto).toContain('Quem escreveu: Dona Marina')
    expect(texto).toContain('Da erro de CSC ao emitir.')
    expect(texto).toContain('https://app.eibuddy.com.br/app/plataforma/chamados')
  })

  it('um envio que falha nao impede os outros', async () => {
    const { aviso, enviados, send } = montar(
      [
        { nome: 'Quebra', email: 'quebra@x.local' },
        { nome: 'Ana', email: 'ana@x.local' },
      ],
      'Loja',
    )
    await expect(aviso.chamadoAberto(CHAMADO)).resolves.toBeUndefined()
    expect(send).toHaveBeenCalledTimes(2)
    expect(enviados.map((e) => e.to)).toEqual(['ana@x.local'])
  })

  it('sem Super Admin, nao envia nada; loja sem nome vira "Uma loja"', async () => {
    const vazio = montar([], 'Loja')
    await vazio.aviso.chamadoAberto(CHAMADO)
    expect(vazio.send).not.toHaveBeenCalled()

    const semNome = montar([{ nome: 'Ana', email: 'ana@x.local' }], null)
    await semNome.aviso.chamadoAberto(CHAMADO)
    expect(semNome.enviados[0]?.subject).toContain('Uma loja')
  })

  /*
   * NR-252: o caso de uso engole a falha do aviso, entao o log e o unico lugar
   * que diz se o e-mail saiu — e nenhuma linha leva endereco.
   */
  describe('o que fica no log', () => {
    function capturar() {
      const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const linhas = () =>
        [...info.mock.calls, ...warn.mock.calls].map((c) => JSON.parse(String(c[0])))
      const soltar = () => {
        info.mockRestore()
        warn.mockRestore()
      }
      return { linhas, soltar }
    }

    it('quantos Super Admins receberam e quantos envios falharam, sem os enderecos', async () => {
      const log = capturar()
      const { aviso } = montar(
        [
          { nome: 'Quebra', email: 'quebra@x.local' },
          { nome: 'Ana', email: 'ana@x.local' },
        ],
        'Loja',
      )
      await aviso.chamadoAberto(CHAMADO)

      expect(log.linhas()).toEqual([
        {
          level: 30,
          msg: 'aviso de chamado novo',
          protocolo: '2026-0007',
          destinatarios: 2,
          falhas: 1,
        },
      ])
      expect(JSON.stringify(log.linhas())).not.toContain('@x.local')
      log.soltar()
    })

    it('sem Super Admin ativo, um aviso no log em vez de silencio', async () => {
      const log = capturar()
      await montar([], 'Loja').aviso.chamadoAberto(CHAMADO)

      expect(log.linhas()).toEqual([
        {
          level: 40,
          msg: 'aviso de chamado novo sem destinatario: nenhum Super Admin ativo',
          protocolo: '2026-0007',
        },
      ])
      log.soltar()
    })

    it('banco fora: o motivo vai para o log e o chamado segue', async () => {
      const log = capturar()
      const aviso = criarAvisoDeChamado({
        email: { send: vi.fn() },
        diretorio: {
          destinatarios: async () => {
            throw new Error('connect ECONNREFUSED 127.0.0.1:5432')
          },
          nomeDaLoja: async () => 'Loja',
        },
        webUrl: 'https://app.eibuddy.com.br',
      })

      await expect(aviso.chamadoAberto(CHAMADO)).resolves.toBeUndefined()
      expect(log.linhas()).toEqual([
        {
          level: 40,
          msg: 'aviso de chamado novo falhou',
          protocolo: '2026-0007',
          motivo: 'connect ECONNREFUSED 127.0.0.1:5432',
        },
      ])
      log.soltar()
    })
  })
})
