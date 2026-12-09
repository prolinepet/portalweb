CREATE TABLE IF NOT EXISTS `salesordercampaignuse` (
  `orderId` INT NOT NULL,
  `requestId` CHAR(32) NOT NULL,
  `bonusOrderId` INT NULL,
  `bonusPriceTableId` INT NULL,
  `salePriceTableId` INT NOT NULL,
  `campaignCode` VARCHAR(30) NOT NULL,
  `campaignDescription` VARCHAR(120) NOT NULL,
  `availableCents` INT NOT NULL,
  `usedCents` INT NOT NULL,
  PRIMARY KEY (`orderId`),
  UNIQUE INDEX `salesordercampaignuse_requestId_key` (`requestId`),
  UNIQUE INDEX `salesordercampaignuse_bonusOrderId_key` (`bonusOrderId`),
  CONSTRAINT `salesordercampaignuse_orderId_fkey`
    FOREIGN KEY (`orderId`) REFERENCES `salesorder` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `salesordercampaignuse_bonusOrderId_fkey`
    FOREIGN KEY (`bonusOrderId`) REFERENCES `salesorder` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
