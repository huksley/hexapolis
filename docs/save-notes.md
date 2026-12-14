# Saving: how the autosave works

The whole city is one JSON document (about 150 KB) under the localStorage key
`hexapolis.save.v1` (`src/sim/save.js`). This note is about *when* it is
written; the format is described at the top of `save.js`.

## When the game is saved

| rule | when | where |
|---|---|---|
| day | every `AUTOSAVE_DAYS` (10) in-game days | the main loop, `autosave.update()` |
| interval | at most every `AUTOSAVE_MS` (20 s) of wall clock, however many days passed | the main loop, `autosave.update()` |
| leave | `pagehide` on the window, `visibilitychange` to `hidden` | `autosave.flush()`, synchronous |
| swap | right after a new game or "Load last save" replaced the city | `autosave.saveNow()` |
| menu | the menu saves when it opens (`src/ui/menu.js`) | `saveGame()` directly |

A write is skipped when nothing changed since the last save, so a paused
game or a tab that is hidden again and again does not write. A failed write
(quota exceeded, storage unavailable) is retried at the next due check and
never throws into the loop.

Until this change the day rule was the only one: a player who played for
under about a minute (10 days at speed 1) or restarted within a minute of
the last save lost that time. Now the worst case is one `AUTOSAVE_MS`
(20 s) of play while the tab is visible, and nothing when it is closed.

## The Autosave helper (src/sim/save.js)

`Autosave` keeps the two timers so the main loop stays one line and node can
test the logic without a DOM:

    const autosave = new Autosave({ now: () => performance.now() });
    autosave.update(game, now);   // once per frame, returns true when it wrote
    autosave.flush(game);         // pagehide / hidden: writes only when changed
    autosave.saveNow(game);       // after a swap: writes even when it looks unchanged
    autosave.noteSaved(game);     // a loaded game, or a save made elsewhere (the menu)
    autosave.reset(game);         // a fresh game at boot: not saved yet

`now` must be one clock for every call; the loop passes the
requestAnimationFrame timestamp (which is `performance.now()`). `lastReason`
says what happened last: `'day'`, `'interval'`, `'leave'`, `'swap'`,
`'clean'` (due, nothing to write) or `'failed'`. The constructor takes
`intervalMs`, `everyDays` and `save` for tests.

"Changed" is decided by `gameSignature(game)`: tick, totalDays, funds, the
building count, `nextId` and one weighted sum over the zone, road, pipe and
footprint arrays. It covers everything the player can do while the clock
stands still (the menu pauses the game, so building and zoning while paused
change funds, tiles or the building list). It is a few microseconds; a save
is a few milliseconds, which is why it is not done every frame.

In `src/main.js` the menu's "Load last save" reaches the loop through the
bus event `game` (the menu emits it for the game it loaded; a new game goes
through `onNewGame` → `swapGame`), and the menu's own save on open is picked
up from the `saved` event so the timers do not write the same state again.

## The 'saved' event and the HUD note

Every successful `saveGame` emits `saved` with `{ totalDays }`; the interval
save emits it exactly like the day save did. With the interval rule the note
now appears about every 20 s during play (plus once on a day boundary and
once when the page is hidden). If that is distracting, the HUD can show the
note only for some reasons: `autosave.lastReason` tells which rule wrote,
and the event could carry a `reason`. The HUD was not changed here.

## Checking it in a browser

A persistent Chrome profile keeps localStorage across reloads, which a
`--dump-dom` run does not:

    chrome --headless=new --no-sandbox --disable-gpu --mute-audio \
      --remote-debugging-port=9333 --user-data-dir=$TMPDIR/profile about:blank

then over the DevTools protocol: load the page, run
`for (i < 72) game.update(250)` at speed 1, wait 25 s of wall clock, read
`localStorage.getItem('hexapolis.save.v1')` (`totalDays` must be 3), reload
and read `window.citysim.game.totalDays` (3). `pagehide` is a plain
`window.dispatchEvent(new Event('pagehide'))`, a hidden tab is
`document.visibilityState = 'hidden'` (override the getter) plus a
`visibilitychange` event. `window.citysim.autosave` is exposed for these
checks (`lastReason`, `lastSaveAt`).

## Limits

- A crash of the tab process (not a close) loses at most `AUTOSAVE_MS`.
- `flush` on `pagehide` is synchronous localStorage, which the browser allows
  there; it is skipped when nothing changed, so it stays cheap.
- Only one save slot: a new game replaces the saved city at once.
