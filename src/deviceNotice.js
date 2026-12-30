// Tell the person when a phone is linked to their log. Each of their devices keeps the
// ones it knows, and one in the list of linked devices that is not among them is new.
//
//   local:knownDevices -> { keys: [writer keys and app keys], older: [writer keys], until }
//
// The app key stays the same when the log moves to a new base, the writer key does not.
// `older` are known phones on 1.0.14 or before, whose rows have no app key. When one is
// gone from the list, the next phone without an app key is that one after a move.
// This never leaves the phone.

const KNOWN_KEY = 'local:knownDevices'
// A phone that was just linked itself still gets the others: no notice for those.
const SETTLE_MS = 10 * 60_000
const LINKING_MS = 16 * 60_000 // how long link:join can take
// A new phone sends its name just after it is linked.
const NAME_WAIT_MS = 15_000

const read = async (localDb) => (await localDb.get(KNOWN_KEY).catch(() => null))?.value || null
const keysOf = (d) => [d.writerKey, d.appPubkey].filter(Boolean)

let turn = Promise.resolve()
const inTurn = (fn) => { const p = turn.then(fn); turn = p.catch(() => {}); return p }

// The linked devices the person has not been told about.
function newDevices (dl, localDb) {
  return inTurn(async () => {
    const list = await dl.listLinkedDevices()
    const rec = await read(localDb)
    const keys = new Set(rec?.keys)
    const quiet = !rec || Date.now() < (rec.until || 0)
    const gone = (rec?.older || []).filter((k) => !list.some((d) => d.writerKey === k))
    const known = (d) => d.self || quiet || keysOf(d).some((k) => keys.has(k)) || (!d.appPubkey && !!gone.pop())
    const fresh = list.filter((d) => !known(d))
    for (const d of list) if (!fresh.includes(d)) for (const k of keysOf(d)) keys.add(k)
    const older = [...gone, ...list.filter((d) => !d.self && !d.appPubkey && !fresh.includes(d)).map((d) => d.writerKey)]
    if (!rec || keys.size > rec.keys.length || older.join() !== (rec.older || []).join()) await localDb.put(KNOWN_KEY, { ...rec, keys: [...keys], older })
    return fresh
  })
}

const told = new Set() // writer keys, once per start of the app
async function check (dl, ctx, last = false) {
  const fresh = (await newDevices(dl, ctx.localDb)).filter((d) => !told.has(d.writerKey))
  for (const d of fresh) {
    if (!d.nickname && !last) {
      const t = setTimeout(() => check(dl, ctx, true).catch(() => {}), NAME_WAIT_MS)
      if (t.unref) t.unref()
      continue
    }
    told.add(d.writerKey)
    ctx.emit('deviceLinked', { name: d.nickname || null })
  }
}

// The person tapped OK.
function seen (dl, localDb, writerKeys) {
  return inTurn(async () => {
    const rec = await read(localDb)
    const keys = new Set(rec?.keys)
    for (const d of await dl.listLinkedDevices()) if (writerKeys.includes(d.writerKey)) for (const k of keysOf(d)) keys.add(k)
    await localDb.put(KNOWN_KEY, { ...rec, keys: [...keys] })
  })
}

// Around link:join on a new phone.
const settle = (localDb, ms) => inTurn(async () => localDb.put(KNOWN_KEY, { keys: [], ...(await read(localDb)), until: ms ? Date.now() + ms : 0 }))
const joining = (localDb) => settle(localDb, LINKING_MS)
const joined = (localDb) => settle(localDb, SETTLE_MS)
const notJoined = (localDb) => settle(localDb, 0)

module.exports = { newDevices, check, seen, joining, joined, notJoined, KNOWN_KEY }
