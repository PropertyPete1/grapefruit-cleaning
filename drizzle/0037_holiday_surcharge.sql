ALTER TABLE `booking_reschedule_requests` ADD `counterPricing` text;--> statement-breakpoint
ALTER TABLE `bookings` ADD `surchargePercent` int;--> statement-breakpoint
ALTER TABLE `bookings` ADD `surchargeAmountCents` int;--> statement-breakpoint
ALTER TABLE `bookings` ADD `surchargeName` varchar(120);--> statement-breakpoint
ALTER TABLE `bookings` ADD `surchargeLabelEn` varchar(120);--> statement-breakpoint
ALTER TABLE `bookings` ADD `surchargeLabelEs` varchar(120);--> statement-breakpoint
ALTER TABLE `bookings` ADD `surchargeMode` enum('auto','waived');--> statement-breakpoint
INSERT IGNORE INTO `site_settings` (`settingKey`, `settingValue`) VALUES ('surge_pricing', '[{"id":"holiday-2026","name":"Holiday rate","percent":20,"labelEn":"Holiday rate","labelEs":"Tarifa de temporada navideña","enabled":true,"spans":[{"start":"2026-12-24","end":"2027-01-05"}]},{"id":"christmas-new-year-2026","name":"Christmas & New Year''s","percent":50,"labelEn":"Christmas & New Year''s rate","labelEs":"Tarifa de Navidad y Año Nuevo","enabled":true,"spans":[{"start":"2026-12-24","end":"2026-12-25"},{"start":"2026-12-31","end":"2027-01-01"}]}]');