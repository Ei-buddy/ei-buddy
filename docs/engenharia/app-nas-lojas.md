# App nas lojas

Como o EiBuddy chega ao celular: a versão para o time testar, a Google Play e a
App Store. O código está pronto (`NR-283`); o que falta é abrir as contas e
enviar.

## A situação

| O quê                                   | Situação                                                   |
| --------------------------------------- | ---------------------------------------------------------- |
| Android para instalar direto            | ✅ Sai pelo GitHub, sem conta nenhuma                      |
| Pacote da Google Play                   | ✅ Sai pelo GitHub, depois de cadastrar a chave de envio   |
| iPhone                                  | 🟨 Compila e abre no simulador; instalar exige conta Apple |
| Encerrar a conta pelo app e pela página | ✅ Exigência das duas lojas (`NR-288`)                     |
| Imagens e textos da vitrine             | ✅ Nesta página e em `apps/mobile/loja/`                   |
| Contas de desenvolvedor                 | ⬜ Google e Apple, com o dono do produto                   |

**`br.com.eibuddy.app` é para sempre.** É a identidade do app nas duas lojas.
Depois do primeiro envio não dá para trocar; trocar cria outro app, sem os
usuários do primeiro.

## 1. Testar no Android, sem loja

1. No GitHub, **Actions → Build — mobile → Run workflow**, tipo `instalavel`.
2. Ao terminar, baixe `eibuddy-android-<número>` no fim da página da execução.
3. Abra o `.apk` no celular e autorize a instalação de fonte desconhecida.

O app aponta para a produção (`https://api.eibuddy.com.br`). A mesma execução
abre o app num emulador Android e num simulador de iPhone e guarda a foto da tela em
`prova-android-<número>` e `prova-iphone-<número>`.

O `.apk` é assinado com uma chave de teste e **não** atualiza para a versão da
loja: quem testou desinstala antes de instalar a oficial.

## 2. Google Play

### Abrir a conta

Em <https://play.google.com/console>, taxa única de US$ 25. O tipo muda o prazo:

- **Organização** (recomendada): pede o número D-U-N-S da empresa, que é
  gratuito e pode levar semanas.
- **Pessoal**: antes de publicar, o Google exige
  [teste fechado com 12 pessoas por 14 dias seguidos](https://support.google.com/googleplay/android-developer/answer/14151465).

### Criar a chave de envio

Uma vez só, no computador de quem cuida da conta. Guarde o arquivo e a senha no
cofre do time; **não** mande por chat nem suba para o repositório, que é público.

```bash
keytool -genkeypair -v -keystore eibuddy-envio.jks -alias eibuddy \
  -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 eibuddy-envio.jks > eibuddy-envio.txt   # no Mac: base64 -i eibuddy-envio.jks
```

No GitHub, **Settings → Secrets and variables → Actions → New repository
secret**:

| Segredo                     | Valor                             |
| --------------------------- | --------------------------------- |
| `ANDROID_KEYSTORE_BASE64`   | o conteúdo de `eibuddy-envio.txt` |
| `ANDROID_KEYSTORE_PASSWORD` | a senha do arquivo                |
| `ANDROID_KEY_ALIAS`         | `eibuddy`                         |
| `ANDROID_KEY_PASSWORD`      | a senha da chave                  |

Apague o `eibuddy-envio.txt` depois. Se a chave se perder, o Google troca, mas
leva dias.

### Enviar

1. Rode **Build — mobile** com o tipo `loja` e baixe o `.aab`.
2. No Play Console, crie o app (português do Brasil, app, grátis) e aceite a
   **assinatura de apps do Google Play**.
3. Preencha a vitrine e os formulários com as seções abaixo.
4. Envie o `.aab` primeiro em **Teste interno**, instale num celular e confira.
   Só depois promova para produção.

Cada execução sai com um número de versão maior, então reenviar é só rodar de
novo.

## 3. App Store

1. Conta em <https://developer.apple.com/programs/>, US$ 99 por ano. Para
   empresa, também pede D-U-N-S.
2. Em **Identifiers**, registre `br.com.eibuddy.app`. Em
   [App Store Connect](https://appstoreconnect.apple.com), crie o app com ele.
3. Assine e envie. Há dois caminhos, e os dois dependem da conta existir:
   - **EAS**, serviço de build do Expo: `npx eas-cli build -p ios` e
     `npx eas-cli submit -p ios`. É o mais curto e dispensa Mac.
   - **Mac com Xcode 26 ou mais novo**: `npx expo prebuild -p ios`, abrir
     `ios/EiBuddy.xcworkspace`, escolher o time e usar **Product → Archive**.
4. Teste pelo **TestFlight** antes de pedir a análise.

O workflow do GitHub ainda não assina para iPhone: sem a conta não há como
provar que funcionaria. Com a conta aberta, é acrescentar um passo.

## 4. O que as duas perguntam

### Conta para o analista

O app só abre com login, então as duas lojas exigem um usuário de demonstração.
Crie uma loja só para isso, com produtos e vendas inventados, e informe e-mail e
senha no campo próprio (**App access** no Google, **App Review Information** na
Apple). Antes de cada envio, confira que essa loja não está com o acesso
restrito por fim do teste grátis: analista que não consegue usar reprova.

### Assinatura

O app **não vende**: mostra a situação, a fatura e o plano da loja, sem lista de
planos, sem Pix e sem mandar comprar em outro lugar. É de propósito: vender lá
dentro exigiria o pagamento da Apple e do Google, e apontar para a compra por
fora reprova. Antes de pôr um botão de assinar no app, decida isso.

Se perguntarem: o EiBuddy é um sistema de gestão para empresas, contratado fora
do app, que só dá acesso a quem já é cliente.

### Dados coletados

Vale para **Segurança dos dados** (Google) e **Privacidade do app** (Apple).
Tudo é ligado à identidade da pessoa e serve para o app funcionar; nada é usado
para propaganda nem para rastrear.

| Tipo                    | O que é                                                            | Obrigatório |
| ----------------------- | ------------------------------------------------------------------ | ----------- |
| Nome, e-mail, telefone  | a conta de quem usa                                                | sim         |
| Informações financeiras | vendas, contas e recebimentos que a loja registra                  | sim         |
| Fotos                   | só as que a pessoa escolhe para um produto ou um chamado           | não         |
| Mensagens no app        | perguntas ao assistente e chamados de suporte                      | não         |
| Outros dados da pessoa  | cadastro dos clientes da loja, digitado por ela (inclui documento) | não         |
| Registros de falha      | qual tela quebrou e os números internos da pessoa e da loja        | sim         |

- Criptografados no caminho: **sim**.
- A pessoa pode pedir para apagar: **sim**, em
  `https://eibuddy.com.br/encerrar-conta`, e no app em **Privacidade e termos**.
- Localização, contatos do aparelho, microfone e identificador de propaganda:
  **não**.

Se um serviço novo de estatística ou de erro entrar no app, esta tabela muda, e
os formulários das lojas também.

### Outras respostas

| Pergunta                      | Resposta                                            |
| ----------------------------- | --------------------------------------------------- |
| Categoria                     | Negócios (Business)                                 |
| Classificação                 | Livre, sem conteúdo sensível                        |
| Público                       | 18 anos ou mais; não é feito para crianças          |
| Anúncios                      | Não tem                                             |
| Permissões                    | Câmera: ler código de barras e fotografar produtos  |
| Criptografia (Apple)          | Só a padrão do sistema; já respondido no `app.json` |
| Política de privacidade       | `https://eibuddy.com.br/politica-de-privacidade`    |
| Site e suporte                | `https://eibuddy.com.br`                            |
| Recursos financeiros (Google) | Não oferece empréstimo, investimento nem carteira   |

## 5. Textos da vitrine

Conferidos com o que o app faz hoje. Mudou uma função, mude aqui antes de
publicar.

**Nome** (até 30): `EiBuddy: gestão da sua loja`

**Subtítulo da Apple** (até 30): `Vendas, estoque e contas`

**Descrição curta do Google** (até 80):
`Vendas, estoque, contas e agenda da sua loja, com um assistente que responde.`

**Palavras-chave da Apple** (até 100, sem espaço depois da vírgula):
`loja,vendas,estoque,caixa,pdv,contas,financeiro,fiado,orçamento,agenda,clientes,código de barras`

**Descrição completa:**

> O EiBuddy cuida da rotina da sua loja pelo celular: você vende, controla o
> estoque e acompanha as contas no mesmo lugar.
>
> VENDA NO BALCÃO
> Leia o código de barras com a câmera ou busque o produto pelo nome. Receba em
> dinheiro, Pix, cartão ou fiado, e divida em mais de uma forma.
>
> ESTOQUE COM FOTO
> Cadastre produtos com foto, preço e estoque mínimo. O app avisa o que está
> acabando.
>
> CONTAS EM DIA
> Contas a pagar e a receber, com o que vence hoje e o que já passou.
>
> CLIENTES E AGENDA
> Histórico de cada cliente, orçamentos, funil de atendimento e lembrete de
> compromisso.
>
> PERGUNTE AO ASSISTENTE
> "Quanto vendi hoje?", "O que há para pagar?" Ele responde com os números da
> sua loja.
>
> E MAIS
> Fechamento de caixa, relatórios, custos e resultado do mês, tema claro e
> escuro. No computador, a mesma conta funciona em eibuddy.com.br.
>
> É preciso ter uma conta do EiBuddy.

## 6. Imagens

Em `apps/mobile/loja/`, feitas com o app de verdade e uma loja inventada:

| Arquivo                    | Onde vai                                |
| -------------------------- | --------------------------------------- |
| `google-play-1` a `5`      | Capturas do telefone, 1080 × 1920       |
| `google-play-destaque.jpg` | Gráfico de recursos, 1024 × 500         |
| `icone-512.png`            | Ícone da Google Play                    |
| `app-store-1` a `5`        | Capturas de iPhone de 6,9", 1320 × 2868 |

O ícone da App Store vai dentro do app, não é enviado à parte. O app é só para
telefone (`supportsTablet: false`), então a Apple não pede capturas de iPad.

## Antes do primeiro envio

- [ ] Abrir o app num Android e num iPhone de verdade e testar o que o simulador
      não prova: leitura do código de barras, foto do produto, anexo no chamado e
      compartilhamento de arquivo.
- [ ] Revisão jurídica dos termos e da política de privacidade concluída.
- [ ] Loja de demonstração criada, com acesso liberado.
