/* global document, fetch, EventSource */
/**
 * A tela do chat local — NR-420. Todo texto entra por `textContent`: o que a
 * pessoa ou o Buddy escrevem nunca vira HTML.
 */

const LATE_MINUTES = 5
const CONNECTION_LOST = 'Sem contato com o chat local. Ele ainda está rodando no terminal?'

const byId = (id) => document.getElementById(id)
const timeFormat = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' })

let state
let phone
let shownEntries = ''

function element(tag, { text, className, ...properties } = {}, children = []) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (className !== undefined) node.className = className
  Object.assign(node, properties)
  node.append(...children)
  return node
}

async function command(path, body = {}) {
  byId('alert').textContent = ''
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const reply = await response.json()
    if (response.ok) return reply
    byId('alert').textContent = reply.error
  } catch {
    byId('alert').textContent = 'O chat local não respondeu. Ele ainda está rodando no terminal?'
  }
  return undefined
}

const formatPhone = (value) =>
  value.replace(
    /^55(\d{2})(\d{4,5})(\d{4})$/,
    (_all, area, start, end) => `${area} ${start}-${end}`,
  )

function choosePhone(chosen, shop) {
  phone = chosen
  byId('phone').value = formatPhone(chosen)
  byId('who').textContent = describeShop(chosen, shop)
  render()
  byId('text').focus()
}

function describeShop(chosen, shop) {
  if (!shop) {
    return `${formatPhone(chosen)} não é de nenhuma loja ativa deste banco. O Buddy fica em silêncio, como no WhatsApp de verdade.`
  }
  const owner = shop.ownerName ? `${shop.ownerName}, dona da loja` : 'Dona da loja'
  const login = shop.login
    ? ` Para abrir esta loja no site: ${shop.login.email}, senha ${shop.login.secret}.`
    : ''
  return `${owner} ${shop.name}.${login}`
}

const DELIVERY_LABELS = { sending: 'esperando a api', delivered: 'entregue', failed: 'falhou' }

function describeDelivery(entry) {
  const label = DELIVERY_LABELS[entry.delivery]
  return entry.isRead ? `${label}, lida` : label
}

function messageNode(entry) {
  const time = timeFormat.format(new Date(entry.at))
  const text = element('p', { text: entry.text })
  if (entry.kind === 'notice') return element('div', { className: 'message notice' }, [text])

  if (entry.kind === 'buddy') {
    const node = element('div', { className: 'message buddy' }, [
      text,
      element('p', { className: 'meta', text: `Buddy, ${time}` }),
    ])
    if (entry.options.length > 0) node.append(optionsNode(entry))
    return node
  }

  const again = element('button', { type: 'button', text: 'Entregar de novo' })
  again.setAttribute('aria-label', `Entregar de novo: ${entry.text}`)
  again.disabled = entry.delivery === 'sending'
  again.addEventListener('click', () => redeliver(entry.id))
  return element('div', { className: 'message owner' }, [
    text,
    element('p', { className: 'meta', text: `Você, ${time}, ${describeDelivery(entry)} ` }),
    again,
  ])
}

function optionsNode(entry) {
  const buttons = entry.options.map((option) => {
    const label = option.description ? `${option.title}: ${option.description}` : option.title
    const button = element('button', { type: 'button', text: label })
    button.addEventListener('click', () =>
      command('/api/messages/choose', { phone, messageId: entry.id, optionId: option.id }),
    )
    return button
  })
  return element('div', { className: 'options' }, buttons)
}

const redeliver = (messageId) => command('/api/messages/redeliver', { phone, messageId })

function renderMessages(entries) {
  /* Redesenhar sem mudança tiraria o foco do botão e releria a conversa. */
  const serialized = JSON.stringify([phone, entries])
  if (serialized === shownEntries) return
  shownEntries = serialized

  const box = byId('messages')
  const focusedIndex = [...box.querySelectorAll('button')].indexOf(document.activeElement)
  box.replaceChildren(...entries.map(messageNode))
  if (focusedIndex >= 0) box.querySelectorAll('button')[focusedIndex]?.focus()
  box.scrollTop = box.scrollHeight
}

function renderModel({ kind, title, notice, phrases, cost }) {
  byId('model-title').textContent = title
  byId('model-notice').textContent = notice
  byId('model-cost').textContent = cost ?? ''
  byId('model-cost').hidden = cost === undefined
  byId('phrases-box').hidden = kind !== 'double'
  if (byId('phrases').childElementCount > 0) return
  byId('phrases').replaceChildren(
    ...phrases.map(({ example, explanation }) => {
      const button = element('button', { type: 'button', text: example, title: explanation })
      button.addEventListener('click', () => {
        byId('text').value = example
        byId('text').focus()
      })
      return element('li', {}, [button])
    }),
  )
}

function renderShops(shops) {
  byId('shops-box').hidden = shops.length === 0
  const list = byId('shops')
  const signature = JSON.stringify([phone, shops])
  if (list.dataset.signature === signature) return
  list.dataset.signature = signature
  list.replaceChildren(
    ...shops.map((shop) => {
      const button = element('button', {
        type: 'button',
        text: `${shop.name}, ${formatPhone(shop.phone)}`,
      })
      button.setAttribute('aria-current', String(shop.phone === phone))
      button.addEventListener('click', () => choosePhone(shop.phone, shop))
      return element('li', {}, [button])
    }),
  )
}

function renderToggle(id, isOn, onLabel, offLabel) {
  const button = byId(id)
  button.classList.toggle('on', isOn)
  button.textContent = isOn ? onLabel : offLabel
}

const lastOwnerMessage = () =>
  (state?.conversations[phone]?.entries ?? []).filter(({ kind }) => kind === 'owner').at(-1)

function render() {
  if (state === undefined) return
  const conversation = state.conversations[phone] ?? { isOnWhatsApp: true, entries: [] }
  const hasPhone = phone !== undefined
  const last = lastOwnerMessage()

  renderModel(state.model)
  renderShops(state.shops)
  renderMessages(conversation.entries)

  byId('send').disabled = !hasPhone
  byId('number').disabled = !hasPhone
  byId('window').disabled = !hasPhone
  byId('duplicate').disabled = last === undefined || last.delivery === 'sending'
  renderToggle('outage', state.meta.isDown, 'Trazer a Meta de volta', 'Derrubar a Meta')
  renderToggle('limit', state.meta.isLimited, 'Liberar o envio', 'Esgotar o limite de envio')
  renderToggle(
    'number',
    !conversation.isOnWhatsApp,
    'Devolver este número ao WhatsApp',
    'Tirar este número do WhatsApp',
  )
  renderToggle(
    'window',
    state.meta.isWindowClosed,
    'Reabrir a janela de 24 horas',
    'Passar 25 horas',
  )
}

async function sendMessage() {
  const field = byId('text')
  const text = field.value.trim()
  if (text === '' || phone === undefined) return

  const delivery = byId('delivery').value
  const reply =
    delivery === 'together'
      ? await command('/api/messages/together', {
          phone,
          texts: text.split('\n').filter((line) => line.trim() !== ''),
        })
      : await command('/api/messages', {
          phone,
          text,
          delayMinutes: delivery === 'late' ? LATE_MINUTES : 0,
        })
  if (reply !== undefined && field.value.trim() === text) field.value = ''
}

byId('phone-form').addEventListener('submit', async (event) => {
  event.preventDefault()
  const reply = await command('/api/shops/find', { phone: byId('phone').value })
  if (reply === undefined) return
  const created = state?.shops.find((shop) => shop.phone === reply.phone)
  choosePhone(reply.phone, created ?? reply.shop)
})

byId('create-shop').addEventListener('click', async (event) => {
  const button = event.currentTarget
  button.disabled = true
  const reply = await command('/api/shops/create')
  button.disabled = false
  if (reply !== undefined) choosePhone(reply.shop.phone, reply.shop)
})

byId('message-form').addEventListener('submit', (event) => {
  event.preventDefault()
  void sendMessage()
})

byId('text').addEventListener('keydown', (event) => {
  /* `isComposing`: o Enter que fecha um acento ou uma sugestão não envia. */
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
  event.preventDefault()
  void sendMessage()
})

byId('duplicate').addEventListener('click', () => {
  const last = lastOwnerMessage()
  if (last !== undefined) void redeliver(last.id)
})
byId('outage').addEventListener('click', () =>
  command('/api/meta/outage', { value: !state.meta.isDown }),
)
byId('limit').addEventListener('click', () =>
  command('/api/meta/limit', { value: !state.meta.isLimited }),
)
byId('number').addEventListener('click', () =>
  command('/api/meta/number', {
    phone,
    value: state.conversations[phone]?.isOnWhatsApp === false,
  }),
)
byId('window').addEventListener('click', () =>
  command('/api/meta/window', { phone, value: state.meta.isWindowClosed }),
)

const updates = new EventSource('/api/state')
updates.addEventListener('message', (event) => {
  state = JSON.parse(event.data)
  if (byId('alert').textContent === CONNECTION_LOST) byId('alert').textContent = ''
  render()
})
updates.addEventListener('error', () => {
  byId('alert').textContent = CONNECTION_LOST
})
