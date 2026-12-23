'use strict'
const $ = (s) => document.querySelector(s)
const shell = $('#shell'),
  modal = $('#modal')
const F = Forge
const esc = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const uid = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (x) => x.toString(16).padStart(8, '0')).join('')
const date = (ms) =>
  new Date(ms).toLocaleDateString('es-CL', { month: 'short', day: 'numeric', year: 'numeric' })
const size = (n) => (n >= 2 ** 30 ? (n / 2 ** 30).toFixed(2) + ' GiB' : (n / 2 ** 20).toFixed(1) + ' MiB')
const count = (n) =>
  n >= 1e9
    ? (n / 1e9).toFixed(2) + ' B'
    : n >= 1e6
      ? (n / 1e6).toFixed(1) + ' M'
      : n.toLocaleString('es-CL')
const paths = {
  logo: 'M12 2 3 7l9 5 9-5-9-5ZM3 12l9 5 9-5M3 17l9 5 9-5',
  chat: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 3V6a2 2 0 0 1 2-2ZM8 9h8M8 13h5',
  models: 'M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10M8 5l9 5',
  train: 'M3 18h4V9H3zm7 0h4V4h-4zm7 0h4v-6h-4zM3 21h18',
  settings: 'M3 6h5m4 0h9M3 12h10m4 0h4M3 18h3m4 0h11M8 4v4h4V4H8zm5 6v4h4v-4h-4zm-7 6v4h4v-4H6z',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  up: 'M12 20V4m-7 7 7-7 7 7',
  file: 'M3 8V5h7l2 3h9v12H3V8ZM3 11h18',
  link: 'M9 15l6-6m-5-2 3-3a5 5 0 0 1 7 7l-3 3M7 10l-3 3a5 5 0 0 0 7 7l3-3',
  close: 'M5 5l14 14M19 5 5 19',
  stop: 'M6 6h12v12H6z',
  edit: 'M4 16 16 4l4 4L8 20H4zM13 7l4 4',
  bin: 'M4 6h16m-14 0 1 15h10l1-15m-9 0V3h6v3m-5 4v7m4-7v7',
  eject: 'M4 15 12 5l8 10H4zm0 4h16',
  history: 'M4 10a8 8 0 1 1 1 7M4 4v6h6m2-3v6l3 1',
  lock: 'M6 10h12v10H6zM8 10V7a4 4 0 1 1 8 0v3M12 14v2',
  refresh: 'M4 11a8 8 0 0 1 14-5l2 3M20 4v5h-5M20 13a8 8 0 0 1-14 5l-2-3m0 5v-5h5',
}
const icon = (key, n = 18) =>
  key
    ? `<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[key]}"/></svg>`
    : ''
function btn(action, label, svg = '', classes = '', id = '', disabled = false, compact = false) {
  return `<button type="button" class="${classes}" data-act="${action}" data-id="${esc(id)}" title="${esc(label)}" aria-label="${esc(label)}" ${disabled ? 'disabled' : ''}>${icon(svg)}${compact ? '' : esc(label)}</button>`
}
const mini = (a, title, i, id = '', off = false, cls = '') =>
  btn(a, title, i, 'ghost square ' + cls, id, off, true)
const options = (items, value) =>
  items
    .map(
      ([key, label]) =>
        `<option value="${esc(key)}" ${String(key) === String(value) ? 'selected' : ''}>${esc(label)}</option>`,
    )
    .join('')
const levels = F.names.map((name, i) => [i, name])
const select = (name, label, opts, value) =>
  `<label>${esc(label)}<select name="${name}">${options(opts, value)}</select></label>`
const field = (key, label, value, props = '') =>
  `<label>${esc(label)}<input name="${key}" value="${esc(value)}" ${props}></label>`
const numeric = (key, label, value, min, max, step = 1, required = true) =>
  field(
    key,
    label,
    value,
    `type="number" min="${min}" max="${max}" step="${step}" ${required ? 'required' : ''}`,
  )
const area = (name, label, value, extra = '') =>
  `<label>${esc(label)}<textarea rows="3" name="${name}" ${extra}>${esc(value)}</textarea></label>`
let state,
  models = [],
  device = {},
  loaded = '',
  folder = '',
  page = 'chat',
  tab = 'data',
  query = '',
  filter = 'all',
  busy = '',
  selected = new Set(),
  seq = 0,
  running = '',
  dataPage = 0
const pending = new Map()
let timer,
  saveTimer,
  editing = false,
  stream = null
function toast(text) {
  const t = $('#toast')
  t.textContent = text
  t.hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => (t.hidden = true), 5500)
}
const problem = (e) => {
  if (modal.open && $('.dialogError')) $('.dialogError').textContent = e.message
  else toast(e.message || String(e))
}
function rpc(op, args = {}, event = () => {}) {
  return new Promise((resolve, reject) => {
    const rid = ++seq,
      r = { rid, op, ...args }
    pending.set(rid, { resolve, reject, event })
    if (window.webkit?.messageHandlers?.localforge)
      window.webkit.messageHandlers.localforge.postMessage(JSON.stringify(r))
    else if (window.lfPost)
      window.lfPost(r).catch((e) => {
        pending.delete(rid)
        reject(e)
      })
    else {
      pending.delete(rid)
      reject(Error('No se detectó el motor nativo.'))
    }
  })
}
window.receive = (msg) => {
  const cb = pending.get(msg.rid)
  if (!cb) return
  if ('loaded' in msg) loaded = msg.loaded
  if (msg.event) {
    cb.event(msg.event)
    return
  }
  pending.delete(msg.rid)
  if (msg.error) cb.reject(Error(msg.error))
  else cb.resolve(msg.value)
}
function save() {
  clearTimeout(saveTimer)
  return rpc('save', { state })
}
function later() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => save().catch(problem), 280)
}
function commit() {
  render()
  save().catch(problem)
}
function catalog(data) {
  if (!data) return
  models = data.models
  folder = data.folder
  if (data.warnings?.length) toast(data.warnings.slice(0, 3).join('\n'))
  if (data.selected) chat().model = data.selected
  selected.clear()
}
const chat = () => state.chats.find((c) => c.id === state.active) || state.chats[0]
const model = (id = chat()?.model) => models.find((m) => m.id === id)
const pref = (m) => state.prefs[m.id] || {}
const title = (m) => (m ? pref(m).name || m.name : 'Modelo ausente')
const config = (m = model(), c = chat()) => F.config(state, m, c, device.mobile)
const topic = (c) => c.messages[0]?.text.slice(0, 52) || 'Nuevo chat'
const ds = () => state.datasets.find((x) => x.id === state.dataset) || state.datasets[0]
const newChat = (id = '') => ({ id: uid(), model: id, messages: [], draft: '', effort: null })
const dataset = (name) => ({ id: uid(), name, rows: [] })
const idle = () => !busy && !running
const modelOptions = () => [['', 'Selecciona un modelo'], ...models.map((m) => [m.id, title(m)])]
function dialog(title, body, submit, fn) {
  modal.innerHTML = `<form class="stack"><div class="bar"><h2>${esc(title)}</h2>${mini('close', 'Cerrar', 'close')}</div>${body}<div role="alert" class="dialogError"></div>${submit ? `<div class="actions">${btn('close', 'Cancelar')}<button class="primary" type="submit">${esc(submit)}</button></div>` : ''}</form>`
  const form = modal.querySelector('form')
  form.onsubmit = async (ev) => {
    ev.preventDefault()
    if (!submit || editing) return
    try {
      editing = true
      await fn(Object.fromEntries(new FormData(form)), form)
      modal.close()
    } catch (e) {
      problem(e)
    } finally {
      editing = false
    }
  }
  if (!modal.open) modal.showModal()
}
const confirmAction = (title, body, fn) => dialog(title, `<p>${esc(body)}</p>`, 'Confirmar', fn)
const newName = (title, v, fn) =>
  dialog(title, field('name', 'Nombre', v, 'maxlength="100" required'), 'Guardar', ({ name }) => {
    if (!name.trim()) throw Error('Escribe un nombre')
    fn(name.trim())
    commit()
  })
function recent() {
  return state.chats
    .map(
      (c) =>
        `<button class="ghost ${c.id === chat().id ? 'chosen' : ''}" data-act="open" data-id="${c.id}">${icon('chat', 16)}<span class="truncate">${esc(topic(c))}</span></button>`,
    )
    .join('')
}
function render() {
  document.documentElement.classList.toggle(
    'dark',
    state.theme === 'dark' ||
      (state.theme === 'auto' && matchMedia('(prefers-color-scheme:dark)').matches),
  )
  const nav = [
    ['chat', 'Chat'],
    ['models', 'Modelos'],
    ['train', 'Entrenamiento'],
    ['settings', 'Ajustes'],
  ]
  const before = $('main')?.scrollTop || 0
  shell.innerHTML = `<aside><div class="row brand"><span class="mark">${icon('logo', 23)}</span><b>LocalForge</b></div>
 ${btn('new', 'Nuevo chat', 'plus', 'primary')}
 <nav>${nav.map(([n, label]) => btn('page', label, n, 'ghost ' + (page === n ? 'current' : ''), n)).join('')}</nav>
 <div class="recent"><div class="eyebrow">Recientes</div>${recent()}</div>
 <footer><div class="row">${icon('lock', 16)} <small>Inferencia local</small></div><div class="note truncate">${esc(running ? 'Entrenando…' : loaded ? title(model(loaded)) : 'Sin modelo en memoria')}</div></footer></aside>
 <main class="${page === 'chat' ? 'chat' : ''}">${{ chat: chatView, models: modelView, settings: settingsView, train: trainView }[page]()}</main>`
  if (page === 'chat') {
    scrollEnd()
    resizeInput()
  } else $('main').scrollTop = before
}
function go(next) {
  page = next
  render()
  $('main').scrollTop = 0
}
function scrollEnd() {
  const el = $('.thread')
  if (el) el.scrollTop = el.scrollHeight
}
function resizeInput() {
  let e = $('#draft')
  if (e) {
    e.style.height = 'auto'
    e.style.height = Math.min(155, e.scrollHeight) + 'px'
  }
}
function chatView() {
  const c = chat(),
    m = model(),
    e = F.level(state, m, c),
    cfg = m && config(),
    streaming = stream && stream.id === c.id
  const rows = c.messages
    .map(
      (
        msg,
        i,
      ) => `<div class="message ${msg.role}"><small>${msg.role === 'user' ? 'Tú' : esc(msg.name || 'Asistente')}</small><div class="bubble">${esc(msg.text)}</div>
 <div class="actions">${mini('editMsg', 'Editar', 'edit', i, !!stream)}${mini('delMsg', 'Borrar', 'bin', i, !!stream)}</div></div>`,
    )
    .join('')
  const empty = `<div class="welcome stack"><div class="hero">${icon(m ? 'chat' : 'models', 38)}</div>
 <h1>${m ? '¿Qué quieres explorar?' : models.length ? 'Elige un modelo para empezar' : 'Añade tu primer modelo'}</h1>
 <p>${m ? esc(title(m)) + ' · ' + esc(m.quant) + ' · ' + size(m.size) : models.length ? 'Selecciona un modelo en la barra superior o abre tu biblioteca.' : 'Importa un archivo GGUF desde tu equipo o usa un enlace HTTPS. Tus conversaciones se guardan en este dispositivo.'}</p>
 ${m ? btn('editModel', 'Configurar modelo', 'settings', '', m.id) : models.length ? btn('page', 'Abrir biblioteca', 'models', 'primary', 'models') : `<div class="row">${btn('file', 'Importar GGUF', 'file', 'primary', '', !idle())}${btn('url', 'Desde URL', 'link', '', '', !idle())}</div>`}</div>`
  return `<div class="top">${mini('history', 'Historial', 'history', '', '', 'onlymobile')}
 <select id="activeModel" aria-label="Modelo activo" ${stream ? 'disabled' : ''}>${options(modelOptions(), m?.id || '')}</select>
 ${m ? mini('editModel', 'Ajustes del modelo', 'settings', m.id) : ''}
 <div class="space"></div>${loaded ? mini('unload', 'Expulsar ' + title(model(loaded)), 'eject', '', !idle(), 'good') : ''}
 ${mini('new', 'Nuevo chat', 'plus')}${mini('delChat', 'Eliminar conversación', 'bin', c.id, !!stream)}
 </div>
 <div class="thread">${rows || streaming ? `<div class="messages">${rows}${streaming ? `<div class="message"><small id="progress">${esc(stream.label)}</small><div id="answer" class="bubble">${esc(stream.text)}</div></div>` : ''}</div>` : empty}</div>
 <div class="compose"><div class="entry">
 <textarea rows="2" placeholder="${m ? 'Escribe un mensaje…' : 'Selecciona un modelo para conversar'}" id="draft" aria-label="Mensaje" ${!m ? 'disabled' : ''}>${esc(c.draft)}</textarea>
 <div class="bar"><div class="row effort">
 ${mini('less', 'Bajar esfuerzo', 'minus', '', e === 0)}
 <select id="effort" aria-label="Esfuerzo de este chat">${options([['', 'Heredar'], ...levels], e)}</select>
 ${mini('more', 'Subir esfuerzo', 'plus', '', e === 4)}
 </div>${stream ? btn('stop', 'Detener', 'stop', 'primary') : btn('send', 'Enviar', 'up', 'primary', '', !m || !idle())}</div></div>
 <div class="note">${busy && busy !== 'chat' ? esc(busy) : running ? 'Entrenamiento en curso. Puedes revisar la cola.' : cfg ? `${cfg.thinking ? 'Razonamiento · ' + cfg.budget + ' tokens' : 'Sin razonamiento detectado · muestreo normal'} · máx. ${cfg.max} · T ${cfg.temp} · p ${cfg.p} · ${c.effort == null ? 'heredado' : 'este chat'}` : 'La app no incluye modelos. Solo se conecta al descargar una URL.'}</div></div>`
}
async function sendChat() {
  if (!idle() || !model()) return
  const c = chat(),
    text = c.draft.trim(),
    cfg = config(),
    name = title(model())
  if (!text) return
  c.messages.push({ role: 'user', text })
  c.draft = ''
  busy = 'chat'
  stream = { id: c.id, text: '', label: 'Cargando ' + name + '…' }
  render()
  try {
    await save()
    const answer = await rpc('chat', { config: cfg, messages: c.messages }, (x) => {
      if (x.notice) toast(x.notice)
      if (x.spent) stream.label = 'Procesando · ' + x.spent + ' / ' + cfg.budget
      if ('delta' in x) {
        stream.text += x.delta
        stream.label = name
      }
      if ($('#answer')) {
        $('#answer').textContent = stream.text
        $('#progress').textContent = stream.label
        scrollEnd()
      }
    })
    if (answer.text) c.messages.push({ role: 'assistant', name, text: answer.text })
    else if (!answer.stopped) toast('No hubo respuesta visible. Revisa la plantilla y el presupuesto.')
  } catch (e) {
    c.draft = text
    c.messages.pop()
    problem(e)
  } finally {
    busy = ''
    stream = null
    commit()
    pump()
  }
}
function setEffort(n) {
  chat().effort = n === '' ? null : Math.max(0, Math.min(4, +n))
  commit()
}
function editMessage(i) {
  const m = chat().messages[i]
  dialog('Editar mensaje', area('text', 'Mensaje', m.text, 'required'), 'Guardar', (d) => {
    if (!d.text.trim()) throw Error('El mensaje está vacío')
    m.text = d.text
    commit()
  })
}
function modelView() {
  return `<div class="page"><header class="bar"><div><h1>Modelos</h1><p>${models.length} en la biblioteca · ${size(models.reduce((sum, m) => sum + m.size, 0))}</p></div>
 <div class="row">${btn('url', 'Desde URL', 'link', '', '', !idle())}${btn('file', 'Importar GGUF', 'plus', 'primary', '', !idle())}</div></header>
 <div class="stack panel">
 <div class="bar"><div class="fit"><div class="eyebrow">Carpeta de modelos</div><p class="note">${esc(folder)}</p></div>
 <div class="row">${btn('folder', 'Cambiar', 'file', '', '', !idle())}${mini('scan', 'Volver a detectar, incluidos los ocultos', 'refresh', '', !idle())}</div></div>
 <div class="row filter"><input type="search" id="search" class="fit" placeholder="Nombre, etiqueta, nota o cuantización" value="${esc(query)}" aria-label="Buscar modelos">
 <select id="filter" aria-label="Filtrar">${options([['all', 'Todos'], ['loaded', 'En memoria'], ['thinking', 'Razonamiento'], ['disk', 'En disco'], ...Array.from(new Set(models.map((m) => m.quant))).map((q) => [q, q])], filter)}</select></div>
 <div class="bar">${btn('all', 'Seleccionar visibles', '', 'ghost')}${btn('bulk', 'Quitar selección (' + selected.size + ')', 'bin', 'delete', '', !selected.size || !idle())}</div></div>
 ${busy ? `<p class="pill">${esc(busy)}</p>` : ''}<div id="modelList" class="models">${cards()}</div></div>`
}
function visible() {
  return models.filter((m) => {
    const x = pref(m)
    return (
      [title(m), x.tags, x.notes, m.quant, m.arch, m.file]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase()) &&
      (filter === 'all' ||
        (filter === 'loaded' && loaded === m.id) ||
        (filter === 'thinking' && config(m, null).thinking) ||
        (filter === 'disk' && !m.owned) ||
        m.quant === filter)
    )
  })
}
function cards() {
  return (
    visible()
      .map((m) => {
        const inRam = loaded === m.id,
          x = pref(m)
        return `<article class="model panel">
 <div class="row"><input aria-label="Seleccionar ${esc(title(m))}" type="checkbox" data-check="${m.id}" ${selected.has(m.id) ? 'checked' : ''}>
 <div class="fit"><div class="title truncate">${esc(title(m))}</div><small>${esc(m.arch)} · ${m.owned ? 'Copia local' : 'Detectado en disco'}</small></div>
 <span class="pill ${inRam ? 'good' : ''}"><i class="dot"></i>${inRam ? 'En memoria' : 'Disponible'}</span></div>
 <div class="meta">${[
   ['Tamaño', size(m.size)],
   ['Cuantización', m.quant],
   ['Parámetros', count(m.params)],
   ['Importado', date(m.date)],
 ]
   .map(([k, v]) => `<div><small>${k}</small><strong>${esc(v)}</strong></div>`)
   .join('')}</div>
 ${
   x.tags
     ? `<div class="row">${x.tags
         .split(',')
         .filter(Boolean)
         .map((s) => `<span class="pill">${esc(s.trim())}</span>`)
         .join('')}</div>`
     : ''
 }
 ${x.notes ? `<p class="muted">${esc(x.notes)}</p>` : ''}
 ${m.origin ? btn('record', 'Ver entrenamiento', 'train', 'ghost', m.origin) : ''}
 <div class="bar"><select data-level="${m.id}" aria-label="Esfuerzo del modelo" style="width:auto">${options([['', 'Global · ' + F.names[state.effort]], ...levels], x.effort ?? '')}</select>
 <div class="row">${mini('editModel', 'Editar ajustes', 'settings', m.id)}${mini('remove', 'Quitar modelo', 'bin', m.id, !idle())}
 ${btn(inRam ? 'unload' : 'load', inRam ? 'Expulsar' : 'Cargar', inRam ? 'eject' : '', '', m.id, !idle())}${btn('use', 'Chat', 'chat', 'primary', m.id, !!stream)}</div></div></article>`
      })
      .join('') ||
    `<div class="panel welcome stack">${icon('models', 32)}<h2>${models.length ? 'Sin coincidencias' : 'La biblioteca está vacía'}</h2><p>${models.length ? 'Prueba otro filtro.' : 'Añade un GGUF o selecciona una carpeta donde ya tengas modelos.'}</p></div>`
  )
}
function editModel(id) {
  const m = model(id),
    x = pref(m),
    c = config(m, null),
    override = x.tuning?.[c.effort] || {}
  const adapters = state.jobs.filter(
    (j) => j.status === 'done' && j.spec.config.id === id && j.spec.hp.mode === 'lite',
  )
  dialog(
    'Ajustes del modelo',
    `${field('name', 'Nombre', title(m), 'maxlength="160" required')}${field('tags', 'Etiquetas separadas por comas', x.tags)}
 ${area('notes', 'Notas', x.notes)}<div class="grid">
 ${numeric('context', 'Contexto', c.context, 128, device.mobile ? 8192 : 131072)}
 ${numeric('threads', 'Hilos de CPU', c.threads, 1, 128)}
 ${numeric('gpu', 'Capas GPU', c.gpu, 0, 999)}
 ${numeric('k', 'Top_k', c.k, 0, 1000)}
 ${numeric('temp', 'Temperatura · ' + F.names[c.effort], override.temp ?? '', 0, 2, 0.01, false)}
 ${numeric('p', 'Top_p · ' + F.names[c.effort], override.p ?? '', 0.01, 1, 0.01, false)}
 </div><small>Deja temperatura y top_p vacíos para usar la escala. ${device.gpu ? '' : 'Esta compilación o equipo usa la CPU.'}</small>
 ${select(
   'support',
   'Razonamiento',
   [
     ['auto', 'Automático'],
     ['on', 'Delimitadores <think>'],
     ['off', 'Desactivado'],
   ],
   x.support || 'auto',
 )}
 ${select(
   'template',
   'Plantilla de conversación',
   [
     ['auto', 'La del GGUF'],
     ['chatml', 'ChatML'],
     ['llama3', 'Llama 3'],
     ['mistral-v3', 'Mistral v3'],
     ['gemma', 'Gemma'],
     ['plain', 'Texto simple'],
   ],
   c.template,
 )}
 ${area('system', 'Prompt de sistema', c.system)}
 ${select('adapter', 'Adaptador de salida', [['', 'Sin adaptador'], ...adapters.map((j) => [j.spec.uid, j.spec.dataset + ' · ' + date(j.spec.date)])], c.adapter)}
 <small>SHA-256 · ${esc(id)}</small>`,
    'Guardar',
    (v) => {
      if (!v.name.trim()) throw Error('Elige un nombre')
      for (const k of ['context', 'threads', 'gpu', 'k']) v[k] = Number(v[k])
      const tuning = { ...x.tuning },
        over = {}
      for (const k of ['temp', 'p']) {
        if (v[k] !== '') over[k] = +v[k]
        delete v[k]
      }
      tuning[c.effort] = over
      state.prefs[id] = { ...x, ...v, tuning }
      commit()
    },
  )
}
async function operation(op, args = {}, label = 'Procesando…') {
  if (!idle()) throw Error('Espera a que termine la operación actual.')
  busy = label
  render()
  try {
    const result = await rpc(op, args)
    if (result?.models) catalog(result)
    if (result?.selected) {
      query = ''
      filter = 'all'
      page = 'models'
    }
    return result
  } finally {
    busy = ''
    commit()
    pump()
  }
}
function importModel(url) {
  dialog(
    url ? 'Importar desde URL' : 'Importar GGUF',
    `${url ? field('source', 'Enlace directo HTTPS', '', 'type="url" required pattern="https://.+"') : ''}
 ${field('sha', 'SHA-256 esperado (opcional)', '', 'pattern="[a-fA-F0-9]{64}" maxlength="64"')}
 <p class="muted">Se verifican la cabecera y los tensores. Añade el hash publicado por una fuente de confianza para comprobar que el archivo coincide. Se guardará una copia local.</p>`,
    url ? 'Descargar' : 'Elegir archivo',
    async (v) => {
      modal.close()
      await operation(
        url ? 'url' : 'file',
        v,
        url ? 'Descargando y verificando…' : 'Importando y verificando…',
      )
    },
  )
}
function removeModels(ids) {
  let copies = ids.filter((id) => model(id)?.owned).length
  confirmAction(
    'Quitar ' + ids.length + ' modelo(s)',
    `Se borrarán ${copies} copias locales y se desvincularán ${ids.length - copies} archivos externos. Se conserva el historial. Esta acción no se puede deshacer.`,
    async () => {
      modal.close()
      await operation('remove', { ids }, 'Quitando modelos…')
    },
  )
}
function settingsView() {
  return `<div class="page"><header><h1>Ajustes</h1><p>Preferencias del dispositivo y escala de esfuerzo.</p></header>
 <div class="panel grid">${select(
   'theme',
   'Apariencia',
   [
     ['auto', 'Sistema'],
     ['light', 'Claro'],
     ['dark', 'Oscuro'],
   ],
   state.theme,
 )}
 ${select('defaultLevel', 'Esfuerzo global', levels, state.effort)}</div>
 <form class="panel stack" id="scale"><div class="bar"><h2>Escala de esfuerzo</h2>${btn('reset', 'Restablecer', 'refresh', 'ghost')}</div>
 <p class="muted">El chat tiene prioridad sobre el modelo y el modelo sobre el valor global. El máximo incluye el razonamiento y se limita al espacio de contexto disponible.</p>
 ${state.scale
   .map(
     (s, i) => `<div class="scale"><h3>${F.names[i]}</h3><div class="level">
 ${numeric('budget' + i, 'Pensar', s.budget, 0, 65536)}${numeric('max' + i, 'Máximo', s.max, 2, 131072)}${numeric('temp' + i, 'Temp.', s.temp, 0, 2, 0.01)}${numeric('p' + i, 'Top_p', s.p, 0.01, 1, 0.01)}</div></div>`,
   )
   .join('')}
 <button type="submit" class="primary">Guardar escala</button></form>
 <div class="panel stack"><h2>LocalForge 0.1.0</h2><p class="muted">El historial, los datasets y las preferencias se guardan en JSON local sin cifrado adicional. El dispositivo puede incluirlos en copias de seguridad. Solo la importación por URL realiza descargas desde la app.</p>${btn('licenses', 'Licencias de terceros')}</div></div>`
}
