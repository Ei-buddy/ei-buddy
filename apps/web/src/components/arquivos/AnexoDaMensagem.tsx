import { IconUpload } from '@/components/Icons'
import type { Arquivo } from '@/lib/arquivos-api'
import styles from './arquivos.module.css'

/**
 * O anexo na conversa do chamado: a imagem aparece, o PDF baixa — NR-285.
 *
 * `url` vem de quem usa porque a loja e a plataforma abrem por enderecos
 * diferentes: a loja so ve o que e dela.
 */
export default function AnexoDaMensagem({ anexo, url }: { anexo: Arquivo; url: string }) {
  const imagem = anexo.contentType.startsWith('image/')
  return (
    <a
      href={url}
      className={styles.anexo}
      {...(imagem ? { target: '_blank', rel: 'noopener noreferrer' } : { download: true })}
    >
      {imagem ? (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img src={url} alt={`Anexo: ${anexo.fileName}`} className={styles.anexoImagem} />
      ) : (
        <>
          <IconUpload size={13} />
          <span className={styles.nome}>{anexo.fileName}</span>
        </>
      )}
    </a>
  )
}
