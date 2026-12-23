async function action(a, id) {
  const c = chat(),
    j = jobBy(id)
  switch (a) {
    case 'page':
      go(id)
      break
    case 'close':
      modal.close()
      break
    case 'history':
      dialog('Conversaciones', `<div class="stack">${recent()}</div>`)
      break
    case 'new': {
      const n = newChat(c.model)
      state.chats.unshift(n)
      state.active = n.id
      page = 'chat'
      commit()
      break
    }
    case 'open':
      modal.close()
      state.active = id
      page = 'chat'
      commit()
      break
    case 'delChat':
      confirmAction(
        'Eliminar conversación',
        'Se borrarán todos los mensajes de esta conversación.',
        () => {
          state.chats = state.chats.filter((x) => x.id !== id)
          if (!state.chats.length) state.chats.push(newChat(c.model))
          state.active = state.chats[0].id
          commit()
        },
      )
      break
    case 'editMsg':
      editMessage(+id)
      break
    case 'delMsg':
      confirmAction('Borrar mensaje', 'Este mensaje saldrá del historial.', () => {
        c.messages.splice(+id, 1)
        commit()
      })
      break
    case 'send':
      await sendChat()
      break
    case 'stop':
      await rpc('control')
      break
    case 'less':
    case 'more':
      setEffort(F.level(state, model(), c) + (a === 'less' ? -1 : 1))
      break
    case 'use':
      c.model = id
      page = 'chat'
      commit()
      break
    case 'file':
    case 'url':
      importModel(a === 'url')
      break
    case 'folder':
      if (device.mobile)
        newName('Subcarpeta de Archivos · letras, números, - o _', folder, (name) =>
          operation('folder', { source: name }).catch(problem),
        )
      else await operation('folder')
      break
    case 'scan':
      await operation('scan', { restore: true }, 'Verificando modelos…')
      break
    case 'unload':
      await operation('unload')
      break
    case 'load':
      await operation('load', { config: config(model(id), null) }, 'Cargando modelo…')
      break
    case 'remove':
      removeModels([id])
      break
    case 'all':
      selected = new Set(visible().map((m) => m.id))
      render()
      break
    case 'bulk':
      removeModels([...selected])
      break
    case 'editModel':
      editModel(id)
      break
    case 'reset':
      state.scale = F.defaults()
      commit()
      break
    case 'licenses':
      dialog('Licencias', `<pre class="log" style="max-height:58vh">${esc(window.lfLicenses)}</pre>`)
      break
    case 'tab':
      tab = id
      render()
      break
    case 'newData':
      newName('Crear dataset', '', (name) => {
        const d = dataset(name)
        state.datasets.push(d)
        state.dataset = d.id
        dataPage = 0
      })
      break
    case 'renameData':
      newName('Renombrar dataset', ds().name, (name) => (ds().name = name))
      break
    case 'deleteData':
      confirmAction(
        'Eliminar dataset',
        'Los trabajos existentes conservan su propia copia de los ejemplos.',
        () => {
          const key = ds().id
          state.datasets = state.datasets.filter((d) => d.id !== key)
          if (!state.datasets.length) state.datasets.push(dataset('Mis ejemplos'))
          state.dataset = state.datasets[0].id
          commit()
        },
      )
      break
    case 'pair':
      editPair(id)
      break
    case 'prevData':
      dataPage--
      render()
      break
    case 'nextData':
      dataPage++
      render()
      break
    case 'dropPair':
      ds().rows.splice(+id, 1)
      commit()
      break
    case 'fromChat':
      dialog(
        'Importar conversación',
        select(
          'source',
          'Conversación',
          state.chats.map((c) => [c.id, topic(c)]),
          c.id,
        ),
        'Añadir pares',
        (v) => {
          addRows(F.fromMessages(state.chats.find((c) => c.id === v.source).messages))
        },
      )
      break
    case 'importData': {
      const r = await operation('dataset')
      if (r) addRows(F.parse(r.name, r.text))
      break
    }
    case 'base': {
      const p = await rpc('base')
      if (p) {
        state.base = p
        commit()
      }
      break
    }
    case 'pause':
    case 'cancel':
      if (j.status === 'running') {
        await rpc('control', { pause: a === 'pause' })
        logJob(j, { log: 'Solicitud enviada. Esperando un punto seguro…' })
      } else {
        j.status = 'cancelled'
        commit()
      }
      break
    case 'retry':
      j.status = 'pending'
      commit()
      pump()
      break
    case 'export':
      await rpc('export', { uid: id })
      break
    case 'merge':
      mergeJob(j)
      break
    case 'apply': {
      const m = model(j.spec.config.id)
      if (!m) throw Error('Falta la base del adaptador en esta carpeta.')
      state.prefs[m.id] = { ...pref(m), adapter: id }
      c.model = m.id
      page = 'chat'
      commit()
      toast('Adaptador activo para ' + title(m))
      break
    }
    case 'record':
      record(id)
      break
  }
}
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-act]')
  if (el && !el.disabled) action(el.dataset.act, el.dataset.id).catch(problem)
})
function syncTraining() {
  const f = $('#setup')
  if (!f) return
  const data = Object.fromEntries(new FormData(f))
  state.trainModel = data.trainModel
  for (const k in state.hp) state.hp[k] = ['mode', 'scheduler'].includes(k) ? data[k] : Number(data[k])
  $('#estimate').innerHTML = estimateView()
  later()
}
shell.addEventListener('input', (e) => {
  const t = e.target
  if (t.id === 'draft') {
    chat().draft = t.value
    resizeInput()
    later()
  }
  if (t.id === 'search') {
    query = t.value
    $('#modelList').innerHTML = cards()
  }
  if (t.closest('#setup') && t.type === 'number') syncTraining()
})
shell.addEventListener('change', (e) => {
  const t = e.target
  if (t.id === 'effort') return setEffort(t.value)
  if (t.id === 'activeModel') {
    chat().model = t.value
    commit()
  }
  if (t.id === 'filter') {
    filter = t.value
    $('#modelList').innerHTML = cards()
  }
  if (t.dataset.check) {
    const id = t.dataset.check
    if (t.checked) selected.add(id)
    else selected.delete(id)
    render()
  }
  if (t.dataset.level) {
    const id = t.dataset.level
    state.prefs[id] = { ...state.prefs[id], effort: t.value === '' ? null : +t.value }
    commit()
  }
  if (t.name === 'theme') {
    state.theme = t.value
    commit()
  }
  if (t.name === 'defaultLevel') {
    state.effort = +t.value
    commit()
  }
  if (t.name === 'dataset') {
    state.dataset = t.value
    dataPage = 0
    commit()
    return
  }
  if (t.closest('#setup') && t.tagName === 'SELECT') {
    syncTraining()
    if (t.name === 'mode' && t.value === 'lite') {
      const h = state.hp
      h.rank = Math.min(16, h.rank)
      h.epochs = Math.min(10, h.epochs)
      h.batch = Math.min(4, h.batch)
    }
    commit()
  }
})
shell.addEventListener('keydown', (e) => {
  if (e.target.id === 'draft' && e.key === 'Enter' && !e.shiftKey && !e.isComposing && !device.mobile) {
    e.preventDefault()
    sendChat().catch(problem)
  }
})
shell.addEventListener('submit', (e) => {
  e.preventDefault()
  if (e.target.id === 'setup') {
    syncTraining()
    enqueue().catch(problem)
  }
  if (e.target.id === 'scale') {
    const values = new FormData(e.target)
    try {
      state.scale = F.validateScale(
        F.defaults().map((row, i) =>
          Object.fromEntries(Object.keys(row).map((k) => [k, Number(values.get(k + i))])),
        ),
      )
      commit()
      toast('Escala guardada')
    } catch (err) {
      problem(err)
    }
  }
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state) save().catch(problem)
})
matchMedia('(prefers-color-scheme:dark)').addEventListener('change', () => {
  if (state?.theme === 'auto') render()
})
async function init() {
  const data = await rpc('init')
  device = data.device
  state = {
    theme: 'auto',
    effort: 2,
    scale: F.defaults(),
    prefs: {},
    chats: [newChat()],
    datasets: [dataset('Mis ejemplos')],
    hp: configDefaults(device.mobile),
    jobs: [],
    ...data.state,
  }
  catalog(data)
  if (!chat().model && models.length) chat().model = models[0].id
  for (const j of state.jobs) if (j.status === 'running') j.status = 'paused'
  render()
  pump()
}
init().catch((e) => {
  shell.textContent = 'No se pudo abrir LocalForge. ' + e.message
})
