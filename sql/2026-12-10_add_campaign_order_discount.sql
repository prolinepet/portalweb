ALTER TABLE `salesordercampaignuse`
  ADD COLUMN IF NOT EXISTS `orderDiscountCents` INT NOT NULL DEFAULT 0 AFTER `usedCents`;
