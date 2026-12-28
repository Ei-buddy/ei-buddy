import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  USAGE_EVENTS,
  usageEventNamesFrom,
  usageEventRecordSchema,
  type UsageEventRecord,
  type UsageJourney,
} from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'

/**
 * A lista dos eventos de uso e o texto da politica, presos um ao outro — NR-412,
 * FR-028. Evento ou campo novo reprova aqui ate a politica, e a versao dela,
 * dizerem que ele existe.
 */

const PAGE = fileURLToPath(new URL('../app/politica-de-privacidade/page.tsx', import.meta.url))

const policy = readFileSync(PAGE, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ')

const JOURNEY_TEXT: Record<UsageJourney, string> = {
  screens: 'registramos as telas abertas',
  first_sale: 'o cadastro e os primeiros passos',
  point_of_sale: 'a venda no caixa',
  customer_charge: 'a cobrança de cliente',
  invoice: 'a emissão de nota',
  buddy: 'a conversa com o Buddy',
  error: 'a tela de erro e o chamado aberto por ela',
}

const FIELD_TEXT: Record<keyof UsageEventRecord, string> = {
  name: 'o nome da ação',
  screen: 'a tela',
  platform: 'se foi no site ou no aplicativo',
  appVersion: 'a versão',
  occurredAt: 'a hora',
  companyId: 'os números internos da empresa e do usuário',
  userId: 'os números internos da empresa e do usuário',
}

describe('eventos de uso e politica de privacidade', () => {
  it.each(Object.entries(USAGE_EVENTS))('%s e de uma jornada que a politica cita', (_, event) => {
    expect(policy).toContain(JOURNEY_TEXT[event.journey])
  })

  it('cada campo que sai esta na frase que diz o que o registro leva', () => {
    const carried = /Cada registro leva só (.*?)\./.exec(policy)?.[1]
    const fields = Object.keys(usageEventRecordSchema.shape)

    expect(fields.toSorted()).toEqual(Object.keys(FIELD_TEXT).toSorted())
    for (const text of Object.values(FIELD_TEXT)) expect(carried).toContain(text)
  })

  it('antes do login, so o cadastro iniciado, como esta escrito', () => {
    expect(policy).toContain('só o início de um cadastro é registrado')
    expect(usageEventNamesFrom('anonymous')).toEqual(['signup_started'])
  })
})
