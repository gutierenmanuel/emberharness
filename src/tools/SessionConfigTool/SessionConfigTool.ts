import { z } from 'zod/v4'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { requestRestart } from '../../utils/perfilRestart.js'
import {
  applySessionConfig,
  normalizeValue,
  readSessionConfig,
  requiresConfirmation,
  SESSION_CONFIG_OPS,
  type SessionConfigHost,
  type SessionConfigResult,
} from '../../utils/sessionConfig.js'
import { queueResume } from './resumeOp.js'

export const SESSION_CONFIG_TOOL_NAME = 'SessionConfig'

const DESCRIPTION = 'Read or change the settings of THIS session in place (model, effort, thinking, permission mode, profile, voice listening), or switch it to another conversation by its alias (resume)'

const PROMPT = `Read or change settings of the current fnharness session without the person typing anything. Changes apply to this session only and are never saved to the user's settings.

Input: \`op\` and, to change it, \`value\`. Allowed ops (anything else is rejected):
- \`get\` — returns the current model, effort, thinking, permissionMode and perfil.
- \`model\` — alias or model name (e.g. "sonnet", "opus"). Used from the next turn.
- \`effort\` — low | medium | high | max | auto.
- \`thinking\` — on | off.
- \`permissionMode\` — default | plan | acceptEdits | dontAsk | auto | bypassPermissions. Raising permissions (acceptEdits, dontAsk, auto, bypassPermissions) asks the person first.
- \`perfil\` — name of a /perfil profile. Always asks the person first; if it cannot apply live the session restarts.
- \`voiceListen\` — on | ptt | off. Turns the listening of this session on, off or to push to talk (the person's speech arrives as their own messages). \`on\` listens all the time; \`ptt\` listens to nothing but the dictation the person starts (F9 or a touch on the Omi) and sends it by itself. \`off\` needs no confirmation; \`on\` and \`ptt\` ask the person first.
- \`resume\` — spoken alias ("elefante verde") or session id. Leaves the current conversation and resumes that one in this terminal, like \`/resume <alias>\`. Use it only when the person explicitly asks to go back to or switch to another conversation. It happens when your turn ends: do not start more work after calling it, just say in one line that you are switching. You will not remember this conversation there; the current one stays saved and can be resumed the same way.

Reading and lowering model/effort need no confirmation. If the person asks for a change on ANOTHER session, do not use this tool: send it a control message over its socket instead.`

const inputSchema = lazySchema(() =>
  z.strictObject({
    op: z.string().describe(`"get" or one of: ${SESSION_CONFIG_OPS.join(', ')}, resume`),
    value: z
      .union([z.string(), z.boolean(), z.number()])
      .optional()
      .describe('New value; omit with op "get"'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>
type Output = { result?: SessionConfigResult; state?: Record<string, string | boolean>; error?: string }

export const SessionConfigTool = buildTool({
  name: SESSION_CONFIG_TOOL_NAME,
  searchHint: 'change this session settings: model, effort, thinking, permission mode, profile; resume restore switch conversation by alias',
  maxResultSizeChars: 20_000,
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return PROMPT
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  userFacingName() {
    return 'SessionConfig'
  },
  shouldDefer: true,
  isEnabled() {
    return process.env.FNHARNESS_SESSION_CONFIG === '1'
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly(input) {
    return input.op === 'get'
  },
  toAutoClassifierInput(input) {
    return `${input.op} ${input.value ?? ''}`.trim()
  },
  async checkPermissions(input) {
    if (input.op === 'get') return { behavior: 'allow' as const, updatedInput: input }
    const norm = normalizeValue(input.op, input.value)
    // Un valor o clave inválidos se rechazan en call(); no hay nada que confirmar.
    if (norm.ok === false || !requiresConfirmation(input.op, norm.value)) {
      return { behavior: 'allow' as const, updatedInput: input }
    }
    return { behavior: 'ask' as const, message: `Cambiar ${input.op} de esta sesión a ${String(norm.value)}` }
  },
  renderToolUseMessage(input: Partial<z.infer<InputSchema>>) {
    return input.op === 'get' ? 'get' : `${input.op ?? ''} = ${String(input.value ?? '')}`
  },
  async call(input, context) {
    // El contexto de la tool trae el store de la sesión: es el mismo que usa el socket.
    const host: SessionConfigHost = { getAppState: context.getAppState, setAppState: context.setAppState }
    if (input.op === 'get') return { data: { state: readSessionConfig(host.getAppState()) } }
    if (input.op === 'resume') {
      const base = { applied: false, needsConfirm: false, op: 'resume' }
      if (context.agentId) return { data: { result: { ...base, ok: false, error: 'Un subagente no puede cambiar la conversación de la sesión' } } }
      if (context.options.isNonInteractiveSession) return { data: { result: { ...base, ok: false, error: 'Solo se puede cambiar de conversación en una sesión interactiva' } } }
      const plan = await queueResume(String(input.value ?? ''))
      if (plan.ok === false) return { data: { result: { ...base, ok: false, error: plan.error } } }
      return { data: { result: { ...base, ok: true, from: 'esta conversación', to: plan.label, message: 'El cambio se hará al terminar este turno.' } } }
    }
    const result = await applySessionConfig({ op: input.op, value: input.value, origin: 'tool', confirmed: true }, host)
    if (result.restart && 'args' in result.restart) {
      const { args } = result.restart
      // Deja que el resultado de la tool llegue al modelo antes de cerrar.
      setTimeout(() => void requestRestart(args), 1500).unref?.()
    }
    return { data: { result } }
  },
  mapToolResultToToolResultBlockParam(content, toolUseID) {
    const { result, state } = content as Output
    let body: string
    if (state) body = JSON.stringify(state)
    else if (!result) body = 'Sin resultado'
    else if (!result.ok) body = `Rechazado: ${result.error}`
    else body = `${result.message ?? 'Hecho'} (${result.op}: ${String(result.from)} -> ${String(result.to)})`
    return { tool_use_id: toolUseID, type: 'tool_result', content: body, ...(result && !result.ok ? { is_error: true } : {}) }
  },
} satisfies ToolDef<InputSchema, Output>)
