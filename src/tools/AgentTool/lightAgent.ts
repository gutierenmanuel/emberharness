import type { AgentDefinition } from './loadAgentsDir.js'

/**
 * A custom agent with `omitClaudeMd: true`. Explore and Plan carry the flag too
 * but are excluded: it only slims them when they run as subagents.
 */
export function isLightAgent(agent: AgentDefinition | undefined): boolean {
  return (
    agent !== undefined &&
    agent.source !== 'built-in' &&
    agent.omitClaudeMd === true
  )
}

/**
 * Context of a session whose main thread is a light agent (`--agent`): no
 * CLAUDE.md and no gitStatus. Otherwise returns both objects untouched.
 */
export function slimContext(
  light: boolean | undefined,
  userContext: { [k: string]: string },
  systemContext: { [k: string]: string },
): [{ [k: string]: string }, { [k: string]: string }] {
  if (!light) return [userContext, systemContext]
  const { claudeMd: _claudeMd, ...user } = userContext
  const { gitStatus: _gitStatus, ...system } = systemContext
  return [user, system]
}
