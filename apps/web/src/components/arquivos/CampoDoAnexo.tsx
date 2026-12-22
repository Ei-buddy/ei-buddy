'use client'

import { useRef } from 'react'
import { IconClose, IconUpload } from '@/components/Icons'
import { Button } from '@/components/ui/Button'
import { enviarArquivo, prepararAnexo, TIPOS_DE_ANEXO } from '@/lib/arquivos-api'
import type { Resultado } from '@/lib/http'
import styles from './arquivos.module.css'

/** O anexo de uma mensagem do chamado — NR-285. So sobe ao enviar a mensagem. */
export default function CampoDoAnexo({
  anexo,
  onChange,
  desabilitado,
}: {
  anexo: File | null
  onChange: (anexo: File | null) => void
  desabilitado: boolean
}) {
  const seletor = useRef<HTMLInputElement>(null)

  return (
    <span className={styles.escolhido}>
      {anexo === null ? (
        <Button
          type="button"
          variant="secondary"
          disabled={desabilitado}
          onClick={() => seletor.current?.click()}
        >
          <IconUpload size={16} />
          Anexar print ou PDF
        </Button>
      ) : (
        <>
          <IconUpload size={14} />
          <span className={styles.nome}>{anexo.name}</span>
          <button
            type="button"
            className={styles.tirar}
            disabled={desabilitado}
            onClick={() => onChange(null)}
            aria-label={`Tirar o anexo ${anexo.name}`}
          >
            <IconClose size={15} />
          </button>
        </>
      )}
      <input
        ref={seletor}
        type="file"
        accept={TIPOS_DE_ANEXO}
        hidden
        aria-label="Anexo do chamado"
        onChange={(e) => {
          onChange(e.target.files?.[0] ?? null)
          e.target.value = ''
        }}
      />
    </span>
  )
}

/** Sobe o anexo escolhido, e devolve o id para citar na mensagem. */
export async function enviarAnexo(anexo: File | null): Promise<Resultado<string | null>> {
  if (anexo === null) return { ok: true, dados: null }
  const r = await enviarArquivo('ticket', await prepararAnexo(anexo), anexo.name)
  return r.ok ? { ok: true, dados: r.dados.id } : r
}
