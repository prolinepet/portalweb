import { prisma } from './prisma';
import type { Prisma } from '@prisma/client';

export async function shouldRestrictToLinkedClients(userId: number, db: Prisma.TransactionClient = prisma): Promise<boolean> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { salesRepAdmin: true, isSalesAdmin: true } });
  if (user?.isSalesAdmin) return false;
  if (user?.salesRepAdmin) return true;
  const hasLinks = Boolean(await db.userClientRep.findFirst({ where: { userId }, select: { id: true } }));
  return hasLinks;
}

export async function canAccessOrder(
  userId: number,
  order: { clientId?: number | null; customerDoc?: string | null },
  db: Prisma.TransactionClient = prisma,
): Promise<boolean> {
  const clientId = order?.clientId != null ? Number(order.clientId) : null;
  if (clientId && Number.isFinite(clientId) && clientId > 0) {
    const byId = await db.userClientRep.findFirst({
      where: { userId, clientId: Math.trunc(clientId) },
      select: { id: true }
    });
    if (byId) return true;
  }

  const doc = String(order?.customerDoc || '').replace(/\D+/g, '');
  if (!doc) return false;
  const link = await db.userClientRep.findFirst({
    where: { userId, client: { is: { doc } } },
    select: { id: true }
  });
  return Boolean(link);
}
