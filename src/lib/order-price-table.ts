import { prisma } from './prisma';

export async function getPrimaryOrderPriceTable(clientId: number, orderTypeId: number) {
  const link = await prisma.orderTypePriceTable.findFirst({
    where: {
      orderTypeId,
      priceTable: { situacao: 1, clients: { some: { clientId } } },
    },
    orderBy: [{ priceTable: { descricao: 'asc' } }, { priceTableId: 'asc' }],
    select: { priceTableId: true },
  });
  return link?.priceTableId ?? null;
}
