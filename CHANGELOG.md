# Changelog de FnHarness

## Sin publicar

### Novedades

- to-dos para lo que lanza un agente: `Agent` admite `todos` (los pasos del encargo) y cada subagente tiene su propia lista, que va tachando él; antes los subagentes en segundo plano no tenían herramientas de to-dos y los de primer plano escribían en la lista de la sesión. `--todos '["Leer","Cambiar"]'` (o un paso por línea) hace lo mismo con una sesión nueva; con `--resume` y `--continue` se ignora. Una sesión que arranca con lista la enseña desde el principio
- cuadraditos de progreso en la lista de agentes bajo el prompt: uno por paso (`■` hecho, `◧` en curso, `□` pendiente) y la cuenta (`2/5`), antes del tiempo. Con más de 8 pasos se reparten en 8, y en una terminal estrecha se quita primero la cuenta y luego los cuadraditos. Las terminales que abre la sesión salen también ahí mientras trabajan en su lista, con su alias y el paso en que van. Al entrar en un subagente se ve su lista y no la de la sesión
- los modelos Claude compactan solos al llegar a 600k tokens de contexto, en cualquier cuenta y también en los subagentes; antes esperaban casi al final de su ventana de 1M (967k). Los Claude de 200k y los modelos de otras familias siguen igual. Se cambia con `autoCompactTokens` en `<config>/claude-models.json`, sin reiniciar, y para una sola sesión con `/autocompact <tokens>` o `--autocompact`, que ahora también pueden subirlo hasta lo que permite la ventana. `/context` enseña ese umbral real (antes lo calculaba aparte y no veía `/autocompact`) y avisa al llegar al 80 % de él
- cuenta `chatgpt`: usa tu plan de ChatGPT sin clave ni saldo de API, con el inicio de sesión oficial de OpenAI para herramientas locales («Sign in with ChatGPT») y su API Responses. `/account add chatgpt` abre el navegador; después, `/account chatgpt`, `emberh --account chatgpt` o `chatgpt:<modelo>` en un agente. Lo que gasta cuenta en el límite del plan (chatgpt.com/settings/usage), y al llegar al tope lo dice sin reintentar. La sesión se guarda en `<config>/chatgpt-auth.json` (0600), se renueva sola con un cerrojo entre sesiones y `/account remove chatgpt` la cierra también en OpenAI. No toca las cuentas Claude, al contrario que el antiguo login de Codex
- comandos en vivo: mientras corre un comando Bash, su bloque enseña sus procesos y solo los suyos, una línea por programa con lo que hace, su CPU y su memoria (`tsc  trabajando  CPU 159%  1.5GB`, `adb  esperando red  CPU 0%  14MB`). Aparte, `/procesos` abre un panel que se refresca solo con los comandos en marcha de todas las sesiones: cuánto llevan, CPU, memoria, qué hacen y sus procesos. Se puede abrir con el modelo trabajando. Leer de un socket cuenta ya como esperar red (antes salía como «otro»), y los programas de Node salen con su nombre (`tsc`) y no como `MainThread`
- la barra de estado enseña el effort en uso junto al modelo (`effort max`): el nivel que recibe la API en ese momento, ya recortado a lo que admite el modelo. Cambia al instante con `/effort`, también si el nivel lo guarda otra sesión, y al ver un subagente enseña el suyo. No refleja el que una skill fije solo para su turno, y no sale en los modelos ni en las cuentas que no usan effort. En el JSON de `statusLine` es `effort.level`
- `/effort` sin argumentos abre un menú con los niveles que admite el modelo y `auto`: flechas o número y `Enter` para aplicar, `Esc` para no cambiar nada; `/effort <nivel>` y `/effort status` siguen igual. Los niveles salen de la lista de modelos de la API, que se refresca al abrir cada sesión interactiva (`<config>/cache/model-capabilities.json`), así que un nivel o un modelo nuevo aparece sin tocar código; aparece `xhigh`, y Haiku 5.5 admite effort. El último nivel elegido se guarda siempre, también `xhigh` y `max`, y se aplica en las sesiones siguientes; si un modelo no lo tiene, se envía el inferior más cercano sin cambiar lo guardado. Antes `max` duraba una sesión y en Opus y Sonnet 5 se rebajaba a `high` sin avisar
- contador en marcha: mientras el modelo trabaja, bajo la última hora del historial avanza segundo a segundo el tiempo que lleva (`+14s`), en el mismo hueco donde queda fijo al llegar lo siguiente; desde 30 s, en color de aviso. No sale mientras se espera un permiso de la persona
- lo que cuesta cada comando Bash: debajo de su salida sale una línea con el tiempo, la CPU, la memoria, el disco y, si espera, a qué (`8.2s · CPU 0.3s (4%) · 340MB · esperando red (curl) · hooks 1.1s`), y cada comando deja una línea en `~/.fnharness/bash-metrics/AAAA-MM-DD.jsonl` para analizarlo después, sin claves reconocibles. Se guarda en el mensaje del resultado como `commandMetrics`. `FNHARNESS_BASH_METRICS=0` lo apaga. Detalle en `docs/bash_metrics.md`
- tiempo total del turno: debajo de la respuesta final sale lo que ha pasado desde que la persona envió su mensaje (`=38s en total, desde tu mensaje`). No sale mientras el modelo trabaja, ni en turnos interrumpidos, acabados en error o abiertos por un aviso u otra sesión. Un mensaje que espera en la cola lleva ahora la hora en que se envió, no la de proceso, y se guarda en el `.jsonl` como `queuedAt`
- tiempo entre horas del historial: en la línea en blanco que separa dos horas sale lo que ha pasado entre ellas (`+12s`, `+4m03s`, `+1h02m`), en gris, y en color de aviso desde 30 s salvo cuando lo que se espera es a la persona; por debajo de un segundo no se pinta. Se calcula al pintar con el `timestamp` de cada línea del transcript, que ya se guardaba; el `.jsonl` no cambia
- hora a la izquierda del historial: cada mensaje de la persona, cada respuesta y cada uso de herramienta lleva su hora local (`HH:MM:SS`, en gris) en una columna propia; en un grupo plegado (`Read 1 file, ran 1 bash command`) es la del primer uso y al desplegarlo cada uno lleva la suya. La hora no entra al copiar con el ratón en pantalla completa y se oculta en terminales de menos de 60 columnas. El cuadro de entrada, `-p`, `stream-json` y los eventos no cambian. Sustituye a la hora que solo salía a la derecha con `ctrl+o`
- agentes ligeros como sesión propia: `--agent <nombre>` con `omitClaudeMd: true`, en la TUI y con `-p`, tampoco recibe `claudeMd`, `gitStatus` ni reglas al leer ficheros, ni las recupera al compactar (tampoco tras pasar de una sesión normal con `/resume`) ni con `/btw`; un fichero de normas que el agente lea con su herramienta se restaura como cualquier otro; los subagentes normales que lance siguen recibiéndolo todo. Guardar el agente desde `/agents` conserva el campo
- agentes ligeros: el frontmatter de un agente en Markdown (y su definición en JSON, `--agents`) admite `omitClaudeMd: true`; el subagente lanzado con él no recibe los CLAUDE.md, las reglas ni la memoria que van en `claudeMd`, ni el `gitStatus` de la sesión. Tampoco recibe, al leer ficheros, las reglas con `paths:` ni los CLAUDE.md anidados (Explore y Plan los siguen recibiendo). Un valor no booleano (`yes`, `1`, vacío) o una clave casi igual (`omitClaudeMD`, `omit_claude_md`) sale en `/doctor` junto a los demás errores de definición de agentes, y en `--agents` ya no descarta el resto de agentes
- modo escucha «pulsar para hablar»: `/escucha ptt` (también `FNHARNESS_VOICE_LISTEN=ptt` y `SessionConfig voiceListen=ptt`) además de `on`/`off`. En `ptt` la sesión no lanza el hijo de escucha ni toma el candado (no oye nada de casa): su única voz es el dictado de chati (F9 o un toque en el Omi) por el canal de dictado externo; un `begin` corta la voz que suena, la línea muestra `🎙 dictando…` (en reposo `🎙 ptt: F9 o toque en el Omi`), el `end` con texto envía la frase sola como mensaje de voz y la respuesta se dice en voz alta como en `on`. Mientras está activo escribe `$XDG_RUNTIME_DIR/voz-ptt-sesion.json` (`pid`, `since`) para que el puente del Omi sepa a qué sesión dirigir el dictado. Cambiar entre `on` y `ptt` reemplaza el modo sin cortar la voz; `/escucha` y `estado` muestran el modo
- dictado externo: el `end` admite `"submit": true` y entonces la sesión envía el prompt sola, como pulsar Enter (lo dictado más lo que la persona haya tecleado; nunca con el prompt vacío; en todos los modos de escucha). Sin `submit` solo escribe, como hasta ahora. `FNHARNESS_DICTATION_AUTOSEND=0` ignora el `submit`
- escucha nativa con texto en vivo DENTRO del prompt: el hijo `stream_voice_dictation` emite `partial` (`text`, `stable_len`, `mic`, `turn`) y `partial_end` con los parciales de transcriptor_vivo (:8799, subsegundo) y fnharness los escribe en el input mientras la persona habla, las palabras confirmadas en color normal y la cola provisional en gris, con el mismo controlador del dictado externo (`voiceInputBridge.ts` sobre `externalDictation`); al cerrar la frase se envía la `utterance` de chati como antes y el texto en vivo se quita del prompt. Si el prompt no estaba vacío al empezar a hablar (o hay un dictado F9), la voz va a la línea de encima y no toca lo escrito; si la persona teclea encima del texto de voz, se queda en el prompt como suyo y la frase no se envía sola (`🎙 escribiste encima…`). Los trozos de chati (`fragment`) solo se usan si no llegan parciales
- la respuesta hablada en modo escucha tiene un modo nuevo `hablar: "voz"` (por defecto): contesta en voz alta toda respuesta a un mensaje de voz, no solo a las preguntas; `preguntas` dejaba mudas casi todas las órdenes por voz

- el dictado por voz nativo (`/voice`, mantener Espacio) usa por defecto el STT local de voz_lab (`ws://127.0.0.1:8772/v1/stt`, Whisper turbo, español) en lugar del `voice_stream` de Anthropic, y está activado por defecto sin login de claude.ai ni flags de GrowthBook (`EMBERH_VOICE_BACKEND=anthropic` vuelve al anterior; `/voice` sigue apagándolo y encendiéndolo); el cliente corta turnos por silencio, los parciales se pintan en gris tenue y el final de cada turno en estilo normal (el estado de voz separa ahora lo confirmado, `voiceCommittedTranscript`, de lo provisional), y si voz_lab no responde sale un mensaje claro sin tocar el prompt; `FNHARNESS_VOICE_PCM_FILE` sustituye el micro por un fichero para probar sin audio. Detalle en `docs/VOICE.md`
- dictado externo por el socket de la sesión: otro proceso (el asistente de voz «chati») escribe en el prompt con `{"type":"dictation","op":"begin|update|end|cancel|status"}`; `update` reemplaza el bloque entero en el cursor de `begin` con texto definitivo (`committed`, normal) y provisional (`interim`, gris tenue, el mismo estilo del dictado nativo), `end` lo deja como texto normal editable sin enviar el prompt, y si la persona teclea a mano el dictado termina dejando el texto como esté; `status` informa de foco (`focused`, `focusedAt`), pid, cwd y si el modelo está libre para elegir la sesión que tiene el foco; no depende de `/voice` ni de la API de Anthropic. Protocolo en `docs/EXTERNAL_DICTATION.md` y cliente de prueba `scripts/dictation_send.ts`
- `Ctrl+Z` deshace la última edición del texto del prompt (agrupada por palabra, hasta 100 pasos; `ctrl+shift+z` o `ctrl+x ctrl+y` rehacen) y nunca suspende ni cierra la sesión: antes mandaba SIGSTOP al proceso y cortaba los subagentes en segundo plano. Suspender de verdad es ahora el acorde explícito `ctrl+x ctrl+z`; además `SIGTSTP` de la terminal se ignora en la TUI y en el lanzador `bin/emberh`
- escucha nativa con voz en vivo: mientras la persona habla, una línea encima del cuadro de input (`VoiceLiveLine`) muestra el estado de la voz (`🎙 escuchando`, `🎙 dictando… <texto de los trozos hasta ahora>`, `🎙 enviado ✓`, `🎙 en cola (N)` mientras el modelo no ha tomado el mensaje por una herramienta en curso); el hijo `stream_voice_dictation` emite un evento `fragment` por cada trozo en cuanto lo ve (y `discard` si la puerta local ignora la frase) y el `utterance` final reemplaza al texto en vivo y se manda UNA vez como mensaje de voz (prompt inmediato si el modelo está libre, cola agrupada si está ocupado); el texto en vivo nunca se escribe en el buffer del input, así que lo que la persona esté tecleando no se pisa; el dictado sin cerrar caduca a los 12 s
- escucha nativa con entrega como el Monitor: las frases de voz que llegan mientras el modelo trabaja se agrupan en UN solo mensaje en cola (se pegan al mensaje de voz que aún espera, con o sin `continuation`, y la vista previa de la cola muestra una sola entrada que va creciendo), se inyectan tras la herramienta en curso envueltas con la orden de contestar ya con una frase corta y dejar lo largo en segundo plano, y la regla de voz del system prompt dice lo mismo; el hijo `stream_voice_dictation` entrega ya sin esperas (gap 0,3 s, sin espera adaptativa) y da prioridad Omi > RAGE sin duplicados
- las sesiones se hablan por su alias de animal: `SendMessage` (`to: "zorro"`, `"zorro rojo"`, `"zorrito"`), `/peers send` y `peer:<alias>` resuelven el alias hablable de `fnharness-session-names.json` (alias completo, solo el animal o su diminutivo, con o sin adjetivo; si varias sesiones comparten animal, el error lista los candidatos); `ListPeers` y `/peers` muestran `alias "🦊 zorro rojo"` y la sección «Other sessions» del system prompt incluye el alias propio de la sesión cuando ya está asignado
- arranque en frío mucho más rápido (interactivo en /tmp de ~1,7 s a ~0,5 s hasta que la TUI acepta entrada; `--version` de ~1,2 s a ~0,3 s): el contador «N cuentas conectadas» de la cabecera ya no descifra las claves de `pass` (cada una era un `pass show` síncrono de ~0,4 s al cargar el binario, y otro más al construir el prompt de `Agent`), solo comprueba que la referencia exista; los receptores de telemetría descifran su credencial sin bloquear el hilo (`resolveRefAsync`); en `-p` la lista de conectores de claude.ai sale de una copia en disco (`<config>/claudeai-mcp-cache.json`, se refresca en segundo plano; `FNHARNESS_CLAUDEAI_MCP_NO_CACHE=1` la desactiva), los conectores se conectan a la vez que los MCP locales (salvo duplicados de plugins) y la comprobación de Grove corre en paralelo hasta antes de la primera petición al modelo; nuevas marcas del profiler de arranque en `showSetupScreens` y `launchRepl`
- telemetría OpenTelemetry real con receptores por cuenta (fases 5 a 7 de `docs/plans/otel_telemetry.md`): un receptor de organización (los `OTEL_*` de las remote-settings de una cuenta Claude, siempre esquema `official`, solo con las mediciones de esa cuenta) y receptores propios de `<config>/telemetry.json` (0600) con una lista explícita de cuentas y esquema `official` o `enriched`; cada receptor con sus propios `MeterProvider`/`LoggerProvider`; coste, tokens y eventos van a los receptores de la cuenta que sirvió la petición, las métricas de sesión solo a los de la cuenta de la sesión, y la identidad (correo, organización) es siempre la de esa cuenta; prompts redactados salvo `logUserPrompts` en el receptor; al salir se envía lo pendiente con tope de 2 s por receptor y un receptor caído solo deja una línea de depuración; `/telemetry test <id>` envía un punto de prueba y `/telemetry add` declara un receptor; `/otel` y `/telemetry` muestran receptores, cuentas ligadas, último envío correcto y último error
- `DISABLE_TELEMETRY` es solo de la persona y apaga los receptores propios (los de una organización no dependen de él); las cuentas OpenAI-compatible dejan de ponerlo y marcan `FNHARNESS_PROFILE_NO_TELEMETRY=1`
- historial de las conversaciones entre sesiones: cada mensaje que una sesión recibe por su socket se anota una sola vez en `<config>/peer-log/<canal>.jsonl` y la nueva herramienta `PeerHistory` lee los últimos (`limit`, `peer`, `scope`); hay dos canales para no mezclar lo cyber: una conversación en la que participa una sesión `CLAUDE_CYBER=1` va a `cyber.jsonl`, el resto a `normal.jsonl`; una sesión normal solo lee el canal normal y una cyber lee los dos
- varias cuentas Claude (OAuth de Anthropic) en un mismo arnés: `kind: "anthropic"` en `accounts.json` con su estado en `<config>/accounts/<id>/` (0600/0700); `/account import <dir> --as <id>` copia el login de otro directorio (p. ej. `~/.fnharness-work`) sin tocarlo, `/account add claude <id>` hace el login OAuth hacia esa carpeta, `/logout <id>` cierra solo esa cuenta y `/account doctor [--fix]` revisa permisos; `claude-work:sonnet` enruta un agente a otra cuenta con su token, y `/account <id>` o `/model` cambian la sesión; cada cuenta renueva su token con su propio cerrojo; `/account` (también con `-p`) muestra por cuenta correo, organización, plan, modelo y estado, y `/model` la identidad en la cabecera; ajustes gestionados y políticas por cuenta, combinados con lo más restrictivo de las cuentas en uso, y su telemetría deja de ir a `process.env`; ajustes peligrosos nuevos de otra cuenta a mitad de sesión esperan a `/account approve <id>` (rechazar desactiva esa cuenta, la sesión sigue); la primera vez, `/account` registra `claude` copiando su login a `accounts/claude/` sin tocar la raíz; los comandos `local-jsx` con `supportsNonInteractive` imprimen su resultado con `-p`
- las herramientas nativas `WebSearch` y `WebFetch` quedan desactivadas por defecto (solo funcionan con la API de Anthropic y cuestan dinero): se sustituyen por las del MCP `web_search` (`mcp__web_search__web_search` y `mcp__web_search__web_fetch`), que citan ahora los agentes integrados `claude-code-guide` y `verification`; `FNHARNESS_NATIVE_WEB=1` las reactiva
- `/otel` (alias `/opentelemetry` y `/telemetry`): informe de solo lectura de qué pasa con la telemetría y a dónde se enviaría (estado del build, cuenta, variables `OTEL_*` con su origen, destinos, receptores propios de `telemetry.json`); las cabeceras salen siempre enmascaradas y `--json` da el mismo informe en JSON; no implementa todavía el envío real
- la barra de estado muestra el correo de la cuenta en la línea de cuenta (cuenta Claude con OAuth; con el binario oficial lo lee de `<config>/.claude.json`) para distinguir de un vistazo la cuenta personal de la de empresa; el bloque `fnharness.account` lleva ahora `email` y `org`
- selector de sesiones de toda la máquina: `←` con el prompt vacío (o `ctrl+x ctrl+w`) abre una lista agrupada por estado de las sesiones de fnharness y de Claude Code, las bg, las salas de Element sobre tmux y las ventanas de kitty, con filtro por palabras; `Enter` salta (enfoca kitty o adjunta tmux), `→` abre el detalle con reanudar o bifurcar aquí, enviar mensaje y parar; nuevo comando `/sesiones [--json] [--todas]`; el lanzador acepta `--chdir` en el reinicio y `BgSessionsDialog` desaparece
- perfiles de contexto: `/perfil` y `--perfil <nombre>` agrupan system prompt, herramientas y contexto (CLAUDE.md, memoria, hooks, MCP, skills) en un nombre, con cuenta y modelo opcionales; de fábrica `full`, `simple` y `minimo` (modelos locales de 16k), los tuyos en `<config>/profiles/<nombre>.json`; todo se aplica en caliente salvo cambiar `bare` o reactivar los hooks, que reinicia la sesión a través del lanzador; `/perfil nuevo <nombre>` guarda la sesión actual como perfil y la barra de estado muestra el perfil activo (`nombre*` si se tocó el scope)
- la lista de to-dos (`TaskCreate`/`TaskList`) es por proyecto: el lanzador fija `CLAUDE_CODE_TASK_LIST_ID` desde el repo git principal del directorio de arranque (sus worktrees comparten lista) y sobrevive al cerrar la sesión; fuera de git o con `FNHARNESS_TASK_LIST_PER_SESSION=1` sigue siendo por sesión
- cuentas, claves (`keyRef`), presets de proveedor, modelos Claude y tarifas salen de `accounts.json`, `providers.json` y `claude-models.json`, con recarga en caliente
- Sonnet 5.5 y Opus 5.5 como modelos por defecto de los alias `sonnet` y `opus`, con tarifa y ventana de 1M
- Haiku 5.5 y Fable 5.1 en `claude-models.json` (el alias `haiku` pasa a Haiku 5.5); Haiku 5.5 cobra el tramo de prompts de más de 100k tokens con `longPromptTokens` y `longPricing`
- el contexto de una cuenta (p. ej. Venice) completa la caché de models.dev con el snapshot cuando el proveedor falta
- la herramienta `Agent` exige `model` como `cuenta:modelo` en cada llamada (alias sueltos, ids sin cuenta y cuentas sin modelo se rechazan), así el modelo que lanza un agente elige siempre cuenta y modelo y puede delegar en otras cuentas; `/fork` y `/subtask` sin `--model` usan los de la sesión
- un nivel de agentes anidados: un subagente de la sesión principal puede lanzar agentes (de cualquier cuenta) en primer plano; esos ya no pueden lanzar más
- las sesiones de la misma máquina se comunican: cada una escucha en un socket UDS, la herramienta `ListPeers` y `/peers` listan las vivas con pid, id de sesión, estado y cwd, y `SendMessage` (`uds:…`, `peer:<pid|sesión|nombre>` o `parent`) o `/peers send` les dejan un mensaje en la cola; una sesión lanzada desde otra conoce a su padre y se le pide enviarle el resultado al terminar
- `SendMessage` siempre disponible, también sin equipos de agentes: continúa un subagente por su `agentId`
- los subagentes siempre responden a su padre: si terminan el turno sin texto se les pide una vez el informe final, y si aun así paran sin él el padre recibe un aviso con su último texto en vez de un resultado vacío

### Correcciones

- una imagen grande ya no deja muerta la sesión. El programa compilado no sabía reducir imágenes: una captura de más de 3000 px entraba entera, la API la rechazaba en cuanto la conversación pasaba de 20 imágenes y desde ahí fallaba todo, hasta `/compact`. Ahora se reducen a 2000 px al leerlas y se revisan otra vez antes de cada petición, así que una sesión que ya estaba muerta por esto revive con `--resume`. Un fichero que no es una imagen da un error al leerlo en vez de entrar en la conversación
- las imágenes que se leen pesan menos de la mitad (JPEG al 80 %, a la misma resolución); las que tienen transparencia no se tocan
- al reanudar una sesión de más de 5 MB vuelven también los resultados de las herramientas lanzadas en paralelo. Antes solo volvía uno de cada grupo, sin avisar
- el texto que llega muy deprisa al prompt (tecleado con `xdotool`, autotecleo) ya no pierde los espacios ni arranca el dictado: cualquier otra tecla entre dos espacios reinicia la cuenta de Espacio mantenido. Antes, a partir del tercer espacio se los tragaba y, con Chati apagado, la sesión abría el micrófono un momento. Mantener Espacio sigue igual
- los modelos de OpenAI que no admiten herramientas mientras razonan (`gpt-6-luna` en Chat Completions) ya funcionan: ante ese 400 concreto, la petición se repite con `reasoning_effort: "none"` y el proceso lo recuerda para ese modelo. Sin herramientas siguen razonando
- los comandos Bash llegan al shell tal como se escriben. En los de una línea con comillas simples, `!` se convertía en `\!`: `kill $!` no paraba nada y dejaba el proceso vivo, e `if ! grep` daba `command not found: !`. En las tuberías se perdían `$!` y `$?`. Además, un comando que lee la entrada al principio (`cat; echo x`) ya no se queda colgado hasta el tope de tiempo
- la memoria que sale bajo un comando Bash ya no es la de emberh: en los comandos cortos aparecía el pico de memoria de la propia sesión (un `true` marcaba 893 MB). En los de menos de 0,1 s ahora no sale memoria, porque no da tiempo a medirla. Las líneas de `bash-metrics` llevan `v: 2`; en las de `v: 1` no hay que usar `memBytes`
- `emberh --model <modelo>` se respeta también con las cuentas Claude (`claude` y las `kind: anthropic`): el lanzador lo consumía y la sesión abría con el modelo por defecto. Un modelo heredado de la sesión emberh desde la que se abre no cuenta, y los reinicios (`/perfil`, reanudar aquí) conservan el de la sesión también en la cuenta `claude`
- el modelo de un perfil (`--perfil`) ahora se aplica también con cuentas Claude distintas de `claude` (p. ej. `claude-work` con `"model": "sonnet"`); antes solo valía con la cuenta literal `claude` y la sesión arrancaba con el modelo por defecto
- `fnharness --perfil <p>` no aplicaba la cuenta del perfil cuando el shell colgaba de otra sesión fnharness (heredaba `CLAUDE_MULTIMODEL_ACCOUNT` y `FNHARNESS_ACCOUNT` y esa cuenta ganaba): el lanzador marca con `FNHARNESS_ACCOUNT_FLAG=1` un `--account` explícito y `bootPerfil` ignora la cuenta heredada; precedencia `--account` > cuenta del perfil > predeterminada
- la API rechazaba los modelos 5.x (`claude_code_version_too_old`): el cliente anuncia ahora la versión 2.1.280 como mínimo (`FNHARNESS_API_VERSION` la sobrescribe)
- tarifas oficiales de Sonnet 5.5 (2/10) y Opus 5.5 (4/20, rápido 8/40), con la caché de lectura al 0.05x; se añaden los modelos 5, 4.7 y 4.8 y Fable 5
- una sesión inactiva devuelve memoria al sistema: tras 10 s sin consulta en curso (como mucho una vez por minuto) hace un GC completo y `Bun.shrink()`, con una pausa de 12-55 ms; en `mem_bench` (400 tool calls de 50 KB) la RSS en reposo baja de 408 a 265 MB. `FNHARNESS_IDLE_RELEASE_MS=0` lo desactiva

## v0.9.0 (25/10/2026)

### Novedades

- sesiones en segundo plano con --bg, ps, logs, stop, attach, rm y /background
- PushNotification local con notify-send y aviso en la TUI de respaldo
- paridad con Claude Code 2.1.310 en el panel de subagentes
- comandos /fork y /subtask para lanzar subagentes en segundo plano
- eventos UserPromptExpansion y MessageDisplay y tipo de hook mcp_tool
- Esc cancela la espera de un /loop autopaced con el aviso Pending wakeup cancelled
- barra por cuenta con ventana real, servidor, velocidad y coste
- cuenta predeterminada al abrir, con /account default y --set-default
- línea de velocidad (TTFT, lectura, generación, especulación) para modelos locales
- enganchar el canal de eventos al REPL, al modo -p, a /clear y a los diálogos
- emisor puro y capa de efectos del canal de eventos
- scripts/sync_env.sh para alinear ~/.fnharness con la config de Claude Code

### Correcciones

- el meta.json del subagente guarda el toolUseId de la llamada Agent
- /clear actualiza el sessionId de sessions/<pid>.json
- bin/fnharness acepta --account en cualquier posición
- el harness e2e respeta el ancho del pty y los saltos de cursor
- instalador propio desde Gitea en lugar del de claude-multimodel

### Documentación

- estado del paquete pequeño (Esc en /loop, hooks nuevos, PushNotification local)
- cuenta predeterminada y nueva barra de estado
- estado de las fases y runbook de migración de la fase 6
- avisa de recompilar el cli del árbol principal tras los arreglos del piloto
- resultado del piloto de la fase 5 con el puente de Matrix
- contrato implementado, uso de las variables y nota en FEATURES
- resultado de la fase 1 en los riesgos abiertos del plan de Matrix
- guia de sync_env y tabla de compatibilidad de hooks del dueno
- README del repo y repo_url en app.md
- plan de arnés por defecto en Matrix y contrato de eventos v1

### Tests

- esperar a sessions/<pid>.json antes de leerlo en el test de /clear
- /fork y /subtask toleran el repintado parcial de la fila del panel
- reglas PREGUNTA y ECO en el backend OpenAI falso
- e2e del canal de eventos con TUI en pseudo-terminal y backend falso
- contrato e2e del puente de Matrix (stream-json, flags de arranque, resume)
- pruebas de sync_env.sh sobre un HOME temporal

## v0.8.0 (24/10/2026)

### Novedades

- Simple incluye Agent y usa prompt de sistema y descripciones de tools compactos
- /model con los modelos de todas las cuentas conectadas
- subagentes en otra cuenta con model cuenta:modelo
- enrutado por petición con cuenta:modelo
- avisar al modelo cuando cambian las tools de un servidor
- autorreconexion de servidores stdio con backoff y contador de estabilidad
- comando /scope, Ctrl+Tab e indicador ctx en el pie
- aplicar el perfil a tools, MCP, skills y prompt en cada turno
- perfil de contexto puro y su persistencia por cuenta
- vigilancia de .mcp.json, .claude.json y settings con recarga en caliente
- /mcp reload y /mcp reconnect all con poda de servidores eliminados
- panel de subagentes bajo el prompt, navegable y con vista de transcript
- arrancar en bypassPermissions por defecto
- el modo default se muestra como «simple mode»

### Documentación

- medidas de Simple compacto y prueba con qwen36 en el plan del perfil de contexto
- enrutado por cuenta y /model unificado
- perfil de contexto, /scope y medidas por preset
- plan de recarga en caliente de servidores MCP
- estado del roadmap tras v0.7.0

### Tests

- enrutado por cuenta con dos servidores falsos
- el panel de agentes fuerza el perfil full
- perfil de contexto contra el servidor falso y Ctrl+Tab en pty

## v0.7.0 (24/10/2026)

### Novedades

- cadena de fallback entre cuentas y PostToolBatch en el bucle
- eventos PostToolBatch, DirectoryAdded, PreModelSwitch y PostModelSwitch
- /reload-skills reescanea skills sin reiniciar
- comando /goal con evaluador por turno y cuenta de juez configurable
- /autocompact y --autocompact con umbral configurable por sesión
- /recap, resumen de una línea de la sesión bajo demanda
- selector de /account con secciones Cuentas activas y Añadir cuenta
- bypassPermissions entra en el ciclo de Shift+Tab
- /cd mueve la sesión a otro directorio conservando la conversación
- --safe-mode, arranque de diagnóstico sin CLAUDE.md, skills, hooks, MCP ni plugins

### Correcciones

- prompt de arranque sin sugerir tareas recurrentes y trazas de depuración
- ignorar un TMUX heredado fuera de tmux
- defaultMode "auto" de Claude Code nuevo se lee como default
- fecha local en el changelog

## v0.6.0 (24/10/2026)

### Novedades

- tool Monitor, MONITOR_TOOL en el build por defecto
- laboratorio HTML con fnharness real (ttyd) y sidebar de mocks
- AGENT_TRIGGERS por defecto, ScheduleWakeup y /loop autopaced
- modo mock FNHARNESS_MOCKS que aplica estados falsos al AppState en caliente
- contador de cuentas conectadas y modelos en la cabecera
- /model lista los modelos de la cuenta activa y /account catalog|add <proveedor>
- catálogo models.dev con snapshot embebido, caché de 24 h y límites por modelo
- bienvenida mínima con solo el tema y sin login obligatorio de Anthropic

### Correcciones

- los contadores de la cabecera salen con su valor desde el arranque
- /model legible con modelos locales
- los mocks no pisan los contadores reales de la cabecera por defecto
- los mocks se reaplican al store mas reciente y la recarga sobrevive al rename atomico
- ocultar el control de effort con cuentas OpenAI-compatibles
- márgenes de compactación proporcionales en ventanas cortas
- no mostrar avisos de Anthropic con cuentas OpenAI-compatibles

### Documentación

- estado del roadmap tras la tanda de v0.6.0
- estado de las tandas 1 y 2 del bloque B y pendientes

### Tests

- tests de extremo a extremo del binario con backend falso y TUI en pseudo-terminal

## v0.5.0 (24/10/2026)

### Novedades

- versionado propio de FnHarness con script de release
- la pastilla de tareas cuenta también los monitors
- logo de terminal con prompt ƒ en la cabecera
- el pie muestra siempre el modo y el selector de shells y agentes
- cabecera compacta de FnHarness con logo propio
- marca FnHarness en la UI y cuenta qwen36 para el modelo local
- initial scaffold of fnharness

### Correcciones

- versiona src/cli, que la regla cli del .gitignore dejaba fuera

### Documentación

- roadmap con versionado, modelos de opencode y funcionalidades de Claude Code

