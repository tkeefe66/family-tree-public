import 'dotenv/config'
import { sweepStuckRecordings } from '@/lib/ingest/sweep'

async function main() {
  const swept = await sweepStuckRecordings(15)
  if (swept.length === 0) {
    console.log('ingest-sweep: nothing stuck.')
    return
  }
  console.log(`ingest-sweep: marked ${swept.length} recording(s) FAILED (timed out):`)
  for (const s of swept) console.log(`  tenant=${s.tenantId} recording=${s.recordingId}`)
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('ingest-sweep failed:', err)
  process.exit(1)
})
