// What a live share card in Sharing adds for a share made on another of this
// person's devices. Only that device sends the partner updates, so the card says
// so and offers to end the share and make it again here. Plain values, so the
// rule is testable without rendering.
//
// Also what the card says about the link (share:list `link`) and, on a share that
// took the place of another (`replaces`), who still needs the new link.

const UPDATES_LINE = 'Updates go out when your other phone is online.'

const LINK_LINES = {
  ended: 'The link has ended without anyone using it.',
  elsewhere: 'The link is on your other phone.',
}

function sendLine ({ replaces, joiners = [] }) {
  if (!replaces || joiners.length) return null
  const names = (replaces.names || []).filter(Boolean).join(', ')
  if (!replaces.names?.length) return replaces.makerGone ? null : 'This link is new. The old one no longer works.'
  return `Send ${names || 'them'} the new link.` + (replaces.makerGone ? ' The old share was made on the phone you removed, so ask them to remove it.' : '')
}

function shareCardExtras (share, when = (ms) => new Date(ms).toLocaleString()) {
  const elsewhere = !!share && share.madeHere === false && !share.revoked
  return {
    updatesLine: elsewhere ? UPDATES_LINE : null,
    canRemake: elsewhere,
    sendLine: share && !share.revoked ? sendLine(share) : null,
    linkLine: share?.link === 'open' ? `The link lets in one person, until ${when(share.linkEndsAt)}.` : LINK_LINES[share?.link] || null,
    canNewLink: !elsewhere && (share?.link === 'open' || share?.link === 'ended'),
  }
}

module.exports = { UPDATES_LINE, shareCardExtras }
