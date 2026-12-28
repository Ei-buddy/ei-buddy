import type { AnnouncedPolicyChange } from '@na-regua/contracts'
import { ANNOUNCED_CHANGE_ANCHOR, effectiveDateOf } from '@/lib/legal'
import styles from './legal.module.css'

/**
 * O quadro que diz, no topo da politica, o que vai mudar e quando — NR-415.
 *
 * O link do aviso traz para ca. Sem ele, a pagina so mostraria o texto que ainda vale,
 * e quem veio ver a mudanca nao a acharia.
 */
export default function AnnouncedChange({ change }: { change: AnnouncedPolicyChange | null }) {
  if (change === null) return null
  const date = effectiveDateOf(change.version)

  return (
    <section
      id={ANNOUNCED_CHANGE_ANCHOR}
      className={styles.announced}
      aria-labelledby="mudanca-anunciada-titulo"
    >
      <h2 id="mudanca-anunciada-titulo">O que muda em {date}</h2>
      <p>{change.summary}</p>
      <ul>
        {change.details.map((detail) => (
          <li key={detail}>{detail}</li>
        ))}
      </ul>
      <p>
        <strong>Até lá, continua valendo o texto abaixo.</strong>
      </p>
    </section>
  )
}
