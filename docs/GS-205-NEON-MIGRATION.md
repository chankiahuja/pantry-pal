# GS-205: Render staging PostgreSQL to Neon Free

This runbook applies to PantryPal development/staging only. It does not change live infrastructure, production, the staging URL, or the existing Render database. Do not put credentials, OTPs, connection strings with passwords, database dumps or customer data in GitHub, Git, screenshots or logs.

## Migration-readiness report

Status meanings: **Verified** means inspected or tested locally; **Prepared** means documented but not executed against live infrastructure; **Pending** means live infrastructure or human approval is required.

| Item | Status | Findings |
| --- | --- | --- |
| Current branch and commit | Verified | Repository worktree is on `GS-225` at commit `259a18dd9c56468833c1e17ebdde13dcd4fa6590`; the branch contains merged PR #216 commit `214cee70247a0108e167a00ff7a2a836eeded49e`. The intended staging baseline is still `GS-134`; confirm the service is deployed from the accepted revision before cutover. |
| PR #216 implementation | Verified | `DB_URL` precedence, Hikari datasource creation, SSL-ready JDBC URLs, protected Render secrets and Flyway resources are implemented. |
| Datasource and Flyway | Verified | Production resolves non-blank `DB_URL`, then a non-blank `spring.datasource.url`, then Render split variables. Credentials are validated without logging secret values. Flyway migrations V1-V9 are versioned resources. |
| HikariCP | Verified | Production uses Spring Boot/Hikari defaults. Focused runtime tests explicitly verify a 2-connection pool; the migration introduces no tuning. |
| Render Blueprint | Verified | `DB_URL`, `DB_USER` and `DB_PASSWORD` are protected with `sync: false`; the existing Render database remains the fallback and rollback resource. |
| Backup and restore commands | Prepared | Safe PowerShell and `pg_dump`/`pg_restore` templates are below. They have not been executed against live Render or Neon. |
| Source/target integrity queries | Prepared | Automated exact comparisons cover base-table row counts, table/view/materialized-view inventory, sequence, constraint, index, extension and redacted representative-record outputs. Live execution remains pending. |
| Render cutover | Pending | Requires dashboard access, human approval and explicit Neon credentials. |
| Neon provisioning and live smoke tests | Pending | Live infrastructure, provider quotas and cold-start behavior cannot be verified from repository access. |
| Rollback | Prepared | Render fallback and Neon-write reconciliation are documented below; live rollback readiness is pending. |
| Backend tests | Verified | Focused `DatasourceConfigurationTest`: 17 passed. Full backend suite: 235 passed, 0 failures, 0 errors, 4 environment-gated tests skipped. The PostgreSQL runtime, backup/restore and live database tests were not executed. |

This report is preparation-only. It does not provision Neon, modify Render, connect to live databases, back up or restore live data, deploy staging or change application behavior.

## Application configuration

The production Spring profile uses a non-blank `DB_URL` when it is present:

```text
DB_URL=jdbc:postgresql://<neon-host>/<database>?sslmode=require
DB_USER=<neon-role>
DB_PASSWORD=<neon-password>
SPRING_PROFILES_ACTIVE=production
```

`sslmode=require` is mandatory for this migration. Copy the hostname, database name, role and password from the Neon Console, and convert Neon’s `postgresql://...` URL to `jdbc:postgresql://...`. Preserve any additional provider query parameters that Neon supplies, URL-encoding password characters when they appear in a URL. Use the direct/unpooled endpoint for `pg_dump` and `pg_restore`; test the pooled endpoint separately before selecting it for application runtime.

When `DB_URL` is absent or empty, the application retains the existing Render-compatible fallback:

```text
jdbc:postgresql://${DB_HOST}:${DB_PORT}/${DB_NAME}
```

If both values are present, the resolver order is: non-blank `DB_URL`, then a supplied non-blank `spring.datasource.url`, then the split `DB_HOST`/`DB_PORT`/`DB_NAME` fallback. Unset, empty, or whitespace-only `DB_URL` values are treated as absent. JDBC query parameters such as `sslmode=require` are preserved. Direct `spring.datasource.username` and `spring.datasource.password` values take precedence over the YAML mappings from `DB_USER` and `DB_PASSWORD`; otherwise those mappings preserve the existing Render configuration. Missing credentials fail with property names only and never log secret values.

Flyway remains enabled with the existing versioned migrations. It validates and applies only pending migrations; it does not overwrite existing tables or data. Do not add a baseline or edit an applied migration.

## Before cutover

1. Confirm the staging service is on the accepted `GS-205` revision and record the current Render database name, PostgreSQL major version, region, size, expiry date, and the effective `DB_*` variable names. Confirm that the Render expiry date covers the planned migration and rollback window; if it does not, document the recovery plan before cutover. Re-check current Neon Free quotas, region, SSL behavior and Render outbound connectivity.
2. Create a Neon project on the Free plan in a region near the Render web service. Create/select the target database and role. Keep the direct endpoint and credentials in an approved password manager or protected local environment only.
3. Schedule a short staging write freeze. Stop or pause the staging web service during the final export so writes cannot occur after the backup point.
4. Install PostgreSQL client tools compatible with the source server major version. Use password-free libpq URLs and a protected `PGPASSFILE`; never put a password in a connection string or process argument. Keep the Render and Neon URLs separate and use Neon’s direct/unpooled endpoint for the migration:

```powershell
function Read-SecretText([string] $Prompt) {
    $secureValue = Read-Host -Prompt $Prompt -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureValue)
    try {
        [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    }
}

$env:RENDER_DATABASE_URL = Read-Host 'Password-free Render URL (for example postgresql://render_user@render-host:5432/pantrypal?sslmode=require)'
$env:NEON_DATABASE_URL = Read-Host 'Password-free Neon direct URL (for example postgresql://neon_user@ep-example.us-east-2.aws.neon.tech:5432/pantrypal?sslmode=require)'
$renderPassword = Read-SecretText 'Render database password (from password manager)'
$neonPassword = Read-SecretText 'Neon database password (from password manager)'

$renderUri = [Uri] $env:RENDER_DATABASE_URL
$neonUri = [Uri] $env:NEON_DATABASE_URL
$renderDatabase = $renderUri.AbsolutePath.TrimStart('/')
$neonDatabase = $neonUri.AbsolutePath.TrimStart('/')
$renderUser = [Uri]::UnescapeDataString($renderUri.UserInfo)
$neonUser = [Uri]::UnescapeDataString($neonUri.UserInfo)
$renderPort = if ($renderUri.Port -gt 0) { $renderUri.Port } else { 5432 }
$neonPort = if ($neonUri.Port -gt 0) { $neonUri.Port } else { 5432 }
$renderEndpoint = '{0}:{1}/{2}' -f $renderUri.Host, $renderPort, $renderDatabase
$expectedNeonEndpoint = '{0}:{1}/{2}' -f $neonUri.Host, $neonPort, $neonDatabase
if ($renderEndpoint -eq $expectedNeonEndpoint) { throw 'Render and Neon endpoints must differ' }
if ($neonUri.Host -notlike '*.neon.tech') { throw 'The target must be the intended Neon direct endpoint' }

function ConvertTo-PgpassField([string] $Value) {
    if ($null -eq $Value) { return '' }
    return $Value.Replace('\', '\\').Replace(':', '\:')
}

function Clear-PantryPalMigrationSecrets {
    $cleanupErrors = [System.Collections.Generic.List[string]]::new()
    $passFile = $script:PantryPalPassFile
    foreach ($variableName in @('RENDER_DATABASE_URL', 'NEON_DATABASE_URL', 'PGPASSFILE')) {
        try { Remove-Item "Env:$variableName" -ErrorAction Stop } catch { $cleanupErrors.Add("Could not clear $variableName") }
    }
    if ($passFile) {
        try { Remove-Item -LiteralPath $passFile -Force -ErrorAction Stop } catch { $cleanupErrors.Add('Could not remove the temporary password file') }
    }
    Remove-Variable renderPassword, neonPassword -Scope 1 -ErrorAction SilentlyContinue
    if ($cleanupErrors.Count -gt 0) { throw ('Migration cleanup failed: ' + ($cleanupErrors -join '; ')) }
}

function Initialize-PantryPalMigrationSecrets {
    try {
        $passDirectory = Join-Path $env:LOCALAPPDATA 'PantryPal'
        New-Item -ItemType Directory -Path $passDirectory -Force -ErrorAction Stop | Out-Null
        $script:PantryPalPassFile = Join-Path $passDirectory ('pgpass-' + [Guid]::NewGuid().ToString('N'))
        $passLines = @(
            ('{0}:{1}:{2}:{3}:{4}' -f (ConvertTo-PgpassField $renderUri.Host), $renderPort, (ConvertTo-PgpassField $renderDatabase), (ConvertTo-PgpassField $renderUser), (ConvertTo-PgpassField $renderPassword))
            ('{0}:{1}:{2}:{3}:{4}' -f (ConvertTo-PgpassField $neonUri.Host), $neonPort, (ConvertTo-PgpassField $neonDatabase), (ConvertTo-PgpassField $neonUser), (ConvertTo-PgpassField $neonPassword))
        )
        [System.IO.File]::WriteAllText($script:PantryPalPassFile, ($passLines -join [Environment]::NewLine) + [Environment]::NewLine, [System.Text.UTF8Encoding]::new($false))
        $env:PGPASSFILE = $script:PantryPalPassFile
    } catch {
        throw 'Could not create the protected libpq password file; no migration command was run.'
    } finally {
        Remove-Variable renderPassword, neonPassword -Scope 1 -ErrorAction SilentlyContinue
    }
}

```

The URL values contain no passwords; the password file supplies credentials to libpq for `pg_dump`, `pg_restore` and `psql`. The file is created under the current user’s `LOCALAPPDATA`, uses UTF-8 without a BOM, and escapes both `:` and `\`, preserving Unicode credentials. Do not save URLs, passwords, the password file or dumps in the repository, command history, tickets or logs. Do not use a `PGPASSWORD` process argument or environment variable. The `try/finally` must enclose setup, backup, target validation, restore and post-restore verification; if file creation, a command, or cleanup fails, stop and surface a non-secret error.

## Source inspection and pre-cutover baseline

Run these read-only queries against Render only after obtaining the required live access. Save results outside Git. Do not include credentials or customer data in ticket attachments.

```sql
SELECT version();
SELECT current_database(), pg_database_size(current_database()) AS bytes,
       pg_size_pretty(pg_database_size(current_database())) AS size;

SELECT extname, extversion
FROM pg_extension
ORDER BY extname;

SELECT schemaname, tablename
FROM pg_tables
WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
ORDER BY schemaname, tablename;

SELECT n.nspname AS schema_name,
       c.relname AS object_name,
       CASE c.relkind
         WHEN 'r' THEN 'TABLE'
         WHEN 'v' THEN 'VIEW'
         WHEN 'm' THEN 'MATERIALIZED VIEW'
         WHEN 'p' THEN 'PARTITIONED TABLE'
       END AS object_type
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'v', 'm', 'p')
ORDER BY c.relkind, c.relname;

SELECT table_schema, table_name
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_type = 'BASE TABLE'
ORDER BY table_name;

SELECT version, description, success, installed_on
FROM flyway_schema_history
ORDER BY installed_rank;

SELECT table_name,
       (xpath('/row/c/text()', query_to_xml(
         format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name),
         true, false, '')))[1]::text::bigint AS row_count
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
ORDER BY table_name;

SELECT sequencename, last_value, start_value, increment_by
FROM pg_sequences
WHERE schemaname = 'public'
ORDER BY sequencename;

SELECT conrelid::regclass AS table_name, conname, contype
FROM pg_constraint
WHERE connamespace = 'public'::regnamespace
ORDER BY conrelid::regclass::text, conname;

SELECT schemaname, tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
ORDER BY tablename, indexname;
```

The queries for `flyway_schema_history` must reflect the actual resolved table name; it is `flyway_schema_history` under the repository's default schema. The object inventory distinguishes base and partitioned tables (`r`, `p`), views (`v`) and materialized views (`m`). The sequence inventory must include the `SPRING_SESSION`, session cleanup and PantryPal application sequences if present. Row counts are point-in-time observations; they do not prove logical equivalence.

Before the final dump, freeze writes and collect a baseline containing:

- Source PostgreSQL major and full server version.
- Database size and current storage usage.
- Public schema inventory classified as base/partitioned tables, views and materialized views.
- Extension names and versions.
- Flyway current/latest/success status.
- Table counts and row counts.
- Sequence `last_value`, `start_value`, and `increment_by`; `is_called` is not exposed by `pg_sequences` and requires separate sequence-relation inspection for the live operator baseline.
- Constraint/index inventory.
- A small set of records identified by stable IDs, with sensitive fields redacted from stored evidence.
- Application smoke-test results immediately before cutover.

## Existing-data migration (default path)

Run from a secure directory outside the repository, with staging writes paused. This block only creates the backup and never connects to Neon:

```powershell
$backupStep = {
    pg_dump --dbname="$env:RENDER_DATABASE_URL" --format=custom --no-owner --no-acl --verbose --file='C:\secure\pantrypal-staging.dump'
    if ($LASTEXITCODE -ne 0) { throw 'pg_dump failed; do not restore the archive' }
    if (-not (Test-Path -LiteralPath 'C:\secure\pantrypal-staging.dump' -PathType Leaf)) {
        throw 'Backup archive was not created'
    }
    if ((Get-Item 'C:\secure\pantrypal-staging.dump').Length -le 0) {
        throw 'Backup archive is empty'
    }
    pg_restore --list 'C:\secure\pantrypal-staging.dump' > 'C:\secure\pantrypal-staging.contents.txt'
    if ($LASTEXITCODE -ne 0) { throw 'Backup listing failed' }
    if (-not (Test-Path -LiteralPath 'C:\secure\pantrypal-staging.contents.txt' -PathType Leaf)) {
        throw 'Backup listing file was not created'
    }
    if ((Get-Item 'C:\secure\pantrypal-staging.contents.txt').Length -le 0) {
        throw 'Backup listing file is empty'
    }
    Get-FileHash 'C:\secure\pantrypal-staging.dump' -Algorithm SHA256 |
        Format-List Algorithm,Hash,Path |
        Out-File 'C:\secure\pantrypal-staging.sha256.txt'
}
```

The custom archive includes the database objects in the public schema, including table definitions, indexes, constraints, sequences and Flyway history. `--no-owner --no-acl` intentionally removes source role ACL/ownership details; it also means the operator must create or confirm the Neon role and grants after restore. It does not prove that the target has every required extension; compare `pg_extension` results and provision only explicitly approved extensions before restore. Do not use `--clean`, `--if-exists`, or `--create` unless the exact target and migration procedure are separately reviewed.

Backup integrity requires all of the following:

- `pg_dump` and `pg_restore --list` exit successfully.
- The archive and listing are nonempty and not truncated.
- The SHA-256 recorded outside the dump remains stable for subsequent copies.
- The archive listing is inspected for the expected public tables, indexes, constraints and Flyway history.
- The PostgreSQL client major is checked against the source server major; use `pg_dump` at least as new as the source, and preferably match the source/target major where supported.

The backup step is separate from restore. Define it first, then define the restore and verification step below. Do not invoke either step until both definitions have been entered.

## Restore, target confirmation and verification

The restore step validates the live target URL immediately before `pg_restore`. It checks that the URL is present, still matches the intended Neon direct endpoint captured during setup, differs from Render, and identifies the target. It then lists existing application objects and requires confirmation for that exact destination before restoring. A missing URL, changed/wrong destination, or nonempty target without the exact approval string throws before `pg_restore` is reached. Keep this block separate from the backup block; it cannot fall back to a default URL.

```powershell
$restoreAndVerifyStep = {
    if ([string]::IsNullOrWhiteSpace($env:NEON_DATABASE_URL)) { throw 'Neon target URL is missing; restore was not run' }
    $restoreUri = [Uri] $env:NEON_DATABASE_URL
    $restoreDatabase = $restoreUri.AbsolutePath.TrimStart('/')
    $restorePort = if ($restoreUri.Port -gt 0) { $restoreUri.Port } else { 5432 }
    $restoreEndpoint = '{0}:{1}/{2}' -f $restoreUri.Host, $restorePort, $restoreDatabase
    if ($restoreEndpoint -ne $expectedNeonEndpoint) { throw 'Neon target changed; restore was not run' }
    if ($restoreEndpoint -eq $renderEndpoint) { throw 'Neon target matches Render source; restore was not run' }
    if ($restoreUri.Host -notlike '*.neon.tech') { throw 'Neon target is not the intended Neon endpoint; restore was not run' }

    $targetIdentity = psql "$env:NEON_DATABASE_URL" -X -v ON_ERROR_STOP=1 -At -c "SELECT current_database() || '|' || current_user || '|' || current_schema() || '|' || inet_server_addr()::text;"
    if ($LASTEXITCODE -ne 0) { throw 'Neon target inspection failed' }
    $targetObjects = psql "$env:NEON_DATABASE_URL" -X -v ON_ERROR_STOP=1 -At -c "SELECT schemaname || '.' || tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE 'pg_%' ORDER BY tablename;"
    if ($LASTEXITCODE -ne 0) { throw 'Neon application-object inspection failed' }
    Write-Host "Intended Neon target: $restoreEndpoint ($targetIdentity)"
    if (-not [string]::IsNullOrWhiteSpace(($targetObjects -join ''))) {
        Write-Host 'Existing application objects:'
        $targetObjects | ForEach-Object { Write-Host $_ }
    } else {
        Write-Host 'Existing application objects: none'
    }
    $confirmation = Read-Host "Type NEON-EMPTY-OR-DISPOSABLE to authorize restore into this exact target ($restoreEndpoint)"
    if ($confirmation -cne 'NEON-EMPTY-OR-DISPOSABLE') { throw 'Restore cancelled; target was not confirmed' }

    pg_restore --dbname="$env:NEON_DATABASE_URL" --no-owner --no-acl --exit-on-error --single-transaction --verbose 'C:\secure\pantrypal-staging.dump'
    if ($LASTEXITCODE -ne 0) { throw 'Restore failed' }

    $verificationChecks = [ordered]@{
        flyway = "SELECT version, success FROM flyway_schema_history ORDER BY installed_rank;"
        row_counts = "SELECT table_schema, table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), true, false, '')))[1]::text::bigint AS row_count FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name;"
        object_inventory = "SELECT c.relkind, n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','v','m','p') ORDER BY c.relkind,n.nspname,c.relname;"
        sequences = "SELECT schemaname, sequencename, last_value, start_value, increment_by FROM pg_sequences WHERE schemaname = 'public' ORDER BY sequencename;"
        constraints = "SELECT conrelid::regclass AS table_name, conname, contype FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY conrelid::regclass::text, conname;"
        indexes = "SELECT schemaname, tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename, indexname;"
        extensions = "SELECT extname, extversion FROM pg_extension ORDER BY extname;"
        representative_accounts = "SELECT id, substr(email, 1, 3) || '***' AS redacted_email FROM accounts ORDER BY id LIMIT 5;"
        representative_lists = "SELECT id, account_id, substr(name, 1, 3) || '***' AS redacted_name FROM shopping_lists ORDER BY id LIMIT 5;"
        representative_inventory = "SELECT id, account_id, substr(name, 1, 3) || '***' AS redacted_name, quantity, unit, min_threshold FROM inventory_items ORDER BY id LIMIT 5;"
    }
    foreach ($check in $verificationChecks.GetEnumerator()) {
        $renderOutput = "C:\secure\render-$($check.Key).txt"
        psql "$env:RENDER_DATABASE_URL" -X -A -t -F '|' -v ON_ERROR_STOP=1 -c $check.Value > $renderOutput
        if ($LASTEXITCODE -ne 0) { throw "Render $($check.Key) verification failed" }
        if (-not (Test-Path -LiteralPath $renderOutput -PathType Leaf)) { throw "Render $($check.Key) output was not created" }
        $neonOutput = "C:\secure\neon-$($check.Key).txt"
        psql "$env:NEON_DATABASE_URL" -X -A -t -F '|' -v ON_ERROR_STOP=1 -c $check.Value > $neonOutput
        if ($LASTEXITCODE -ne 0) { throw "Neon $($check.Key) verification failed" }
        if (-not (Test-Path -LiteralPath $neonOutput -PathType Leaf)) { throw "Neon $($check.Key) output was not created" }

        $renderContent = (Get-Content -LiteralPath $renderOutput -Raw).Trim()
        $neonContent = (Get-Content -LiteralPath $neonOutput -Raw).Trim()
        if ($renderContent -cne $neonContent) {
            throw "Restore mismatch: $($check.Key) differs between Render and Neon"
        }
    }
    Write-Host 'Automated restore comparisons passed: Flyway history, base-table row counts, public object inventory, sequences, constraints, indexes, extensions and representative redacted records.'
}
```

The procedure above is an automated comparison, not a promise that every application invariant has been tested. It stops on the first Render/Neon mismatch. Acceptance requires:

- Every `row_counts`, `object_inventory`, `sequences`, `constraints`, `indexes`, `extensions`, `representative_*`, and `flyway` comparison to pass with equal machine-readable output.
- `pg_dump` and `pg_restore --list` to both exit successfully.
- The archive and listing files to exist and be non-empty.
- No mismatch to be reconciled or explicitly approved as intentional.

The automated representative checks are samples only. Before cutover, the operator should add stable-ID checks for the staging records that exercise the key workflows. Record the exact IDs and redacted values outside Git, compare those results on both databases, and require matching IDs and business fields. Sequences should not be compared only for `last_value`: verify that the next generated IDs do not conflict with existing rows and that representative sequences are beyond restored maxima. Counted rows and representative records do not prove application behavior; run the smoke tests in [Verification after deployment](#verification-after-deployment) after cutover.

After both step definitions have been entered, run this wrapper from the same fresh PowerShell session. It keeps the password file and both URLs available through backup, archive review, target validation, restore and post-restore verification, then clears them. A blank or incorrect archive-review response stops before the restore step and still runs cleanup. Do not invoke `$restoreAndVerifyStep` outside this wrapper.

```powershell
try {
    Initialize-PantryPalMigrationSecrets
    & $backupStep
    Write-Host 'Archive listing created at C:\secure\pantrypal-staging.contents.txt'
    if (-not (Test-Path -LiteralPath 'C:\secure\pantrypal-staging.contents.txt' -PathType Leaf)) {
        throw 'Restore cancelled; archive listing file is missing'
    }
    if ((Get-Item 'C:\secure\pantrypal-staging.contents.txt').Length -le 0) {
        throw 'Restore cancelled; archive listing file is empty'
    }
    $archiveReview = Read-Host 'Type ARCHIVE-REVIEWED after inspecting the archive listing to continue'
    if ($archiveReview -cne 'ARCHIVE-REVIEWED') { throw 'Restore cancelled; archive listing was not reviewed' }
    & $restoreAndVerifyStep
} finally {
    Clear-PantryPalMigrationSecrets
}
```

The existing isolated backup/restore drill in [GS-136](GS-136-BACKUP-RESTORE.md) is the reusable local verification tool, but it is not a substitute for validating this operator backup.

## Fresh Neon database (approval required)

Do not use this path without explicit owner approval recorded in the issue. It discards the current staging data rather than migrating it. Create an empty Neon database, configure the same `DB_URL`, `DB_USER` and `DB_PASSWORD`, and let Flyway create the schema on the first application start. Verify that all expected migrations are applied, then run the staging smoke tests. Retain the Render database until the owner accepts the fresh staging reset.

## Configure Render staging

In the Render dashboard, open the existing `pantrypal-staging` web service and Environment settings. Add or edit these protected values:

- `SPRING_PROFILES_ACTIVE=production`
- `DB_URL=jdbc:postgresql://<neon-host>/<database>?sslmode=require`
- `DB_USER=<neon-role>`
- `DB_PASSWORD=<neon-password>`
- Keep the existing `AUTH_OTP_SECRET`, `AUTH_COOKIE_SECURE=true`, and approved mail/support variables unchanged.

The checked-in [Render Blueprint](../render.yaml) marks `DB_URL`, `DB_USER` and `DB_PASSWORD` as `sync: false`. Render prompts for these values during initial Blueprint provisioning; when an existing Blueprint is updated, protected values are not replaced by sync, so missing values must be entered manually in the service Environment page. Render fallback therefore requires valid Render credentials to already be present or to be entered manually; the Blueprint no longer obtains username/password automatically. Before the first Blueprint sync with this change, or before replacing any protected credential, verify the effective Render settings and save the original credentials and connection settings securely. `DB_HOST`, `DB_PORT` and `DB_NAME` remain sourced from the existing Render database as a fallback. The `pantrypal-staging-db` resource remains in the Blueprint intentionally for rollback and legacy fallback; it is not used while a non-blank Neon `DB_URL` is configured. Do not remove or decommission the Render database during validation.

Save the protected values, trigger a redeploy/restart, and keep the existing staging URL. Inspect logs for authentication, DNS, TLS, Flyway, timeout and connection-pool errors.

## Verification after deployment

Run health/readiness and test, without logging secrets:

1. Confirm startup completes and Flyway reports a valid current schema with no unexpected pending or failed migrations.
2. Test login/OTP where available, inventory create/update/delete, shopping-list creation/editing/purchase completion, wishlist operations, and database writes after a restart.
3. Leave the service idle long enough for Neon compute suspension, then repeat a read and write to verify wake-up behavior.
4. Compare key table counts, representative records and identity sequences against the pre-cutover baseline.
5. Confirm the existing staging URL and API response behavior are unchanged.

Retain the Render database and verified backup for an agreed observation window. Decommissioning the old database requires separate approval and is outside this change.

## Rollback

If verification fails, do not reopen staging until the rollback decision is complete:

1. Freeze staging writes.
2. Reconcile writes made only in Neon, or obtain explicit owner approval to discard them. They do not automatically exist in Render.
3. Confirm that the Render database is reachable and that its expiry date covers the rollback and observation window. If it does not, document the recovery plan before cutover; do not assume the free database will remain available.
4. In Render, remove or clear `DB_URL` and any direct `spring.datasource.url`, `spring.datasource.username` or `spring.datasource.password` override pointing to Neon.
5. Restore the saved Render `DB_USER`, `DB_PASSWORD`, `DB_HOST`, `DB_PORT` and `DB_NAME` values. Leave `SPRING_PROFILES_ACTIVE=production`, `AUTH_OTP_SECRET`, `AUTH_COOKIE_SECURE` and approved mail/support variables unchanged unless the saved pre-cutover configuration says otherwise.
6. Restart/redeploy and smoke-test against Render: login/OTP, representative reads, an approved write, Flyway status and the existing staging URL.
7. Reopen staging writes only after the smoke test passes and the owner accepts the reconciled/discarded Neon-write decision.

Keep both databases and the verified backup until the owner accepts the result. Render Free database expiry is a provider constraint; check the current expiry and recovery options before cutover.

## Safety limits

Neon Free compute suspension, quotas, region availability and Render outbound networking must be checked against current provider terms. Free-tier behavior is not a production availability guarantee. This migration changes staging infrastructure only and introduces no HikariCP tuning or new dependencies.
