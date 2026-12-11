# Dictado por voz nativo (/voice, mantener Espacio)

El dictado por voz (mantener `Espacio` pulsado, push-to-talk) usa por defecto el STT local de **voz_lab** en lugar del `voice_stream` de Anthropic, y está **activado por defecto**. No pide login de claude.ai ni consulta flags de GrowthBook. `/voice` sigue sirviendo para apagarlo (`voiceEnabled: false` en los ajustes) y volver a encenderlo.

## Cómo funciona

- Captura de micrófono: la de siempre (`src/services/voice.ts`: módulo nativo, `arecord` o SoX), PCM16 mono a 16 kHz.
- Transporte: `src/services/vozLabSTT.ts`, con la misma interfaz que el cliente de Anthropic (`connectVoiceStream` despacha según el backend), así que `useVoice.ts` no cambia de flujo. Protocolo de `ws://127.0.0.1:8772/v1/stt` (`apps/voz_lab/ws.py`): un mensaje `config` (`language`, `model`, `partial_ms`, `hotwords` opcional), audio binario, `{"type":"end"}` por cada turno; el servidor contesta `partial` (el texto entero del turno hasta ahora) y `final`.
- Turnos: Whisper re-transcribe todo el turno en cada parcial, así que el cliente corta turnos por silencio con un detector de energía (700 ms de pausa tras al menos 400 ms de voz, o 15 s de tope), como el cliente Python de referencia (`python/functions/infra/stream_stt_ws.py`). El primer turno está abierto desde que se pulsa; tras un corte el silencio no se envía y la voz nueva abre turno con 200 ms de audio previo.
- Render: un `partial` es texto provisional y se pinta **gris tenue**; el `final` de cada turno es texto confirmado y se pinta en **estilo normal**. El estado de voz lleva ahora `voiceCommittedTranscript` (confirmado) y `voiceInterimTranscript` (provisional); `useVoiceIntegration` los junta con `joinDictationText` y manda a `PromptInput` solo el tramo provisional (`voiceInterimRange`), el mismo camino que usa el dictado externo por el socket (`docs/EXTERNAL_DICTATION.md`). Al soltar, el texto acumulado queda como texto normal editable del prompt; no se envía.
- Si voz_lab no responde, la barra de notificaciones muestra `Voice stream error: voz_lab no responde (<url>): <motivo>`, la grabación se cancela y el prompt no se toca.

## Variables de entorno

| Variable | Por defecto | Efecto |
|---|---|---|
| `EMBERH_VOICE_BACKEND` | `vozlab` | `anthropic` vuelve al `voice_stream` de claude.ai (exige OAuth y el kill-switch de GrowthBook). |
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
