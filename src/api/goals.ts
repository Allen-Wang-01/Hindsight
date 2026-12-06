import api from './axios'
import type { ActivityPage, GoalCard, GoalDetail, GoalLifecycle, GoalMemory, MemoryChangePage, Todo } from '../types/api'

export const goalKeys = {
    all: ['goals'] as const,
    list: (lifecycle: GoalLifecycle) => ['goals', 'list', lifecycle] as const,
    detail: (goalId: string) => ['goals', 'detail', goalId] as const,
    activity: (goalId: string) => ['goals', 'activity', goalId] as const,
    memory: (goalId: string) => ['goals', 'memory', goalId] as const,
    memoryChanges: (goalId: string) => ['goals', 'memoryChanges', goalId] as const,
}

export async function listGoals(lifecycle: GoalLifecycle): Promise<GoalCard[]> {
    const { data } = await api.get<{ goals: GoalCard[] }>('/goals', { params: { lifecycle } })
    return data.goals
}

export async function getGoal(goalId: string): Promise<GoalDetail> {
    const { data } = await api.get<GoalDetail>(`/goals/${goalId}`)
    return data
}

export async function getGoalActivity(goalId: string, cursor?: string): Promise<ActivityPage> {
    const { data } = await api.get<ActivityPage>(`/goals/${goalId}/activity`, {
        params: cursor ? { cursor } : {},
    })
    return data
}

export async function getGoalMemory(goalId: string): Promise<GoalMemory> {
    const { data } = await api.get<GoalMemory>(`/goals/${goalId}/memory`)
    return data
}

export async function getGoalMemoryChanges(goalId: string, cursor?: string): Promise<MemoryChangePage> {
    const { data } = await api.get<MemoryChangePage>(`/goals/${goalId}/memory/changes`, {
        params: cursor ? { cursor } : {},
    })
    return data
}

export async function setTodoStatus(goalId: string, todoId: string, status: 'done' | 'open'): Promise<Todo> {
    const { data } = await api.patch<{ todo: Todo }>(`/goals/${goalId}/todos/${todoId}`, { status })
    return data.todo
}
