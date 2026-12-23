CREATE TABLE account_reminder_preferences (
    account_id BIGINT PRIMARY KEY,
    preference_version INTEGER NOT NULL DEFAULT 1,
    email_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    low_stock_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    expiry_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    cadence VARCHAR(20) NOT NULL DEFAULT 'EVERY_3_DAYS',
    delivery_time VARCHAR(5) NOT NULL DEFAULT '09:00',
    timezone VARCHAR(100) NOT NULL DEFAULT 'UTC',
    expiry_lead_time_days INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_account_reminder_preferences_account
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    CONSTRAINT ck_account_reminder_preferences_version
        CHECK (preference_version = 1),
    CONSTRAINT ck_account_reminder_preferences_cadence
        CHECK (cadence IN ('EVERY_3_DAYS', 'WEEKLY')),
    CONSTRAINT ck_account_reminder_preferences_delivery_time
        CHECK (
            CHAR_LENGTH(delivery_time) = 5
            AND SUBSTR(delivery_time, 3, 1) = ':'
            AND SUBSTR(delivery_time, 1, 1) IN ('0','1','2','3','4','5','6','7','8','9')
            AND SUBSTR(delivery_time, 2, 1) IN ('0','1','2','3','4','5','6','7','8','9')
            AND SUBSTR(delivery_time, 4, 1) IN ('0','1','2','3','4','5','6','7','8','9')
            AND SUBSTR(delivery_time, 5, 1) IN ('0','1','2','3','4','5','6','7','8','9')
            AND CAST(SUBSTR(delivery_time, 1, 2) AS INTEGER) BETWEEN 0 AND 23
            AND CAST(SUBSTR(delivery_time, 4, 2) AS INTEGER) BETWEEN 0 AND 59
        ),
    CONSTRAINT ck_account_reminder_preferences_expiry_lead
        CHECK (expiry_lead_time_days IN (1, 3, 7, 14, 30)),
    CONSTRAINT ck_account_reminder_preferences_email_categories
        CHECK (NOT email_enabled OR low_stock_enabled OR expiry_enabled)
);

INSERT INTO account_reminder_preferences (
    account_id,
    preference_version,
    email_enabled,
    low_stock_enabled,
    expiry_enabled,
    cadence,
    delivery_time,
    timezone,
    expiry_lead_time_days
)
SELECT id, 1, FALSE, TRUE, TRUE, 'EVERY_3_DAYS', '09:00', 'UTC', 1
FROM accounts;
