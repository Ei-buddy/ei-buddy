# Contract: Webhook do WhatsApp

**Date**: 2026-09-22  
**Spec**: [../spec.md](../spec.md) · **Data model**: [../data-model.md](../data-model.md)

Superfície HTTP da plataforma. O formato interno da Meta fica no adapter; este contrato é o que a rota garante. Sem sessão e sem `companyId` no corpo ou na query.

## GET `/webhooks/whatsapp`

Handshake de cadastro da URL. Query `hub.mode`, `hub.verify_token`, `hub.challenge`.

| Condição                                       | Status | Corpo                         |
| ---------------------------------------------- | ------ | ----------------------------- |
| Provedor não é `meta`, ou verify token ausente | 503    | erro `UNAVAILABLE`            |
| `hub.mode=subscribe` e token confere           | 200    | o `hub.challenge`, texto puro |
| Token diferente, mode diferente ou token vazio | 403    | vazio                         |

Não devolver JSON no sucesso: o cadastro da URL falha se o challenge não voltar cru.

## POST `/webhooks/whatsapp`

Corpo bruto `application/json`. Assinatura no cabeçalho `X-Hub-Signature-256` (`sha256=` + hex), HMAC do App Secret sobre esses bytes. Parser que reserializa o JSON antes da conferência é falha do contrato.

| Leitura do adapter                       | Status | Efeito                                                |
| ---------------------------------------- | ------ | ----------------------------------------------------- |
| Provedor não configurado                 | 503    | nada                                                  |
| `invalid_signature`                      | 401    | nada; mensagem genérica, sem detalhe do segredo       |
| `malformed`                              | 400    | nada                                                  |
| `ignored` (recibo, status, sem mensagem) | 200    | nada                                                  |
| `accepted`, número não autorizado        | 200    | sem inbox, sem assistente, sem envio                  |
| `accepted`, dona ativa, id novo          | 200    | inbox, turno ou frase fixa, envio da resposta visível |
| `accepted`, dona ativa, id repetido      | 200    | sem segundo turno e sem segundo envio                 |

A Meta pode juntar várias mensagens em uma entrega. A tabela vale para cada uma, na ordem em que vieram, e a resposta HTTP sai depois de todas (NR-419). Se só parte do corpo for ilegível, o resto é atendido, a api responde 200 e o log diz quantas ficaram de fora. `malformed` é quando nenhuma é legível.

As mensagens juntadas na mesma pausa são lidas pela hora em que foram escritas, e não pela ordem de entrega (NR-446).

Dois avisos também respondem 200 e só vão para o log (NR-446): mensagem sem o telefone de quem escreveu, porque o vínculo da loja é pelo telefone; e recibo `failed`, com a loja, o motivo e o código da Meta. A mensagem que falhou não é enviada de novo.

Mensagem com mais de 3 minutos de atraso não vai ao assistente: ela pode já ter lançado a venda de outro jeito. A dona recebe um aviso para mandar de novo, no máximo um por conversa a cada 10 minutos. Com mais de 24 horas não há aviso, porque a Meta o recusaria (NR-446).

200 no silêncio e na repetição é obrigatório. 4xx nesses casos faria o provedor reentregar para sempre.

O toque em botão ou item de lista vale como o texto dele. Texto vazio ou mídia, com dona ativa: 200 e uma frase pedindo texto, sem modelo de IA. A mesma mensagem sem dona: 200 e nenhuma frase.

## Envio da resposta

Não é rota. É a porta `MessageSender.sendText` já existente.

| Campo               | Valor                                                                |
| ------------------- | -------------------------------------------------------------------- |
| `to`                | `from` da mensagem aceita, sem reformatar para o celular do cadastro |
| `body`              | texto visível do assistente, ou a frase fixa de pedido de texto      |
| `consent.basis`     | `service_reply`                                                      |
| `consent.inboundAt` | instante recebido na mensagem                                        |
| `idempotencyKey`    | id da mensagem de entrada                                            |

Toda recusa vai para o log com motivo, `requestId` e `companyId`, sem telefone nem texto. Limite de envio também vai ao Sentry, no máximo uma vez a cada 10 minutos (NR-419).

Recusa `outside_service_window` não vira novo tipo de mensagem nem template. O pedido HTTP do webhook continua 200: a entrada foi aceita; o provedor é que não entregou a saída.

## Provedor de envio fora do ar

A api responde 500, e a Meta entrega a mensagem de novo por até 7 dias. O turno não se repete: a resposta pronta fica guardada por 24 horas no processo e sai na reentrega, mesmo depois do limite de 3 minutos da mensagem atrasada. Se a api reiniciar nesse meio tempo, a resposta se perde; o que o assistente gravou continua gravado.

Proposta que a dona não recebeu e que a conversa já deixou para trás não sai: no lugar vai um aviso para ela pedir de novo.

## Fora deste contrato

- Envio a cliente final, opt-in e opt-out (RF-015, RF-016).
- `POST /agent/messages` (harness com sessão). Permanece como está.
- Download de mídia e mensagem de modelo.
