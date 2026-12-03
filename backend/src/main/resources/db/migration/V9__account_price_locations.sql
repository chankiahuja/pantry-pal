CREATE TABLE account_price_locations (
    account_id BIGINT PRIMARY KEY,
    country_code VARCHAR(2) NOT NULL,
    postal_code VARCHAR(32) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_account_price_locations_account
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);
