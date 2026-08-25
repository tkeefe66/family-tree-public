import { S3Client, PutObjectCommand, GetObjectCommand, ListObjectsV2Command, DeleteObjectCommand } from '@aws-sdk/client-s3'

export function r2Client(): S3Client {
  const account = process.env.R2_ACCOUNT_ID
  if (!account) throw new Error('R2_ACCOUNT_ID is not set')
  return new S3Client({
    region: 'auto',
    endpoint: `https://${account}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
    },
  })
}

const bucket = () => {
  const b = process.env.R2_BUCKET
  if (!b) throw new Error('R2_BUCKET is not set')
  return b
}

export async function uploadToR2(key: string, body: Buffer | string): Promise<void> {
  await r2Client().send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: body }))
}

export async function getFromR2(key: string): Promise<Buffer> {
  const res = await r2Client().send(new GetObjectCommand({ Bucket: bucket(), Key: key }))
  if (!res.Body) throw new Error(`R2 object ${key} has no body`)
  const bytes = await res.Body.transformToByteArray()
  return Buffer.from(bytes)
}

// ⚠️ Single request, no continuation token: this returns at most 1000 keys and
// gives no indication when it truncated. Safe for every current caller — the
// nightly prefix is pruned to ~30 objects and the drill's media check looks up
// one exact key at a time — but if you point this at a prefix that can grow
// past 1000, paginate on IsTruncated/NextContinuationToken first. A silently
// truncated list would make the prune loop stop pruning without any error.
export async function listR2(prefix: string): Promise<{ key: string; lastModified: Date }[]> {
  const res = await r2Client().send(new ListObjectsV2Command({ Bucket: bucket(), Prefix: prefix }))
  return (res.Contents ?? []).map((o) => ({ key: o.Key!, lastModified: o.LastModified! }))
}

export async function deleteR2(key: string): Promise<void> {
  await r2Client().send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }))
}
