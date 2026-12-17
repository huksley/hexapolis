# Loans, the first shop and the worst problems

Three small mechanics that give the first hour stakes and direction (the
design review, `docs/design-review.md`, sections 3, 4 and 5). This note
records the numbers that were chosen and why.

## 1. The loan

A negative balance used to turn the funds red and refuse building until
taxes brought the money back: the worst case was waiting. Now the city can
borrow.

| Number | Value | Why |
|---|---|---|
| Principal | $10,000 | Half the starting funds. It pays for a coal plant, a fire station and a stretch of road with pipes, so one loan covers the mistake that usually causes a deficit (too many services at once) and the fix. |
| Interest | 20% | $12,000 to repay in all. A loan must cost something or it is free money; at $500 a month it is a noticeable but survivable slice of a village's budget (about $220 of taxes a month at 150 residents). |
| Term | 24 months | 24 in-game months is about 72 minutes at 1x, most of a first session. The debt is a presence in the budget panel for that time, then gone. |
| Payment | $500 a month | $12,000 / 24. Constant, so the budget panel can say exactly what is left ("Loan (18 payments left)"). |
| Offered below | $2,000 | The Loan button lights up when funds fall below $2,000: below the price of a fire station or a coal plant, when the player can no longer fix a shortage by building. A player can still take it at any time through the console (`game.takeLoan()`), and the button stays visible (greyed out, with its terms in the tooltip) otherwise. |

Rules:

- One loan at a time. While one is repaid, a second request is refused with
  a toast, like the other refusals.
- The payment is an expense line of the monthly budget (`loanPayment`), so
  the "Last month" panel shows it under Expenses, and `report.net` already
  includes it. The debt itself is booked at the month rollover
  (`payLoanMonth`); when `left` reaches 0 the loan is gone and a new one can
  be taken.
- `city.loan` is `{ principal, left, months }` or `null`. It is saved with
  the city; a save from before loans loads with no loan.
- The constants are in `src/sim/core.js` (`LOAN_*`); `city.loan` is made by
  `makeLoan()` in `src/sim/city.js`.

## 2. The first shop

Shops and factories grow from the RCI balance: their demand is high when
many residents are looking for work and low when jobs are plentiful. In a
session with 160 residents and 2 jobs no shop appeared in 60 days, so the
commercial and industrial lots get a start:

- `residentsNear(city, x, y)` counts the residents of buildings within 8
  tiles of a lot (a loop over buildings; the city has a few hundred at
  most, and a whole game day of a 160-resident town, traffic included,
  takes about 0.3 ms).
- With at least 20 residents in reach, a commercial or industrial lot's
  demand is at least 0.5 (`WORKFORCE_DEMAND_FLOOR`), whatever the city-wide
  factor says. Otherwise the lot takes the city-wide factor as before, so
  the RCI balance is unchanged once jobs exist.

Why 20 and 8: eight 1x1 houses are 64 residents along a street; at 20 the
threshold is reached by three houses, so a shop appears at the corner of
the first street rather than after a whole district. Radius 8 is the
pollution radius: the residents a shop can draw on live about as close as
the pollution it has to put up with. The floor is 0.5 because that is the
commercial factor of a city in perfect balance, so a lot near homes is never
worse off than a shop in a balanced city; it is also five times the minimum
factor (0.1), which is what a job-rich city gives its shop lots.

`lotProblem` (the marker over a stuck lot) uses the same `lotDemand`, so
what it reports is what stopped the growth.

Note: with no jobs at all in the city the city-wide commercial demand is
already at its maximum (1.3); the floor matters once jobs exist, e.g. a
player who zoned industry first and then homes. The tests in
`test/city.test.js` cover both cases (a street of eight houses with no other
jobs; the same residents within reach or 20 tiles away, against a job-rich
city).

## 3. The worst problems

Happiness reads 50 for the whole first hour and nothing says what moves it.
`cityProblems(city)` in `src/sim/city.js` returns the city's worst
problems, most important first, each `{ id, text, count }`, at most four:

| id | When | Text | count |
|---|---|---|---|
| jobs | jobs < population × 0.6 × 0.5 | "Not enough jobs: zone shops or industry." | missing jobs |
| fire, police, school, health | share of served residents < 0.5 | "Few homes have fire cover." etc. | residents without cover |
| power | a zoned lot is outside every plant's reach | "Some lots have no power." | lots |
| water | a zoned lot is reached by no pipe | "Some lots have no water." | lots |
| parks | parks cover < 0.2 | "Few homes are near a park." | — |
| abandoned | abandoned buildings exist | "Buildings are being abandoned." | buildings |
| loan | a loan is being repaid | "A loan is being repaid." | payments left |

The order is the order a player fixes them in: jobs first (the first thing
a village lacks, and what the first shop needs), then the four services
(each moves happiness by up to 5 points), then power and water (which stop
growth), parks, abandonment, and the loan as a reminder rather than a
shortage. The cap of four keeps the panel to four lines; a fresh village
shows jobs, fire, police and school, which is also the build order the
design review wanted the game to suggest.

The HUD shows the list in a "Problems" panel at the top of the right
column (`problemRows` and `problemText` in `src/ui/hud.js`), hidden while
the list is empty. The count is printed where it says something: "(42
missing)", "(3 lots)", "(2 buildings)", "(18 payments left)".

## Layout note

At 800 px wide the top bar wraps into two rows (about 85 px). Everything
that sits under it (toolbar, right column, coach, settings sheet) now starts
at `--hud-top` (64 px, 100 px under 980 px), so the wrapped bar no longer
covers the stats row.
