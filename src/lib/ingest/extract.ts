import Anthropic from '@anthropic-ai/sdk'
import { storyPromptEnum, contactTypeEnum, contactVisibilityEnum } from '@/lib/db/schema'
import type { SuggestionProposal } from '@/lib/db/repos/ingest-suggestions'

export type ExistingRecordSummary = {
  storyEntries: { prompt: string; bodyText: string }[]
  contactTypesOnFile: string[]
}

const TOOL = {
  name: 'propose_suggestions',
  description: 'Propose facts extracted from a transcript about one person, for a human to review before anything is saved.',
  input_schema: {
    type: 'object' as const,
    additionalProperties: false,
    properties: {
      suggestions: {
        type: 'array' as const,
        items: {
          type: 'object' as const,
          additionalProperties: false,
          properties: {
            targetKind: { type: 'string', enum: ['STORY', 'CONTACT'] },
            confidence: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
            // Anthropic's strict-mode JSON Schema subset doesn't support the
            // `type: [X, 'null']` array-of-types shorthand — confirmed live
            // (a 400 rejected it, specifically the combination with `enum`)
            // and against the documented subset, which lists `anyOf` as
            // supported but not type arrays. `anyOf: [{type: X, ...}, {type:
            // 'null'}]` is the correct nullable-field idiom for every field
            // below, not just the enum ones — the non-enum fields used the
            // same unsupported shorthand and would have failed identically
            // the moment a real transcript produced a null for one of them.
            storyPrompt: { anyOf: [{ type: 'string', enum: storyPromptEnum.enumValues }, { type: 'null' }] },
            storyTitle: { anyOf: [{ type: 'string' }, { type: 'null' }] },
            storyBody: { anyOf: [{ type: 'string' }, { type: 'null' }] },
            storyAboutYear: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
            storyIsUncertain: { anyOf: [{ type: 'boolean' }, { type: 'null' }] },
            contactType: { anyOf: [{ type: 'string', enum: contactTypeEnum.enumValues }, { type: 'null' }] },
            contactRawValue: { anyOf: [{ type: 'string' }, { type: 'null' }] },
            contactVisibility: { anyOf: [{ type: 'string', enum: contactVisibilityEnum.enumValues }, { type: 'null' }] },
          },
          required: [
            'targetKind', 'confidence', 'storyPrompt', 'storyTitle', 'storyBody', 'storyAboutYear',
            'storyIsUncertain', 'contactType', 'contactRawValue', 'contactVisibility',
          ],
        },
      },
    },
    required: ['suggestions'],
  },
  strict: true,
}

type RawSuggestion = {
  targetKind: 'STORY' | 'CONTACT'
  confidence: 'HIGH' | 'MEDIUM' | 'LOW'
  storyPrompt: string | null; storyTitle: string | null; storyBody: string | null
  storyAboutYear: number | null; storyIsUncertain: boolean | null
  contactType: string | null; contactRawValue: string | null; contactVisibility: string | null
}

function toProposal(r: RawSuggestion): SuggestionProposal {
  if (r.targetKind === 'CONTACT') {
    return {
      targetKind: 'CONTACT', confidence: r.confidence,
      type: r.contactType!, rawValue: r.contactRawValue!, visibility: r.contactVisibility!,
    }
  }
  return {
    targetKind: 'STORY', confidence: r.confidence,
    prompt: r.storyPrompt!, title: r.storyTitle, bodyText: r.storyBody!,
    aboutYear: r.storyAboutYear, isUncertain: r.storyIsUncertain ?? false,
  }
}

export async function extractSuggestions(
  transcript: string, existing: ExistingRecordSummary,
): Promise<SuggestionProposal[]> {
  const client = new Anthropic()
  const existingSummary = [
    existing.storyEntries.length > 0
      ? `Already recorded stories:\n${existing.storyEntries.map((e) => `- [${e.prompt}] ${e.bodyText}`).join('\n')}`
      : 'No stories recorded yet.',
    existing.contactTypesOnFile.length > 0
      ? `Contact types already on file: ${existing.contactTypesOnFile.join(', ')}`
      : 'No contact details recorded yet.',
  ].join('\n\n')

  const response = await client.messages.create({
    model: 'claude-opus-5',
    max_tokens: 4096,
    output_config: { effort: 'medium' },
    system: `You extract facts from a transcript of someone describing a family member, for a genealogy app. `
      + `Only propose a fact that is actually stated or clearly implied — never invent details. `
      + `Skip anything that exactly matches what's already recorded (shown below); a genuinely different `
      + `value for something already recorded is fine to propose. One transcript can yield several STORY `
      + `suggestions across different prompts if it covers more than one topic.\n\n${existingSummary}`,
    tools: [TOOL],
    tool_choice: { type: 'tool', name: 'propose_suggestions' },
    messages: [{ role: 'user', content: transcript }],
  })

  const toolUse = response.content.find((b) => b.type === 'tool_use')
  if (!toolUse || toolUse.type !== 'tool_use') return []
  const input = toolUse.input as { suggestions: RawSuggestion[] }
  return input.suggestions.map(toProposal)
}
