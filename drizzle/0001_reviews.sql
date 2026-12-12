CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, owner TEXT NOT NULL, created TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS reviews_by_owner ON reviews(owner, created DESC);
