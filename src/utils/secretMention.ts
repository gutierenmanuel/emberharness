/**
 * ¿Lleva o nombra este texto una credencial? Decide si un mensaje entre sesiones sale a
 * calling sin su contenido. Tapa de más a propósito: basta con nombrar una contraseña.
 */
import { scanForSecrets } from '../services/teamMemorySync/secretScanner.js'

/** Nombres de credencial, sobre texto en minúsculas y sin acentos. Sin \b: también DB_PASSWORD o PGPASSWORD. */
const NAMED = [
  /passw|pasword|pass(?:phrase|code)|contrasen|credencial|credential/,
  /passwort|kennwort|mot de passe|parola d'ordine|palavra-passe|(?<![a-z])senhas?(?![a-z])|парол/,
  /(?<![a-z])llaves?(?![a-z])|(?<![a-z/])(?:admin|root)\s*\/\s*\S|wi-?fi\s*:/,
  /(?:api|access|private|secret|ssh|encryption|signing)[\s_.-]*key/,
  /(?<!en)claves?(?![a-z])/,
  /tokens?(?![a-z])/,
  /secret(?:o|a|os|as|s)?(?![a-z])/,
  /authorization|autorizacion\s*:|(?:set-)?cookie\s*:|sshpass/,
  /(?<![a-z])(?:pwd|psw|pin|t?otp)(?![a-z])/,
  /(?<!\d\s*)(?<![a-z])pass(?![a-z])/, // «1208 pass» es el resultado de unos tests
]
/** «200k tokens» o «12.000 tokens de contexto» son una cuenta, no una credencial. */
const TOKEN_COUNT = /\d[\d.,]*\s*(?:k|m|mil|millones(?:\s+de)?)?\s*tokens(?![a-z])/g

/** Valores que delatan una credencial aunque nadie la nombre. */
const VALUES = [
  /:\/\/[^\s/?#]*@/, // https://token@host
  /:\/\/[^\s/:@]+:[^\s@]+@/, // postgres://usuario:clave@host, aunque la clave lleve «/»
  /(?<![\w-])(?:-u|--user|--proxy-user)[\s=]*["']?[^\s:"']+:\S/, // curl -u usuario:clave
  /(?:mysql|mariadb)\w*\s[^\n]*-p\S/i,
  /(?<![a-z])bearer\s+[\w+/=.~-]{8,}/i,
  /(?<![a-z])basic\s+(?=\S*(?:[a-z][A-Z]|\d|=))[\w+/=-]{8,}/i,
  /BEGIN[ A-Z0-9_-]{0,100}PRIVATE\s*KEY/i,
]
/** Letras de las dos cajas y cifras, seguidas y sin espacios. */
const LONG_RANDOM = /(?<![A-Za-z0-9])(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[A-Z])(?=(?:[A-Za-z]*\d){2})[A-Za-z0-9]{20,}/
/** Hexadecimal largo, salvo los 40 caracteres de un commit. */
const LONG_HEX = /(?<![\da-f])(?![\da-f]{40}(?![\da-f]))[\da-f]{32,}/i
/** Prefijos de clave, sobre el texto sin espacios: pilla las partidas en dos líneas. */
const PREFIXES =
  /sk-(?:ant|proj|or|live|svcacct)-[\w-]{12}|sk_(?:live|test)_\w{12}|gh[pousr]_\w{16}|github_pat_\w{16}|glpat-[\w-]{16}|xox[abeprs]-[\w-]{10}|(?:AKIA|ASIA)[A-Z2-7]{16}|AIza[\w-]{20}|hf_[A-Za-z]{30}|npm_\w{30}|eyJ[\w-]{10,}\.[\w-]{10,}\.|BEGIN[A-Z0-9]*PRIVATEKEY/

export function mentionsSecret(text: string): boolean {
  // NFKC deja los signos de ancho completo como los normales; fuera también los caracteres invisibles.
  const plain = text.normalize('NFKC').replace(/\p{Cf}/gu, '')
  const names = plain.toLowerCase().normalize('NFD').replace(/[\p{M}*`~]/gu, '').replace(TOKEN_COUNT, ' ')
  if (NAMED.some(re => re.test(names)) || [...VALUES, LONG_RANDOM, LONG_HEX].some(re => re.test(plain))) return true
  const compact = plain.replace(/\s+/g, '')
  return PREFIXES.test(compact) || [plain, plain.replace(/\s*\n\s*/g, ''), compact].some(t => scanForSecrets(t).length > 0)
}
