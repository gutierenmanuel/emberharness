# Dictado externo por el socket de la sesión

Otro proceso de la misma máquina (el asistente de voz «chati», o cualquier cliente) puede escribir en el prompt de una sesión de EmberHarness: texto provisional en gris tenue y texto definitivo en estilo normal. No depende de `/voice` ni de la API de Anthropic y **solo envía el prompt si el `end` lo pide con `"submit": true`** (ver abajo); sin eso no hay Enter y lo dictado queda como texto editable.

Desde el backend de voz `chati` (por defecto), mantener Espacio en fnharness pide a Chati que grabe (`/v1/dictado/start` con el pid de la sesión) y Chati entrega el texto por este socket (`begin`, `update`, `end`); ver `docs/VOICE.md`. El dictado nativo con voz_lab (`docs/VOICE.md`) pinta con el mismo mecanismo (`joinDictationText` y el tramo tenue `voiceInterimRange` de `PromptInput`).

Código: `src/utils/externalDictation.ts` (protocolo y lógica pura), `src/utils/udsMessaging.ts` (enganche al socket), `src/hooks/useExternalDictation.ts` (conexión con el prompt del REPL) y el render tenue de `PromptInput.tsx` (`voiceInterimRange`, el mismo del dictado nativo).

## Socket

Cada sesión interactiva escucha en `/tmp/fnharness-socks/<pid>.sock` (directorio 0700, socket 0600; `os.tmpdir()` manda). La ruta también está en la variable `CLAUDE_CODE_MESSAGING_SOCKET` de la sesión y en `<config>/sessions/<pid>.json` (`messagingSocketPath`, junto con `cwd` y `sessionId`).

Framing, igual que el resto de peticiones del socket: **una petición por conexión**. El cliente escribe una línea JSON terminada en `\n`; la sesión responde una línea JSON y cierra. Tope de 1 MiB por petición. Una sesión sin prompt interactivo (`-p`) responde `{"ok":false,"error":"no interactive prompt in this session"}`.

## Operaciones

Todas llevan `"type":"dictation"`. `id` identifica el dictado (lo elige quien dicta, cualquier cadena no vacía); solo hay un dictado activo por sesión.

```json
{"type":"dictation","op":"begin","id":"d1"}
{"type":"dictation","op":"update","id":"d1","committed":"Hola, qué","interim":"tal estás"}
{"type":"dictation","op":"update","id":"d1","committed":"Hola, qué tal","interim":"estás hoy"}
{"type":"dictation","op":"end","id":"d1","final":"Hola, ¿qué tal estás hoy?"}
{"type":"dictation","op":"end","id":"d1","final":"Hola, ¿qué tal estás hoy?","submit":true}
{"type":"dictation","op":"cancel","id":"d1"}
{"type":"dictation","op":"status"}
```

| `op` | Efecto |
|---|---|
| `begin` | Fija el punto de inserción en la posición actual del cursor (texto antes = prefijo, después = sufijo). No modifica el prompt. Un `begin` con un dictado ya activo cierra el anterior dejando su texto como esté. |
| `update` | **Reemplaza el bloque entero** de dictado por `committed` (normal) + `interim` (tenue), en el punto de `begin`. Un campo ausente cuenta como vacío. Como cada update reconstruye `prefijo + bloque + sufijo`, las correcciones sobre palabras ya mostradas se ven solas y no se toca nada del resto del prompt. El cursor queda detrás del texto dictado. |
| `end` | Sustituye el bloque por `final` en estilo normal y termina el dictado. Sin `final`, lo que se veía (committed + interim) pasa a ser texto normal. `final: ""` quita el bloque. |
| `end` con `"submit": true` | Además del `end` normal, **envía el prompt solo**, como pulsar Enter (el mismo camino: cola si el modelo está ocupado, historial, comandos). Se envía todo el prompt, lo dictado más lo que la persona haya tecleado a mano durante el dictado. Nunca envía si el prompt queda vacío; la respuesta lleva `"submitted":true` cuando lo envió. Sin `submit` o con `submit:false` solo escribe. `FNHARNESS_DICTATION_AUTOSEND=0` hace que fnharness ignore el `submit`. Vale en todos los modos de escucha. |
| `end` con `"mic": "<nombre>"` | Micrófono de origen de la toma (hasta 32 caracteres; p. ej. `movil`, el asistente del teléfono que manda el puente del Omi). En escucha `ptt` el mensaje de voz sale con ese `mic` en lugar de `dictado`. Con un micrófono remoto (`movil`, lista `REMOTE_MICS` de `src/utils/voiceOrigin.ts`) la respuesta de ese turno **no se dice por el PC**, en ningún modo de `hablar`: se oye en el móvil. El siguiente turno de voz del PC vuelve a hablar. |
| `cancel` | Quita el bloque y deja el prompt como estaba al `begin`. |
| `status` | Consulta de sesión (ver abajo). No requiere `id`. |

Espacios: se añade un espacio entre prefijo y bloque, entre `committed` e `interim` y entre bloque y sufijo solo cuando los dos lados son no-blancos; nunca se duplica uno existente.

### Respuestas

`{"ok":true}` en éxito (más los campos de `status`). En error `{"ok":false,"error":"<motivo>"}`; si además el dictado ya no está activo lleva `"ended":true`:

| `error` | Significado |
|---|---|
| `user-edit` (`ended`) | La persona tecleó, borró o envió el prompt mientras se dictaba. El dictado termina y **el texto queda como esté** (lo provisional pasa a texto normal; nada de lo suyo se pierde). Quien dicta debe dejar de enviar. |
| `expired` (`ended`) | Pasaron 30 s sin ninguna operación (`FNHARNESS_DICTATION_TTL_MS` lo cambia); el texto queda como esté. |
| `superseded` (`ended`) | Otro `begin` cerró este dictado. |
| `no active dictation` | `update`/`end`/`cancel` sin `begin`, o ya terminado con `end`/`cancel`. |
| `dictation id mismatch (active: <id>)` | El `id` no es el del dictado activo. |
| `unsupported dictation op: …`, `id must be a non-empty string`, `<campo> must be a string`, `<campo> too large` | Petición mal formada (100 000 caracteres por campo). |
| `dictation disabled (FNHARNESS_DICTATION=0)` | El canal está desactivado en esa sesión. |

El tecleo manual se detecta como en el dictado nativo: el dictado recuerda lo último que escribió en el prompt y, si el contenido ya es otro, hubo edición. Además el REPL lo comprueba tras cada cambio del prompt, así que lo tenue desaparece en el momento de teclear, sin esperar al siguiente `update`. Mover el cursor sin teclear no cuenta como edición.

## Un mensaje de la persona entero: `prompt`

`{"type":"prompt","text":"..."}` mete en la sesión algo que la persona ha respondido en otra app (el Presentador) como si lo hubiera tecleado y enviado aquí: se ve como un mensaje suyo, entra en la cola si el modelo está ocupado y nunca se toma por un comando. A diferencia de `end` con `submit`, no toca lo que ella tenga a medio escribir. Una sesión anterior a este cambio responde `unsupported type: prompt`.

## Elegir la sesión con el foco

`status` devuelve:

```json
{"ok":true,"focused":true,"focusState":"focused","focusedAt":1796948514030,
 "pid":1697013,"sessionId":"85303e0c-…","cwd":"/tmp/dicttest",
 "ready":true,"dictating":false,"idle":true}
```

- `focused`: `false` solo si la terminal avisó de que perdió el foco (eventos DECSET 1004, que la TUI habilita siempre). `focusState` es `focused`, `blurred` o `unknown` (la terminal nunca envió un aviso: tmux sin `focus-events on`, o la ventana ya tenía el foco al arrancar y no ha cambiado).
- `focusedAt`: ms epoch del último FocusIn (`null` si no ha llegado ninguno).
- `idle`: no hay una consulta del modelo en curso. `dictating`: hay un dictado activo. `ready`: el prompt está registrado.

Procedimiento: listar `/tmp/fnharness-socks/*.sock`, enviar `status` a cada uno (los huérfanos fallan al conectar), descartar `focused:false` y `ready:false`, y quedarse con el `focusedAt` mayor; las de `focusState: "unknown"` solo valen si ninguna tiene `focusedAt`. En una terminal con varias ventanas del sistema, cruzar con la ventana activa del gestor de ventanas.

## Cliente de prueba

```bash
bun scripts/dictation_send.ts sessions                       # status de todas las sesiones, la última con foco al final
bun scripts/dictation_send.ts <pid|ruta.sock> status
bun scripts/dictation_send.ts <pid|ruta.sock> begin  --id d1
bun scripts/dictation_send.ts <pid|ruta.sock> update --id d1 --committed "hola" --interim "mun"
bun scripts/dictation_send.ts <pid|ruta.sock> end    --id d1 --final "Hola, mundo."
bun scripts/dictation_send.ts <pid|ruta.sock> demo --delay 700   # begin, dos updates (uno corrige al otro) y end
```

Desde otro lenguaje basta un socket UDS: `printf '{"type":"dictation","op":"status"}\n' | socat - UNIX-CONNECT:/tmp/fnharness-socks/<pid>.sock`.

## Tests

`src/utils/externalDictation.test.ts` (parseo, composición del bloque, inserción en el cursor, corrección del interim, `end`, `cancel`, conflicto con tecleo, caducidad) y el bloque «dictado externo por el socket» de `src/utils/udsMessaging.test.ts` (ida y vuelta por un socket real).
