// The "About the user" section of the goal chat context: every valid user memory, one line each.
import { pg } from '../../db/client.js'
import type { UserMemory } from '../../db/schema/index.js'
import type { Db } from '../../db/types.js'
import { listActive } from '../../services/userMemoryService.js'

export interface UserMemoryContext {
    memories: UserMemory[]
    text: string
}

export async function loadUserMemory(userId: string, db: Db = pg): Promise<UserMemoryContext> {
    const memories = await listActive(userId, db)
    return { memories, text: renderUserMemory(memories) }
}

export function renderUserMemory(memories: UserMemory[]): string {
    if (memories.length === 0) return 'About the user: nothing remembered about the user yet.'
    const lines = ['About the user (remembered across conversations; ids for update_memory / forget):']
    for (const m of memories) {
        const tag = m.validUntil ? `${m.kind}, until ${m.validUntil}` : m.kind
        lines.push(`- ${m.id} [${tag}] ${m.content}`)
    }
    return lines.join('\n')
}
