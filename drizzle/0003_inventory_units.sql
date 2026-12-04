CREATE SEQUENCE IF NOT EXISTS "unit_no_seq" START 1;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "wix_products" (
	"inventory_item_id" text PRIMARY KEY NOT NULL,
	"product_id" text NOT NULL,
	"variant_id" text,
	"name" text,
	"sku" text,
	"track_quantity" boolean DEFAULT false NOT NULL,
	"quantity" integer,
	"in_stock" boolean,
	"availability" text,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"last_seen_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "units" (
	"id" text PRIMARY KEY NOT NULL,
	"unit_no" integer NOT NULL DEFAULT nextval('unit_no_seq'),
	"base_sku" text,
	"title" text,
	"ebay_listing_id" text REFERENCES "public"."channel_listings"("id") ON DELETE set null,
	"wix_item_id" text REFERENCES "public"."wix_products"("inventory_item_id") ON DELETE set null,
	"status" text DEFAULT 'AVAILABLE' NOT NULL,
	"sold_at" timestamp with time zone,
	"sold_via" "channel",
	"sold_ref" text,
	"close_done" boolean DEFAULT true NOT NULL,
	"paired_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "units_unit_no_unique" UNIQUE("unit_no"),
	CONSTRAINT "units_ebay_listing_id_unique" UNIQUE("ebay_listing_id"),
	CONSTRAINT "units_wix_item_id_unique" UNIQUE("wix_item_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inventory_log" (
	"id" text PRIMARY KEY NOT NULL,
	"unit_id" text,
	"unit_no" integer,
	"channel" "channel",
	"action" text NOT NULL,
	"external_id" text,
	"title" text,
	"ok" boolean DEFAULT true NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN IF NOT EXISTS "external_item_id" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inventory_log_created" ON "inventory_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inventory_log_unit" ON "inventory_log" USING btree ("unit_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "units_base_sku" ON "units" USING btree ("base_sku");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "units_status" ON "units" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wix_products_product" ON "wix_products" USING btree ("product_id");
