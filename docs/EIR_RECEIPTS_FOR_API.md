# EIR → its receipt(s) — SHIPPED (2026-12-08, tenant LIVE)

**Live on Azure 2026-12-08.** `GateTransactionResponse.receipts: GateReceiptResponse[]`
matches the shape below. Verified: EIR-UAT-2612-00022 (MTY_IN) answers `[]`,
which is correct, because nothing was charged on that drop-off. Receipt
CAUAT261200002 for the same box is its later MTY_OUT pick-up on BK-UAT-2612-00028,
which had not gated out yet. The non-empty case is still to be confirmed on the
first paid EIR.

## The problem

On the Gate In screen the clerk prints the receipt straight after Save, because
`POST …/trips` answers `receipt { receiptId, receiptNo }`. That link exists only
in the Save response. Once the clerk leaves the screen, nothing on the EIR says
which receipt paid for it, so **EIR detail cannot offer Print receipt**.

The screen tries three places today, and on a cash drop-off all three are empty.
Example: EIR-UAT-2612-00022 (TTNU3693542, MTY_IN, visit TV-UAT-2612-00025,
booking BK-UAT-2612-00027):

| Source | Answer | Why it is empty |
|---|---|---|
| `GET /api/revenue/window/quote-visit?truckVisitId=` | 404 | the paid charges are not keyed to the truck visit |
| `GET …/gate/transactions/{id}` → `coupon.receiptNo` | null | a drop-off spends no coupon; coupons are for taking a box out |
| `GET /api/revenue/reports/receipts/list?search={orderNo}&issuedFrom=GATE…` | empty page | a guess: depends on `search` matching orderNo and the date window |

## The ask

Add to the EIR detail read (`GET /api/tos/gate/transactions/{gateTransactionId}`):

```jsonc
"receipts": [
  {
    "receiptId": "uuid",
    "receiptNo": "CAKTC261200012",
    "status": "ISSUED",          // ISSUED | VOIDED
    "issuedFrom": "GATE",        // GATE | WINDOW | CASH_BILL
    "payment": "CASH"            // CASH | CREDIT — CREDIT carries no receiptId
  }
]
```

Rules:

1. **Every receipt holding a charge of THIS gate transaction**, not of the whole visit.
2. **The receipt that holds it now.** After a split, the parts, not the voided original
   (the same rule `coupon.receiptNo` follows today).
3. **Voided receipts with no replacement are left out.** `[]` means "nothing to print",
   whether the move was free or billed on account.
4. Works for **drop-off and pick-up** alike. It must not depend on a coupon.
5. Same permission as today's EIR detail. Printing is still guarded by
   `revenue.cash.collect` on `receipt.pdf`.

The API already knows this link: it writes it when Save issues the receipt.
This only reads it back.

## Optional, same root cause

`quote-visit` returns 404 for a visit whose charges were paid at the gate. If the
gate-paid charges were keyed to the truck visit, the visit charges table on EIR
detail would show them too. Please confirm whether that 404 is intended.

## Frontend

Bound already. `GateTransaction.receipts` is read first; the three fallbacks above
stay only for builds that do not send it yet.
