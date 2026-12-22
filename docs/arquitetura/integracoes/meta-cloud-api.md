# Meta Cloud API — o que a plataforma faz no WhatsApp

A [Cloud API](https://developers.facebook.com/docs/whatsapp/cloud-api) é o
**fio** entre o chip e o assistente: recebe a mensagem do lojista e devolve
a resposta. Não interpreta intenção e não grava venda. Isso é
[`packages/agent`](../../../packages/agent/README.md) e `core`.

Este texto diz **o que nós mandamos** e **o que nós gravamos**. Não substitui
a documentação da Meta.

Decisão: [ADR-0014](../../decisoes/adr/0014-meta-cloud-api.md)
([DEC-003](../../decisoes/README.md#dec-003)). Identidade do peer:
[ADR-0012](../../decisoes/adr/0012-identidade-do-canal-whatsapp.md). Porta:
[`packages/whatsapp`](../../../packages/whatsapp/README.md).

---

## Em uma frase

**Um número de negócio nosso; o celular do owner é o interlocutor.** A Meta
hospeda a API. Nós não instalamos WhatsApp no servidor e não criamos WABA
por loja.

```mermaid
flowchart LR
  L["Celular do owner"] -->|"mensagem"| M["Meta Cloud API"]
  M -->|"GET/POST /webhooks/whatsapp"| API["apps/api"]
  API --> AG["agent + core"]
  AG -->|"sendText / sendMedia"| W["packages/whatsapp"]
  W -->|"Graph /messages"| M
  M --> L
```

**Caminho ao vivo:** com `WHATSAPP_PROVIDER=meta` e credenciais completas, a Meta
bate em `GET`/`POST /webhooks/whatsapp` (verificação, mensagem, recibo ignorado).
**Local e CI** ficam em `fake`: `POST /agent/messages` no harness e o worker de
envio não trocam de adapter nesta entrega. Cobrança ao cliente final e templates
aprovados **não** entram na NR-046 — a janela de 24 h continua recusando sem
modelo na rota. Aceite no chip de teste: [quickstart seção 3](../../../specs/009-conversa-agente-whatsapp/quickstart.md#3-aceite-no-número-de-teste-manual).

---

## Termos em uma linha

| Falamos…              | Quer dizer                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| **WABA**              | WhatsApp Business Account da **plataforma**. Uma só.                                              |
| **Phone number ID**   | Identificador Graph do nosso número. É `WHATSAPP_PHONE_NUMBER_ID`.                                |
| **System user token** | Bearer permanente. É `WHATSAPP_API_TOKEN`.                                                        |
| **App secret**        | HMAC do webhook (`X-Hub-Signature-256`). Cabe em `WHATSAPP_WEBHOOK_SECRET`.                       |
| **Verify token**      | String nossa no handshake `GET` do webhook. A NR-046 adiciona a variável se ainda faltar.         |
| **Janela de 24 h**    | Depois da última mensagem **do lojista**, texto livre não sai; só modelo aprovado.                |
| **Modelo**            | Template na Meta. Fora da fatia NR-046; a rota devolve 200 e não envia modelo se a janela fechou. |
| **Peer**              | O número de quem mandou. Liga em `users.phone` do owner — não no WABA.                            |

---

## O que entra neste adapter

| Entra                                            | Não entra                                              |
| ------------------------------------------------ | ------------------------------------------------------ |
| `GET`/`POST /webhooks/whatsapp` quando `meta`    | BSP, Baileys, whatsapp-web.js                          |
| `POST /{phone-number-id}/messages` texto e mídia | Cobrança ao cliente (`sendCustomerCharge`) nesta fatia |
| Webhook `POST` com corpo bruto + HMAC            | Decidir se o número está vinculado (isso é `core`)     |
| Handshake `GET` de verificação                   | WABA ou embedded signup por lojista                    |
| Recusa `outside_service_window` sem template     | Envio em massa, modelos aprovados nesta fatia          |
| `WHATSAPP_PROVIDER=fake` no local e na CI        | Interpretar opt-out ou comando (isso é `core` / agent) |

Consentimento continua declarado em todo `send*` — a Meta não substitui
[RF-016](../../produto/requisitos-funcionais.md).

---

## Variáveis

Matriz em [`ambientes.md`](../../engenharia/ambientes.md).
O adapter real **não sobe** em produção sem token, phone number id e segredo
de webhook. Local não precisa de nenhum dos três.

---

## Ligar o número: passo a passo

O código está pronto. O que falta é cadastro na Meta, e só quem responde pela
empresa consegue fazer. Leva um dia, mais o tempo da verificação da empresa.

1. **Empresa na Meta.** Em [business.facebook.com](https://business.facebook.com),
   criar o portfólio com o CNPJ e pedir a verificação em _Central de segurança_.
   Sem ela o número funciona com limite baixo e sem o nome aprovado.
2. **App.** Em [developers.facebook.com](https://developers.facebook.com), criar um
   app do tipo _Empresa_ nesse portfólio e adicionar o produto **WhatsApp**.
3. **Número.** Em _WhatsApp → Configuração da API_, adicionar o número da EiBuddy.
   Ele **não pode** estar em uso no aplicativo do WhatsApp, e precisa receber SMS ou
   ligação na hora. Copiar o **Phone Number ID** (não é o número).
4. **Token que não vence.** Em _Configurações da empresa → Usuários do sistema_,
   criar um usuário administrador, dar a ele acesso ao app e à conta do WhatsApp, e
   gerar um token sem validade com as permissões `whatsapp_business_messaging` e
   `whatsapp_business_management`. O token da tela de testes vence em 24 horas.
5. **Segredo do app.** Em _Configurações do app → Básico_, copiar a **Chave secreta**.
6. **Forma de pagamento.** Cadastrar um cartão na conta do WhatsApp. Sem ele a Meta
   para de entregar quando a franquia acaba.
7. **GitHub.** No Environment `production`: secrets `WHATSAPP_API_TOKEN` (passo 4),
   `WHATSAPP_WEBHOOK_SECRET` (passo 5) e `WHATSAPP_VERIFY_TOKEN` (uma senha inventada
   por nós, por exemplo com `openssl rand -hex 24`); variable
   `WHATSAPP_PHONE_NUMBER_ID` (passo 3). Conferir se há `OPENAI_API_KEY`: sem ela o
   número recebe e ninguém responde.
8. **Deploy de produção.** Ele grava os valores e confere o número com a Meta.
9. **Webhook.** Só depois do deploy, porque a Meta testa o endereço na hora: em
   _WhatsApp → Configuração_, URL `https://api.eibuddy.com.br/webhooks/whatsapp`, o
   mesmo verify token, e assinar o campo `messages`.
10. **Aceite.** A [seção 3 do quickstart](../../../specs/009-conversa-agente-whatsapp/quickstart.md#3-aceite-no-número-de-teste-manual),
    do celular do dono de uma loja. É o que fecha a NR-046 e a NR-123.

### Quanto custa cada resposta

**A conferir na [tabela oficial](https://developers.facebook.com/docs/whatsapp/pricing)
antes de abrir para os lojistas.** Provedores que revendem a API publicaram que, desde
1º de outubro de 2026, a Meta cobra também as mensagens de atendimento, que são as
respostas do Buddy: cerca de US$ 0,0068 cada no Brasil, depois de 1.000 por mês por
número. Se for assim, pesa em duas escolhas nossas:

- o número é **um só** para todas as lojas, então a franquia também é uma só;
- resposta longa sai dividida em várias mensagens, e cada uma conta.

Cem lojas com 300 respostas por mês dariam perto de US$ 200, ou R$ 11 por loja, acima
do teto de 8% da mensalidade ([RNF-074](../../produto/requisitos-nao-funcionais.md)).

## Documentos relacionados

- [ADR-0014](../../decisoes/adr/0014-meta-cloud-api.md) — por que não BSP
- [ADR-0012](../../decisoes/adr/0012-identidade-do-canal-whatsapp.md) — quem é o peer
- [Segurança](../seguranca.md) — HMAC e dado de conversa como subprocessador
- [DEC-016](../../decisoes/README.md#dec-016) — Meta entra na lista de operadores
