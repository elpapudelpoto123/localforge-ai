const jobNames = {
  pending: 'Pendiente',
  running: 'En curso',
  paused: 'En pausa',
  done: 'Completado',
  failed: 'Fallido',
  cancelled: 'Cancelado',
}
const jobBy = (id) => state.jobs.find((j) => j.spec.uid === id)
const lossFmt = (x) => (Number.isFinite(x) ? x.toFixed(5) : '—')
const dataOptions = () => state.datasets.map((d) => [d.id, d.name])
const configDefaults = (mobile) => ({
  rank: mobile ? 4 : 8,
  alpha: 16,
  epochs: 3,
  lr: mobile ? 0.01 : 0.0002,
  batch: 1,
  warmup: 0,
  save: 10,
  scheduler: 'cosine',
  mode: mobile ? 'lite' : 'lora',
})
function trainView() {
  return `<div class="page"><header><h1>Entrenamiento</h1><p>Ajusta una base local con tus propios ejemplos.</p></header>
 <div class="tabs">${[
   ['data', 'Datasets'],
   ['setup', 'Configurar'],
   ['queue', 'Cola · ' + state.jobs.length],
 ]
   .map(([k, v]) => btn('tab', v, '', k === tab ? 'chosen' : '', k))
   .join('')}</div>
 ${device.mobile ? `<p class="warning">iOS · LoRA de salida sobre un GGUF de hasta 1,5 GiB. Máximo 128 ejemplos y 512 tokens por ejemplo. Mantén la app abierta. Al pasar a segundo plano se solicita una pausa.</p>` : ''}
 ${tab === 'data' ? dataView() : tab === 'setup' ? setupView() : queueView()}</div>`
}
function dataView() {
  const d = ds(),
    stats = F.stats(d.rows),
    pages = Math.max(1, Math.ceil(d.rows.length / 12))
  dataPage = Math.max(0, Math.min(dataPage, pages - 1))
  return `<div class="panel stack"><div class="row"><div class="fit">${select('dataset', 'Dataset activo', dataOptions(), d.id)}</div>
 ${mini('renameData', 'Renombrar dataset', 'edit')}${mini('deleteData', 'Eliminar dataset', 'bin')}${btn('newData', 'Crear', 'plus')}</div>
 <div class="stats bar"><strong>${d.rows.length} ejemplos</strong><span>≈ ${stats.tokens.toLocaleString('es-CL')} tokens</span><small>${stats.dupes} duplicados</small></div>
 <div class="row">${btn('pair', 'Añadir par', 'plus', 'primary')}${btn('importData', 'Archivo', 'file', '', '', !idle())}${btn('fromChat', 'Conversación', 'chat')}</div>
 <small>JSONL con q y a, CSV con dos columnas o TXT con pregunta y respuesta separadas por tabulador. Hasta 8 MiB por archivo. El recuento de tokens es aproximado.</small>
 ${d.rows
   .slice(dataPage * 12, dataPage * 12 + 12)
   .map((row, i) => {
     const k = dataPage * 12 + i
     return `<article class="example stack"><div class="bar"><span class="eyebrow">Par ${k + 1}</span><div class="row">${mini('pair', 'Editar ejemplo', 'edit', k)}${mini('dropPair', 'Quitar ejemplo', 'bin', k)}</div></div><p>${esc(row.q)}</p><p class="muted">${esc(row.a)}</p></article>`
   })
   .join('')}
 <div class="bar">${pages > 1 ? `<div class="row">${btn('prevData', 'Anterior', '', '', '', !dataPage)}${dataPage + 1} / ${pages}${btn('nextData', 'Siguiente', '', '', '', dataPage >= pages - 1)}</div>` : '<span></span>'}${btn('tab', 'Configurar entrenamiento', 'train', 'primary', 'setup', !d.rows.length)}</div></div>`
}
function addRows(rows) {
  if (!rows.length) throw Error('No hay pares completos en la selección.')
  F.stats(rows)
  const d = ds()
  if (d.rows.length + rows.length > 50000)
    throw Error('El límite del editor es 50.000 pares por dataset.')
  d.rows = d.rows.concat(rows)
  dataPage = Math.floor((d.rows.length - 1) / 12)
  commit()
}
function editPair(id) {
  const old = ds().rows[id]
  dialog(
    old ? 'Editar ejemplo' : 'Nuevo ejemplo',
    area('q', 'Pregunta', old?.q, 'required') + area('a', 'Respuesta', old?.a, 'required'),
    'Guardar',
    (v) => {
      const row = F.pair(v.q, v.a)
      if (old) {
        ds().rows[id] = row
        commit()
      } else addRows([row])
    },
  )
}
function setupView() {
  const h = state.hp,
    lite = h.mode === 'lite'
  const modes = device.mobile
    ? [['lite', 'LoRA de salida']]
    : [
        ['lora', 'LoRA · PEFT'],
        ['qlora', 'QLoRA · NF4'],
        ['lite', 'LoRA de salida · GGUF'],
      ]
  return `<form class="panel stack" id="setup">
 ${select('trainModel', 'Modelo de referencia', modelOptions(), state.trainModel || chat().model)}
 ${select('dataset', 'Dataset', dataOptions(), ds().id)}
 ${select('mode', 'Método', modes, h.mode)}
 ${
   lite
     ? `<p class="muted">Ajusta las matrices A y B de la proyección final. Se aplica en LocalForge sobre el mismo GGUF. Límite de 128 pares y 512 tokens por par.</p>`
     : `<div class="stack"><div class="row">${btn('base', 'Elegir pesos originales', 'file')}<p class="note fit">${esc(state.base || 'Sin carpeta seleccionada')}</p></div>
 <p class="muted">Selecciona el checkpoint Hugging Face equivalente con tokenizer y pesos safetensors. Comprueba que coincida con el GGUF. Requiere el entorno Python de trainer/install.ps1. QLoRA requiere NVIDIA CUDA.</p></div>`
 }
 <div class="grid">
 ${numeric('rank', 'Rango', h.rank, 1, lite ? 16 : 256)}${numeric('alpha', 'Alpha', h.alpha, 1, 256)}
 ${numeric('lr', 'Learning rate', h.lr, 0.0000001, 0.1, 'any')}${numeric('epochs', 'Épocas', h.epochs, 1, lite ? 10 : 100)}
 ${numeric('batch', 'Batch size', h.batch, 1, lite ? 4 : 128)}${numeric('warmup', 'Warmup en pasos', h.warmup, 0, 100000)}
 ${numeric('save', 'Checkpoint cada N pasos', h.save, 1, 10000)}
 ${select(
   'scheduler',
   'Scheduler',
   [
     ['linear', 'Lineal'],
     ['cosine', 'Coseno'],
     ['constant', 'Constante'],
   ],
   h.scheduler,
 )}
 </div><div id="estimate">${estimateView()}</div><button class="primary" type="submit" ${!ds().rows.length ? 'disabled' : ''}>Añadir a la cola</button></form>`
}
function estimateView() {
  const m = model(state.trainModel || chat().model)
  if (!m) return '<p class="warning">Selecciona un modelo para estimar la memoria.</p>'
  const h = state.hp,
    est = F.estimate(m, h, config(m, null).context, device)
  return `<div class="stack stats"><strong>Estimación previa · ${Math.ceil(ds().rows.length / Math.max(1, h.batch)) * h.epochs} pasos</strong>
 <p>RAM ≈ ${size(est.ram)} / ${size(device.ram)} disponibles</p>
 ${!device.mobile ? `<p>VRAM ≈ ${size(est.vram)} / ${size(device.dedicated || 0)} dedicados</p>` : ''}
 <small>Estimación orientativa según el número de parámetros, lote y contexto. La fusión en CPU puede necesitar más de ${size(m.params * 6)} de RAM y espacio adicional en disco.</small>
 ${est.warning ? '<p class="warning">Es posible que no quepa. Reduce el lote, contexto o rango, o selecciona una base menor.</p>' : ''}</div>`
}
function jobCard(j) {
  const s = j.spec,
    k = s.uid,
    w = j.status,
    done = w === 'done',
    lite = s.hp.mode === 'lite'
  return `<article class="panel stack"><div class="bar"><div class="fit"><h2>${esc(s.dataset)}</h2><small>${esc(s.name)} · ${esc(s.hp.mode)} · ${date(s.date)}</small></div>
 <span class="pill ${done ? 'good' : ''}" id="status-${k}">${jobNames[w]}</span></div>
 <progress id="bar-${k}" value="${j.step || 0}" max="${j.total || 1}"></progress>
 <div class="bar"><span id="loss-${k}">${progressText(j)}</span>${btn('record', 'Registro', 'history', 'ghost', k)}</div>
 <pre class="log" id="log-${k}">${esc(j.log.join('\n') || 'Esperando ejecución')}</pre>
 <div class="row">
 ${w === 'running' ? btn('pause', 'Pausar', '', '', k) : ''}
 ${['pending', 'running', 'paused'].includes(w) ? btn('cancel', 'Cancelar', '', 'delete', k) : ''}
 ${['paused', 'failed', 'cancelled'].includes(w) ? btn('retry', w === 'paused' ? 'Reanudar' : 'Reintentar', '', 'primary', k) : ''}
 ${done ? btn('export', 'Exportar adaptador', 'file', '', k, !idle()) : ''}
 ${done && lite ? btn('apply', 'Activar en el chat', 'chat', 'primary', k, !idle()) : ''}
 ${done && !lite ? btn('merge', 'Fusionar a GGUF', 'models', 'primary', k, !idle()) : ''}</div></article>`
}
function queueView() {
  return state.jobs.length
    ? state.jobs.slice().reverse().map(jobCard).join('')
    : `<div class="panel stack welcome"><h2>Cola vacía</h2><p>Crea un dataset y configura el primer entrenamiento.</p></div>`
}
function progressText(j) {
  return `Paso ${j.step || 0} de ${j.total} · Pérdida ${lossFmt(j.loss)}`
}
function record(id) {
  const j = jobBy(id)
  if (!j) throw Error('El registro no está en este dispositivo.')
  const s = j.spec
  dialog(
    'Registro de entrenamiento',
    `<h3>${esc(s.name)}</h3><small>${esc(s.config.id)}</small><p>${esc(s.dataset)} · ${s.pairs.length} ejemplos · ${new Date(s.date).toLocaleString('es-CL')}</p>
 <p>${progressText(j)} · ${jobNames[j.status]}</p>
 <pre class="log">${esc(JSON.stringify(s.hp, null, 2))}</pre>
 ${j.results.map((v) => `<small>GGUF ${esc(v.quant)} · ${date(v.date)} · ${esc(v.id)}</small>`).join('')}`,
  )
}
function logJob(j, e) {
  if (e.step) {
    j.step = e.step
    j.total = e.total
    j.loss = e.loss
  }
  j.log.push(e.log || progressText(j))
  j.log = j.log.slice(-100)
  const k = j.spec.uid,
    el = $('#log-' + k)
  if (el) {
    el.textContent = j.log.join('\n')
    el.scrollTop = el.scrollHeight
    $('#loss-' + k).textContent = progressText(j)
    $('#bar-' + k).value = j.step
  }
  if (e.step % 10 === 0) later()
}
async function enqueue() {
  const m = model(state.trainModel || chat().model),
    h = state.hp,
    d = ds()
  if (!m || !d.rows.length) throw Error('Selecciona un modelo y añade ejemplos al dataset.')
  const lite = h.mode === 'lite',
    c = config(m, null)
  if (!lite && !state.base) throw Error('Elige la carpeta de pesos originales en formato Hugging Face.')
  if (lite && (d.rows.length > 128 || m.size > 1.5 * 2 ** 30))
    throw Error('Modo ligero limitado a 128 ejemplos y GGUF de 1,5 GiB.')
  if (lite) {
    const limit = Math.min(c.context, 512)
    const long = d.rows.findIndex((row) => F.stats([row]).tokens > limit)
    if (long !== -1)
      throw Error(
        'El par ' +
          (long + 1) +
          ' supera el límite estimado de ' +
          limit +
          ' tokens. Acórtalo o amplía el contexto.',
      )
  }
  const total = Math.ceil(d.rows.length / h.batch) * h.epochs
  if (h.warmup >= total) throw Error('El warmup debe ser menor que el total de pasos.')
  if (idle()) device = await rpc('stats')
  const check = F.estimate(m, h, c.context, device)
  const spec = JSON.parse(
    JSON.stringify({
      uid: uid(),
      date: Date.now(),
      name: title(m),
      config: c,
      base: lite ? '' : state.base,
      hp: h,
      dataset: d.name,
      pairs: d.rows,
    }),
  )
  const start = async () => {
    state.jobs.push({ spec, status: 'pending', step: 0, total, loss: null, log: [], results: [] })
    try {
      await save()
    } catch (e) {
      state.jobs.pop()
      throw e
    }
    tab = 'queue'
    render()
    pump()
  }
  if (check.warning)
    confirmAction(
      'Memoria insuficiente o GPU no detectada',
      'El entrenamiento puede fallar o cerrar la app. Puedes reducir la configuración antes de continuar.',
      start,
    )
  else await start()
}
async function pump() {
  if (!idle()) return
  const j = state.jobs.find((j) => j.status === 'pending')
  if (!j) return
  running = j.spec.uid
  j.status = 'running'
  render()
  try {
    await save()
    const r = await rpc('train', { job: j.spec }, (e) => logJob(j, e))
    j.status = r.status
    j.loss = r.loss ?? j.loss
    j.step = r.steps ?? j.step
    j.ended = r.date
    logJob(j, { log: jobNames[j.status] })
  } catch (e) {
    j.status = 'failed'
    logJob(j, { log: e.message })
  } finally {
    running = ''
    render()
    try {
      await save()
      pump()
    } catch (e) {
      problem(e)
    }
  }
}
function mergeJob(j) {
  dialog(
    'Fusionar a GGUF',
    `<p>Se usará la base original y se guardará un modelo nuevo en tu biblioteca. El archivo base se conserva.</p>${select(
      'quant',
      'Formato de salida',
      [
        ['F16', 'F16'],
        ['Q8_0', 'Q8_0'],
        ['Q4_K_M', 'Q4_K_M'],
      ],
      'Q4_K_M',
    )}`,
    'Fusionar',
    async ({ quant }) => {
      modal.close()
      if (!idle()) throw Error('Motor ocupado')
      busy = 'Fusionando adaptador'
      render()
      try {
        const r = await rpc('merge', { job: j.spec, quant }, (e) => logJob(j, e))
        if (!r.model) throw Error('No se produjo un GGUF')
        j.results.push({ id: r.model.id, quant, date: r.date })
        models.push(r.model)
        state.prefs[r.model.id] = { name: j.spec.name + ' · ' + j.spec.dataset + ' ' + quant }
        logJob(j, { log: 'Modelo añadido a la biblioteca' })
        page = 'models'
      } catch (e) {
        logJob(j, { log: e.message })
        throw e
      } finally {
        busy = ''
        commit()
        pump()
      }
    },
  )
}
