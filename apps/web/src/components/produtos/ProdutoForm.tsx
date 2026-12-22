'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { calcularMargem, carregarSugestoes, salvarProduto } from '@/lib/produtos-api'
import { buscarProduto } from '@/lib/catalogo-api'
import { carregarCustosVariaveis } from '@/lib/financeiro-api'
import { formatMoney, formatPercent } from '@/lib/format'
import { validateRequired, type FieldError } from '@/lib/validation'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card, Field, FormGrid, Input, LegendaObrigatorio, PageHeader } from '@/components/ui/UI'
import Toast from '@/components/ui/Toast'
import { Spinner } from '@/components/auth/Fields'
import { IconBarcode } from '@/components/Icons'
import LeitorCodigoBarras from '@/components/app/LeitorCodigoBarras'
import CampoTag from '@/components/app/CampoTag'
import CampoDaFoto, { type FotoEscolhida } from '@/components/arquivos/CampoDaFoto'
import { enviarArquivo } from '@/lib/arquivos-api'
import CampoFornecedor from '@/components/fornecedores/CampoFornecedor'
import styles from './produtoForm.module.css'
import { reaisDoTexto } from '@/lib/valor'

/**
 * Cadastro e EDICAO de produto — RF-017.
 *
 * Com `produtoId`, carrega o produto e salva so o cadastro (`PATCH`): preco
 * errado precisa de conserto, e ate aqui nao havia nenhum. A quantidade nao e
 * editada aqui — saldo so muda por movimento (RF-124), pelo "Ajustar estoque"
 * da ficha, que exige motivo e deixa rastro.
 */
export default function ProdutoForm({ produtoId }: { produtoId?: string } = {}) {
  const router = useRouter()
  const editando = produtoId !== undefined
  const [carregando, setCarregando] = useState(editando)
  const [erroAoCarregar, setErroAoCarregar] = useState<string | null>(null)

  const [descricao, setDescricao] = useState('')
  const [ean, setEan] = useState('')
  const [ncm, setNcm] = useState('')
  /*
   * CFOP e situacao tributaria — RF-046, entram com a NR-042.
   *
   * Os tres campos fiscais sao OPCIONAIS aqui: exigi-los travaria o cadastro no
   * dia da instalacao, e a RF-017 pede que ele seja rapido. Quem cobra a falta
   * e a emissao da nota, que recusa antes de transmitir e diz qual produto
   * precisa ser classificado — o momento em que a informacao faz falta de
   * verdade.
   */
  const [cfop, setCfop] = useState('')
  const [situacaoTributaria, setSituacaoTributaria] = useState('')
  /* NBS — so para servico, que sai na NFS-e (DEC-031). Opcional como os
     outros fiscais. */
  const [nbs, setNbs] = useState('')
  const [categoria, setCategoria] = useState('')
  const [fornecedor, setFornecedor] = useState('')
  const [precoCusto, setPrecoCusto] = useState('')
  const [precoVenda, setPrecoVenda] = useState('')
  const [estoque, setEstoque] = useState('0')
  const [estoqueMinimo, setEstoqueMinimo] = useState('0')
  const [foto, setFoto] = useState<FotoEscolhida>({ tipo: 'nenhuma' })

  /* Na edicao, os campos nascem com o produto como ele esta. */
  useEffect(() => {
    if (produtoId === undefined) return
    void (async () => {
      const r = await buscarProduto(produtoId)
      setCarregando(false)
      if (!r.ok) {
        setErroAoCarregar(r.erro)
        return
      }
      const p = r.dados
      setDescricao(p.descricao)
      setEan(p.ean ?? '')
      setNcm(p.ncm ?? '')
      setCfop(p.cfop ?? '')
      setSituacaoTributaria(p.cst ?? '')
      setNbs(p.nbs ?? '')
      setCategoria(p.categoria ?? '')
      setFornecedor(p.fornecedor ?? '')
      setPrecoCusto(p.precoCusto.toFixed(2).replace('.', ','))
      setPrecoVenda(p.precoVenda.toFixed(2).replace('.', ','))
      setEstoque(String(p.estoque))
      setEstoqueMinimo(String(p.estoqueMinimo))
      if (p.fotoId !== null) setFoto({ tipo: 'atual', id: p.fotoId })
    })()
  }, [produtoId])

  const [categorias, setCategorias] = useState<string[]>([])
  /* Soma dos custos variaveis da empresa, em pontos percentuais. Falha ao
     carregar vira zero: a tela so deixa de mostrar a linha, e o cadastro
     segue. */
  const [percentualVariavel, setPercentualVariavel] = useState(0)

  /* Categorias ja usadas pela propria loja — nao mais uma lista de exemplo
     igual para toda empresa. O fornecedor busca no cadastro de fornecedores. */
  useEffect(() => {
    void (async () => {
      const r = await carregarSugestoes()
      if (r.ok) {
        setCategorias(r.dados.categorias)
      }
    })()
    void (async () => {
      const r = await carregarCustosVariaveis()
      if (r.ok) setPercentualVariavel(r.dados.reduce((acc, c) => acc + c.percentual, 0))
    })()
  }, [])

  const [erros, setErros] = useState<Record<string, FieldError>>({})
  const [lendoCodigo, setLendoCodigo] = useState(false)

  const [salvando, setSalvando] = useState(false)
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' } | null>(null)

  const custo = reaisDoTexto(precoCusto)
  const venda = reaisDoTexto(precoVenda)
  const margem = calcularMargem(custo, venda)
  const lucro = venda - custo
  /* O que sobra depois de tarifa, imposto, comissao — os custos que crescem
     com a venda. E a margem que o lojista de fato leva para casa. */
  const variavel = (venda * percentualVariavel) / 100
  const sobra = lucro - variavel

  /* ---------------------------------------------------------------- *
   * Gravacao
   * ---------------------------------------------------------------- */

  async function salvar(event: React.FormEvent) {
    event.preventDefault()

    const novos: Record<string, FieldError> = {
      descricao: validateRequired(descricao, 'a descrição'),
      categoria: validateRequired(categoria, 'a categoria'),
      precoVenda: venda > 0 ? null : 'Informe um preço de venda maior que zero.',
    }

    setErros(novos)
    if (Object.values(novos).some(Boolean)) {
      setToast({ msg: 'Confira os campos destacados antes de salvar.', tone: 'error' })
      return
    }

    setSalvando(true)

    /* A foto primeiro: se ela nao subir, nada foi gravado e da para tentar de
       novo. Depois de subir ela vira `atual`, para uma segunda tentativa de
       salvar nao mandar a mesma foto outra vez. */
    let fotoId = foto.tipo === 'atual' ? foto.id : null
    if (foto.tipo === 'nova') {
      const enviada = await enviarArquivo('product', foto.conteudo, foto.nome)
      if (!enviada.ok) {
        setSalvando(false)
        setToast({ msg: enviada.erro, tone: 'error' })
        return
      }
      fotoId = enviada.dados.id
      setFoto({ tipo: 'atual', id: fotoId })
    }

    const r = await salvarProduto({
      ...(produtoId === undefined ? {} : { id: produtoId }),
      descricao,
      ean,
      ncm,
      cfop,
      situacaoTributaria,
      nbs,
      categoria,
      fornecedor,
      precoCusto: custo,
      precoVenda: venda,
      estoque: Number(estoque) || 0,
      estoqueMinimo: Number(estoqueMinimo) || 0,
      fotoId,
    })
    setSalvando(false)

    if (!r.ok) {
      setErros(r.campos)
      setToast({ msg: r.error, tone: 'error' })
      return
    }

    setToast({ msg: editando ? 'Alterações salvas.' : 'Produto cadastrado.', tone: 'success' })
    router.push(editando ? `/app/produtos/${r.id}` : '/app/produtos')
  }

  const voltarPara = editando ? `/app/produtos/${produtoId}` : '/app/produtos'

  if (erroAoCarregar !== null) {
    return (
      <>
        <PageHeader title="Editar produto" subtitle={erroAoCarregar} />
        <ButtonLink href="/app/produtos" variant="secondary">
          Voltar para produtos
        </ButtonLink>
      </>
    )
  }

  const erroDe = (campo: string) =>
    erros[campo] ? (
      <span className={styles.erro} role="alert">
        {erros[campo]}
      </span>
    ) : null

  return (
    <>
      <PageHeader
        title={editando ? 'Editar produto' : 'Novo produto'}
        subtitle={editando ? 'Cadastro e preço' : 'Cadastro, preço e estoque'}
        actions={
          <ButtonLink href={voltarPara} variant="secondary">
            Cancelar
          </ButtonLink>
        }
      />

      <form
        onSubmit={salvar}
        noValidate
        className={styles.form}
        aria-busy={carregando}
        style={carregando ? { opacity: 0.5, pointerEvents: 'none' } : undefined}
      >
        {/* Os obrigatorios sao os mesmos que `salvar` recusa sem: descricao,
            categoria e preco de venda. */}
        <LegendaObrigatorio />

        {/* ---------------- Identificacao ---------------- */}
        <Card title="Identificação">
          <FormGrid>
            <Field
              label="Código de barras (EAN)"
              span={12}
              hint="opcional — deixe em branco se o produto não tiver"
            >
              <div className={styles.inline}>
                <Input
                  value={ean}
                  onChange={(e) => setEan(e.target.value.replace(/\D/g, ''))}
                  placeholder="7891000000000"
                  inputMode="numeric"
                />
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setLendoCodigo(true)}
                  aria-label="Ler com a câmera"
                >
                  <IconBarcode size={16} />
                </Button>
              </div>
            </Field>

            {/* Sem campo de codigo interno: o servidor gera PROD-0001,
                PROD-0002... para todo produto (RF-019). O campo que havia aqui
                era obrigatorio e nunca enviado — quem digitava "CAF500"
                recebia PROD-0001. O codigo gerado aparece na lista e na ficha. */}

            <Field label="Descrição" span={12} obrigatorio>
              <Input
                value={descricao}
                onChange={(e) => setDescricao(e.target.value)}
                placeholder="Café torrado e moído 500g"
                aria-invalid={Boolean(erros.descricao)}
              />
              {erroDe('descricao')}
            </Field>

            <Field label="Categoria" span={6} obrigatorio>
              <CampoTag
                valor={categoria}
                opcoes={categorias}
                onChange={setCategoria}
                onCriar={(nova) => setCategorias((c) => [...c, nova])}
                placeholder="Buscar ou criar categoria"
                ariaLabel="Categoria (obrigatório)"
                invalido={Boolean(erros.categoria)}
              />
              {erroDe('categoria')}
            </Field>

            {/* Busca no cadastro de fornecedores — achado do QA. Antes eram
                só os nomes já digitados em outros produtos. */}
            <Field label="Fornecedor" span={6}>
              <CampoFornecedor
                valor={fornecedor}
                onChange={(nome) => setFornecedor(nome)}
                placeholder="Buscar fornecedor pelo nome ou CNPJ"
              />
            </Field>
          </FormGrid>
        </Card>

        {/* ---------------- NCM ---------------- */}
        <Card title="Classificação fiscal">
          <FormGrid>
            {/*
              Os tres textos de ajuda sao CURTOS de proposito: numa coluna de
              4/12 um texto longo quebra de linha ao lado do rotulo, a linha do
              rotulo cresce e a caixa daquele campo desce — era o "campo NCM
              mais alto que os outros" do TXT. O NCM, sem ajuda, ficava em cima.
            */}
            <Field label="NCM" span={4} hint="8 dígitos, na nota de compra">
              <Input
                value={ncm}
                onChange={(e) => setNcm(e.target.value)}
                placeholder="0000.00.00"
              />
              {erroDe('ncm')}
            </Field>

            <Field label="CFOP" span={4} hint="5102 revenda; 5405 com ST">
              <Input
                value={cfop}
                onChange={(e) => setCfop(e.target.value)}
                placeholder="5102"
                inputMode="numeric"
              />
              {erroDe('cfop')}
            </Field>

            <Field
              label="CSOSN"
              span={4}
              /* So CSOSN: o produto atende Simples Nacional e MEI, e nao o
                 regime normal (CST). A dica NAO deduz o codigo: substituicao
                 tributaria depende do produto E do estado, e errar para menos
                 e sonegacao. Dizer como o codigo se parece e ajudar; escolher
                 por ele seria dar conselho fiscal. */
              hint="origem + código, 4 dígitos, ex. 0102"
            >
              <Input
                value={situacaoTributaria}
                onChange={(e) =>
                  setSituacaoTributaria(e.target.value.replace(/\D/g, '').slice(0, 4))
                }
                placeholder="0102"
                inputMode="numeric"
              />
              {erroDe('situacaoTributaria')}
            </Field>

            <Field
              label="NBS (serviço)"
              span={12}
              hint="Só se este item for um serviço: 9 dígitos, para a nota fiscal de serviço (NFS-e)."
            >
              <Input
                value={nbs}
                onChange={(e) => setNbs(e.target.value)}
                placeholder="0.0000.00.00"
                inputMode="numeric"
                aria-label="NBS"
              />
              {erroDe('nbs')}
            </Field>
          </FormGrid>
        </Card>

        {/* ---------------- Precos ---------------- */}
        <Card title="Preços">
          <FormGrid>
            <Field label="Preço de custo" span={4}>
              <Input
                value={precoCusto}
                onChange={(e) => setPrecoCusto(e.target.value)}
                placeholder="0,00"
                inputMode="decimal"
              />
              {erroDe('precoCusto')}
            </Field>

            <Field label="Preço de venda" span={4} obrigatorio>
              <Input
                value={precoVenda}
                onChange={(e) => setPrecoVenda(e.target.value)}
                placeholder="0,00"
                inputMode="decimal"
                aria-invalid={Boolean(erros.precoVenda)}
              />
              {erroDe('precoVenda')}
            </Field>

            <Field label="Margem" span={4}>
              {/* Calculada, nao editavel: e resultado dos dois campos acima */}
              <div
                className={`${styles.margemBox} ${
                  margem !== null && margem < 0 ? styles.margemNegativa : ''
                }`}
                aria-live="polite"
              >
                {margem === null ? (
                  <span className={styles.margemVazia}>informe o preço de venda</span>
                ) : (
                  <>
                    <strong>{formatPercent(margem)}</strong>
                    <span>
                      {lucro >= 0 ? 'lucro de ' : 'prejuízo de '}
                      {formatMoney(Math.abs(lucro))} por unidade
                    </span>
                  </>
                )}
              </div>
            </Field>

            {percentualVariavel > 0 && venda > 0 ? (
              <Field label="Depois dos custos variáveis" span={12}>
                <div
                  className={`${styles.margemBox} ${sobra < 0 ? styles.margemNegativa : ''}`}
                  aria-live="polite"
                >
                  <strong>{formatMoney(sobra)} por unidade</strong>
                  <span>
                    custos variáveis de {formatPercent(percentualVariavel)} levam{' '}
                    {formatMoney(variavel)} de cada venda
                  </span>
                </div>
              </Field>
            ) : null}
          </FormGrid>
        </Card>

        {/* ---------------- Estoque ---------------- */}
        <Card title="Estoque">
          <FormGrid>
            <Field
              label={editando ? 'Quantidade atual' : 'Quantidade inicial'}
              span={4}
              hint={
                editando
                  ? 'Para corrigir, use "Ajustar estoque" na ficha do produto: o ajuste pede motivo e fica registrado.'
                  : undefined
              }
            >
              <Input
                value={estoque}
                onChange={(e) => setEstoque(e.target.value.replace(/\D/g, ''))}
                inputMode="numeric"
                readOnly={editando}
                aria-readonly={editando}
              />
            </Field>

            <Field
              label="Estoque mínimo"
              span={4}
              hint="Abaixo disso, entra no alerta de reposição."
            >
              <Input
                value={estoqueMinimo}
                onChange={(e) => setEstoqueMinimo(e.target.value.replace(/\D/g, ''))}
                inputMode="numeric"
              />
            </Field>
          </FormGrid>
        </Card>

        {/* ---------------- Foto ---------------- */}
        <Card title="Foto">
          <CampoDaFoto foto={foto} onChange={setFoto} />
          {erroDe('fotoId')}
        </Card>

        <div className={styles.rodape}>
          <ButtonLink href={voltarPara} variant="secondary">
            Cancelar
          </ButtonLink>
          <Button type="submit" disabled={salvando || carregando}>
            {salvando ? (
              <>
                <Spinner size={15} />
                Salvando...
              </>
            ) : editando ? (
              'Salvar alterações'
            ) : (
              'Cadastrar produto'
            )}
          </Button>
        </div>
      </form>

      {lendoCodigo ? (
        <LeitorCodigoBarras
          onDetectar={(codigoLido) => setEan(codigoLido.replace(/\D/g, ''))}
          onClose={() => setLendoCodigo(false)}
        />
      ) : null}

      {toast ? (
        <Toast message={toast.msg} tone={toast.tone} onClose={() => setToast(null)} />
      ) : null}
    </>
  )
}
