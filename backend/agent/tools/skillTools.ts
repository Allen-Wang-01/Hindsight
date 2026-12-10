// The load_skill tool and the per-run record of which skills are loaded.
import type OpenAI from 'openai'
import { z } from 'zod'
import type { Db } from '../../db/types.js'
import { getSkill, isLoadableSkill, loadableSkills, skillForGoalType } from '../skills/loader.js'
import { toolError } from './types.js'
import type { ToolHandler, ToolOutcome } from './types.js'
import { validatedTool } from './validatedTool.js'

/** Skills loaded in the conversation so far, shared by one run's handlers. */
export interface SkillState {
    loaded: Set<string>
}

export function createSkillState(loaded: Iterable<string> = []): SkillState {
    return { loaded: new Set(loaded) }
}

export const SKILL_TOOLS: OpenAI.Responses.Tool[] = [
    {
        type: 'function',
        name: 'load_skill',
        strict: false,
        description:
            'Load a skill from the catalog: how to set up, work on and review one kind of goal. ' +
            'Call it before doing that work, unless the skill is already loaded. It stays loaded for the rest of the conversation.',
        parameters: {
            type: 'object',
            properties: {
                name: { type: 'string', enum: loadableSkills().map((s) => s.name), description: 'Skill name from the catalog.' },
            },
            required: ['name'],
        },
    },
]

/**
 * A field for dossier results: present only when the goal's type has a skill
 * that is not loaded yet, as a reminder to load it.
 */
export function skillHint(state: SkillState, goalType: string): { skill_not_loaded: string } | Record<string, never> {
    const skill = skillForGoalType(goalType)
    if (!skill || state.loaded.has(skill.name)) return {}
    return { skill_not_loaded: `${skill.name}: call load_skill before setting up, practicing or reviewing this goal` }
}

export function createSkillHandlers(db: Db, state: SkillState): Record<string, ToolHandler> {
    return {
        load_skill: validatedTool('load_skill', z.object({ name: z.string() }), db, async (a): Promise<ToolOutcome> => {
            if (!isLoadableSkill(a.name)) {
                return { result: toolError('invalid_argument', `No skill named "${a.name}" in the catalog`, 'unknown_skill') }
            }
            const skill = getSkill(a.name)!
            if (state.loaded.has(skill.name)) {
                return { result: { skill: skill.name, note: 'Already loaded: it is in the Skills section.' } }
            }
            state.loaded.add(skill.name)
            return { result: { skill: skill.name, version: skill.version, content: skill.body } }
        }),
    }
}
