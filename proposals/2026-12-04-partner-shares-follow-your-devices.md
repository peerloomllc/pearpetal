# Partner shares reach all your devices

**Status**: Part 1 approved 2026-12-04 by Tim and merged (PR #189). Part 2: Parked 2026-12-04.

**Goal**: A share made on one of a person's phones shows on her other linked phones,
keeps the partner up to date whichever phone she logs on and ends on every phone
when she ends it on one. The same for the partner side: a share someone follows
opens on all of their linked phones.

**Tier**: T3. It puts share keys in a new place (key management), changes the
share base's write rule and who counts as its owner (an auth gate) and older
partner builds will not honour the new rule. Part 1 changes no share base rule but
still moves keys, so it gets the T3 review too.

## Today

- The private log is device-link's personal base, shared by the person's linked
  phones and seeded. Shares are not in it.
- A share is a separate `@peerloom/core` group. `share:create`
  (`src/petalMethods.js:1689-1704`) calls `createGroup` and keeps the keys and the
  share settings (scope, notes) only in localDb `groups:joined:{groupId}`
  (`:1696-1698`). The seeder switch is on that record too (`:1043-1044`).
- `partner:join` (`:1833-1846`) does the same on the partner's phone (`tagKind`,
  `:1842`). Nothing is written to the personal base on either side.
- The share base's owner is one device. `share:meta.ownerPubkey` is the creating
  phone's core identity key, which is per device (`src/deviceLink.js` header,
  "coexist"). `rowSharedDecision` (`src/petalWire.js:96-133`) accepts projection
  rows (`phase:`, `predict:`, `summary:`) and `share:meta` only from that key.
  `mintAddWriter` / `authorizeWriter` (`src/admission.js:26-51`) let only that key
  admit writers.
- So phone B never lists, opens or updates a share made on phone A, even with both
  online. Only A writes the projection, and only when a method runs on A:
  `refreshShares` (`:775-787`) is called from local edits and the first open of a
  day, never when B's log edits reach A. A partner sees B's entries late.
- `share:revoke` (`:1803-1813`) and `share:remove` (`:1819-1828`) touch only the
  phone they run on. Ending a share on B does nothing, because B does not have it.
- The personal base is encrypted (`dl.isEncrypted`, device-link `personal.js:1710`)
  for every base made or moved since 2026-10-12 (DECISIONS 2026-10-12). A user whose
  linked phones are not all updated is still on the old unencrypted base.

## Part 1: every device knows about the share (read-only on the others)

Approved 2026-12-04 by Tim.

1. Two new device-link record types, registered in `makeRecords`
   (`src/deviceLink.js:63`), signed with the core identity like `day`:
   - `shareOut:{groupId}`: `{ groupId, groupKey, encryptionKey, bootstrap, name,
     scope, notes, seeder, createdAt, createdBy, revoked?, revokedAt?, removed?,
     removedAt? }`. `createdBy` is the creating device's core key, which is also
     `share:meta.ownerPubkey`.
   - `shareIn:{groupId}`: `{ groupId, groupKey, encryptionKey, bootstrap, name,
     joinedAt, joinedBy, left?, leftAt? }`.
2. Written only while `dl.isEncrypted` is true. On an unencrypted base nothing
   changes from today. `share:create`, `share:setNotes`, the seeder switch,
   `share:revoke`, `share:remove`, `partner:join` and `partner:leave` write the row
   after the localDb record. A one-time backfill writes rows for the shares a device
   already has.
3. The mirror keeps the newest row (`updatedAt`, then `sig`), and `removed` and
   `left` are sticky: once a device has seen one, an older or newer live row for
   that `groupId` is refused, so a stale row cannot reopen a share. Coming back
   always takes a new share.
4. Mount: on start and on each mirrored `shareOut`/`shareIn` row, a device joins any
   live share it lacks (`announce: true` for `shareOut`, so the partner can fetch
   from B when A is off; `announce: false` for `shareIn`, as today), tags it, and
   marks it `local:linkedShare:{groupId}`. A removed or left row closes it
   (`destroyGroup`, drop `groups:joined:`).
5. Sharing on B lists the share with "Made on your other phone". End it: B writes
   `revoked` on the row and the UI says "Ends for them when your other phone next
   connects". A, on the mirrored row, writes the `share:meta` tombstone as today.
6. Projection: still only the creating device writes it. New: A also re-projects
   when the personal base changes (`personalUpdated`, debounced 10 s), and
   `writeProjection` skips a row whose content already matches what is on the base,
   so this does not repeat the 2026-09-09 append loop.
7. Partner side: every partner device opens the share. Only the device that wrote
   the `shareIn` row publishes the `member:` row, so the owner still sees one name.
8. `share:connected` (`:1794`) treats any peer as the partner. With B announcing,
   B's own connection would close the QR sheet. It must ignore own devices'
   peers (match the remote's core key against the person's devices).
9. `listRecords` and `REPUBLISH_TYPES` (`src/deviceLink.js:107, 130`) include the
   new types, so a move onto an encrypted base carries them.

## Part 2: any of your devices can update the projection

Parked 2026-12-04. See "Parked (Tim, 2026-12-04)" below.

10. `share:meta` gains `owners`: the core keys of the person's devices.
    `ownerPubkey` stays the creator, for older builds. New `rowSharedDecision`:
    a projection row or `share:meta` is accepted from `ownerPubkey` or anyone in
    `owners`, and only `ownerPubkey` or a current owner may change `owners`.
11. B posts a `petalDevice:{dlWriterKey}` personal row naming its core key. Any
    current owner device that sees it adds B to `owners` on every live share.
12. B's writer on the share base comes from core's pair hello, the same as a
    partner's. Writer admission is not changed: only `ownerPubkey` signs
    `addWriter`. PearPetal has no `admitWriter` or `authorizeRevoke` hook
    (`src/bare.js:35-42`), and a peer that disagrees on the writer set forks the
    base (peerloom-core `engine.js:183-187`). So a new partner still waits for the
    creating phone to be online once, as today.
13. Writer rules, so two phones do not fight: each projection row carries `basis`,
    the newest `updatedAt` among the log rows and prefs it was computed from. A
    device skips a row when the base already holds one with a newer `basis` (it is
    behind on the log) or the same content. LWW on `updatedAt` stays the apply rule.
    Two phones with the same log write the same content, so the second write is
    skipped. A phone that was behind rewrites once the log reaches it.

## Removal

- Ending or removing a share on any device marks the row; every device stops
  projecting and (on remove) closes the base. The seeder drop is sent once, by the
  device that removed it.
- Partner leaves on any device: `left` on the `shareIn` row, every partner device
  leaves.
- Removing an own device (`device:remove`): from Part 2 a remaining owner drops it
  from `owners`, so its rows are refused. Its writer stays (no revoke, see 12). It
  keeps the share keys and can still read the projection until the share is ended.
  The UI says so.

## Abuse and privacy

- The personal base already holds the full log. A share key only opens a
  projection of that log, so the row adds little. Writing it only to an encrypted
  base keeps share keys off a base a leaked key could read.
- A partner's linked phones are the same person. The invite is already a link they
  could forward, so following on their other phones gives them nothing new.
- A removed own device can read new projection rows until the share ends. Today it
  keeps the whole log copy, so this is no worse.
- B cannot widen a share: scope and notes stay on the signed `share:meta`, written
  only by owners, and Part 2 adds no way to admit a third party.

## Compat

- Older own phones skip the new record types (device-link `personal.js:278`) and
  behave as today. A share made on an old phone reaches the others after it updates
  and backfills.
- Older partner builds keep the single-owner rule: they ignore B's projection rows
  and its `share:meta` writes. They see A's rows as today. A share ended from B shows
  as ended on an older partner only after A writes the tombstone.

## Rollback

Revert. The rows stay in the personal base and older code skips them. `owners` and
`basis` stay on share bases and older code ignores them.

## RCA readiness

- Trace marks: `share:mount`, `share:close`, `share:skip-basis`, `share:skip-same`.
- Watch for a share reopening after removal, a partner seeing an older phase, and
  share base row counts climbing with no edits.

## Verify

Engines on a local DHT testnet, setups from `test/partnerShare.twoPeer.test.js`,
`test/deviceLink.linkHistory.test.js` and `test/seeder.test.js`, each run under
`systemd-run --user --scope -q -p MemoryMax=20G -p MemorySwapMax=0` with `timeout`.

1. A and B linked, P partner. A shares, P joins. B lists and opens the share.
2. B offline when A shares; B later starts with only the seeder and opens it.
3. A logs on B; A re-projects; P sees it (Part 1). Part 2: A offline, B projects, P
   sees it; A and B both online write each row once.
4. B ends the share; P sees ended once A connects (Part 1) or at once (Part 2).
5. Remove on B closes it on A. A stale live row arriving later does not reopen it.
6. P links P2; P2 opens the share; the owner sees one name; leave on P2 leaves on P.
7. Unencrypted personal base: no rows written, behaviour as today.
8. Older partner build (pinned commit) with a Part 2 owner: no fork, sees A's rows.

Devices: A on the emulator, B on the TCL, the partner on the iPhone Simulator on the
Mac Mini.

## Open questions

1. Ship Part 1 alone first? Recommend yes. It fixes the missing list, the late
   partner updates and removal, with no share base rule change.
2. Partner side in Part 1 too? Recommend yes. It is small and has the same shape.
3. Unencrypted personal base: keep shares per device until the move finishes?
   Recommend yes.
4. Part 2: let B admit new partners while A is off? Recommend no. Older builds
   would disagree on the writer set and fork the base.
5. When an own device is removed, offer to end and remake each share? Recommend a
   note on the removal screen, no automatic action.

## Decided (Tim, 2026-12-04)

1. Part 1 ships alone first. Part 2 waits for its own review.
2. The partner side is part of Part 1.
3. Shares stay per phone until the private log is encrypted.
4. Part 2: no second phone admits partners. Reviewed again with Part 2.
5. Removing an own device shows a note on the removal screen. Nothing is ended
   or remade automatically.

## Found while building Part 1

- Changing a share's notes or seeder switch works only on the device that made
  it. The others show the setting and say to change it there. Their rows still
  carry the current values.
- Joining again with the same link after leaving keeps that share on the one
  device that joined. Leaving stays final for the person's other devices.
- `share:skip-basis` is a Part 2 mark. Part 1 adds `share:row`, `share:mount`,
  `share:close`, `share:ended elsewhere` and `share:skip-same`.

## Parked (Tim, 2026-12-04)

Part 2 is parked. An independent review found holes in how two phones order their
writes and in what a stolen phone could do. The four blockers:

1. Basis only checked on write: a phone skips a stale row when it writes, but the
   apply rule never checks `basis`, so an older row can still win on `updatedAt`.
2. Clock-based basis: `basis` is a wall-clock `updatedAt`, so a phone with a fast
   clock wins over newer log data.
3. Forged basis: any owner phone can sign any `basis`, so a stolen phone can claim
   the newest basis and block the real phones' rows.
4. Creator phone cannot be removed: `ownerPubkey` is fixed and only it admits
   writers, so a lost or stolen creating phone stays an owner for the life of the
   share.

A cheap fix replaces it. A phone that did not make a share says "Updates go out
when your other phone is online." and offers "End and remake on this phone". That
ends the old share (the Part 1 end path) and makes a new one on this phone with the
same scope and notes setting, so this phone sends the updates. The partner needs
the new link. No wire change.

If Part 2 is ever revisited, start from a simpler design: the person's phones
coordinate through the encrypted personal base, and when the phone sending updates
has been silent for a while, another phone takes over.
