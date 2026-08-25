import { describe, it, expect, vi, afterEach } from 'vitest'
import { extractSuggestions } from '@/lib/ingest/extract'

const mockCreate = vi.fn()
vi.mock('@anthropic-ai/sdk', () => ({
  // Must be a real function (not an arrow fn) — extract.ts calls `new Anthropic()`,
  // and arrow functions can never be used as constructors.
  default: vi.fn().mockImplementation(function () {
    return { messages: { create: mockCreate } }
  }),
}))

describe('extractSuggestions', () => {
  afterEach(() => vi.restoreAllMocks())

  it('maps a valid tool_use response into typed SuggestionProposal objects', async () => {
    mockCreate.mockResolvedValue({
      content: [{
        type: 'tool_use',
        input: {
          suggestions: [
            {
              targetKind: 'STORY', confidence: 'HIGH',
              storyPrompt: 'FUN', storyTitle: null, storyBody: 'Bingo on Tuesdays', storyAboutYear: null, storyIsUncertain: false,
              contactType: null, contactRawValue: null, contactVisibility: null,
            },
            {
              targetKind: 'CONTACT', confidence: 'MEDIUM',
              storyPrompt: null, storyTitle: null, storyBody: null, storyAboutYear: null, storyIsUncertain: null,
              contactType: 'PHONE_MOBILE', contactRawValue: '6175550148', contactVisibility: 'MEMBERS',
            },
          ],
        },
      }],
    })

    const result = await extractSuggestions('transcript text', { storyEntries: [], contactTypesOnFile: [] })

    expect(result).toEqual([
      { targetKind: 'STORY', confidence: 'HIGH', prompt: 'FUN', title: null, bodyText: 'Bingo on Tuesdays', aboutYear: null, isUncertain: false },
      { targetKind: 'CONTACT', confidence: 'MEDIUM', type: 'PHONE_MOBILE', rawValue: '6175550148', visibility: 'MEMBERS' },
    ])
  })

  it('returns an empty array when Claude proposes nothing', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'tool_use', input: { suggestions: [] } }] })
    const result = await extractSuggestions('silence', { storyEntries: [], contactTypesOnFile: [] })
    expect(result).toEqual([])
  })

  // Anthropic's strict tool-use mode requires EVERY object-type node in the
  // schema to declare additionalProperties: false, not just the ones that
  // happen to have nested properties — a single omitted top-level
  // declaration is invisible to every other test in this file (they all
  // mock the API response, never validate the request), and only surfaces
  // as a live 400 from the real API: exactly what happened in production,
  // where the array-item schema had it but the outer input_schema didn't.
  it('sets additionalProperties: false on every object-type node in the tool schema', async () => {
    mockCreate.mockResolvedValue({ content: [{ type: 'tool_use', input: { suggestions: [] } }] })
    await extractSuggestions('transcript text', { storyEntries: [], contactTypesOnFile: [] })

    const [{ tools }] = mockCreate.mock.calls.at(-1)!
    function assertObjectNodesDeclareAdditionalProperties(schema: unknown, path: string): void {
      if (typeof schema !== 'object' || schema === null) return
      const node = schema as Record<string, unknown>
      if (node.type === 'object') {
        expect(node, `${path}: object schema must set additionalProperties: false`).toHaveProperty('additionalProperties', false)
      }
      for (const [key, value] of Object.entries(node)) {
        if (value && typeof value === 'object') assertObjectNodesDeclareAdditionalProperties(value, `${path}.${key}`)
      }
    }
    assertObjectNodesDeclareAdditionalProperties(tools[0].input_schema, 'tools[0].input_schema')
  })
})
