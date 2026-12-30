# PearPetal - Play Store Listing

> Reference copy. Paste into Play Console fields as needed.
> Updated 2026-07-10.

## App name

```
PearPetal
```

## Short description (80 char max)

ASCII-only, straight punctuation only. Play Console flags smart quotes and bullets.

```
Private period & cycle tracker. No accounts, no servers, no cloud.
```

(65 characters)

## Full description (4000 char max)

ASCII-only version. Bullets are plain "-", quotes are straight, no em dashes.

```
Track your menstrual cycle and fertility in complete privacy. PearPetal keeps your data on your own phone - no account, no server, no cloud. Not even we can see it.

Your cycle blooms on a living petal dial: a flower that furls and opens as you move through your cycle, so a glance tells you your phase, your fertile window, and when your next period is due.

KEY FEATURES

- Private by design: your full cycle log lives only on your own devices, never on a server, unless you choose to add a seeder you run or trust. A seeder keeps your devices in sync when they are not online together, holds only an encrypted copy and cannot read it. It is off unless you turn it on
- The petal dial: a signature flower that tracks your phase across the cycle, plus a month calendar view
- On-device predictions: next period, fertile window, and ovulation are computed on your phone from your own history. They leave it only as part of a share you create
- Log what matters: period start and flow, symptoms, mood, notes, and basal body temperature (BBT)
- Goals that change the tone: general tracking, trying to conceive, avoiding, or a dedicated pregnancy mode
- Cycle-aware for your body: enter conditions (like PCOS, endometriosis, thyroid) or birth control and predictions adjust
- Share with a partner, on your terms: give a partner a scoped, read-only view - cycle phase only, your fertile window, or your full cycle - and end it any time
- Gentle reminders: optional local notifications for your period or fertile days, with a discreet mode that hides the wording on your lock screen
- Backups you control: export an encrypted, password-protected backup file to move to a new phone; nothing is ever uploaded
- No accounts: your identity is a cryptographic key pair generated on your device
- No data collection: PeerLoom, Google, and no third party ever sees your cycle

HOW IT WORKS

PearPetal uses peer-to-peer technology powered by Hypercore Protocol. Your own devices - and a partner you have shared with - find each other and sync directly, device to device. On networks where a direct connection cannot be made, the connection can fall back to the PeerLoom relay, which forwards the encrypted traffic without being able to read it. All sync traffic is encrypted end to end, and every entry is cryptographically signed by the device that wrote it.

The privacy boundary is structural, not a promise. Your full private log and anything you share with a partner live in two separate, separately-encrypted stores. The private log replicates only across your own devices. A partner share carries only the slice you consent to, written by you and read-only for your partner. Predictions are computed on your device and leave it only as part of a share you create: every share includes the next period date, and the Fertility and Full shares add the fertile window and ovulation estimate. Ending a share takes it off your partner's screen once their app connects.

PRIVACY

- No accounts or sign-up required
- No analytics, tracking, or telemetry
- No third-party SDKs
- Your cycle data stays on your own devices, never uploaded anywhere
- A partner only ever sees the scope you choose and can never edit it. Anyone with the link can view a share, so send it only to people you trust

PERMISSIONS

- Camera: only to scan an invite QR code when you link your own device or accept a partner's share. Nothing from the camera is stored.
- Notifications: only to deliver the optional reminders you turn on. Their content never leaves your phone.
- Network and local network: only for peer-to-peer sync between your own devices and a partner, including directly over your Wi-Fi.

IMPORTANT

PearPetal is for personal tracking. Its predictions are estimates, not medical advice, not a diagnosis, and not a contraceptive method. Do not rely on them to prevent or achieve pregnancy. For medical questions, talk to a qualified healthcare professional.

Open source. No vendor lock-in. Built by PeerLoom.
```

## App category

- **Application category**: Health & Fitness
- **Tags**: Health, Period tracker, Fertility, Privacy

## Contact details

- **Email**: peerloomllc@proton.me
- **Website**: https://peerloomllc.com/pearpetal/

## Privacy policy URL

```
https://peerloomllc.com/pearpetal/privacy
```

## Data safety form

PearPetal collects and shares NO data. In the Play Console Data safety section:

- **Does your app collect or share any of the required user data types?** No.
  (All cycle data stays on the user's own devices; there is no server, so nothing
  is collected by us or transmitted to any third party.)
- **Is all user data encrypted in transit?** Yes (peer-to-peer sync is end-to-end encrypted).
- **Do you provide a way for users to request data deletion?** Data lives only on the
  device; uninstalling removes it. There is no server-side data to delete.
- **The optional seeder** does not change these answers. It is off by default, the user picks a
  seeder they run or trust, and it holds only encrypted data. Nothing reaches us.

Note: PearPetal does NOT use Health Connect or any Google health API, so no Health
apps declaration/permissions review is required on that basis. Confirm current Play
policy for menstrual/health trackers at submission time.
