import type { Metadata } from 'next'
import AdminMetricsView from '@/components/admin/AdminMetricsView'

export const metadata: Metadata = {
  title: 'Métricas — Plataforma',
  description: 'M1 a M7, em que etapa cada loja está e quanto o Buddy custa.',
}

export default function AdminMetricsPage() {
  return <AdminMetricsView />
}
