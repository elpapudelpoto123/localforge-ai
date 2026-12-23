# LocalForge · arquitectura

| Carpeta | Responsabilidad |
|---|---|
| core | C++17. Catálogo GGUF por SHA-256, carga, inferencia, muestreo, adaptador de salida y operaciones de disco. |
| ui | HTML, CSS y JS locales. Conversaciones, escala, datasets y cola persistida en JSON. |
| windows | WebView2, selector COM, HTTPS mediante WinHTTP y proceso hijo Python sin intérprete de comandos. |
| ios | UIKit y WebKit en Objective-C++, acceso a Archivos, URLSession, Metal. |
| trainer | PEFT y PyTorch sobre una base local compatible. Conversión y fusión fuera del proceso de interfaz. |
| scripts | Dependencias verificadas, incrustación de recursos, empaquetado y publicación. |
| tests | Pruebas de lógica, motor nativo y entrenamiento sin datos de usuario. |
| .github/workflows | Compilación nativa y publicación tras superar los controles. |

## Flujo

La web local recibe mensajes JSON del motor. La plataforma entrega al núcleo las rutas elegidas con el selector del sistema. La interfaz solo referencia un modelo mediante su hash. Una cola nativa serializa el acceso a llama.cpp. Las señales de pausa y cancelación se procesan fuera de esa cola. Los trabajos se escriben antes de ejecutarse. Al reabrir la aplicación, un trabajo interrumpido queda pausado y se puede recuperar desde el último punto guardado.

El catálogo está separado de las preferencias. Un archivo importado se copia a una ruta provisional, se verifica y se renombra dentro de la carpeta activa. Los archivos detectados pertenecen al usuario. Se pueden desvincular sin tocar el original. Los mensajes y datasets se guardan en el dispositivo, sin servidor de inferencia ni telemetría.

Cada turno toma una instantánea de la configuración. Las modificaciones de esfuerzo cambian el siguiente muestreador sin recargar los pesos. Contexto, CPU y GPU tienen un ciclo de vida separado. En modelos con delimitadores compatibles se cierra explícitamente el bloque de razonamiento al consumir su presupuesto.

El modo ligero ajusta las dos matrices de una actualización de rango bajo sobre la proyección de salida, con el transformer congelado. El modo completo usa los pesos originales en formato Hugging Face y guarda un adaptador PEFT. La conversión a GGUF parte de la base original fusionada, evitando utilizar los pesos cuantizados de inferencia como sustituto de los originales.
