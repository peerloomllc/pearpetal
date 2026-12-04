// What a live share card in Sharing adds for a share made on another of this
// person's devices. Only that device sends the partner updates, so the card says
// so and offers to end the share and make it again here. Plain values, so the
// rule is testable without rendering.

const UPDATES_LINE = 'Updates go out when your other phone is online.'

function shareCardExtras (share) {
  const elsewhere = !!share && share.madeHere === false && !share.revoked
  return { updatesLine: elsewhere ? UPDATES_LINE : null, canRemake: elsewhere }
}

module.exports = { UPDATES_LINE, shareCardExtras }
