# LocalForge

Chat local para Windows x64 e iOS arm64 con biblioteca GGUF, ajustes de esfuerzo y entrenamiento de adaptadores. La primera ejecución muestra una biblioteca vacía. No hay cuenta, telemetría ni servicio de inferencia externo. No se distribuyen pesos.

**Versión experimental 0.1.0.** No se presupone que un binario esté firmado, que una GPU sea compatible o que una compilación de Actions haya pasado. Consulta el run correspondiente al commit antes de distribuir.

## Estructura y arquitectura

El núcleo C++17 comparte llama.cpp entre WebView2 en Windows y WKWebView en iOS. La interfaz se incrusta en el ejecutable. La plataforma se ocupa de las ventanas, los selectores de archivos, las descargas HTTPS y el envío de mensajes al núcleo en serie. El entrenamiento PEFT corre en un proceso local de Python. [Diseño y ciclo de vida](docs/arquitectura.md).

| Ruta | Archivos y función |
|---|---|
| `CMakeLists.txt` | Compilación compartida, enlace estático, recursos y pruebas |
| `core/base.hpp`, `core/compat.hpp` | Tipos, E/S atómica, SHA-256 y compatibilidad de compiladores |
| `core/catalog.hpp` | Inspección del GGUF, carpetas, copias e índice local |
| `core/engine.hpp`, `core/adapter.hpp` | Contexto, muestreo, streaming, entrenamiento y lectura de adaptadores |
| `core/service.hpp` | Operaciones de la app, sincronización, control de trabajos y cuantización |
| `ui/index.html`, `ui/style.css` | Vista compartida, temas, diseño adaptable |
| `ui/logic.js`, `ui/app.js` | Importadores, estimador, escala, chat, biblioteca y ajustes |
| `ui/training.js`, `ui/events.js` | Datasets, cola, registros e interacción |
| `windows/main.cpp` | WebView2, COM, WinHTTP, DXGI y proceso Python |
| `ios/main.mm`, `ios/Info.plist` | UIKit, WebKit, URLSession, selector de Archivos y permisos del paquete |
| `trainer/worker.py`, `trainer/requirements.txt`, `trainer/install.ps1` | PEFT, QLoRA, checkpoints, fusión y entorno opcional |
| `scripts/deps.py`, `scripts/embed.py` | Descarga verificada de dependencias y empaquetado local del HTML |
| `scripts/windows.ps1`, `scripts/ios.sh`, `scripts/publicar.ps1` | Compilación y publicación |
| `tests/native.cpp`, `tests/bridge.cpp`, `tests/integration.py` | Validación y ejercicios de extremo a extremo |
| `tests/logic.test.js`, `tests/peft_smoke.py` | Lógica de interfaz y ajuste de un modelo sintético temporal |
| `.github/workflows/build.yml` | Pruebas Linux, Windows, macOS y publicación por etiqueta |
| `docs/` | Arquitectura y [notas de v0.1.0](docs/v0.1.0.md) |

## Primer uso

1. Abre **Modelos**. Elige **Importar GGUF** y selecciona un archivo, o **Desde URL** y pega un enlace HTTPS directo. Se admite un GGUF v2/v3 completo de texto causal en un solo archivo, compatible con llama.cpp b8500. No se admite una página HTML de descarga, un adaptador aislado ni fragmentos de un modelo dividido.
2. Introduce el SHA-256 publicado por el distribuidor si está disponible. La app comprueba la estructura, los límites de tensores y el hash antes de registrar la copia. Un hash calculado sin valor de referencia identifica duplicados. Por sí solo no demuestra la autenticidad del archivo. Usa fuentes de confianza.
3. Cambia la carpeta o pulsa actualizar para volver a detectar los GGUF del primer nivel. El escaneo se realiza al iniciar y al cambiar la ubicación. Los archivos sin cambios usan metadatos en caché. En iOS se gestionan subcarpetas de **Archivos → En mi iPhone → LocalForge**, con nombres de letras ASCII, números, guion y guion bajo. El selector de importación puede leer otras ubicaciones.
4. Busca por nombre, etiqueta, notas, arquitectura o cuantización. El engranaje abre nombre, etiquetas, notas, contexto, CPU, GPU, top_k, temperatura, top_p, prompt de sistema, plantilla y adaptador. **Cargar** mantiene un solo modelo en memoria. **Expulsar** libera el contexto y los pesos.
5. Elige el modelo en **Chat**. Envía con Enter en escritorio o con el botón. Usa Mayús+Enter para una línea nueva. Se puede editar y borrar cada mensaje. Cambiar un mensaje afecta a turnos futuros y conserva las respuestas previas. Crea un chat nuevo o amplía el contexto si se llena.
6. Para quitar uno o varios modelos, revisa el recuento del diálogo. Se borran las copias de la app. Los archivos detectados en disco solo se desvinculan y vuelven a aparecer al forzar la detección. Las conversaciones permanecen en el dispositivo.

## Esfuerzo de generación

Usa − y + en el chat o el selector por modelo. **Ajustes** permite editar los cuatro valores de cada nivel. El valor explícito de la conversación prevalece sobre el del modelo y este sobre el global. Elige **Heredar** en el chat para volver al ajuste del modelo. La temperatura y top_p opcionales en la ficha sustituyen los valores de su nivel. Vacía esos campos para volver a la escala.

| Nivel | Presupuesto | Máximo total | Temperatura | top_p |
|---|---:|---:|---:|---:|
| Mínimo | 0 | 256 | 0,30 | 0,80 |
| Bajo | 128 | 512 | 0,45 | 0,85 |
| Medio | 512 | 1.536 | 0,60 | 0,90 |
| Alto | 1.536 | 3.072 | 0,65 | 0,95 |
| Máximo | 4.096 | 6.144 | 0,70 | 0,97 |

La app detecta los marcadores en la plantilla y comprueba que `<think>` y `</think>` sean tokens individuales. En modelos compatibles fuerza el cierre al alcanzar el presupuesto y muestra el contador. El resto usa el límite total y el muestreo normal. No se intenta controlar razonamiento interno que la arquitectura no exponga. El contexto disponible limita el máximo. La siguiente respuesta toma los valores nuevos sin recargar los pesos. Cambiar contexto, hilos, capas GPU o el uso de activaciones para LoRA puede reconstruir el contexto.

## Datos y entrenamiento

Crea un dataset, escribe pares a mano o importa diálogos guardados con turnos de usuario y asistente consecutivos. También se admiten archivos UTF-8 de hasta 8 MiB, con un máximo de 50.000 pares por dataset. Ejemplos mínimos para el editor.

```jsonl
{"q":"¿Capital de Chile?","a":"Santiago."}
{"messages":[{"role":"user","content":"2 + 3"},{"role":"assistant","content":"5"}]}
```

```csv
pregunta,respuesta
"¿Qué es un GGUF?","Un formato para almacenar pesos y metadatos."
```

En TXT coloca pregunta y respuesta separadas por un tabulador en cada línea. También puedes poner la pregunta en la primera línea de cada bloque, la respuesta en las siguientes y una línea vacía entre bloques. El editor valida el formato, cuenta duplicados y estima tokens. El motor aplica su tokenizador antes de actualizar los pesos.

Selecciona la base y configura rango, alpha, learning rate, épocas, batch, warmup, scheduler y frecuencia de guardado. Las estimaciones son aproximadas. DXGI informa de memoria dedicada y no garantiza que esté libre ni que el controlador soporte CUDA. La cola se ejecuta en serie y comparte el motor con el chat. Pausa o cancela desde **Cola**. Se guarda el último checkpoint completo de cada trabajo. **Reintentar** recupera ese punto si existe. Para iniciar desde cero crea otro trabajo. La cola, la instantánea del dataset, los hiperparámetros, la fecha, la pérdida y los identificadores de los resultados se conservan localmente.

### LoRA ligero en iOS y Windows

Usa la base GGUF importada y congela el transformer. El adaptador aprende una corrección de rango bajo en la proyección final mediante descenso de gradiente con recorte de norma. Exporta el archivo `.lfa` o activa el resultado desde la cola sobre el mismo GGUF. Es un formato propio de LocalForge. La activación se puede quitar en los ajustes del modelo.

El límite ligero es 1,5 GiB de pesos, rango de 1 a 16, lote de 1 a 4, hasta 10 épocas, 128 pares y hasta 512 tokens por ejemplo incluida la plantilla. Los modelos que no exponen los logits y la última representación simultáneamente no son compatibles. El cálculo del transformer puede usar Metal, la actualización del adaptador usa CPU. En iOS mantén la app visible. Al pasar a segundo plano se solicita una pausa, pero el sistema puede suspender el proceso antes de completar el guardado. El último checkpoint confirmado permite recuperar el trabajo.

### LoRA y QLoRA en Windows

El entrenamiento completo requiere Python 3.12 de 64 bits, la carpeta original del modelo Hugging Face con `config.json`, tokenizer y pesos `.safetensors` compatibles. Usa una base correspondiente exactamente a tu GGUF. La asociación se elige manualmente. Comprueba la licencia y procedencia de los pesos. El programa no descarga la base, no usa código remoto y desactiva la red de Hugging Face en el worker.

Desde la raíz del proyecto, instala una vez el entorno para GPU NVIDIA con controladores compatibles con CUDA 12.8, o elige CPU.

```powershell
.\trainer\install.ps1
# Alternativa para CPU
.\trainer\install.ps1 -Cpu
```

El instalador descarga PyTorch, PEFT y el conversor de la versión fijada de llama.cpp. El binario invoca el intérprete de `%LOCALAPPDATA%\LocalForge\Runtime`. La instalación de paquetes necesita internet. El chat y el entrenamiento con los ficheros instalados funcionan localmente.

Elige LoRA o QLoRA NF4 con bitsandbytes en CUDA. Las respuestas son el objetivo de entrenamiento, con el prompt enmascarado. El máximo de cada par es el menor entre el contexto elegido y 4.096 tokens. El modo completo usa la plantilla del tokenizer original cuando está disponible. Para exportar el adaptador PEFT selecciona una carpeta. Para crear un modelo independiente usa **Fusionar a GGUF**. La app vuelve a cargar la base original en CPU, fusiona en coma flotante, convierte a F16 y permite cuantizar a Q8_0 o Q4_K_M. El nuevo archivo se valida y aparece con un enlace al registro. Haz espacio para los pesos intermedios y el resultado. La fusión necesita mucha más RAM que entrenar en NF4.

## Compilar

Necesitas Git, CMake ≥ 3.24, curl, Python 3.12 y conexión inicial a GitHub y NuGet. `scripts/deps.py` comprueba los SHA-256 antes de extraer las versiones fijadas. Si cambia una dependencia retira la copia anterior de `deps/` antes de repetir. Node 22 se usa para pruebas y no se distribuye.

**Windows 10/11 x64.** Visual Studio 2022 con desarrollo de escritorio C++ y SDK de Windows. Se requiere el runtime Microsoft Edge WebView2 para abrir la app. Usa una CPU compatible con las instrucciones activadas por tu compilador. La versión normal de Actions usa CPU para inferencia. La variante Vulkan requiere el SDK durante la compilación y el controlador Vulkan al ejecutar. QLoRA utiliza CUDA por separado.

```powershell
.\scripts\windows.ps1
# Con Vulkan SDK instalado
.\scripts\windows.ps1 -Vulkan
```

**iOS 17+, arm64.** Usa macOS con Xcode y el SDK de iPhone seleccionados. El script compila para dispositivo, integra Metal y empaqueta `Payload/LocalForge.app`.

```bash
bash scripts/ios.sh
```

El directorio `dist/` recibe `LocalForge.exe` o `LocalForge.ipa`. La firma local `codesign -` de la IPA de CI no contiene aprovisionamiento para instalarla en un iPhone. Hace falta firmarla con credenciales válidas para el dispositivo. En macOS puedes definir `SIGN_IDENTITY`, `PROVISIONING_PROFILE` y `ENTITLEMENTS` para usar un certificado del llavero y un perfil coincidente con `dev.localforge.chat`. Ajusta el identificador en CMake e Info.plist si corresponde. No guardes credenciales en Git.

### Comprobaciones locales en Linux

```bash
python3 scripts/deps.py
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --target native_tests test_bridge --parallel 3
ctest --test-dir build --output-on-failure
node --test tests/logic.test.js
python3 scripts/embed.py build/ui
# Prueba opcional con el GGUF diminuto de prueba de Actions
build/native_tests /ruta/stories260K.gguf
python3 -m pip install playwright
python3 -m playwright install chromium --only-shell
python3 tests/integration.py --html build/ui/index.html --bridge build/test_bridge --model /ruta/stories260K.gguf
# Prueba aislada con pesos aleatorios temporales
python3 -m pip install torch==2.8.0 --index-url https://download.pytorch.org/whl/cpu
python3 -m pip install -r trainer/requirements.txt
python3 tests/peft_smoke.py
```

## Publicación en GitHub

Con Git y GitHub CLI autenticado, `.\scripts\publicar.ps1` crea un repositorio privado nuevo llamado `localforge-ai` en la cuenta activa, sube `main` y la etiqueta `v0.1.0`, y monitoriza el run de la etiqueta. Con `-Public` cambia la visibilidad a pública durante la creación. Si el paquete contiene `LocalForge.bundle`, recupera el historial desde esa copia en un directorio temporal. El script se detiene si ya existe el repositorio. No escribe en otros proyectos.

Para un remoto ya configurado y revisado, envía `main` y la etiqueta con `git push --atomic origin main refs/tags/v0.1.0`. Desde **Actions → LocalForge → Run workflow** puedes solicitar una variante Vulkan. Los pushes a main y las solicitudes de cambio ejecutan pruebas y suben artefactos. Un push de etiqueta `v*` publica el Release con ambos archivos, sus sumas SHA-256 y `docs/<etiqueta>.md` solo cuando los tres jobs terminan correctamente. Para la publicación inicial desde la API de GitHub también se puede incluir el marcador literal `[release v0.1.0]` en el mensaje del commit de main. Si todas las pruebas pasan, se crea la etiqueta sobre ese commit. Usa una sola vía de publicación. El repositorio necesita Actions habilitado y permiso de escritura de contenidos en el job de publicación.

## Almacenamiento y límites

Los datos privados de Windows residen en `%LOCALAPPDATA%\LocalForge`. En iOS van en Application Support y los modelos en Documentos. El estado guarda preferencias, mensajes, datasets y cola en JSON sin cifrado adicional, con límite de 64 MiB. La carpeta `runs` conserva datos y checkpoints incluso tras eliminar el dataset de la interfaz. Protege las copias de seguridad. No compartas esa carpeta como si fuera código fuente.

La aplicación es experimental. Revisa el tamaño del modelo, la RAM, las licencias y la compatibilidad de la arquitectura antes de importar. Las licencias de terceros aparecen en **Ajustes**. El código propio se publica bajo la [licencia MIT](LICENSE).
