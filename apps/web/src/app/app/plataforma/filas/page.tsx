import type { Metadata } from 'next'
import AdminFilasView from '@/components/admin/AdminFilasView'

export const metadata: Metadata = {
  title: 'Filas — Plataforma',
  description: 'O que falhou no trabalho em segundo plano, com o motivo, para tentar de novo.',
}

export default function AdminFilasPage() {
  return <AdminFilasView />
}
