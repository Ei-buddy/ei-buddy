import { usePathname } from 'next/navigation'
import { useEffect, useRef } from 'react'
import type { UsageEventNameFrom } from '@na-regua/contracts/usage-catalog'
import { trackUsage } from '@/lib/usage-events'

/**
 * Registra o evento quando o que chama aparece, uma vez por `occurrence`.
 *
 * A memoria do que ja foi registrado existe porque o React pode rodar o efeito
 * duas vezes para a mesma abertura.
 */
export function useTrackOnOpen(
  name: UsageEventNameFrom<'screen'>,
  occurrence: string = name,
): void {
  const pathname = usePathname()
  const tracked = useRef<string | null>(null)

  useEffect(() => {
    if (tracked.current === occurrence) return
    tracked.current = occurrence
    trackUsage(name, pathname)
  }, [name, occurrence, pathname])
}
