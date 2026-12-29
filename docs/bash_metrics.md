# Medida de los comandos Bash

Cada comando que lanza la herramienta Bash deja dos cosas:

- **Una línea debajo de su salida**: `8.2s · CPU 0.3s (4%) · 340MB · disco 20MB · esperando red (curl) · hooks 1.1s`. Solo sale lo que pesa. Desde 30 s va en color de aviso. En un grupo plegado sale la suma.
- **Una línea JSON** en `~/.fnharness/bash-metrics/AAAA-MM-DD.jsonl` (carpeta 0700, ficheros 0600). También los comandos en segundo plano, que se apuntan al terminar.

Mientras corre, la línea `Running… (12s)` dice además si trabaja o a qué espera (`esperando red (adb)`), con un segundo de retraso como mucho. `/procesos` enseña lo mismo de todas las sesiones a la vez (`docs/COMMANDS.md`); para eso cada comando lleva su descripción en la variable `EMBERH_BASH_LABEL`.

`FNHARNESS_BASH_METRICS=0` lo apaga y vuelve al lanzamiento de antes. Solo funciona en Linux.

## Campos

| Campo | Qué es |
|---|---|
| `v` | Versión del formato. En las líneas con `v` 1, `memBytes` puede ser la memoria de emberh y no la del comando: no la uses |
| `ts`, `sessionId`, `toolUseId`, `agentId`, `cwd`, `description` | Cuándo, quién y dónde. `toolUseId` enlaza con el transcript |
| `command` | Comando sin claves reconocibles, recortado a 2000 caracteres |
| `totalMs` | Desde que el modelo lo pidió hasta que el resultado estuvo listo |
| `queueMs` | Espera hasta que le tocó el turno, por ejemplo detrás de otra herramienta |
| `preHooksMs`, `permissionMs` | Hooks de antes y permiso de la persona |
| `execMs` | Vida del shell |
| `afterMs` | Desde que acabó el shell: hooks de después y preparar el resultado |
| `cpuUserMs`, `cpuSysMs` | CPU exacta del shell y de los hijos que recogió (`wait4`) |
| `diskReadBytes`, `diskWriteBytes` | Disco real; lo servido desde la caché no cuenta |
| `memBytes` | Pico aproximado de memoria. Falta en comandos de menos de 0,1 s |
| `pressureMs` | Tiempo que la máquina **entera** estuvo frenada por CPU, disco o memoria mientras corría |
| `waitingOn`, `waitingProc` | Lo que más se le vio hacer: `cpu`, `red`, `disco`, `candado`, `pausa`, `teclado`, `otro` |
| `samples` | Cuántas muestras hay detrás de `memBytes` y `waitingOn` |
| `leftover` | Procesos que dejó vivos al acabar |
| `background`, `exitCode`, `signal`, `partial` | Cómo corrió y cómo acabó. `partial`: sin CPU ni disco exactos |

## Límites

- Lo que hace un servicio ya arrancado (Docker, una base de datos) no se cuenta: no es hijo del comando.
- La CPU de los procesos que siguen vivos al acabar el shell tampoco.
- `waitingOn` sale de muestras (a 0,1 s, 0,4 s y luego una por segundo): orienta, no es una medida exacta. `red` incluye cualquier espera de eventos.

## Consultas

```bash
# En qué programas se va el tiempo (todos los días)
duckdb -c "
SELECT regexp_extract(command, '^\s*(\S+)', 1) AS programa, count(*) AS veces,
       round(sum(execMs)/1000, 1) AS total_s, round(median(execMs)/1000, 2) AS mediana_s,
       round(sum(cpuUserMs + cpuSysMs)/1000, 1) AS cpu_s, round(sum(preHooksMs + afterMs)/1000, 1) AS hooks_s
FROM read_json_auto('$HOME/.fnharness/bash-metrics/*.jsonl', union_by_name = true)
GROUP BY 1 ORDER BY total_s DESC LIMIT 20"
```
