'use client'

import { useRef, useState } from 'react'
import { IconUpload } from '@/components/Icons'
import { Button } from '@/components/ui/Button'
import { LADO_DA_FOTO, reduzirImagem, TIPOS_DE_FOTO } from '@/lib/arquivos-api'
import styles from './arquivos.module.css'
import FotoDoProduto from './FotoDoProduto'

/**
 * A foto no formulario: a que o produto ja tem, uma nova que ainda nao subiu, ou
 * nenhuma. A nova so e enviada ao salvar — quem desiste do cadastro nao deixa
 * arquivo no servidor.
 */
export type FotoEscolhida =
  | { readonly tipo: 'nenhuma' }
  | { readonly tipo: 'atual'; readonly id: string }
  | {
      readonly tipo: 'nova'
      readonly conteudo: Blob
      readonly nome: string
      /** Endereco local da imagem, so para mostra-la aqui. */
      readonly previa: string
    }

export default function CampoDaFoto({
  foto,
  onChange,
}: {
  foto: FotoEscolhida
  onChange: (foto: FotoEscolhida) => void
}) {
  const seletor = useRef<HTMLInputElement>(null)
  const [erro, setErro] = useState<string | null>(null)

  function mudar(nova: FotoEscolhida) {
    if (foto.tipo === 'nova') URL.revokeObjectURL(foto.previa)
    onChange(nova)
  }

  async function escolher(evento: React.ChangeEvent<HTMLInputElement>) {
    const arquivo = evento.target.files?.[0]
    /* Sem limpar, escolher o MESMO arquivo de novo nao dispara nada. */
    evento.target.value = ''
    if (arquivo === undefined) return

    const conteudo = await reduzirImagem(arquivo, LADO_DA_FOTO)
    if (conteudo === null) {
      setErro('Não deu para abrir esta imagem. Use uma foto JPG, PNG ou WebP.')
      return
    }
    setErro(null)
    mudar({
      tipo: 'nova',
      conteudo,
      nome: arquivo.name,
      previa: URL.createObjectURL(conteudo),
    })
  }

  const temFoto = foto.tipo !== 'nenhuma'

  return (
    <div className={styles.campoFoto}>
      <span className={styles.previa}>
        {foto.tipo === 'nova' ? (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={foto.previa} alt="Foto escolhida" className={styles.miniatura} />
        ) : (
          <FotoDoProduto fotoId={foto.tipo === 'atual' ? foto.id : null} icone={34} />
        )}
      </span>

      <div className={styles.acoes}>
        <div className={styles.botoes}>
          <Button type="button" variant="secondary" onClick={() => seletor.current?.click()}>
            <IconUpload size={16} />
            {temFoto ? 'Trocar foto' : 'Escolher foto'}
          </Button>
          {temFoto ? (
            <Button type="button" variant="ghost" onClick={() => mudar({ tipo: 'nenhuma' })}>
              Tirar foto
            </Button>
          ) : null}
        </div>
        <p className={styles.dica}>
          Opcional. Aparece no catálogo e no PDV, para achar o produto pelo olho.
        </p>
        {erro !== null ? (
          <p className={styles.erro} role="alert">
            {erro}
          </p>
        ) : null}
      </div>

      <input
        ref={seletor}
        type="file"
        accept={TIPOS_DE_FOTO}
        hidden
        aria-label="Foto do produto"
        onChange={(e) => void escolher(e)}
      />
    </div>
  )
}
