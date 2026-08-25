'use server'
import { requirePlatformAdmin } from '@/lib/auth/current'
import { forceSignOut } from '@/lib/admin/levers'

export async function forceSignOutAction(userId: string): Promise<void> {
  const admin = await requirePlatformAdmin()
  await forceSignOut(admin.id, userId)
}
