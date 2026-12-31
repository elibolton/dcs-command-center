# Command Center release notes

## v1.1.0 (candidate)

### Changes for pilots and staff

- Track flights, weapons and events on the live map. Customize the cockpit instrument strip and save map presets. Review activity on the replay timeline.
- Use the Discord flight board, status panels and mission reports. Preview the bot's presentation before posting. See the [operator guide](docs/using.md).
- Assign crew permissions per server and share a mission plan with the assigned flight. See [crew access](docs/crew.md).
- Keep airfield reports, wind layers and mission drawings available while DCS is paused. Install the updated hook and restart each DCS process during maintenance, even if it already reports protocol 4.
- Preview mission weather, time and slot changes before the next managed launch. A queued preset takes precedence over automatic real weather for that launch.
- Configure optional radio, recording and remote host integrations in [optional services](docs/optional-services.md). Review [extension rules](docs/extensions.md) before enabling automation.
- Exclude macOS archive metadata from new backups so restore checks on other systems see only the expected files.
- Verify backups, inspect partial coverage and stage encrypted configuration separately from active files. Back up mission archives and installed mod files separately.
- Choose **New stable release** under Host maintenance for automatic DCS updates when the fleet is empty. Existing daily schedules and disabled settings are preserved.

### Upgrade from v1.0.0

1. Record the current revision and Node version. Pause automatic updates. With the relay stopped, preserve the data directory, configuration, DCS profiles, hooks, mission archives, campaign saves and mods in a private offline backup. Include any SQLite journal files. Verify the copy before upgrading.
2. Use Node 24. In a clean checkout run `npm ci` and `npm run build`. Compare [configuration](docs/configuration.md) and `deploy/.env.example` with your settings. Preserve existing IDs, tokens and unique command ports. Leave unused integrations unset.
3. Start Command Center with a copy of the database first. Opening the database applies schema changes. Verify pilot records, permissions, server identities and rotation before switching over.
4. Install the [protocol 4 hook](docs/how-it-works.md#upgrading-to-hook-protocol-4) in every profile. Restart each DCS process during a maintenance window. Copying the file does not update a running instance. Check the loaded version, telemetry and command acknowledgement on each instance.
5. Check the roster, weather on a disposable mission, Discord access and a newly verified backup before resuming automatic updates.

### Rollback

Stop writes and archive the upgraded state separately so recent activity can be reconciled. Restore the previous revision, its dependencies, matching profiles, hooks, settings and pre-upgrade database together. Keep newer SQLite sidecar files out of the restored directory. Rebuild, restart and verify each server. Rolling back code alone does not revert a database migration. See [operations](docs/operations.md).

### Verification scope

The synthetic recovery drill covers a tagged v1.0.0 database, migration, configuration recovery and opening the previous snapshot with the old code. It does not launch DCS. Track outstanding hardware, staging and performance checks in the [release checklist](docs/release-checklist.md).
