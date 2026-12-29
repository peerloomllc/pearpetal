# An app locks up after a device loses its latest entries

**Status:** approved 2026-12-28 (PR #207). Part 1b was added and approved the same
day, after the first phone test.

**Tier:** T3. It changes when a device may write to a shared base and which
writer key a linking device uses. No wire change. The stored writer name
(`personalMeta:localName`) already exists.

**Applies to:** every app on Autobase: PearCal, PearCare, PearCircle, PearList,
PearNote, PearOffice, PearPetal. PearGuard does not use Autobase.

## Problem

A power loss or system crash can drop a device's last writes after other devices
received them. Seen once, in a PearPetal test on 2026-12-28: the computer
restarted just after an emulator linked, and the app hung after linking again.
How often users hit this is not known, but it is easy to cause: an emulator killed
3 s after a synced entry lost it on the first try.

After the loss, the device learns from the others that its own log is longer
than what it holds. Autobase does not fetch those entries, because it treats its
own log as complete. The next write then waits for them in a loop that never
lets anything else run, so the app freezes.

Reproduced with Autobase alone (7.28.1 and 7.28.2), by putting one device's
store back to an earlier state:

| Device that lost entries | Today | With part 1 |
| --- | --- | --- |
| reconnects, does not write | runs, lost entries stay missing | lost entries return |
| reconnects, then writes (joined device) | freezes, again after each restart | works, lost entries return |
| writes before it reaches another device | two histories: base closes or app freezes | same as today |
| no loss (control) | works | works |

`rewindGuard` in PearCal and PearCircle compares lengths only. A copy of that
check let the write through with 2 of 4 entries present, and it froze. The apps
themselves were not tested.

## Change

**1. Fetch missing own entries before writing.** A small wrapper in
`@peerloom/core`, applied where a base is opened. Before `append` and `ack` it
downloads any missing part of the device's own log and waits for it. After 10 s
without it, the write fails with an error. device-link, PearCal, PearCircle and
PearOffice use the same wrapper; it replaces the two `rewindGuard` checks.

**1b. Save every write to disk.** The same wrapper flushes the store 200 ms after a
write. Part 1 alone failed in PearPetal: the app writes at startup, before it
reaches a peer, and that forked the log. With the save, every recorded entry was
kept in 4 crashes, with no conflict. 1500 writes in a row were not slower.

**2. A new writer key for every link** (`@peerloom/device-link`). A linking
device derives the same key each time, so linking again after a loss writes a
second history under the old key. device-link can already switch keys, and does so
for a removed phone. Doing it on every link, with a random name and a reconnect,
gave no conflict in 5 of 5 runs; today all 4 runs failed.

**3. Take hypercore PR 882 when it is released.** It shares an entry only once it
is on disk, which also covers a crash within 200 ms of a write. It is still open. It needs a
`rocksdb-native` with `flushWAL`: hypercore-storage 3.6.0 asks for 3.21.1 or
newer and PearPetal has 3.17.2. So each app needs a new native build.

**Added for PearOffice.** The wrapper also checks once right after a base opens: the log may
have heard of the lost entries before that. PearOffice keeps its derived writer keys, because
linked devices are let into a new file under those keys (peerloom-core PR #36).

## Not covered

A device that wrote before reaching the others has two histories. Part 1 cannot
repair that. Part 1b prevents nearly all new cases, part 3 the rest. Moving such a device to a new key
automatically would be a separate proposal.

## Compatibility

Mixed versions work: parts 1 and 2 change only the device that runs them. After a
downgrade, the stored writer name is still understood.

## Test

- `@peerloom/core`: the table above as a test, encrypted and not, for a founder
  and a joined device. Must fail without the wrapper. A burst of writes is saved once.
- `@peerloom/device-link`: link, put the store back, link again. Both devices list
  each other and entries sync both ways.
- `npm run verify` in each app, then linking and sharing on the TCL and an iPhone.

## Order

`@peerloom/core`, then device-link, then PearCare, PearList, PearNote and
PearPetal through their lock files, then PearCal, PearCircle and PearOffice.

## Rollback

Revert the wrapper and the key change. No stored data changes.
