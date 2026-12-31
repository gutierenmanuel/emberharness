import { TASK_CREATE_TOOL_NAME } from '../tools/TaskCreateTool/constants.js'
import { TASK_UPDATE_TOOL_NAME } from '../tools/TaskUpdateTool/constants.js'
import { createTodos } from './tasks.js'

/** Steps in a `--todos` value: a JSON array of titles, or one title per line. */
export function parseTodosFlag(value: string): string[] {
  const text = value.trim()
  if (!text.startsWith('[')) {
    return text
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('is not valid JSON')
  }
  if (!Array.isArray(parsed) || parsed.some(s => typeof s !== 'string')) {
    throw new Error('must be a JSON array of strings')
  }
  return parsed as string[]
}

/**
 * Loads the steps a launcher hands over into `taskListId` and returns the text
 * that tells the new agent or session about them. Pass no list when it will
 * not have the Task tools (-p): the steps then travel as text only.
 */
export async function handOffTodos(
  taskListId: string | undefined,
  steps: readonly string[],
): Promise<string> {
  if (!taskListId) {
    return `Steps of this job, in order:\n${steps.map(s => `- ${s}`).join('\n')}`
  }
  const todos = await createTodos(taskListId, steps)
  return `Your task list already holds the steps of this job (task ID and title):
${todos.map(t => `#${t.id} ${t.subject}`).join('\n')}

The user follows your progress by it. Mark each step in_progress with ${TASK_UPDATE_TOOL_NAME} when you start it and completed as soon as it is done, one at a time, never several at once at the end. If you discover more steps, add them with ${TASK_CREATE_TOOL_NAME} and keep the numbering. A step you could not finish stays open, and your final report says why.`
}
