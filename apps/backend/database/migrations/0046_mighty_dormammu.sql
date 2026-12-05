ALTER TABLE "audio_uploads" ADD COLUMN "photo_url" text;--> statement-breakpoint
ALTER TABLE "audio_uploads" ADD COLUMN "photo_storage_key" text;--> statement-breakpoint
ALTER TABLE "pending_submissions" ADD COLUMN "photo_buffer" "bytea";--> statement-breakpoint
ALTER TABLE "pending_submissions" ADD COLUMN "photo_mime_type" text;--> statement-breakpoint
ALTER TABLE "pending_submissions" ADD COLUMN "photo_filename" text;--> statement-breakpoint
ALTER TABLE "pending_submissions" ADD COLUMN "resolved_photo_url" text;--> statement-breakpoint
ALTER TABLE "pending_submissions" ADD COLUMN "resolved_photo_storage_key" text;