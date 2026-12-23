'use strict'
const Forge = (() => {
  const names = ['Mínimo', 'Bajo', 'Medio', 'Alto', 'Máximo']
  const defaults = () =>
    [
      [0, 256, 0.3, 0.8],
      [128, 512, 0.45, 0.85],
      [512, 1536, 0.6, 0.9],
      [1536, 3072, 0.65, 0.95],
      [4096, 6144, 0.7, 0.97],
    ].map(([budget, max, temp, p]) => ({ budget, max, temp, p }))
  function level(state, model, chat) {
    return chat?.effort ?? state.prefs[model?.id]?.effort ?? state.effort
  }
  function config(state, model, chat, mobile = false) {
    if (!model) throw Error('Primero importa y selecciona un modelo.')
    const pref = state.prefs[model.id] || {}
    const effort = level(state, model, chat),
      sampling = state.scale[effort]
    const thinking = pref.support === 'on' || (pref.support !== 'off' && model.thinking)
    return {
      id: model.id,
      effort,
      thinking,
      threads: pref.threads ?? 4,
      context: pref.context ?? (mobile ? 2048 : 4096),
      gpu: pref.gpu ?? (mobile ? 99 : 0),
      k: pref.k ?? 40,
      template: pref.template || 'auto',
      system: pref.system || '',
      adapter: pref.adapter || '',
      ...sampling,
      ...(pref.tuning?.[effort] || {}),
      budget: thinking ? sampling.budget : 0,
    }
  }
  function pair(q, a, index = 1) {
    if (typeof q !== 'string' || typeof a !== 'string' || !q.trim() || !a.trim())
      throw Error('Ejemplo ' + index + ' incompleto. Se necesitan dos textos.')
    return { q: q.trim(), a: a.trim() }
  }
  function csv(text) {
    const rows = []
    let row = [],
      s = '',
      quoted = false,
      endQuote = false
    const sep = /^(?:q|question|pregunta|prompt);/i.test(text) ? ';' : ','
    for (let i = 0; i <= text.length; i++) {
      const ch = text[i] ?? '\n'
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') {
          s += '"'
          i++
        } else if (ch === '"') {
          quoted = false
          endQuote = true
        } else s += ch
      } else if (ch === '"' && !s && !endQuote) quoted = true
      else if (ch === sep || ch === '\n') {
        row.push(s)
        s = ''
        endQuote = false
        if (ch === '\n') {
          if (row.some((cell) => cell.trim())) rows.push(row)
          row = []
        }
      } else if (endQuote || ch === '"') throw Error('Comillas no válidas en CSV')
      else s += ch
    }
    if (quoted) throw Error('Comillas sin cerrar en CSV')
    if (
      rows[0] &&
      /^(q|question|pregunta|prompt)$/i.test(rows[0][0].trim()) &&
      /^(a|answer|respuesta|completion|response)$/i.test(rows[0][1]?.trim())
    )
      rows.shift()
    return rows.map((r, i) => {
      if (r.length !== 2) throw Error('Fila ' + (i + 1) + ' del CSV. Usa dos columnas.')
      return pair(...r, i + 1)
    })
  }
  function fromMessages(messages) {
    const rows = []
    for (let i = 1; i < messages.length; i++) {
      const x = messages[i - 1],
        y = messages[i]
      if (x.role === 'user' && y.role === 'assistant' && (y.text || y.content)?.trim())
        rows.push(pair(x.text ?? x.content, y.text ?? y.content, i))
    }
    return rows
  }
  function parse(name, text) {
    text = text
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .trim()
    const ext = name.toLowerCase().split('.').pop()
    if (!text) throw Error('Archivo vacío')
    let rows
    if (ext === 'csv') rows = csv(text)
    else if (ext === 'jsonl') {
      rows = text.split('\n').flatMap((line, i) => {
        if (!line.trim()) return []
        let item
        try {
          item = JSON.parse(line)
        } catch {
          throw Error('JSON no válido en línea ' + (i + 1))
        }
        if (Array.isArray(item?.messages)) {
          const data = fromMessages(item.messages)
          if (!data.length) throw Error('Sin turnos completos en línea ' + (i + 1))
          return data
        }
        return [
          pair(
            item?.q ?? item?.question ?? item?.pregunta ?? item?.prompt ?? item?.instruction,
            item?.a ??
              item?.answer ??
              item?.respuesta ??
              item?.completion ??
              item?.response ??
              item?.output,
            i + 1,
          ),
        ]
      })
    } else if (ext === 'txt') {
      const parts = text.includes('\t')
        ? text
            .split('\n')
            .filter(Boolean)
            .map((line) => line.split('\t'))
        : text.split(/\n\s*\n/).map((row) => row.split('\n'))
      rows = parts.map(([q, ...a], i) => pair(q, a.join('\n'), i + 1))
    } else throw Error('Usa JSONL, CSV o TXT')
    if (!rows.length) throw Error('No hay ejemplos válidos')
    return rows
  }
  function stats(rows) {
    const seen = new Set()
    let tokens = 0,
      dupes = 0
    rows.forEach(({ q, a }, i) => {
      pair(q, a, i + 1)
      const id = JSON.stringify([q, a])
      if (seen.has(id)) dupes++
      seen.add(id)
      tokens += Math.ceil((Array.from(q).length + Array.from(a).length) / 3.5) + 8
    })
    return { tokens, dupes }
  }
  function estimate(m, h, context, device) {
    if (!m) return null
    const gib = 2 ** 30,
      lite = h.mode === 'lite',
      quant = h.mode === 'qlora',
      params = m.params
    const base = params * (quant ? 0.7 : device.dedicated ? 2 : 4)
    const activation = h.batch * Math.min(4096, context) * Math.max(2048, Math.sqrt(params / 128)) * 90
    const optimizer = params * 0.003 * (h.rank / 8) * 16
    let ram = lite
      ? m.size + (0.42 + h.rank * 0.005) * gib
      : device.dedicated
        ? 1.5 * gib + base * 0.25
        : base + activation + optimizer + gib
    let vram = lite || !device.dedicated ? 0 : base + activation + optimizer + 0.75 * gib
    return {
      ram,
      vram,
      warning:
        ram > device.ram ||
        vram > (device.dedicated || 0) ||
        (quant && !device.dedicated) ||
        (lite && m.size > 1.5 * gib),
    }
  }
  function validateScale(scale) {
    for (const x of scale)
      if (
        !Number.isInteger(x.budget) ||
        !Number.isInteger(x.max) ||
        x.budget < 0 ||
        x.budget > 65536 ||
        x.max < 2 ||
        x.max > 131072 ||
        x.budget >= x.max - 1 ||
        !(x.temp >= 0 && x.temp <= 2) ||
        !(x.p >= 0.01 && x.p <= 1)
      )
        throw Error('Deja al menos dos tokens fuera del presupuesto. Revisa la temperatura y top_p.')
    return scale
  }
  return { names, defaults, level, config, pair, parse, fromMessages, stats, estimate, validateScale }
})()
if (typeof module !== 'undefined') module.exports = Forge
