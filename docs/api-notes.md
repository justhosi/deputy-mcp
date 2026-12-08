# Deputy API Notes & Payload Verification

Deputy's `/v1/my/*` POST request bodies are not documented in the public OpenAPI stub. Eight of the nine employee write actions were verified directly against Deputy's production web-app bundle (`vite-next/index52.js`); `cancel_offer` remains unverified on V1 because the web app migrated it to `/api/management/v2/shifts/offers:cancel`.

## Verification Checklist

| # | Action | Endpoint | Verified |
|---|---|---|---|
| 1 | Open shifts list | `GET /api/v1/my/roster/open` | [x] |
| 2 | Claim open shift (`claim_open_shift`) | `POST /api/v1/my/roster/open` | [x] |
| 3 | Bid on open shift (`bid_open_shift`) | `POST /api/v1/my/roster/bids/request` | [x] |
| 4 | Withdraw bid (`withdraw_bid`) | `POST /api/v1/my/roster/bids/withdraw` | [x] |
| 5 | Confirm shift (`confirm_shift`) | `POST /api/v1/my/roster/confirm` | [x] |
| 6 | Request swap (`request_swap`) | `POST /api/v1/my/roster/{id}/swap/request` | [x] |
| 7 | Respond / cancel swap (`respond_swap`, `cancel_swap`) | `POST /api/v1/my/roster/{id}/swap/{accept\|decline\|cancel}` | [x] |
| 8 | Offer shift (`offer_shift`) | `POST /api/v1/my/roster/{id}/offer` | [x] |
| 9 | Cancel offer (`cancel_offer`) | `POST /api/v1/my/roster/{id}/offer/cancel` | [ ] |

---

## Verified Request Bodies (`src/deputy/payloads.ts`)

### 2. Claim Open Shift (`POST /api/v1/my/roster/open`)
- **Builder:** `buildClaimOpenShiftPayload`
- **Verified:** Yes (`vite-next/index52.js` `claimOpenShift`)
```json
{ "intRosterArray": [12345] }
```

### 3. Bid on Open Shift (`POST /api/v1/my/roster/bids/request`)
- **Builder:** `buildBidOpenShiftPayload`
- **Verified:** Yes (`vite-next/index52.js` `requestShiftBid`)
```json
{ "intRosterArray": [12345] }
```

### 4. Withdraw Bid (`POST /api/v1/my/roster/bids/withdraw`)
- **Builder:** `buildWithdrawBidPayload`
- **Verified:** Yes (`vite-next/index52.js` `withdrawShiftBid`)
```json
{ "intRosterArray": [12345] }
```

### 5. Confirm Shift (`POST /api/v1/my/roster/confirm`)
- **Builder:** `buildConfirmShiftPayload`
- **Verified:** Yes (`vite-next/index52.js` `confirmShift`)
```json
{ "intRosterArray": [12345], "blnConfirm": true }
```

### 6. Request Swap (`POST /api/v1/my/roster/{myShiftId}/swap/request`)
- **Builder:** `buildRequestSwapPayload`
- **Verified:** Yes (`vite-next/index52.js` `swap/request`)
```json
{ "arrRosterId": [67890], "strRequestMessage": "" }
```

### 7. Respond / Cancel Swap (`POST /api/v1/my/roster/{targetShiftId}/swap/{accept|decline|cancel}`)
- **Builders:** `buildRespondSwapPayload`, `buildCancelSwapPayload`
- **Verified:** Yes (`vite-next/index52.js` `swap/accept`, `swap/decline`, `swap/cancel`)
- **Accept:** `{ "intSourceRosterId": 12345 }`
- **Decline:** `{ "intSourceRosterId": 12345, "strDeclinedMessage": "" }`
- **Cancel:** `{}`

### 8. Offer Shift (`POST /api/v1/my/roster/{shiftId}/offer`)
- **Builder:** `buildOfferShiftPayload`
- **Verified:** Yes (`vite-next/index52.js` `offer`)
```json
{ "arrEmployeeId": [], "strOpenShiftMessage": "" }
```

### 9. Cancel Offer (`POST /api/v1/my/roster/{shiftId}/offer/cancel`)
- **Builder:** `buildCancelOfferPayload`
- **Verified:** No — web app migrated to V2 `POST /api/management/v2/shifts/offers:cancel` (`{ "shiftIds": [12345], "role": "EMPLOYEE" }`). Kept disabled behind `VERIFIED_ACTIONS.cancel_offer = false`.
