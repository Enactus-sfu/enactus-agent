// Pure helpers for the /reminder Message box, which is Slack's rich text input
// (board #14). No imports, so scripts/test-reminder.mjs can run them directly.
// A block is { type: 'rich_text', elements: [containers] }. Containers are
// rich_text_section / _list / _quote / _preformatted; a list holds sections.

const BROADCASTS = ['channel', 'here', 'everyone']
// A typed @word not glued to a word before it (so emails stay as typed). The
// token ends on a word character, so "@channel." leaves the dot as text.
const AT_RE = /(^|[^\w<])@([\w.-]*\w)/g

// Calls fn on every leaf (inline) element, in order.
function eachLeaf(el, fn) {
  for (const child of el?.elements || []) {
    if (Array.isArray(child.elements)) eachLeaf(child, fn)
    else fn(child)
  }
}

// Maps each plain text element (not code, not in a code block) to a list of
// inline elements. Returns a new container; the input is not changed.
function mapText(el, fn) {
  if (el.type === 'rich_text_preformatted') return el
  const elements = []
  for (const child of el.elements || []) {
    if (Array.isArray(child.elements)) elements.push(mapText(child, fn))
    else if (child.type === 'text' && !child.style?.code) elements.push(...fn(child))
    else elements.push(child)
  }
  return { ...el, elements }
}

// True when the person wrote nothing but spaces.
export function isEmptyRichText(block) {
  let empty = true
  eachLeaf(block, (el) => {
    if (el.type !== 'text' || String(el.text || '').trim()) empty = false
  })
  return empty
}

// The typed @names in a block (without @channel / @here / @everyone), for
// the people lookup (board #8).
export function mentionTokens(block) {
  const tokens = new Set()
  mapText(block, (el) => {
    for (const m of String(el.text || '').matchAll(AT_RE)) {
      if (!BROADCASTS.includes(m[2].toLowerCase())) tokens.add(m[2])
    }
    return [el]
  })
  return [...tokens]
}

// Returns a new block where typed @channel / @here / @everyone become
// broadcast elements (board #6) and a typed @name becomes a user element when
// ids (a Map of token → user id) has it (board #8). Anything else stays as typed.
export function convertMentions(block, ids = new Map()) {
  return mapText(block, (el) => {
    const text = String(el.text || '')
    const out = []
    let buf = ''
    let last = 0
    const flush = () => {
      if (buf) out.push({ ...el, text: buf })
      buf = ''
    }
    for (const m of text.matchAll(AT_RE)) {
      const word = m[2].toLowerCase()
      const id = BROADCASTS.includes(word) ? null : ids.get(m[2])
      if (!BROADCASTS.includes(word) && !id) continue
      buf += text.slice(last, m.index) + m[1]
      flush()
      out.push(id ? { type: 'user', user_id: id } : { type: 'broadcast', range: word })
      last = m.index + m[0].length
    }
    if (!last) return [el]
    buf += text.slice(last)
    flush()
    return out
  })
}

const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function inlineText(el) {
  let s = ''
  eachLeaf(el, (x) => {
    if (x.type === 'text') s += esc(x.text)
    else if (x.type === 'link') s += x.text ? `<${x.url}|${esc(x.text)}>` : `<${x.url}>`
    else if (x.type === 'user') s += `<@${x.user_id}>`
    else if (x.type === 'usergroup') s += `<!subteam^${x.usergroup_id}>`
    else if (x.type === 'channel') s += `<#${x.channel_id}>`
    else if (x.type === 'broadcast') s += `<!${x.range}>`
    else if (x.type === 'emoji') s += `:${x.name}:`
    else s += esc(x.text || x.fallback || '')
  })
  return s
}

// The plain text of a block in Slack's message format, sent as `text` next
// to the block (notifications, and clients that can't show the block).
export function richTextFallback(block) {
  const parts = (block?.elements || []).map((el) => {
    if (el.type === 'rich_text_list') {
      const pad = '    '.repeat(el.indent || 0)
      return (el.elements || [])
        .map((item, i) => `${pad}${el.style === 'ordered' ? `${(el.offset || 0) + i + 1}.` : '•'} ${inlineText(item)}`)
        .join('\n')
    }
    if (el.type === 'rich_text_quote') return inlineText(el).split('\n').map((l) => `> ${l}`).join('\n')
    if (el.type === 'rich_text_preformatted') return '```' + inlineText(el) + '```'
    return inlineText(el)
  })
  let out = ''
  for (const p of parts) out += out && !out.endsWith('\n') ? `\n${p}` : p
  return out.trim()
}
