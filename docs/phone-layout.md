# Phone layout

Below 760 px wide, or on any screen with a coarse pointer (a phone or
tablet), the HUD switches to its phone layout (`body.is-phone`, chosen by
`phoneLayout()` in src/ui/hud.js; a forced class wins for shots and tests).
The desktop layout is unchanged above that.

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
