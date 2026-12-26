import { describe, it, expect } from 'vitest'
import { buildSystemPrompt, buildUserMessage } from '../prompt'
import { EMAIL_CATEGORIES, EMAIL_CATEGORY_DEFINITIONS } from '../types'

/** The lines the model reads as its category menu: everything between the heading and RULES. */
function categoryMenu(prompt: string): string[] {
  return prompt
    .slice(prompt.indexOf('CATEGORIES'), prompt.indexOf('RULES:'))
    .split('\n')
    .slice(1)
    .filter((line) => line.trim() !== '')
}

describe('buildSystemPrompt category definitions', () => {
  it('gives the model every category with its one-line definition, so it labels from meanings and not just names', () => {
    const prompt = buildSystemPrompt()

    for (const category of EMAIL_CATEGORIES) {
      expect(prompt).toContain(`- ${category}: ${EMAIL_CATEGORY_DEFINITIONS[category]}`)
    }
  })

  it('offers exactly the categories the schema allows, one per line and in the same order', () => {
    const names = categoryMenu(buildSystemPrompt()).map((line) => line.split(':')[0])

    expect(names).toEqual(EMAIL_CATEGORIES.map((category) => `- ${category}`))
  })

  it('shows the same category menu whether or not a code is being requested, so labels do not depend on that question', () => {
    expect(categoryMenu(buildSystemPrompt({ extractOtp: true }))).toEqual(categoryMenu(buildSystemPrompt()))
  })
})

describe('channel-aware prompt (#146)', () => {
  it('is identical for no channel and for the email channel', () => {
    expect(buildSystemPrompt({ channel: 'email' })).toBe(buildSystemPrompt({}))
    expect(buildSystemPrompt({ channel: 'email', extractOtp: true })).toBe(buildSystemPrompt({ extractOtp: true }))
  })

  it('opens an SMS prompt as a text message analysis assistant', () => {
    expect(buildSystemPrompt({ channel: 'sms' })).toMatch(/^You are a text message analysis assistant\./)
  })

  it('keeps the same category menu for SMS', () => {
    expect(categoryMenu(buildSystemPrompt({ channel: 'sms' }))).toEqual(categoryMenu(buildSystemPrompt()))
  })

  it('says message, not email, anywhere in the SMS prompt, including the OTP rule', () => {
    const prompt = buildSystemPrompt({ channel: 'sms', extractOtp: true })
    expect(prompt).toMatch(/copied exactly as printed in the text message/)
    // "Verify Email" in the CTA example is a button label, not the channel.
    expect(prompt.replace('"Verify Email"', '')).not.toMatch(/\bemail\b/i)
  })
})

describe('buildUserMessage', () => {
  it('keeps the email form with a Subject line', () => {
    expect(buildUserMessage('Hi', 'hello', [])).toBe('Subject: Hi\n\nBody:\nhello')
    expect(buildUserMessage('Hi', 'hello', [], 'email')).toBe('Subject: Hi\n\nBody:\nhello')
  })

  it('has no Subject line for SMS and starts with Message:', () => {
    const msg = buildUserMessage('', 'hello', [{ url: 'https://a.example/x' }], 'sms')
    expect(msg).not.toMatch(/Subject:/)
    expect(msg.startsWith('Message:\nhello')).toBe(true)
    expect(msg).toContain('0: https://a.example/x')
  })
})

describe('buildSystemPrompt', () => {
  it('says nothing about one-time codes by default, so a regex hit is never second-guessed', () => {
    const prompt = buildSystemPrompt()

    expect(prompt).not.toMatch(/\botp\b/i)
    expect(prompt).not.toMatch(/one-time/i)
  })

  it('leaves the default prompt identical when extractOtp is explicitly false', () => {
    expect(buildSystemPrompt({ extractOtp: false })).toBe(buildSystemPrompt())
  })

  describe('with extractOtp', () => {
    const prompt = buildSystemPrompt({ extractOtp: true })

    it('asks for an otp field and shows it in the JSON shape the model must match', () => {
      expect(prompt).toMatch(/- otp:/)
      expect(prompt).toContain('"otp":')
    })

    it('asks for the phrase that justifies the code, capped so it cannot be the whole email', () => {
      expect(prompt).toMatch(/- otpEvidence:/)
      expect(prompt).toContain('"otpEvidence":')
      expect(prompt).toMatch(/200 characters/)
      expect(prompt).toMatch(/character for character/i)
    })

    it('tells the model to copy the code exactly as printed and never to invent one', () => {
      expect(prompt).toMatch(/exactly as (it is )?printed/i)
      expect(prompt).toMatch(/never (invent|guess)|do not (invent|guess)/i)
    })

    it('tells the model to answer null when there is no such code', () => {
      expect(prompt).toMatch(/otp[^\n]*null/i)
    })

    it('excludes the look-alike tokens the regex extractor also rejects', () => {
      for (const term of ['promo', 'coupon', 'zip', 'tracking', 'order']) {
        expect(prompt.toLowerCase()).toContain(term)
      }
    })

    it('still asks for categories, ctaJudgments and timestamps', () => {
      expect(prompt).toContain('categories')
      expect(prompt).toContain('ctaJudgments')
      expect(prompt).toContain('timestamps')
    })
  })
})
