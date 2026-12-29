#!/bin/bash
# Status Line para Claude Code - Optimizado para Vibecoding
# Muestra: modelo, contexto, git, costos, rate limits y más

# Directorio de estado propio de fnharness (separado de ~/.claude)
FNH_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.fnharness}"

# Leer JSON desde stdin
INPUT=$(cat)

# Colores ANSI
RESET='\033[0m'
BOLD='\033[1m'
DIM='\033[2m'
CYAN='\033[36m'
GREEN='\033[32m'
YELLOW='\033[33m'
RED='\033[31m'
BLUE='\033[34m'
MAGENTA='\033[35m'
WHITE='\033[37m'
GRAY='\033[90m'

# Extraer datos del JSON
MODEL=$(echo "$INPUT" | jq -r '.model.display_name // "Unknown"')
CONTEXT_PCT=$(echo "$INPUT" | jq -r '.context_window.used_percentage // 0' | xargs printf "%.0f")
# Sin ventana conocida no se supone 200k: 0 = desconocida (se pinta "?").
CONTEXT_TOTAL=$(echo "$INPUT" | jq -r '.context_window.context_window_size // 0')
CURRENT_DIR=$(echo "$INPUT" | jq -r '.workspace.current_dir // "~"' | sed "s|$HOME|~|")
SESSION_ID=$(echo "$INPUT" | jq -r '.session_id // ""')

# Correo del titular de la cuenta. Normalmente llega en .fnharness.account.email; si
# falta (p. ej. con el binario oficial de claude, que no trae el bloque) y la cuenta es
# Anthropic, se lee de <config>/.claude.json -> .oauthAccount.emailAddress. La lectura se
# cachea en /tmp por ruta y mtime del fichero para no lanzar jq en cada repintado.
# Solo se extrae el correo: nunca se imprime ni se toca ningún token.
read_account_email() {
    local f cache mtime cached candidates
    # Con directorio explícito (cuenta importada) o CLAUDE_CONFIG_DIR puesto solo vale su fichero: caer a otro config mostraría el correo de otra cuenta.
    if [ -n "${1:-}" ]; then candidates=("$1/.claude.json")
    elif [ -n "${CLAUDE_CONFIG_DIR:-}" ]; then candidates=("$CLAUDE_CONFIG_DIR/.claude.json")
    else candidates=("$HOME/.claude.json" "$HOME/.claude/.claude.json" "$FNH_DIR/.claude.json"); fi
    for f in "${candidates[@]}"; do
        [ -f "$f" ] || continue
        mtime=$(stat -c %Y "$f" 2>/dev/null) || continue
        cache="${TMPDIR:-/tmp}/fnh-sl-email-$(id -u)-$(printf '%s' "$f" | cksum | cut -d' ' -f1)"
        if [ -f "$cache" ]; then
            cached=$(cat "$cache" 2>/dev/null)
            if [ "${cached%%$'\t'*}" = "$mtime" ]; then printf '%s' "${cached#*$'\t'}"; return; fi
        fi
        cached=$(jq -r '.oauthAccount.emailAddress // ""' "$f" 2>/dev/null)
        ( umask 077; printf '%s\t%s' "$mtime" "$cached" > "$cache" ) 2>/dev/null
        printf '%s' "$cached"
        return
    done
}

# Bloque .fnharness del arnés: cuenta activa, ventana REAL del backend, servidor y velocidad.
# Un solo jq; los valores salen ya entrecomillados para el shell (@sh).
ACC_ID=""; ACC_LABEL=""; ACC_PROVIDER=""; ACC_URL=""; ACC_LOCAL=false; ACC_MODEL=""; ACC_SRV_MODEL=""; ACC_EMAIL=""; ACC_ORG=""
WIN_SRC=""; COMPACT_AT=""; MAX_OUT=""; SRV_ONLINE=""; SRV_NCTX=""
SPD_TTFT=""; SPD_GEN=""; SPD_PROMPT=""; SPD_DRAFT_N=""; SPD_DRAFT_OK=""; COST_KIND=""
PERFIL_NAME=""; PERFIL_MOD=false
VOICE_ON=false; VOICE_TGT=""; VOICE_LBL=""
eval "$(echo "$INPUT" | jq -r '.fnharness // empty | @sh "ACC_ID=\(.account.id // "") ACC_LABEL=\(.account.label // "") ACC_PROVIDER=\(.account.provider // "") ACC_URL=\(.account.base_url // "") ACC_LOCAL=\(.account.local // false) ACC_MODEL=\(.account.model // "") ACC_SRV_MODEL=\(.account.server_model // "") ACC_EMAIL=\(.account.email // "") ACC_ORG=\(.account.org // "") WIN_SRC=\(.context.source // "") COMPACT_AT=\(.context.autocompact_at // "") MAX_OUT=\(.context.max_output_tokens // "") SRV_ONLINE=\(if .server then .server.online else "" end) SRV_NCTX=\(.server.n_ctx // "") SPD_TTFT=\(.speed.ttft_s // "") SPD_GEN=\(.speed.generation_tokens_per_second // "") SPD_PROMPT=\(.speed.prompt_tokens_per_second // "") SPD_DRAFT_N=\(.speed.draft_tokens // "") SPD_DRAFT_OK=\(.speed.draft_accepted_tokens // "") COST_KIND=\(.cost.kind // "") PERFIL_NAME=\(.profile.name // "") PERFIL_MOD=\(.profile.modified // false) VOICE_ON=\(.voice.listening // false) VOICE_TGT=\(.voice.focus.target // "") VOICE_LBL=\(.voice.focus.label // "")"' 2>/dev/null)"
# Modo de escucha (on|ptt), voz hablando, modo de permisos, ancho de la terminal y effort en uso
# (no llega si el modelo no lo admite).
VOICE_MODE=""; VOICE_SPEAK=false; PERM_MODE=""; TERM_COLS=""; EFFORT=""
eval "$(echo "$INPUT" | jq -r '@sh "VOICE_MODE=\(.fnharness.voice.mode // "") VOICE_SPEAK=\(.fnharness.voice.speaking // false) PERM_MODE=\(.permission_mode // "") TERM_COLS=\(.terminal.columns // "") EFFORT=\(.effort.level? // "")"' 2>/dev/null)"
NOT_CLAUDE=0
# NOT_CLAUDE se decide por el tipo de backend, no por el id: una cuenta Anthropic (la nativa
# `claude` o cualquier otra con kind=anthropic, p. ej. claude-aurgi) llega sin provider ni
# base_url y no es local. Un backend no Anthropic trae provider (distinto de anthropic), URL
# propia o es local.
if [ -n "$ACC_ID" ]; then
    if { [ -n "$ACC_PROVIDER" ] && [ "$ACC_PROVIDER" != "anthropic" ]; } || [ -n "$ACC_URL" ] || [ "$ACC_LOCAL" = "true" ]; then
        NOT_CLAUDE=1
    fi
fi
if [ -z "$ACC_EMAIL" ] && [ "$NOT_CLAUDE" = "0" ]; then
    # Cuenta Anthropic con otro id: su config es el directorio del que se importó.
    IMPORT_DIR=""
    if [ -n "$ACC_ID" ] && [ "$ACC_ID" != "claude" ] && [ -f "$HOME/.fnharness/accounts.json" ]; then
        IMPORT_DIR=$(jq -r --arg id "$ACC_ID" '.accounts[$id].importedFrom // ""' "$HOME/.fnharness/accounts.json" 2>/dev/null)
    fi
    ACC_EMAIL=$(read_account_email "$IMPORT_DIR")
fi
# En cuentas que no son Claude el modelo real es el del servidor o el id, nunca un alias de Claude.
if [ "$NOT_CLAUDE" = "1" ]; then MODEL="${ACC_SRV_MODEL:-${ACC_MODEL:-$MODEL}}"; fi

# Proveedor GLM (z.ai): el modelo real llega en .model.id (con GLM el
# display_name puede ser un alias Anthropic como "Opus"; se muestra el id).
# Precedencia: si el id/display contiene glm es GLM; si el id es un claude-*
# resuelto no lo es aunque el env de GLM llegue heredado (una sesión claude.ai
# puede vivir en una shell con ANTHROPIC_BASE_URL de z.ai); el env sólo decide
# cuando el modelo no dice nada (id vacío/desconocido).
# Consumo estimado de sesión en créditos del Coding Plan (acumulado abajo en
# el sidecar, ver bloque de runtime).
MODEL_ID=$(echo "$INPUT" | jq -r '.model.id // ""')
IS_GLM=0
if printf '%s %s' "$MODEL_ID" "$MODEL" | grep -qi glm; then
    IS_GLM=1
elif ! printf '%s' "$MODEL_ID" | grep -qiE '^claude-'; then
    printf '%s' "${ANTHROPIC_BASE_URL:-}" | grep -qi 'z\.ai' && IS_GLM=1
fi
[ "$IS_GLM" = "1" ] && [ -n "$MODEL_ID" ] && MODEL="$MODEL_ID"
EST_IN=0; EST_CACHE_R=0; EST_OUT=0; EST_CR=0

# Estado de uso por cuenta (issue 0305): ventanas 5h/7d para las cabeceras de
# Element via agentsadmin. No imprime nada ni puede romper el statusline.
SL_DIR=$(dirname "$(readlink -f "${BASH_SOURCE[0]}" 2>/dev/null)")
if [ "$IS_GLM" = "1" ]; then SL_PROFILE=zai
elif printf '%s' "${CLAUDE_CONFIG_DIR:-}" | grep -q '\.claude-'; then SL_PROFILE=work
else SL_PROFILE=personal; fi
# fnharness: sin usage_sidecar (alimenta agentsadmin con cuentas Claude, no con esta).

# Multiplicadores de crédito del GLM Coding Plan (docs.z.ai/devpack/overview):
# credits = (input*Mi + cache_read*Mc + output*Mo) / 10000. Por modelo:
# glm-5.3 (6.9/1.7/24) y glm-5.3-flash (2.3/0.56/8).
glm_credit_mult() {
    case "$1" in
        *flash*) echo "2.3 0.56 8" ;;
        *)       echo "6.9 1.7 24" ;;
    esac
}

# Purga: borra goal files de sesiones muertas (no tocados en >7 dias). El worker
# refresca el mtime en cada respuesta, asi que las sesiones vivas nunca caen.
find "${FNH_DIR}/goals" -maxdepth 1 -name '*.json' -mtime +7 -delete 2>/dev/null

# Tokens de entrada y salida (current_usage puede ser null antes del primer API call)
INPUT_TOKENS=$(echo "$INPUT" | jq -r '.context_window.current_usage.input_tokens // 0')
OUTPUT_TOKENS=$(echo "$INPUT" | jq -r '.context_window.current_usage.output_tokens // 0')
CACHE_READ=$(echo "$INPUT" | jq -r '.context_window.current_usage.cache_read_input_tokens // 0')
CACHE_CREATION=$(echo "$INPUT" | jq -r '.context_window.current_usage.cache_creation_input_tokens // 0')
TOTAL_INPUT=$(echo "$INPUT" | jq -r '.context_window.total_input_tokens // 0')
TOTAL_OUTPUT=$(echo "$INPUT" | jq -r '.context_window.total_output_tokens // 0')

# Calcular contexto usado (suma de todos los tokens de entrada)
CONTEXT_USED=$((INPUT_TOKENS + CACHE_READ + CACHE_CREATION))

# GLM-5.3 / GLM-5.3-Flash: la ventana real es 1M tokens (model card de
# zai-org/GLM-5.3 en Hugging Face y docs de z.ai; verificado 05/10/2026).
# Claude Code no conoce estos modelos y manda context_window_size=200000 como
# fallback, lo que encoge el total pintado e infla el porcentaje. Decisión
# expresa del usuario (05/10/2026): pintar el total real y recalcular el
# porcentaje sobre él, sin sonda empírica del gateway. La compactación interna
# de Claude Code sigue guiándose por su propio límite; esta corrección afecta
# solo a la visualización (statusline y sidecars de ~/.claude/runtime).
if [ "$NOT_CLAUDE" = "0" ] && echo "$MODEL" | grep -qi 'glm-5.3' && [ "$CONTEXT_TOTAL" -le 200000 ]; then
    CONTEXT_TOTAL=1000000
    if [ "$CONTEXT_USED" -gt 0 ]; then
        CONTEXT_PCT=$(echo "scale=0; $CONTEXT_USED * 100 / $CONTEXT_TOTAL" | bc)
    fi
fi

# Calcular porcentaje manualmente si el del JSON es 0
if [ "$CONTEXT_PCT" -eq 0 ] && [ "$CONTEXT_USED" -gt 0 ] && [ "$CONTEXT_TOTAL" -gt 0 ]; then
    CONTEXT_PCT=$(echo "scale=0; $CONTEXT_USED * 100 / $CONTEXT_TOTAL" | bc)
fi

# Persistir el contexto por sesión en un sidecar para que fleetview (y otras
# herramientas) puedan mostrarlo sin tener este stdin. El statusline se re-ejecuta
# cada pocos segundos, así que el dato se mantiene fresco mientras la sesión vive.
if [ -n "$SESSION_ID" ]; then
    RTDIR="${FNH_DIR}/runtime"
    mkdir -p "$RTDIR" 2>/dev/null
    RTF="$RTDIR/${SESSION_ID}.json"
    RTMP="${RTF}.tmp.$$"
    SL_R5=$(echo "$INPUT" | jq -r '.rate_limits.five_hour.used_percentage // 0' | xargs printf "%.0f")
    SL_R7=$(echo "$INPUT" | jq -r '.rate_limits.seven_day.used_percentage // 0' | xargs printf "%.0f")
    SL_R5_RESET=$(echo "$INPUT" | jq -r '.rate_limits.five_hour.resets_at // 0')
    SL_R7_RESET=$(echo "$INPUT" | jq -r '.rate_limits.seven_day.resets_at // 0')
    # Detectar actividad real de API: total_output_tokens crece con cada
    # respuesta del modelo. Si cambió respecto al tick anterior, esta sesión
    # acaba de trabajar y su snapshot de rate_limits es el más fresco (una
    # sesión idle conserva el rate del momento de su última llamada, aunque el
    # statusline siga refrescando su mtime cada 2 s).
    PREV_ACT=$(jq -r '.act_seq // -1' "$RTF" 2>/dev/null)
    PREV_ACT_TS=$(jq -r '.act_ts // 0' "$RTF" 2>/dev/null)
    CUR_ACT=${TOTAL_OUTPUT:-0}
    # Timestamp de la última actividad real de API de esta sesión: avanza sólo
    # cuando el total de output tokens crece (respuesta nueva del modelo) y se
    # conserva mientras la sesión está idle. Las herramientas externas (widget
    # conky) eligen el sidecar con act_ts más reciente como "rate fresco de la
    # cuenta", sin depender de designar una terminal fuente que puede quedarse
    # idle y congelar el dato.
    if [ "${CUR_ACT:-0}" != "${PREV_ACT:--1}" ] && [ "${CUR_ACT:-0}" -gt 0 ] 2>/dev/null; then
        ACT_TS=$(date +%s)
    else
        ACT_TS=${PREV_ACT_TS:-0}
    fi
    # Consumo estimado GLM en créditos del Coding Plan: se acumulan por
    # respuesta (cuando total_output_tokens cambia, misma señal que act_seq)
    # los tokens del current_usage de esa llamada. Estimación: si dos
    # respuestas caen entre dos ticks del statusline, la primera no se suma.
    if [ "$IS_GLM" = "1" ]; then
        PREV_EIN=$(jq -r '.est_in // 0' "$RTF" 2>/dev/null); PREV_EIN=${PREV_EIN:-0}
        PREV_ECRD=$(jq -r '.est_cache_r // 0' "$RTF" 2>/dev/null); PREV_ECRD=${PREV_ECRD:-0}
        PREV_EOUT=$(jq -r '.est_out // 0' "$RTF" 2>/dev/null); PREV_EOUT=${PREV_EOUT:-0}
        if [ "${CUR_ACT:-0}" != "${PREV_ACT:--1}" ] && [ "${CUR_ACT:-0}" -gt 0 ] 2>/dev/null; then
            EST_IN=$((PREV_EIN + INPUT_TOKENS + CACHE_CREATION))
            EST_CACHE_R=$((PREV_ECRD + CACHE_READ))
            EST_OUT=$((PREV_EOUT + OUTPUT_TOKENS))
        else
            EST_IN=$PREV_EIN; EST_CACHE_R=$PREV_ECRD; EST_OUT=$PREV_EOUT
        fi
        read -r GLM_MI GLM_MC GLM_MO <<< "$(glm_credit_mult "${MODEL_ID:-$MODEL}")"
        EST_CR=$(echo "scale=2; ($EST_IN * $GLM_MI + $EST_CACHE_R * $GLM_MC + $EST_OUT * $GLM_MO) / 10000" | bc)
        case "$EST_CR" in .*) EST_CR="0${EST_CR}" ;; esac
    fi
    if jq -n \
        --argjson pct "${CONTEXT_PCT:-0}" \
        --argjson used "${CONTEXT_USED:-0}" \
        --argjson total "${CONTEXT_TOTAL:-0}" \
        --argjson r5 "${SL_R5:-0}" \
        --argjson r7 "${SL_R7:-0}" \
        --argjson r5r "${SL_R5_RESET:-0}" \
        --argjson r7r "${SL_R7_RESET:-0}" \
        --argjson act "${CUR_ACT:-0}" \
        --argjson act_ts "${ACT_TS:-0}" \
        --arg provider "$([ "$IS_GLM" = "1" ] && echo glm || echo anthropic)" \
        --argjson ein "${EST_IN:-0}" \
        --argjson ecrd "${EST_CACHE_R:-0}" \
        --argjson eout "${EST_OUT:-0}" \
        --arg est_cr "${EST_CR:-0}" \
        '{ctx_pct:$pct, ctx_used:$used, ctx_total:$total, rate_5h_pct:$r5, rate_7d_pct:$r7, rate_5h_reset:$r5r, rate_7d_reset:$r7r, act_seq:$act, act_ts:$act_ts, provider:$provider, est_in:$ein, est_cache_r:$ecrd, est_out:$eout, est_cr:$est_cr}' > "$RTMP" 2>/dev/null; then
        mv "$RTMP" "$RTF" 2>/dev/null
    else
        rm -f "$RTMP" 2>/dev/null
    fi
    # Global "último rate fresco" para herramientas externas (widget conky).
    # Cada sesión Claude puede reportar un rate distinto: el usuario tiene varias
    # cuentas/tokens en distintas terminales, y el rate limit es por-cuenta. Por
    # eso NO se puede deducir "el valor de la cuenta" globalmente; hay que designar
    # UNA terminal como fuente. Es fuente si:
    #   - env CONKY_CLAUDE_RATE=1 (se pone en el lanzador de la terminal principal:
    #     el atajo que corre fnclaude y el launcher de fleetclaude), o
    #   - la sesión actual está anclada a mano: su session_id está en
    #     ~/.claude/runtime/_rate_source.
    # Además solo escribe la que acaba de tener actividad real (output tokens
    # crecieron), para que el valor sea el más fresco. Si la fuente no está activa,
    # nadie reescribe y el widget conserva el último valor con su rate_ts (que le
    # permite marcarlo como viejo — nunca un dato falso).
    # Las sesiones GLM no tienen rate de claude.ai (rate_limits ausente): no
    # deben pisar el rate fresco del widget con ceros.
    IS_RATE_SRC=0
    [ "${CONKY_CLAUDE_RATE:-0}" = "1" ] && IS_RATE_SRC=1
    [ -f "$RTDIR/_rate_source" ] && [ "$(cat "$RTDIR/_rate_source" 2>/dev/null)" = "$SESSION_ID" ] && IS_RATE_SRC=1
    [ "$IS_GLM" = "1" ] && IS_RATE_SRC=0
    if [ "$IS_RATE_SRC" = "1" ] && [ "${CUR_ACT:-0}" != "${PREV_ACT:--1}" ] && [ "${CUR_ACT:-0}" -gt 0 ] 2>/dev/null; then
        GLF="$RTDIR/_rate_latest.json"
        GTMP="${GLF}.tmp.$$"
        if jq -n \
            --argjson r5 "${SL_R5:-0}" \
            --argjson r7 "${SL_R7:-0}" \
            --argjson r5r "${SL_R5_RESET:-0}" \
            --argjson r7r "${SL_R7_RESET:-0}" \
            --argjson ts "$(date +%s)" \
            '{rate_5h_pct:$r5, rate_7d_pct:$r7, rate_5h_reset:$r5r, rate_7d_reset:$r7r, rate_ts:$ts}' > "$GTMP" 2>/dev/null; then
            mv "$GTMP" "$GLF" 2>/dev/null
        else
            rm -f "$GTMP" 2>/dev/null
        fi
    fi
fi

# Costos
TOTAL_COST=$(echo "$INPUT" | jq -r '.cost.total_cost_usd // 0' | xargs printf "%.3f")
SESSION_DURATION=$(echo "$INPUT" | jq -r '.cost.total_duration_ms // 0')
LINES_ADDED=$(echo "$INPUT" | jq -r '.cost.total_lines_added // 0')
LINES_REMOVED=$(echo "$INPUT" | jq -r '.cost.total_lines_removed // 0')

# Rate Limits
RATE_5H=$(echo "$INPUT" | jq -r '.rate_limits.five_hour.used_percentage // 0' | xargs printf "%.0f")
RATE_7D=$(echo "$INPUT" | jq -r '.rate_limits.seven_day.used_percentage // 0' | xargs printf "%.0f")
RESET_5H_EPOCH=$(echo "$INPUT" | jq -r '.rate_limits.five_hour.resets_at // 0')
RESET_7D_EPOCH=$(echo "$INPUT" | jq -r '.rate_limits.seven_day.resets_at // 0')

# Formatear resets (vacio si epoch=0)
RESET_5H=""
RESET_7D=""
[ "$RESET_5H_EPOCH" -gt 0 ] && RESET_5H=$(date -d "@$RESET_5H_EPOCH" +"%H:%M" 2>/dev/null)
[ "$RESET_7D_EPOCH" -gt 0 ] && RESET_7D=$(date -d "@$RESET_7D_EPOCH" +"%a %H:%M" 2>/dev/null)

# Git info (si estamos en un repo). Con cache de TTL corto: como el statusline
# se re-ejecuta cada pocos segundos (refreshInterval), recomputar git en cada
# tick es caro en repos grandes y el estado git no cambia estando idle. Se cachea
# por directorio y se recomputa solo si el cache tiene mas de 6s.
GIT_BRANCH=""
GIT_STATUS=""
GIT_CACHE="/tmp/fn_sl_git_$(printf '%s' "$CURRENT_DIR" | cksum | cut -d' ' -f1).cache"
GIT_CACHE_AGE=999
[ -f "$GIT_CACHE" ] && GIT_CACHE_AGE=$(( $(date +%s) - $(stat -c %Y "$GIT_CACHE" 2>/dev/null || echo 0) ))
if [ "$GIT_CACHE_AGE" -lt 6 ]; then
    . "$GIT_CACHE"
elif git rev-parse --git-dir > /dev/null 2>&1; then
    GIT_BRANCH=$(git branch --show-current 2>/dev/null || echo "detached")

    # Obtener archivos staged, modified, untracked
    STAGED=$(git diff --cached --numstat 2>/dev/null | wc -l)
    MODIFIED=$(git diff --numstat 2>/dev/null | wc -l)
    UNTRACKED=$(git ls-files --others --exclude-standard 2>/dev/null | wc -l)

    # Commits ahead/behind
    UPSTREAM=$(git rev-parse --abbrev-ref --symbolic-full-name @{u} 2>/dev/null)
    if [ -n "$UPSTREAM" ]; then
        AHEAD=$(git rev-list --count @{u}..HEAD 2>/dev/null || echo "0")
        BEHIND=$(git rev-list --count HEAD..@{u} 2>/dev/null || echo "0")
    else
        AHEAD="0"
        BEHIND="0"
    fi

    # Construir status compacto
    GIT_STATUS=""
    [ "$STAGED" -gt 0 ] && GIT_STATUS="${GIT_STATUS}+${STAGED} "
    [ "$MODIFIED" -gt 0 ] && GIT_STATUS="${GIT_STATUS}~${MODIFIED} "
    [ "$UNTRACKED" -gt 0 ] && GIT_STATUS="${GIT_STATUS}?${UNTRACKED} "
    [ "$AHEAD" -gt 0 ] && GIT_STATUS="${GIT_STATUS}↑${AHEAD} "
    [ "$BEHIND" -gt 0 ] && GIT_STATUS="${GIT_STATUS}↓${BEHIND} "

    # Trim trailing space
    GIT_STATUS=$(echo "$GIT_STATUS" | sed 's/ $//')

    # Guardar en cache (quoting seguro para re-source).
    printf 'GIT_BRANCH=%q\nGIT_STATUS=%q\n' "$GIT_BRANCH" "$GIT_STATUS" > "$GIT_CACHE" 2>/dev/null
fi

# Color estable por sesión (hash del session_id → paleta ANSI 256 legible).
# Cada terminal mantiene su color toda su vida; distinto entre terminales.
goal_color() {
    local sid="$1"
    local palette=(39 45 51 75 81 114 120 156 183 210 215 222 213 159 228)
    local h
    h=$(printf '%s' "$sid" | cksum | cut -d' ' -f1)
    local idx=$(( h % ${#palette[@]} ))
    printf '\033[1;38;5;%dm' "${palette[$idx]}"
}

# Fase de trabajo → icono | color ANSI | etiqueta visible.
# El slug (clave) lo escribe el agente del Stop hook; aqui se mapea a su estilo.
phase_style() {
    case "$1" in
        investigando)       printf '🔎|36|investigando' ;;
        planificando)       printf '📋|34|planificando' ;;
        haciendo)           printf '🔨|33|haciendo' ;;
        testeando)          printf '🧪|35|testeando' ;;
        puliendo)           printf '✨|95|puliendo detalles' ;;
        pendiente_revision) printf '👀|93|pendiente de revisión' ;;
        preguntando)        printf '❓|96|esperando respuesta' ;;
        bloqueado)          printf '⛔|31|bloqueado' ;;
        en_pausa)           printf '⏸️|90|en pausa' ;;
        hecho)              printf '✅|32|hecho' ;;
        iterando)           printf '🔁|94|iterando' ;;
        *)                  printf "•|90|$1" ;;
    esac
}

# Función para crear barra de progreso
progress_bar() {
    local pct=$1
    local width=10
    local filled=$(( pct * width / 100 ))
    local empty=$(( width - filled ))

    # Color según porcentaje
    local color=$GREEN
    if [ "$pct" -ge 80 ]; then
        color=$RED
    elif [ "$pct" -ge 60 ]; then
        color=$YELLOW
    fi

    printf "${color}"
    for ((i=0; i<filled; i++)); do printf "█"; done
    printf "${GRAY}"
    for ((i=0; i<empty; i++)); do printf "░"; done
    printf "${RESET}"
}

# Función para formatear duración
format_duration() {
    local ms=$1
    local seconds=$((ms / 1000))
    local minutes=$((seconds / 60))
    local hours=$((minutes / 60))

    if [ "$hours" -gt 0 ]; then
        printf "%dh%dm" $hours $((minutes % 60))
    elif [ "$minutes" -gt 0 ]; then
        printf "%dm%ds" $minutes $((seconds % 60))
    else
        printf "%ds" $seconds
    fi
}

# Función para formatear tokens (k para miles, M para millones)
format_tokens() {
    local tokens=$1
    if [ "$tokens" -ge 1000000 ]; then
        printf "%.1fM" $(echo "scale=1; $tokens / 1000000" | bc)
    elif [ "$tokens" -ge 1000 ]; then
        printf "%.0fk" $(echo "scale=0; $tokens / 1000" | bc)
    else
        printf "%d" $tokens
    fi
}

# Tokens con un decimal si no son redondos (32768 -> 32k, 29500 -> 29.5k, 200000 -> 200k, 1000000 -> 1M)
fmt_k() {
    local n=$1
    if [ "$n" -ge 1000000 ]; then
        printf '%s' "$(echo "scale=1; $n / 1000000" | bc | sed 's/\.0$//')M"
    elif [ "$n" -ge 1024 ] && [ $((n % 1024)) -eq 0 ]; then
        printf '%dk' $((n / 1024))
    elif [ "$n" -ge 1000 ]; then
        printf '%s' "$(echo "scale=1; $n / 1000" | bc | sed 's/\.0$//')k"
    else
        printf '%d' "$n"
    fi
}

# ===== RENDER =====
# Diseño (12/2026): tres líneas con jerarquía fija sobre fondo VS Code Dark (#1e1e1e).
#   1. identidad: alias de la sesión, cuenta y modelo, permisos, escucha, hora.
#   2. medidores: barras de contexto y de límites 5h/7d, y el coste.
#   3. detalle: git, ediciones, tokens, duración, directorio, correo, ventana, comando para retomar.
# Cada trozo lleva una prioridad; si la línea no cabe en el ancho de la terminal se quitan
# los de menor prioridad enteros, nunca se corta un dato a la mitad.
# Colores truecolor con contraste >= 4.5 sobre #1e1e1e; símbolos Unicode y un solo emoji,
# el del animal del alias.

# Contar caracteres (no bytes) requiere un locale UTF-8.
case "${LC_ALL:-${LANG:-}}" in *[Uu][Tt][Ff]*) ;; *) export LC_ALL=C.UTF-8 ;; esac

E=$'\e'
R="${E}[0m"
B="${E}[1m"
fg() { printf '%s[38;2;%d;%d;%dm' "$E" "$((16#${1:1:2}))" "$((16#${1:3:2}))" "$((16#${1:5:2}))"; }
bg() { printf '%s[48;2;%d;%d;%dm' "$E" "$((16#${1:1:2}))" "$((16#${1:3:2}))" "$((16#${1:5:2}))"; }
C_TXT=$(fg '#D4D4D4')     # texto normal
C_MUT=$(fg '#A0A0A0')     # etiquetas y datos secundarios (contraste 6.6)
C_SEP=$(fg '#6A6A6A')     # separadores
C_OK=$(fg '#4ADE80')      # verde  < 50 %
C_WARN=$(fg '#FBBF24')    # ámbar  < 80 %
C_BAD=$(fg '#F87171')     # rojo  >= 80 %
C_EMPTY=$(fg '#4A4A4A')   # celdas vacías de la barra
C_COST=$(fg '#C4B5FD')    # coste: violeta, no choca con los umbrales
C_MODEL=$(fg '#4FC1FF')   # modelo
C_ACC=$(fg '#FFFFFF')     # cuenta
C_GIT=$(fg '#D7A9FF')     # rama
C_DIR=$(fg '#75BEFF')     # directorio
C_INFO=$(fg '#9CDCFE')    # correo, velocidad

level_color() { if [ "$1" -ge 80 ]; then printf '%s' "$C_BAD"; elif [ "$1" -ge 50 ]; then printf '%s' "$C_WARN"; else printf '%s' "$C_OK"; fi; }

# Ancho útil: el que manda el arnés, o $COLUMNS, o el de la tty; menos el padding de la barra.
WIDTH="${TERM_COLS:-${COLUMNS:-}}"
if ! [ "$WIDTH" -gt 0 ] 2>/dev/null; then
    WIDTH=$( (stty size </dev/tty) 2>/dev/null | awk '{print $2}')
fi
[ "$WIDTH" -gt 0 ] 2>/dev/null || WIDTH=120
WIDTH=$((WIDTH - 2))
BAR_W=10; [ "$WIDTH" -lt 100 ] && BAR_W=6

bar() {
    local pct=$1 w=$BAR_W filled empty s="" i
    [ "$pct" -gt 100 ] && pct=100
    [ "$pct" -lt 0 ] && pct=0
    filled=$(( (pct * w + 50) / 100 ))
    [ "$pct" -gt 0 ] && [ "$filled" -eq 0 ] && filled=1
    empty=$(( w - filled ))
    s="$(level_color "$pct")"
    for ((i=0; i<filled; i++)); do s+="█"; done
    s+="$C_EMPTY"
    for ((i=0; i<empty; i++)); do s+="░"; done
    printf '%s%s' "$s" "$R"
}

shopt -s extglob
# Columnas que ocupa el texto: sin ANSI y con ancho real (el emoji del animal ocupa 2).
# Solo se lanza wc -L si hay algo fuera de ASCII; el resto se cuenta en bash.
vislen() {
    local s="${1//${E}\[*([0-9;])m/}"
    if [[ "$s" == *[![:ascii:]]* ]]; then printf '%s' "$s" | wc -L; else printf '%d' "${#s}"; fi
}

# Una línea = pares prioridad<TAB>texto en orden de pintado. Se descartan los de menor
# prioridad hasta que cabe; el separador ocupa 3 columnas.
SEP=" ${C_SEP}│${R} "
fit_line() {
    local -a pri=() txt=() keep=() wid=()
    local line p t n i total min_i min_p
    while IFS= read -r line; do
        [ -z "$line" ] && continue
        pri+=("${line%%$'\t'*}"); txt+=("${line#*$'\t'}"); keep+=(1)
        wid+=("$(vislen "${line#*$'\t'}")")
    done
    n=${#txt[@]}
    while :; do
        total=0; i=0
        for ((i=0; i<n; i++)); do
            [ "${keep[$i]}" = 1 ] || continue
            [ "$total" -gt 0 ] && total=$((total + 3))
            total=$((total + ${wid[$i]}))
        done
        [ "$total" -le "$WIDTH" ] && break
        min_i=-1; min_p=999
        for ((i=n-1; i>=0; i--)); do
            [ "${keep[$i]}" = 1 ] || continue
            if [ "${pri[$i]}" -lt "$min_p" ]; then min_p=${pri[$i]}; min_i=$i; fi
        done
        # Lo último que queda nunca se quita: Ink trunca con … si aun así no cabe.
        [ "$min_i" -lt 0 ] && break
        local left=0; for ((i=0; i<n; i++)); do [ "${keep[$i]}" = 1 ] && left=$((left+1)); done
        [ "$left" -le 1 ] && break
        keep[$min_i]=0
    done
    local out="" first=1
    for ((i=0; i<n; i++)); do
        [ "${keep[$i]}" = 1 ] || continue
        [ "$first" = 1 ] || out+="$SEP"
        out+="${txt[$i]}"; first=0
    done
    printf '%s%s\n' "$out" "$R"
}
seg() { printf '%s\t%s\n' "$1" "$2"; }

CURRENT_TIME=$(date +"%H:%M")
CONTEXT_USED_FMT=$(format_tokens $CONTEXT_USED)
if [ "$CONTEXT_TOTAL" -gt 0 ]; then CONTEXT_TOTAL_FMT=$(fmt_k $CONTEXT_TOTAL); else CONTEXT_TOTAL_FMT="?"; fi

# ----- Alias hablable de la sesión, color y modo cyber -----
SESSION_ALIAS=""; SESSION_COLOR=""; IS_CYBER=0
if [ -n "$SESSION_ID" ]; then
    FN_ROOT="${FN_REGISTRY_ROOT:-$HOME/fn_registry}"
    ALIAS_PY="$FN_ROOT/python/.venv/bin/python3"
    [ -x "$ALIAS_PY" ] || ALIAS_PY=python3
    ALIAS_SCRIPT="$FN_ROOT/python/functions/infra/get_session_alias.py"
    if [ -f "$ALIAS_SCRIPT" ]; then
        # --color añade "\t#RRGGBB"; si el script es anterior y no lo conoce, se reintenta sin él.
        SESSION_ALIAS=$(FNH_SESSION_ID="$SESSION_ID" timeout 2 "$ALIAS_PY" "$ALIAS_SCRIPT" --color --from-pid $$ 2>/dev/null)
        [ -z "$SESSION_ALIAS" ] && SESSION_ALIAS=$(FNH_SESSION_ID="$SESSION_ID" timeout 2 "$ALIAS_PY" "$ALIAS_SCRIPT" --from-pid $$ 2>/dev/null)
        case "$SESSION_ALIAS" in
            *$'\t'*) SESSION_COLOR="${SESSION_ALIAS#*$'\t'}"; SESSION_ALIAS="${SESSION_ALIAS%%$'\t'*}" ;;
        esac
        printf '%s' "$SESSION_COLOR" | grep -Eq '^#[0-9A-Fa-f]{6}$' || SESSION_COLOR=""
        # El alias llega como "<emoji> perro rojo" y se pinta entero: el icono del animal es
        # lo que la persona reconoce de un vistazo (es el único emoji de la barra).
        SESSION_ALIAS="${SESSION_ALIAS%$'\n'*}"
    fi
    # Fondo de la pestaña de Orca: una vez por sesión y pestaña (marca en $XDG_RUNTIME_DIR, que se
    # crea solo si orca-ide acepta el comando); un intento reciente (<30 s) no se repite.
    if [ -n "$SESSION_COLOR" ] && [ -n "${ORCA_TAB_ID:-}" ] && command -v orca-ide >/dev/null 2>&1; then
        TAB_RT="${XDG_RUNTIME_DIR:-/tmp}"
        TAB_MARK="${TAB_RT}/fnharness-orca-tabcolor-${SESSION_ID}-${ORCA_TAB_ID}"
        if [ ! -e "$TAB_MARK" ]; then
            TAB_NOW=$(date +%s)
            TAB_TRY=$(stat -c %Y "${TAB_MARK}.try" 2>/dev/null || echo 0)
            if [ $((TAB_NOW - TAB_TRY)) -ge 30 ]; then
                : > "${TAB_MARK}.try" 2>/dev/null
                ( timeout 2 orca-ide tab set-color --tab-id "$ORCA_TAB_ID" --color "$SESSION_COLOR" >/dev/null 2>&1 \
                    && : > "$TAB_MARK" ) >/dev/null 2>&1 &
            fi
        fi
    fi
    CYBER_SCRIPT="$FN_ROOT/python/functions/infra/cyber_session_state.py"
    if [ "${CLAUDE_CYBER:-0}" = "1" ]; then
        IS_CYBER=1
    elif [ -f "$CYBER_SCRIPT" ]; then
        [ "$(timeout 2 "$ALIAS_PY" "$CYBER_SCRIPT" is-cyber "$SESSION_ID" 2>/dev/null)" = "1" ] && IS_CYBER=1
    fi
fi

# ===== LÍNEA 0: Objetivo (izq) + Fase (der), solo si la sesión tiene objetivo =====
GOAL_FILE="${FNH_DIR}/goals/${SESSION_ID}.json"
if [ -n "$SESSION_ID" ] && [ -f "$GOAL_FILE" ]; then
    GOAL=$(jq -r '.goal // ""' "$GOAL_FILE" 2>/dev/null)
    PHASE=$(jq -r '.phase // ""' "$GOAL_FILE" 2>/dev/null)
    EMOJIS=$(jq -r '.emojis // ""' "$GOAL_FILE" 2>/dev/null)
    PROVISIONAL=$(jq -r '.provisional // false' "$GOAL_FILE" 2>/dev/null)
    if [ -n "$GOAL" ]; then
        GC=$(goal_color "$SESSION_ID")
        if [ "$PROVISIONAL" = "true" ]; then
            LEFT="${GC}⏳ ${DIM}${GOAL}${RESET}"
        elif [ -n "$EMOJIS" ]; then
            LEFT="${GC}${EMOJIS} ${GOAL}${RESET}"
        else
            LEFT="${GC}🎯 ${GOAL}${RESET}"
        fi
        LINE0="${LEFT}"
        PREV=$(jq -r '(.history // []) | .[0:-1] | .[-7:] | .[]' "$GOAL_FILE" 2>/dev/null)
        if [ -n "$PREV" ]; then
            HJOIN=""
            while IFS= read -r slug; do
                [ -z "$slug" ] && continue
                HS=$(phase_style "$slug")
                HJOIN="${HJOIN}${HS%%|*}"
            done <<< "$PREV"
            [ -n "$HJOIN" ] && LINE0="${LINE0} ${GRAY}│${RESET} ${DIM}${HJOIN}${RESET}"
        fi
        if [ -n "$PHASE" ]; then
            PS=$(phase_style "$PHASE")
            PICON="${PS%%|*}"; REST="${PS#*|}"; PCOL="${REST%%|*}"; PLABEL="${REST#*|}"
            LINE0="${LINE0} ${GRAY}│${RESET} \033[1;${PCOL}m${PICON} ${PLABEL}${RESET}"
        fi
        echo -e "$LINE0"
    fi
fi

# ===== LÍNEA 1: identidad =====
{
    if [ -n "$SESSION_ALIAS" ]; then
        AC="${SESSION_COLOR:-#4FC1FF}"
        seg 9 "$(bg "$AC")$(fg '#1E1E1E')${B} ${SESSION_ALIAS} ${R}"
    fi
    ACC_SHOWN="${ACC_ID:-${FNHARNESS_ACCOUNT_LABEL:-}}"
    if [ -n "$ACC_SHOWN" ]; then
        seg 10 "${B}${C_ACC}${ACC_SHOWN}${R} ${C_SEP}›${R} ${B}${C_MODEL}${MODEL}${R}"
    else
        seg 10 "${B}${C_MODEL}${MODEL}${R}"
    fi
    [ -n "$EFFORT" ] && seg 7 "${C_MUT}effort ${C_TXT}${EFFORT}${R}"
    if [ -n "$PERFIL_NAME" ]; then
        PERFIL_MARK=""; [ "$PERFIL_MOD" = "true" ] && PERFIL_MARK="*"
        seg 3 "${C_MUT}perfil ${C_TXT}${PERFIL_NAME}${PERFIL_MARK}${R}"
    fi
    case "$PERM_MODE" in
        bypassPermissions) seg 8 "$(bg '#F87171')$(fg '#1E1E1E')${B} BYPASS ${R}" ;;
        acceptEdits)       seg 7 "${B}${C_WARN}acepta ediciones${R}" ;;
        plan)              seg 7 "${B}${C_MODEL}modo plan${R}" ;;
        auto|dontAsk)      seg 7 "${B}${C_WARN}${PERM_MODE}${R}" ;;
    esac
    # Escucha: hablando > ptt > escucha continua > apagada.
    VFOCUS=""
    [ -n "$VOICE_TGT" ] && [ "$VOICE_TGT" != "self" ] && VFOCUS=" ${C_WARN}→ ${VOICE_LBL:-$VOICE_TGT}"
    if [ "$VOICE_SPEAK" = "true" ]; then
        seg 7 "${B}${C_WARN}▶ hablando${R}${VFOCUS}${R}"
    elif [ "$VOICE_MODE" = "ptt" ]; then
        seg 7 "${B}$(fg '#9CDCFE')◉ ptt${R}${VFOCUS}${R}"
    elif [ "$VOICE_ON" = "true" ]; then
        seg 7 "${B}${C_OK}● escucha${R}${VFOCUS}${R}"
    else
        seg 2 "${C_MUT}○ voz off${R}"
    fi
    if [ "$NOT_CLAUDE" = "1" ]; then
        if [ "$SRV_ONLINE" = "true" ]; then seg 6 "${C_OK}● en línea${R}"
        elif [ "$SRV_ONLINE" = "false" ]; then seg 8 "${B}${C_BAD}○ sin respuesta${R}"; fi
    fi
    [ "$IS_CYBER" = "1" ] && seg 9 "$(bg '#F87171')$(fg '#1E1E1E')${B} CYBER ${R}"
    seg 4 "${C_TXT}${CURRENT_TIME}${R}"
} | fit_line

# ===== LÍNEA 2: medidores =====
TOTAL_IN_FMT=$(format_tokens $TOTAL_INPUT)
TOTAL_OUT_FMT=$(format_tokens $TOTAL_OUTPUT)
GLM_NO_LIMITS=0
[ "$IS_GLM" = "1" ] && [ "$RATE_5H" -eq 0 ] && [ "$RATE_7D" -eq 0 ] && GLM_NO_LIMITS=1
{
    COMPACT_STR=""
    [ -n "$COMPACT_AT" ] && COMPACT_STR=" ${C_MUT}⟳$(fmt_k "$COMPACT_AT")${R}"
    seg 10 "${B}${C_TXT}ctx${R} $(bar "$CONTEXT_PCT") ${B}$(level_color "$CONTEXT_PCT")${CONTEXT_PCT}%${R} ${C_MUT}${CONTEXT_USED_FMT}/${CONTEXT_TOTAL_FMT}${R}${COMPACT_STR}"

    if [ "$GLM_NO_LIMITS" = "1" ]; then
        # z.ai no expone cuota: se pinta el uso real de la sesión.
        USAGE="${B}${C_TXT}uso${R} ${C_INFO}↓${TOTAL_IN_FMT}${C_SEP}/${C_GIT}↑${TOTAL_OUT_FMT}${R}"
        PC_HIT=$(echo "$INPUT" | jq -r '.prompt_cache.hit_ratio // empty')
        if [ -n "$PC_HIT" ]; then
            USAGE="${USAGE} ${C_MUT}cache $(printf '%.0f' "$(echo "$PC_HIT * 100" | bc -l)")%${R}"
        fi
        seg 8 "$USAGE"
    elif [ "$NOT_CLAUDE" = "0" ]; then
        R5=""; [ -n "$RESET_5H" ] && R5=" ${C_MUT}→${RESET_5H}${R}"
        seg 9 "${B}${C_TXT}5h${R} $(bar "$RATE_5H") ${B}$(level_color "$RATE_5H")${RATE_5H}%${R}${R5}"
        R7=""; [ -n "$RESET_7D" ] && R7=" ${C_MUT}→${RESET_7D}${R}"
        seg 6 "${B}${C_TXT}7d${R} $(bar "$RATE_7D") ${B}$(level_color "$RATE_7D")${RATE_7D}%${R}${R7}"
    fi

    # Coste. Con GLM, .cost.total_cost_usd sale con precios Anthropic y es falso: se pinta el
    # consumo estimado en créditos del Coding Plan ("~" = estimación).
    if [ "$IS_GLM" = "1" ]; then
        seg 8 "${B}${C_COST}~ⓒ$(printf '%.1f' "${EST_CR:-0}" 2>/dev/null || echo 0)${R}"
    elif [ "$COST_KIND" = "free" ]; then
        seg 8 "${C_COST}local · sin coste${R}"
    elif [ "$COST_KIND" = "unpriced" ]; then
        seg 8 "${C_COST}sin tarifa${R}"
    else
        seg 8 "${B}${C_COST}\$${TOTAL_COST}${R}"
    fi
} | fit_line

# ===== LÍNEA 3: detalle =====
{
    if [ -n "$GIT_BRANCH" ]; then
        GS=""; [ -n "$GIT_STATUS" ] && GS=" ${C_MUT}${GIT_STATUS}${R}"
        seg 6 "${C_GIT}⎇ ${GIT_BRANCH}${R}${GS}"
    fi
    seg 4 "${C_OK}+${LINES_ADDED}${C_SEP}/${C_BAD}-${LINES_REMOVED}${R}"
    if [ "$GLM_NO_LIMITS" = "0" ]; then
        seg 3 "${C_MUT}tokens ${C_INFO}↓${TOTAL_IN_FMT}${C_SEP}/${C_GIT}↑${TOTAL_OUT_FMT}${R}"
    fi
    # Última llamada: entrada y salida de esa respuesta y lo leído de caché.
    if [ "$INPUT_TOKENS$OUTPUT_TOKENS" != "00" ]; then
        LAST="${C_MUT}última ${C_INFO}↓$(format_tokens $INPUT_TOKENS)${C_SEP}/${C_GIT}↑$(format_tokens $OUTPUT_TOKENS)${R}"
        [ "$CACHE_READ" -gt 0 ] && LAST="${LAST} ${C_MUT}cache $(format_tokens $CACHE_READ)${R}"
        seg 2 "$LAST"
    fi
    [ "$SESSION_DURATION" -gt 0 ] && seg 3 "${C_MUT}◷ ${C_TXT}$(format_duration $SESSION_DURATION)${R}"
    seg 2 "${C_DIR}${CURRENT_DIR}${R}"
    if [ "$NOT_CLAUDE" = "1" ]; then
        ACC_DESC="${C_TXT}${ACC_LABEL}${R}"
        [ -n "$ACC_EMAIL" ] && ACC_DESC="${ACC_DESC} ${C_INFO}${ACC_EMAIL}${R}"
        [ -n "$ACC_URL" ] && ACC_DESC="${ACC_DESC} ${C_MUT}@ $(printf '%s' "$ACC_URL" | sed -E 's#^https?://##; s#/v1(beta)?$##')${R}"
        seg 5 "$ACC_DESC"
    elif [ -n "$ACC_EMAIL" ]; then
        seg 5 "${C_MUT}Anthropic ${C_INFO}${ACC_EMAIL}${R}"
    fi
    if [ -n "$ACC_ID" ]; then
        case "$WIN_SRC" in
            server) SRC_STR="servidor" ;; preset) SRC_STR="preset" ;; catalog) SRC_STR="catálogo" ;;
            claude) SRC_STR="" ;; *) SRC_STR="sin dato" ;;
        esac
        WIN_STR="ventana $CONTEXT_TOTAL_FMT"
        [ -n "$SRC_STR" ] && WIN_STR="$WIN_STR ($SRC_STR)"
        [ "$WIN_SRC" = "server" ] && [ -n "$SRV_NCTX" ] && WIN_STR="ventana $(fmt_k "$SRV_NCTX") (servidor)"
        [ -n "$MAX_OUT" ] && WIN_STR="$WIN_STR · salida máx $(fmt_k "$MAX_OUT")"
        seg 1 "${C_MUT}${WIN_STR}${R}"
    fi
    if [ "$ACC_LOCAL" = "true" ]; then
        if [ -n "$SPD_TTFT$SPD_GEN" ]; then
            SPD="↯"
            [ -n "$SPD_TTFT" ] && SPD="$SPD TTFT $(printf '%.2f' "$SPD_TTFT") s"
            [ -n "$SPD_GEN" ] && SPD="$SPD · gen $(printf '%.1f' "$SPD_GEN") tok/s"
            [ -n "$SPD_PROMPT" ] && SPD="$SPD · lectura $(printf '%.0f' "$SPD_PROMPT") tok/s"
            if [ -n "$SPD_DRAFT_N" ] && [ "$SPD_DRAFT_N" != "0" ]; then
                SPD="$SPD · espec. $(( ${SPD_DRAFT_OK:-0} * 100 / SPD_DRAFT_N ))%"
            fi
            seg 5 "${C_INFO}${SPD}${R}"
        else
            seg 4 "${C_MUT}↯ sin medidas aún${R}"
        fi
    fi
    [ -n "$SESSION_ID" ] && seg 1 "${C_MUT}emberh --resume ${SESSION_ID}${R}"
} | fit_line
