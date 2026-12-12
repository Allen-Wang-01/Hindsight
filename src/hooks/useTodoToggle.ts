import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { goalKeys, setTodoStatus } from '../api/goals'
import { trackingKeys } from '../api/tracking'
import { feedKeys } from '../api/feed'
import type { GoalDetail, Todo, WeekOverview } from '../types/api'
import { getApiErrorMessage } from '../utils/apiErrorMessage'

interface ToggleVars {
    goalId: string
    todoId: string
    status: 'done' | 'open'
}

function withStatus(todo: Todo, status: 'done' | 'open'): Todo {
    return { ...todo, status, completedAt: status === 'done' ? new Date().toISOString() : null }
}

/** Moves the todo between the detail's open and done lists. */
function patchDetail(detail: GoalDetail, { todoId, status }: ToggleVars): GoalDetail {
    const todo = [...detail.openTodos, ...detail.doneTodos].find((t) => t.id === todoId)
    if (!todo) return detail
    const updated = withStatus(todo, status)
    const openTodos = detail.openTodos.filter((t) => t.id !== todoId)
    const doneTodos = detail.doneTodos.filter((t) => t.id !== todoId)
    if (status === 'open') openTodos.push(updated)
    else doneTodos.push(updated)
    openTodos.sort((a, b) => a.position - b.position)
    return { ...detail, openTodos, doneTodos }
}

function patchWeek(week: WeekOverview, { todoId, status }: ToggleVars): WeekOverview {
    const patch = (rows: WeekOverview['todos']) =>
        rows.map((row) => (row.todo.id === todoId ? { ...row, todo: withStatus(row.todo, status) } : row))
    return { ...week, todos: patch(week.todos), undatedTodos: patch(week.undatedTodos) }
}

/**
 * Checks a todo off (or back on) from a panel. The change shows at once and is rolled
 * back if the server refuses it; goal and tracking data are refetched afterwards.
 */
export function useTodoToggle() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: ({ goalId, todoId, status }: ToggleVars) => setTodoStatus(goalId, todoId, status),
        onMutate: async (vars) => {
            const detailKey = goalKeys.detail(vars.goalId)
            await Promise.all([
                queryClient.cancelQueries({ queryKey: detailKey }),
                queryClient.cancelQueries({ queryKey: trackingKeys.week }),
            ])
            const previousDetail = queryClient.getQueryData<GoalDetail>(detailKey)
            const previousWeek = queryClient.getQueryData<WeekOverview>(trackingKeys.week)
            if (previousDetail) queryClient.setQueryData(detailKey, patchDetail(previousDetail, vars))
            if (previousWeek) queryClient.setQueryData(trackingKeys.week, patchWeek(previousWeek, vars))
            return { previousDetail, previousWeek }
        },
        onError: (err, vars, context) => {
            if (context?.previousDetail) queryClient.setQueryData(goalKeys.detail(vars.goalId), context.previousDetail)
            if (context?.previousWeek) queryClient.setQueryData(trackingKeys.week, context.previousWeek)
            toast.error(getApiErrorMessage(err, 'Could not update the todo.', 'error'))
        },
        onSettled: () => {
            void queryClient.invalidateQueries({ queryKey: goalKeys.all })
            void queryClient.invalidateQueries({ queryKey: trackingKeys.all })
            void queryClient.invalidateQueries({ queryKey: feedKeys.all })
        },
        // Roll back right away instead of retrying.
        retry: false,
    })
}
