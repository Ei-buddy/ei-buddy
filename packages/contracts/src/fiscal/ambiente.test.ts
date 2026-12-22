import { describe, expect, it } from 'vitest'
import { ambienteFiscalSchema, avisoDoAmbienteFiscal, rotuloDaNota } from './ambiente.js'

describe('ambiente fiscal — NR-264', () => {
  it('so aceita os dois valores de FISCAL_AMBIENTE', () => {
    expect(ambienteFiscalSchema.safeParse('homologacao').success).toBe(true)
    expect(ambienteFiscalSchema.safeParse('producao').success).toBe(true)
    expect(ambienteFiscalSchema.safeParse('teste').success).toBe(false)
  })

  it('a nota de homologacao e chamada de teste, a de producao nao', () => {
    expect(rotuloDaNota('NFC-e', 'homologacao')).toBe('NFC-e de teste')
    expect(rotuloDaNota('NFS-e', 'producao')).toBe('NFS-e')
    expect(rotuloDaNota('NFS-e', null)).toBe('NFS-e')
    expect(rotuloDaNota('NFS-e', undefined)).toBe('NFS-e')
  })

  it('Empresa: homologacao avisa que nada vale; producao cobra o CSC que falta', () => {
    expect(avisoDoAmbienteFiscal('homologacao', true)).toMatchObject({ atencao: true })
    expect(avisoDoAmbienteFiscal('homologacao', true).texto).toContain('sem valor fiscal')

    const semCsc = avisoDoAmbienteFiscal('producao', false)
    expect(semCsc.atencao).toBe(true)
    expect(semCsc.texto).toContain('falta o CSC de produção')

    const pronta = avisoDoAmbienteFiscal('producao', true)
    expect(pronta.atencao).toBe(false)
    expect(pronta.texto).not.toContain('CSC')
  })
})
