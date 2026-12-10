// Whether a goal chat tool call wrote to memory, judged from its saved result.

/** Tools that write what is remembered about the user rather than a goal. */
export const USER_MEMORY_TOOL_NAMES = new Set(['remember', 'update_memory', 'forget'])

const READ_TOOLS = new Set(['get_goal_dossier', 'search_history', 'load_skill', 'read_notes', 'list_goal_conversations'])

/** Result keys that carry no applied change: the goal id, a pending proposal, a no-change note. */
const NON_WRITE_KEYS = new Set(['goal_id', 'pending_confirmation', 'note'])

/** True when the call changed a goal or a user memory now; proposals still waiting and no-op calls do not count. */
export function isMemoryWrite(name: string, ok: boolean, result: unknown): boolean {
    if (!ok || READ_TOOLS.has(name)) return false
    if (result === null || typeof result !== 'object') return false
    if (USER_MEMORY_TOOL_NAMES.has(name)) return !('note' in result)
    if (name === 'resolve_proposal') return (result as { outcome?: unknown }).outcome === 'applied'
    return Object.keys(result).some((key) => !NON_WRITE_KEYS.has(key))
}
