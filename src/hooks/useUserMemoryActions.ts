import { useMutation, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import {
    addUserMemory,
    deleteUserMemory,
    restoreUserMemory,
    updateUserMemory,
    userMemoryKeys,
} from '../api/userMemory'
import type { UserMemoryInput } from '../types/api'
import { getApiErrorMessage } from '../utils/apiErrorMessage'

/** Memory page writes; each refreshes the list and the history when it settles. */
export function useUserMemoryActions() {
    const queryClient = useQueryClient()
    const onSettled = () => void queryClient.invalidateQueries({ queryKey: userMemoryKeys.all })
    const onError = (fallback: string) => (err: unknown) => {
        toast.error(getApiErrorMessage(err, fallback, 'error'))
    }

    const add = useMutation({
        mutationFn: (input: UserMemoryInput) => addUserMemory(input),
        onError: onError('Could not add the memory.'),
        onSettled,
    })
    const update = useMutation({
        mutationFn: ({ memoryId, patch }: { memoryId: string; patch: Partial<UserMemoryInput> }) =>
            updateUserMemory(memoryId, patch),
        onError: onError('Could not save the memory.'),
        onSettled,
    })
    const restore = useMutation({
        mutationFn: (memoryId: string) => restoreUserMemory(memoryId),
        onError: onError('Could not restore the memory.'),
        onSettled,
    })
    const remove = useMutation({
        mutationFn: (memoryId: string) => deleteUserMemory(memoryId),
        onError: onError('Could not delete the memory.'),
        onSettled,
    })

    return { add, update, restore, remove }
}
