ALTER TABLE tenants
ADD COLUMN IF NOT EXISTS api_key_hash VARCHAR(64) UNIQUE;

CREATE INDEX IF NOT EXISTS idx_tenants_api_key_hash ON tenants(api_key_hash);