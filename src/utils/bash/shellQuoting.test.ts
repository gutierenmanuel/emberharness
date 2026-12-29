/** Lo que escribe el agente tiene que llegar igual al shell: se lanza de verdad y se mira lo que sale. */
import { describe, expect, test } from 'bun:test'
import { exec } from '../Shell.js'

const run = async (command: string) => {
  const shell = await exec(command, new AbortController().signal, 'bash', { timeout: 5000, preventCwdChanges: true })
  const { stdout, code } = await shell.result
  return { out: stdout.trim(), code }
}

describe('«!» llega entero al shell', () => {
  const cases: [string, string, string | RegExp][] = [
    ['$! con comillas simples', `sleep 0.1 & printf 'hijo %s\\n' $!`, /^hijo \d+$/],
    ['$! con comillas y tubería', `sleep 0.1 & echo 'hijo' $! | cat`, /^hijo \d+$/],
    ['negación en un if', `if ! grep -q 'no está' /dev/null; then echo 'negado'; fi`, 'negado'],
    ['negación suelta', `! false && echo 'negado'`, 'negado'],
    ['negación tras && y con tubería', `true && ! false | false && echo 'negado'`, 'negado'],
    ['test con !', `[ ! -e '/no/existe' ] && echo 'no existe'`, 'no existe'],
    ['dentro de comillas dobles', `echo "it's ! ok"`, `it's ! ok`],
    ['dentro de comillas dobles y con tubería', `echo "it's ! ok" | cat`, `it's ! ok`],
    ['dentro de comillas simples y con tubería', `echo 'a!b' | grep -c 'a!b'`, '1'],
  ]
  for (const [name, command, expected] of cases) {
    test(name, async () => {
      const { out } = await run(command)
      if (expected instanceof RegExp) expect(out).toMatch(expected)
      else expect(out).toBe(expected)
    })
  }

  test('kill $! para de verdad lo que se lanzó con &', async () => {
    const { out } = await run(`sleep 4 & h=$!; kill $! && echo 'parado'; sleep 0.1; kill -0 $h 2>/dev/null || echo 'ya no está'`)
    expect(out).toBe('parado\nya no está')
  })
})

test('$? con tubería no se pierde', async () => {
  expect((await run(`false; echo 'salida' $? | cat`)).out).toBe('salida 1')
})

test('nadie se queda esperando la entrada, ni el primero ni el último', async () => {
  expect((await run(`cat; echo 'sigue'; cat`)).out).toBe('sigue')
  expect((await run(`cat # it's all`)).code).toBe(0)
  expect((await run(`cat | wc -c`)).out).toBe('0')
})

describe('lo que ya iba bien sigue igual', () => {
  test('variables, sustituciones, comillas y barras', async () => {
    const { out } = await run(`x='uno dos'; printf '%s|' "$x" '$x' "$(echo tres)" \\$x 'c:\\n' "d\\\\e"`)
    expect(out).toBe('uno dos|$x|tres|$x|c:\\n|d\\e|')
  })
  test('heredoc y varias líneas', async () => {
    expect((await run(`cat <<'EOF'\nit's $x !\nEOF`)).out).toBe(`it's $x !`)
    expect((await run(`echo 'uno\ndos!'`)).out).toBe('uno\ndos!')
  })
  test('un comentario al final no se come nada', async () => {
    expect((await run(`echo 'uno' # it's un comentario !`)).out).toBe('uno')
  })
  test('una entrada propia se respeta', async () => {
    expect((await run(`grep -c '' < /etc/hostname`)).out).toBe('1')
  })
  test('el código de salida es el del comando', async () => {
    expect((await run(`echo 'x' > /dev/null; exit 7`)).code).toBe(7)
  })
})
