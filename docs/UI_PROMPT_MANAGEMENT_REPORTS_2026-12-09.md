# UI prompt: Management Reports (Reports > Management Reports), 2026-12-09

Paste this into the web.tos session. The API is built on platform branch `feat/tos-management-reports` (local only, not on Azure yet).

Owner decisions (2026-12-09):
- The Reports menu gets a third sub-menu, **Management Reports**, next to Operational Reports and Accounts Reports.
- Its main page shows the reports as **cards** that look exactly like the Accounts Reports page: icon, title, one-line description, and "Run report →". Clicking a card opens its criteria panel.
- **All 42 proposed reports appear.** Reports that are not built yet show **"Coming soon"**.
- The page is split into the **12 section headings** the API sends, in the API's order.
- Each user sees **only the cards they hold the permission for** (one permission per report). By default only the Admin role (TENANT_OWNER) holds them.
- Fix the Accounts Reports cards that show `&rsquo;`, `&ldquo;` and `&rdquo;` as literal text (section 9).

Unlike Operational and Accounts, this catalogue is **not** a static list in `src/lib/reports-catalog.ts`. It comes from the API. Do not copy it into the UI.

---

## 1. Navigation

In `src/components/layout/AppShell.tsx`, in the `reports` group, add an entry between Accounts Reports and Auto-Schedule Reports:

```ts
{ id: 'reports-management', label: 'Management Reports', path: '/reports/management' },
```

Show the entry only when the user holds **any** permission that starts with `tos.report.mgmt.`. Read the permissions the same way `needsPermission` / `can()` already read them. If you would rather not add prefix matching, show the entry always: the page then shows its empty state (section 2.4) to users without any of these permissions.

## 2. The card page: `/reports/management`

### 2.1 Data

```
GET /api/tos/reports/management/catalogue        (any signed-in user; the server filters by permission)
```

```jsonc
{
  "criteria": {
    "periodTypes":  [{ "code": "RANGE", "label": "Date range" }, { "code": "MONTH", "label": "Month" }, … "QUARTER", "HALF", "YEAR", "YTD"],
    "presets":      [{ "code": "TODAY", "label": "Today" }, … "LAST_12_MONTHS"],            // 14 presets
    "compareModes": [{ "code": "NONE", … }, { "code": "PREVIOUS", "label": "Previous period" }, { "code": "LAST_YEAR", "label": "Same period last year" }, { "code": "CUSTOM", … }],
    "buckets":      [{ "code": "DAY" }, "WEEK", "MONTH", "QUARTER", "HALF", "YEAR"],
    "topN": [5, 10, 20, 50, 100, 0], "defaultTopN": 20,                                     // 0 = All
    "maxDays": 366,
    "filters": [
      { "key": "bookingType", "param": "bookingType", "label": "Booking type", "lookup": null, "options": [{ "code": "IMPORT" }, …] },
      { "key": "orderType",   "param": "orderType",   "label": "Order type",   "lookup": "/api/master/order-types?pageSize=200", "options": null },
      { "key": "customerCode","param": "customerCode","label": "Customer",     "lookup": "/api/master/parties?role=CUSTOMER" },
      { "key": "lineCode",    "param": "lineCode",    "label": "Shipping line","lookup": "/api/master/parties?role=SHIPPING_LINE" },
      { "key": "haulierCode", "param": "haulierCode", "label": "Haulier",      "lookup": "/api/master/parties?role=HAULIER" },
      { "key": "size",        "param": "size",        "label": "Size",         "options": [{ "code": "20", "label": "20'" }, "40", "45"] },
      { "key": "equipmentType","param": "equipmentType","label": "Size / type","lookup": "/api/master/equipment-types?pageSize=200" },
      { "key": "fullEmpty",   "param": "fullEmpty",   "label": "Full / empty", "options": [FULL, EMPTY] },
      { "key": "direction",   "param": "direction",   "label": "In / out",     "options": [IN, OUT] },
      { "key": "standardMinutes", "param": "standardMinutes", "label": "Service standard (minutes)" }   // a number box
    ]
  },
  "sections": [ { "code": "REVENUE", "title": "Revenue", "titleLocal": "รายได้", "sortOrder": 1, "reports": 7 }, … 12 sections ],
  "reports": [
    {
      "id": "MR-V02", "key": "throughput",
      "title": "Throughput Summary and Trend", "titleLocal": "สรุปปริมาณตู้เข้า-ออก และแนวโน้ม",
      "description": "How many moves and TEU did the depot handle, in and out, full and empty, by period?",
      "category": "management", "group": "Volume / Throughput", "groupCode": "VOLUME", "groupOrder": 2, "sortOrder": 2,
      "icon": "activity",
      "status": "LIVE",                       // or "COMING_SOON"
      "statusNote": null,                     // for COMING_SOON, why (e.g. "Phase 2 - planned.")
      "phase": 1, "feasibility": "Available now", "permission": "tos.report.mgmt.v02",
      "params": ["branch", "period", "compare", "bucket", "groupBy", "rankBy", "topN", "bookingType", "orderType", "customerCode",
                 "lineCode", "haulierCode", "size", "equipmentType", "fullEmpty", "direction"],
      "options": {
        "groupBy": [{ "code": "TIME", "label": "Time (bucket)" }, { "code": "MOVEMENT", … }, …], "defaultGroupBy": "TIME",
        "rankBy":  [{ "code": "moves", "label": "Moves" }, { "code": "teu", "label": "TEU" }], "defaultRankBy": "moves",
        "topN": true, "buckets": true, "standardMinutes": false
      },
      "links": { "data": "/api/tos/reports/management/throughput",
                 "rows": "/api/tos/reports/management/throughput/rows",
                 "document": "/api/tos/reports/management/throughput", "formats": ["pdf", "xlsx"] }
    }
    // COMING_SOON entries have "options": null, "links": null, "params": ["branch"]
  ]
}
```

The `reports` list is already in page order: by `groupOrder`, then by `sortOrder`.

### 2.2 Layout

Copy `src/app/reports/accounts/page.tsx`: the same page header, the count badge (`{reports.length} reports`), the search box, `gecko-report-group-header` and `gecko-report-card-grid`.

- Subtitle: "Summary, ranking and trend reports by period, compared with the previous period or last year."
- One section per entry in `sections` with `reports > 0`, in `sortOrder` order. Heading: `title` with `titleLocal` beside it in muted text, then `· n`.
- Search matches `title`, `titleLocal`, `description` and `id`.

### 2.3 The card

Reuse `ReportCard`, extended to show the status:

- `status === 'LIVE'`: show "Run report →", as today. Clicking opens the criteria panel (section 3).
- `status === 'COMING_SOON'`: use the existing `gecko-report-card-soon` style. The tag reads **"Coming soon"** (not "Not available yet"), with `statusNote` as the tooltip. Clicking does not open the panel. Show an info toast: "`{title}` is coming soon. `{statusNote}`".
- Show `id` (e.g. `MR-V02`) as a small muted tag at the corner. The owner reads the proposal by these ids.

Map the card from the API entry: `icon` takes gecko icon names the Icon component already knows (trending, activity, ship, truck, clock, gate, …).

### 2.4 Empty and error states

- `reports` is empty: show "No management reports are open to you. Ask your administrator to grant them in Roles & Rights."
- Search matches nothing: use the same empty state as Accounts. Write the quotes as JSX entities or Unicode, never inside a JS string (see section 9).

## 3. Criteria panel (drawer)

Build one generic drawer, `ManagementCriteriaDrawer`, from `catalogue.criteria`, `report.params` and `report.options`. Do not hand-write fields per report. Render a field only when its key is in `report.params`.

| Field | Shown when | Sends |
|---|---|---|
| Depot | always | `branchId` = the facility's branch (`useFacility`), as the other report pages do |
| Period | always | **Preset chips** (`criteria.presets`) send `preset=LAST_MONTH`. **Or** a period-type select (`criteria.periodTypes`) and its fields: RANGE → `dateFrom`, `dateTo` (yyyy-MM-dd); MONTH → `year`, `month`; QUARTER → `year`, `quarter`; HALF → `year`, `half`; YEAR → `year`; YTD → nothing more. A preset wins over the period type. Default: preset `LAST_MONTH`. |
| Compare | always | `compare` = NONE / PREVIOUS / LAST_YEAR / CUSTOM (CUSTOM adds `compareFrom`, `compareTo`). Default PREVIOUS. |
| Bucket | `options.buckets` | `bucket`. Default "Auto": send nothing, and the API picks DAY up to 31 days, WEEK up to 92, else MONTH. |
| Group by | `options.groupBy.length > 1` | `groupBy`, default `options.defaultGroupBy` |
| Rank by | groupBy ≠ TIME | `rankBy`, default `options.defaultRankBy` |
| Top N | groupBy ∉ {TIME, HOUR} | `topN` from `criteria.topN` (label 0 as "All"), default `criteria.defaultTopN` |
| Filters | key in `report.params` | multi-field filters from `criteria.filters` (lookup endpoint or fixed options); send `param=value` only when set |
| Service standard | `options.standardMinutes` | `standardMinutes` (1-1440), placeholder 60 |

Buttons: **Show** (opens the screen view, section 4), **PDF**, **Excel** (section 6).

Errors: a 400 is a problem with `errors.{field}`. Put the message under that field; the field names are the query parameter names above. A 403 means "You may not run this report for this depot". A 404 means "Unknown depot".

## 4. The report screen: `/reports/management/[key]?…criteria…`

Keep the criteria in the URL so a view can be bookmarked. Data:

```
GET {links.data}?branchId=…&preset=…|period=…&compare=…&groupBy=…&rankBy=…&topN=…&bucket=…&filters…
```

```jsonc
{
  "reportId": "MR-L01", "key": "line-ranking", "title": "…", "titleLocal": "…", "branchId": "…", "branchCode": "SCT-LCB01",
  "period":        { "from": "2026-11-01", "to": "2026-11-30", "label": "Nov 2026", "days": 30 },
  "comparePeriod": { "from": "2026-10-01", "to": "2026-10-31", "label": "Oct 2026", "days": 31 } | null,
  "compareMode": "PREVIOUS", "groupBy": "LINE", "rankBy": "moves", "topN": 20, "bucket": "DAY",
  "filters": { "fullEmpty": "EMPTY" },                                 // what narrowed it, for the heading
  "measures": [ { "key": "moves", "label": "Moves", "kind": "COUNT" }, { "key": "teu", "label": "TEU", "kind": "TEU" }, … ],
  "kpis": [ { "key": "moves", "label": "Moves", "kind": "COUNT", "value": 1234, "compare": 1100, "change": 134, "changePct": 12.2 }, … ],
  "rows": [
    { "kind": "ITEM", "rank": 1, "previousRank": 2, "code": "MAEU", "name": "Maersk Line", "nameLocal": null, "drillKey": "MAEU",
      "from": null, "to": null,
      "values": { "moves": 400, "teu": 610 }, "compare": { "moves": 350, … }, "change": { "moves": 50, … }, "changePct": { "moves": 14.3, … },
      "share": 32.4, "cumulativeShare": 32.4 },
    { "kind": "OTHERS", "name": "Others (14)", "drillKey": null, … },   // after top N: rows + Others = Total
  ],
  "total": { "kind": "TOTAL", "name": "Total", … },
  "seriesMeasures": ["moves", "teu"],
  "series": [ { "index": 0, "label": "2026-11-01", "from": "…", "to": "…", "values": { "moves": 40, … },
                "compareLabel": "2026-10-01", "compareFrom": "…", "compareTo": "…", "compare": { "moves": 37, … } }, … ],
  "notes": [ "A move is a completed EIR on a truck the gate recorded. 2 voided EIR(s) and 0 migrated EIR(s) in the period are not counted.", … ]
}
```

When `groupBy === 'TIME'`, `rows` are `kind: "BUCKET"` rows, one per day / week / month (each has `from` and `to`), and there are no ranks.

Layout, top to bottom:
1. **Heading**: title (and `titleLocal`), depot, `period.label` with its dates, "compared with `comparePeriod.label`", and the filters as chips. Buttons: Change criteria (reopens the drawer, pre-filled), PDF, Excel.
2. **KPI cards**: one per `kpis` entry. Show the value formatted by `kind`, and when compared, the compare value small, plus `changePct` with an up or down arrow (green up / red down; for `avgTurn`, `avgDays`, `medianTurn`, `p90Turn` and `avgQueue` a rise is bad, so swap the colours). `changePct: null` means no base to compare with: show "–".
3. **Chart**: `series` × `seriesMeasures`. Use columns for the current period with a line for the compare period (dashed, muted). Use a second axis when the two measures differ in kind (e.g. trucks and avgTurn). Clicking a bar drills into that bucket (section 5).
4. **Table**: columns are Rank (and previous rank with ▲▼ when compared, ranked reports only), Code, Name (`nameLocal` under it when present), then per measure the current value, plus Compare and % change when compared, then Share % and Cum. % (ranked reports). Draw the OTHERS row in italics; it is not clickable. Draw the TOTAL row bold and shaded. Sort on the client within ITEM rows only.
5. **Notes**: `notes` as small muted text under the table. They state the definitions and assumptions; show them all.

Format by `kind`: COUNT `#,0`; TEU `#,0.##`; DECIMAL / MINUTES / DAYS `#,0.0` (append "min" or "days" in the column header); PERCENT `0.0 %`; HOUR `HH:00`. A null value prints as "–".

## 5. Drill-down

```
GET {links.rows}?<the same criteria>&groupKey=<row.drillKey>&page=1&pageSize=100
```

- An ITEM row: send `groupKey = row.drillKey`. `"__NONE__"` means "(not recorded)"; send it as it is.
- A BUCKET row, or a chart bar: send the same criteria but `period=RANGE&dateFrom=row.from&dateTo=row.to` and `compare=NONE`, with no `groupKey`.
- A compare figure: send the compare period's dates as the RANGE.
- OTHERS and TOTAL rows: these do not drill.

```jsonc
{ "reportId": "MR-H01", "kind": "MOVE" | "VISIT" | "STAY",
  "columns": [ { "key": "eirNo", "label": "EIR", "kind": "TEXT" }, { "key": "at", "label": "Date / time", "kind": "DATETIME" }, … ],
  "rows": [ { "eirNo": "…", "at": "2026-11-03T09:12:00+07:00", …, "link": { "type": "EIR", "id": "…guid…" } } ],
  "total": 37, "page": 1, "pageSize": 100 }
```

Show the rows in a side panel: a table built from `columns`, paged. Each row opens its `link`:
- `EIR` → the EIR detail page, by gate transaction id.
- `TRUCK_VISIT` → the truck visit (gate visit page).

MOVE rows also carry `bookingId` for a link to the booking.

## 6. Export

PDF and Excel come from the API with the same criteria. Never build them in the browser:

```
GET {links.document}.pdf?<criteria>      GET {links.document}.xlsx?<criteria>
```

Fetch with the bearer token through `apiDownload` / `saveBlob`, as `downloadReport` does (a plain `<a href>` returns 401). The file name comes from Content-Disposition, e.g. `MR-L01_line-ranking_20261101-20261130.pdf`.

The PDF is A4 landscape (A3 when there are many columns). It carries the tenant letterhead where the tenant prints one, a heading with the period, compare period and filters, the KPI lines and notes, the table, and under it a trend table. The chart is on screen only.

## 7. The six reports that are LIVE now

All take `branchId`, the period and compare fields, `bucket`, `groupBy`, `rankBy` and `topN`, plus the filters listed. Permission: `tos.report.mgmt.<id without "MR-", lowercase>`.

| Id | Key / route | Default view | groupBy options | rankBy | Measures (columns) | Chart (`seriesMeasures`) | Drill rows | Extra filters / fields |
|---|---|---|---|---|---|---|---|---|
| MR-V01 Volume Ranking by Customer | `volume-ranking` | ranked by customer, top 20 | CUSTOMER, ORDER_TYPE, BOOKING_TYPE, LINE | boxes, teu | boxes20 (20'), boxes40 (40'), boxes45 (45'), boxesOther, boxes, teu | boxes, teu by bucket | MOVE | all move filters |
| MR-V02 Throughput Summary and Trend | `throughput` | a row per bucket (TIME) | TIME, MOVEMENT, DIRECTION, FULL_EMPTY, SIZE, EQUIPMENT_TYPE, ORDER_TYPE, BOOKING_TYPE | moves, teu | moves, teu, in, out, fullIn, emptyIn, fullOut, emptyOut | moves, teu | MOVE | KPIs also include `trucks` and `movesPerDay` |
| MR-L01 Shipping Line Ranking | `line-ranking` | ranked by line | LINE | moves, teu | moves, in, out, full, empty, teu | moves, teu | MOVE | revenue columns are added later (held) |
| MR-H01 Haulier Ranking | `haulier-ranking` | ranked by haulier | HAULIER, TRUCK (plate) | visits, moves, teu | visits, moves, in, out, teu, boxesPerVisit | visits, moves | MOVE | KPI `notRecordedPct` = visits with no haulier |
| MR-G01 Gate Turnaround and Throughput | `gate-turnaround` | a row per bucket (TIME) | TIME, HOUR, HAULIER, ORDER_TYPE, LANE | trucks, avgTurn | trucks, moves, avgTurn, medianTurn, p90Turn, withinStandardPct, avgQueue, dualMovePct | trucks, avgTurn | VISIT | `standardMinutes` (default 60); KPI `busiestHour` (kind HOUR). HOUR rows come 00 → 23, not ranked. |
| MR-S01 Dwell Time Analysis | `dwell-time` | ranked by line | LINE, CUSTOMER, EQUIPMENT_TYPE, SIZE, FULL_EMPTY, ORDER_TYPE, TIME | boxes, avgDays | boxes, avgDays, medianDays, maxDays, d0_3, d4_7, d8_14, d15_30, d31_60, d60p | boxes, avgDays | STAY | no `direction` filter |

For MR-S01, also draw the six day bands (d0_3 … d60p) of the TOTAL row as a stacked bar or histogram.

The other 36 cards are COMING_SOON. Six of them are Phase 1 revenue reports held for the owner's answers: MR-R01, R02, R03, S03, F01 and E01. Their cards appear and switch to LIVE when the API ships them. The UI needs no change for that, because the drawer is generic.

## 8. Roles & Rights

The 42 new permissions appear in `GET /api/permissions` under module TOS, named "Management report MR-xxx: …". On the role editor, group the codes that start with `tos.report.mgmt.` under a sub-heading **Management Reports**, sorted by id, with "select all" for the group. Only the Owner role (TENANT_OWNER) holds them by default.

## 9. Bug fix: HTML entities on the Accounts and Operational cards

`ReportCard` prints `report.description` as text. Some descriptions in `src/lib/reports-catalog.ts` hold HTML entities inside plain JS strings, so the card shows `&rsquo;` and `&ldquo;` literally. Replace them with Unicode punctuation (’ “ ”) or plain ASCII quotes:

| Line | id | Now | Change to |
|---|---|---|---|
| 404 | op-inbound-full-in | `desktop &ldquo;NYK External&rdquo;` | `desktop “NYK External”` |
| 409 | op-shore-pass-2 | `A terminal&rsquo;s printed …` | `A terminal’s printed …` |
| 414 | op-shore-pass-3 | `A terminal&rsquo;s printed …` | `A terminal’s printed …` |
| 570 | ac-gate-oocl | `A line&rsquo;s … &ldquo;Gate OOCL&rdquo;` | `A line’s … “Gate OOCL”` |
| 580 | ac-lift-off-summary | `A line&rsquo;s … &ldquo;HYUNDAI Lift-Off Summary&rdquo;` | Unicode ’ “ ” |
| 585 | ac-lift-on-summary | `A line&rsquo;s … &ldquo;HYUNDAI Lift-On Summary&rdquo;` | Unicode ’ “ ” |
| 590 | ac-line-refund | `&ldquo;HYUNDAI Refund&rdquo;` | `“HYUNDAI Refund”` |
| 595 | ac-nyk-upload | `A line&rsquo;s … &ldquo;NYK Report&rdquo;` | Unicode ’ “ ” |
| 600 | ac-export-storage | `&ldquo;APL&rdquo;` | `“APL”` |

Check the whole file afterwards with `grep -nE "&[a-z]+;" src/lib/reports-catalog.ts`; it must return nothing. Add a unit test (or a lint step) that fails when any `title` or `description` in `OPERATIONAL_REPORTS` or `ACCOUNTS_REPORTS` matches `/&[a-zA-Z]+;|&#[0-9]+;/`.

`&ldquo;{search}&rdquo;` inside **JSX** (accounts/page.tsx line 148, the empty state) is correct and stays. Only JS string literals are wrong.

The API now has the same guard: its test fails if any management catalogue text contains an entity.
