# Deputy API Notes & Phase 0 Payload Capture Checklist

Deputy's `/v1/my/*` POST request bodies are not documented in the public OpenAPI stub. Before enabling live writes, capture the real payloads from the Deputy web app once and record them here.

> **Security:** Always **delete `Authorization` and `Cookie` headers** before saving any cURL command or response JSON. Never commit tokens or personal data.

## How to capture

1. Open the Deputy web app in your browser.
2. Open **DevTools → Network → filter `Fetch/XHR`** and enable **Preserve log**.
3. Perform each action once on a low-stakes shift.
4. Right-click the request → **Copy as cURL**, strip `Authorization` / `Cookie` headers, and record the request body and response JSON below.
5. Update the corresponding builder in `src/deputy/payloads.ts` and flip its entry in `VERIFIED_ACTIONS` to `true`.

---

## Capture Checklist

| # | Action in the Deputy UI | Expected Request | Status |
|---|---|---|---|
| 1 | Open "Open shifts" / shift marketplace | `GET …/my/roster/open…` (response shape) | [ ] |
| 2 | Pick up an open shift that **doesn't** need approval | `POST …/my/roster/open` | [ ] |
| 3 | Request an open shift that **needs** approval | `POST …/my/roster/bids/request` | [ ] |
| 4 | Withdraw that request | `POST …/my/roster/bids/withdraw` | [ ] |
| 5 | Confirm a newly published shift | `POST …/my/roster/confirm` | [ ] |
| 6 | Start a swap on one of your shifts and choose a target | `GET …/swap/{s}/{e}`, `POST …/{id}/swap/{action}` | [ ] |
| 7 | Cancel that swap (and if possible accept/decline one sent to you) | `POST …/{id}/swap/{action}` | [ ] |
| 8 | Offer one of your shifts to others, then cancel the offer | `POST …/{id}/offer`, `…/offer/cancel` | [ ] |

> **Note:** The web app may call internal endpoints that differ from the documented `/v1/my/*` paths. Keep using the documented paths in `src/deputy/endpoints.ts` and copy only the JSON body shape into `src/deputy/payloads.ts`.

---

## Captured Payloads

### 1. Open Shifts (`GET /v1/my/roster/open`)
- **Verified:** No
- **Notes:**

### 2. Claim Open Shift (`POST /v1/my/roster/open`)
- **Builder:** `buildClaimOpenShiftPayload` in `src/deputy/payloads.ts`
- **Verified:** No
- **Request Body:**
```json
{}
```

### 3. Bid on Open Shift (`POST /v1/my/roster/bids/request`)
- **Builder:** `buildBidOpenShiftPayload` in `src/deputy/payloads.ts`
- **Verified:** No
- **Request Body:**
```json
{}
```

### 4. Withdraw Bid (`POST /v1/my/roster/bids/withdraw`)
- **Builder:** `buildWithdrawBidPayload` in `src/deputy/payloads.ts`
- **Verified:** No
- **Request Body:**
```json
{}
```

### 5. Confirm Shift (`POST /v1/my/roster/confirm`)
- **Builder:** `buildConfirmShiftPayload` in `src/deputy/payloads.ts`
- **Verified:** No
- **Request Body:**
```json
{}
```

### 6. Request Swap (`POST /v1/my/roster/{id}/swap/request`)
- **Builder:** `buildRequestSwapPayload` in `src/deputy/payloads.ts`
- **Verified:** No
- **Request Body:**
```json
{}
```

### 7. Respond / Cancel Swap (`POST /v1/my/roster/{id}/swap/{accept|decline|cancel}`)
- **Builders:** `buildRespondSwapPayload`, `buildCancelSwapPayload` in `src/deputy/payloads.ts`
- **Verified:** No
- **Request Body:**
```json
{}
```

### 8. Offer Shift / Cancel Offer (`POST /v1/my/roster/{id}/offer`, `…/offer/cancel`)
- **Builders:** `buildOfferShiftPayload`, `buildCancelOfferPayload` in `src/deputy/payloads.ts`
- **Verified:** No
- **Request Body:**
```json
{}
```
