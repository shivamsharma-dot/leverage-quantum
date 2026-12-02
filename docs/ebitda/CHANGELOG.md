# Manager EBITDA: change log

Every change made to the Manager EBITDA sheets, the Quantum page and the Slack report, with the reason, the exact cells, and before / after numbers. Use this to answer "why does this show like this" and "why doesn't this number match".

Newest entries are at the bottom. Dates are IST.

---

## 0. Where things live

| Thing | Where |
|---|---|
| Live workbook (November, current month) | "Manager and SM-level EBITDA Live", ID `1TVEjyPeKq7BN2B3hdgwm5xUV9lykknY8DuJkhjuWles` |
| October workbook (separate copy, own formulas, NOT frozen) | "Manager and SM-level EBITDA - October", ID `19jiItg-r5iveLGPjtZrZsIUI4OvQIK03A4PLNLUfZik` |
| CIB (AC / VAS revenue) | Finance workbook "Source wise CIB - updated", ID `1MIbHGyTHLo_WnthZxAX_ZRFokPo83JBIWs1n4_QYzFs`, one tab per month: `Oct Live 2026`, `Nov Live 2026` |
| SR deposits | BigQuery Connected Sheet in the live workbook (tab `SR Deposits`), query saved at `docs/ebitda/sr-deposits-query.sql` |
| Quantum page | `/dashboard/manager-ebitda` (`src/pages/ManagerEbitdaDashboard.jsx`), reads the sheets live |
| Quantum code | `lib/ebitdaManagerReport.mjs` (`EBITDA_MONTHS` lists each month's workbook + tab), `api/send-report.mjs` `handleEbitdaManagerView` |
| In-sheet change log | Live workbook, tab `How It Works`, CHANGE LOG section at the bottom |

### Live workbook tabs that matter

- **Team Mapping**: one row per person. Columns A to O are typed (Employee Number, Name, DOJ, DOE, Department, Designation, Email, Manager Emp No, Reporting To, Managers Manager Emp No, Managers Manager Name, Category, Monthly Salary, Is Manager?, Relevant for Marketing). Columns P to AC are formulas that spill down from row 3 (SR / AC / VAS revenue, product cost, U actual people cost, V allocated people cost, W corp salary, X corp OH, Y marketing, Z offline centre, AA partner payout, total cost).
  - There are no person-level salaries. People cost is always a team total (from Shubham Bansal) divided by the team's headcount.
  - Column N is `=I<row>=B<row>` per row (TRUE when the person reports to themselves, i.e. is a manager).
  - As of 5 Nov 2026 the data runs to row 428. Some helper formulas use fixed ranges `$3:$428`. They grow by themselves when rows are inserted INSIDE the range (insert above the last row, never append below it).
- **Mapping Summary + People Costs**: the people-cost pivot at A298:C344 (manager, people, monthly cost; D = per head = C/B), Grand Total row 345, row 346 = Grand Total x 23/31 (old helper, not used by Team Mapping).
  - These are team totals from Shubham Bansal, typed. Where we changed them the cell holds a formula like `=467501/8*7` so the original total and count stay visible.
- **EBITDA - November**: the report.
  - Helper cells in column S: S1 report month (blank = current month), S2 cost-base headcount, S3 marketing YES rows, S4 share of month elapsed, S5 marketing spend MTD, S6 "effective today", S7 rent headcount, S8 laptop headcount, S12 / S13 Nigeria / Malaysia spend, S17 month start, S18 month text.
  - Blocks: consolidated A6:N13, AC 16/17/18-47, SR 49/50/51-70, VAS 72/73/74-83, Offline 85/86/87-106, Difference 108/109/110-149, reconciliation 152-155, Excluded 158+.
- **EBITDA - October**: IMPORTRANGE of the October workbook's `'EBITDA - October'!A1:N260`.
- **EBITDA - Combined**: per manager, November + October summed (LET / UNIQUE / VSTACK / SUMIFS formulas). Team size shows "November (October)", it is never added across months.
- **PnL Import**: B2C P&L tab import. U3:U18 hold the month cost totals (currently the September actuals, "Total for Sep") that every cost column is built from.
- **Swap**, **addition**: input tabs the owner made on 5 Nov 2026 (team moves, new joiners).

---

## 1. How each cost is calculated (so you can explain any number)

All figures are month to date: monthly figure x S4 (share of month elapsed up to yesterday; for example 4/30 = 0.1333 on 5 Nov).

- **Actual people cost (Team Mapping U)** = (team's pivot cost / team's pivot headcount) x S4. The person's own "Reporting To" (column I) picks the team. If the manager has no pivot row, U = 0.
- **Allocated people cost (V)** = (P&L people cost U3 minus the pivot Grand Total) / S2 (cost-base headcount) x S4. The part of the P&L people cost not covered by the pivot is spread equally over everyone in the cost base. Leavers and senior managers (Reporting To NA) are not in a pivot team, so their salary lands here.
- **Cost base (S2)** = people whose category is AC, SR, VAS or Offline AND Reporting To is not NA.
- **Rent (part of X)**: P&L rent split equally over the S7 headcount (cost base minus Nigeria, Malaysia and Offline departments). **Laptop rent**: split over the S8 headcount (cost base minus Nigeria and Malaysia).
- **Marketing (Y)**: P&L PM cost MTD, minus the offline share, minus Nigeria / Malaysia Facebook spend (each split over its own department), the rest split equally over the "Relevant for Marketing = YES" rows.
- **Product cost** = 0.2 x AC revenue + 0.9 x VAS revenue. **Partner payout** = 0.5 x (revenue minus product cost) where Revenue Adjustments column D says YES.
- **SR revenue (P)** = the person's deposits in `SR Deposits` x Rs 2,62,500 (Rs 3.5 L x 75%).
- **AC / VAS revenue** = CIB amount x 0.90 (AC) / x 0.95 (VAS), matched on the coach email.

### Why the table's people cost is not exactly P&L people x S4

Total people cost = S4 x (P&L people + sum over teams of (actual Team Mapping headcount minus pivot headcount) x per head).

So whenever a team has more or fewer people in Team Mapping than its pivot row says, the total drifts a little.
- Before 5 Nov swaps: table 36,65,018 vs P&L 2,74,39,397 x 0.1333 = 36,58,586 (+6,432).
- After the swaps: 36,72,713 (+14,127).

Known pivot vs Team Mapping mismatches seen on 5 Nov (pre-existing, not created by us; the team totals come from Shubham Bansal):
- **Siddharth:** pivot 9, Team Mapping about 11 before the swaps (his own row plus others pointing at him).
- **Ayushi Kushwaha:** pivot 5, Team Mapping about 6 before the addition.

These are worth reconciling with Shubham Bansal when October actuals come in.

---

## 2. History before 5 Nov 2026 (short)

- **27 Oct**
  - Gautam Makhija's own marketing added to his row.
  - Nigeria / Malaysia spend split by department.
  - Rent and laptop rent split by headcount.
  - Revenue Adjustments: coaches not in Team Mapping counted under a manager (Luna under Dhiman Dey with partner payout; Nikita and Harsh under Gautam Makhija).
- **28 Oct**: Quantum page `/dashboard/manager-ebitda` built. The 3 PM auto post is off; sending is manual from the page.
- **30 Oct**: Suraj Kumar (suraj.kumar4) removed; pivot Swati Sharma 5 to 4 (295,305 to 236,244).
- **2 Nov**: October report sent to Slack (evening).
- **3 Nov**
  - October workbook created as a copy. It stays live, not frozen, because October costs will be replaced with October actuals later.
  - Live workbook switched to November: S1 cleared, the SR query set to the live line, `Nov Live 2026` created in the CIB workbook, tabs renamed to `EBITDA - November` / `EBITDA - October`, Combined tab built.
  - Quantum got the Combined / October / November picker.
- **3 Nov, leavers** (counted in October only):
  - Saksham Tyagi (Varsha Baliyan) and Altamash Khan (Srishti Prasad): Reporting To = NA and marketing flag cleared in November.
  - Later on 5 Nov their teams were reduced in the pivot (Varsha 6 to 5, `=274767/6*5`; Srishti 8 to 7, `=467501/8*7`) so their per-head share moves to the shared pool, like Suraj.
- **5 Nov, Himanshu Gupta team**
  - 7 joiners added (rows 395 to 401).
  - Dhananjay Singh moved Swati to Joydeep.
  - Srishti Pandey left, last day 31 Oct (Reporting To NA, DOE 31 Oct).
  - Himanya Singh added under Swati (row 402).
  - Pivot: Arya 8 (`=292500/6*8`), Joydeep 9 (`=409934/6*9`), Swati 4 (`=236244/4*4`), Vishesh 8 (`=289433/6*8`).
- **5 Nov**: How It Works A17:B18 and A25:B27 now read S2 / S6 / S7 / S8 live instead of typed counts.
- **5 Nov**: Priyanka Kalra and Itisha Singh keep a blank category and no marketing flag, so they have zero revenue and zero cost until confirmed.

---

## 3. 5 Nov 2026: Swap tab + Addition tab (November only)

**Rule agreed with the owner:**
- Every change is effective from 1 Nov 2026.
- October stays exactly as sent. The October workbook has its own Team Mapping and was not touched; checked after the changes, its total row still reads cost 14,06,46,993 and EBITDA -3,38,56,036.
- Real October joining dates in the live Team Mapping do not change October either, because no formula uses DOJ.

### 3.1 Existing rows corrected to match the Addition tab (HR source)

| Row | Person | Before | After |
|---|---|---|---|
| 395 | Mahir Singh | no emp no, DOJ 1 Nov, name "Mahir Singh" | E5203, DOJ 12 Oct 2026, "Mahir Singh Sikand" |
| 396 | Kaushik Rajput | no emp no, DOJ 1 Nov | E5213, 12 Oct 2026 |
| 397 | Akash Jaiswal | no emp no, DOJ 1 Nov | E5265, 19 Oct 2026 |
| 398 | Nishant Singh | no emp no, DOJ 1 Nov, "Nishant Singh" | E5226, 12 Oct 2026, "Nishant" |
| 399 | Suraj Kumar | no emp no, DOJ 1 Nov | E5179, 5 Oct 2026 |
| 400 | Prashant Srivastava | no emp no, DOJ 1 Nov | IN0623, 19 Oct 2026 |
| 401 | Saksham Sharma | no emp no, DOJ 1 Nov, saksham.sharma@ | E5246, 19 Oct 2026, saksham.sharma2@leverageedu.com |
| 244 | Rai Sweta Rohinikumar | H E4388, K Manish Kumar Singh, N blank | H E2251 (Vishesh), J E4388, K Himanshu Gupta, N formula |
| 249 | Siddhant Parashar | I NA, K "Siddhant Parashar", L blank, O blank | H E2373, I Aditya Gupta, J E4708, K Deepak Panwar, L AC, O YES |

Their team, category, department, designation and marketing flag already matched.

**Not applied:** Addition tab row 2 ("Manav Sharma", IN0620, Intern, DOJ 5 Nov, but with Ashlok Adarsh's email).
- Team Mapping already has these as two people: Ashlok Adarsh E4948 (SR, Harsha Sudan, row 209) and Manav Sharma IN0620 (Intern, Sahil Goyal, row 252).
- The owner will close this later.

### 3.2 Swaps (Swap tab)

| Row | Person | From | To | H / J / K written |
|---|---|---|---|---|
| 248 | Robin Pal | Siddharth | Ashish Dhawan | E2936 / E1622 / Mohd Saud Khan |
| 107 | Sahil Sharma | Srishti Prasad | Aditya Gupta | E2373 / E4708 / Deepak Panwar |
| 70 | Aditya Gupta | Srishti Prasad (member) | Manager of his own team (I = Aditya Gupta) | E4708 / E2579 / Deepak Panwar |
| 249 | Siddhant Parashar | NA (was outside everything) | Aditya Gupta | see 3.1 |
| 16 | Diksha Chhabra | Vishal Jain | Mayur Bajaj | E0507 / E4409 / Shubham Sachdeva |
| 13 | Rukhsar Khatoon | Vishal Jain | Shubham Sachdeva (direct) | E4409 / E0068 / Shubham Sachdeva |
| 14 | Mohini Singh | Vishal Jain | Shubham Sachdeva (direct) | same |
| 15 | Dipika Bhattacharya | Vishal Jain | Shubham Sachdeva (direct) | same |
| 250 | Dhananjay Singh | (already done earlier on 5 Nov) | Joydeep Mohanty | |

**Shubham Sachdeva's direct team.**
- A team row called "Shubham Sachdeva" now appears in the AC table, because 5 people have Reporting To = "Shubham Sachdeva": Rukhsar, Mohini, Dipika, and the new joiners Sheikh Anam Javid and Nishant Kumar.
- Team size 5. Shubham himself (row 138) keeps Reporting To = NA, so he is not counted in that row and his salary stays in the shared pool (V).
- This follows the Swap tab note: "Do not take actual salary of Shubham Sachdeva as he is a SM".

**Vishal Jain.**
- His team is now just himself (row 17, Reporting To = Vishal Jain).
- His people cost uses his old team's per head (77,133.6), which includes a manager's salary.
- The owner is checking with Shubham whether Vishal has left. If he has: set Reporting To = NA, clear the marketing flag, and delete or zero his pivot row.

### 3.3 New joiners added (Addition tab), Team Mapping rows 403 to 427

- 25 rows were inserted above the old row 403 (Riya Aggarwal, now row 428), so all fixed ranges grew from `$403` to `$428`.
- Every row has: department B2C - Online, the real October DOJ, the employee number, H / J looked up from the manager's own row, N = `=I<row>=B<row>`, and O = YES except Mansi Tomar (VAS, no marketing flag, as in the Addition tab).

| Rows | Manager | People |
|---|---|---|
| 403 | Ayushi Kushwaha (SR) | Swechha Srivastava E5195 |
| 404 | Siddharth | Nishant Pandey E5230 |
| 405-408 | Ashish Dhawan | Shankey Sharma E5234, Rajan Tiwari E5253, Kumar Pritish E5260, Abhinav Kumar E5267 |
| 409-410 | Shanawaz Khan | Yasharsh Tripathi E5212, Gitanjali Giri E5227 |
| 411-413 | Sidhanth Bedi | Shubham Bhartia E5216, Akshendra Raj E5218, Pragya Singh E5241 |
| 414, 416 | Aman Raj Keshari | Faraz Ahmed E5231, Saloni Garg E5255 |
| 415 | Aditya Gupta | Anshuman Pandey E5196 (email ansuman.pandey@, as in the tab) |
| 417-418 | Srishti Prasad | Radhika Sharma E5262, Stuti Bajaj E5251 |
| 419 | Ravi Pratap Singh Chauhan (VAS) | Mansi Tomar E5272 |
| 420-421 | Shubham Sachdeva (direct) | Sheikh Anam Javid E5201, Nishant Kumar E5206 |
| 422-424 | Amit Tomar | Sahil Gulati E5220, Nishtha E5229, Ankit Parashar E5232 |
| 425-427 | Ritesh Kumar | Rupam Priya E5202, Sweety Kushwaha E5210, Saurabh Singh E5215 |

All of them joined in October (5 to 19 Oct) but count only in November, per the owner.

### 3.4 People-cost pivot (Mapping Summary + People Costs)

**Rules:**
- A mover takes -1 from the old team and +1 on the new team, each at that team's per head.
- A new joiner takes +1 at the team's current per head.
- New teams (Aditya Gupta, Shubham Sachdeva direct) use Srishti Prasad's per head of 58,437.6 (owner's choice; Vishal's 77,134 was rejected as too high).
- Two rows were inserted above Dhiman Dey so the pivot range grew from A298:C342 to A298:C344; Team Mapping U / V picked this up automatically.

| Row | Manager | Before (people / cost) | After | Cell formula | Why |
|---|---|---|---|---|---|
| 303 | Ravi Pratap Singh Chauhan | 9 / 4,95,533 | 10 / 5,50,592 | `=495533/9*10` | +Mansi Tomar |
| 304 | Sidhanth Bedi | 8 / 4,94,167 | 11 / 6,79,480 | `=494167/8*11` | +3 joiners |
| 309 | Vishal Jain | 5 / 3,85,668 | 1 / 77,134 | `=385668/5*1` | Rukhsar, Mohini, Dipika, Diksha moved out |
| 310 | Ritesh Kumar | 7 / 3,76,101 | 10 / 5,37,287 | `=376101/7*10` | +3 joiners |
| 311 | Aman Raj Keshari | 6 / 3,74,867 | 8 / 4,99,823 | `=374867/6*8` | +2 joiners |
| 313 | Mayur Bajaj | 6 / 3,70,832 | 7 / 4,32,637 | `=370832/6*7` | +Diksha |
| 318 | Ayushi Kushwaha | 5 / 2,92,084 | 6 / 3,50,501 | `=292084/5*6` | +Swechha |
| 326 | Amit Tomar | 6 / 2,59,166 | 9 / 3,88,749 | `=259166/6*9` | +3 joiners |
| 329 | Ashish Dhawan | 4 / 2,30,834 | 8 / 4,61,668 | `=230834/4*8` | +Robin, +4 joiners |
| 331 | Shanawaz Khan | 3 / 2,24,167 | 5 / 3,73,612 | `=224167/3*5` | +2 joiners |
| 342 (new) | Aditya Gupta | none | 4 / 2,33,751 | `=467501/8*4` | Aditya, Sahil, Siddhant, Anshuman |
| 343 (new) | Shubham Sachdeva | none | 5 / 2,92,188 | `=467501/8*5` | Rukhsar, Mohini, Dipika, Sheikh, Nishant Kumar |
| 306 | Srishti Prasad | 7 / 4,09,063 | unchanged | | -Sahil, -Aditya, +Radhika, +Stuti |
| 300 | Siddharth | 9 / 5,67,766 | unchanged | | -Robin, +Nishant Pandey |

Pivot Grand Total: 256 / 1,49,62,233 before, **281 / 1,63,36,234 after**.

Effect on the shared pool: P&L people (2,74,39,397) minus pivot total is now 1,11,03,163 (was 1,24,77,164), split over 283 cost-base people instead of 257. So every person's allocated people cost (V) went down, while the named teams got their own per head.

### 3.5 Check after the changes (EBITDA - November, 5 Nov, month to date, S4 = 4/30)

| Figure | Before | After |
|---|---|---|
| Cost-base headcount S2 | 257 | 283 |
| Rent headcount S7 | 182 | 208 |
| Laptop headcount S8 | 235 | 261 |
| Marketing YES rows S3 | 151 | 176 |
| AC team size | 126 | 150 |
| SR team size | 64 | 65 |
| VAS team size | 14 | 15 |
| Offline team size | 53 | 53 |
| Total revenue | 58,51,189 | 58,51,189 (no change, joiners have no November sales yet) |
| People cost | 36,65,018 | 36,72,713 |
| Total cost | 1,63,20,699 | 1,63,28,394 |
| EBITDA | -1,04,69,510 | -1,04,77,205 |
| Reconciliation (revenue / cost / EBITDA) | 0 / 0 / 0 | 0 / 0 / 0 |

**Why costs moved between teams although the total barely changed:**
- Corp salary + OH, rent and marketing are split equally per head. 26 more heads means each person's share fell, and teams that grew took more of it.
- For example, the AC cost rose from 73.6 L to 78.2 L while SR fell from 36.2 L to 33.4 L.

**AC manager rows after (month to date):**
- Aditya Gupta 4 people, cost 2,20,118, EBITDA -2,20,118.
- Shubham Sachdeva 5 people, cost 2,75,148, EBITDA -2,75,148.
- Vishal Jain 1 person, cost 33,769, EBITDA -33,769.
- Ashish Dhawan 9: Team Mapping counts him plus 8 (the pivot says 8; his own row is also "Ashish Dhawan").

### 3.6 Still open after 5 Nov

1. **Revenue of Shubham Sachdeva's direct team.** Today any November sales of those 5 people show in the "Shubham Sachdeva" row. The owner will decide whether that is right.
2. **Vishal Jain.** Left or staying (owner asking Shubham).
3. **Addition tab row 2** (Manav Sharma / Ashlok Adarsh mix-up).
4. **Sahil Pandey's** manager in Saud's team.
5. **Priyanka Kalra and Itisha Singh**: confirmation from Himanshu or Shubham Bansal (both currently zero revenue, zero cost).
6. **October actual costs**: replace the September figures in PnL Import U3:U18 (and the pivot if Shubham Bansal sends new team totals). November then uses October actuals until November actuals exist.
7. **Pivot vs Team Mapping headcount mismatches** (Siddharth, Ayushi, Ashish and so on). Note: part of the gap is people with a blank category (for example Kaushik Kumar and Naisha Jhamb in Siddharth's team), who are not counted anyway.
8. **December**: copy the live workbook for November, rename the live tab, add the month to `EBITDA_MONTHS`, extend the Combined tab.

---

## 4. 5 Nov 2026 (later): Removals tab, Manav, Nigeria fix, Oct / Nov reference columns

**Owner's rule:** if a person is on the removals list, they are out of November completely. Their joining or exit date does not matter.
- Everyone on the list left in October.
- Rohan Singhal (ended 2 Nov) is still excluded from November.
- October is not touched.

### 4.1 Team Mapping: people removed for November

What was done for every person below:
- Reporting To (I) = `NA`
- Relevant for Marketing (O) cleared
- DOE (D) = `2026-10-31`, except Rohan, who has `2026-11-02`. DOE is text, the same format as Srishti Pandey's. No formula reads DOE.

| Row | Person | Was in team | Category | Note |
|---|---|---|---|---|
| 209 | Ashlok Adarsh | Harsha Sudan | SR | |
| 188 | Swati Kiran | Ayushi Kushwaha | SR | intern |
| 8 | Yukti Bhawnani | Tushar Dutta | SR (Dubai) | |
| 231 | Shaheen Bano | Ashish Dhawan | AC | |
| 218 | Laiba Irfan | Siddharth | AC | |
| 193 | Ummer Ahmad Bhat | Siddharth | AC | |
| 207 | Veronica | Siddharth | AC | |
| 112 | Sahil (Pandey) | Arya Verma | AC | closes the "Sahil Pandey's manager" question |
| 234 | Nishant Rawat | Aman Raj Keshari | AC | |
| 235 | Khushi Yadav | Aman Raj Keshari | AC | |
| 203 | Anwar Imam | Tarun Kumar | AC | intern |
| 226 | Shreya Bhardwaj | Tarun Kumar | AC | |
| 215 | Prateek Malhotra | Tarun Kumar | AC | |
| 204 | Rohan Singhal | Arya Verma | AC | intern, ended 2 Nov |
| 142 | Priyanka Kalra | Vishesh Garg | blank | was already zero |
| 177 | Itisha | Vishesh Garg | blank | was already zero |
| 37, 38, 49, 173, 195 | Ilamosi Okwegwa, Mofeyintoluwa Akanbi, Tumininu Sanni, Akintayo Oluwakemi, Ibekwe Kingsley | Lakshay Gupta | SR (Nigeria) | |
| 187 | Anushka Rai | Shikha Martolia | VAS | |
| 118 | Asma Jabeen | Mayur Bajaj | AC | |
| 242 | Pothabattula Jagadesh | Mayur Bajaj | AC | |
| 199 | Usman Farooq | Ritesh Kumar | AC | |
| 167, 232 | Altamash Khan, Srishti Pandey | (already done on 3 / 5 Nov) | | |

### 4.2 People-cost pivot for the removals

- **Rule:** each leaver takes −1 from their team, at that team's per head, so the leaver's cost moves into the shared pool (V).
- **Interns and Manav are not applied yet.**
  - Swati Kiran (Ayushi), Anwar Imam (Tarun) and Rohan Singhal (Arya) are leaving, and Manav (Harsha) is joining.
  - The owner wants a brief first. See 4.6.
- **Priyanka and Itisha** were not taken out of Vishesh Garg's pivot either. It is not known whether Shubham Bansal's original 6-person Vishesh total included them.

| Pivot row | Manager | Before | After | Formula |
|---|---|---|---|---|
| 299 | Lakshay Gupta | 19 / 7,42,118 | 14 / 5,46,824 | `=742118/19*14` |
| 300 | Siddharth | 9 / 5,67,766 | 6 / 3,78,511 | `=567766/9*6` |
| 301 | Tarun Kumar | 10 / 5,28,702 | 8 / 4,22,962 | `=528702/10*8` (Shreya, Prateek; Anwar is an intern, pending) |
| 302 | Tushar Dutta | 9 / 4,96,766 | 8 / 4,41,570 | `=496766/9*8` |
| 305 | Harsha Sudan | 8 / 4,79,434 | 7 / 4,19,505 | `=479434/8*7` (Ashlok; Manav +1 pending) |
| 310 | Ritesh Kumar | 10 / 5,37,287 | 9 / 4,83,558 | `=376101/7*9` |
| 311 | Aman Raj Keshari | 8 / 4,99,823 | 6 / 3,74,867 | `=374867/6*6` |
| 313 | Mayur Bajaj | 7 / 4,32,637 | 5 / 3,09,027 | `=370832/6*5` |
| 317 | Arya Verma | 8 / 3,90,000 | 7 / 3,41,250 | `=292500/6*7` (Sahil; Rohan is an intern, pending) |
| 327 | Shikha Martolia | 5 / 2,51,067 | 4 / 2,00,854 | `=251067/5*4` |
| 329 | Ashish Dhawan | 8 / 4,61,668 | 7 / 4,03,960 | `=230834/4*7` |

Pivot Grand Total went from 281 / 1,63,36,234 to **261 / 1,52,71,852**.

**Side effect until the intern decision is made:**
- The 3 leaving interns are already NA, so they get no cost.
- Their teams still carry them in the pivot head count, so their per-head share is in neither a team row nor the shared pool. It simply drops out.
- Per person it is the team's per head x 4/30, about Rs 6,000 to 7,000 month to date.

### 4.3 Nigeria / Malaysia marketing fix

- **Found:** after the removals, "Not in a manager's team" jumped from 2 to 7 people, with marketing 1,45,407.
- **Cause:** Team Mapping Y gave Nigeria spend to every Nigeria-department row, even those with Reporting To = NA. The Nigeria count S14 also included them.
- **Fix:**
  - Y3 now gives the Nigeria / Malaysia share only when Reporting To is not NA.
  - S10, S14 and S15 now count only people who are not NA.
- **Result:**
  - Nigeria spend (3,04,827 MTD) is now split over 14 people, not 19 (owner OK'd the higher per-person cost).
  - "Not in a manager's team" is back to 2 people / 1,11,049.
  - Total marketing is unchanged at 44,23,124.

### 4.4 Manav Sharma (row 252), per the Addition tab (owner: the Addition tab is the source of truth)

| Field | Before | After |
|---|---|---|
| Emp no | IN0620 | IN0620 |
| Joined | 5 Oct 2026 | 5 Nov 2026 |
| Designation | Intern | Intern |
| Team | Sahil Goyal (category blank) | Harsha Sudan |
| Category | blank | SR |
| H / J / K | | E0975 / E0148 / Shubham Sharma |
| Marketing | | No |

- He now has a people cost via Harsha Sudan's per head.
- Not tracked as a replacement for anyone. The owner said the Addition tab alone decides, so no replacement question is needed.

### 4.5 New reference columns in Team Mapping

These are for reference only; nothing reads them.

- **AD "Counted in October? (reference)"**
  - Yes when the person's email is in the October workbook's Team Mapping with Reporting To not NA and category AC / SR / VAS / Offline.
  - Read live through IMPORTRANGE from the October workbook.
  - AD1 shows the count, 252.
- **AE "Counted in November? (reference)"**
  - Yes when the person is in the live cost base (category AC / SR / VAS / Offline and Reporting To not NA).
  - AE1 shows the count, 261, which equals S2.
- **Why 252 differs from the October report's team size of 255:**
  - The October report also counts the "not in a manager's team" rows and the Revenue Adjustments coaches.
  - AD counts only Team Mapping cost-base people.

### 4.6 Check after the changes (EBITDA - November, month to date)

| Figure | After 3.x (swaps + additions) | After removals |
|---|---|---|
| Cost base S2 | 285 | 261 |
| AC / SR / VAS / Offline team size | 150 / 65 / 15 / 53 | 136 / 58 / 14 / 53 |
| Not in a manager's team | 2 | 2 |
| People cost | 36,72,713 | 36,59,365 |
| Total cost | 1,63,28,394 | 1,63,15,046 |
| EBITDA | -1,04,77,205 | -1,04,63,857 |
| Reconciliation | 0 / 0 / 0 | 0 / 0 / 0 |

Revenue is unchanged at 58,51,189. None of the removed people had November sales.

### 4.7 Still open

1. **Interns in the pivot** (Swati Kiran, Anwar Imam, Rohan Singhal out; Manav in): waiting for the owner after the brief.
2. **Priyanka Kalra / Itisha:** whether their salaries are inside Vishesh Garg's pivot total (if yes, Vishesh 8 → 6). Open pointer, to discuss later.
3. Items from 3.6 still open: Shubham direct-team revenue, Vishal Jain, October actuals, pivot vs Team Mapping mismatches, December setup.

---

## 5. 5 Nov 2026 (later): explain tabs, FAQ, source column

The owner wants to be able to answer any manager's "how is my number worked out" question in one click. Nothing in the EBITDA calculation changed; these tabs only read.

- **Explain - Person** (first tab).
  - Pick a person in B4 (dropdown "Name | email").
  - Rows 7 to 10 show the team, category, whether counted, and days counted, for October vs November.
  - Rows 13 to 26 list every line (SR, AC, VAS revenue, product cost, own-team and shared people cost, corp salary, overheads + rent + laptop, marketing, offline centre, partner payout, total cost, EBITDA) with:
    - October value (from the October workbook)
    - November value (live)
    - a link to the source cell
    - the exact November sum in words, with live numbers
  - Rows 28 to 35 explain why the numbers changed (days, team move, left / new, revenue not prorated, per-head split over 252 vs 261 people, September cost basis, team average).
  - Hidden column H holds helpers: days so far, days in month, the pivot row of the team, the team total and count, the pivot sum, department, marketing flag.
- **Explain - Team.**
  - Pick a manager in B4.
  - Rows 7 to 12 show that team's row in EBITDA - October and EBITDA - November, the sum of the listed people, and the difference (Revenue Adjustments coaches or own marketing).
  - Row 15 down lists everyone in the team in either month with Oct and Nov revenue, cost and EBITDA, plus a note: Same team / Moved to / Moved in from / New in November / Left / Not counted (no sales category).
  - Checked with Siddharth: the people sum equals the EBITDA view exactly for both months (difference 0).
- **FAQ** tab: 22 questions and answers in plain words, in groups (basics, revenue, costs, October vs November, where to look). A few answers read live numbers (days so far, headcount).
- **Explain helper** (hidden).
  - A1 = IMPORTRANGE of the October workbook's Team Mapping A3:AC600, in the same columns as Team Mapping.
  - AE = person dropdown list, AF = manager dropdown list (October and November managers).
  - AH / AI = normalised emails (October / live). Row k in AI matches Team Mapping row k+2.
- **Mapping Summary + People Costs column E**: one line per team saying where the total came from (Shubham Bansal) and every head-count change we made, with the date. Aditya Gupta and Shubham Sachdeva are marked as rows we built ourselves.

### Correction of wording (owner, 5 Nov)

- Team salary totals come from **Shubham Bansal**, not HR.
- We never use a per-person salary column, so do not cite one when explaining.

### Decisions recorded (applied later the same day, see 6)

- **Leaving interns** (Swati Kiran, Anwar Imam, Rohan Singhal): come off their teams at the team average, not their real stipend, the same as earlier leavers.
- **Manav Sharma**: added to Harsha Sudan at the team average until his actual salary is known.
- Waiting for the go-ahead.

---

## 6. 5 Nov 2026: interns and Manav applied (people-cost table)

Owner's call: use the team average, not real stipends, the same as earlier leavers.

| Pivot row | Team | Before | After | Formula | Who |
|---|---|---|---|---|---|
| 301 | Tarun Kumar | 8 / 4,22,962 | 7 / 3,70,091 | `=528702/10*7` | Anwar Imam (intern) out |
| 317 | Arya Verma | 7 / 3,41,250 | 6 / 2,92,500 | `=292500/6*6` | Rohan Singhal (intern) out |
| 318 | Ayushi Kushwaha | 6 / 3,50,501 | 5 / 2,92,084 | `=292084/5*5` | Swati Kiran (intern) out |
| 305 | Harsha Sudan | 7 / 4,19,505 | 8 / 4,79,434 | `=479434/8*8` | Manav Sharma (intern, joined 5 Nov) in |

**Results:**
- Pivot Grand Total went from 261 / 1,52,71,852 to **259 / 1,51,71,744**.
- November total cost went from 1,63,15,046 to 1,63,28,394, and EBITDA from -1,04,63,857 to -1,04,77,205.
- Reconciliation reads 0.

**Why the total cost went up by Rs 13,348:**
- Before this step, the 3 leaving interns were already out of Team Mapping but still inside their team totals.
- So their per-head share was charged to nobody.
- Now that share sits in the shared pool, and Manav carries a Harsha per head.
- Column E of the people-cost table records each change.

---

## 7. 5 Nov 2026: Team Mapping filters (view only)

- **Permanent filter** on header row 2, range A2:AE428. Clicking the arrows does not need a selection.
- **Saved filter views** (filter icon > Filter views):

| View | Rule | id |
|---|---|---|
| One manager's team | I = Siddharth; change the name in the filter | 373644668 |
| Counted in November | AE = Yes | 320782127 |
| Left / removed | I = NA | 51036213 |
| New joiners | AD = No and AE = Yes | 771362089 |
| Marketing = YES | O = YES | 1556042583 |

- **Deleted** the old view "Filter 1" (id 694849546). It hid a fixed list of about 70 manager names in column I.
- **Frozen** columns A and B.
- **Caution:** insert new people above the last row, so the filter range grows with them.

---

## 8. 5 Nov 2026: Team Finder tab (search without filters)

The owner wanted something nobody can switch off by accident, unlike a plain filter.

- **Tab:** `Team Finder` (sheetId 700005), placed first.
- **Controls:** yellow boxes in row 5. Each label is in row 4 above it.

| Cell | Control | Options |
|---|---|---|
| A5 | Manager | dropdown from Explain helper AJ = "All" + managers |
| C5 | Senior manager | dropdown from Explain helper AK = "All" + values of Team Mapping K |
| E5 | Category | All / AC / SR / VAS / Offline / Blank |
| G5 | Status for November | All / Same as October / New in November / Moved team on 1 Nov / Left / removed for November / Not counted |
| I5 | Marketing | All / YES / NO |
| K5 | Search | free text matched against name and email |

- **Row 7:** count of matching people, plus the sum of their November revenue, cost and EBITDA.
  - These sums leave out the Revenue Adjustments coaches, so the total can differ from the EBITDA view.
- **A10:** one ARRAYFORMULA(LET(...)) that FILTERs Team Mapping rows 3 to 700. It is sorted by November team, then name.
  - Columns: name, email, category, department, designation, October team, November team, senior manager, counted Oct / Nov (Team Mapping AD / AE), status, marketing, Nov revenue (S), Nov cost (AB), Nov EBITDA.
  - "Team in October" is looked up from the October workbook via Explain helper.
  - **Status logic:**
    - counted in Nov and not Oct = New in November
    - counted in both and team differs = Moved team on 1 Nov
    - counted in both, same team = Same as October
    - counted in Oct only = Left / removed for November
    - else Not counted
- **Protection:** the whole tab is protected (protectedRangeId 974916879), except A5:L5. Editors: Shivam, Shubham Bansal, the service account.
- **Team Mapping:** already protected the same way (id 1499536635). The filter row and the saved views from section 7 are kept as a backup.
- **Gotcha:** inside LET, Google Sheets does not array-evaluate `range&""` or TRIM(range) unless the whole formula is wrapped in ARRAYFORMULA. A MAP-based version returned nothing until it was rewritten this way.

**Undo (if the owner doesn't like it):**
1. Delete the `Team Finder` tab.
2. Clear Explain helper AJ1:AK1.

Nothing else reads them.

---

## 9. 5 Nov 2026: tab tidy-up (hide only, nothing deleted)

**Checked first:**
- Every formula in the workbook was read (spreadsheets.get with grid data) and searched for references to each tab.
- The Quantum code was grepped too. Quantum reads only the EBITDA tabs.

**What the scan found:**

| Tab | Who reads it | Decision |
|---|---|---|
| Missing coaches | Revenue Adjustments (52 formulas); also a read-only mode in api/crm-leads.js | **kept** (hidden as before) |
| Revenue Adjustments | EBITDA - November (8) | kept |
| NM Spend Extract | EBITDA - November (2) | kept |
| Explain helper | Team Finder, Explain - Person, Explain - Team | kept |
| Marketing Spend, MarSpend.c2 | nobody (old marketing source; W now uses the P&L) | Marketing Spend **hidden**. The BigQuery connection MarSpend.c2 was not deleted, only stays hidden, so nothing is lost. It can be deleted later if wanted. |
| Swap, addition, removals | nobody (already applied) | **hidden** |
| Explain - Team | nobody | **hidden**, after merging into Team Finder |
| Column Guide | nobody; partly out of date (says SR = 2,50,000) | stays hidden. How It Works C23 rewritten so it no longer points there. |
| Offline mapping | nobody yet | left visible (changes pending) |

**Team Finder additions (Explain - Team merged in):**
- Columns P / Q / R: Oct revenue, Oct cost, Oct EBITDA (from the October workbook via Explain helper).
- When a manager is picked:
  - November columns show only for people in that team in November.
  - October columns show only for people in it in October.
  - So movers and leavers appear with the right month.
  - The manager filter now matches the October OR the November team.
- J7: the sum of October EBITDA.
- Row 8: the team's own row from EBITDA - October / November (includes the Revenue Adjustments coaches and own marketing).
- **Checked with Siddharth:**
  - October sum -17,49,346 equals the EBITDA - October row.
  - November -3,37,322 equals the EBITDA - November row.

**Also noticed:**
- The owner hid several tabs himself at the same time (Explain - Person, FAQ, How It Works, EBITDA - October, Mapping Summary, PnL Import, etc.). Left as he set them.
- Visible now: Team Finder, Offline mapping, EBITDA - November, EBITDA - Combined, Team Mapping, CIB Import, SR Deposits.

**Results:**
- Reconciliation 0 / 0 / 0. November total cost 1,63,28,394, EBITDA -1,04,77,205 (unchanged).
- **Undo:** show any hidden tab again (Show hidden sheets). Nothing was deleted.

---

## 10. 5 Nov 2026: 7 unused tabs deleted (owner approved)

**Deleted:**

| Tab | sheetId |
|---|---|
| Swap | 1946960369 |
| addition | 975595675 |
| removals | 1550341651 |
| Explain - Team | 700002 |
| Column Guide | 709121526 |
| Marketing Spend | 1839604375 |
| MarSpend.c2 | 762329838 |

- Deleting MarSpend.c2 removed its BigQuery query (month, marketing_spend from chatbot_marketing.marketing_table_v1, current month).
- No formula referenced any of them (see section 9).
- Their content is recorded in sections 3 and 4: every swap, addition and removal, cell by cell.

**After deleting:**
- Reconciliation 0 / 0 / 0, and the November totals are unchanged.
- Team Finder still works.

**Restore:** Google Sheets File > Version history > a version from before this change, then copy the tab back.

---

## 11. 5 Nov 2026: display fixes (no numbers changed)

**EBITDA - Combined headers were blank:**
- Rows 7, 17, 50, 73, 86 and 109 held `='EBITDA - November'!A7:N7` and the like.
- A plain `=` over a multi-cell range returns only the first cell, so only "Team" / "Manager" / "Person" showed.
- Now `=ARRAYFORMULA('EBITDA - November'!A7:N7)` and so on, so all 14 headings appear.
- Row 2 text updated from "EBITDA View" to "EBITDA - November".

**CIB Import date display:**
- Month column A is now formatted `mmm yyyy`.
- Date column B is now formatted `mm/dd/yy`.
- Why the raw numbers showed: Finance's source stores the month as a date (for example 26 Nov 2026, shown as "Nov-26") and the date as a mix of wrong-way-round dates (3 Nov stored as 11 March) and text. IMPORTRANGE drops their formatting.
- Revenue only reads columns R, S, T, so nothing changed.

**Flagged to the owner, not acted on:**
- 4 VAS rows in Finance's November tab are marked month Oct but dated 3 Nov: Bharat Raj KS 3,75,000; Sherin Mary John 7,32,500; Rashita 2,52,500; Vanshit 1,00,800. Total 14,60,800.
- They are counted in November.
- Not a duplicate of October: Sherin's October row is a separate 1,00,000 part payment.

---

## 12. 5 Nov 2026: Team Finder shows adjusted vs actual revenue and every cost line

The owner's ask: managers check their own numbers in Team Finder, so it should show the split. Actual revenue is for reference only; EBITDA stays on the adjusted revenue.

- **Columns:** Team Finder now has 48 columns (A:AV). A10 is one ARRAYFORMULA(LET(...)). Its LET names use underscores (n_p, o_ab); names like nP returned #NAME?.
  - A to L: name, email, category, department, designation, Oct team, Nov team, senior manager, counted Oct / Nov, status, marketing.
  - M to AD, November:
    - SR, AC, VAS and total revenue as used in EBITDA (Team Mapping P, Q, R, S).
    - **SR / AC / VAS / Total actual = P / 0.75, Q / 0.90, R / 0.95** (green headers).
    - Product cost (T), own-team people (U), shared people (V), corp salary (W), overheads + rent + laptop (X), marketing (Y), offline centre (Z), partner payout (AA), total cost (AB), EBITDA (S - AB).
  - AE to AV, October: the same 18 columns, read from the October workbook's Team Mapping through Explain helper (VLOOKUP on the normalised email).
- **Manager filter:** November values show only for people in that team in November; October values only for people in it in October.
- **Row 7:** count, Nov revenue (adjusted), Nov revenue (actual), Nov cost, Nov EBITDA, Oct EBITDA.
- **Frozen:** column A.

**Checks (5 Nov, month to date):**
- All people:
  - Nov revenue adjusted 57,16,189 = Team Mapping S1.
  - Actual 65,30,888.
  - Nov cost 1,74,81,866 = Team Mapping AB1.
- The EBITDA view totals are slightly higher (revenue 58,51,189, cost 1,75,08,866) because they add the Revenue Adjustments coaches.
- Marketing moved from 44,23,124 to 56,03,596 during the day: the P&L got a new day of spend. That is a real input change, not ours.
- Varsha Baliyan team: Nov EBITDA 3,833 and Oct -13,63,796 both equal the EBITDA views.

**Actual-revenue rows in the EBITDA tabs (agreed design, NOT built yet):**
- One "Actual revenue (before refunds)" line under each table: team-wise, AC, SR, VAS, Offline and Difference, in October, November and Combined.
- It is built into each block's formula after one blank row, so it moves with the list and Quantum stops reading before it.
- Only the revenue cells are filled.

**Offline answers recorded, not applied:**
- Tushita Jolly has left. Her Gurgaon centre goes to Mohit Sharma.
- Tharani Baskar takes over the Bangalore centre and reports to Rishabh Mahajan.

---

## 13. 5 Nov 2026: "Actual revenue (before refunds)" lines in the EBITDA tabs (reference only)

Done in EBITDA - November (live workbook), EBITDA - October (October workbook; the live workbook's EBITDA - October tab imports it) and EBITDA - Combined.

- **Row 14** (under the team-wise Total):
  - November and October: A14 label, C14 = ROUND(C13/0.75), D14 = ROUND(D13/0.9), E14 = ROUND(E13/0.95), F14 = C14 + D14 + E14.
  - Combined: November row 14 + October row 14.
- **Each block** (A18 AC, A51 SR, A74 VAS, A87 Offline, A110 Difference):
  - The block formula is wrapped as `=LET(tb_, <old formula>, IF(COLUMNS(tb_)<14, tb_, VSTACK(tb_, blank row, HSTACK("Actual revenue (before refunds)", "", SR/0.75, AC/0.9, VAS/0.95, total, "" x8))))`.
  - The line therefore always sits one blank row under the last manager and moves with the list.
  - Only the revenue cells are filled; cost and EBITDA stay blank.
- **Block total rows** (16, 49, 72, 85, 108):
  - Changed from `SUM(x18:x47)` to `SUMIF($A$18:$A$47, "<>Actual revenue (before refunds)", x18:x47)`, and so on per block, so the new line is never added into the totals.
  - The consolidated rows 8-12 and the reconciliation read those totals, so nothing changed.
- **Combined block formulas:**
  - The manager-name filter also excludes "Actual revenue (before refunds)", so it is not treated as a manager.
  - The same wrapper then adds Combined's own actual line.
- **Values at 5 Nov:**

| | SR actual | AC actual | VAS actual | Total actual |
|---|---|---|---|---|
| November | 21,00,000 | 15,13,158 | 30,67,812 | 66,80,970 |
| October | 3,43,00,000 | 5,73,53,234 | 3,09,98,022 | 12,26,51,256 |
| Combined | 3,64,00,000 | 5,88,66,392 | 3,40,65,834 | 12,93,32,226 |

- Reconciliation 0 in all three tabs. October EBITDA unchanged at -3,38,56,036.
- **Quantum:**
  - `extractEbitdaViewSections` in lib/ebitdaManagerReport.mjs now stops the consolidated table at a row starting "Actual revenue". Otherwise the page would show it under Total and bold it.
  - Team blocks already stop at the blank row.
  - Slack is unaffected either way (it reads only the team blocks).
  - Built clean. Deployed on 5 Nov as commit 09e395e (Vercel production, Ready).
- **Gotcha:** in the Sheets findReplace API, `$$` in the replacement became a literal `$` and broke the `$2` back-references. The first title-row attempt wrote the wrong range ($A$2:$A$4) for a moment; it was fixed immediately by writing the formulas directly.

---

## 14. 5 Nov 2026: actual lines removed from the EBITDA tabs; Offline mapping applied

### 14.1 Actual revenue lines removed (owner: "will not help" there)

- November, October workbook and Combined:
  - Block wrappers unwrapped with a regex findReplace, back to the original formulas.
  - Title-row SUMIFs turned back into SUMs.
  - Row 14 cleared.
  - The Combined name filter was restored.
- Checked: totals identical, reconciliation 0 in all three. October EBITDA still -3,38,56,036.
- Team Finder keeps its actual columns.
- The deployed Quantum guard (09e395e) is harmless and stays.

### 14.2 Offline mapping applied (effective 1 Nov; October untouched)

The source is the owner's "Offline mapping" tab, with columns M (Remapping?) and N (reason). Owner's confirmations:
- Tushita Jolly left; her Gurgaon centre goes to Mohit Sharma.
- Parul Gurjar left.
- Tharani Baskar is a coach under Rishabh Mahajan, with Rishabh as acting manager and SM, "same as Kunal for Pune and Mumbai" (per Nikhil Pandey).
- Tharani's cost stays at Prashanth's per head, 87,580.
- Bangalore keeps the 50% partner payout.

**Team Mapping:**

| Row | Person | Change |
|---|---|---|
| 284, 291, 292, 293, 300, 301, 332 | Geetanjali, Faisal Ul Din, Tushita Jolly, Parul Gurjar, Anam Parveen, Prashanth P, Arham Sultan | I = NA, D = 2026-10-31, O blank |
| 290, 323, 315 | Lakshya, Soumik, Shivani Panwar | I = Mohit Sharma (H E4422) |
| 331, 336, 340 | Devender, Paras, Jaiesh | I = Shashank Singh Sengar (H E1609) |
| 330, 335 | Poojashree, Rupali | I = Kunal Ramani (H E4058) |
| 328 | Bansal Pratik | I = Gautam Makhija (H E1912) |
| 295 | Tharani Baskar | I = Rishabh Mahajan (H E3358), K = Rishabh Mahajan |
| 286 | Akash Singh | F = Manager, L = Offline, I = Gautam Makhija (was blank category, not counted) |
| 294, 304, 306, 308, 313, 314, 317, 319, 324, 329, 341 | various | K / J (senior manager) changed as in the Offline mapping tab. Labels only. |
| 428-440 (inserted) | 13 joiners | Ishant x11 (Akhilesh Singh, Amit Goswami, Diksha, Diksha Bhatnagar, Ira Khan, Mohit Guleria, Aakash Bhagtani, Falak Akmal, Kritika Singh, Sharma Asutosh, Sneha Kaur), Kunal x1 (Diksha Deepak Tambe), Ankur x1 (Neha Bhagat). DOJ 1 Nov 2026 (the tab had no dates), category Offline, no marketing flag. Fixed ranges grew to $441. |

**Other tabs:**
- Revenue Adjustments row 7 (Akash Singh, revenue-only under Gautam) cleared. He is now counted through Team Mapping, so it would otherwise double count.
- Offline Mapping - Sep'26:
  - F2 Bangalore centre: prashanth.p → rishabh.mahajan.
  - F4 Gurgaon centre: tushita.jolly1 → mohit.sharma.
  - So centre cost and the offline marketing share follow those emails. Rishabh is NA, so Bangalore's centre cost shows in the Difference block, exactly as Kunal's centres do.
- Team Mapping AA3 (partner payout):
  - Own-employee-number list is now {E3990, E3941, E3226, **E3707**}, so Tharani keeps Bangalore's 50%.
  - The manager-number list is unchanged; Rishabh's E3358 was NOT added, because other centres sit under him.

**People-cost table** (tab renamed by the owner to "Mapping +People Costs"; formulas follow renames):

| Team | Before | After |
|---|---|---|
| Ishant Sharma | 8 | 13 (`=443733/8*13`) |
| Kunal Ramani | 5 | 7 (`=270733/5*7`) |
| Mohit Sharma | 3 | 6 (`=188333/3*6`) |
| Gautam Makhija | 2 | 4 (`=110833/2*4`) |
| Ankur Sharma | 3 | 4 (`=207683/3*4`) |
| Karan Bhushan | 5 | 4 (`=273533/5*4`) |
| Prashanth P | 3 / 2,62,740 | row renamed **Rishabh Mahajan**, 1 / 87,580 (`=262740/3*1`) |
| Tushita Jolly | 3 | row deleted |
| Shashank Singh Sengar | 5 | 5 (3 left, 3 moved in) |

Grand total 259 → 266. Column E notes updated.

**Check after:**
- Reconciliation 0.
- November totals: revenue 58,51,189; total cost 1,75,08,866 (unchanged overall). Costs moved between teams.
- Offline team size 53 → 60. "Not in a manager's team" now 3: Gautam, Rishabh, Kunal.

**Akash Singh in October (owner decision, 5 Nov): left as is.**
- In the October workbook he still has a blank category. His October AC revenue (2,25,000, product cost 45,000) is counted under Gautam Makhija through Revenue Adjustments row 7, with no salary or shared cost and no headcount.
- From November he is a full Offline Manager under Gautam (revenue + all costs + headcount).
- The asymmetry is known and accepted, because October was already sent.

---

## 15. 5 Nov 2026: Saloni Garg, Siddhant Parashar (November only)

- **Saloni Garg** (Team Mapping row 416, E5255): moved from Aman Raj Keshari to Srishti Prasad (H E1909, I Srishti Prasad).
- **Siddhant Parashar** (row 249, E5173): left. I = NA, O cleared. DOE left blank (no date given).
- **People-cost table** (Mapping +People Costs):
  - Srishti Prasad 7 → 8 (`=467501/8*8`).
  - Aman Raj Keshari 6 → 5 (`=374867/6*5`).
  - Aditya Gupta 4 → 3 (`=467501/8*3`).
  - Grand total 266 → 265.
- **Open:** "Rajalakshmi" was not found in Team Mapping (no name or email match).
- **Lanka Rajyalakshmi** (row 211, E4938, rajyalakshmi.lanka@, Mayur Bajaj's team, AC): removed for November. I = NA, O cleared, DOE not given. People-cost table: Mayur Bajaj 5 → 4 (`=370832/6*4`), grand total 265 → 264. Reconciliation 0.
- **Stuti Bajaj** (row 418, E5251): Srishti Prasad → Swati Sharma (H E1139, J E4388, K Himanshu Gupta).
- **Radhika Sharma** (row 417, E5262): Srishti Prasad → Mayur Bajaj (H E0507, J E4409, K Shubham Sachdeva).
- People-cost table: Srishti 8 → 6 (`=467501/8*6`), Swati 4 → 5 (`=236244/4*5`), Mayur 4 → 5 (`=370832/6*5`). Grand total stays 264. Reconciliation checked after.

---

## 16. 5 Nov 2026: Slack report shows team size without brackets, plus a "How to read this" note (commit a429b78, deployed)

- **lib/ebitdaManagerReport.mjs `combineParsed`** (used for the Slack messages and pictures):
  - Team size is now only the latest month's count, or "-" if the manager is not in the latest month. It was "Nov (Oct)" before.
  - `combineSections` (the Quantum page tables) keeps the brackets on purpose.
- **`buildEbitdaReport`** takes an optional `howTo` text, shown as a second context block in message 1.
- **api/send-report.mjs `handleEbitdaManagerView`** builds `howTo` for every view:
  - EBITDA, revenue and costs definitions.
  - One line per month: the live month (last entry in EBITDA_MONTHS) reads "month to date, as on <date>"; earlier months read "full month, as reported; costs may update once actuals are final".
  - A Combined line when more than one month is shown.
  - A pointer to the Team Finder and Explain - Person tabs.
- The combined `noteText` no longer mentions brackets.
- **Verified live** in the Combined preview: 4 blocks in message 1, the How-to text is present, and AC table sizes read "3, 5, 3" (no brackets). Nothing was posted to Slack.
- **December:** the month lines follow EBITDA_MONTHS automatically, so no text change is needed.
- **Same day, later (commit 8f5fdc3):** the "How to read this" note was removed again (owner: not required). The `howTo` option stays in `buildEbitdaReport` but is no longer passed. The no-brackets team size stays.
- **Saloni Garg** confirmed: Team Mapping row 416 has Reporting To = Srishti Prasad (H E1909).

---

## 17. 5 Nov 2026: headcount pivots on "Mapping +People Costs" fixed (display only)

- The two pivot tables (A1 AC/SR/VAS, A41 Offline) count Team Mapping people by Reporting To.
- **Problem:** their Reporting To filter was a fixed list of manager names saved long ago. New team names were hidden: Aditya Gupta and Shubham Sachdeva in the AC pivot, Dhiman Dey in the Offline pivot. So Offline showed 59 instead of 60.
- **First attempt:** a custom-formula filter (`='Reporting To'<>"NA"`). It hid everything, so it was reverted the same minute.
- **Fix:** both pivots now list every current manager name except NA (67 names), and the source range is A2:L441.
- **After the fix:** AC 134, SR 58, VAS 14, Offline 60, matching the EBITDA - November team sizes.
- **Caution:** when a brand-new manager name appears, add it to the pivot's Reporting To filter (Pivot editor > Filters > Reporting To), or it will be hidden again.
- **Noticed, not changed:**
  - A61 shows a pre-existing #REF!.
  - The pivot counts the manager's own row, so for example Ashish Dhawan shows 8 and Vishesh Garg 9, while the typed people-cost table holds 7 and 8. That difference was already there.
- **A61 #REF! fixed:**
  - A61 held a third pivot (AC/SR/VAS by Reporting To and email, one row per person). It needs about 280 rows, so it ran into the typed people-cost table at row 297 and showed #REF!.
  - Moved the same pivot, same settings, to G1 (columns F:Z were empty), where it has room. A61 is now empty.

---

## 18. 5 Nov 2026: Mapping +People Costs clean-up after the owner's check

- **Rows 350-411 removed:**
  - A350 held a fourth pivot (Offline people by manager and email, no counts). E351:E411 held `=VLOOKUP(Bn,$A$298:$A$340,1,0)` checks, which showed #N/A.
  - A workbook-wide formula scan showed nothing reads rows 350-411. Only A298:C343 is read: by Team Mapping U3 / V3 and Explain - Person H4:H7.
  - Cleared A350:F411 (values and pivot).
- **Column D (per head) restored:**
  - My own updateCells writes earlier on 5 Nov put an empty `{}` in column D. With `fields: userEnteredValue`, that clears the cell. So D was blank for 12 rows: Tarun, Harsha, Ishant, Arya, Ayushi, Karan Bhushan, Kunal, Rishabh, Ankur, Mohit, Gautam, Dhiman.
  - D is display only; U3 computes C / B itself, so no number was affected.
  - D298:D343 is now `=IFERROR(Cn/Bn,"")` throughout.
  - **Lesson:** in updateCells, never pass `{}` for a cell you mean to skip; split the request instead.
- **E306** (Srishti Prasad) note updated with the later moves (Saloni in; Stuti and Radhika out).
- **Check:** reconciliation 0. November total cost 1,75,08,866 and EBITDA -1,16,57,677, unchanged.

---

## 19. 5 Nov 2026: Team Finder / Explain - Person range break fixed; November mapping CSV

- **Break found while exporting:**
  - Team Finder showed "No one matches", and Explain - Person showed blanks or 0.
  - Cause: inserting the 13 Offline joiners grew every `'Team Mapping'!X3:X700` reference to `X3:X713`. The fixed `'Explain helper'!AI1:AI698` did not grow, so the arrays had different lengths and the FILTER / XLOOKUP calls failed.
- **Fix** (20 formulas, findReplace):
  - `'Explain helper'!AI1:AI698` became `'Explain helper'!AI1:INDEX('Explain helper'!AI:AI,ROWS('Team Mapping'!G3:G713))`, and the same for the `$` form.
  - The helper range is now sized from the Team Mapping range, so future row inserts keep them in step.
  - Verified: Team Finder lists 439 people, and Nov revenue / cost match Team Mapping S1 / AB1.
- **No EBITDA numbers were affected.** These tabs only read.
- **docs/ebitda/November-2026-mapping-counted.csv:**
  - Every person counted in November (Team Mapping AE = Yes): 266 people. AC 134, SR 58, VAS 14, Offline 60, matching the EBITDA - November team sizes.
  - Columns: employee number, name, email, category, department, designation, team, manager employee number, senior manager, DOJ, marketing flag, status vs October, October team.
  - Status: Same as October 200, New in November 48, Moved team 18.
  - Gautam Makhija, Kunal Ramani and Rishabh Mahajan (Reporting To = NA) are not in the list. Only their centre and marketing costs appear, in the "not in a manager's team" block.

---

## 20. 5 Nov 2026: Shankey Sharma left, Mansi Mehrotra joined (November only)

- **Shankey Sharma** (E5234, shankey.sharma@, Team Mapping row 405, Ashish Dhawan's team, AC, DOJ 12 Oct 2026):
  - Reporting To was already NA when checked (owner had set it). Cleared Relevant for Marketing (O405).
  - People-cost table row 329 Ashish Dhawan: 7 → 6, C = `=403959.5/7*6` (per head 57,708.5 unchanged).
- **Mansi Mehrotra** (E5256, mansi.mehrotra@, row 442, SR, Consultant, DOJ 19 Oct 2026, marketing YES):
  - Owner had added the row with H:J blank. Filled H442:J442 = E1306 / Kavya Sahni / E0824 (K already Priyansh Singh Solanki).
  - Counted from November only (AE = Yes); the October workbook is untouched.
  - People-cost table row 320 Kavya Sahni: 4 → 5, C = `=279167/4*5` (team average 69,791.75).
- Row 442 was already inside every Team Mapping formula range (AE and cost columns filled), so no range change was needed.
- Grand total headcount stays 264. How It Works change log row 121.
- **Check:** reconciliation 0. November total revenue 58,51,189, cost 1,74,71,221, EBITDA -1,16,20,032 (month to date, after the change).

---

## 21. 5 Nov 2026: Vipul Kumar (intern) added under Shilpa; CSV refreshed

- **Source:** Shubham Bansal's Slack DM, 5 Nov 19:35 IST: `IN0622 Vipul Kumar 10/12/2026 Intern vipul.kumar2@leverageedu.com Shilpa`. Owner confirmed in the thread: Shilpa, SR, senior manager Shubham Sharma.
- **Team Mapping row 443:** A:L = IN0622 / Vipul Kumar / 10/12/2026 / (no DOE) / B2C - Online / Intern / vipul.kumar2@leverageedu.com / E1054 / Shilpa / E0148 / Shubham Sharma / SR. N = FALSE. O (marketing) left blank, like the other interns. Counted from November only (AE = Yes).
- **People-cost table row 316 Shilpa:** 4 → 5, C = `=294166/4*5` (team average 73,541.5) until his stipend is known. Grand total 264 → 265.
- **Mistake fixed in the same minute:** my first write went to row 315 (Swati Sharma) instead of 316. Swati restored to B = 5, C = `=236244/4*5` (2,95,305, the value it had). The original C formula text may have been written differently, but the value is identical.
- **Check:** reconciliation 0. November total cost 1,74,39,079, EBITDA -1,15,87,890 (month to date).
- **CSV `November-2026-mapping-counted.csv` refreshed:** Shankey Sharma out, Mansi Mehrotra and Vipul Kumar in. 267 people: AC 133, SR 60, VAS 14, Offline 60. Status: Same as October 200, New in November 49, Moved team 18.
- How It Works change log row 122.

---

## 22. 5 Nov 2026: Sahil Gulati left; G1 pivot rebuilt as the November people list

- **Sahil Gulati** (E5220, sahil.gulati@, Team Mapping row 422, Amit Tomar's team, AC, DOJ 12 Oct): owner set Reporting To = NA and confirmed he left. Cleared O422 (marketing). People-cost row 326 Amit Tomar 9 → 8, C = `=388749/9*8` (per head 43,194.33 unchanged). Grand total 265 → 264.
- **G1 pivot ("Mapping +People Costs"), the list Shubham Bansal uses to send people cost:**
  - Before: source Team Mapping A2:L441 (missed rows 442+), filter Category in AC/SR/VAS (no Offline), Reporting To filtered by a fixed name list that still included NA (leavers showed).
  - Now: source Team Mapping A2:AE800 (new rows are picked up up to 800), one filter AE (counted in November) = Yes, rows Category > Reporting To > Employee Name > Email, COUNTA of name. Subtotals per category and per team. No manual name list to maintain.
  - Fits in G:K above the people-cost table's columns (A:E), so no collision with row 298.
- **Check:** pivot Grand Total 266 matched the sheet before Sahil was found; after his removal it equals the refreshed CSV (266: AC 132, SR 60, VAS 14, Offline 60). Reconciliation 0.
- How It Works change log row 123.

---

## 23. 6 Nov 2026: Vishal Jain resigned

- **Vishal Jain** (E4837, vishal.jain@, Team Mapping row 17, AC, Manager - Business Development, DOJ 15 Jun 2026): owner said he left / resigned. Closes the open pointer "Vishal Jain team of 1 pending".
- Team Mapping I17 = NA. O17 (marketing) was already blank. AE17 now No; AD17 (October) stays Yes, October untouched.
- People-cost row 309 Vishal Jain: B 1 → 0, C 77,133.6 → 0 (row kept with the history in column E rather than deleted, so no table range shifts). D shows blank (IFERROR).
- Grand total 264 → 263. The G1 pivot drops him automatically (AE filter).
- CSV refreshed: 265 people (AC 131, SR 60, VAS 14, Offline 60).
- **Check:** reconciliation 0. November month to date on 6 Nov: cost 1,96,80,952, EBITDA -1,38,29,763 (the jump from 5 Nov is the extra day of cost, not this change).
- How It Works change log row 124.

---

## 24. 6 Nov 2026: November people cost switched to Bharti's actuals

- **Source:** Bharti pasted a table at `Mapping +People Costs`!A61:C108 (plain values, not a pivot): team (Reporting To), people count, monthly salary total, plus a note "Overall Manish's team cost - 2,70,11,893". Owner: these are **November actuals**; October also already uses actuals and must not change.
- **Method is unchanged** (owner asked to recall it before changing anything):
  - Own-team cost per person (Team Mapping U3) = team total (C) / team size (B) x share of month gone (EBITDA - November S4).
  - Shared cost per person (Team Mapping V3) = (total people cost `PnL Import`!U3 - SUM of all team totals C298:C343) / cost-base headcount (S2) x S4.
- **Changed inputs (live sheet only):**
  - `Mapping +People Costs`!B298:C343: Bharti's counts and totals, matched by team name. Sum 1,59,38,327 for 265 (was 1,53,19,652 for 263). Vishal Jain row kept at 0. Column D re-written as `=IFERROR(Cn/Bn,"")`; column E now says "November actual from Bharti (6 Nov 2026). Before: X people, Y" so every old value is kept.
  - Counts differ from ours only where Bharti counts the manager too: Ashish Dhawan 6 -> 7, Vishesh Garg 8 -> 9 (those match the people actually mapped to them).
  - `PnL Import`!U3: 2,74,39,397 (Sep P&L) -> 2,70,11,893 (November total), label in T3 updated. Shared cost is now 1,10,73,566 (was 1,21,19,745).
- **Biggest team changes:** Swati Sharma 2,95,305 -> 8,05,971 (flagged to the owner as high, about 1.6 L per head; owner said go ahead), Ashish +93,916, Gautam +80,833, Ishant -73,300, Vishesh +66,855, Rishabh Mahajan (Tharani) 87,580 -> 70,000.
- **October:** the October workbook has its own `PnL Import`!U3 (27,439,397) and its own people-cost table, checked before writing; nothing there was touched.
- **Check:** reconciliation 0 (6 Nov, month to date): revenue 75,84,177, cost 2,00,76,262, EBITDA -1,24,92,085. Quantum `/dashboard/manager-ebitda` November view shows the same totals (people cost 44,67,109).
- How It Works change log row 125.

---

## 25. 6 Nov 2026: reference, how November marketing (PM cost) is split today (no change)

Asked by the owner; recorded so later "where does marketing come from" questions can be answered by cell.
- **Total:** `'EBITDA - November'!S5` = `SUMIFS('PnL Import'!N2:N1200, 'PnL Import'!A2:A1200, 'PnL Import'!U1)` = PM Cost (column N of the imported `Daily P&L` tab, `'PnL Import'!A1` IMPORTRANGE) for the current month. 6 Nov: 56,15,857.
- **Offline centres:** share `S16` = `SUM('Offline Mapping - Sep''26'!E2:E16)` (31,78,815) / `'PnL Import'!U6` (September PM cost 3,58,00,000) = 8.88% (still September's ratio). S5 x S16 = 4,98,653, split across the 15 centres by their column E weight and added to the centre manager's row (column F email) in `'Team Mapping'!Y3`. Kunal Ramani (Mumbai + Pune) 82,768, Mohit Sharma (NSP + Gurgaon) 52,934, Gautam (Model Town) 61,550, etc. Offline coaches get 0.
- **Nigeria / Malaysia:** `S12` / `S13` from tab `'NM Spend Extract'` (BigQuery `chatbot_marketing.marketing_table_v1`, NOT from the PM cost column): 4,08,080 / 14 people (`S14`) = 29,149 each; 25,648 / 3 (`S15`) = 8,549 each. `S9` = S12 + S13.
- **Rest:** S5 x (1 - S16) - S9 = 46,83,477, split over `S11` = 138 people (column O = YES, outside Nigeria / Malaysia) = 33,938 each. Formula in `'Team Mapping'!Y3`.
- Check: 4,98,653 + 4,33,728 + 46,83,477 = 56,15,857.
- Known stale text: How It Works B36 still says Nigeria spend is split over 19 people (it is 14). Not fixed yet.
- Owner rule (saved to memory): always cite the exact tab and cell, never "given by Finance".

---

## 26. 6 Nov 2026: AGREED, NOT YET BUILT -- new November people-cost split (upskilling out, SM + AD pot)

Owner's inputs at `'Mapping +People Costs'!A114:C119`:
| Cell | Label | Value |
|---|---|---|
| B114 | Total B2C (Manish's team, November) | 2,70,11,893 |
| B115 | B2C SR AC VAS Offline actual (team totals) | 1,59,38,327 |
| B116 | Upskilling (October 14,14,585 + November 14,14,585) | 28,29,170 |
| B117 / C117 | SM + AD cost / people | 23,71,000 / 243 |
| B119 / C119 | Remaining / people | 58,73,396 / 265 |

- **Why:** in October the unallocated (shared) people cost wrongly included upskilling. October is NOT corrected (decisions were made on it). Instead both months' upskilling (2 x 14,14,585) is taken out of November's shared cost. This lowers November cost by 28.29 L and so improves November and Combined EBITDA; some people negative in October will show positive in Combined.
- **New split (November only, each pot x days gone, like today):**
  1. Team actuals (B115) per team, as today.
  2. Upskilling (B116) removed, carried by nobody.
  3. SM + AD (B117) split equally over everyone counted EXCEPT Soumitra Chaturvedi's whole team (17) and Varsha Baliyan's whole team (5): 265 - 22 = 243. Reason: Soumitra and Varsha report directly into the hierarchy and their own salaries are already inside their team totals (see `'Mapping +People Costs'!G:K` and Bharti's `A61:C107`, same counts). Do NOT describe this as "counted elsewhere".
  4. Remaining (B119) split equally over all 265.
- **Open choice:** count 243 / 265 live from Team Mapping (my recommendation) or use the typed C117 / C119.
- **Not done yet:** owner said "don't implement". When built: change `'Team Mapping'!V3` (shared people cost) to the two-pot formula, keep October workbook untouched, check reconciliation 0, check Quantum November and Combined views, log here and in How It Works.

---

## 27. 6 Nov 2026: deep review of sheet vs Quantum vs Slack; November range bug fixed

**Review (owner asked "is everything exact"):** pulled `type=ebitda_manager_view` for oct / nov / combined from Quantum (the page and the Slack messages are both built from this one read) and compared with the sheet tabs.
- **October:** Quantum = `'EBITDA - October'` in the October workbook exactly (revenue 10,67,90,957, cost 14,06,47,051, EBITDA -3,38,56,094, 255 people). Its Team Mapping ends before row 438, so the 441 limit never mattered there. Not touched.
- **Combined:** `'EBITDA - Combined'` = Quantum combined = October + November exactly.
- **Slack header figures** (e.g. November revenue 75.6 L) leave out the "Not in a manager's team" block by design (22,500 revenue / 1,94,873 cost in November).
- **November bug found:** every formula on `'EBITDA - November'` read `'Team Mapping'!X3:X441` (the four manager-table LETs, the difference block A110, reconciliation C153:C154, and S7, S8, S10, S11, S14, S15). Team Mapping now has rows to 443, so Mansi Mehrotra (442) and Vipul Kumar (443) were missing from the November tables. The reconciliation had the same 441 limit, so it still showed 0 and hid the gap. S2 (cost base 265) was open-ended, so shared cost was already divided by 265 while only 263 people appeared in the tables. Kavya Sahni and Shilpa showed 4 people instead of 5.
- **Fix:** findReplace on `'EBITDA - November'` `$441` -> `$800` (106 occurrences in 12 formulas) plus `3:L441`, `3:S441`, `3:AB441` -> `...800` (the reconciliation); then an all-sheet `$441` -> `$800` (5 formulas, Revenue Adjustments). Blank rows up to 800 are ignored by the existing `G<>""` / category filters.
- **After:** November headcount 263 -> 265 (269 with the "not in a manager's team" block), cost 2,12,74,321 -> 2,13,50,459 (+76,138), EBITDA -1,36,90,144 -> -1,37,66,282, people cost 45,01,982 = 2,70,11,893 x 5/30 exactly, marketing rows (S11) 138 -> 139. Reconciliation 0. Quantum November and Combined re-read and match (Kavya 5, Shilpa 5; Combined shows "5 (4)").
- **Lesson:** a fixed row limit hides new joiners and the reconciliation shares the same blind spot. When adding rows past 800, extend again (or switch to open ranges).
- **Still stale (text only):** `'EBITDA - November'!A2` and the Quantum page summary say "costs are September totals"; people cost is now November actual (product / corp / rent are still September). How It Works B36 still says 19 Nigeria people (14).

---

## 28. 6 Nov 2026: stale wording fixed (text only, no numbers)

- `'EBITDA - November'!A2` (the subtitle Quantum shows under the title, and the sheet's own line 2) was "costs are September totals pro-rated to X/Y". Now: "people cost is <month> actual, other costs are September totals, all pro-rated to X/Y of the month". The month name comes from S17. The Quantum page reads this cell, so no code change was needed.
- `'How It Works'!B36` said Nigeria spend is split over 19 people; it is now a formula reading `'EBITDA - November'!S14` / `S15` (14 / 3 today), so it cannot go stale again.
- October workbook text left as is (owner: never touch October), even though its A2 also says "September totals".
- How It Works change log row 128.

---

## 29. 6 Nov 2026: Swati Sharma team corrected; clarification of what is live vs agreed

- Owner corrected Bharti's table: `'Mapping +People Costs'!C90` Swati Sharma 8,05,971 -> 2,80,971 (Grand total there 1,54,13,327; B115 also reads 1,54,13,327). Copied to the live team total `C315` = 2,80,971 (D315 formula kept; E315 note updated).
- Effect: team totals 1,59,38,327 -> 1,54,13,327; shared pot (still the CURRENT method, one pot over 265) 1,10,73,566 -> 1,15,98,566. Total people cost unchanged at 2,70,11,893 x 5/30 = 45,01,982 (`'EBITDA - November'!H13`). Swati's team carries 5,25,000/month less, everyone carries about 1,981/month more. Reconciliation 0.
- **Clarified to the owner:** the 243 / 265 two-pot split with upskilling removed (section 26) is still NOT built. With it, November's total people cost would become (2,70,11,893 - 28,29,170) x 5/30 = 40,30,454, and the remaining pot (B119) is now 63,98,396 (because B115 dropped by 5,25,000).
- How It Works change log row 129.

---

## 30. 6 Nov 2026: BUILT the November split from section 26 (upskilling out, SM + AD pot)

- **New cell** `'EBITDA - November'!R19:S19` "Cost-base people for the SM + AD split": `=S2-SUMPRODUCT(REGEXMATCH('Team Mapping'!$L$3:$L$800&"","^(AC|VAS|SR|Offline)$")*((TRIM(I)="Soumitra Chaturvedi")+(TRIM(I)="Varsha Baliyan")))` = 243 (265 - 17 - 5), live, so joiners/leavers adjust it. Owner chose live counts over the typed C117 / C119.
- **`'Team Mapping'!V3` (shared people cost per person) rewritten:**
  - Before: `('PnL Import'!U3 - SUM('Mapping +People Costs'!C298:C343)) / S2 x S4` (one pot over 265).
  - Now: `( (U3 - SUM(C298:C343) - 'Mapping +People Costs'!B116 - 'Mapping +People Costs'!B117) / S2 + IF(team is Soumitra Chaturvedi or Varsha Baliyan, 0, B117 / S19) ) x S4`.
  - Inputs: U3 2,70,11,893 (same as B114); team totals SUM(C298:C343) 1,54,13,327 (= B115); B116 upskilling 28,29,170; B117 SM + AD 23,71,000. Edit B116 / B117 to change the pots.
- **Per person per month:** remaining pot 63,98,396 / 265 = 24,145; SM + AD 23,71,000 / 243 = 9,757. Soumitra / Varsha teams carry 24,145, everyone else 33,902. On 6 Nov (x 5/30): 4,024 and 5,650 (checked on rows 18-19 and 58).
- **Result (6 Nov, month to date):** people cost 45,01,982 -> 40,30,454 (= (2,70,11,893 - 28,29,170) x 5/30 exactly), total cost 2,13,50,459 -> 2,08,78,931, EBITDA -1,37,66,282 -> -1,32,94,754. Reconciliation 0.
- **October:** unchanged (Quantum October still 14,06,47,051 cost). Combined = October + November (16,15,25,982 cost). Quantum Oct / Nov / Combined re-read and match the sheet; the Slack report is built from the same read.
- `'Explain - Person'!D19:E19` reworded to show the two pots and the Soumitra / Varsha exclusion.
- How It Works change log row 130.

---

## 31. 6 Nov 2026: Rishabh Mahajan and Kunal Ramani's centre marketing moved into their team rows

- **Why they sat in Difference:** the manager tables add up only people whose Reporting To is the manager. Rishabh (Team Mapping row 288), Kunal (row 305) and Gautam (row 283) are themselves Reporting To = NA, but their own rows carry their centres' costs (Team Mapping Y marketing, Z offline centre). So their own costs landed in the Difference block. Gautam was already handled by `'Revenue Adjustments'!A34` ("manager whose own marketing spend is counted in their row"; the Offline table LET adds `SUMIFS(ownm,ownn,m)` to marketing and cost, and the Difference block subtracts it via `mvf`).
- **Change:** `'Revenue Adjustments'!A35` = Rishabh Mahajan, `A36` = Kunal Ramani (B35 / B36 fill themselves from Team Mapping Y).
- **Result (6 Nov):** Rishabh's team row marketing 37,341, Kunal's 87,320, now in the Offline table. Difference block marketing 1,24,662 -> 0, cost 1,94,873 -> 70,211. Totals unchanged, reconciliation 0.
- **Still in Difference:** their offline centre cost (Rishabh 8,386, Kunal 57,325; Team Mapping Z), because the A34:A40 list only moves marketing; and Khushi Yadav's November AC sale (22,500 revenue, 4,500 product cost; she left 31 Oct, Reporting To NA). Not fixed (owner asked one step at a time).
- How It Works change log row 131.

---

## 32. 6 Nov 2026: their offline centre cost moved too; Difference block cleaned

- **New column** `'Revenue Adjustments'!C33:C40` "Own offline centre cost (from Team Mapping Z)": `=IF(A34="","",SUMIFS('Team Mapping'!$Z$3:$Z$800,'Team Mapping'!$B$3:$B$800,A34))`, same for rows 35-40.
- **`'EBITDA - November'!A87` (Offline table LET):** added `ownz,'Revenue Adjustments'!$C$34:$C$40`; offline centre column now `SUMIFS(offv,rp,m,okm,1)+SUMIFS(ownz,ownn,m)`; total cost adds `+SUMIFS(ownz,ownn,m)`.
- **`'EBITDA - November'!A110` (Difference block LET):** offline centre `offv*(1-mvf)`, cost `csv-(mktv+offv)*mvf`, EBITDA `rvv-csv+(mktv+offv)*mvf`; row filter `rvv+csv-(mktv+offv)*mvf>0`, so listed managers no longer appear as all-zero rows.
- **Result (6 Nov):** Rishabh Mahajan team row: marketing 37,341 + offline centre 8,386 (cost 84,302). Kunal Ramani team row: marketing 87,320 + offline centre 57,325 (cost 4,15,642). Difference block = only Khushi Yadav (22,500 AC revenue, 4,500 product cost), headcount 1. Totals unchanged (cost 2,08,78,931, EBITDA -1,32,94,754); reconciliation 0; Combined unchanged in total; Quantum November re-read matches.
- October workbook not touched.
- How It Works change log row 132.

---

## 33. 6 Nov 2026: Khushi Yadav's November AC sale moved to Aman Raj Keshari

- **Why:** Khushi Yadav (Team Mapping row 235, khushi.yadav@, AC, left 31 Oct, Reporting To NA) still has an AC sale in the November CIB tab: 22,500 after the 10% refund, product cost 4,500. With Reporting To NA it sat in the Difference block.
- **Change:**
  - `'Revenue Adjustments'!A7:D7` = khushi.yadav@leverageedu.com / Khushi Yadav / Aman Raj Keshari / NO. Row 7's E/F formulas already read revenue from `'Team Mapping'!Q/R` by email (the row used earlier for Akash Singh); G7 product cost 4,500, I7 cost 4,500.
  - She is still in Team Mapping, so to avoid counting her twice:
    - `'EBITDA - November'!A110` (Difference) filter adds `NOT(ISNUMBER(MATCH('Team Mapping'!$G$3:$G$800,'Revenue Adjustments'!$A$4:$A$30,0)))`.
    - `'EBITDA - November'!C153` / `C154` (reconciliation, Team Mapping side) now subtract the Team Mapping revenue (S) / cost (AB) of any email listed in `'Revenue Adjustments'!A4:A30`. The missing coaches (Luna, Nikita, Harsh) are not in Team Mapping, so they are unaffected.
- **Result (6 Nov):** Aman Raj Keshari AC revenue 36,000 -> 58,500, product cost +4,500. Difference block empty. Totals unchanged (revenue 75,84,177, cost 2,08,78,931, EBITDA -1,32,94,754); reconciliation 0; Quantum November and Combined re-read OK (Combined Difference rows are October's).
- **Rule for later:** any leaver whose sale still lands in the CIB can be moved the same way: add their email, name and old manager in a free row of `'Revenue Adjustments'!A4:A30` whose E/F read Team Mapping (like row 7). Note rows 4-6 / 8-30 read the 'Missing coaches' tab, not Team Mapping; only row 7 reads Team Mapping.
- October workbook not touched.
- How It Works change log row 133.

---

## 34. 6 Nov 2026: final three-way check (sheet = Quantum page = Slack report), no changes

- **Slack vs Quantum data:** every manager row in the 4 Slack tables, for October, November and Combined (45 / 45 / 48 managers), matched name, team size, SR / AC / VAS / total revenue, total cost and EBITDA (Slack shows lakhs to 1 decimal, crore above 100 L). Slack headline figures equal the manager-table totals (October 10.65 Cr / 13.96 Cr / -3.31 Cr, November 75.8 L / 2.09 Cr / -1.33 Cr, Combined 11.41 Cr / 16.04 Cr / -4.64 Cr).
- **Quantum page:** for each of the three views, every manager's revenue, cost and EBITDA and the grand totals appear on the rendered page exactly.
- **Sheet:** row counts per table match (Oct AC 18 / SR 10 / VAS 2 / Offline 15; Nov 19 / 10 / 2 / 14; Combined 20 / 10 / 2 / 16) and spot-checked manager rows match to the rupee; Combined = October + November per manager (e.g. Kunal Ramani revenue 26,38,876 + 90,000 = 27,28,876). Reconciliation 0 on every tab.
- **By design (not errors):** the Slack report leaves out the "Not in a manager's team" block; October's own Difference rows (Shafein Tauheid, Kunal Ramani's October centre costs, Gautam 0) stay in October and therefore in Combined's Difference block, because October is not changed.

---

## 35. 6 Nov 2026: Muhammad Haziq Maricar and Himanya Singh removed (November only)

- **Muhammad Haziq Maricar** (MY003, muhammad.haziq@, Team Mapping row 169, B2C - Malaysia, Ummi Adibah Binti Robai's team, AC): resigned. I169 = NA, O169 (marketing) cleared. People-cost row 314 Ummi: 3 -> 2, C = `=336780/3*2` (Bharti's November actual at team average).
- **Himanya Singh** (himanya.singh2@, row 402, Swati Sharma's team, AC, joined 3 Nov): removed per owner. I402 = NA, O402 cleared. People-cost row 315 Swati: 5 -> 4, C = `=280971/5*4`.
- **Knock-on (all automatic):** cost base `'EBITDA - November'!S2` 265 -> 263; SM + AD base `S19` 243 -> 241; Malaysia people `S15` 3 -> 2 (Malaysia spend 25,648 now split over Ummi and Farha); rent / laptop bases moved by one each.
- **Result (6 Nov data):** Ummi team 2 people, cost 1,16,248; Swati team 4 people, cost 3,43,018. November totals unchanged (cost 2,08,78,931, EBITDA -1,32,94,754): fixed monthly costs are re-split, not reduced. Reconciliation 0; Quantum November re-read matches.
- **Noticed, not caused by this change:** earlier on 6 Nov the offline marketing share `S16` moved 8.88% -> 7.91% and marketing-YES rows rose (someone edited the Offline Mapping / P&L or Relevant for Marketing flags). Not investigated.
- October untouched. How It Works change log row 134.

---

## 36. 6 Nov 2026: leavers' salaries also removed from the November total

- Owner confirmed: a leaver's salary comes out of the total people cost too, not only out of their team (otherwise it is spread over everyone else as shared cost).
- `'PnL Import'!U3` = `=27011893-336780/3-280971/5` = 2,68,43,439 (Haziq 1,12,260 and Himanya 56,194, both at team average; replace with Bharti's exact salaries when given, in both this cell and C314 / C315 of the people-cost table). Label T3 updated.
- `'Mapping +People Costs'!B114` changed from a typed 27,011,893 to `='PnL Import'!$U$3` so the owner's summary block follows the live total.
- **Result (6 Nov data):** people cost 40,30,454 -> 40,02,378 (= (2,68,43,439 - 28,29,170) x 5/30), total cost 2,08,78,931 -> 2,08,50,855, EBITDA -1,32,94,754 -> -1,32,66,678. Combined people cost 3,14,90,014. Reconciliation 0; Quantum Nov / Combined match.
- **Display-only cells not linked:** `'Mapping +People Costs'!B115` (reads Bharti's table total 1,54,13,327, live team total is now 1,52,44,873), C117 (typed 243, live S19 = 241), C119 (typed 265, live S2 = 263), so B118 / B119 there no longer match the live split. The live remaining pot is 2,68,43,439 - 1,52,44,873 - 28,29,170 - 23,71,000 = 63,98,396 over 263. Formulas do not read these cells.
- **Rule going forward:** every leaver = Reporting To NA + marketing cleared + team total minus their salary + U3 minus the same salary.
- How It Works change log row 135.

---

## 37. 6 Nov 2026: summary block A114:C119 linked to the live numbers

- `'Mapping +People Costs'!B115`: `=C108` (Bharti's pasted table total) -> `=SUM($C$298:$C$343)` (the team totals the formulas actually use).
- `C117`: `=C119-B62-B95` (Bharti's counts for Soumitra / Varsha) -> `='EBITDA - November'!$S$19`.
- `C119`: typed 265 -> `='EBITDA - November'!$S$2`.
- B114 already reads `'PnL Import'!U3` (section 36). B116 (upskilling, `=1414585*2`) and B117 (SM + AD, 23,71,000) stay typed; `'Team Mapping'!V3` reads them, so editing them changes the split.
- Now shows: total 2,68,43,439, team actuals 1,52,44,873, upskilling 28,29,170, SM + AD 23,71,000 over 241, remaining 63,98,396 over 263. Numbers unchanged; display only.
- How It Works change log row 136.

---

## 38. 7 Nov 2026: November now to 6 Nov; Sambhav Sethi's SR deposit counted via a new "Other email" column

- **Sources checked on 7 Nov:** `'EBITDA - November'!S4` = 6/30. CIB Import has rows up to 06/11/26. `'PnL Import'` 06-Nov-2026 PM cost filled later in the day (9,92,783; S5 68,18,541 -> 78,11,324). NM Spend Extract refreshed (Nigeria 4,70,736, Malaysia 30,929). SR Deposits has no date column.
- **Unmatched revenue found:** (1) SR Deposits row `sambhav.sethi@leverageedu.com` (1 deposit, 2,62,500) vs Team Mapping G324 `sambhav.sethi2@` (Kushal Sharma's Offline team); owner confirmed same person. (2) CIB `hemanya.singh2@` AC sale 1,88,989 (1,70,090 after 0.9), Team Mapping has `himanya.singh2@`; shows on 'Missing coaches'. Not fixed yet (asked the owner).
- **Change:** Team Mapping had only 31 columns (A:AE); appended column AF "Other email (if SR Deposits or CIB use a different email for this person)". AF324 = sambhav.sethi@leverageedu.com. `'Team Mapping'!P3` now `=MAP($G3:$G,$AF3:$AF,LAMBDA(g,a,IF(g="","",(SUMIFS(SR by g)+IF(a="",0,SUMIFS(SR by a)))*262500)))`. Q (AC) / R (VAS) not changed.
- **Mistake caught:** the first P3 write referenced AF before the column existed and errored (SR revenue showed 0, reconciliation #VALUE!) for under a minute; restored the original formula, appended the column, then re-applied. Verified after.
- **Result (1 to 6 Nov):** Kushal Sharma SR 2,62,500; November revenue 87,16,494 -> 89,78,994, cost 2,44,16,089, EBITDA -1,56,99,595 -> -1,54,37,095. Combined revenue 11,57,69,951, cost 16,50,63,189, EBITDA -4,92,93,238. Reconciliation 0. Quantum + Slack re-checked: all 45 / 48 managers match; Slack headline November 89.8 L / 2.44 Cr / -1.54 Cr, 4 of 45 in profit.
- **Team Finder:** A5 (Manager filter) was blank, so it showed "No one matches"; reset to All (441 people).
- How It Works change log row 137.

---

## 39. 7 Nov 2026: Himanya Singh's November AC sale counted under Swati Sharma

- CIB row 5 Nov, student Chehak Kohli, coach `hemanya.singh2@leverageedu.com` (Team Mapping row 402 has `himanya.singh2@`, and she is Reporting To NA from November), AC 1,88,989 -> 1,70,090 after 0.9. It sat on 'Missing coaches' and was counted nowhere.
- `'Revenue Adjustments'!A8:D8` = hemanya.singh2@leverageedu.com / Himanya Singh / Swati Sharma / NO. Row 8 reads 'Missing coaches' (E8 1,70,090, G8 product cost 34,018, I8 34,018). No headcount, no person costs. No double counting: her Team Mapping row never matched this email.
- **Result (1 to 6 Nov):** Swati AC revenue 3,06,162 -> 4,76,252, EBITDA +50,035 (in profit). November revenue 89,78,994 -> 91,49,084, cost 2,44,50,107, EBITDA -1,54,37,095 -> -1,53,01,023. Combined revenue 11,59,40,041, cost 16,50,97,207, EBITDA -4,91,57,166. Reconciliation 0.
- **Final three-way check:** Quantum and Slack re-read: 45 / 48 managers match the sheet on every figure; Slack headline November 91.5 L / 2.45 Cr / -1.53 Cr, 5 of 45 managers in profit; Combined 11.56 Cr / 16.40 Cr / -4.84 Cr. Ready to post.
- How It Works change log row 138.

## 40. 13 Nov 2026: Combined view moves leavers' October numbers to the manager their people went to

Owner's choice: option B (follow each person). October itself (October workbook, tab `EBITDA - October`, and the October report) is NOT changed. Only the Combined view (sheet tab `EBITDA - Combined`, Combined page view, Combined Slack report) changes.

**Moves (all inside the same team, so team totals and the grand total do not change):**
| Leaver | October numbers go to | What moves |
|---|---|---|
| Vishal Jain (AC) | Mayur Bajaj | Diksha Chhabra's October row: revenue 9,43,231, cost 7,12,069, 1 person |
| Vishal Jain (AC) | Shubham Sachdeva | Rest of Vishal's row (Vishal 0 / 2,82,503; Rukhsar 3,85,106 / 6,00,444; Mohini 4,39,271 / 6,11,277; Dipika 1,35,000 / 5,50,423), 4 people |
| Tushita Jolly (Offline) | Mohit Sharma | Her whole row (Tushita, Lakshya, Soumik), 3 people |
| Prashanth P (Offline) | Rishabh Mahajan | His whole row (Prashanth, Tharani, Parul), 3 people |

**Sheet (`EBITDA - Combined`):**
- A160:O170 "October moves" table. Each move is a minus row (leaver) and a plus row (receiver). Row 170 = net, must be 0 (it is).
  - B163/B166/B168 = minus the leaver's October size from `'EBITDA - October'!B18:B106`; C163/C166/C168 = minus his October row (`MAP(SEQUENCE(1,12), -SUMIFS('EBITDA - October'!C:N col, A = name))`).
  - C164 (Mayur) = Diksha's October row from helper row 172.
  - C165 (Shubham Sachdeva) = -(C163:N163) - C164:N164 (Vishal's row minus Diksha).
  - C167 / C169 = minus the leaver row.
- A171:O172 helper: `C172 = FILTER(IMPORTRANGE(October workbook, 'Team Mapping'!P3:AB800), IMPORTRANGE(..G3:G800) = "diksha.chhabra@leverageedu.com")` (October Team Mapping P:AB). Mapping into the table: People = U+V, Corp salary + OH = W+X, EBITDA = S - AB.
- Manager tables A18, A51, A74, A87: LET now adds `SUMIFS(moves column, moves name, x)` and drops any name with a negative People in the moves table (the leavers). Size bracket = October size + people moved in (Mayur 5 (7), Shubham Sachdeva 5 (4), Mohit Sharma 6 (6), Rishabh Mahajan 1 (3)). LET names `u0/os/ot` gave #ERROR!, renamed `ua/osz/otz`.
- A2 explanation text updated.
- Checked: team title rows unchanged (AC 4,29,24,229 revenue etc.), Vishal / Tushita / Prashanth gone from the tables.

## 41. 13 Nov 2026: Senior manager view (October, November, Combined)

- Senior manager = Team Mapping column K on the manager's OWN row (`XLOOKUP(manager, 'Team Mapping'!B3:B800, K3:K800)`); blank = "Not in Team Mapping". Managers from the four team tables (AC, SR, VAS, Offline) are added up per senior manager. Difference block not included (same as team tables).
- Sheet, all on `EBITDA - Combined` (no new tab):
  - A175 explanation.
  - A178 Combined (reads this tab's own tables, so it has the moves), header 179, table from A180 (column O = managers listed). Size "N (O)" summed from the text.
  - A203 November (from `EBITDA - November`), table from A205.
  - A228 October as reported, no moves (from `EBITDA - October`), table from A230.
  - Title rows B:N = totals (`BYCOL` sums). Checked: totals = sum of the four team tables (Combined revenue 11,96,67,556, cost 18,06,81,458; October 10,65,00,243; November 1,31,67,313).
- Data notes seen while building: several centre heads are their own senior manager in column K (Shubham Sachdeva, Rishabh Mahajan, Gautam Makhija, Kunal Ramani), and Kunal Ramani's team rows say Mandeep Sharma in K while his own row says Kunal Ramani. The table follows the manager's own row.

## 42. 13 Nov 2026: Quantum page and Slack report follow the sheet (commit `ca15031`)

- `lib/ebitdaManagerReport.mjs`: `readEbitdaTab(sheetId, tab, a1)`; `EBITDA_COMBINED_TAB`; `sizeOf` reads "5 (7)" as 5 for Slack; `extractSeniorManagers(grid, label)` finds "Senior managers: <Combined|November|October>"; `buildEbitdaReport` adds a "Senior managers" Slack message (native table + picture in its thread) when `opts.seniorManagers` is passed; `teamPicture` takes optional `title` / `firstCol`.
- `api/send-report.mjs` `handleEbitdaManagerView`: always reads `'EBITDA - Combined'!A1:O260` once. Combined view now = that tab as it is (`parseEbitdaView` / `extractEbitdaViewSections` on it), no longer a sum done in code (`combineParsed` / `combineSections` kept but unused), so page = sheet = Slack by construction. Every view gets the matching senior manager table. Combined note text says leavers are shown under the manager their people went to.
- `src/pages/ManagerEbitdaDashboard.jsx`: "Senior managers: ..." card after the team-wise view, with a Total row. Session cache key v2 -> v3.
- Verified live (13 Nov): Combined SM table 12 senior managers, totals 263 (252) / revenue 11,96,67,556 / EBITDA -6,10,13,902, same as sheet; November 263 / 1,31,67,313 / -2,79,42,867; October 252 / 10,65,00,243 / -3,30,71,035. Slack Combined has 6 messages (header, 4 teams, senior managers with picture). No Vishal / Tushita / Prashanth rows in Combined tables. Nothing posted to Slack.

## 43. 13 Nov 2026: Combined team size shows the current (November) size only, no brackets

Owner's rule (repeated): headcount is never added or bracketed across months; only the current team size is shown. The Combined tab had "5 (7)" style sizes (November, October in brackets), and the Quantum page showed them because it reads that tab. Slack already showed the current size only.

Changed on `EBITDA - Combined` (no code change; page and Slack read this tab):
- B8 `=ARRAYFORMULA('EBITDA - November'!B8:B13)` (was November & " (" & October & ")").
- B16, B49, B72, B85, B108 = the November title-row size (`='EBITDA - November'!B16` etc.).
- Manager tables A18 / A51 / A74 / A87 and Difference A110: size = the manager's November size, "-" if not in November (the bracket part and the "October size + people moved" part removed).
- Senior manager Combined table A180: size = sum of the managers' current sizes (`f(2)`); title B178 `=SUM(B180:B201)`.
- A2 note: "Team size is the current (November) team size only; headcount is never added across months."
- Checked live: Combined page, team tables, senior manager table and Slack all show current sizes only (AC 129, SR 60, VAS 14, Offline 60, total 263; no "N (M)" anywhere in the API response).

## 44. 13 Nov 2026: Team Mapping S (Total revenue) and T (Product cost) now cover every row

- Found after posting the Combined report to #dashboard-testing (13:29 IST): Joydeep Mohanty's row showed AC ₹1,80,296 but Total revenue 0. Cause: Team Mapping S and T were row-by-row formulas (`=SUM(Pn:Rn)`, `=(Qn*0.2+Rn*0.9)`) filled only to row 394 plus row 441; rows 395-440 and 442-443 had none. The only sale in those rows: Suraj Kumar (row 399, Joydeep's team, active), AC ₹1,80,296. The reconciliation stayed 0 because both sides read column S.
- Fix: S4:T800 cleared; S3 = `MAP($G3:$G800,$P3:$P800,$Q3:$Q800,$R3:$R800,LAMBDA(g,p,q,r,IF(g="","",SUM(p,q,r))))`, T3 = `MAP($G3:$G800,$Q3:$Q800,$R3:$R800,LAMBDA(g,q,r,IF(g="","",N(q)*0.2+N(r)*0.9)))`. Any row added later is covered.
- Effect (1-12 Nov): revenue 1,57,16,360 -> 1,58,96,656 (+1,80,296), cost 4,31,64,843 -> 4,32,00,902 (+36,059). Reconciliation 0. The report posted at 13:29 is from before this fix.
- Rollback: per-row formulas `=SUM(Pn:Rn)` and `=(Qn*0.2+Rn*0.9)` in rows 3-394 and 441.

## 45. 13 Nov 2026: Soumitra Chaturvedi and Varsha Baliyan are their own senior managers

- Owner: Manish Kumar Singh is CBO, not a senior manager. Both managers' own Team Mapping column K says Manish Kumar Singh, so they were grouped under him.
- `EBITDA - Combined`!A254:A256: new list "Not a senior manager (above SM level)", A256 = Manish Kumar Singh (room to A260). A manager whose column K names someone in that list stands as their own senior manager.
- A180 / A205 / A230 senior manager formulas: `IF(ISNUMBER(MATCH(k,$A$256:$A$260,0)),x,k)`.
- Now 13 senior managers: Shafein Tauheid, Varsha Baliyan, Kunal Ramani, Shubham Sharma, Rishabh Mahajan, Priyansh Singh Solanki, Rahul Agarwal, Soumitra Chaturvedi, Shubham Sachdeva, Gautam Makhija, Himanshu Gupta, Deepak Panwar, Mohd Saud Khan. Totals unchanged. Page and Slack checked live (13 rows).
- No change in Team Mapping.

---

## 46. 14 Nov 2026: why Deepak Panwar's senior manager figure differs from a Team Mapping column K filter (no change)

- Team Mapping filtered on column K = "Deepak Panwar" gives AC 6,62,841 (Piyush Thakur 4,24,341, Aryan Gupta 1,26,000, Harsh Bhardwaj 90,000, Pratik Sharma 22,500).
- Quantum / Slack senior manager row gives 6,85,341. The 22,500 gap is Khushi Yadav (`'Revenue Adjustments'` row 5, not in Team Mapping), counted under Aman Raj Keshari, whose senior manager is Deepak.
- Senior manager list source: Team Mapping column K, read on each MANAGER's own row (manager name matched to column B); the manager's whole team row (incl. Revenue Adjustments coaches) rolls up to that senior manager. A K value in the "Not a senior manager" list (Manish Kumar Singh) makes the manager their own senior manager.
- So a column K filter over all rows always misses Revenue Adjustments coaches.

## 47. 14 Nov 2026: Combined -- Kunal Ramani and Shafein Tauheid moved out of "Not in a manager's team"

- **Why Kunal sat alone (October only):** a team row adds up rows whose Reporting To (column I) is the manager. Kunal's own Team Mapping row has Reporting To = NA, and his centres' October costs (marketing 5,27,095, offline centre 3,43,951) sit on his own row, so they fell into the Difference block. November was already fixed on 6 Nov (section 31). Gautam's October leftover row was 0.
- **Shafein Tauheid:** his own October sales (AC 81,000 + VAS 2,09,714 = 2,90,714, product cost 2,04,943) also sat in Difference. Owner chose Ravi Pratap Singh Chauhan's VAS row.
- **EBITDA - Combined** (done through the Sheets UI in Chrome):
  - 4 rows inserted above the old row 169 (Rishabh Mahajan), so the moves range in all four block LETs became `$A$163:$N$173`:
    - 169 `Kunal Ramani`, size 0, C169 `=CHOOSEROWS(FILTER('EBITDA - October'!$C$110:$N$149,'EBITDA - October'!$A$110:$A$149="Kunal Ramani"),1)`
    - 170 `Difference: Kunal Ramani`, size 0, C170 `=ARRAYFORMULA(-C169:N169)`
    - 171 `Ravi Pratap Singh Chauhan`, size 0, same lookup for "Shafein Tauheid"
    - 172 `Difference: Shafein Tauheid`, size 0, C172 `=ARRAYFORMULA(-C171:N171)`
    - Notes in O169:O172. Net row (now 174) still 0.
  - A110 Difference formula: adds `SUMIFS(INDEX(m,,c),mn,"Difference: "&x)` (m = `$A$163:$N$173`) and drops rows where total revenue and total cost are both 0; shows "No one left" when empty (Gautam's zero row is gone too).
  - Team title rows were October title + November title, which ignores moves that are not net zero inside a team. Now each title row adds up its own block: C16 `=BYCOL(C18:N47,LAMBDA(x,SUM(x)))`, C49 (51:70), C72 (74:83), C85 (87:106), C108 (110:149).
  - Consolidated C8 `=LET(t,VSTACK(C16:N16,C49:N49,C72:N72,C85:N85,C108:N108),VSTACK(t,BYCOL(t,LAMBDA(x,SUM(x)))))` (was Oct + Nov of C8:N13).
  - Everything below row 168 moved down 4 rows (senior manager tables now start at A182 / A207 / A232; "Not a senior manager" list now A260).
- **Code (`116c296`):** sheet read ranges widened to row 320 (`'A1:O320'` in `api/send-report.mjs`, `'A1:N320'` in `lib/ebitdaManagerReport.mjs`).
- **Checked live (Quantum API, combined):** Not in a manager's team = 0, Difference shows "No one left"; Kunal Ramani's Offline row cost includes the 8,71,046; Ravi's row revenue 2,94,98,239 incl. Shafein's 2,90,714; team-wise totals = senior manager totals (AC 5,92,40,805, revenue 12,72,36,079, cost 18,75,24,863); reconciliation 0. Totals unchanged.
- October tab and October workbook not changed.
- **Mistake made and fixed the same minute:** the How It Works log text was typed into `PnL Import`!A144:B145 by mistake (the tab is hidden, the click landed on PnL Import). That blocked the P&L IMPORTRANGE spill (A1 showed #REF!) for about 2 minutes; the two cells were cleared and the import came back. How It Works was NOT updated (hidden tab); this changelog is the record.

## 48. 14 Nov 2026: November team-wise AC vs senior manager AC was off by 74

- `'EBITDA - November'!D83` (empty row under the VAS table) held a hand-typed `=82.42*90%` (74.18). The VAS title row sums D74:D83, so team-wise AC was 74 higher than the senior manager AC (which reads named manager rows only).
- The cell was found already cleared on 14 Nov. Now team-wise AC = senior manager AC = 76,22,969 (checked live). Revenue and cost totals were never affected.
- Also seen, not touched: scratch numbers in `'EBITDA - November'!P87:P99` (outside the tables, some #DIV/0!). They do not feed anything read by Quantum.

## 49. 14 Nov 2026: Corp salary and Corp OH now October actuals (October workbook and live November)

- Owner's clear yes to change the October workbook, because October actuals are now available.
- **Live sheet `'PnL Import'`:** `U4` `=AA4` (was typed 85,34,624; now 1,04,93,018). `U5` `=AA5-U12-U13-U18` (was `=30465458.4-U12-U13-U18`; now 2,42,18,830). AA3:AA5 = "Oct (Actual) from rahul ag..." (People 2,76,66,393 / Corp salary 1,04,93,018 / Corp OH 3,04,13,750).
- **October workbook `'PnL Import'`:** `U4` typed 10493018 (was 8534624). `U5` `=30413750-U12-U13-U18` (was `=30465458.4-U12-U13-U18`). That workbook has no AA column, so the numbers are typed.
- Rent (`U12` 36,21,565), Laptop Rent (`U13` 9,30,970) and Mundus (`U18` 16,42,385.28) deductions kept as they are (owner: same for October).
- People cost NOT changed: October workbook `U3` = 2,74,39,397 (what October used); October actual is 2,76,66,393 (+2,26,996). Live `U3` stays November's actual 2,68,43,439.
- **Effect (checked on the sheets and on Quantum):**
  - October: cost 14,06,47,282 -> 14,25,53,968 (+19,06,686), EBITDA -3,38,56,325 -> -3,57,63,011.
  - November to date (13/30): cost 4,68,77,581 -> 4,77,03,811 (+8,26,230), EBITDA -2,64,32,459 -> -2,72,58,689.
  - Combined: cost 19,02,57,779, EBITDA -6,30,21,700 (= October + November).
  - Reconciliation 0 on October, November and Combined. Revenue unchanged.
- How It Works (live sheet) row 147 logged. The October workbook's How It Works is a guide with no dated log, so this changelog is the record for it.

## 50. 14 Nov 2026: October people cost switched to October actual

- October workbook `'PnL Import'!U3`: typed 27666393 (was 27439397, +2,26,996). Source: live sheet `'PnL Import'!AA3` (October actual).
- October: people cost 2,74,87,636 -> 2,77,14,632; total cost 14,25,53,968 -> 14,27,80,964; EBITDA -3,57,63,011 -> -3,59,90,007.
- Combined: cost 19,04,84,775, EBITDA -6,32,48,696. Reconciliation 0 on October and Combined (sheet and Quantum).
- Live sheet `U3` (November actual 2,68,43,439) unchanged. How It Works (live) row 148 logged.

## 51. 14 Nov 2026: Combined gets EBITDA November + EBITDA Combined; senior manager views on the month tabs

- **Combined tab (`EBITDA - Combined`):**
  - Block formulas `A18`, `A51`, `A74`, `A87` add `ne,MAP(u,LAMBDA(x,IFERROR(INDEX(INDEX(n,,14),MATCH(x,nn,0)),"-")))` and return `...,f(13),ne,f(14)` sorted by column 15 (EBITDA Combined). `A110` (Difference) the same.
  - Column N = EBITDA November (the manager's own row on `EBITDA - November`), column O = EBITDA Combined.
  - Heading rows `A7`, `A17`, `A50`, `A73`, `A86`, `A109` = `HSTACK('EBITDA - November'!A?:M?,"EBITDA November","EBITDA Combined")` (they used to copy November's A:N; typing headings into N/O blocked the copy and showed #REF!, so they were moved into the formula).
  - Title rows `C16`, `C49`, `C72`, `C85`, `C108` and the summary `C8` now sum through column O. N7:O205 formatting copied from column N.
  - `A184` (Senior managers: Combined): reads the blocks through column O, returns `f(14)` (Nov) and `f(15)` (Combined), sorted by 15; Managers moved to column P; headings `N183:P183`; title `C182` sums C:O.
  - Checked: November EBITDA total -2,72,58,689 (= November tab), Combined -6,32,48,696, reconciliation 0.
- **Senior manager views on the month tabs (no rows inserted, placed at column X next to the team tables):**
  - `EBITDA - November`!X14 note, X16 `=ARRAYFORMULA(IF('EBITDA - Combined'!A207:O231="","",'EBITDA - Combined'!A207:O231))`.
  - October workbook `EBITDA - October`!X14 note, X16 `=IMPORTRANGE(<live sheet>,"'EBITDA - Combined'!A232:O256")` (access allowed once from Chrome). Same numbers as Quantum's October view.
  - Formatting copied from A16:N31, column X widened.
- **Code (`94706bb`):** `lib/ebitdaManagerReport.mjs` reads column positions from each table's header (`colsOf`: Total cost, EBITDA / EBITDA Combined, EBITDA November, Managers) instead of fixed 12/13/14; rows carry `ebitdaNov` on Combined. Slack Combined tables and thread pictures get "EBITDA Nov" before "EBITDA Combined"; context lines and the headline say EBITDA Combined. Page senior manager card finds the EBITDA and Managers columns from the header; cache key `lq_manager_ebitda_v4`. November and October views unchanged.
- **Checked live:** Combined page tables end "Total cost | EBITDA November | EBITDA Combined"; Slack preview tables have 9 columns; senior manager picture rendered (Shafein Nov -8.3 L, Combined -8.3 L ... Mohd Saud Khan -38.2 L / -1.02 Cr). Nothing sent to Slack.
- How It Works (live) row 149.

## 52. 14 Nov 2026: Slack Combined report, EBITDA Nov is the last column

- Owner: only change is the column order in the Slack report. Slack tables, thread pictures and context lines now read "... Total cost | EBITDA Combined | EBITDA Nov" (`0f70dde`). Sorting still by EBITDA Combined. Sheet and Quantum page unchanged (EBITDA November before EBITDA Combined there).
- Checked on the live preview (table headings, first row, picture). The 18:12 test post to #dashboard-testing had the old order.

## 53. 14 Nov 2026: EBITDA Nov gets arrows in Slack (tables, context lines, pictures)

- `ae76325`: EBITDA Nov cells use the same red / green arrow cell as EBITDA Combined in the native tables; the line above each table and the picture subtitle show the arrow; in the thread pictures the Nov column has the red / green fill and arrow too. "-" (no November row) stays plain.
- Re-posted to #dashboard-testing at 18:28 IST (6 messages). A post at 18:27 went out without the Nov arrows because the page had loaded the report before the deploy finished; lesson: after a deploy, reload the page before sending from it.

## 54. 14 Nov 2026: Rahul Agarwal is not a senior manager

- Owner: Lakshay Gupta and Ummi Adibah Binti Robai report to Rahul Agarwal, but neither Rahul nor Manish is a senior manager (same as Soumitra / Varsha under Manish).
- `EBITDA - Combined`!A261 = "Rahul Agarwal" (list A260:A264, A260 = Manish Kumar Singh). Note A258 corrected to "A260:A264" (it still said A256:A260 after the 4-row insert).
- Result: Combined and November show Lakshay Gupta and Ummi Adibah Binti Robai as their own senior managers instead of Rahul (14 rows, totals unchanged: Combined 263 / -6,32,48,696, November -2,72,58,689). October also: Lakshay, Ummi, and Vishal Jain (left in October; his own column K is Rahul Agarwal) as his own row.
- The month-tab views (`EBITDA - November`!X16, October workbook `EBITDA - October`!X16) follow automatically. How It Works row 150.

## 55. 14 Nov 2026: day summary, test posts, open points

- **Daily check (14 Nov, no change):** November through 13 Nov. Revenue 2,04,45,122, cost 4,65,60,476, EBITDA -2,61,15,354 before today's cost changes (`'EBITDA - November'!F13/M13/N13`), reconciliation 0. Day on day: AC +15.3 L (9 AC sales on 13 Nov; Mayur Bajaj's 4.5 L "Sunny" IVY sale reclassified VAS -> AC by Finance), SR +15.75 L (6 new deposits), VAS +13.2 L, Offline +1.17 L. P&L 13 Nov row was still blank (`'PnL Import'!B228`), so marketing was one day short. harsh.p01 (Gautam's offline coach, not in Team Mapping) has a new SR deposit of 2,62,500 that is NOT counted: Revenue Adjustments has no SR column. Not fixed.
- **Final figures after today's changes (sheet = Quantum = Slack):** Combined revenue 12,72,36,079, cost 19,04,84,775, EBITDA -6,32,48,696; November EBITDA -2,72,58,689; October EBITDA -3,59,90,007. Reconciliation 0 on all three.
- **Combined test posts to #dashboard-testing (C0BM9M6MTNZ), all 6 messages each:**
  - 18:12 IST: before Nov columns (old layout).
  - 18:23 IST: EBITDA Nov before EBITDA Combined (order later changed).
  - 18:27 IST: Nov last but without Nov arrows (page had loaded the report before the deploy finished).
  - 18:28 IST: Nov last with arrows, Rahul Agarwal still a senior manager.
  - 18:39 IST: current. 14 senior managers incl. Ummi Adibah Binti Robai and Lakshay Gupta; no Rahul Agarwal, no Vishal Jain. Checked by reading the channel.
- **Near miss on the 18:39 send:** the Send to Slack panel's layout shifted and a click selected #team-performance-marketing (a real channel) for a moment; the send went to #dashboard-testing (checked in Slack). Lesson: re-check the selected channel in a fresh screenshot right before pressing Send.
- **Quantum login:** the browser session expired once (`/api/send-report` returned "Not signed in"); signed back in with "Continue as Shivam" (existing Google account, no password).
- **How It Works (live):** rows 144-150 logged today (row 143 was the last on 13 Nov). Note: an earlier attempt typed the log into `PnL Import`!A144:B145 by mistake (section 47); cleared within minutes.
- **Open points (not changed, waiting for the owner):**
  - Vishal Jain shows as his own row in the **October** senior manager view only (sheet `'EBITDA - Combined'` "Senior managers: October" from A232, the October workbook's `EBITDA - October`!X16, Quantum/Slack October view), because his column K says Rahul Agarwal. Not in Combined or November. Owner to decide: keep, or show under Shubham Sachdeva.
  - harsh.p01's SR deposit (above).
  - Combined Slack footnote still says "Sorted by EBITDA" (means EBITDA Combined).
  - Earlier: Akshay Chaturvedi is Rahul Agarwal's own column K; Saksham Tyagi (left) still has K = Manish; self-SMs Shubham Sachdeva / Rishabh / Gautam / Kunal; Mandeep Sharma in K on Kunal's team; one-off K values Sahil Goyal, Kartik Goel.

## 56. 16 Nov 2026: October affiliate marketing (5,02,870) added, online pool only

- **Why:** Finance's P&L marketing for October (`'PnL Import'` column N, October-2026 = 3,57,63,778, the October workbook's `'EBITDA - October'!S5`) leaves out affiliate. The Overall BigQuery page shows 3,57,63,596 for October without affiliate (agrees with the P&L to ~182) plus 5,02,870 affiliate from the manual entry (`app_preferences.affiliate_spend_manual['2026-10']`) = 3,62,66,466.
- **Checked first (owner asked):**
  - `S16` (offline share, 8.88%) = `SUM('Offline Mapping - Sep''26'!E2:E16)/'PnL Import'!U6` (September PM 3.58 Cr). It does not read S5, so the % is not affected. But the offline rupee amount is `S5 x S16`, so putting affiliate into S5 would have given offline centres ~44,652 of it.
  - Combined October-moves rows (`'EBITDA - Combined'!C163:C173`) are live formulas (`MAP(... SUMIFS('EBITDA - October'!...,$A163))`, `HSTACK(C176..)` for Diksha, negations for the plus rows), not typed (an earlier message wrongly said typed: it had read spill values). So Combined follows October automatically.
- **Change (October workbook only):**
  - `'EBITDA - October'!R20` label, `S20` = 502870.
  - `'Team Mapping'!Y3` online term changed from `(S5*(1-S16)-S9)/S11` to `(S5*(1-S16)+S20-S9)/S11` (all `'EBITDA - October'!$S$...`). Offline-centre and Nigeria/Malaysia terms unchanged. Formula checked char-for-char.
- **Result (checked):**
  - October: marketing 3,57,63,778 -> 3,62,66,648 (+5,02,870); AC +3,80,122, SR +1,22,748, VAS / Offline / Not-in-team unchanged; each of 127 online YES people 2,44,880 (+3,960). Cost 14,27,81,130 -> 14,32,84,000, EBITDA -3,59,90,173 -> -3,64,93,043. Reconciliation 0.
  - Combined: cost 19,68,07,637, EBITDA -6,60,37,989 (= October + November exactly), reconciliation 0, moves net 0, Not-in-team 0. Vishal row marketing -979,521 (his 4 YES people), Diksha -> Mayur 2,44,880.
  - Quantum API (oct / nov / combined): senior-manager totals = team totals, reconciliation 0, Combined headline -6.60 Cr, no Vishal in Combined or November.
  - October's starting figure had moved by +166 since 14 Nov (Finance edited October P&L marketing 3,57,63,612 -> 3,57,63,778).
- **Already-sent #b2c-extension post (14 Nov 18:41, as on 13 Nov, Combined -6.32 Cr):** now stale. Today's Combined is -6.60 Cr = more days (through 15 Nov incl. P&L marketing for 14-15 Nov) plus this 5.03 L affiliate. Not re-posted. Thread there (15 Nov): Akshay asked about sort order; Shubham explained it is by Combined EBITDA and offered sorting by November with Combined as info; Akshay agreed it was correct.
- **For later:** November P&L marketing also excludes affiliate and there is no 2026-11 affiliate entry yet; same treatment needed for November once the amount is known.
- How It Works (live) row 151.

## 57. 16 Nov 2026: "Nov break-even" column in the Combined Slack report (code only, nothing sent)

- Owner asked for the break-even column from the office TV ("OND Source update" session, `withBreakEven_`) in the Slack report, placed after EBITDA Nov.
- Rule (same as the TV): revenue still needed by month end for EBITDA 0. `share` = product cost / revenue (0 if no revenue, capped 95%); `fixedFull` = (total cost - product cost) x days in month / days done; target = fixedFull / (1 - share); need = max(0, target - revenue). Shows the amount, or "Covered" when need is 0.
- Figures: the latest month's own numbers (November tab team rows, and the "Senior managers: November" table for senior managers). Days done = the report's cut-off day (as on date), days total = days in that month.
- Where: Combined Slack report only (tables, thread pictures, line above each table). Team / senior-manager line shows the sum of the rows' needs. November-only and October views and the Quantum page are unchanged; the sheet is unchanged.
- Code `6e6ec85`: `breakEvenNeed()` in `lib/ebitdaManagerReport.mjs` (rows now also carry `product` = column G), `opts.breakEven` in `buildEbitdaReport`, computed in `handleEbitdaManagerView` (combined branch) in `api/send-report.mjs`.
- Checked on the live preview (as on 15 Nov): Mamta Ojha 0.7 L (TV showed 69.5 K), SR team 1.45 Cr, senior managers total 11.27 Cr; picture renders with the extra column. Note: senior-manager break-even is computed on the senior manager's own November totals, so it can differ from adding up their managers' needs (a covered manager counts 0 there).

## 58. 17 Nov 2026: Anushka Sharma inactive 16-30 Nov (corp salary + OH stop, rest spread equally)

- Rule (owner, agreed with Shubham Bansal on 16 Nov): for 16-30 Nov, her salary and marketing stay under Vishesh Garg; her other costs (corp salary, corp OH incl. rent and laptop) are distributed equally among everyone else. Revenue: none.
- Not done on 16 Nov because that day's report only ran through 15 Nov (her inactive days had not started). Done 17 Nov, first report that includes 16 Nov.
- `'EBITDA - November'!R21/S21` = label + `anushka.sharma@leverageedu.com`; `R22/S22` = label + `=15/30` (her share counts up to and including 15 Nov). Clear S21 to switch the rule off.
- `'Team Mapping'!W3` (corp salary) and `X3` (corp OH: U5 + rent U12 + laptop U13, each with its own headcount S2 / S7 / S8): per component, `a` = S21, `s` = S4, `m` = MIN(s, S22): her share = P/N x m; everyone else in that base = P x (s - m/N)/(N - 1); if S21 is blank the old P/N x s. Totals unchanged by construction.
- Checked (data through 16 Nov, S4 = 16/30): her W 21,279 -> 19,949, X 61,452 -> 57,611 (x 15/16); others e.g. Tarun Kumar W +5, X +16; her U/V (salary) and Y (marketing) unchanged; sum of W, X and AB identical before/after; reconciliation 0 on November and Combined; Quantum "as on 16 Nov".
- Same day, unrelated: Finance filled the 16 Nov P&L marketing (7,37,070); S5 12,390,541 -> 13,127,611. November cost 5.87 Cr, EBITDA -3.01 Cr; Combined EBITDA -6.65 Cr.
- How It Works (live) row 152.

## 59. 18 Nov 2026: day-on-day check, and Anam Parveen's November sale moved to Shashank Singh Sengar

- **Day-on-day check (as on 17 Nov vs the 16 Nov post in #b2c-extension):** nobody edited the sheet; every change is new data. November revenue 2.86 -> 3.19 Cr: VAS +~10 L (Ravi Pratap Singh Chauhan; EBITDA barely moves because VAS product cost is ~90%), SR +7.9 L (deposits for Lakshay Gupta, Harsha Sudan, Ayushi Kushwaha), AC sales for Ashish Dhawan, Joydeep Mohanty, Kushal Sharma, Shubham Khare, Shonit Kumar Singh, plus a VAS sale in Srishti Prasad's AC team (2,59,749, product cost 2,33,774). Cost pro-rata 16/30 -> 17/30. Mamta Ojha's Combined went into loss (-25,925) and Harsha Sudan's into profit (+24,897), so "3 in profit" stays 3 with different names.
- **Noted, not changed:** Ishant Sharma's offline team (13) has marketing 0 and offline centre 0, because centre marketing / centre cost sit only on "Centre Manager" rows and his role is "Manager".
- **Anam Parveen:** left 31 Oct (Team Mapping, Reporting To NA, marked 5 Nov, section on leavers). A November AC sale is now credited to her in the CIB: 1,84,063 after the 10% refund, product cost 36,813. It sat alone in the Difference block ("Not in a manager's team") and was left out of the team tables, senior-manager tables and Slack headline.
- **Change (owner: "move Anam's sale to Shashank"), same mechanism as Khushi Yadav (section 33):**
  - `'Revenue Adjustments'!A9:D9` = anam.parveen@leverageedu.com / Anam Parveen / Shashank Singh Sengar / NO.
  - `E9` / `F9` changed from the 'Missing coaches' lookup to the Team Mapping lookup (like row 7): `=IF($A9="","",IFERROR(INDEX('Team Mapping'!$Q$3:$Q$800,MATCH($A9,'Team Mapping'!$G$3:$G$800,0)),0))` and the same with `$R`. G9 / I9 (product cost, total cost) are the row's existing formulas.
  - No other formula changed: the Difference filter and the reconciliation already exclude any email listed in `'Revenue Adjustments'!A4:A30`.
  - Not done: changing her Reporting To to Shashank. That would add her to his team size and to the cost base `'EBITDA - November'!S2` (263 -> 264) and move corp salary / OH onto everyone.
- **Result (checked on Quantum, as on 17 Nov):** Shashank team size 5 (unchanged), November AC 0 -> 1,84,063, EBITDA -8,99,026 -> -7,51,776; Combined -7,18,827 -> -5,71,577. Rishabh Mahajan's senior-manager row follows. Difference block empty on November and Combined; cost base 263; reconciliation 0 on both. Totals unchanged (November revenue 3,19,45,756, EBITDA -3,15,44,147; Combined revenue 13,87,36,713, cost 20,67,73,929, EBITDA -6,80,37,216). The Slack headline now includes this sale.
- **Slip during the edit:** the first attempt typed the whole row into `A9` as one string (Tab did not move cells in the Chrome UI); cleared and re-entered cell by cell within a minute. The How It Works note was also corrected twice for the before figures.
- How It Works (live) row 153.

## 60. 18 Nov 2026: Combined report posted to #b2c-extension (as on 17 Nov)

- Posted from the Quantum Manager EBITDA page (Combined, read from sheet 12:37 IST) to #b2c-extension (C0BV44145C5) at 12:38 IST, 6 messages, after the Anam Parveen move (section 59). Only that channel was selected; checked by reading the channel.
- Headline: revenue 13.87 Cr, cost 20.68 Cr, EBITDA Combined -6.80 Cr, 3 of 45 managers in profit (Tushar Dutta, Kandiboina Raja, Harsha Sudan). EBITDA Nov -3.15 Cr; senior-manager Nov break-even total 10.86 Cr.
- **Odd figure in the post:** Srishti Prasad's Nov break-even reads 2.10 Cr (AC team total 6.85 Cr, was 4.95 Cr yesterday). Her November revenue is only one VAS sale (2,59,749, product cost 2,33,774 = 90%), so the break-even rule takes her product share as 90% and divides her fixed cost by 0.10. The rule (section 57) uses the row's own product/revenue share; a team that normally sells AC (20% product cost) gets an inflated target when its only sale so far is VAS. Not changed.

## 61. 18 Nov 2026: Rajan Tiwari moved from Ashish Dhawan to Siddharth (November)

- **Source:** email "People mapping to be changed" (Saud Khan, 4 Nov, approved by Rahul Agarwal; HR "changes done" 5 Nov; Shubham Bansal added the owner "for EBITDA mapping changes"). It moved Shankey Sharma (E5234) and Rajan Tiwari (E5253) from Ashish Dhawan to Siddharth. Shankey left on 4 Nov and was already handled as a leaver (section 20). Rajan was still under Ashish until today. Owner: "move Rajan to Siddharth for November".
- **Team Mapping row 406:** H = E1622 (was E2936), I = Siddharth (was Ashish Dhawan), J = E4847 (was E1622), same as Siddharth's other people. K (Mohd Saud Khan) and the marketing flag (YES) unchanged.
- **People-cost table ('Mapping +People Costs'):** both rows were typed Bharti actuals. Siddharth row 300: B 6 -> 7, C 394600 -> `=394600+440167/7` (4,57,481; per head 65,354). Ashish Dhawan row 329: B 7 -> 6, C 440167 -> `=440167/7*6` (3,77,286; per head 62,881 unchanged). Rajan's actual salary is not known separately, so one head moved at Ashish's per head. Grand total 263 / 1,52,44,872.8 unchanged.
- **Filter:** Team Mapping had a basic filter (Category = VAS, Reporting To all except NA; 14 of 441 rows). Hidden rows cannot be typed into, so the Category filter was set to all, row 406 edited, then Category set back to VAS only (14 of 441 again). Reporting To filter untouched. The Sheets connector was tried first and blocked.
- **Mistake on the way, no effect:** the first Name-box click landed in the toolbar "Menus" search box (layout differs in this window); nothing ran.
- **Result (Quantum, as on 17 Nov):** Ashish team 6, November EBITDA -11,42,592 -> -9,12,503, Combined -16,71,255 -> -14,41,166. Siddharth team 7, November -13,03,190 -> -15,33,279, Combined -31,60,444 -> -33,90,533. The 2,30,089 shift is Rajan's November cost (no revenue yet). Totals unchanged (November EBITDA -3,15,44,147, Combined -6,80,37,216), team total 263, Difference empty, reconciliation 0. October workbook not touched (Rajan is not counted in October).
- How It Works (live) row 154.

## 62. 18 Nov 2026: Shubham Sachdeva's direct team redistributed (November) + Combined October move fixed

- **Source:** email "Change in reporting structure - Team Shubham Sachdeva" (Shubham Sachdeva, 18 Nov 12:01 IST, cc Shubham Bansal, Rahul Agarwal): after Vishal Jain's exit, his five direct reports go to existing managers. Owner asked two follow-ups by email: Nishant Kumar (missing from the list) -> Amit Tomar; Shaheen Sultana is an AM who reports to Mayur Bajaj, so the owner chose Sheikh -> Mayur's team (no new Shaheen team row). Diksha Chhabra was already under Mayur (5 Nov).
- **Team Mapping (H / I / J):** Rukhsar Khatoon row 13, Dipika Bhattacharya row 15 -> E2582 / Ritesh Kumar / E4409. Mohini Singh row 14, Sheikh Anam Javid row 420 -> E0507 / Mayur Bajaj / E4409. Nishant Kumar row 421 -> E4929 / Amit Tomar / E4409. K (Shubham Sachdeva) and marketing flags unchanged. Nobody now has Reporting To = Shubham Sachdeva.
- **People-cost table ('Mapping +People Costs'), moving Shubham Sachdeva's 2,99,801 (5 heads, 59,960 each):** Ritesh row 310: 9 -> 11, `=509434+299801/5*2` (6,29,354). Mayur row 313: 5 -> 7, `=290166+299801/5*2` (4,10,086). Amit row 326: 8 -> 9, `=356666+299801/5` (4,16,626). Shubham Sachdeva row 342: 5 -> 0, `=299801/5*0`. Grand total 263 / 1,52,44,872.8 unchanged.
- **Combined broke, then fixed:** the October move row `'EBITDA - Combined'!A165` sent the rest of Vishal's October row to "Shubham Sachdeva". With no November team row for him, the manager LETs had nowhere to place it, so Combined lost 9,59,377 revenue / 20,90,398 cost. **The Combined reconciliation still showed 0** (it compares against the Oct + Nov totals, not the sum of the team tables), so this had to be caught by comparing the team-table total with the headline. Fix: A165 = Ritesh Kumar (Vishal, Rukhsar, Dipika; B165 = -B163-B164 = 3); B164 = 2; helper `C176` = `BYCOL(FILTER(IMPORTRANGE(October workbook, 'Team Mapping'!P3:AB800), (G = diksha.chhabra@) + (G = mohini.singh@)), LAMBDA(c, SUM(c)))`, so row 164 (Mayur) carries Diksha + Mohini (13,82,502 October revenue) and row 165 (Ritesh) the rest (5,20,106). Owner chose Ritesh for Vishal's own October share. Text updated in A159, A176, O164, O165. Net row 174 = 0. October workbook not changed.
- **Filter:** Team Mapping Category = VAS filter opened to edit the AC rows and restored (14 of 441).
- **Result (Quantum, as on 17 Nov):** Ritesh team 11, Nov EBITDA -22,41,726, Combined -36,61,862. Mayur team 7, Nov -6,02,039, Combined -17,62,667. Amit team 9, Nov -16,18,240, Combined -22,07,608. No "Shubham Sachdeva" manager row (managers 44 in Nov and Combined). Shubham Sachdeva as senior manager unchanged (27 people, Combined -76,32,137). Totals unchanged: Nov revenue 3,19,45,756 / EBITDA -3,15,44,147; Combined revenue 13,87,36,713 / cost 20,67,73,929 / EBITDA -6,80,37,216; senior-manager totals equal the team totals; Difference empty; reconciliation 0.
- **Lesson:** any time a manager loses his whole November team, check the Combined moves table (A163:A173) for rows naming him.
- How It Works (live) row 155.

## 63. 18 Nov 2026: Robin Pal (left 4 Nov) taken out of Ashish's team, salary kept under Ashish

- **Source:** Ashish Dhawan's Slack DM to the owner, 18 Nov 13:13-13:14 IST: "People mapping to be changed / Rajan tiwari mapping to be changed to siddharth Singh / Shankey Sharma and Robin Pal has resigned on 4th November". Rajan was done (section 61) and Shankey was already out (section 20); Robin had been missed. LeadSquared: Robin Pal's user (Robin.Pal@leverageedu.com) has StatusCode 1 (deactivated).
- **Owner's rule for Robin:** count only his salary, and keep it under Ashish (his manager). No product cost, marketing, corp salary or overheads for him; those go to everyone else equally. Salary = Ashish's team average (Bharti gives team totals only). Ashish's team shows 5. Shankey stays as handled on 5 Nov. October unchanged.
- **Team Mapping row 248:** D = 2026-11-04 (text, like the other leavers), I = NA, O (marketing) cleared. His row is now 0 in every cost column; cost base `'EBITDA - November'!S2` 263 -> 262 (rent / laptop / marketing counts follow).
- **People-cost table row 329 (Ashish Dhawan):** B 6 -> 5, C kept at `=440167/7*6` (3,77,286). Per head 62,881 -> 75,457, so Ashish's 5 people carry the same salary total (2,13,795 month to date) including Robin's average share. Grand total unchanged (1,52,44,872.8; head count 262).
- **Note:** the "People cost" column in the tables is own salary (U) + the shared people pool (V). Robin's V share (19,361) moved to the others with the corp costs, by design; his own salary (U) did not.
- **Filter:** Team Mapping Category = VAS filter opened to edit row 248 and restored.
- **Result (Quantum, as on 17 Nov):** Ashish team 5, November EBITDA -9,12,503 -> -7,22,649, Combined -14,41,166 -> -12,51,312. Everyone else's cost rose slightly (e.g. per person V 19,361 -> 19,437, W 22,619 -> 22,705, X 65,324 -> 65,591, marketing 87,152 -> 87,766). Totals unchanged (Nov EBITDA -3,15,44,147, Combined -6,80,37,216), team total 262, Difference empty, reconciliation 0.
- **Ashish's report (not sent yet):** owner asked to see it first; it needs rebuilding with these numbers.
- How It Works (live) row 156.

## 64. 19 Nov 2026: day-on-day check (as on 18 Nov) and Combined report posted to #b2c-extension

- **Check (no sheet changes):** data through 18 Nov. November revenue 3,19,45,756 -> 3,53,41,350, cost 6,34,89,903 -> 6,75,64,018, EBITDA -3,15,44,147 -> -3,22,22,668; managers in profit 4 -> 7. Combined revenue 14,21,32,307, cost 21,08,48,052, EBITDA -6,87,15,745 (= October + November exactly), 3 in profit (Harsha Sudan, Tushar Dutta, Dhiman Dey). Reconciliation 0 on all three views; senior-manager totals = team totals; Difference empty; 262 counted.
- **Found, not changed:** (1) an 18 Nov AC sale of 1,14,000 in the CIB (manager Soumitra Chaturvedi) has coach "-", so 1.03 L is counted nowhere; (2) Finance re-attributed the 16 Nov VAS sale "Saksham Mittal" (3,29,550) to mayank.arora (Harsha Sudan, SR), moving 3,13,073 from the VAS team to the SR team; (3) October P&L marketing moved 3,57,63,778 -> 3,57,63,812 (Finance edit), October cost +8; (4) Tanisha Kalra's team (not AC/SR/VAS/Offline) sales stay excluded by design (e.g. 17.2 L VAS "Visa" 14 Nov, 2.0 L AC 18 Nov).
- **Posted:** Combined report to #b2c-extension (C0BV44145C5) at 12:03 IST, 6 messages, as on 18 Nov: revenue 14.21 Cr, cost 21.08 Cr, EBITDA Combined -6.87 Cr, EBITDA Nov -3.22 Cr, 3 of 44 in profit, senior-manager Nov break-even 10.66 Cr. Only that channel selected; checked by reading the channel. Note: Srishti Prasad's Nov break-even still reads 2.12 Cr (her November revenue is only one VAS sale, see section 60).

## 65. 20 Nov 2026: Abhipsa Das's sale stays out (owner decision, confirmed with Shafein Tauheid)

- Abhipsa Das (E5123, Team Mapping row 356, Leverage One, reports to Mohd Irfan, senior manager Shafein Tauheid) has a blank category since the first mapping (19 Oct), so she is in no team and carries no cost. Her November VAS sale (CIB 2,54,237, 5 Nov) is not counted.
- Owner, after checking with Shafein: keep her cost and revenue out. No sheet change.

## 66. 20 Nov 2026: deep check (as on 19 Nov) and Combined report posted to #b2c-extension

- **Day on day (as on 18 Nov -> 19 Nov):** November revenue 3,53,41,350 -> 3,82,99,932 (VAS +13.5 L, AC +12.2 L, Offline +3.9 L, SR team no new deposits). No manager's revenue went down.
- **Found, not changed:** (1) October P&L marketing (Finance) 3,57,63,812 -> 3,58,22,708 (+58,896), so October cost moved again; (2) two CIB sales with coach "-" (18 Nov komal 1,14,000, Soumitra's team; 19 Nov Amara Paul 10,000, Shubham Sachdeva's team), counted nowhere; (3) possible duplicate: Aditya Raj VAS 99,000 "Complete Payment" on 14 and 19 Nov (ashok.bohra); other repeats are partial payments; (4) Srishti Prasad's Nov break-even still 2.13 Cr (formula uses her November VAS-only mix); (5) Tanisha Kalra's team (operations) and partner SR coaches excluded by design; owner confirmed Tanisha's team stays out.
- **Checks:** reconciliation 0 on all views; Combined = October + November; senior-manager totals = team totals; Difference empty; people-cost head counts = mapped team sizes; Anam's 19 Nov sale (40,000) went to Shashank via Revenue Adjustments row 9.
- **During the final check Finance filled the 19 Nov P&L marketing (+7,49,308):** Combined cost 21,48,86,407 -> 21,56,35,715, EBITDA -6,97,95,518 -> -7,05,44,826; November EBITDA -3,32,43,545 -> -3,39,92,853. Sheet and Quantum re-read equal, reconciliation 0.
- **Posted:** Combined report to #b2c-extension (C0BV44145C5) at 12:32 IST, 6 messages, as on 19 Nov: revenue 14.51 Cr, cost 21.56 Cr, EBITDA Combined -7.05 Cr, EBITDA Nov -3.40 Cr, 3 of 44 in profit, senior-manager Nov break-even 10.37 Cr. Only that channel selected; checked by reading the channel.

## 67. 21 Nov 2026: check (as on 20 Nov) and Combined report posted to #b2c-extension

- **Shubham Bansal, 20 Nov:** (a) DM: remove "Sonar Chary" (Kandiboina Raja's team, left 16 Nov). Found in LeadSquared as Sonar Yadgiri Chary (Sonar.Chary@leverageedu.com, user created 10 Nov, now deactivated). He was never in Team Mapping and is not in Bharti's people cost (dated 6 Nov), so nothing to remove. (b) #b2c-extension post: team mapping will be updated every Wednesday for exits; managers email name, employee ID, email, LWD and HR confirmation; costs only for days worked. Not built yet (a generic LWD-based cost rule was proposed).
- **Shashank Singh Sengar's exit email (20 Nov):** Faisal Uldin (E3467), LWD 6 Nov. Already removed from the November mapping on 5 Nov (DOE typed 31 Oct). Reply drafted in Gmail for the owner; no sheet change.
- **Check:** sheet = Quantum = Slack preview; reconciliation 0; Combined moves net 0. Headcount on the Total row shows 263 because "Not in a manager's team" now holds Akintayo Oluwakemi V (left 31 Oct, Lakshay Gupta's Nigeria SR team) with 2 November SR deposits (5,25,000); team tables and headline stay at 262 and exclude it. Revenue Adjustments has no SR column, so moving SR deposits needs a new column. Owner drafted a Slack question to Lakshay Gupta.
- **Other:** October cost +9 (Finance's October P&L marketing again); "komal" 1,14,000 still has no coach; Aditya Raj 99,000 "Complete Payment" duplicate (CIB rows 101 and 160) still open; Amara Paul now has a coach. Finance filled the 20 Nov marketing before the send.
- **Posted:** Combined report to #b2c-extension (C0BV44145C5) at 13:13 IST, 6 messages, as on 20 Nov: revenue 14.71 Cr, cost 21.94 Cr, EBITDA Combined -7.23 Cr, EBITDA Nov -3.58 Cr, 4 of 44 in profit (Harsha Sudan, Tushar Dutta, Kushal Sharma, Dhiman Dey). Only that channel selected; checked by reading the channel.

## 68. 23 Nov 2026: check (as on 22 Nov) and Combined report posted to #b2c-extension

- **Check:** sheet = Quantum = Slack preview; reconciliation 0; Combined moves net 0. Waited for Finance to fill marketing for 21 Nov (10,23,240) and 22 Nov (8,73,620) before posting. CIB revenue runs through 21 Nov.
- **Akintayo Oluwakemi V:** her 2 November SR deposits (5,25,000) are no longer in SR Deposits (BigQuery), so "Not in a manager's team" is empty and headcount is back to 262. Lakshay Gupta will discuss her mapping with the owner.
- **Exits email (21 Nov):** Raviranjan Pandey (E4630) still active under Tarun Kumar (AC), cost 2,92,982, no LWD given; not changed (Wednesday exit process). Deepak Panwar (E4708) already NA, but still shows as senior manager of 21 people in the Senior managers table. Sonar Chary not in mapping.
- **Posted:** Combined report to #b2c-extension (C0BV44145C5) at 12:27 IST, 6 messages, as on 22 Nov: revenue 15.15 Cr, cost 22.69 Cr, EBITDA Combined -7.54 Cr, EBITDA Nov -3.89 Cr, 2 of 44 in profit (Harsha Sudan, Kushal Sharma). Tushar Dutta and Dhiman Dey dropped just below zero. Srishti Prasad's Nov break-even still reads 2.16 Cr.

## 69. 23 Nov 2026: Saloni Garg moved from Srishti Prasad to Aditya Gupta (November)

- **Source:** Srishti Prasad's DMs to the owner. 5 Nov: map Saloni under her directly (that is how she ended up under Srishti). 17 Nov and 23 Nov: Saloni is under Aditya Gupta, from day 1 of the month. LeadSquared confirms Saloni's manager is Aditya Gupta. Owner: "go ahead with it". The 17 Nov message had been missed.
- **Team Mapping row 416:** H = E2373 (was E1909), I = Aditya Gupta (was Srishti Prasad), J = E4708, same as Aditya Gupta's other people. No filter was hiding the row.
- **People-cost table:** Srishti row 306: B 6 -> 5, C 378334 -> `=378334/6*5`. Aditya Gupta row 341: B 3 -> 4, C 162500 -> `=162500+378334/6`. One head moved at Srishti's per head. Grand total 262 / 1,52,44,872.8 unchanged.
- **Result (Quantum, as on 22 Nov):** Srishti team 5, November EBITDA -15,74,423 -> -12,67,200, Combined -23,49,591 -> -20,42,368. Aditya Gupta team 4, November and Combined -9,02,113 -> -12,09,336. Saloni has no November revenue, so only her cost (3,07,223) moved. Totals unchanged (November -3,88,88,469, Combined -7,54,40,458), reconciliation 0. Saloni is not counted in October, so no Combined move row.
- How It Works (live) row 157. The report already posted at 12:27 still shows the old split.

## 70. 24 Nov 2026: check (as on 23 Nov) and Combined report posted to #b2c-extension

- **Check:** sheet = Quantum = Slack preview; reconciliation 0; Combined moves net 0. Waited for Finance to fill 23 Nov marketing before posting. CIB revenue runs through 23 Nov.
- **Kept out by design:** Tanisha Kalra's team is operations, not sales, so its sales stay out of the mapping and the report.
- **Mapping:** no changes today; pending exits are handled in the Wednesday update.
- **Posted:** Combined report to #b2c-extension (C0BV44145C5) at 12:30 IST, 6 messages, as on 23 Nov: revenue 15.36 Cr, cost 23.08 Cr, EBITDA Combined -7.72 Cr, EBITDA Nov -4.06 Cr, 3 of 44 in profit (Harsha Sudan, Mamta Ojha, Kushal Sharma). Includes the Saloni Garg move (section 69).

## 71. 24 Nov 2026: Kunal Ramani's October centre costs moved into his October team row

- **Why:** his own row (Reporting To = NA) carries his Mumbai and Pune centre costs, so in the October view they sat in "Not in a manager's team" (marketing 5,27,966 + offline centre 3,43,951 = 8,71,917) and his October team row showed +9,78,488 without them. November (sections 31-32) and Combined (section 47) already put them on his row. Owner approved fixing October.
- **October workbook:** Revenue Adjustments A35 = Kunal Ramani; new column C33:C35 = own offline centre cost (Team Mapping Z). EBITDA - October A87 (Offline LET) adds `ownz` to offline centre and total cost; A110 (Difference LET) removes own marketing + centre cost for listed managers (row filter unchanged, headcount stays 255). Note on the October 2026 record tab, rows 45-46.
- **Live sheet:** EBITDA - Combined C169 wrapped in IFERROR (returns 0 now), so no double count. How It Works row 158.
- **Slip, fixed:** one Name-box jump failed and the new A87 formula briefly went into A110; A110 was re-typed and checked equal to the intended formula before continuing.
- **Result:** Kunal October +9,78,488 -> +1,06,571. October company totals unchanged, reconciliation 0. November and Combined unchanged (Combined -7,71,79,280, Kunal -11,47,066). Quantum's October headline now includes these costs (-3.66 Cr, was -3.58 Cr).

## 72. 24 Nov 2026: Shafein Tauheid's October sales moved into Ravi Pratap Singh Chauhan's October row

- **Why:** the last item left in October's "Not in a manager's team" block. His own October sales (AC 81,000 + VAS 2,09,714 = 2,90,714 revenue, product cost 2,04,943, EBITDA +85,771) sat there because no one reports to him in the mapping. Combined has counted them under Ravi since 14 Nov (section 47). Owner approved doing the same in October.
- **October workbook:** new list Revenue Adjustments A43:B50 (A44 Shafein Tauheid, B44 Ravi Pratap Singh Chauhan): the person's whole row is added to that manager. EBITDA - October A74 (VAS LET) gains `movn`/`movt`/`tgt` and adds `SUMIFS(x,tgt,m,okm,1)` to every money column (team size unchanged); A110 (Difference LET) gains `k` and zeroes those rows (people/corp columns left as before). Note on the October 2026 record tab row 47. The list only works for VAS-table managers and for people whose Reporting To is NA.
- **Live sheet:** EBITDA - Combined C171 wrapped in IFERROR; rows 171/172 now 0, so no double count. How It Works row 159 (one row added to the tab).
- **Slips, fixed:** a first A110 version multiplied the people/corp columns and showed wrong amounts (reverted before the list was filled); a stray copy of the old Difference formula landed in October N83 and broke the VAS title total (N72 #REF); N83 cleared, tabs scanned for errors (none).
- **Result:** Ravi October +3,42,671 -> +4,28,443; October VAS team -78,340 -> +7,432; October "Not in a manager's team" 0. October company totals unchanged (255, revenue 10,67,90,957, cost 14,33,42,948, EBITDA -3,65,51,991), reconciliation 0. November and Combined unchanged (Combined -7,71,79,280, Ravi -4,20,991). Quantum's October headline now equals the sheet's October total; managers in profit 7 of 45.

## 73. 25 Nov 2026: leaver rule; Niharika Marri and Nancy Gupta out of their team counts

- **Rule (owner, after talking to Shubham Bansal):** a coach who leaves comes out of the team count, but their team-average salary stays with the same team for the full month, spread over the remaining members. Their share of corp salary, overheads and marketing goes to everyone else. Same as Robin Pal (section 63). Last working day = date of the exits email. Earlier leavers dated 31 Oct (and Rohan Singhal 2 Nov) stay as they are.
- **Applied only to:**
  - Niharika Marri (row 222, Kandiboina Raja): D = 2026-11-13, I = NA, O cleared. Raja asked Shubham for team 2 (screenshot 25 Nov).
  - Nancy Gupta (row 120, Sidhanth Bedi): D = 2026-10-31, I = NA, O cleared. From Saud Khan's headcount email.
- **People-cost table:** Raja row 328 B 3 -> 2, Sidhanth Bedi row 304 B 11 -> 10; C kept (2,49,166 and 6,20,500). Cost base 262 -> 260.
- **Filter:** Team Mapping had a basic filter on Email (2 rows shown: Mohd Affan, Sumukh Sinha; another user had the sheet open). Opened to edit, then restored to the same two emails.
- **Result (as on 24 Nov):** Raja team 2, Nov +1,46,212, Combined +2,85,801 (now in profit). Sidhanth Bedi team 10, Nov -18,32,971, Combined -48,20,885. Totals unchanged (Nov EBITDA -4,08,83,679, Combined -7,74,35,671), reconciliation 0, Difference empty.
- **Drafts for the owner to send:** Gmail reply to Saud (also asks him to confirm Nishant Pandey's move to Mayur Bajaj), Slack DM to Raja.
- How It Works (live) row 160 (one row added).

## 74. 25 Nov 2026: Nishant Pandey moved from Siddharth to Mayur Bajaj (November)

- **Source:** Saud Khan's headcount email; on 25 Nov he replied "Yes, that is correct" to the owner asking whether Nishant had moved to Mayur's team. LeadSquared already shows Mayur Bajaj as his manager.
- **Team Mapping row 404:** H = E0507, I = Mayur Bajaj, J = E4409, K = Shubham Sachdeva (same as Mayur's other people). Written with the Sheets connector.
- **People-cost table:** Siddharth row 300 B 7 -> 6, C `=(394600+440167/7)/7*6`; Mayur Bajaj row 313 B 7 -> 8, C `=290166+299801/5*2+(394600+440167/7)/7`. One head at Siddharth's per head. Grand total 260 / 1,52,44,872.8 unchanged.
- **Result:** Siddharth team 6, November -18,78,702 -> -15,36,607, Combined -37,39,337 -> -33,97,243. Mayur team 8, November -4,64,152 -> -8,06,246, Combined -16,27,317 -> -19,69,411. Nishant has no November revenue, so only his cost (3,42,094) moved. Totals unchanged (Nov -4,10,82,615, Combined -7,76,34,608), reconciliation 0, Combined moves net 0. Quantum matches. Not counted in October.
- How It Works (live) row 161.

## 75. 25 Nov 2026: Shrey Bamola out of Srishti Prasad's team count (leaver rule)

- **Source:** Srishti's email asking to remove Shrey; HR (Shabnam) confirmed last working day 20 Nov. Owner: his November sale stays with Srishti.
- **Team Mapping row 88:** D = 2026-11-20, I = NA, O cleared. **People-cost table:** Srishti row 306 B 5 -> 4, C kept (salary stays with the team, section 73 rule). Cost base 260 -> 259.
- **Revenue Adjustments row 10:** shrey.bamola@ / Shrey Bamola / Srishti Prasad / NO, E:I copied from row 9 (reads Team Mapping Q/R by email). VAS 2,59,749, product cost 2,33,774 now counted under Srishti.
- **Result:** Srishti team 4, Nov EBITDA -14,02,586 -> -11,17,226, Combined -21,77,755 -> -18,92,395. Totals unchanged (Nov -4,10,82,615, Combined -7,76,34,608), reconciliation 0, Difference empty. Quantum matches. Her Nov break-even still uses a VAS-only mix (not fixed).
- **Owner's emails** to Shabnam/Shafein (Shikha), Srishti (Shrey) and Srishti (Faiyez) were sent by the owner; Shikha's team move and Faiyez wait for Shafein / Shabnam.
- How It Works (live) row 162.

## 76. 25 Nov 2026: Shikha Martolia (VAS manager) left; her team moved to Ravi Pratap Singh Chauhan

- **Source:** Shabnam (HR) asked to remove Shikha (last working day 23 Nov). Shafein confirmed on 25 Nov that Nandita Sharma, Khushee Negi and Ashok Singh Bohra moved to Ravi's team for now, until a new VAS manager is hired.
- **Team Mapping:** row 344 Shikha D = 2026-11-23, I = NA. Rows 197, 210, 352: H = E3699, I = Ravi Pratap Singh Chauhan (J/K unchanged: E1840 / Shafein Tauheid).
- **People-cost table:** Ravi row 303 B 10 -> 13, C `=553866+202467` (Shikha's whole team salary including hers stays with the team for the full month, section 73 rule). Shikha row 327 B 4 -> 0, C 0. Grand total 258 / 1,52,44,872.8.
- **Combined moves:** rows 169/170 (were Kunal's rows, all 0 since section 71) reused: 169 Shikha Martolia (B/C copied from the Tushita row: minus her October size and row), 170 Ravi Pratap Singh Chauhan (`=-B169`, `=ARRAYFORMULA(-C169:N169)`); notes in O169/O170. Rows 171/172 (Shafein, 0) left as they are. October tab not changed.
- **Result:** Nov: Ravi team 13, EBITDA -13,11,870 (was Ravi -8,08,346 + Shikha -6,49,443). Combined: Ravi -13,04,438 (was -3,79,903 + Shikha -10,70,454). Managers 44 -> 43, cost base 259 -> 258. Totals unchanged (Nov -4,10,82,615, Combined -7,76,34,608), reconciliation 0, moves net 0, no errors. Quantum matches; October view still shows Shikha (October unchanged, by design).
- How It Works (live) row 163.

## 77. 25 Nov 2026: Faiyez Khan out of Srishti Prasad's team count; full check

- **Faiyez Khan (row 236):** resigned "effective immediately" on 24 Nov; Srishti asked to remove him; Shabnam's confirmation not yet received. Owner: remove for now. D = 2026-11-24, I = NA, O cleared; people-cost Srishti row 306 B 4 -> 3, C kept (leaver rule, section 73). No revenue. Cost base 258 -> 257.
- **Full check (as on 24 Nov, 24/30):** sheet November / Combined / October totals = Quantum (Nov revenue 5,15,83,347, cost 9,26,65,962, EBITDA -4,10,82,615; Combined -7,76,34,608; October -3,65,51,993, unchanged). Reconciliation 0 on all three, Combined moves net 0, no formula errors on EBITDA - November / Combined / October / View. No leftover rows for Shikha, Faiyez, Shrey, Nancy or Niharika in November or Combined (October still shows Shikha by design). Slack preview builds 6 messages. Managers in profit: Nov 6 of 43, Combined 4 of 43.
- **Watch:** Finance's 24 Nov marketing reads 6,22,135 (low next to the usual ~9-12 L; 23 Nov was revised 8,58,308 -> 11,55,709), so 24 Nov may still be partial.
- How It Works (live) row 164.

## 78. 25 Nov 2026: Combined report posted to #b2c-extension

- Posted at 14:30 IST to #b2c-extension (C0BV44145C5), 6 messages, as on 24 Nov: revenue 15.84 Cr, cost 23.60 Cr, EBITDA Combined -7.76 Cr, EBITDA Nov -4.11 Cr, 4 of 43 in profit (Harsha Sudan, Kandiboina Raja, Mamta Ojha, Kushal Sharma). Includes today's changes (Niharika, Nancy, Nishant, Shrey, Shikha -> Ravi, Faiyez). Checked by reading the channel.
- Still showing: Deepak Panwar as a senior manager (19 people); Srishti's Nov break-even 1.04 Cr (VAS-only mix, not fixed).

## 79. 26 Nov 2026: two leavers out of Soumitra Chaturvedi's team count (November only)

- From Soumitra's email (26 Nov, exit mails attached). Team Mapping rows 25 and 27: leaver rule (section 73), D = exit date, I = NA, O cleared. People-cost row 298 B 17 -> 15, C kept. November only; October tab not changed.
- Checked: totals unchanged, reconciliation 0, sheet = Quantum. Details in How It Works (live) row 165.

## 80. 26 Nov 2026: Deepak Panwar's managers moved under Rahul Agarwal (senior manager)

- Deepak Panwar left (last working day 23 Nov, Rahul's email). Owner: his 4 managers (Srishti Prasad, Aditya Gupta, Tarun Kumar, Aman Raj Keshari) go under Rahul Agarwal, shown as one senior manager row.
- Team Mapping: the 4 managers' H = E0068, K = Rahul Agarwal; their team rows J = E0068, K = Rahul Agarwal. Deepak's own row unchanged.
- 'EBITDA - Combined' A261: Rahul taken off the "Not a senior manager" list (undoes section 54), so Lakshay Gupta and Ummi Adibah Binti Robai roll up to Rahul too. Senior managers 14 -> 12.
- The October senior manager table reads the same column K, so it also shows Rahul in place of Deepak / Lakshay / Ummi / Vishal Jain. October team numbers unchanged.
- Checked: team numbers and totals unchanged, reconciliation 0 on all three, sheet = Quantum. How It Works (live) row 166.

## 81. 26 Nov 2026: Combined report posted to #b2c-extension

- Posted from Quantum (Send to Slack, Combined, 6 messages) at 13:48 IST, as on 25 Nov. Includes sections 79 and 80 (Soumitra's two leavers; Rahul Agarwal as senior manager in place of Deepak Panwar). Checked by reading the channel.

## 82. 27 Nov 2026: one leaver out of Ravi Pratap Singh Chauhan's team count (November only)

- From Shafein Tauheid's email (27 Nov). Team Mapping row 350: leaver rule (section 73), D = exit date, I = NA. People-cost row 303 B 13 -> 12, C kept. November only; October unchanged.
- His November revenue stays in Ravi's team through 'Revenue Adjustments' row 11 (reads Team Mapping, like row 7).
- Checked: totals unchanged, Difference empty, reconciliation 0, sheet = Quantum. Details in How It Works (live) row 167.

## 83. 27 Nov 2026: Combined report posted to #b2c-extension

- Posted from Quantum (Send to Slack, Combined, 6 messages) at 13:52 IST, as on 26 Nov. Includes section 82 (Ravi's team 12). Before posting, every manager and senior manager row in the preview was checked against the sheet (no differences). Checked by reading the channel; each team table has its picture in the thread.

## 84. 28 Nov 2026: Combined report posted to #b2c-extension

- Posted from Quantum (Send to Slack, Combined, 6 messages) at 11:40 IST, as on 27 Nov. Checked before posting: every manager and senior manager row matched the sheet, reconciliation 0. Marketing included the 27 Nov PM spend that reached the sheet between the check and the post (recon still 0).
- Finance P&L 27 Nov row was incomplete (AC, VAS, product cost blank). It only feeds marketing here, which was filled.
- HR exits list (27 Nov) has two people still counted in November; not changed until their managers ask.

## 85. 30 Nov 2026: Combined report posted to #b2c-extension

- Posted from Quantum (Send to Slack, Combined, 6 messages) at 13:59 IST, as on 29 Nov. Checked before posting: sheet = Slack on every cell, reconciliation 0. Finance's 28-29 Nov P&L marketing landed during the check and is included.
- One senior manager's own November sale stays in the Difference block for now (owner). Details in How It Works (live).

## 86. 30 Nov 2026: Revenue Adjustments gets an SR column

- New column 'Revenue Adjustments'!J4:J30: SR revenue for each listed coach email, from the SR Deposits tab (no product cost). Before this, a coach who is not in Team Mapping had their AC/VAS counted but any SR deposit was lost (open since 14 Nov).
- 'EBITDA - November' team tables A18 / A51 / A74 / A87 add it to SR and total revenue; reconciliation C153 and note line A3 include it. October workbook unchanged.
- Checked: reconciliation 0 on November and Combined, senior manager SR = team SR, Quantum reads the new numbers. How It Works (live) row 169.

## 87. 1 Dec 2026: November pinned after the month rollover

- On 1 Dec the blank report month ('EBITDA - November'!S1) made the live sheet read December: CIB Import #REF!, marketing 0, SR Deposits empty.
- Owner OK: S1 = 2026-11. SR Deposits query (data source SRRev.C1) params line set to November dates (it uses CURRENT_DATE, not S18); data source and extract refreshed.
- Checked: November and Combined back (as on 30 Nov, pro rata 30/30), reconciliation 0, sheet = Slack on every cell. For December, clear S1 and put the LIVE params line back. How It Works (live) row 170.

## 88. 1 Dec 2026: two uncounted November sales added

- An SR deposit under a manager's second (Student Portal) email now matches via Team Mapping column AF.
- A new joiner not yet in Team Mapping: their AC sales added under their LeadSquared manager via a new Revenue Adjustments row.
- Checked: reconciliation 0 on November and Combined, senior manager totals = team totals. Details in How It Works (live) row 171.

## 89. 1 Dec 2026: November workbook created

- "Manager and SM-level EBITDA - November" (ID `1P7iawHCsJWO3cXkwadEiP4KnVSbNybHXQjjV34xrjN8`), a copy of the live workbook, same as the October copy on 3 Nov. Keeps S1 = 2026-11 and the November SR query; Allow access given for its October and CIB links.
- Checked: its November total row equals the live workbook's, reconciliation 0, its Combined reads October.
- Live workbook not yet switched to December. Next: Finance's "Dec Live 2026" CIB tab, then switch the live sheet (S1 blank, SR query live line, tab "EBITDA - December", an "EBITDA - November" tab reading the November copy, Combined Oct + Nov + Dec) together with the Quantum change (December in the picker, November view from the copy).

## 90. 1 Dec 2026: workbooks renamed, month first

- `OCT 2026 · Manager EBITDA (final)` (ID `19jiItg-r5iveLGPjtZrZsIUI4OvQIK03A4PLNLUfZik`), `NOV 2026 · Manager EBITDA` (ID `1P7iawHCsJWO3cXkwadEiP4KnVSbNybHXQjjV34xrjN8`), `LIVE · Manager EBITDA (current month)` (ID `1TVEjyPeKq7BN2B3hdgwm5xUV9lykknY8DuJkhjuWles`).
- Links and Quantum use IDs, so nothing else changed; Quantum October / November / Combined re-checked, reconciliation 0.

## 91. 1 Dec 2026: live workbook cleanup, Cost Sources and Person EBITDA tabs

- Backup copy made first (`BACKUP 1 Dec 2026 (before cleanup) · LIVE Manager EBITDA`, ID `1fc5cLAbW5firGGdZHAbZmTekcTDMps6Un_u-YL8-ijw`).
- Deleted hidden tabs Explain - Person and FAQ (nothing read them). Offline mapping kept and unhidden (offline team reporting record, no formula reads it).
- `'Mapping +People Costs'`: old September pivot and empty rows removed; team salaries now rows 13-59, shared-cost workings rows 1-10 with plain labels. Team Mapping U / V formulas moved with the rows automatically.
- `'PnL Import'`: old rough workings cleared (V2:Z8, W11:Z21, T22:Z40); U3:U13, U18, AA3:AA5 and the P&L import kept. U2 label and `'EBITDA - November'!A2` note corrected (corp salary / overheads are October actuals; rent and offline centre costs are September figures).
- New first tab **Cost Sources**: each revenue and cost line with this month's amount, whose data, which month's figure, how it is split, and a link.
- New tab **Person EBITDA**: per person revenue / cost / EBITDA for October (October workbook), November (November workbook), December (live, shows once S17 is December 2026) and Combined. Same rule as the reconciliation (4 categories + Revenue Adjustments rows); row 3 checks totals against each month's reconciliation (October 0, November 0).
- Checked: Team Mapping totals unchanged, reconciliation 0, Quantum October / November / Combined read correctly. When the live sheet moves to January, point the December part at a December copy. How It Works (live) rows 174-176.
- Follow-up (owner): Person EBITDA sorted by Combined EBITDA, highest first. Checks still 0. How It Works (live) row 177.
- Follow-up (owner): Person EBITDA EBITDA columns (G, J, M, P) get pastel conditional colours: green above 0, rose below 0. How It Works (live) row 178.

## 92. 1 Dec 2026: Person EBITDA gets revenue split, real managers and a Note column

- SR / AC / VAS revenue columns before Total revenue for October, November, December and Combined (29 columns).
- Manager is never NA: Reporting To NA is replaced by the actual manager (Manager Employee No -> name, else Managers Manager Name; "Top (no manager)" for the four people with neither). Revenue Adjustments rows show the manager they are counted under.
- Note column: typed note first (new `'Team Mapping'!AG` for people, new `'Revenue Adjustments'!K` for adjustment rows), else "Left <DOE>", "Senior manager (own row)", "Reporting To NA" or "Moved from <October manager>". Short notes filled for the known leavers and every current adjustment row.
- Standing rule: every leaver / NA / move / Revenue Adjustment change also updates that person's note.
- Checks: October 0, November 0. Team totals by Manager now group people under their real manager, so a team total here can differ from the report for teams with leavers (the report keeps those in Difference). How It Works (live) row 179.
- Follow-up (owner): column D "Status (now)": Active / Active (senior manager) / Active (not in team count) / Not active. Count of "Active" per manager = the report's November team size (all 43 checked, 254 total). How It Works (live) row 180.

## 93. 1 Dec 2026: per-month teams in Person EBITDA, new Manager EBITDA tab, Team Finder removed

- Person EBITDA: Team (Oct) / Team (Nov) / Team (Dec) column at the start of each month block = who the person reported to that month. Revenue Adjustments rows show "<manager> (Rev. Adj.)"; the October workbook's "counted under" rule shows "<manager> (counted under)". These add to the team's EBITDA, not its size. Size per month = count of the manager's name (October 252, November 254).
- New tab **Manager EBITDA** (managers only): each month's team size, SR / AC / VAS, revenue, cost, EBITDA, plus Combined. Senior managers' own rows count in their own team; Combined applies the Combined tab's "October moves" table. Checked against the report: every October, November and Combined team matches; checks 0.
- Deleted Team Finder and its hidden helper (Explain helper); nothing else read them.
- How It Works (live) rows 181-182.

## 94. 1 Dec 2026: a blank-category VAS coach counted in, revenue only

- Owner reversed the 20 Nov decision (section 65): Revenue Adjustments row 13 under her VAS manager, revenue only (no salary or other cost, team size unchanged), in the live and November workbooks. Note in column K.
- Same day: Finance filled 30 Nov in the P&L, so November marketing rose. Reconciliation 0 in both workbooks; Person and Manager EBITDA checks 0. How It Works (live) row 183.

## 95. 1 Dec 2026: one manager's team merged into another manager's team (owner)

- Owner: a manager reports to another manager, so his whole team is merged into hers. Team Mapping Reporting To changed for him and his team (notes in AG), people-cost rows merged in Mapping +People Costs, his Revenue Adjustments row now counted under her. Same in the November workbook.
- Combined: two new rows in the October moves table move his October row to her (Net still 0). The October tab and October report are not changed.
- Totals unchanged; reconciliation 0; Person and Manager EBITDA checks 0; Quantum Combined shows one team. How It Works (live) row 184.
- Follow-up (owner): a second manager also reports to her; his team merged in the same way (Team Mapping, people-cost rows, both workbooks). He had no October team, so no October move. Totals unchanged; reconciliation 0; checks 0. How It Works (live) row 185.

## 96. 1 Dec 2026: Slack report gets Nov rev and Nov cost columns; Combined report posted to #b2c-extension

- Report: two new columns, Nov rev and Nov cost, just before EBITDA Nov in every team table, the senior-manager table and each thread picture (`lib/ebitdaManagerReport.mjs`, `api/send-report.mjs`). Tested in #dashboard-testing first.
- Posted from Quantum (Send to Slack, Combined, 6 messages) at 14:01 IST, as on 30 Nov. The page had been opened before the deploy finished, so the first post went out without the two new columns. Fixed in place at 14:05: each of the 5 table posts was replaced with the current report and its thread picture swapped for a fresh one (old picture deleted). Header unchanged. Checked by reading the channel and the new pictures.
- New option on the admin edit tool: `slack_edit_bot_message` with `replaceWith {text, blocks, threadPng}` (dry run first).
- Lesson: after a deploy, reload the page before sending.

## 97. 1 Dec 2026: EB1 kept as it was, new version EB2; Person and Manager EBITDA views on the page

- EB1 (Manager EBITDA) is back to exactly the Combined format sent up to 30 Nov. The format sent on 1 Dec (two extra latest-month columns) is a new version, EB2 (`src/lib/ebitdaManagerReportVersionV2.js`), shown first in Send to Slack. The server builds both from one read (`messages` = EB1, `messagesNov` = EB2, separate parses so EB1's pictures keep the old columns). Single-month views: the two are the same.
- Manager EBITDA page: a switch for Team report / Manager EBITDA / Person EBITDA. The last two show the live workbook tabs of the same names (month bands, totals row, search, sortable; all-blank columns hidden). Same access as the page. Checked live: totals equal the reports. How It Works (live) row 187.

## 98. 1 Dec 2026: Manager EBITDA page polish and bug fixes (tested locally first)

- One shared table for every view: name column pinned left, EBITDA columns pinned right (always visible), shadows show when content is scrolled under them, EBITDA cells tinted, zeros dimmed, "-0" no longer shown, hover highlight, tabular numbers.
- Team report: KPI strip, "Jump to" links, total row on every team table, senior-manager "Managers" column moved next to the name, reconciliation headers filled in, sheet-only notes (row numbers, tab names) removed from the page.
- Manager / Person views: TOTAL row (and a "Shown" row when filtering) stay under the header while scrolling; status pills; greyed rows for people not active / managers with no team now; the "(not in a manager's team)" row pinned at the bottom; search ("/" to focus, Esc to clear), status chips, category and manager filters, sort with blanks last, list returns to the top on every sort or filter, CSV download of what is shown; empty December columns hidden; month bands shortened ("Combined").
- Bugs fixed: greyed rows made the pinned cell see-through while scrolling; list stayed mid-way after sort/filter; toolbar wrapped; phone width squeezed the table.
- Layout: tab bar for the three views, month chips only on the Team report, view and month kept in the URL.
- Speed: the page now reads the tables without the Slack pictures; Send to Slack re-reads the sheet with pictures right before the preview opens, so a send always uses the latest read.
- Tested on a local copy of the page with today's sheet data (all views, scroll, filters, sort, CSV, phone width), then deployed and re-checked live.

## 99. 1 Dec 2026: a senior manager's own sale counted under the VAS team (owner)

- The one person left in the "not in a manager's team" block (a senior manager with Reporting To NA) had his own November VAS sale there. Owner: count it under the VAS team's manager, the only VAS team and the manager under his line (same rule as the October sales moved for another senior manager). Revenue Adjustments row 14, revenue only, in the live and November workbooks; notes in K14 and Team Mapping AG.
- The block is now empty; November total unchanged; reconciliation 0 in both workbooks. How It Works (live) row 189.

## 100. 1 Dec 2026: Combined view shows each month beside the combined figures

- Manager EBITDA page, Team report, Combined: every table (teams, senior managers, each team, difference) now has Oct revenue, Oct cost, Nov revenue, Nov cost and EBITDA October next to EBITDA November and EBITDA Combined (all three EBITDA columns pinned right). KPI strip adds EBITDA October.
- November comes from its own tab (matched by row name; API sends `latestSheet` with the Combined view); October = Combined minus November, so the October moves stay included. October / November single views unchanged.
- Tested locally (every row: revenue minus cost equals EBITDA for both months; totals equal the month tabs), then deployed and re-checked live.

## 101. 1 Dec 2026: click a manager to see the coaches; resizable columns

- Manager EBITDA page: clicking a manager (Manager EBITDA view, and the AC / SR / VAS / Offline tables of the Team report) or a senior manager (Team report) opens a pop-up with that team's people from the Person EBITDA tab, month by month. A person shows only the months they were in the team ("(Rev. Adj.)" and "(counted under)" rows included); Combined = those months added; a line confirms the pop-up's October and November EBITDA equal the manager row. Senior managers show all their managers' people (list from the Combined tab's "Managers" column, now read through column P).
- Every non-pinned column can be resized: drag the right edge of its header, double-click to fit the longest text (e.g. the Note column). Repeated month band labels removed.
- Tested locally on the real data, then deployed and checked live.

## 102. 2 Dec 2026: live workbook switched to December

- The November workbook (copy made 1 Dec) is now the November record. Before the switch its Nigeria/Malaysia extract was refreshed so its per-manager figures match the live sheet; totals were already equal.
- Live workbook: tab `EBITDA - November` renamed `EBITDA - December` (every formula that read it now reads December); new tab `EBITDA - November` imports the November workbook's tab (A1:N260). `S1` and `S21` cleared (current month; the one-coach inactive split was November only). `A2` note: people cost is November actual until December actuals arrive.
- SR Deposits query params line set back to the LIVE line and refreshed. Finance's CIB workbook has a new tab `Dec Live 2026` (IMPORTRANGE of the source tab `December`, falling back to the November header row until Finance creates that tab).
- `EBITDA - Combined`: each team block and the difference block add the November import to October and December; headers `EBITDA December` / `EBITDA Combined`; reconciliation adds all three. Senior manager tables: Combined, December (this workbook), November (row 234, imported as reported from the November workbook's own table; its rows sit 2 higher than the live sheet's, so the import reads A209:O230), October.
- First December team change: two coaches who left in November removed from one team (Reporting To NA, marketing flag cleared, notes), and their salary taken out at the team average from both the team row and the people-cost total, the same way as start-of-month leavers in November.
- Quantum: `EBITDA_MONTHS` = October copy, November copy, December live. Combined report labels follow the latest month (`LATEST_SHORT`). The server sends every month's tables (`monthSheets`); the page shows each month's revenue, cost and EBITDA beside Combined (first month = Combined minus the later months, so the October moves stay in October). Tested locally on real sheet values first, then live.
- Checks: Combined = October + November + December to the rupee, reconciliation 0, Person EBITDA and Manager EBITDA checks 0 for all three months.
- Known early-month effect: until December P&L marketing arrives, the month's marketing is 0 and the Nigeria/Malaysia spend already in BigQuery makes other people's per-head marketing slightly negative (nets to 0).
