import type { Metadata } from 'next'
import AdminClosedAccountsView from '@/components/admin/AdminClosedAccountsView'

export const metadata: Metadata = {
  title: 'Contas encerradas — Plataforma',
  description: 'As lojas que encerraram a conta, e os registros de uso que falta apagar.',
}

export default function AdminClosedAccountsPage() {
  return <AdminClosedAccountsView />
}
