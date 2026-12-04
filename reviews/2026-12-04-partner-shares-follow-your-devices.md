# Review - Partner shares reach all your devices, Part 1 (T3)

**Status**: signed off by Tim, 2026-12-04, by merging PR #189.

**Shipped**: Part 1 of `proposals/2026-12-04-partner-shares-follow-your-devices.md`.
A share a person makes or follows is written to the personal base as a signed
`shareOut:` or `shareIn:` row (`src/shareRows.js`), only while that base is
encrypted. Every linked device opens it read only and follows the rows
(`src/shareSync.js`): ending a share on any device ends it on all of them and,
once the device that made it is online, for the partner. Removing or leaving is
for good: the row keeps no keys and no later row is taken. The device that made a
share re-sends the projection after any personal base change and writes only rows
whose content changed. Only the device that joined a followed share writes its
member row. `share:connected` ignores the person's own devices. The device removal
sheet says a removed device can still see partner shares until they end.

**Not changed**: the share base apply rule, writer admission and the share invite.
Part 2 (any device writes the projection) is not approved and not built.

**Signed off**: Tim, 2026-12-04, by merging PR #189. Prepared by Claude.

**Notes**: an older own device skips the new record types and behaves as before.
Changing a share's notes or seeder switch works only on the device that made it.
