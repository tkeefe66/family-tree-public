'use server'
import { revalidatePath } from 'next/cache'
import { requirePlatformAdmin } from '@/lib/auth/current'
import { setTenantStatus } from '@/lib/admin/levers'
import { adminTenantPath } from '@/lib/paths'

export async function toggleTenantStatusAction(
  tenantId: string, currentStatus: 'ACTIVE' | 'SUSPENDED',
): Promise<void> {
  const admin = await requirePlatformAdmin()
  const next = currentStatus === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE'
  await setTenantStatus(admin.id, tenantId, next)
  revalidatePath(adminTenantPath(tenantId))
}
