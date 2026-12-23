'use client'

import { usePathname } from 'next/navigation'
import { useTrackOnOpen } from './use-track-on-open'

/** Tela vista: uma por endereco do painel, e nao por filtro ou busca — FR-029. */
export default function ScreenViews(): null {
  useTrackOnOpen('screen_viewed', usePathname())
  return null
}
