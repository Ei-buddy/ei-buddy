import { describe, expect, it } from 'vitest'
import { agentMessageInputSchema, agentReplySchema } from './message.js'

describe('mensagem ao assistente', () => {
  it('aceita texto e apara as bordas', () => {
    expect(agentMessageInputSchema.parse({ text: '  quanto vendi hoje?  ' }).text).toBe(
      'quanto vendi hoje?',
    )
  })

  it.each(['', '   ', { text: '' }])('recusa vazio (%j)', (entrada) => {
    expect(agentMessageInputSchema.safeParse(entrada).success).toBe(false)
  })

  it('recusa campo extra', () => {
    expect(agentMessageInputSchema.safeParse({ text: 'oi', canal: 'whatsapp' }).success).toBe(false)
  })

  it('aceita so imagem', () => {
    const r = agentMessageInputSchema.parse({
      image: { mimeType: 'image/jpeg', dataBase64: 'aGVsbG8=' },
    })
    expect(r.text).toBeUndefined()
    expect(r.image?.mimeType).toBe('image/jpeg')
  })

  it('aceita texto e imagem juntos', () => {
    const r = agentMessageInputSchema.parse({
      text: 'no pix',
      image: { mimeType: 'image/png', dataBase64: 'aGVsbG8=' },
    })
    expect(r.text).toBe('no pix')
    expect(r.image?.mimeType).toBe('image/png')
  })

  it('recusa sem texto nem imagem', () => {
    expect(agentMessageInputSchema.safeParse({}).success).toBe(false)
  })

  it('recusa texto vazio sem imagem', () => {
    expect(agentMessageInputSchema.safeParse({ text: '   ' }).success).toBe(false)
  })

  it('recusa mime invalido', () => {
    expect(
      agentMessageInputSchema.safeParse({
        image: { mimeType: 'image/gif', dataBase64: 'aGVsbG8=' },
      }).success,
    ).toBe(false)
  })

  it('o toque no botao diz a qual proposta responde; aplicativo antigo nao diz — TRI-032', () => {
    const texto = 'Sim, pode confirmar.'
    expect(
      agentMessageInputSchema.parse({ text: texto, confirmationId: 'conf-1' }).confirmationId,
    ).toBe('conf-1')
    expect(agentMessageInputSchema.parse({ text: texto }).confirmationId).toBeUndefined()
    expect(agentMessageInputSchema.safeParse({ confirmationId: 'conf-1' }).success).toBe(false)
    expect(agentMessageInputSchema.safeParse({ text: texto, confirmationId: ' ' }).success).toBe(
      false,
    )
  })

  it('a tela diz qual proposta mostra; nenhuma e diferente de nao dizer — TRI-093', () => {
    const shown = (visibleConfirmationId?: unknown) =>
      agentMessageInputSchema.safeParse({ text: 'pode', visibleConfirmationId })
    expect(shown('conf-1').data?.visibleConfirmationId).toBe('conf-1')
    expect(shown(null).data?.visibleConfirmationId).toBeNull()
    expect(shown().data).toEqual({ text: 'pode' })
    expect([shown(' ').success, shown('x'.repeat(101)).success]).toEqual([false, false])
  })

  it('aceita resposta com confirmacao opcional', () => {
    const r = agentReplySchema.parse({
      kind: 'confirmation',
      text: 'Confirma a venda?',
      confirmationId: 'conf-1',
    })
    expect(r.confirmationId).toBe('conf-1')
  })
})
