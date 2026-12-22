import { describe, expect, it, vi } from 'vitest'

const enviar = vi.fn()
const verificar = vi.fn()

vi.mock('nodemailer', () => ({
  default: { createTransport: vi.fn(() => ({ sendMail: enviar, verify: verificar })) },
}))

const { criarEmailSmtp } = await import('./email-smtp.js')
const { criarEmailEmLog } = await import('./email-em-log.js')

/* O que o nodemailer devolve quando o servidor aceita (`SentMessageInfo`). */
const ACEITO = {
  messageId: '<id@local>',
  accepted: ['a@b.local'],
  rejected: [],
  response: '250 2.0.0 OK  1796138991 gsmtp',
}

const CONFIG = {
  host: 'smtp.local',
  port: 587,
  secure: false,
  from: 'EiBuddy <nao-responda@local>',
}

describe('e-mail por SMTP — NR-014', () => {
  it('envia com o remetente da configuracao', async () => {
    enviar.mockResolvedValueOnce(ACEITO)

    await criarEmailSmtp(CONFIG).send({ to: 'a@b.local', subject: 'Assunto', text: 'Corpo' })

    expect(enviar).toHaveBeenCalledWith(
      expect.objectContaining({ from: CONFIG.from, to: 'a@b.local' }),
    )
  })

  /*
   * NR-250: sem esta linha, o envio aceito e o que nunca aconteceu eram o mesmo
   * silencio no log, e "nao chegou" nao se separava de "caiu no spam".
   */
  it('registra o aceite do servidor, sem o endereco', async () => {
    enviar.mockResolvedValueOnce(ACEITO)
    const log = vi.spyOn(console, 'info').mockImplementation(() => undefined)

    await criarEmailSmtp(CONFIG).send({ to: 'a@b.local', subject: 'Assunto', text: 'Corpo' })

    expect(log).toHaveBeenCalledTimes(1)
    const linha = String(log.mock.calls[0]?.[0])
    expect(JSON.parse(linha)).toEqual({
      level: 30,
      msg: 'e-mail entregue ao servidor SMTP',
      assunto: 'Assunto',
      aceitos: 1,
      recusados: 0,
      resposta: '250 2.0.0 OK  1796138991 gsmtp',
    })
    expect(linha).not.toContain('a@b.local')
    log.mockRestore()
  })

  /*
   * Quem chama e `requestPasswordReset`, que responde a MESMA coisa com ou sem
   * conta (RF-120). Deixar a excecao subir faria o endpoint responder 500
   * quando o e-mail existe e 200 quando nao existe — e essa diferenca e
   * exatamente o que a regra existe para esconder.
   */
  it('falha de envio nao propaga', async () => {
    enviar.mockRejectedValueOnce(new Error('conexao recusada'))

    await expect(
      criarEmailSmtp(CONFIG).send({ to: 'a@b.local', subject: 'Assunto', text: 'Corpo' }),
    ).resolves.toBeUndefined()
  })

  /*
   * NR-259: o aviso de chamado contava "0 falhas" com o Gmail recusando a
   * senha, porque `send` engole. `enviarOuFalhar` lanca — e registra o motivo
   * do mesmo jeito, sem o endereco.
   */
  it('enviarOuFalhar propaga a recusa e registra o motivo sem o endereco', async () => {
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    enviar.mockRejectedValueOnce(new Error('535-5.7.8 Username and Password not accepted'))

    await expect(
      criarEmailSmtp(CONFIG).enviarOuFalhar({ to: 'a@b.local', subject: 'Chamado', text: 'x' }),
    ).rejects.toThrow(/535/)

    const linha = String(aviso.mock.calls.at(-1)?.[0])
    expect(JSON.parse(linha)).toMatchObject({
      msg: 'envio de e-mail falhou',
      assunto: 'Chamado',
      motivo: expect.stringMatching(/535/),
    })
    expect(linha).not.toContain('a@b.local')
    aviso.mockRestore()
  })

  it('enviarOuFalhar que sai resolve e registra o aceite', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    enviar.mockResolvedValueOnce(ACEITO)

    await expect(
      criarEmailSmtp(CONFIG).enviarOuFalhar({ to: 'a@b.local', subject: 'Chamado', text: 'x' }),
    ).resolves.toBeUndefined()
    expect(String(info.mock.calls.at(-1)?.[0])).toContain('e-mail entregue ao servidor SMTP')
    info.mockRestore()
  })

  /* Achado do QA: o teste NAO engole a falha — o motivo e o diagnostico. */
  it('o envio de teste devolve o motivo da recusa do servidor', async () => {
    enviar.mockRejectedValueOnce(new Error('535-5.7.8 Username and Password not accepted'))
    const email = criarEmailSmtp(CONFIG)
    expect(email.mode).toBe('smtp')
    expect(await email.test('eu@loja.local')).toEqual({
      ok: false,
      reason: '535-5.7.8 Username and Password not accepted',
    })
  })

  it('o envio de teste que sai responde ok', async () => {
    enviar.mockResolvedValueOnce(ACEITO)
    expect(await criarEmailSmtp(CONFIG).test('eu@loja.local')).toEqual({ ok: true })
    expect(enviar).toHaveBeenLastCalledWith(
      expect.objectContaining({ to: 'eu@loja.local', subject: 'Teste de e-mail do EiBuddy' }),
    )
  })
})

describe('e-mail so no log — achado do QA', () => {
  it('o teste diz que nada sai e o que falta configurar', async () => {
    const email = criarEmailEmLog(true)
    expect(email.mode).toBe('log')
    const r = await email.test('eu@loja.local')
    expect(r.ok).toBe(false)
    expect(!r.ok && r.reason).toMatch(/SMTP_PASSWORD/)
  })
})

describe('e-mail so no log — quem conta falhas (NR-259)', () => {
  const m = { to: 'a@b.local', subject: 'Chamado', text: 'x' }

  it('em producao, enviarOuFalhar conta como falha: nada saiu', async () => {
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await expect(criarEmailEmLog(true).enviarOuFalhar(m)).rejects.toThrow(/sem SMTP/)
    await expect(criarEmailEmLog(true).send(m)).resolves.toBeUndefined()
    aviso.mockRestore()
  })

  it('fora de producao o log e o envio: nao falha', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    await expect(criarEmailEmLog(false).enviarOuFalhar(m)).resolves.toBeUndefined()
    info.mockRestore()
  })
})

describe('conferir o login sem mandar e-mail — NR-263', () => {
  it('login aceito', async () => {
    enviar.mockClear()
    verificar.mockResolvedValueOnce(true)
    expect(await criarEmailSmtp(CONFIG).conferir()).toEqual({ ok: true })
    expect(enviar).not.toHaveBeenCalled()
  })

  it('login recusado devolve o motivo do servidor', async () => {
    verificar.mockRejectedValueOnce(new Error('535 Username and Password not accepted'))
    expect(await criarEmailSmtp(CONFIG).conferir()).toEqual({
      ok: false,
      reason: '535 Username and Password not accepted',
    })
  })
})
