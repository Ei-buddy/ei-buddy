import { useState } from 'react'
import { Image, Pressable, Text, View } from 'react-native'
import { useToken } from '@/components/FotoDoProduto'
import Botao from '@/components/ui/Botao'
import {
  type Arquivo,
  type ArquivoLocal,
  type Escolha,
  escolherImagem,
  escolherPdf,
  fonteDaImagem,
  LADO_DO_ANEXO,
} from '@/lib/arquivos-api'
import { compartilharArquivo } from '@/lib/exportar-api'
import { criarEstilos } from '@/theme/estilos'
import { cores, espaco, fonte, peso, raio } from '@/theme/tokens'

/** Escolher o anexo de uma mensagem do chamado — NR-285. So sobe ao enviar. */
export function CampoDoAnexo({
  anexo,
  onChange,
  desabilitado,
}: {
  anexo: ArquivoLocal | null
  onChange: (anexo: ArquivoLocal | null) => void
  desabilitado: boolean
}) {
  const [erro, setErro] = useState<string | null>(null)

  async function escolher(abrir: () => Promise<Escolha>) {
    setErro(null)
    const r = await abrir()
    if (!r.ok) setErro(r.erro)
    else if (r.arquivo !== null) onChange(r.arquivo)
  }

  return (
    <View style={estilos.campo}>
      {anexo === null ? (
        <View style={estilos.botoes}>
          <View style={estilos.flex}>
            <Botao
              variante="secundario"
              desabilitado={desabilitado}
              onPress={() => void escolher(() => escolherImagem('galeria', LADO_DO_ANEXO))}
              largura
            >
              Anexar print
            </Botao>
          </View>
          <View style={estilos.flex}>
            <Botao
              variante="secundario"
              desabilitado={desabilitado}
              onPress={() => void escolher(escolherPdf)}
              largura
            >
              Anexar PDF
            </Botao>
          </View>
        </View>
      ) : (
        <View style={estilos.escolhido}>
          <Text style={estilos.nome} numberOfLines={1}>
            {anexo.nome}
          </Text>
          <Botao variante="fantasma" desabilitado={desabilitado} onPress={() => onChange(null)}>
            Tirar
          </Botao>
        </View>
      )}
      {erro !== null ? (
        <Text style={estilos.erro} accessibilityRole="alert">
          {erro}
        </Text>
      ) : null}
    </View>
  )
}

/**
 * O anexo na conversa: a imagem aparece, e tocar abre o compartilhar do celular,
 * de onde da para ver em tamanho cheio, salvar ou mandar adiante.
 */
export function AnexoDaMensagem({ anexo, caminho }: { anexo: Arquivo; caminho: string }) {
  const token = useToken()
  const [erro, setErro] = useState<string | null>(null)
  const imagem = anexo.contentType.startsWith('image/')

  async function abrir() {
    setErro(null)
    const r = await compartilharArquivo(caminho, anexo)
    if (!r.ok) setErro(r.erro)
  }

  return (
    <View style={estilos.campo}>
      <Pressable
        onPress={() => void abrir()}
        accessibilityRole="button"
        accessibilityLabel={`Abrir o anexo ${anexo.fileName}`}
      >
        {imagem && token !== null ? (
          <Image
            source={fonteDaImagem(caminho, token)}
            style={estilos.imagem}
            resizeMode="contain"
          />
        ) : (
          <Text style={estilos.link}>{anexo.fileName}</Text>
        )}
      </Pressable>
      {erro !== null ? <Text style={estilos.erro}>{erro}</Text> : null}
    </View>
  )
}

const estilos = criarEstilos(() => ({
  campo: { gap: espaco.xs },
  botoes: { flexDirection: 'row', gap: espaco.sm },
  flex: { flex: 1 },
  escolhido: { flexDirection: 'row', alignItems: 'center', gap: espaco.sm },
  nome: { flex: 1, fontSize: fonte.pequeno, color: cores.texto },
  imagem: {
    width: '100%',
    height: 180,
    borderRadius: raio.sm,
    backgroundColor: cores.campo,
  },
  link: {
    paddingVertical: espaco.sm,
    fontSize: fonte.micro,
    fontWeight: peso.forte,
    color: cores.acento,
  },
  erro: { color: cores.erro, fontSize: fonte.micro },
}))
