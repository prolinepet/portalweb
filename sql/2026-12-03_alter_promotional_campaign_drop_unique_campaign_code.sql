ALTER TABLE `promotionalcampaign`
  DROP INDEX `promotionalcampaign_campaignCode_key`,
  ADD INDEX `promotionalcampaign_campaignCode_idx` (`campaignCode`);
