import api from './axios'
import type { UserMemory, UserMemoryChangePage, UserMemoryInput, UserMemoryList } from '../types/api'

export const userMemoryKeys = {
    all: ['userMemory'] as const,
    list: ['userMemory', 'list'] as const,
    changes: ['userMemory', 'changes'] as const,
}

/** Tools that write what the agent remembers about the user. */
export const USER_MEMORY_TOOLS = new Set(['remember', 'update_memory', 'forget'])

export async function listUserMemory(): Promise<UserMemoryList> {
    const { data } = await api.get<UserMemoryList>('/user-memory')
    return data
}

export async function addUserMemory(input: UserMemoryInput): Promise<UserMemory> {
    const { data } = await api.post<{ memory: UserMemory }>('/user-memory', input)
    return data.memory
}

export async function updateUserMemory(memoryId: string, patch: Partial<UserMemoryInput>): Promise<UserMemory> {
    const { data } = await api.patch<{ memory: UserMemory }>(`/user-memory/${memoryId}`, patch)
    return data.memory
}

export async function restoreUserMemory(memoryId: string): Promise<UserMemory> {
    const { data } = await api.post<{ memory: UserMemory }>(`/user-memory/${memoryId}/restore`)
    return data.memory
}

export async function deleteUserMemory(memoryId: string): Promise<void> {
    await api.delete(`/user-memory/${memoryId}`)
}

export async function getUserMemoryChanges(cursor?: string): Promise<UserMemoryChangePage> {
    const { data } = await api.get<UserMemoryChangePage>('/user-memory/changes', {
        params: cursor ? { cursor } : {},
    })
    return data
}
