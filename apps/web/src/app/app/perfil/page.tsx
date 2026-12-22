import type { Metadata } from 'next'
import MeuPerfil from '@/components/perfil/MeuPerfil'
import CelularDoCanal from '@/components/empresa/CelularDoCanal'
import ContaDeParceiro from '@/components/parceiro/ContaDeParceiro'

export const metadata: Metadata = {
  title: 'Meu perfil',
  description: 'Seu nome, e-mail, celular e senha.',
}

export default function PerfilPage() {
  return (
    <div className="cardStack">
      <MeuPerfil />
      {/* O mesmo cartao de Empresa: e o celular da PESSOA (RF-132), e quem
          procura "meus dados" pode procurar aqui ou la. */}
      <CelularDoCanal />
      <ContaDeParceiro />
    </div>
  )
}
