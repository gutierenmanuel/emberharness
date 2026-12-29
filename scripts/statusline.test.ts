/**
 * statusline.sh against the `fnharness` block the fork adds to the status bar
 * input. Needs jq and bc (the script itself does).
 */
import { describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'

const SCRIPT = resolve(import.meta.dir, '..', 'statusline.sh')
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '')

function render(input: object, env: Record<string, string> = {}, columns = 400): string[] {
  const proc = Bun.spawnSync(['bash', SCRIPT], {
    // Outside any repo: the script shows the git branch of its cwd, and a branch
    // name (e.g. quick/…-opus) must not leak into the assertions.
    cwd: mkdtempSync(join(tmpdir(), 'fnh-sl-cwd-')),
    stdin: new TextEncoder().encode(JSON.stringify({ terminal: { columns }, ...input })),
    env: { ...process.env, CLAUDE_CONFIG_DIR: mkdtempSync(join(tmpdir(), 'fnh-sl-')), ...env },
  })
  expect(proc.exitCode).toBe(0)
  return strip(proc.stdout.toString()).split('\n').filter(Boolean)
}

const common = {
  session_id: '',
  workspace: { current_dir: '/tmp' },
  cost: { total_cost_usd: 1.234 },
}

const qwen = {
  ...common,
  model: { id: 'qwen36-35b-heretic-q4km', display_name: 'qwen36-35b-heretic-q4km' },
  context_window: {
    context_window_size: 32768,
    used_percentage: 28,
    current_usage: { input_tokens: 9000, output_tokens: 120, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  },
  rate_limits: { five_hour: { used_percentage: 50, resets_at: 0 } },
  fnharness: {
    account: { id: 'qwen36', label: 'Qwen3.6 35B heretic (local)', provider: 'qwen36', base_url: 'http://localhost:8090/v1', local: true, model: 'qwen36-35b-heretic-q4km', server_model: null },
    context: { window: 32768, source: 'server', autocompact_at: 29500, max_output_tokens: 4096 },
    server: { online: true, n_ctx: 32768, age_s: 3 },
    speed: { ttft_s: 0.42, generation_tokens_per_second: 42, prompt_tokens_per_second: 1500, draft_tokens: 120, draft_accepted_tokens: 90 },
    cost: { kind: 'free' },
  },
}

const claude = {
  ...common,
  model: { id: 'claude-sonnet-5-5', display_name: 'Sonnet 5.5' },
  context_window: { context_window_size: 200000, used_percentage: 10, current_usage: { input_tokens: 20000, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
  rate_limits: { five_hour: { used_percentage: 12, resets_at: 0 } },
  fnharness: {
    account: { id: 'claude', label: 'Claude', provider: null, base_url: null, local: false, model: 'claude-sonnet-5-5', server_model: null },
    context: { window: 200000, source: 'claude', autocompact_at: 167000, max_output_tokens: 32000 },
    server: null,
    speed: null,
    cost: { kind: 'subscription' },
  },
}

describe('statusline.sh', () => {
  test('local account: model, real window, compact threshold, output cap, server and speed', () => {
    const [l1, l2, l3] = render(qwen)
    expect(l1).toContain('qwen36 › qwen36-35b-heretic-q4km')
    expect(l1).toContain('● en línea')
    expect(l2).toContain('28%')
    expect(l2).toContain('9k/32k')
    expect(l2).toContain('⟳29.5k')
    expect(l2).toContain('local · sin coste')
    expect(l2).not.toContain('5h')
    expect(l3).toContain('Qwen3.6 35B heretic (local) @ localhost:8090')
    expect(l3).toContain('ventana 32k (servidor)')
    expect(l3).toContain('salida máx 4k')
    expect(l3).toContain('↯ TTFT 0.42 s · gen 42.0 tok/s · lectura 1500 tok/s · espec. 75%')
    expect(l1 + l2 + l3).not.toMatch(/200k|claude|opus|sonnet/i)
  })

  test('server down and no measurements yet', () => {
    const down = { ...qwen, fnharness: { ...qwen.fnharness, server: { online: false, n_ctx: null, age_s: 1 }, speed: null, context: { ...qwen.fnharness.context, source: 'preset' } } }
    const [l1, , l3] = render(down)
    expect(l1).toContain('○ sin respuesta')
    expect(l3).toContain('ventana 32k (preset)')
    expect(l3).toContain('sin medidas aún')
  })

  test('claude account keeps cost and limits, no speed line', () => {
    const [l1, l2, l3] = render(claude)
    expect(l1).toContain('claude › Sonnet 5.5')
    expect(l2).toContain('20k/200k')
    expect(l2).toContain('$1.234')
    expect(l2).toContain('5h █░░░░░░░░░ 12%')
    expect(l3).toContain('ventana 200k')
    expect(l3).toContain('última ↓20k/↑1')
    expect(l3).not.toContain('↯')
  })

  describe('limites 5h/7d segun el tipo de backend, no segun el id', () => {
    const limits = { five_hour: { used_percentage: 42, resets_at: 0 }, seven_day: { used_percentage: 17, resets_at: 0 } }
    const withAccount = (account: object) => ({ ...claude, rate_limits: limits, fnharness: { ...claude.fnharness, account: { ...claude.fnharness.account, ...account } } })

    test('claude nativa: Limits con 5h y 7d', () => {
      const l2 = render(withAccount({ id: 'claude' }))[1]!
      expect(l2).toContain('5h ████░░░░░░ 42%')
      expect(l2).toContain('7d ██░░░░░░░░ 17%')
    })

    test('claude-aurgi (kind anthropic, otro id): tambien Limits con 5h y 7d y su id en la linea 3', () => {
      const [l1, l2] = render(withAccount({ id: 'claude-aurgi' }))
      expect(l2).toContain('5h ████░░░░░░ 42%')
      expect(l2).toContain('7d ██░░░░░░░░ 17%')
      expect(l1).toContain('claude-aurgi › Sonnet 5.5')
    })

    test('provider anthropic explicito tambien cuenta como Claude', () => {
      expect(render(withAccount({ id: 'otra', provider: 'anthropic' }))[1]).toContain('5h ████░░░░░░ 42%')
    })

    test('cuenta no Anthropic (provider propio): sin Limits', () => {
      const out = render(withAccount({ id: 'zcode', provider: 'zai-coding-plan', base_url: 'https://api.z.ai/api/coding/paas/v4' })).join('\n')
      expect(out).not.toContain('42%')
    })

    test('cuenta con URL propia o local, aunque no traiga provider: sin Limits', () => {
      expect(render(withAccount({ id: 'x', base_url: 'https://api.venice.ai/api/v1' })).join('\n')).not.toContain('42%')
      expect(render(withAccount({ id: 'y', local: true }))
        .join('\n')).not.toContain('42%')
    })

    test('el correo de claude-aurgi sale de su config importado, no del de otra cuenta', () => {
      const home = mkdtempSync(join(tmpdir(), 'fnh-home-'))
      const imp = mkdtempSync(join(tmpdir(), 'fnh-imp-'))
      mkdirSync(join(home, '.fnharness'), { recursive: true })
      writeFileSync(join(home, '.fnharness', 'accounts.json'), JSON.stringify({ accounts: { 'claude-aurgi': { kind: 'anthropic', importedFrom: imp } } }))
      writeFileSync(join(imp, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'aurgi@example.com' } }))
      writeFileSync(join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'principal@example.com' } }))
      const tmp = mkdtempSync(join(tmpdir(), 'fnh-tmp-'))
      const env = { HOME: home, TMPDIR: tmp, CLAUDE_CONFIG_DIR: '' }
      const out = render(withAccount({ id: 'claude-aurgi', email: null }), env).join('\n')
      expect(out).toContain('Anthropic aurgi@example.com')
      expect(out).not.toContain('principal@example.com')
    })
  })

  describe('correo de la cuenta', () => {
    const withEmail = (email: string | null) => ({ ...claude, fnharness: { ...claude.fnharness, account: { ...claude.fnharness.account, email, org: null } } })
    // Un config falso con .claude.json y TMPDIR propio para que la cache no cruce tests.
    function fakeConfig(email: string): { CLAUDE_CONFIG_DIR: string; TMPDIR: string } {
      const dir = mkdtempSync(join(tmpdir(), 'fnh-cfg-'))
      writeFileSync(join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: email, accessToken: 'SECRETO' } }))
      return { CLAUDE_CONFIG_DIR: dir, TMPDIR: mkdtempSync(join(tmpdir(), 'fnh-tmp-')) }
    }

    test('el correo del JSON se pinta junto a la etiqueta de la cuenta', () => {
      const l3 = render(withEmail('persona@example.com'))[2]!
      expect(l3).toContain('Anthropic persona@example.com')
      expect(l3).toContain('ventana 200k')
    })

    test('sin correo la linea queda como siempre', () => {
      expect(render(withEmail(null))[2]).not.toContain('Anthropic')
      expect(render(claude)[2]).toContain('ventana 200k')
    })

    test('cuenta OpenAI-compatible con correo: va tras la etiqueta y antes de la URL', () => {
      const l3 = render({ ...qwen, fnharness: { ...qwen.fnharness, account: { ...qwen.fnharness.account, email: 'dueno@ejemplo.com' } } })[2]!
      expect(l3).toContain('Qwen3.6 35B heretic (local) dueno@ejemplo.com @ localhost:8090')
    })

    test('respaldo: sin correo en el JSON lo lee de <config>/.claude.json y nunca imprime el token', () => {
      const env = fakeConfig('respaldo@example.com')
      const out = render(claude, env).join('\n')
      expect(out).toContain('Anthropic respaldo@example.com')
      expect(out).not.toContain('SECRETO')
      // segunda pasada: misma salida, ahora desde la cache
      expect(render(claude, env).join('\n')).toContain('respaldo@example.com')
    })

    test('respaldo solo para la cuenta claude: una OpenAI-compatible no hereda el correo de Anthropic', () => {
      const out = render(qwen, fakeConfig('ajeno@example.com')).join('\n')
      expect(out).not.toContain('ajeno@example.com')
    })

    test('sin bloque .fnharness (binario oficial) y con correo en el config aparece la linea de cuenta', () => {
      const lines = render({ ...common, model: { display_name: 'X' } }, fakeConfig('oficial@example.com'))
      expect(lines.some(l => l.includes('Anthropic oficial@example.com'))).toBe(true)
    })
  })

  describe('ancho, permisos y escucha', () => {
    test('a 80 columnas ninguna linea se pasa del ancho y se quitan los datos menos utiles', () => {
      const input = { ...claude, session_id: 'abc-123', fnharness: { ...claude.fnharness, account: { ...claude.fnharness.account, email: 'persona@example.com' } } }
      const lines = render(input, { FN_REGISTRY_ROOT: mkdtempSync(join(tmpdir(), 'fnh-empty-')) }, 80)
      for (const l of lines) expect([...l].length).toBeLessThanOrEqual(78)
      expect(lines[1]).toContain('ctx')
      expect(lines.join('\n')).not.toContain('--resume')
    })

    test('bypass se marca en la linea de identidad', () => {
      expect(render({ ...claude, permission_mode: 'bypassPermissions' })[0]).toContain(' BYPASS ')
      expect(render({ ...claude, permission_mode: 'default' })[0]).not.toContain('BYPASS')
    })

    test('el effort en uso va junto al modelo y aguanta a 80 columnas; sin el campo no se pinta', () => {
      const max = { ...claude, effort: { level: 'max' }, permission_mode: 'bypassPermissions' }
      expect(render(max)[0]).toStartWith('claude › Sonnet 5.5 │ effort max │')
      expect(render(max, {}, 60)[0]).toContain('effort max')
      expect(render(claude).join('\n')).not.toContain('effort')
      expect(render(qwen).join('\n')).not.toContain('effort')
    })

    test('estado de la escucha: off, on, ptt y hablando', () => {
      const v = (voice: object) => render({ ...claude, fnharness: { ...claude.fnharness, voice } })[0]!
      expect(v({ listening: false, speaking: false, mode: null, focus: null })).toContain('○ voz off')
      expect(v({ listening: true, speaking: false, mode: 'on', focus: null })).toContain('● escucha')
      expect(v({ listening: true, speaking: false, mode: 'ptt', focus: null })).toContain('◉ ptt')
      expect(v({ listening: true, speaking: true, mode: 'on', focus: null })).toContain('▶ hablando')
      expect(v({ listening: true, speaking: false, mode: 'on', focus: { target: 'x', label: 'oso naranja' } })).toContain('→ oso naranja')
    })
  })

  test('hosted unpriced account says so instead of showing a fake Claude cost', () => {
    const hosted = { ...qwen, fnharness: { ...qwen.fnharness, account: { ...qwen.fnharness.account, id: 'deepseek', local: false, base_url: 'https://api.deepseek.com/v1' }, server: null, speed: null, cost: { kind: 'unpriced' } } }
    const [, l2, l3] = render(hosted)
    expect(l2).toContain('sin tarifa')
    expect(l3).not.toContain('↯')
  })

  test('without a known window it prints ? instead of assuming 200k', () => {
    const [, l2] = render({ ...common, model: { display_name: 'X' } })
    expect(l2).toContain('/?')
  })

  describe('alias hablable de la sesion', () => {
    // Registro falso: un get_session_alias.py que imprime lo que le pasa el test.
    function fakeRegistry(body: string): string {
      const root = mkdtempSync(join(tmpdir(), 'fnh-reg-'))
      const dir = join(root, 'python', 'functions', 'infra')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'get_session_alias.py'), body)
      chmodSync(join(dir, 'get_session_alias.py'), 0o755)
      return root
    }
    const withSession = { ...claude, session_id: 'abc-123' }

    test('shows the alias as a chip on the first line, with its animal emoji', () => {
      const root = fakeRegistry('print("🐶 perro grande")\n')
      const lines = render(withSession, { FN_REGISTRY_ROOT: root })
      expect(lines[0]).toStartWith(' 🐶 perro grande  │ claude › Sonnet 5.5')
      expect(lines[2]).toContain('emberh --resume abc-123')
    })

    test('the emoji counts as two columns when fitting the width', () => {
      const root = fakeRegistry('print("🐶 perro grande")\n')
      const lines = render(withSession, { FN_REGISTRY_ROOT: root }, 60)
      // ancho visible: cada emoji ocupa 2 columnas en la terminal
      const cols = (l: string) => [...l].reduce((n, ch) => n + (/\p{Extended_Pictographic}/u.test(ch) ? 2 : 1), 0)
      for (const l of lines) expect(cols(l)).toBeLessThanOrEqual(58)
      expect(lines[0]).toContain('🐶 perro grande')
    })

    test('passes its own pid so the registry can find the session', () => {
      const root = fakeRegistry('import sys\nprint("args=" + " ".join(sys.argv[1:]))\n')
      const lines = render(withSession, { FN_REGISTRY_ROOT: root })
      expect(lines[0]).toMatch(/args=.*--from-pid \d+/)
    })

    test('a failing or missing alias script leaves the bar without a chip', () => {
      for (const root of [fakeRegistry('import sys\nsys.exit(1)\n'), mkdtempSync(join(tmpdir(), 'fnh-empty-'))]) {
        const lines = render(withSession, { FN_REGISTRY_ROOT: root })
        expect(lines[0]).toStartWith('claude › Sonnet 5.5')
        expect(lines[2]).toContain('emberh --resume abc-123')
      }
    })

    test('no session id: no resume line and no alias lookup', () => {
      const root = fakeRegistry('print("no debe verse")\n')
      const lines = render(claude, { FN_REGISTRY_ROOT: root })
      expect(lines.join('\n')).not.toContain('no debe verse')
      expect(lines.join('\n')).not.toContain('--resume')
    })
  })
})
