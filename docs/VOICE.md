# Dictado por voz nativo (/voice, mantener Espacio)

El dictado por voz (mantener `Espacio` pulsado, push-to-talk) delega por defecto en **Chati** (backend `chati`, ver más abajo) y, como respaldo o con `FNHARNESS_VOICE_BACKEND=vozlab`, usa el STT local de **voz_lab** en lugar del `voice_stream` de Anthropic. Está **activado por defecto**. No pide login de claude.ai ni consulta flags de GrowthBook. `/voice` sigue sirviendo para apagarlo (`voiceEnabled: false` en los ajustes) y volver a encenderlo.

## Backend `chati` (por defecto)

Al mantener Espacio, fnharness no abre el micrófono ni el WebSocket de voz_lab: avisa a Chati, el servicio de voz local que ya graba todos los micrófonos y elige el mejor, y deja que él transcriba el audio entero de una vez (el streaming por trozos de voz_lab producía huecos, palabras cambiadas y finales basura).

- Al empezar la pulsación, `POST http://127.0.0.1:8790/v1/dictado/start` con `{"emberh_pid": <pid de la sesión>}`. Chati contesta `{"ok": true}` o `{"ok": false, "error": "ocupado"}`. El puerto se cambia con `CHATI_PORT`.
- Al soltar Espacio, `POST /v1/dictado/stop`, que contesta `{"ok": true, "text", "mic", "stt_ms"}` cuando el texto ya está entregado. Chati escribe el texto en el prompt por el socket de dictado externo (`docs/EXTERNAL_DICTATION.md`: `begin`, `update`, `end`), una sola vez. fnharness no lo inserta de nuevo, así que no se duplica; solo espera la respuesta para volver a reposo.
- Mientras se mantiene Espacio, el indicador de voz del prompt muestra «escuchando»; entre soltar y recibir el `stop`, «procesando».
- Si Chati no responde (conexión rechazada, más de 2 s en `start`, más de 40 s en `stop`) o contesta `ocupado`, el prompt muestra «Chati no responde: dictado no disponible». Si falló el `start` y la persona sigue manteniendo Espacio, esa pulsación cae al backend `vozlab` descrito abajo; si ya había soltado, solo se muestra el aviso. Un `stop` fallido no se reintenta.
- El modo foco (`focusMode`) no usa Chati: transcribe de forma continua y sigue con voz_lab.
- Código: `src/services/chatiDictado.ts` (cliente HTTP con timeouts, nunca lanza), selección de backend en `src/voice/voiceBackend.ts` y la pulsación en `src/hooks/useVoice.ts`.

## Cómo funciona el backend `vozlab`

- Captura de micrófono: la de siempre (`src/services/voice.ts`: módulo nativo, `arecord` o SoX), PCM16 mono a 16 kHz.
- Transporte: `src/services/vozLabSTT.ts`, con la misma interfaz que el cliente de Anthropic (`connectVoiceStream` despacha según el backend), así que `useVoice.ts` no cambia de flujo. Protocolo de `ws://127.0.0.1:8772/v1/stt` (`apps/voz_lab/ws.py`): un mensaje `config` (`language`, `model`, `partial_ms`, `hotwords` opcional), audio binario, `{"type":"end"}` por cada turno; el servidor contesta `partial` (el texto entero del turno hasta ahora) y `final`.
- Turnos: Whisper re-transcribe todo el turno en cada parcial, así que el cliente corta turnos por silencio con un detector de energía (700 ms de pausa tras al menos 400 ms de voz, o 15 s de tope), como el cliente Python de referencia (`python/functions/infra/stream_stt_ws.py`). El primer turno está abierto desde que se pulsa; tras un corte el silencio no se envía y la voz nueva abre turno con 200 ms de audio previo.
- Render: un `partial` es texto provisional y se pinta **gris tenue**; el `final` de cada turno es texto confirmado y se pinta en **estilo normal**. El estado de voz lleva ahora `voiceCommittedTranscript` (confirmado) y `voiceInterimTranscript` (provisional); `useVoiceIntegration` los junta con `joinDictationText` y manda a `PromptInput` solo el tramo provisional (`voiceInterimRange`), el mismo camino que usa el dictado externo por el socket (`docs/EXTERNAL_DICTATION.md`). Al soltar, el texto acumulado queda como texto normal editable del prompt; no se envía.
- Si voz_lab no responde, la barra de notificaciones muestra `Voice stream error: voz_lab no responde (<url>): <motivo>`, la grabación se cancela y el prompt no se toca.

## Variables de entorno

| Variable | Por defecto | Efecto |
|---|---|---|
| `FNHARNESS_VOICE_BACKEND` (alias antiguo `EMBERH_VOICE_BACKEND`) | `chati` | `vozlab` captura el micrófono y transcribe con voz_lab como antes; `anthropic` usa el `voice_stream` de claude.ai (exige OAuth y el kill-switch de GrowthBook). |
| `CHATI_PORT` | `8790` | Puerto loopback de Chati para el backend `chati`. |
| `EMBERH_VOICE_STT_WS` | `ws://127.0.0.1:8772/v1/stt` | URL del WebSocket de STT. |
| `EMBERH_VOICE_STT_MODEL` | `whisper_turbo` | Modelo que se pide a voz_lab. |
| `EMBERH_VOICE_LANGUAGE` | idioma de los ajustes si hay uno, si no `es` | Idioma del dictado. |
| `EMBERH_VOICE_HOTWORDS` | sin definir | Vocabulario propio separado por comas. Sin definir, voz_lab usa el de sus ajustes (`GET :8770/settings`, campo `hotwords`); vacío, ninguno. |
| `FNHARNESS_VOICE_PCM_FILE` | sin definir | Fuente de audio de prueba: en vez del micro reproduce ese fichero (WAV PCM16 mono 16 kHz o PCM crudo) a ritmo real y luego silencio. Sirve para probar de extremo a extremo sin micrófono. |

## Prueba sin micrófono

```bash
curl -s -X POST http://127.0.0.1:8770/v1/tts -H 'Content-Type: application/json' \
  -d '{"text":"Hola, esto es una prueba.","voice":"clone"}' -o /tmp/p.wav
ffmpeg -y -i /tmp/p.wav -ar 16000 -ac 1 -f s16le /tmp/p.pcm
FNHARNESS_VOICE_PCM_FILE=/tmp/p.pcm emberh      # mantener Espacio unos segundos
```

## Tests

`src/services/vozLabSTT.test.ts`: segmentador por silencio, mapeo parcial → interim y final → definitivo, y el cliente WebSocket contra un servidor falso (config, audio, `end`, finals en orden, error fatal si no hay servidor).
