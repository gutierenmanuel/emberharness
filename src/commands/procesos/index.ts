import type { Command } from '../../commands.js'

const procesos = {
  type: 'local-jsx',
  name: 'procesos',
  description:
    'Comandos en marcha en todas las sesiones, en vivo: cuánto llevan, qué gastan y si trabajan o a qué esperan',
  immediate: true,
  isEnabled: () => process.platform === 'linux',
  load: () => import('./procesos.js'),
} satisfies Command

export default procesos
