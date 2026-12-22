import type { AmbienteFiscal } from '@na-regua/contracts'
import { AVISO_DE_HOMOLOGACAO } from '@/lib/ambiente-fiscal'
import styles from './vendas.module.css'

/**
 * "Esta nota nao vale" — NR-264.
 *
 * Em homologacao a SEFAZ autoriza, da chave e PDF, e o documento e so um
 * teste. Sem este aviso, a tela diria "NFC-e 12 emitida" e o lojista
 * entregaria ao cliente uma nota que nao existe para o fisco.
 */
export default function AvisoDeHomologacao({
  ambiente,
}: {
  ambiente: AmbienteFiscal | null | undefined
}) {
  if (ambiente !== 'homologacao') return null
  return (
    <p className={styles.homologacao} role="note">
      {AVISO_DE_HOMOLOGACAO}
    </p>
  )
}
