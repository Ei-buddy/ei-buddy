import type { SubscriptionStatus } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'
import { avisoDoDia } from './aviso-do-dia.js'
import { avancar, type PoliticaDeAssinatura } from './estado.js'
import { hojeDaLoja } from '../dia-no-fuso.js'

/** Os prazos da QST-002: 16 dias de teste, aviso 6 antes, 8 de tolerancia e mais 6. */
const POLITICA: PoliticaDeAssinatura = {
  diasDeTeste: 16,
  diasDeAvisoDoFimDoTeste: 6,
  diasDeTolerancia: 8,
  diasDeAvisoDoBloqueio: 6,
}

const aviso = (
  status: SubscriptionStatus,
  hoje: string,
  datas: { fimDoTeste?: string; vencimento?: string } = {},
) =>
  avisoDoDia(
    {
      status,
      fimDoTeste: datas.fimDoTeste ?? null,
      proximoVencimento: datas.vencimento ?? null,
    },
    hoje,
    POLITICA,
  )

describe('teste gratis — RF-111', () => {
  it.each([
    ['2026-12-30', null],
    ['2026-12-31', { kind: 'trial_ending', date: '2027-01-06', daysLeft: 6 }],
    ['2027-01-06', { kind: 'trial_ending', date: '2027-01-06', daysLeft: 0 }],
  ])('teste ate 06/01, hoje %s', (hoje, esperado) => {
    expect(aviso('trial', hoje, { fimDoTeste: '2027-01-06' })).toEqual(esperado)
  })

  it('quem ja escolheu o plano e avisado da FATURA, e nao mandado escolher de novo', () => {
    expect(
      aviso('trial', '2027-01-02', { fimDoTeste: '2027-01-06', vencimento: '2027-01-06' }),
    ).toEqual({ kind: 'invoice_due', date: '2027-01-06', daysLeft: 4 })
  })
})

describe('mensalidade de quem esta em dia', () => {
  it('avisa antes de vencer, e nao o mes inteiro', () => {
    expect(aviso('active', '2027-01-10', { vencimento: '2027-02-06' })).toBeNull()
    expect(aviso('active', '2027-02-01', { vencimento: '2027-02-06' })).toMatchObject({
      kind: 'invoice_due',
      daysLeft: 5,
    })
  })
})

describe('atraso ate o bloqueio — RF-116, QST-002', () => {
  const vencimento = '2027-01-06'

  it.each([
    /* 8 dias de tolerancia: ate 14/01. */
    ['2027-01-07', 'overdue', 13],
    ['2027-01-14', 'overdue', 6],
    /* E mais 6 de aviso reforcado: ate 20/01. */
    ['2027-01-15', 'block_soon', 5],
    ['2027-01-20', 'block_soon', 0],
  ])('venceu em 06/01, hoje %s: %s', (hoje, kind, daysLeft) => {
    expect(aviso('overdue', hoje, { vencimento })).toEqual({ kind, date: '2027-01-20', daysLeft })
  })

  /* O aviso promete um dia, e a maquina de estados cumpre o MESMO dia. */
  it('bloqueia no dia seguinte ao que o aviso prometeu, nem antes nem depois', () => {
    const estado = { status: 'overdue' as const, fimDoTeste: null, proximoVencimento: vencimento }
    const em = (hoje: string) => avancar(estado, { tipo: 'tempo_passou', hoje }, POLITICA).status
    expect([em('2027-01-20'), em('2027-01-21')]).toEqual(['overdue', 'restricted'])
  })

  it('sem os dias de aviso do bloqueio, o fim da tolerancia e o limite', () => {
    const { diasDeAvisoDoBloqueio: _, ...semAviso } = POLITICA
    expect(
      avisoDoDia(
        { status: 'overdue', fimDoTeste: null, proximoVencimento: vencimento },
        '2027-01-14',
        semAviso,
      ),
    ).toEqual({ kind: 'overdue', date: '2027-01-14', daysLeft: 0 })
  })

  it('bloqueada diz que esta bloqueada; encerrada nao tem aviso', () => {
    expect(aviso('restricted', '2027-02-01', { vencimento })?.kind).toBe('restricted')
    expect(aviso('cancelled', '2027-02-01', { vencimento })).toBeNull()
  })
})

describe('hojeDaLoja', () => {
  it('as 22h de Brasilia ainda e hoje, embora em UTC ja seja amanha', () => {
    expect(hojeDaLoja(new Date('2027-01-07T01:00:00.000Z'))).toBe('2027-01-06')
    expect(hojeDaLoja(new Date('2027-01-07T03:00:00.000Z'))).toBe('2027-01-07')
  })
})
