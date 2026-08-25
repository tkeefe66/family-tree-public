import { describe, it, expect, beforeAll } from 'vitest'
import { presignAudioUpload } from '@/lib/ingest/presign'

describe('presignAudioUpload', () => {
  beforeAll(() => {
    // Set dummy R2 credentials for testing if not already configured
    // (real credentials are set in .env.test on deployed environments)
    if (!process.env.R2_ACCOUNT_ID) {
      process.env.R2_ACCOUNT_ID = 'test-account'
    }
    if (!process.env.R2_ACCESS_KEY_ID) {
      process.env.R2_ACCESS_KEY_ID = 'test-access-key'
    }
    if (!process.env.R2_SECRET_ACCESS_KEY) {
      process.env.R2_SECRET_ACCESS_KEY = 'test-secret-key'
    }
    if (!process.env.R2_BUCKET) {
      process.env.R2_BUCKET = 'test-bucket'
    }
  })

  it('returns a URL pointed at the configured R2 bucket and an expiry in the future', async () => {
    const { uploadUrl, expiresAt } = await presignAudioUpload('ingest/test-key.webm', 'audio/webm')
    expect(uploadUrl).toContain('ingest/test-key.webm')
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now())
  })
})
