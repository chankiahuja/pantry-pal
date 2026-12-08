# GS-205: Render staging PostgreSQL to Neon Free

This runbook applies to PantryPal development/staging only. It does not change live infrastructure, production, the staging URL, or the existing Render database. Do not put credentials, OTPs, connection strings with passwords, database dumps or customer data in GitHub, Git, screenshots or logs.

## Migration-readiness report

Status meanings: **Verified** means inspected or tested locally; **Prepared** means documented but not executed against live infrastructure; **Pending** means live infrastructure or human approval is required.

| Item | Status | Findings |
| --- | --- | --- |
| Current branch and commit | Verified | Work is on `GS-225`, based on active staging baseline `GS-134`, and includes merged PR #216 commit `214cee70247a0108e167a00ff7a2a836eeded49e`. Confirm the staging service is deployed from the accepted revision before cutover. |
| PR #216 implementation | Verified | `DB_URL` precedence, Hikari datasource creation, SSL-ready JDBC URLs, protected Render secrets and Flyway resources are implemented. |
| Datasource and Flyway | Verified | Production resolves non-blank `DB_URL`, then a non-blank `spring.datasource.url`, then Render split variables. Credentials are validated without logging secret values. Flyway migrations V1-V9 are versioned resources. |
| HikariCP | Verified | Production uses Spring Boot/Hikari defaults. Focused runtime tests explicitly verify a 2-connection pool; the migration introduces no tuning. |
| Render Blueprint | Verified | `DB_URL`, `DB_USER` and `DB_PASSWORD` are protected with `sync: false`; the existing Render database remains the fallback and rollback resource. |
| Backup and restore commands | Prepared | Safe PowerShell and `pg_dump`/`pg_restore` templates are below. They have not been executed against live Render or Neon. |
| Source/target integrity queries | Prepared | One `psql` invocation per database emits comparable machine-readable results for base-table row counts, table/view/materialized-view inventory and definitions, ordered column metadata, full sequence state, constraint definitions, indexes, extensions, Flyway history and representative records. Live execution remains pending. |
| Render cutover | Pending | Requires dashboard access, human approval and explicit Neon credentials. |
| Neon provisioning and live smoke tests | Pending | Live infrastructure, provider quotas and cold-start behavior cannot be verified from repository access. |
| Rollback | Prepared | Render fallback and Neon-write reconciliation are documented below; live rollback readiness is pending. |
| Backend tests | Verified | Focused `DatasourceConfigurationTest`: 17 passed. Full backend suite: 235 passed, 0 failures, 0 errors, 4 environment-gated tests skipped. The PostgreSQL runtime, backup/restore and live database tests were not executed. |
| PowerShell syntax | Verified | Windows PowerShell parser accepted all four PowerShell blocks in this runbook with zero parse errors. This is syntax validation only; no database utilities or live commands were run. |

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
    $pointer = [IntPtr]::Zero
    try {
        $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureValue)
        [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    } finally {
        if ($pointer -ne [IntPtr]::Zero) {
            [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
        }
        if ($null -ne $secureValue) {
            $secureValue.Dispose()
        }
    }
}

function ConvertTo-PgpassField([string] $Value) {
    if ($null -eq $Value) { return '' }
    return $Value.Replace('\', '\\').Replace(':', '\:')
}

function Clear-PantryPalMigrationSecrets {
    $cleanupErrors = [System.Collections.Generic.List[string]]::new()
    $passFile = $null
    $passFileVariable = Get-Variable -Name PantryPalPassFile -Scope Script -ErrorAction SilentlyContinue
    if ($null -ne $passFileVariable) { $passFile = $passFileVariable.Value }
    foreach ($variableName in @('RENDER_DATABASE_URL', 'NEON_DATABASE_URL', 'PGPASSFILE')) {
        if (Test-Path "Env:$variableName") {
            try { Remove-Item "Env:$variableName" -ErrorAction Stop } catch { $cleanupErrors.Add("Could not clear $variableName") }
        }
    }
    if (-not [string]::IsNullOrWhiteSpace([string] $passFile) -and
        (Test-Path -LiteralPath $passFile -PathType Leaf)) {
        try { Remove-Item -LiteralPath $passFile -Force -ErrorAction Stop } catch { $cleanupErrors.Add('Could not remove the temporary password file') }
    }
    foreach ($variableName in @(
        'renderPassword', 'neonPassword', 'renderUrl', 'neonUrl',
        'renderUri', 'neonUri', 'renderUser', 'neonUser',
        'renderDatabase', 'neonDatabase', 'renderPort', 'neonPort',
        'renderEndpoint', 'expectedNeonEndpoint', 'candidate',
        'candidateUri', 'candidateUser', 'candidates'
    )) {
        Remove-Variable -Name $variableName -Scope 1 -ErrorAction SilentlyContinue
    }
    Remove-Variable -Name PantryPalPassFile -Scope Script -ErrorAction SilentlyContinue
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
        $passLines = $null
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

SELECT version, description, success, installed_on
FROM flyway_schema_history
ORDER BY installed_rank;

SELECT table_schema,
       table_name,
       (xpath('/table/row/c/text()', query_to_xml(
         format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name),
         true, false, '')))[1]::text::bigint AS row_count
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
ORDER BY table_schema, table_name;

SELECT s.schemaname,
       s.sequencename,
       s.data_type,
       s.start_value,
       s.min_value,
       s.max_value,
       s.increment_by,
       s.cycle,
       s.cache_size,
       s.last_value AS catalog_last_value,
       (xpath('/table/row/last_value/text()', state.sequence_xml))[1]::text::bigint AS state_last_value,
       (xpath('/table/row/is_called/text()', state.sequence_xml))[1]::text::boolean AS is_called,
       CASE
         WHEN (xpath('/table/row/is_called/text()', state.sequence_xml))[1]::text::boolean
           THEN (xpath('/table/row/last_value/text()', state.sequence_xml))[1]::text::bigint + s.increment_by
         ELSE s.start_value
       END AS projected_next_value,
       CASE WHEN owner_table.oid IS NOT NULL
            THEN format('%I.%I', owner_schema.nspname, owner_table.relname)
       END AS owned_table,
       owner_column.attname AS owned_column,
       (xpath('/table/row/min_id/text()', owner_max.max_xml))[1]::text::bigint AS min_owned_value,
       (xpath('/table/row/max_id/text()', owner_max.max_xml))[1]::text::bigint AS max_owned_value
FROM pg_sequences s
CROSS JOIN LATERAL (
    SELECT query_to_xml(
        format('SELECT last_value, is_called FROM %I.%I', s.schemaname, s.sequencename),
        true, false, '') AS sequence_xml
) state
LEFT JOIN pg_class sequence_class
  ON sequence_class.oid = to_regclass(format('%I.%I', s.schemaname, s.sequencename))
 AND sequence_class.relkind = 'S'
LEFT JOIN pg_namespace sequence_schema
  ON sequence_schema.oid = sequence_class.relnamespace
 AND sequence_schema.nspname = s.schemaname
LEFT JOIN pg_depend dependency
  ON dependency.objid = sequence_class.oid
 AND dependency.classid = 'pg_class'::regclass
 AND dependency.refclassid = 'pg_class'::regclass
 AND dependency.deptype IN ('a', 'i')
LEFT JOIN pg_class owner_table
  ON owner_table.oid = dependency.refobjid
LEFT JOIN pg_namespace owner_schema
  ON owner_schema.oid = owner_table.relnamespace
LEFT JOIN pg_attribute owner_column
  ON owner_column.attrelid = owner_table.oid
 AND owner_column.attnum = dependency.refobjsubid
LEFT JOIN LATERAL (
    SELECT query_to_xml(
        format('SELECT min(%I)::text AS min_id, max(%I)::text AS max_id FROM %I.%I',
               owner_column.attname,
               owner_column.attname, owner_schema.nspname, owner_table.relname),
        true, false, '') AS max_xml
    WHERE owner_column.attname IS NOT NULL
) owner_max ON true
WHERE s.schemaname = 'public'
ORDER BY s.schemaname, s.sequencename;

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
- Sequence metadata, relation `last_value`/`is_called`, projected next values, and owned-column minimum/maximum values.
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
    if (-not (Test-Path -LiteralPath 'C:\secure\pantrypal-staging.sha256.txt' -PathType Leaf) -or
        (Get-Item -LiteralPath 'C:\secure\pantrypal-staging.sha256.txt').Length -le 0) {
        throw 'Backup checksum file is missing or empty'
    }
}
```

The custom archive includes the database objects in the public schema, including table definitions, indexes, constraints, sequences and Flyway history. `--no-owner --no-acl` intentionally removes source role ACL/ownership details; it also means the operator must create or confirm the Neon role and grants after restore. It does not prove that the target has every required extension; compare `pg_extension` results and provision only explicitly approved extensions before restore. Do not use `--clean`, `--if-exists`, or `--create` unless the exact target and migration procedure are separately reviewed.

Backup integrity requires all of the following:

- `pg_dump` and `pg_restore --list` exit successfully.
- The archive and listing are nonempty and not truncated.
- The SHA-256 recorded outside the dump remains stable for subsequent copies.
- The archive listing is inspected for the expected public tables, indexes, constraints and Flyway history.
- The PostgreSQL client major is checked against the source server major; use `pg_dump` at least as new as the source, and preferably match the source/target major where supported.

The backup step is separate from restore. Defining `$backupStep` does not execute it. Define it first, then define the restore and verification step below; the wrapper invokes the backup step exactly once. Do not invoke it separately.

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

    $targetQuery = "SELECT 'TARGET'::text, current_database()::text, current_user::text, inet_server_addr()::text UNION ALL SELECT 'OBJECT'::text, n.nspname::text, c.relname::text, c.relkind::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','v','m','p') ORDER BY 1,2,3,4;"
    $targetReport = & psql "$env:NEON_DATABASE_URL" -X -A -t -F '|' -v ON_ERROR_STOP=1 -c $targetQuery
    $targetExitCode = $LASTEXITCODE
    if ($targetExitCode -ne 0) { throw 'Neon target inspection failed; restore was not run' }
    if ([string]::IsNullOrWhiteSpace(($targetReport -join "`n"))) {
        throw 'Neon target inspection returned no identity; restore was not run'
    }
    Write-Host "Intended Neon target: $restoreEndpoint"
    $targetReport | ForEach-Object { Write-Host $_ }
    $confirmation = Read-Host "Type NEON-EMPTY-OR-DISPOSABLE to authorize restore into this exact target ($restoreEndpoint)"
    if ($confirmation -cne 'NEON-EMPTY-OR-DISPOSABLE') { throw 'Restore cancelled; target was not confirmed' }

    pg_restore --dbname="$env:NEON_DATABASE_URL" --no-owner --no-acl --exit-on-error --single-transaction --verbose 'C:\secure\pantrypal-staging.dump'
    if ($LASTEXITCODE -ne 0) { throw 'Restore failed' }

    function Assert-PantryPalSequenceSafety([string[]] $Lines, [string] $DatabaseLabel) {
        $sequenceLines = @($Lines | Where-Object { $_.StartsWith('sequences|') })
        if ($sequenceLines.Count -ne 1) { throw "$DatabaseLabel sequence verification output is missing or duplicated" }
        $sequences = @(ConvertFrom-Json -InputObject $sequenceLines[0].Substring('sequences|'.Length))
        foreach ($sequence in $sequences) {
            if ($null -eq $sequence.state_last_value -or $null -eq $sequence.is_called -or
                $null -eq $sequence.projected_next_value) {
                throw "$DatabaseLabel sequence state is incomplete for $($sequence.schema).$($sequence.name)"
            }
            if ($sequence.cycle) {
                Write-Warning "$DatabaseLabel sequence $($sequence.schema).$($sequence.name) cycles; review its wraparound safety manually"
                continue
            }
            if (($sequence.increment_by -gt 0 -and
                    [decimal] $sequence.projected_next_value -gt [decimal] $sequence.max_value) -or
                ($sequence.increment_by -lt 0 -and
                    [decimal] $sequence.projected_next_value -lt [decimal] $sequence.min_value)) {
                throw "$DatabaseLabel next value for $($sequence.schema).$($sequence.name) exceeds its configured range"
            }
            if ([string]::IsNullOrWhiteSpace([string] $sequence.owned_table) -or
                [string]::IsNullOrWhiteSpace([string] $sequence.owned_column)) {
                Write-Warning "$DatabaseLabel sequence $($sequence.schema).$($sequence.name) has no owned column; map and check its next value manually"
                continue
            }
            if ($sequence.increment_by -gt 0 -and $null -ne $sequence.max_owned_value -and
                [decimal] $sequence.projected_next_value -le [decimal] $sequence.max_owned_value) {
                throw "$DatabaseLabel next value for $($sequence.schema).$($sequence.name) would collide with its owned column maximum"
            }
            if ($sequence.increment_by -lt 0 -and $null -ne $sequence.min_owned_value -and
                [decimal] $sequence.projected_next_value -ge [decimal] $sequence.min_owned_value) {
                throw "$DatabaseLabel next value for $($sequence.schema).$($sequence.name) would collide with its owned column minimum"
            }
        }
    }

    $verificationSql = @'
SELECT 'flyway|' || COALESCE(jsonb_agg(to_jsonb(f) ORDER BY installed_rank)::text, '[]')
FROM flyway_schema_history f;

SELECT 'row_counts|' || COALESCE(jsonb_agg(
    jsonb_build_object('schema', table_schema, 'table', table_name, 'rows', row_count)
    ORDER BY table_schema, table_name)::text, '[]')
FROM (
    SELECT table_schema,
           table_name,
           (xpath('/table/row/c/text()', query_to_xml(
               format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name),
               true, false, '')))[1]::text::bigint AS row_count
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
) counts;

SELECT 'object_inventory|' || COALESCE(jsonb_agg(
    jsonb_build_object('schema', n.nspname, 'name', c.relname, 'kind', c.relkind)
    ORDER BY n.nspname, c.relkind, c.relname)::text, '[]')
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'm', 'p');

SELECT 'columns|' || COALESCE(jsonb_agg(
    jsonb_build_object(
        'schema', table_schema,
        'table', table_name,
        'column', column_name,
        'ordinal_position', ordinal_position,
        'data_type', data_type,
        'underlying_type_schema', udt_schema,
        'underlying_type', udt_name,
        'domain_schema', domain_schema,
        'domain_name', domain_name,
        'nullable', is_nullable,
        'default_expression', column_default,
        'identity', is_identity,
        'identity_generation', identity_generation,
        'generated', is_generated,
        'generation_expression', generation_expression
    )
    ORDER BY table_schema, table_name, ordinal_position)::text, '[]')
FROM information_schema.columns
WHERE table_schema = 'public';

SELECT 'view_definitions|' || COALESCE(jsonb_agg(
    jsonb_build_object('schema', n.nspname, 'name', c.relname,
                       'kind', c.relkind, 'definition', pg_get_viewdef(c.oid, true))
    ORDER BY n.nspname, c.relkind, c.relname)::text, '[]')
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm');

SELECT 'sequences|' || COALESCE(jsonb_agg(
    jsonb_build_object(
        'schema', s.schemaname,
        'name', s.sequencename,
        'data_type', s.data_type,
        'start_value', s.start_value,
        'min_value', s.min_value,
        'max_value', s.max_value,
        'increment_by', s.increment_by,
        'cycle', s.cycle,
        'cache_size', s.cache_size,
        'catalog_last_value', s.last_value,
        'state_last_value', (xpath('/table/row/last_value/text()', state.sequence_xml))[1]::text::bigint,
        'is_called', (xpath('/table/row/is_called/text()', state.sequence_xml))[1]::text::boolean,
        'projected_next_value',
            CASE
                WHEN (xpath('/table/row/is_called/text()', state.sequence_xml))[1]::text::boolean
                    THEN (xpath('/table/row/last_value/text()', state.sequence_xml))[1]::text::bigint + s.increment_by
                ELSE s.start_value
            END,
        'owned_table', CASE WHEN owner_table.oid IS NOT NULL
                            THEN format('%I.%I', owner_schema.nspname, owner_table.relname)
                       END,
        'owned_column', owner_column.attname,
        'min_owned_value', (xpath('/table/row/min_id/text()', owner_max.max_xml))[1]::text::bigint,
        'max_owned_value', (xpath('/table/row/max_id/text()', owner_max.max_xml))[1]::text::bigint
    )
    ORDER BY s.schemaname, s.sequencename)::text, '[]')
FROM pg_sequences s
CROSS JOIN LATERAL (
    SELECT query_to_xml(
        format('SELECT last_value, is_called FROM %I.%I', s.schemaname, s.sequencename),
        true, false, '') AS sequence_xml
) state
LEFT JOIN pg_class sequence_class
  ON sequence_class.oid = to_regclass(format('%I.%I', s.schemaname, s.sequencename))
 AND sequence_class.relkind = 'S'
LEFT JOIN pg_depend dependency
  ON dependency.objid = sequence_class.oid
 AND dependency.classid = 'pg_class'::regclass
 AND dependency.refclassid = 'pg_class'::regclass
 AND dependency.deptype IN ('a', 'i')
LEFT JOIN pg_class owner_table ON owner_table.oid = dependency.refobjid
LEFT JOIN pg_namespace owner_schema ON owner_schema.oid = owner_table.relnamespace
LEFT JOIN pg_attribute owner_column
  ON owner_column.attrelid = owner_table.oid
 AND owner_column.attnum = dependency.refobjsubid
LEFT JOIN LATERAL (
    SELECT query_to_xml(
        format('SELECT min(%I)::text AS min_id, max(%I)::text AS max_id FROM %I.%I',
               owner_column.attname, owner_column.attname,
               owner_schema.nspname, owner_table.relname),
        true, false, '') AS max_xml
    WHERE owner_column.attname IS NOT NULL
) owner_max ON true
WHERE s.schemaname = 'public';

SELECT 'constraints|' || COALESCE(jsonb_agg(
    jsonb_build_object(
        'table', conrelid::regclass::text,
        'name', conname,
        'type', contype,
        'definition', pg_get_constraintdef(oid, true),
        'validated', convalidated,
        'deferrable', condeferrable,
        'deferred', condeferred,
        'local', conislocal,
        'inheritance_count', coninhcount
    )
    ORDER BY conrelid::regclass::text, conname)::text, '[]')
FROM pg_constraint
WHERE connamespace = 'public'::regnamespace;

SELECT 'indexes|' || COALESCE(jsonb_agg(
    jsonb_build_object(
        'schema', p.schemaname,
        'table', p.tablename,
        'name', p.indexname,
        'definition', p.indexdef,
        'valid', i.indisvalid,
        'ready', i.indisready
    )
    ORDER BY p.schemaname, p.tablename, p.indexname)::text, '[]')
FROM pg_indexes p
JOIN pg_class index_class
  ON index_class.oid = to_regclass(format('%I.%I', p.schemaname, p.indexname))
JOIN pg_index i ON i.indexrelid = index_class.oid
WHERE p.schemaname = 'public';

SELECT 'extensions|' || COALESCE(jsonb_agg(
    jsonb_build_object('name', extname, 'version', extversion,
                       'schema', extnamespace::regnamespace::text)
    ORDER BY extname)::text, '[]')
FROM pg_extension;

SELECT 'representative_accounts|' || COALESCE(jsonb_agg(
    jsonb_build_object('id', id, 'email_prefix', left(email, 1))
    ORDER BY id)::text, '[]')
FROM (SELECT id, email FROM accounts ORDER BY id LIMIT 5) sample;

SELECT 'representative_lists|' || COALESCE(jsonb_agg(
    jsonb_build_object('id', id, 'account_id', account_id,
                       'name_prefix', left(name, 1))
    ORDER BY id)::text, '[]')
FROM (SELECT id, account_id, name FROM shopping_lists ORDER BY id LIMIT 5) sample;

SELECT 'representative_inventory|' || COALESCE(jsonb_agg(
    jsonb_build_object('id', id, 'account_id', account_id,
                       'name_prefix', left(name, 1),
                       'quantity', quantity, 'unit', unit,
                       'min_threshold', min_threshold)
    ORDER BY id)::text, '[]')
FROM (SELECT id, account_id, name, quantity, unit, min_threshold
      FROM inventory_items ORDER BY id LIMIT 5) sample;
'@

    $renderOutput = 'C:\secure\render-verification.txt'
    $renderResult = & psql "$env:RENDER_DATABASE_URL" -X -A -t -v ON_ERROR_STOP=1 -c $verificationSql
    $renderExitCode = $LASTEXITCODE
    if ($renderExitCode -ne 0) { throw 'Render verification queries failed' }
    if ([string]::IsNullOrWhiteSpace(($renderResult -join "`n"))) { throw 'Render verification returned no output' }
    [System.IO.File]::WriteAllLines($renderOutput, [string[]]$renderResult, [System.Text.UTF8Encoding]::new($false))
    if (-not (Test-Path -LiteralPath $renderOutput -PathType Leaf) -or
        (Get-Item -LiteralPath $renderOutput).Length -le 0) {
        throw 'Render verification output file is missing or empty'
    }

    $neonOutput = 'C:\secure\neon-verification.txt'
    $neonResult = & psql "$env:NEON_DATABASE_URL" -X -A -t -v ON_ERROR_STOP=1 -c $verificationSql
    $neonExitCode = $LASTEXITCODE
    if ($neonExitCode -ne 0) { throw 'Neon verification queries failed' }
    if ([string]::IsNullOrWhiteSpace(($neonResult -join "`n"))) { throw 'Neon verification returned no output' }
    [System.IO.File]::WriteAllLines($neonOutput, [string[]]$neonResult, [System.Text.UTF8Encoding]::new($false))
    if (-not (Test-Path -LiteralPath $neonOutput -PathType Leaf) -or
        (Get-Item -LiteralPath $neonOutput).Length -le 0) {
        throw 'Neon verification output file is missing or empty'
    }

    Assert-PantryPalSequenceSafety -Lines $renderResult -DatabaseLabel 'Render'
    Assert-PantryPalSequenceSafety -Lines $neonResult -DatabaseLabel 'Neon'

    $renderLines = [System.IO.File]::ReadAllLines($renderOutput)
    $neonLines = [System.IO.File]::ReadAllLines($neonOutput)
    $mismatchedSections = [System.Collections.Generic.List[string]]::new()
    $lineCount = [Math]::Max($renderLines.Length, $neonLines.Length)
    for ($index = 0; $index -lt $lineCount; $index++) {
        $renderLine = if ($index -lt $renderLines.Length) { $renderLines[$index] } else { $null }
        $neonLine = if ($index -lt $neonLines.Length) { $neonLines[$index] } else { $null }
        if ($renderLine -cne $neonLine) {
            $section = 'verification-output'
            if ($null -ne $renderLine) { $section = ($renderLine -split '\|', 2)[0] }
            elseif ($null -ne $neonLine) { $section = ($neonLine -split '\|', 2)[0] }
            if (-not $mismatchedSections.Contains($section)) { $mismatchedSections.Add($section) }
        }
    }
    if ($mismatchedSections.Count -gt 0) {
        throw ('Restore mismatch in verification sections: ' + ($mismatchedSections -join ', '))
    }
    Write-Host 'Automated restore comparisons passed: Flyway, row counts, object inventory, columns, view definitions, sequences, constraints, indexes, extensions and representative records.'
}
```

The verification uses one `psql` process for each database, running the same SQL batch and collecting all result sections; each process exit code is checked immediately. The separate target confirmation uses one additional `psql` call before restore. The procedure above is an automated comparison, not a promise that every application invariant has been tested. It stops on the first Render/Neon mismatch. Acceptance requires:

- Every `row_counts`, `object_inventory`, `columns`, `view_definitions`, `sequences`, `constraints`, `indexes`, `extensions`, `representative_*`, and `flyway` comparison to pass with equal machine-readable output. The column comparison is keyed and ordered by schema, table, and ordinal position; it checks column name, type and underlying type, domain, nullability, default, identity, and generated-column metadata.
- `pg_dump` and `pg_restore --list` to both exit successfully.
- The archive, archive listing, and checksum files to exist and be non-empty.
- No mismatch to be reconciled or explicitly approved as intentional.

On a mismatch, the script reports only the affected result-section names (for example `columns` or `constraints`), not database URLs, passwords, or row values. Inspect the corresponding protected output files locally to diagnose the difference; do not copy them into Git or an unapproved ticket.

The column query uses identity metadata available in PostgreSQL 10+ and generated-column metadata available in PostgreSQL 12+. Confirm both server versions during source inspection; this query requires PostgreSQL 12 or newer on both sides. The documented staging setup uses PostgreSQL 17. If either server is older, do not run the query unchanged.

The automated representative checks are samples only. Before cutover, the operator should add stable-ID checks for staging records that exercise key workflows. Record the exact IDs and redacted values outside Git, compare those results on both databases, and require matching IDs and business fields.

The sequence check reads `last_value` and `is_called` without invoking `nextval`, computes the next candidate, and compares it with the owned column's minimum/maximum and the sequence's configured range. For ascending sequences the candidate must be greater than the current maximum; for descending sequences it must be below the current minimum. A collision or range overflow stops verification. Cyclic or unowned sequences produce warnings and require an operator to map and verify their next-ID behavior manually; do not approve cutover until that review is complete. These checks do not advance sequence state.

Counted rows and representative records do not prove application behavior; run the smoke tests in [Verification after deployment](#verification-after-deployment) after cutover.

After both step definitions have been entered, run this wrapper from the same fresh PowerShell session. It keeps the password file and both URLs available through backup, archive review, target validation, restore and post-restore verification, then clears them. A blank or incorrect archive-review response stops before the restore step and still runs cleanup. Do not invoke `$restoreAndVerifyStep` outside this wrapper.

```powershell
try {
    if (-not (Test-Path -LiteralPath 'C:\secure' -PathType Container)) {
        throw 'Create the protected C:\secure directory before running this procedure'
    }

    $renderUrl = Read-Host 'Password-free Render URL (for example postgresql://render_user@render-host:5432/pantrypal?sslmode=require)'
    $neonUrl = Read-Host 'Password-free Neon direct URL (for example postgresql://neon_user@ep-example.us-east-2.aws.neon.tech:5432/pantrypal?sslmode=require)'
    try {
        $renderUri = [Uri] $renderUrl
        $neonUri = [Uri] $neonUrl
        $renderDatabase = $renderUri.AbsolutePath.TrimStart('/')
        $neonDatabase = $neonUri.AbsolutePath.TrimStart('/')
        $renderUser = [Uri]::UnescapeDataString($renderUri.UserInfo)
        $neonUser = [Uri]::UnescapeDataString($neonUri.UserInfo)
        $renderPort = if ($renderUri.Port -gt 0) { $renderUri.Port } else { 5432 }
        $neonPort = if ($neonUri.Port -gt 0) { $neonUri.Port } else { 5432 }
    } catch {
        throw 'A database URL or its fields are invalid; no migration command was run'
    }
    $candidates = @(
        @{ Uri = $renderUri; User = $renderUser },
        @{ Uri = $neonUri; User = $neonUser }
    )
    foreach ($candidate in $candidates) {
        $candidateUri = $candidate.Uri
        $candidateUser = $candidate.User
        if (-not $candidateUri.IsAbsoluteUri -or
            $candidateUri.Scheme -notmatch '^(postgres|postgresql)$' -or
            [string]::IsNullOrWhiteSpace($candidateUri.Host) -or
            [string]::IsNullOrWhiteSpace($candidateUri.AbsolutePath.Trim('/')) -or
            [string]::IsNullOrWhiteSpace($candidateUser) -or
            $candidateUser.Contains(':') -or
            [regex]::IsMatch($candidateUri.Query, '(?:^|[&?])password=', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)) {
            throw 'Both URLs must be password-free PostgreSQL URIs with usernames and database names'
        }
    }

    $renderEndpoint = '{0}:{1}/{2}' -f $renderUri.Host, $renderPort, $renderDatabase
    $expectedNeonEndpoint = '{0}:{1}/{2}' -f $neonUri.Host, $neonPort, $neonDatabase
    if ($renderEndpoint -eq $expectedNeonEndpoint) { throw 'Render and Neon endpoints must differ' }
    if ($neonUri.Host -notlike '*.neon.tech') { throw 'The target must be the intended Neon direct endpoint' }

    $env:RENDER_DATABASE_URL = $renderUri.AbsoluteUri
    $env:NEON_DATABASE_URL = $neonUri.AbsoluteUri
    $renderPassword = Read-SecretText 'Render database password (from password manager)'
    $neonPassword = Read-SecretText 'Neon database password (from password manager)'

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
