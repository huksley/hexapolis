# Phone layout

The HUD switches to its phone layout (`body.is-phone`, chosen by
`phoneLayout()` in src/ui/hud.js; a forced class wins for shots and tests)
when the window is 760 px wide or less (a phone in portrait, a small
window), or a short landscape screen up to 1000 px wide and 500 px tall (a
phone or a small tablet held sideways). Anything wider keeps the desktop
layout, including a tablet in landscape or a touch laptop. The desktop
layout is unchanged; its right column (problems, last month, notifications)
is the City sheet, shown in place.

| Part | Phone |
|---|---|
| Top bar | One 44 px row: logo, funds with the Loan button, population, date, pause and speed, settings, GitHub. The other figures are in the **stats** sheet (the chevron button). |
| Tools | A sheet along the bottom: 56 px icon buttons with short labels, scrolling sideways; the key hints are hidden. |
| Data views | A second, shorter scroll row above the tools. |
| Problems, last month, notifications | The **city** sheet, opened from the City button over the tool sheet. |
| Tile info | The **info** sheet, opened from the Info button. |
| Legend | One scrollable line above the tools, only while a data view is active. |
| Landscape | The tools become a 48 px icon column on the left so the map keeps its height. |

Only one sheet is open at a time; a tap on the dimmed backdrop closes it.
Touch targets are at least 44 px.

The map's touch gestures are in `docs/phone-touch.md`: one finger pans,
a tap uses the tool, two fingers pinch or lay a line.

Pictures: `docs/phone-portrait.png`, `docs/phone-city-sheet.png`,
`docs/phone-landscape.png` (`tools/shot-phone.js`).
