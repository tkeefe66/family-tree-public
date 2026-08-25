import { PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { r2Client } from '@/lib/backup/r2'

const UPLOAD_TTL_SECONDS = 15 * 60

export async function presignAudioUpload(
  key: string, contentType: string,
): Promise<{ uploadUrl: string; expiresAt: Date }> {
  const bucket = process.env.R2_BUCKET!
  const command = new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType })
  const uploadUrl = await getSignedUrl(r2Client(), command, { expiresIn: UPLOAD_TTL_SECONDS })
  return { uploadUrl, expiresAt: new Date(Date.now() + UPLOAD_TTL_SECONDS * 1000) }
}
