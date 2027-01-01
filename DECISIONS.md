# PearPetal - Decisions

Append-only, newest on top. Per Constitution §4.

## 2026-12-30 - Backups: new files, questions and limits
Tier: T2 (the backup format does not change)
Context: saving, checking and importing a backup should never damage an older backup or
the log on the phone.
Choice:
- **Every export is a new file** with date and time in its name. The app never opens a file
  that is already there. It reads the new file back and removes only that one if it is
  not the same. iPhones ask for a folder for this, like Android: the share sheet does
  not say where a file went.
- **Import adds what is missing and asks before it replaces**: `import:data` answers with
  what differs and writes nothing until it gets `clash: 'mine' | 'backup'`. A day that was
  removed here and is in the backup comes back.
- **New passwords need 8 characters.** Any password opens an older file. Spaces at the ends
  never count, because every version left them out when saving.
- **Limits**: 20 MB and 20,000 entries. 40 years with a note every day is about 12 MB
  and 15,000 entries. A file cannot ask for more password work than the app itself uses.
  Tried on an Android emulator with 4 GB: 50,000 entries needed 1.8 GB of memory and more
  than 200 seconds. With 50 MB in the log the app could no longer load its days within
  its 20 second limit, with 18 MB it took 9 seconds.
- **Rows are written in groups** of 100 (`putAll`), about four times faster.
- **Files of other health apps** have no such limit when they are Apple Health exports.
  They are read in pieces and only the needed lines are kept.
- **The recovery phrase card is gone** until a screen accepts the words. The phrase stays
  stored.
Alternatives: a stronger password preset. It needs 256 MB, and that can close the app on
an older phone.
Verified: files made by 1.0.14 are in `test/fixtures`, and 1.0.14 opens new ones.

## 2026-12-30 - When bleeding counts as a new period
Tier: T2
Context: every bleeding day without one the day before started a cycle, so a light day
in the middle or a forgotten day moved the prediction. Cycles over 45 days were
predicted at 45.
Choice:
- **A run of bleeding days starts a cycle** from 21 days after the last start at once,
  and from 15 to 20 days after it with three or more bleeding days. Up to two days
  without a log do not end a run. A period logged with its dates always counts.
- **A run at least as long as the one within 15 days before it replaces it**, so a bleed
  in the middle does not hide the period that follows.
- **Lengths go up to 60 days**, the same limit the average uses. A single cycle over 45
  days gives low confidence: it can also be a period that was not logged. Cycles under
  21 days are predicted at 21 with less confidence.
- `cycleStarts()` stays the one place that decides, for the dial, the history, the list
  of periods and what a partner gets. No stored data changes.
Alternatives: asking "Is this a new period?". It asks on every normal first day as well,
or needs the same rule to know when to ask.
Known limits: with cycles over about 36 days a bleed after day 21 still starts a cycle.
A linked phone on an older version shows the old dates until it is updated.
Verified: 382 days of a normal year and 36,000 random normal logs give the same result
as before (`test/predictionCases.test.js` keeps the year).

## 2026-12-30 - Phone backups, erasing, and only the app's own page
Tier: T2
Context: what a phone backup and a direct move to a new phone take along, and what
erasing does for the people who were shared with.
Choice:
- **Android backups and direct moves leave out everything** (rules from PearCare). An
  app update does not use these rules, so the reminders stay.
- **The new phone asks before it links**, for a pasted, scanned or opened link. A phone
  with a log of its own gets the error it always got.
- **Erasing ends the sharing that was set up on this phone first** and waits up to 20
  seconds for the other phone to hear it. If it does not, the person chooses. The text
  names what stays elsewhere: linked phones, partners, a seeder.
- **The WebView only shows the app's own page** (from PearNote #116): a policy with a
  nonce, messages from no other page, web links in the phone's browser.
Alternatives: letting Android's own copy move the log to a new phone. The keys belong to
one phone, so linking or a backup file does that.

## 2026-12-30 - The phone's unlock, and telling the other devices
Tier: T2
Context: the app lock should be offered during setup, cover the same things on every
phone, and what hands over the log should need the phone's unlock.
Choice:
- **The code for another device, the recovery phrase and an export** each ask for the
  phone's unlock, with the app lock on or off. The check is in the shell
  (`ASK_FIRST` in `app/index.tsx`). A phone without a screen
  lock is not asked: there is nothing to ask for, and nobody may be locked out.
- **Turning the app lock off** asks for it too. Turning it on also turns on Discreet.
  An update changes neither.
- **New device linked** is worked out on each device from its own list of known
  devices (`src/deviceNotice.js`, localDb), not sent as a row, so older versions are not
  affected. A device is known by its writer key or its app key, because a move after a
  removal gives every phone a new writer key. The pop-up stays until OK. The
  notification only comes while the app still runs in the background: Android stops it
  after about ten seconds, and iPhones sooner.
- **The app switcher.** On iPhone the app covers itself when it is not in front.
  Android is told to keep no picture (`plugins/with-android-no-recents-picture.js`).
  Since 2027-01-01 Android covers itself too when its window loses the focus (Android 17
  sends no other sign), so also behind the notifications and the phone's unlock. Not in
  split screen and not behind a date or time window. Before Android 10 those cannot be
  told apart, so there the cover shows behind them.
- **While locked** the page is hidden as well as covered, for screen readers and
  keyboards.
Alternatives: a row in the log that announces each device, which older versions would
have to skip.

## 2026-12-29 - The other phone asks before it links
Tier: T3
Context: linking a phone needed nothing but the code.
Choice:
- device-link 0.5.1 with `confirmLink: true`. The phone that shows the code asks
  "Link this device?" and hands nothing over before the tap on Link. Both phones show
  the same six digits.
- **Cancel on the old phone** closes the code and makes a new one. **Cancel on the new
  phone** only stops that try.
- **Both phones need this version.** With an older one on either side nothing is
  linked and the message says which app to update. Phones already linked are not
  affected.
- `link:join` waits up to 16 minutes, because a code lasts 15 and a person has to
  answer.
- The pop-ups are one component at the top of the app (`LinkConfirm`), since the
  question can come on any screen. `link:status` gives them back after the page
  reloads.

## 2026-12-29 - Partner shares that end, and removing a linked phone
Tier: T3
Context: ending a share, removing a linked phone and the four kinds of share each
have to match what the app says about them.
Choice:
- **No new kind of row.** Everything new is an extra field in a row older apps keep
  as it is: `invites` in `share:meta`, `paused` and `tz` in `phase:current`.
- **Removing a phone** calls device-link's `removeDevice(key, { move: true })`, so the
  log moves to a base with a new key. Every phone that stays needs 1.0.12 or later.
  If one is older, writing stops at once and the move waits for its update. After the
  move the phone in hand ends each running share and makes it again
  (`share:remake`). The steps are kept in localDb (`removal:`), so a closed app
  carries on where it was.
- **Ending a share** writes empty phase, prediction and day rows before the ending,
  and lets no writer in afterwards. The base goes at once when nobody joined,
  otherwise when the phones that used the share have the ending, or after 30 days.
- **Phase only** never names the fertile phase: it is `follicular` up to the estimated
  ovulation and `luteal` after it. The same goes for every share during birth
  control, which also sends no fertile dates.
- **Pregnancy mode** sends the phase `Paused` and nothing else. The app asks first
  whether to pause or end, and again before sharing restarts. It is worked out from
  the prefs, so a share made on another own phone follows.
- **A full share** holds the last 21 days. Older day rows are emptied by the owner and
  skipped by the partner.
- **Day counts** use the owner's clock: `tz` is the owner's offset in minutes.
- **Links for one person** (`@peerloom/core/invites`, `src/shareInvites.js`): this
  version opens them and still hands out the old kind. `NEW_LINKS` switches them on
  one version later, because 1.0.14 cannot open them. Only the phone that made a
  share can let someone in.
Alternatives: sending the owner's date with the phase (wrong for 25 to 38% of hours
across time zones, against 0% with the offset). Following a remade share without a
new link, which needs a new message between phones.
Consequences: an older partner app shows "Paused" and "No longer shared" as the
phase, with an empty dial, and still draws its own fertile window on a phase share. A
share made on the removed phone cannot be ended for the partner, so the app says to
remove the old card.

## 2026-12-29 - A late period stays late, and a removed entry is only a marker
Tier: T2
Context: when the expected date passed with nothing logged, the projection started
a new cycle on its own and gave it a period, a fertile window and reminders.
Choice:
- `projectionFromRows` always counts from the last logged start and returns `late`
  and `lastPeriodStart`. While late, nothing is projected past the expected date:
  no fertile window, no calendar days ahead, no period or fertile reminders. After
  a whole extra cycle the headline says when the last period was logged. Fertile
  reminders are planned for the current cycle only.
- Shared rows keep their shape. `dayOfCycle` can pass the cycle length,
  `nextPeriodStart` can be in the past and the three fertile fields are `null`
  while late. The partner sees the day count and the expected date. Their screen
  does not use the word "late": that is for the owner to say.
- A removed row is `{ date, deleted: true }` or `{ start, deleted: true }`. Markers
  written by older versions are rewritten that way at each app start, with their old
  `updatedAt` plus 1 ms, so a later entry from another device still wins.
Alternatives: clearing the old log blocks, which a phone linked later needs to read
the log from its start. Moving to a fresh base drops them and is looked at again
with the next change to removing a device. Until then the confirmation says an
encrypted old copy stays until "Erase everything".
Consequences: an older partner app shows the owner's real numbers but can still
start a new cycle by itself on days the owner's phone sends nothing. Cycles longer
than 45 days read as late, because the projection caps the cycle length there.

## 2026-11-29 - device-link 0.2.0: no fast-forward, and every row republished once
Tier: T3 (follows @peerloom/device-link DECISIONS 2026-11-29)
Context: a newly linked phone could miss most of the cycle history. Autobase
fast-forwarded it past the older part of the personal base without running apply,
and device-link fills localDb only from apply. Measured in device-link before the
fix: PearPetal's shape (profile plus 150 day rows) left the new device with 65 of
152 rows. device-link 0.2.0 (peerloom-device-link PR #19, its DECISIONS
2026-11-29) opens personal bases with `fastForward: false` and adds
`republishRecordsOnce`.
Choice: take 0.2.0, pin `autobase` to exactly 7.28.1 and call
`republishRecordsOnce({ types: ['day', 'period', 'identityProfile', 'ownerPrefs'] })`
once after `dl.start()` (`src/deviceLink.js` `republishOnce`, fire and forget). Each
device appends every row it holds once, so a phone that already missed rows gets
them from a device that has them. All four types are safe to republish, which is
every type `listRecords` returns:
- `day` and `period` go through `rowApplyDecision`: an incoming row with an older
  `updatedAt` loses, an equal one loses unless its sig is higher, and a republish
  sends each row unchanged with its original `updatedAt` and sig. A delete is a
  tombstone row (`deleted: true`) kept in localDb, so it is listed and republished
  too, and an old live row cannot undo a newer delete.
- `identityProfile` and `ownerPrefs` keep the newest `updatedAt` in `makeMirror`.
  `seedOwnerState` already appends both on every boot, so this adds nothing new for
  them.
Nothing is excluded. The device roster is device-link's own `deviceMeta` and each
device re-seeds its own row.
Alternatives: day and period only (leaves the profile and prefs on the per-boot
seed, which already covers them; listing them costs two appends); no republish
(phones that lost rows before the update would never get them back).
Consequences: on the first start after the update every device appends its whole
history once, about doubling the personal log. A new device downloads and applies
the whole log. An Autobase bump needs device-link's
`test/records-survive-fast-forward.integration.js` and this repo's
`test/deviceLink.linkHistory.test.js` re-run first.

## 2026-10-14 - The seeder may show PearPetal's name, the person's choice
Tier: T2
Context: the opt-in seeder (entry below) sent no app label, so the seeder's dashboard
listed PearPetal under "Other devices". Tim wants PearPetal recognized there, with its
icon, as the other apps are.
Choice: a switch in the pairing warning, on by default: "Show PearPetal's name on the
seeder's dashboard. Turn it off if someone else runs the seeder." On sends the label
"PearPetal" at pairing (core's `pair(link, { app })`, peerloom-core #26); off sends none.
Alternatives: always send it (rejected: someone pairing with another person's seeder
should be able to hide that it is a period tracker); never send it (the old choice).
Consequences: whoever runs a seeder paired with the switch on can see the data comes
from PearPetal. The switch is per pairing; to change it, stop using and pair again.

## 2026-10-14 - An opt-in PeerLoom Seeder, superseding "No cloud/seeder ever"
Tier: T3
Context: DECISIONS 2026-07-06 rejected any seeder ("No cloud/seeder ever") to keep the
no-server promise. The private log was unencrypted from v1.0.1 until 2026-10-12, which
ruled one out anyway. With both bases encrypted, a blind seeder can hold the log without
reading it, and sync no longer needs two of the person's phones (or owner and partner)
online at once.
Choice: proposals/2026-10-14-opt-in-seeder.md (approved, Tim's answers recorded there).
Off by default; the user pairs a PeerLoom Seeder they choose after one plain warning
about what its owner can see (when the log grows, device addresses). No app label is
sent. The private log backs up to the seeders listed in a `seeders` field on the
ownerPrefs record, which syncs across the owner's own devices; a partner share backs
up only when the owner turns it on for that share, through a `seeders` field on
share:meta. Both are extra fields on rows older versions already accept, so no view
differs. Core's createSeeding gained `extraBases` for device-link's personal base
(peerloom-core #24). Stop using asks for drops with the 7-day wait.
Alternatives: a field on device-link's own device row (needs a device-link change and
gains nothing, since every own device uses the same list); a new row kind (an older
version's apply drops unknown kinds, so views would differ); a PearPetal-run seeder
(rejected: keeps "no server of ours").
Consequences: the store text and privacy page need an "unless you add a seeder" line
before this ships. A seeder's owner learns when the log grows; the warning says so.

## 2026-10-12 - The private log is block-encrypted again
Tier: T3
Context: DECISIONS 2026-07-06 item 6 promised block encryption on both bases. The
2026-07-12 move onto device-link put the private log in a personal base built with no
encryptionKey and found under its raw key, from v1.0.1 on.
Choice: proposals/2026-10-12-encrypt-private-log.md (approved). New personal bases are
encrypted and linking hands the key over; existing users move onto an encrypted base
once all their linked phones are updated (device-link #17, #18). The old unencrypted
copy stays until the user deletes it from Settings, per phone (Tim).
Alternatives: a key derived from the recovery phrase (a removed phone keeps the
phrase); switching the existing base in place (Autobase cannot).
Consequences: a phone too old to open an encrypted base cannot link to an updated one
and is told to update. Seeding the private log is still ruled out by 2026-07-06 until
that decision is revisited.

## 2026-09-10 - A deleted day or period is not deleted forever: the apply rule now matches the spec
Tier: T2 (a wire apply rule, but a correction to the written protocol rather than a change
to it, so no new proposal - `proposals/2026-07-06-wire-protocol.md` section 5 already
states the rule this implements).
Context: found while wiring "Remove this day" onto `day:delete`, which had a method and no
UI. `rowApplyDecision` in `src/petalWire.js` carried a blanket "once a key is a tombstone,
reject every later write". The protocol says the opposite in the same breath as introducing
the tombstone: "`deleted: true` is a soft-delete tombstone, no resurrection (a newer
non-deleted `updatedAt` un-deletes, matching the substrate rule)". The implementation kept
the headline and dropped the parenthetical.
What that cost, measured on a real engine rather than reasoned about:
- A deleted DAY made its date unusable for good. `day:set` returns `{ ok: true }`, the row
  is signed and appended, the apply rule drops it, and `day:get` still answers null. The
  UI has no way to know it failed. Shipping a delete button on top of that would have
  turned one mistaken tap into a permanent hole in the log.
- A deleted PERIOD was already reachable from the shipped UI (PR #131, in 1.0.6). Removing
  a period and adding the same start back silently dropped the span row. The period
  reappeared only because `period:log` re-stamps bleeding across the days, so it came back
  labelled "From the days you logged", with the end date inferred rather than the one just
  entered.
Choice: delete the blanket reject on the PRIVATE base and let the existing last-writer-wins
comparison decide, which is what every other value already gets. A newer non-deleted write
un-deletes; a delete that arrives late still loses to a newer edit; an older write after a
delete is still rejected. The device-link mirror reuses the same function, so both sync
paths converge identically.
The guard STAYS on the shared base (`rowSharedDecision`). Nothing ever writes a tombstone
there - ending a share sets `revoked`, deliberately a different field, precisely to avoid
this guard (see 2026-07-09) - so there it only ever fires on a row that should not exist.
Compatibility: a device still on 1.0.6 keeps rejecting the un-delete, so an owner with two
phones on different versions would see the day on the new one and not on the old one until
both update. Both converge again after that, since the decision is a pure function of the
rows. Judged acceptable: the private base is one person's own devices, and the alternative
is leaving dates that can never be used again.
Verified: `npm run verify` green, 245 tests (3 new). The wire test now asserts un-delete,
older-loses and late-delete-loses; `petalMethods` covers deleting a day then logging it
again; `periodHistory` covers removing a period and adding it back on the same date. All
three were run against the OLD rule first and all three failed on it, so they are testing
the change rather than agreeing with it.

## 2026-09-09 - The partner-viewer blank screen: our write loop, not a P2P limit
Tier: T2. Root cause for the live bug tracked in TODO.md since 2026-08-20, and the reason
PR #123's six defences did not stop it.
Context: an iOS partner-viewer reported the app opening to a bare dark screen, days after
each pairing, with no message on it, unfixed by restarting the phone, and cleared only by a
reinstall plus a re-pair. PR #123 removed every blank screen it could find and made the
failures visible; PR #124 fixed the iOS half of the WebView recovery. He hit it again on
1.0.5, with the shared cycle two days stale before it went blank. The symptom had been
attributed to one of three possible stalls, none of them confirmed.
IT IS A LOOP WE WROTE, and it was reproduced end to end at the engine level with two real
Hyperswarm peers, PearPetal's own method table, and the shipped retention settings:
1. `partner:view` calls `publishMember`, best-effort, on every invocation.
2. `publishMember` appended the member row unconditionally. `signRow` stamps a fresh
   `updatedAt`, so an identical row is still a new row.
3. The append changes the linearized view, which emits `group:updated`.
4. `PartnerView` in App.jsx reloads on `group:updated` by calling `partner:view`, closing
   the circle at about eight appends a second, with nobody touching either phone.
   Measured: 888 rows in 45 seconds, none of them requested by a person.
5. Past 512 rows, `@peerloom/core`'s 30-minute retention sweep started clearing this
   device's OWN input core, whose blocks no other device is obliged to hold.
6. The next cold start hung in `init()` mounting that base, forever, because hypercore's
   read timeout is 0. The shell paints a bare background until `init` returns, so that is
   the blank screen, and the reason it carried no message is that its watchdog was 45
   seconds and nobody stares at nothing for 45 seconds.
Every detail of his report falls out of this, including why a reinstall was the only cure
and why re-pairing bought a few more days: a re-pair mints a NEW shared base whose row
counter starts at zero.
Choice, four changes across two repos:
- PearPetal: `publishMember` writes only when the member row's content actually changed.
  That alone breaks the loop (888 rows becomes 4 over the same 45 seconds).
- peerloom-core: `retain()` never clears the LOCAL input core at any keepRecent. Another
  writer's blocks can be re-fetched from that writer; ours cannot, so pruning them is not
  pruning, it is deletion, and it leaves a base that opens only while some peer that
  replicated them is present.
- peerloom-core: `init()` bounds each mount and joins the topic either way, so one group
  that will not open no longer hangs the engine, the groups behind it, or the dial to the
  one peer that could repair it.
- PearPetal: reading a partner's cycle bounds its `base.update()` and falls through to the
  stored view. Their phone not being nearby is the ordinary state of a two-phone app, so a
  cycle from yesterday is the right answer, not a spinner. This is also the honest fix for
  the "showing status from 2 days ago" half of his report: the data really was two days
  old, because sync needs both apps open at once, and now the app says what it has instead
  of hanging while it hopes for more.
REPAIR, because none of the above heals a phone already in this state, and his is. A
shared-in base holds nothing of the viewer's own - it is a read-only copy of the owner's
projection - so `partner:repair` throws the local copy away and rebuilds the group in a
fresh corestore namespace (new in core: `joinGroup({ namespace })`, since cores under a
namespace are deterministic and re-joining the same invite would reopen the same damaged
ones). The invite is re-derived from the membership record, so the partner does not have to
send anything. Surfaced as a "Rebuild it" button on the shared-cycle screen.
HONEST COST: the repaired group's old cores stay on disk as dead weight until the store is
rebuilt, and `partner:list` / `partner:view` can now take up to 5 seconds before answering
from stored data when the other phone is absent.
WHY THE TESTS DID NOT CATCH IT: all three retention tests read the view with the base still
open, which the persisted view answers whether or not the input blocks still exist. None
closed and reopened the store. They now assert the local core is untouched, and two new
tests close and reopen: one after a sweep with no peer anywhere, one on a store damaged the
old way.

## 2026-07-31 - The HealthKit read-only guarantee is `toShare: nil`, not a missing Info.plist key
Tier: T2. Amends the iOS half of proposals/2026-07-30-health-import.md, which stated the
guarantee the other way round.
Context: 1.0.4 was rejected TWICE by App Store Connect asset validation, both ITMS-90683.
Build 11 for a missing `NSHealthShareUsageDescription` (a build-flag bug, fixed in PR #119).
Build 12 for a missing `NSHealthUpdateUsageDescription` - the WRITE string, which PR #117
had deliberately withheld and recorded as "a structural guarantee, not an oversight".
WHY APPLE IS UNMOVABLE HERE: their own trigger text is "references one or more APIs that
access sensitive user data, OR the app has one or more entitlements that permit such
access". `com.apple.developer.healthkit` permits reading AND writing, and Apple ships no
read-only variant of it. So the write string is required for any app carrying the
entitlement, whatever its code does. Confirmed by running `xcrun altool --validate-app`
against the exact IPA that had already been uploaded, rather than inferring from the email.
Choice: add `NSHealthUpdateUsageDescription`, and restate the guarantee to rest on what
actually enforces it.
WHAT ACTUALLY ENFORCES IT, unchanged by this: `HealthReadModule.requestAuthorization` is
called with `toShare: nil`, so the app never REQUESTS write authorization and therefore
never holds any - HealthKit refuses a write from an app without it. There is no `save()` or
`delete()` anywhere in the module. A purpose string is prompt text, not an authorization:
it grants nothing. And no user can ever read this particular string, because only a write
request displays it and the app cannot make one.
HONEST COST: the claim got weaker to state, even though the behaviour did not change. "The
key is absent" was checkable in one grep by anyone auditing the IPA. "The app never asks to
share" needs a reader to go look at the Swift. Anyone auditing should check
`requestAuthorization(toShare:` in modules/health-read/ios/HealthReadModule.swift, and the
absence of `HKHealthStore.save`.
Also adopted, as the process half: `ios-appstore.sh` now runs `--validate-app` BEFORE
uploading. Both rejections cost a 20-minute archive, an upload and a wait for an email a
human had to read, when Apple would have answered the same question in two minutes.

## 2026-07-30 - Health import: reading exported FILES is the primary path, Health Connect is a bonus
Tier: T2 (proposal 2026-07-30-health-import). Reverses the platform-first framing in that
proposal, which assumed the OS health APIs were the way in.
Context: the Android half was built and the plumbing proven, and then the permission grant
turned out to be unobtainable. A diagnostic build on Tim's Pixel logged Android answering
`never_ask_again` for both health permissions on the FIRST request after `pm clear` reset
the state. On a first ask that does not mean "refused before" - it means the permission is
not askable by this app at all. Ruled out by experiment, not argument: automation, a broken
Health Connect on the test device, the react-native-health-connect contract (a direct
platform request with raw permission strings fails identically), installer attribution, and
a poisoned never-ask-again state. The remaining explanation is a restricted permission that
only a real store install allowlists.
THE PRODUCT PROBLEM THAT FOLLOWS is worse than the technical one. PearPetal ships on
Zapstore and as a GitHub APK, and its users are people deliberately avoiding Google, often
on GrapheneOS or CalyxOS. A feature that only works for Play installs is a Google-only
feature for an anti-Google audience. Meanwhile Health Connect is the ONLY system-level
option on Android - Google Fit's APIs stopped accepting developers in May 2024 and shut
down at the end of 2026 - so there is no second platform API to fall back to.
Choice: make reading EXPORTED FILES the primary import path. Every serious health app
exports (Apple Health XML, Samsung Health / Fitbit / Oura CSV, Google Fit via Takeout), and
PearPetal already has a document picker and a JSON importer for its own backups. Keep the
Health Connect work as a bonus for whoever does install from Play.
Alternatives: push a build to the existing Play closed-testing track to confirm the gate
(cheap, still leaves sideload users with nothing); Samsung Health SDK (Samsung-only, also
gated); Fitbit / Oura / Withings cloud APIs (accounts and servers, the opposite of this
app). iOS is unaffected either way - HealthKit has no equivalent store gate, so slice 3
stands as designed.
Consequences: file import needs no permissions, no vendor, and no network, so it works on
every store and every ROM and cannot be switched off by someone else's policy. It is more
parsing work and less platform-fighting. The merge rules already shipped (src/healthImport.js,
PR #113) are unchanged and serve both paths - gaps only, per-field provenance, idempotent by
date key - so nothing built so far is wasted. PR #114 (the Android plumbing) stays open
pending a decision on whether to keep it as the Play-only bonus.

## 2026-07-23 - Blind relay adopted as the off-LAN backstop; default ON with a toggle
Tier: T3 (proposal 2026-07-23-blind-relay). PR #95.
Context: PearPetal is phone-to-phone on BOTH of its connection paths - own-device
linking and partner sharing - so a pairing routinely puts two carrier-CGNAT
devices on opposite ends of a hole-punch, the hardest case there is. PearTune
measured ~12% punch success per attempt on real cellular; a user on a symmetric
NAT sits near 0%. Unlike PearTune (phone-to-host) and PearCircle (blind seeder),
PearPetal has NO always-on node anywhere in its design, so nothing else in the
system can rescue a failed punch.
Choice: pass `createSwarm` into `createGroupEngine` - the seam @peerloom/core
already exposes - so the one Hyperswarm is built with a `relayThrough` POLICY
FUNCTION pointing at the suite-shared, already-deployed relay node. Direct is
always tried first: Hyperswarm only sets `force` after `HOLEPUNCH_ABORTED` /
`HOLEPUNCH_DOUBLE_RANDOMIZED_NATS` / `REMOTE_NOT_HOLEPUNCHABLE`, and hyperdht's
`confirmDirectUpgrade` drops the relay again if a direct path later appears. A
function rather than a bare key so the user's toggle is read live per dial.
Default ON, with a device-local opt-out in Settings.
Two sub-decisions worth recording. FAIL-SAFE CACHE: relayThrough is synchronous
but the toggle lives in localDb, so the flag is cached in memory and hydrated at
swarm construction; until it lands the policy reads "unknown" as DO NOT RELAY.
Relaying for someone who opted out leaks metadata to us; not relaying for a few
hundred ms costs nothing, since the relay only ever engages after a punch has
already spent ~10s aborting. DEVICE-LOCAL, NOT SYNCED: the `network` record sits
beside `notifications` and is deliberately NOT projected to a partner nor synced
to the owner's other devices - which relay a phone needs is a property of the
network THAT phone is on.
Alternatives: build PearPetal its own relay (duplicate infrastructure for an
app-agnostic byte-forwarder); add relay support to @peerloom/core (a new API and
a suite-wide version bump when `createSwarm` already exists - deferred to the
rule of three, tracked in TODO); relay always instead of direct-first (burns a
relay dial and our bandwidth on every punchable peer); toggle default OFF (the
users who need this are exactly the ones least able to diagnose why sync hangs);
no relay at all (accept that some users simply cannot sync).
Consequences: a DELIBERATE, if small, widening of the metadata surface in an app
whose pitch is that nothing touches a server. The stream stays Noise-encrypted
end to end and the relay holds no key to it, so it carries ciphertext and can
observe only that two public keys are connected and how many bytes flow - never a
date, a symptom or a name. That is transient encrypted transit, not storage, and
the Settings copy says so in plain words rather than claiming zero knowledge.
Also: the relay is a shared single point owned by the PearTune-side deployment,
and PearPetal has no diagnostics screen, so an escalation is currently invisible
(both tracked in TODO). Rollback is one line - drop `createSwarm` from
`src/bare.js`, or null the baked key - and a dead relay degrades exactly to the
old behavior. Nothing on the wire changed, so already-shipped 1.0.2 peers
interoperate and in fact benefit: a peer that offers the relay gets it honored by
a stock peer that knows nothing about it.

## 2026-07-16 - Donations fully unhidden on iOS (About section + two-week nudge)
Tier: T0 (UI-local visibility gates; no wire, data model, or IPC change).
Context: the About donation section (blocker #7, 2026-07-08) and the two-week
nudge (blocker #8) both skipped iOS on the reading of App Store guideline 3.1.1
that external donation links are disallowed. 1.0.0 shipped that way and was
approved 2026-07-16 (`id6789721938`).
Choice: drop BOTH `isIOS()` gates, so iOS matches Android exactly. The `isIOS`
helper had no other callers and is deleted with them; `window.__pearPlatform` is
now unread by the UI. The donations link out via `shell:openUrl` to Lightning /
Strike / Buy Me a Coffee and unlock NO app functionality - the whole app is free
and every feature works without donating.
Alternatives: keep iOS hidden (status quo, zero review risk); About section only,
nudge still gated (the intermediate position held for one commit, e1cc3b5);
route iOS through StoreKit IAP (Apple's cut, new purchase surface, nothing to
"buy"); nonprofit exemption (PeerLoom LLC is not a nonprofit).
Consequences: a DELIBERATE acceptance of App Store review risk. The 3.1.1
exposure was flagged twice and Tim accepted it explicitly (2026-07-16), covering
both gates. The nudge is the sharper half: it is an
UNPROMPTED modal pushing an external donation link at a user who did not ask,
which is the shape reviewers object to most, whereas the About section only opens
when tapped. Apple's enforcement on free apps is inconsistent; a reviewer may
reject a future submission or, less likely, act against the live listing.
Rollback is restoring two one-line guards + the helper, so a rejection costs a
point release, not a redesign. If Apple objects, re-gate the nudge FIRST and keep
the About section - it is the cheaper concession and the likelier target.

## 2026-07-12 - Owner profile syncs across own devices; onboarding link path skips name
Tier: T2 (new record synced across the owner's own devices via the device-link
personal base; flag-gated, so inert until DEVICE_LINK_ENABLED). Extends the
approved device-link adoption (proposal 2026-07-12-adopt-device-link, #4b).
Context: onboarding collected name/photo BEFORE the track/view/link choice, so a
device that LINKED ended up with its own separate profile instead of the primary's.
Choice: the owner's person-profile (name + avatar pointer) is published onto the
personal base as device-link's built-in `identityProfile` record (key
`identityProfile`, unsigned - the personal base is already writer-bounded to the
owner's own devices). It replicates to their other devices; the mirror folds it
into localDb `profile` last-writer-wins by `updatedAt`. The avatar blob replicates
over the shared corestore (same as the partner-avatar path). `profile:set` syncs
it; `cycle:create` / migration seed the existing profile onto a fresh base.
Onboarding REORDERED: intro -> chooser -> (track/view -> name) / (link -> scan, NO
name), so a linked device inherits the primary's identity rather than minting its
own. Off the device-link flag, profile stays device-local (unchanged).
Alternatives: keep name-first + reset the linked device's profile on join (fragile:
the just-entered name has a newer updatedAt and would win LWW). Signing the
identityProfile (unnecessary - own-device-only, personal base is trust-bounded).
Consequences: partner-facing share:meta projection unchanged (partners still get
the owner-signed projection). Only cross-OWN-device sync is new.

## 2026-07-12 - Device linking primary method is QR generate + scan
Tier: T3 (part of the @peerloom/device-link adoption; proposal
`proposals/2026-07-12-adopt-device-link.md`).
Context: adopting `@peerloom/device-link` for the private base + own-device
linking replaces the old `link:join` (core `group:join`) flow, so we must pick
the primary way a user links a second device.
Choice: **QR-code generation + scanning is the PRIMARY flow.** The founder device
renders `dl.startPairing()`'s pair URL as a QR (reusing the existing `QrImage`);
the new device scans it with the camera (existing `ScannerView`) and calls
`dl.consumePairLink()`. Paste/copy-a-code stays only as a fallback.
Alternatives: paste-code primary (kept as fallback); NFC / deep link (not now).
Consequences: reuse PearPetal's existing WebView QR infra (`QrImage` +
`ScannerView` from the QR blocker) - no new native module. The onboarding /
settings "link a device" entry drives the QR flow first.

## 2026-07-10 - Viewers join shared bases client-only (swarm accumulation, mitigation A) - IMPLEMENTED
Tier: T3 (@peerloom/core swarm connectivity, suite-wide). Proposal
`proposals/2026-07-09-swarm-topic-accumulation.md`; review
`reviews/2026-07-10-viewer-client-only.md`.
Context: pairing slowed/stalled as a device accumulated bases (QR-pairing testing);
diagnosis = topic + connection PILE-UP (each persisted group rejoins its own topic
every boot; viewers redundantly announce the owner's topic; pairing multiplexes over
shared connections), NOT a topic collision. Fresh install resets it.
Choice (proposal mitigation A): `@peerloom/core` `joinTopic` gains a
`{ server, client }` option and `joinGroup` an `announce` flag (persisted, re-applied
on init), default `true` so device-linking + legacy records are unchanged. PearPetal's
`partner:join` passes `announce:false` so a partner (pure viewer) joins CLIENT-ONLY -
it only connects to the owner and no longer announces the owner's topic. `link:join`
(device linking) keeps the default (own devices stay mutually discoverable).
Alternatives / not done here: B (shed dead topics) is additive and already possible via
`share:remove`; C (announce back-off) deferred - it must keep one side discoverable; D
(Hyperswarm cap) NOT changed - the default `maxPeers=64` is already a sane total-
connection cap, and lowering it risks rejecting legit peers; A + shedding topics is the
real lever.
Consequences: additive optional `announce` field on the `groups:joined` row; fully
back-compatible (old owner announces -> new viewer connects; old viewers still work); no
wire/record-format break, no migration. Verify: core `npm test` green (43, incl. announce
flow-through + restart-persistence + the two-peer pairing gate); app `npm run verify`
green (86 + 3 bundles). Core change is `@peerloom/core` PR; PearList pairing smoke is the
suite adoption gate. On-device: fresh-install pairing already fast; the win is materially
fewer announced topics on a device holding many partner views.
## 2026-07-09 - Sharing ended (revoke tombstone) - IMPLEMENTED
Tier: T2 (new optional field on the owner-signed `share:meta` + a revoke-flow change;
NO privacy-boundary/crypto/admission change, fully back-compatible). Proposal
`proposals/2026-07-09-sharing-ended.md`.
Context: revoke destroyed the owner's shared base with no signal, so a partner saw
frozen data forever with no indication the share ended.
Choice (decisions with Tim 2026-07-09):
  - SOFT-CLOSE: `share:revoke` writes `revoked:true`+`revokedAt` into the owner-signed
    `share:meta` (inherits the owner-write-only apply gate - no apply change; uses a
    distinct `revoked` field, not `deleted`, to avoid the resurrection guard) and flags
    the local membership `revoked`, but KEEPS the base + swarm alive so the tombstone
    reaches an offline partner whenever they next reconnect. `refreshShares` /
    `refreshShareMeta` skip revoked memberships (frozen projection, and a later profile
    change can't un-revoke). New `share:remove` = the old hard teardown (destroyGroup),
    surfaced as owner "Remove permanently".
  - Partner UI: a calm "sharing ended" banner atop the (dimmed) last-known view with a
    Remove button; ViewerHome/Sharing cards show "Sharing ended"; polling stops.
  - No notification (passive on-open state, per 2026-07-09-notifications).
Alternatives: hard-destroy with a brief flush (rejected - misses an offline partner);
key rotation on revoke (out of scope - soft-close serves the same base with a frozen
projection, no new data exposed; a re-share still mints a fresh base).
Consequences: additive + back-compat (old peers ignore `revoked`); forward-only
(cannot unsend replicated blocks). A revoked base lingers until "Remove permanently"
(no ack channel since the base is owner-write-only; TTL deferred). Verify: `npm run
verify` green (85 tests incl. wire revoke-tombstone gate + soft-close method test +
share:remove + partner read; 3 bundles). ON-DEVICE VERIFIED 2026-07-09 (two-phone,
TCL owner Ada -> Pixel partner Leah, Full scope): join + live full sync, owner revoke
soft-closes to an "Ended" section, the partner shows the "sharing ended" banner over
dimmed last-known data LIVE (group:updated, no reload), and partner Remove + owner
Remove-permanently both clear.

## 2026-07-09 - To-self local notifications (v1) - IMPLEMENTED
Tier: T1 (device-local prefs feeding OS-scheduled local notifications over the
existing on-device prediction; NO wire change, no new Autobase row, nothing
crosses to a partner). Design proposal `proposals/2026-07-09-notifications.md`.
Context: notifications were an open "design decision to make before building"
(TODO). Resolved with Tim 2026-07-09.
Choice (four decisions):
  - v1 reminder set = period due (day-before + day-of) + fertile window / ovulation
    ONLY. No daily "log today", no BBT reminder (revisit later). Goal-aware
    (conceive leads with fertility; avoid uses a not-contraception caution;
    pregnant suppresses all; birth control suppresses the fertility reminders,
    matching the dial/summary) and confidence-gated (nothing while confidence is
    none/low - never nag on a guess).
  - Discretion is USER-CONFIGURABLE: descriptive by default, a "Discreet" toggle
    swaps every notification to neutral wording ("PearPetal") so a lock-screen
    glance reveals nothing. This is the app-specific call (PearPetal is
    deliberately discreet on a home screen); a generic reminder feature would skip
    it.
  - OPT-IN: default OFF; the OS permission prompt fires only when the user turns
    it on (Settings today; folds into the guided-onboarding blocker for first-run
    surfacing).
  - Partner notifications: passive "sharing ended" only, DEFERRED to a separate
    T2 proposal (revoke writes no signal today; needs a tombstone). NOT in this
    change.
Architecture: the WORKLET owns the prefs (`notifications` localDb row, like
`prefs`) and the pure, goal/confidence/BC/discreet event computation
(`src/notifications.js` -> `notifications:schedule`). The RN shell is a thin
scheduler: it fetches the events and hands them to expo-notifications (one-off
DATE triggers), which the OS delivers even when the app is closed - so NO
background execution is needed for to-self reminders. The shell reschedules on
boot + every app foreground; the UI also fires `shell:notifications:sync` after
any prediction-changing mutation (day/period/prefs/import/link). Ids are prefixed
`pp:` so only PearPetal's notifications are cancelled on a reschedule.
Alternatives: react-to-peer immediate notifications (PearList's model - wrong
shape here; cycle events are future-dated); on-by-default (rejected - too
presumptuous for a sensitive health app); neutral-always or descriptive-always
wording (rejected in favour of the user toggle).
Compat: additive, device-local, no migration; a device with no `notifications`
row defaults to disabled. Verify: `npm run verify` green (83 tests incl. 15
pure-event tests + 3 method tests + 3 bundles). ON-DEVICE VERIFIED on the TCL
(seeded ovulation=today, medium confidence): opt-in shows the OS prompt + grant
persists; AlarmManager schedules the right dates at the chosen time across a
2-cycle horizon; reminders FIRE while backgrounded with both descriptive
("Ovulation predicted") and discreet ("PearPetal") content; changing the time
reschedules; disabling cancels every alarm (18 -> 0). One on-device fix: scheduled
(DATE-trigger) notifications need `channelId` on the TRIGGER (not just content) or
Android routes them to expo's fallback channel - confirmed the fix lands them on the
custom "reminders" channel.

## 2026-07-09 - Shared-base addWriter gating (per-person shares Part B) - IMPLEMENTED
Tier: T3 (writer admission / pairing; @peerloom/core, suite-wide).
Context: on a shared base the joiner is an Autobase writer, and a writer can
addWriter - so a partner could admit a third party to the owner's projection,
making Part A's "Shared with Ada" untrustworthy. See proposal 2026-07-09-addwriter-gating.
Choice: two OPTIONAL @peerloom/core engine hooks (default = legacy behaviour, so
PearList/PearGuard/PearCircle are untouched):
  - mintAddWriter (append side): the owner signs an admission bound to the joiner's
    writer key + groupId; a partner mints null (never admits).
  - authorizeWriter (apply side, deterministic): a shared-base addWriter is honoured
    only if signed by share:meta.ownerPubkey over that exact key+group.
PearPetal wires both in `src/admission.js`. The PRIVATE base has no share:meta, so
both hooks fall through to legacy - own-device linking is unchanged.
Alternatives: owner-only-online admission (breaks async) rejected; capped/single-use
invite (proposal Option B) rejected in favour of the signature (works offline-owner
since the owner is the one online during pairing anyway).
Consequences: this is the capability approach from the proposal (Option C), simplified
because the owner IS the admitting writer during pairing, so it signs the joiner's key
directly (no pre-minted invite token). **Enforced with no back-compat/grandfather path
because PearPetal is PRE-RELEASE** (no external peers; wipe test installs). A shipped app
would gate this behind a flag + migration. Verify: core two-peer tests (apply-veto blocks
writing not reading; mint-null declines) + PearPetal admission unit tests (owner-signed
honoured; partner self-sign / unsigned / replayed-key / wrong-group all rejected).

## 2026-07-09 - Per-person shares (who joined)
Tier: T3 (new shared-base row type on the consent/pairing surface).
Context: two shares of the same scope were indistinguishable ("Phase" / "Phase").
The owner wants to see WHO joined a share, not just its scope.
Choice: a JOINER self-publishes a `member:{pubkey}` identity row into the shared
base (display name; self-signed, key must equal signer - like `device:{pubkey}` on
the private base). The owner reads `member:*` to render "Shared with Ada". Projection
rows stay strictly owner-write-only. See `proposals/2026-07-09-per-person-shares.md`.
Alternatives: keep bearer links + owner-named labels/fingerprints (rejected - Tim
chose per-person); put joiner identity in `share:meta` (rejected - that row is
owner-only by design).
Consequences: **Part A only** ships here (identity display, PearPetal-only, additive,
back-compatible - old peers ignore `member:`). The joiner name is SELF-ATTESTED until
**Part B** - `@peerloom/core` addWriter gating so a partner cannot admit a third party
- which is a separate suite-wide proposal (still the deferred "Shared-base addWriter
gating" security item). Joiner AVATAR is also deferred (needs cross-base blob
replication check); the UI shows an initials avatar meanwhile.

## 2026-07-08 - Monthly calendar view (Stardust blocker #13)
Tier: T1 (new owner UI over existing on-device prediction; NO wire change; the
Dial/Month preference is device-local in localStorage).
Context: the dial is "today at a glance"; users also want to see the whole month.
Choice: a Dial/Month toggle on the Cycle screen. Month renders `MonthCalendar` - a
month grid (nav + weekday header + legend) color-coded period / fertile / ovulation /
logged. Predicted marks are a pure `projectCalendar(pred, start, end)` in
prediction.js that repeats the current-cycle pattern by cycle length: PERIOD is
projected forward only (past periods come from the actual log, which is
authoritative), fertile + ovulation both ways, and birth control suppresses fertile /
ovulation (matching the dial + summary). Tap a past/today cell to select it for the
day editor; future days are dimmed and non-tappable; the recent-days list is hidden in
Month mode. Reused the existing prediction (via cycle:prediction, now also returning
periodLen) - no new IPC.
Alternatives: a full server-style multi-cycle model (overkill); showing only the
current cycle (too sparse when navigating months).
Consequences: verify green (47 tests + 3 bundles; new projectCalendar tests);
verified on the TCL. Deferred: a scoped calendar in the partner view.

## 2026-07-08 - Health conditions + birth-control toggle (Stardust blocker #12)
Tier: T1 (device-local prefs feeding on-device prediction; NO wire change - the
condition/BC flags are never written into the shared projection).
Context: cycle length/period/luteal prefs existed; nothing captured health context
that changes how predictions should read.
Choice: add `prefs.conditions` (whitelisted set: pcos / endometriosis / irregular /
thyroid) + `prefs.birthControl` (bool). In prediction.js a tracked condition sets
`uncertain`, which widens the fertile window (+2 days pre / +1 post) and caps
confidence below `high`; `birthControl` is passed through as a flag. The UI adds a
"Health & birth control" Settings card (condition chips + a switch) and, in the cycle
summary, HIDES the fertile-window + ovulation rows and the dial's fertile arc when on
BC (ovulation is usually suppressed, so that framing misleads), swapping in a soften
note; a tracked condition shows a wider-estimate caveat.
Privacy: conditions + BC are device-local and NOT projected to a partner (not added
to writeProjection); the widened fertile-window DATES do flow to a partner via the
existing projection (they are just dates, not the condition).
Consequences: verify green (45 tests + 3 bundles; new prediction tests for widening,
confidence cap, and the BC flag); verified on the TCL.
Review follow-ups (same PR): (a) each selected condition shows an inline explainer
(what it is + how it shifts the estimate); (b) the cycle-summary uncertainty hint is
now specific ("Your fertile window is estimated to be wider than normal due to your
tracked conditions") with "tracked conditions" a link that opens Settings and scrolls
to the health section (App `settingsAnchor` -> CycleSettings `scrollTo` ->
`scrollIntoView('#health-section')`).

## 2026-07-08 - One canonical "not medical advice" disclaimer
Tier: T0 (copy only).
Context: "not medical advice" was repeated across the cycle summary, pregnancy view,
and pregnancy setup - noisy and easy to miss the one that matters.
Choice: put ONE prominent disclaimer on the About page (not a medical device / not
medical advice / not contraception) and drop the generic tag elsewhere, KEEPING the
actionable contextual notes at their point of use ("Follow your provider's dates",
"Your provider's dating is what counts", and the "not contraception" caveats on the
avoid goal). Net: one authoritative disclaimer, less repetition, safety-critical
context preserved where a specific claim is made.

## 2026-07-08 - Pregnancy mode + goal-driven tone (Stardust blocker #11)
Tier: T1 (new feature inside the existing device-local prefs + IPC surface; NO wire
change - pregnancy is owner-only, never projected to a partner).
Context: `goal` existed (track / conceive / avoid) but did nothing beyond a label;
no pregnancy support.
Choice: add a `pregnant` goal + `prefs.pregnancy = { lmp?, dueDate? }` (device-local).
A pure `pregnancyProjection(prefs, today)` in prediction.js derives weeks/days,
trimester, due date (LMP + 280d, or LMP from due date), countdown, and progress;
surfaced via `cycle:prediction` (which now also returns `goal`). When active the UI
swaps the cycle summary for `PregnancyView` + a `PregnancyDial` (the flower blooms
across ~40 weeks, trimester ticks at 14/28); day-logging stays. Goal also tints the
cycle summary (conceive -> fertile row highlighted; avoid -> loud not-contraception
caveat). Pregnancy is deliberately NOT shared with partners in v1 (sensitive; the
shared projection stays cycle-based).
Alternatives: sharing a pregnancy state with a partner (deferred - needs its own
consent decision); a full gestational calendar (that is blocker #13's calendar).
Consequences: verify green (43 tests + 3 bundles; new pregnancyProjection tests);
on-device full-flow verified (TCL). Onboarding surfacing of the goal folds into #10.

## 2026-07-08 - User profile (name + avatar) implemented
Tier: T2 (implements the approved proposal `proposals/2026-07-08-user-profile.md`).
Context: partner views said "A partner"; owners had no identity.
Choice: device-local `profile` localDb row { displayName, avatarBlob?, avatarHash?,
avatarType?, updatedAt } (distinct from `deviceProfile.label`). Avatar bytes go in
the core blob store (`ctx.blobs`), the row keeps only a `{key,id}` pointer + hash +
type; deduped by content hash via `blobref:{hash}`. Name + avatar are projected into
the existing owner-signed `share:meta` (new OPTIONAL fields) so they inherit the
owner-write-only apply gate with no new apply branch, and replicate to the partner
over the shared base with NO `@peerloom/core` change (the blob core is in the shared
corestore that `store.replicate` serves). `partner:view`/`partner:list` return
`ownerName` + `ownerAvatar`; the UI shows "{name}'s cycle" + avatar in PartnerView,
Sharing, and ViewerHome. Stills downscale to 256px client-side; animated GIF/WebP
kept RAW (never re-encoded, else a single frame). `partner:view` resolves the avatar
NON-BLOCKING (cached + background fetch, `ownerHasAvatar` flag) so the name/phase are
never gated on the up-to-8.5s blob fetch; PartnerView keeps polling until the avatar
blob lands, then it pops in.
Open-question resolutions (per proposal, all Tim-approved 2026-07-08):
- Q1 blob-core key is device-global -> a partner's avatar pointer grants read to all
  blobs on it; ACCEPTED for v1 (avatar-only). Revisit if blobs ever hold private media.
- Q2 identity shared on ALL scopes incl. phase (it is who, not what).
- Q3 size cap 2MB + 256px still downscale for STATIC images; animated GIF/WebP are
  kept RAW (never re-encoded) so the animation survives, hence the 2MB cap (was
  512KB in the proposal - raised to allow animated avatars, matching PearList).
- Q4 keep `profile` separate from `deviceProfile.label`.
Compat: additive optional fields, no migration/version bump; old<->new peers still
talk (old ignores the fields, new falls back to "A partner"). Existing shares upgrade
on the next `share:meta` write (fanned out by `profile:set`). Forward-only.
Verify: `npm run verify` green (40 tests incl. new wire + profile tests + 3 bundles).
On-device (TCL): profile card renders, name saves + persists, initial-fallback avatar.

## 2026-07-08 - Two-week donation nudge (release blocker #8)
Tier: T0 (device-local reminder; no wire, data model, or cross-peer effect).
Context: the suite shows a one-time gentle donation nudge after ~2 weeks of use.
PearPetal shipped the About-page donation flow (blocker #7) but not the nudge.
Choices:
- Port PearList's pattern verbatim: two device-local methods on `ctx.localDb`.
  `donation:status` lazily seeds `{ firstUseAt, shown }` on first call and returns
  `due = !shown && (now - firstUseAt >= 14 days)`; `donation:dismiss` sets
  `shown = true`. The row NEVER crosses the wire (localDb, not an Autobase).
- UI: `DonationReminderModal` (styled to PearPetal - Manrope, suite `Btn`s), shown
  once when the owner is set up. The effect skips iOS (App Store 3.1.1, matching the
  About page) and marks it shown the moment it surfaces, so it never nags twice.
  "Support development" routes to the About screen's donation section; "Maybe later"
  and "Already donated" just dismiss.
Verify: `npm run verify` green (34 tests incl. 2 new donation-reminder tests + 3
bundles). On-device on the Pixel 9: modal renders, "Support development" -> About,
dismiss paths work (forced open for the shot, then reverted).

## 2026-07-08 - Phosphor icons + Manrope font (suite UI consistency)
Tier: T0 (cosmetic / UI-only; no wire, data model, or IPC change).
Context: PearPetal used the system font stack and label-only nav / a text `›`
caret, out of step with PearList and PearGuard, which use Manrope and
`@phosphor-icons/react`.
Choices:
- Font: adopt Manrope, embedded via `src/ui/fonts.js` (copied verbatim from
  PearList, self-contained `FONT_CSS` with weights 300/400/500). `theme.js` sets
  `FONT` to Manrope, base body/input weight 300 (was 400), and injects `FONT_CSS`
  ahead of the theme vars. One central change flows to every screen.
- Icons: add `@phosphor-icons/react` (esbuild tree-shakes to the used glyphs, same
  as PearList). Bottom-nav tabs gain real glyphs - Cycle=`Flower`, Share=
  `ShareNetwork`, Settings=`Gear`, About=`Info` - filled (`weight='fill'`) when
  active. The About accordion caret and the partner drill-in rows use `CaretRight`
  (rotates 90deg on expand), replacing the text `›`.
Verify: `npm run verify` green (32 tests + 3 bundles). On-device on the Pixel 9 +
TCL across Cycle / Share / Settings / About: font unified, nav glyphs render,
active-tab fill + accent, caret rotates on expand.

## 2026-07-07 - Invite/share codes as universal-link URLs (release blocker #2)
Tier: T1 (invite PRESENTATION + deep-link routing; the invite payload/pairing is
unchanged - implements the URL format already approved in the v1 wire protocol).
Context: invites were shown/copied as a raw base64 blob. The approved wire protocol
specifies universal-link URLs under `/petal/` on `peerloomllc.com` (matching the
suite), the foundation for web invite handling + QR (blocker #3).
Choices:
- Wrap the engine's base64 invite blob in a URL with the blob in the `#fragment`:
  device link -> `https://peerloomllc.com/petal/link#<blob>`, partner share ->
  `.../petal/join#<blob>`. The fragment NEVER reaches peerloomllc.com's server (it is
  the secret that grants access); the server only ever needs a static landing page.
- Two paths encode the KIND: `/link` = add this device to your own cycle, `/join` =
  view a partner's shared cycle. A deep link routes by path (isLinkInvite -> link:join
  vs partner:join); a manual paste already knows the mode from the onboarding choice.
- `parseInvite()` accepts any shape (URL #fragment, `?i=` query, after the path, or a
  BARE blob) so old raw codes and hand-typed blobs still work - backwards compatible.
- Added Android intent filters for `/join` (pear) + `/petal/join` (https) so partner
  share links open the app too (only `/link` was registered before).
- GOTCHA (expo-router): a deep link whose path is a file-route miss (`/link`, `/join`)
  renders expo-router's "Unmatched Route" page and never reaches the shell's Linking
  handler. Fix = tiny landing routes `app/link.tsx` + `app/join.tsx` + `app/+not-found.tsx`
  (the https `/petal/*` paths), each just `<Redirect href='/' />`, so expo-router bounces
  back to the shell where `app/index.tsx`'s Linking listeners parse the invite. Confirmed
  on-device: cold-start `pear://pearpetal/link#...` lands on main + toasts the `link:join`
  error ("already tracking a cycle"), proving the full path + routing. Suite pattern (cf.
  pearlist app/join.tsx + +not-found.tsx).
Consequences: UI-only + manifest (`app.json`); no wire/payload change; `npm run verify`
green (32 tests + 3 bundles); parse/URL round-trip + link-vs-join routing checked for
all shapes. iOS universal-link OPENING still needs the website apple-app-site-
association + associatedDomains (website-side, separate) - the pear:// scheme + paste
flow work now regardless. Copy buttons relabeled "Copy link". Foundation for QR (#3).

## 2026-07-07 - iOS Local Network prompt module (release blocker #1)
Tier: T1 (device-local permission trigger; no wire / IPC / topic change)
Context: on the 2026-07-07 cross-platform hardware verify, iOS never prompted for
Local Network (no toggle under Settings > PearPetal > Local Network), so same-WiFi
partner + own-device sync could not take the direct LAN path - it only completed
after a manual view re-entry that fell back to the slow DHT relay. iOS only surfaces
the LN prompt the first time an app actually touches the LAN, and modern Hyperswarm
(hyperdht, DHT + UDP holepunch, no Bonjour) never attempts a direct same-subnet
connect on first launch, so the prompt never fires. This is the exact issue PearList
already solved (see pearlist/modules/local-network, PR #21).
Choice: port PearList's iOS-only Expo local module verbatim, renamed for PearPetal
(`modules/local-network`, service type `_pearpetallan._tcp`, queue
`com.pearpetal.localnetwork`, advertised name "PearPetal"). On boot,
`app/index.tsx` calls `requestLocalNetworkPermission()` fire-and-forget (no-op off
iOS via `requireOptionalNativeModule`); the Swift module advertises + browses a
throwaway Bonjour service via the Network framework, which makes iOS evaluate LAN
access and show the prompt, then tears the probe down after ~8s. `app.json` gains
`ios.infoPlist.NSLocalNetworkUsageDescription` + `NSBonjourServices`
(`_hyperswarm._udp`, `_pearpetallan._tcp`); `ios/` regenerated via `expo prebuild`
so Info.plist carries them (ios/ is gitignored, source of truth is app.json).
Alternatives: none seriously - this is the proven suite pattern. Bonjour/mDNS as an
actual discovery transport was out of scope (the probe is throwaway).
Consequences: on PearList this also cut cold first-connect from ~112-147s to ~3.4s
(the same-WiFi holepunch was blocked on the pending LN permission), so expect the
same speedup here. Autolinking confirmed (`expo-modules-autolinking resolve
--platform apple` lists pod `LocalNetwork` -> `LocalNetworkModule`). Still needs
on-hardware confirmation (iPhone shows + user grants the prompt; partner sync takes
the LAN path). LIKELY SUITE-WIDE precedent: PearCircle will want the same module.

## 2026-07-07 - iOS cross-platform bring-up + native-addon-mismatch fix
Tier: T2 (build/dependency + a shared @peerloom/core touch; no wire change)
Context: first time PearPetal's iOS worklet engine actually ran. Engine `init()`
threw `AddonError: ADDON_NOT_FOUND` (rocksdb-native, then bare-fs) so no method
worked; masked because the RN shell's `callRaw('init')` never rejected on an error
response, so the UI loaded over a dead engine. Root cause: `@peerloom/core` is a
`file:`-symlinked dep whose OWN nested `node_modules` (from core's standalone
install) carries a slightly different native-addon version set than the app's
top-level (rocksdb-native 3.17.0 vs 3.17.2, bare-fs 4.7.2 vs 4.7.3, ...). bare-pack
resolves core's requires INTO that nested tree and bundles those versions, while the
iOS build links the app's TOP-LEVEL frameworks; iOS matches addon frameworks by
EXACT version, so it can't find them. Android's `--linked` bundling tolerated it,
which is why it was never caught (prior iOS tests only reached "app launches").
Likely SUITE-WIDE (PearList / PearCircle would hit it once their iOS engines run).
Choices:
- Fix by PINNING core's mismatched native addons to the app's top-level versions via
  `overrides` in `@peerloom/core`'s package.json (`rocksdb-native` 3.17.2, `bare-fs`
  4.7.3). So whether bare-pack bundles core's nested copy or the app's, the framework
  VERSION matches what iOS links. Core keeps its node_modules (its `npm test` and the
  app's Node-run unit tests both still resolve @peerloom/core -> sodium-universal etc.).
  (An earlier attempt moved `peerloom-core/node_modules` aside; rejected because it
  breaks Node-run test resolution for both core AND the app - only bare-pack's
  symlink-logical resolution tolerates it.)
- Added `npm install` on the Mac to `ios-dev-install.sh` so the Mac's LINKED frameworks
  match the dev-host-built bundle's versions (the Mac's rsynced core has no node_modules,
  so it resolves to top-level; the install pins top-level to the lockfile).
- Surface init failures instead of swallowing them: `app/index.tsx` now shows an
  "Engine failed to start" page (and writes `Documents/init-error.txt`) on init
  error; `@peerloom/core` `engine.js` dispatch includes `err.stack` in error
  responses. Kept (genuine improvements over a silently-dead UI).
- iOS build/install workflow: build + archive on the Mac mini, then install from the
  Linux dev box via `ideviceinstaller` over USB (devicectl install fails
  "Authorization required" over the wireless CoreDevice link). See
  `scripts/ios-dev-install.sh`.
Consequences: Android<->iOS cross-platform partner sync VERIFIED on hardware (iPhone
SE iOS 26.4.2 partner <- TCL Android owner, full scope). Verify green (tests + 3
bundles); bundle references the aligned addon versions. TRADE-OFF: the pins must be
kept in lockstep with each app's top-level versions until a proper fix. DURABILITY
FOLLOW-UP (TODO dev-infra): a workspace/hoist setup or dropping core's holepunch
devDeps so versions can't drift. Also surfaced: iOS never prompts for Local Network,
so the LAN peer path is blocked until manually re-entered - the iOS Local Network
prompt module (port from PearList) is now a confirmed v1 release blocker.

## 2026-07-07 - JSON export / import (slice 4)
Tier: T1 (device-local backup/migration; no wire change)
Context: implement the recovery escape hatch resolved at approval (open-Q1): a
plain JSON export/import, no encryption wrapper, no cloud.
Choices:
- `export:data` returns a plain JSON object of the user's data only: day entries
  + period spans + prefs. NO identity/secret keys and NO internal fields (sig,
  pubkey, updatedAt, createdBy) - just what the user entered. So the file is
  portable and carries no device secret.
- `import:data` writes the entries into this device's private base, CREATING one
  if the device has none (the all-devices-lost recovery case). Entries are
  re-signed by the importing device; on a date collision the imported entry wins
  (fresh timestamp). Rejects a file whose `app` !== 'pearpetal'.
- Delivery is shell-mediated on device (`shell:export` writes a file + opens the
  share sheet via expo-sharing; `shell:import` uses expo-document-picker), and
  falls back to a browser Blob download / file input in the WebView preview. The
  worklet only ever produces/consumes the JSON; it never touches the filesystem.
- No encryption wrapper by explicit decision (open-Q1): the plaintext file is the
  user's to store and protect; the UI states this. An optional "encrypt this
  export" is an additive future change, not a redesign.
Consequences: the export doubles as a migration path between devices. Verify:
`npm run verify` green (32 tests); a two-engine smoke test proves the round trip -
export from one device, import onto a FRESH device (new identity), and the log +
prediction + prefs all reconstruct; a non-PearPetal file is rejected. Adds
expo-sharing + expo-document-picker deps (native, exercised on hardware).

## 2026-07-07 - Flower picker: real species for the dial (slice 6)
Tier: T1 (device-local display pref; no wire/data change)
Context: the slice-5 dial was a generic parametric rosette, not a real flower. Add
a choice of real species as a setting.
Choices:
- Each species is a parametric petal PROFILE plugged into the same furl-and-bloom
  engine (`src/ui/flowers.js`): a shape function (round / broad / pointed /
  heart-notched), one or more radial layers (count + size + offset), and a
  signature hue. Not images - so every flower animates identically across the
  cycle and stays crisp at any size.
- COLOR still follows the phase (crimson closed -> the species' rose open), tinted
  per species. This is the deliberate call from the earlier discussion (option 1):
  vary SHAPE, keep the phase color-encoding, and curate species in the warm
  pink-red family so their natural hues are compatible. Rejected: letting each
  flower wear fully natural colors (would drop the phase-as-color signal).
- v1 set: rose, cherry blossom (sakura), lotus, poppy, dahlia. Chosen for
  distinct silhouettes AND cycle/femininity symbolism.
- Stored as device-local `prefs.flower` (default rose), validated against the
  species set on both sides. Never crosses the wire. Backend keeps a duplicated
  key set in `petalMethods.js` in sync with `flowers.js` (noted in code).
Consequences: `flowers.js` is CommonJS so it is both unit-testable under node and
importable by the ESM UI via esbuild interop. Picker lives in cycle-settings with
live thumbnails (`FlowerThumb`). Verify: `npm run verify` green (32 tests, incl.
per-species petal validity + bloom-growth + fallback). Interactive preview updated
with a species selector.

## 2026-07-06 - Petal-dial UI (slice 5)
Tier: T1 (presentation; no wire or data change)
Context: build the signature visual the whole product/name rests on (DECISIONS
2026-07-06 naming entry): an interactive petal dial that furls and blooms across
the cycle.
Choices:
- The flower's petals RE-GEOMETRY with cycle position (petal path length/width
  recompute), not just scale - furled at menstruation, full bloom at ovulation,
  closing toward the next period. Bloom is a curve peaking at the predicted
  ovulation day, so the dial literally encodes the phase.
- Driven entirely by the existing on-device projection (`cycle:prediction`):
  dayOfCycle + cycleLen + predicted ovulation position. No new data, no wire
  change - the slice-3 prediction is the single source. `phase:current`'s four
  values map to the four bloom states as the naming decision intended.
- A ring around the flower is the cycle calendar: a red menstrual arc, a rose
  fertile arc, day ticks, and a lilac "today" marker.
- Design guardrail honored (DECISIONS naming entry): botanical GEOMETRY, muted
  app palette, bloom-in on mount, reduced-motion respected - deliberately NOT the
  pink-cursive period-app cliche. Pure SVG, no deps (`src/ui/PetalDial.jsx`).
- Not-known state shows a furled bud + "Learning your cycle", so the dial is the
  hero from first launch.
Alternatives: scale-only bloom (rejected - reads as a small flower, not a bud);
a separate decorative graphic unrelated to the data (rejected - the dial must be
truthful, driven by the real projection).
Consequences: the dial replaces the plain slice-3 summary header as the main-
screen hero; stats + settings sit below it. An interactive standalone preview was
built to design/verify the visuals. Verify: `npm run verify` green (28 tests +
bundles); the dial is pure presentation over already-tested prediction.

## 2026-07-06 - Local prediction refinement + owner-facing prediction (slice 3)
Tier: T1 (app logic; no wire change - prediction is computed, never stored)
Context: slice-2 shipped a basic calendar projection, and predictions were only
visible to a partner (the owner never saw their own). Refine the algorithm and
surface it to the owner.
Choices:
- Cycle length = MEDIAN of the last up-to-6 usable gaps (robust to the odd
  irregular cycle), not the mean. Falls back to a user pref, then 28.
- Ovulation = BBT-confirmed when a sustained thermal shift is detected this cycle
  (day before the first sustained rise of >=0.2C over a 6-day baseline), else the
  calendar estimate (next period - luteal length). `ovulationSource` says which.
- `confidence` (none/low/medium/high): high when BBT-confirmed OR >=3 tight
  cycles; medium with some history; low on a single start with defaults.
- Device-local `prefs` (avgCycleLength / avgPeriodLength / lutealLength / goal),
  clamped to sane bounds, feed prediction before enough history exists. Changing
  prefs refreshes any partner projections.
- New `cycle:prediction` method computes the projection on demand from the
  private log and returns it to the owner's UI. It is NEVER written to the
  private base - consistent with open-Q2 (predictions never cross the private
  wire; a freshly linked device recomputes and shows "Learning your cycle" until
  it has data).
Alternatives: mean cycle length (rejected - one long/irregular cycle skews it);
writing predictions to the private base for instant cross-device display
(rejected again per open-Q2 - recompute on device instead).
Consequences: `src/prediction.js` is the single pure source of the projection,
used by both the owner UI (`cycle:prediction`) and the partner projection
(`refreshShares`). Not medical/contraception grade - the UI states this. Verify:
28 unit tests (median, BBT override, luteal/cycle prefs, confidence, irregular
handling) + smoke test for cycle:prediction + prefs persistence/clamping.

## 2026-07-06 - Partner shared base (slice 2)
Tier: T3 (new base kind, sharing/consent surface)
Context: implement the per-partner SHARED base from the proposal - a separate
Autobase carrying an owner-written, consent-scoped projection the partner only
reads.
Choices:
- Owner-write-only is enforced in apply by SIGNATURE, not by ACL: `share:meta`
  records the owner pubkey (first-writer claims it, must name itself), and every
  other shared row (`phase:current`, `predict:current`, `summary:{date}`) is
  accepted only if signed by that owner. A partner-signed row is dropped. This is
  what makes the partner read-only (`rowSharedDecision` in `src/petalWire.js`).
- The partner IS admitted as an Autobase writer (the engine's normal pairing) so
  their identity is bound; apply just rejects their writes. Accepted per proposal.
- Scope gates at the WRITER: the owner writes only the fields a scope permits
  (`phase` -> phase + next-period date; `fertility` -> + fertile window; `full` ->
  + redacted per-day summary with a fixed symptom whitelist, never notes/BBT/
  intimacy). The partner structurally cannot receive more than was written.
- The share invite grants ONLY the shared base; it never carries the private base
  or its key. Distinct base, distinct encryption key.
- `refreshShares` recomputes + rewrites the projection after any private-log
  change, so partners stay current.
KNOWN LIMITATIONS (v1, noted honestly, deferred):
- Because the partner is a real writer, they could append an `addWriter` op to
  admit a third party to the SHARED base (the engine processes addWriter from any
  writer). That third party would see only the already-consented projection, not
  the private log, so the leak is bounded - but it is a real gap. Closing it needs
  apply-level addWriter gating in `@peerloom/core` (a core change), out of slice
  scope. Tracked in TODO.
- Prediction on the shared base is a DELIBERATE, CONSENTED exception to the
  open-Q2 rule "predictions never cross the wire": that rule governs the PRIVATE
  base (no prediction replication among your own devices). Sharing predicted dates
  with a partner is the whole point of the fertility scope. Documented so the two
  are not read as contradictory.
- The projection algorithm (`src/prediction.js`) is a basic calendar estimate;
  the real prediction slice refines it.
Consequences: a device now holds several bases (private / shared-out / shared-in),
tagged by `kind` in `groups:joined`; `privateMembership` filters to the private
one. Verify: 24 unit tests (incl. owner-write-only + prediction) + a one-device
owner-side smoke test proving scope gating and the redaction boundary. Real
cross-device partner replication rides the same pairing as device linking and is
still to be exercised on hardware.

## 2026-07-06 - Private base is date-keyed, not per-writer (slice 1)
Tier: T3 (wire schema; amends the approved proposal before any peer ships)
Context: building slice 1 (scaffold + private base + device linking) surfaced that
the approved spec's `day:{pubkey}:{yyyymmdd}` per-writer keyspace is wrong for the
private base. That keyspace is the PearCircle multi-PERSON pattern (writers must
not overwrite each other). On the private base every device is the SAME person, so
per-writer keying produces a separate divergent row per device for the same day,
which the UI would have to merge - the opposite of what you want.
Choice: key `day:` and `period:` by DATE (`day:{yyyymmdd}`), shared across the
owner's own devices, resolved last-writer-wins (deterministic sig tie-break). The
author pubkey is still in the value and proven by the signature. `device:{pubkey}`
stays per-writer keyed (a device may write only its own roster row). Dropped the
`owner` singleton for slice 1 (roster suffices; admission is physical/device-to-
device). Implemented in `src/petalWire.js`; proposal §4 amended to match.
Alternatives: keep per-writer + merge divergent per-device rows in the UI
(rejected - complexity with no benefit when it is all one person); CRDT text merge
for notes (rejected - overkill for v1, LWW is fine for a personal log).
Consequences: partner SHARED base (later slice) keeps owner-write-only semantics
independently; this change is private-base only. v1 is still the floor (no peers
shipped). Unit tests in `test/petalWire.test.js` cover the shared-LWW + per-writer
device rules; a one-device method smoke test exercises the full write/read path.

## 2026-07-06 - Wire protocol v1 approved + open questions resolved
Tier: T3
Context: `proposals/2026-07-06-wire-protocol.md` reached approval (Tim committed it
into the new `pearpetal` repo). Its six open questions needed v1 answers.
Choice (all v1):
  1. Recovery: plain JSON export/import - the full log written to a local JSON
     file on the device (Downloads/Files), importable back. On-demand, never
     automatic, never uploaded, no encryption wrapper (the user owns and protects
     the file, like a manual backup). No cloud/seeder ever. ≥2 linked devices are
     the primary backup; the export doubles as manual migration.
  2. Predictions: never written to any base; recomputed on-device from the log so
     prediction data never crosses the wire. New device shows a brief "computing…".
  3. `full`-scope symptom whitelist (fixed, coarse, non-clinical): cramps,
     headache, fatigue, bloating, tender-breasts, nausea, backache, acne,
     mood-low, mood-irritable, energy-high, libido-high. Notes/BBT/intimacy and
     any off-list tag are never projected. Versioned constant; widening is
     additive v1.x.
  4. Multi-partner: v1 single-partner (keyspace permits N; deferral not preclusion).
  5. Two-way couples mode: v2 (v1 partner read-only; a v2 mutual base is additive).
  6. Block-encryption: always-on, no toggle, both bases from day one; no legacy
     unencrypted tier.
Alternatives: cloud/seeder backup (rejected - breaks the no-server pitch);
replicating predictions for instant display on new devices (rejected - puts
derived sensitive data on the wire for a cosmetic gain); open-ended symptom
projection (rejected - unauditable redaction boundary).
Consequences: implementation must provide the JSON export/import path, an on-device
recompute with a "computing…" state, and enforce the symptom whitelist in the
projection writer (with an apply-branch test asserting off-list tags never appear
in `summary:`). App remains pre-scaffold; these lock v1 before code starts.

## 2026-07-06 - App name = PearPetal (DECIDED)
Tier: T0 (branding, no wire effect)
Context: menstrual / fertility tracker in the Pear* suite. Category rewards a
discreet home-screen name (many users do not want an obvious period app on
screen) over a literal one. Placeholder in APP-IDEAS.md was "PearPetal".
Choice: **PearPetal**. Rationale:
  - "Flowers" is a genuine historical euphemism for menstruation (Middle English
    / Victorian "her flowers" = menses), so the flowering wordplay points right
    at the subject rather than being merely decorative.
  - Discreet and soft on the home screen, which suits the sensitive category.
  - Enables the signature UI (below), which the name reinforces.
Signature UI intent: an interactive **petal dial** modeled on Stardust's
interactive moon-phase dial, but floral instead of celestial. A ring of petals
that furls and blooms across the cycle, tap a petal to open that day's log. It
maps directly onto the wire protocol's four-value `phase:current`:
  - menstrual = petals furled (deep red)
  - follicular = budding / opening
  - fertile / ovulation = full bloom
  - luteal = fading, petals closing
So the dial needs zero protocol change (see `proposals/2026-07-06-wire-protocol.md`).
Design guardrail: keep the metaphor floral but the EXECUTION restrained and
modern (botanical geometry, muted palette, NOT the pink-and-cursive period-app
cliche). The floral-cliche blend-in is the main risk; a clean adult aesthetic is
how we avoid it. Also: we take Stardust's engagement hook (the playable dial) but
NOT its credibility problem - Stardust went viral on a privacy claim it could not
back (caught sharing phone numbers); our P2P two-base design can actually back it.
Alternatives considered: PearMoon (moon-cycle, my earlier rec, dropped in favor
of the flower metaphor + petal dial), PearPetal (too literal), PearBloom (close
sibling, "bloom" reads more active but "petal" is softer and more distinctive),
PearPhase, PearTide, PearLuna, PearFlow (too on-the-nose).
Consequences: repo/folder is `pearpetal/`; bundle id `com.pearpetal`; invite-link
path prefix `/petal/` (per-app prefix convention, avoids host collision on
peerloomllc.com); custom scheme `pear://pearpetal/`. Catalog, proposal, and memory
renamed 2026-07-06.

## 2026-07-06 - Two-base topology as the privacy boundary
Tier: T3
Context: cycle/fertility is the most sensitive data class in the suite. The pitch
is "never touches a server, and you choose exactly what a partner sees." A single
shared Autobase (partner joins, sees everything) breaks the second half.
Choice: split storage into two separate Autobases with independent 32-byte
encryption keys. A PRIVATE base holds the full daily log + period history and
replicates ONLY across the owner's own devices; its enc key never leaves those
devices. A per-partner SHARED base carries only an owner-written, consent-scoped
projection (phase, predicted dates, optional redacted symptom summary). The
partner-share invite deliberately withholds the private base key: that withholding
IS the boundary (mirrors PearCircle's blind-seeder seed invite).
Alternatives: (a) single shared base with field-level ACLs in the apply pass -
rejected, ACLs do not stop a peer replicating the raw encrypted blocks it can
decrypt; structural separation does. (b) partner gets a read replica of the
private base with client-side redaction - rejected, redaction that depends on the
reader's client is not a boundary.
Consequences: partner is READ-ONLY in v1 (writer at the Autobase layer for
identity binding, zero accepted write surface). Predictions are computed
on-device from the private base and never cross the wire. Revocation is
forward-only: it stops future updates and can rotate the enc key, but cannot
unsend blocks the partner already replicated (P2P invariant, UI must state it).
See `proposals/2026-07-06-wire-protocol.md` (T3 draft).

## 2026-07-06 - Build on @peerloom/core
Tier: T3
Context: PearPetal is slated as the append-only-LOG extraction vehicle, built
after PearList lands `@peerloom/core` and before PearCare, mirroring the
PearList-as-list-vehicle logic (APP-IDEAS.md build-order decision 2026-07-06).
Choice: consume `@peerloom/core` (identity, records/signing, pairing, sync) rather
than copy-fork from PearCircle. PearPetal exercises the log data shape and the
local-only-vs-replicated split so PearCare inherits a proven engine.
Alternatives: copy-fork from PearCircle like the three shipped apps - rejected,
the whole point of PearList's extraction was so the next apps stop copy-forking.
Consequences: PearPetal scaffolding depends on `@peerloom/core` being published /
`file:`-linkable first. Any core gap PearPetal surfaces feeds back into the
package before PearCare relies on it.
