# GitHub release checklist

**Hold the stable release.** The [v1.1.0 candidate](../CHANGELOG.md) needs hosted CI and operational sign-off. Record results against the exact candidate revision.

## Source and package

- [x] Rehearse a clean source build with Node 24.21.0, npm ci and the lockfile. Both workspaces build. The MapLibre bundle still triggers a size warning.
- [x] Run the clean test suite. 407 server tests and 98 web tests passed. npm audit --omit=dev reported no known vulnerabilities at the time of the check.
- [x] Run the standalone browser suite in Chrome and WebKit. Four viewport journeys per engine passed on macOS with synthetic data and remote tiles blocked. For WebKit, install the matching browser with `npx playwright-core install webkit` and run `DCS_TEST_BROWSER=webkit npm run test:browser` after building. Touch emulation included portrait, landscape, split view and reconnect after page restoration.
- [x] Run the installer and hook port fixtures with Windows PowerShell 5.1. Verify separate profiles, no UTF-8 BOM and two distinct command ports. The updated Lua 5.1 harness passed 156 checks with the two profile fixtures.
- [x] Review the full Git file list including new modules, migrations, scripts and tests. Keep internal audit notes, guild reviews, rollout evidence, private configuration and recordings outside the public package. Inspect generated images before publishing any of them.
- [x] Align package and lockfile versions. Run the synthetic upgrade from v1.0.0, reopen the previous snapshot with the old database code and restore the new archive in a separate process. See [the drill](../deploy/test/release-recovery.mjs).
- [x] Reproduce the build, both suites and Chrome journeys on a fresh release branch checkout. Confirm the revision in server/dist/revision.txt matches HEAD. Repeat after each source change.
- [ ] Run the GitHub Actions matrix on the candidate commit. Retain Windows task, updater, installer and Linux Lua loader results. A local run does not establish a passing hosted workflow.

## Operational sign-off

- [ ] Verify a Windows host with two instances, a private Discord guild, a copied campaign, separate command ports and both management modes. Test guided and manual installation, failed startup preset rollback, scoped access, SRS outages, recording transfers and multi-host disconnects. Avoid using production campaigns for destructive tests.
- [ ] Restore onto a clean Windows host. Verify database integrity, campaign saves, rotation, mod receipts, encrypted configuration, server identity and rollback. Preserve recent activity before any downgrade.
- [ ] With the updated hook loaded, restart only the relay on a paused test mission. Verify the map and `/atis` regain airfield reports within one drawing interval plus a few frames. Then compare the map, Discord cards and stop confirmation with no clients, a spectator, one seated pilot and after disconnect. Cancel the stop confirmation.
- [ ] Measure live geographic heading, weapon prediction, frame times, FPS, memory, bandwidth and event latency across theaters, with and without the hook. Include simultaneous viewers and replay. Agree on thresholds based on the measured baseline.

  For an offline comparison run `lua5.1 dcs-hook/test/weapon_benchmark.lua` from the repository root. Each row times 40 collector calls after two warmups using identical stationary bomb fixtures. The two modes differ by terrain API availability, which controls prediction and path encoding. The last column counts raw bytes before packet headers. Compare rows within a single run. The fixture uses a flat terrain stub and CPU time, so it cannot establish DCS frame cost or a release threshold.
- [ ] Check a physical iPad in portrait, landscape and split view. Verify the clock, ownship details, instrument strip, touch targets, keyboard, contrast, reconnect and wake after sleep.

## Publication

Only after sign-off, publish release notes covering hook compatibility, backup and rollback, new optional configuration, default-off actions, known limitations and package checksums. Check the self-updater against the reviewed revision. Do not use a dirty production tree as the release source.
