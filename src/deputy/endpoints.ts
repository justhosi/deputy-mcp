export const ENDPOINTS = {
  ME: '/v1/me',
  MY_SETUP: '/v1/my/setup',
  MY_ROSTER: '/v1/my/roster',
  myRosterRange: (from: string, to: string) =>
    `/v1/my/roster/${encodeURIComponent(from)}/${encodeURIComponent(to)}`,
  myRosterById: (id: number | string) =>
    `/v1/my/roster/${encodeURIComponent(String(id))}`,
  MY_ROSTER_OPEN: '/v1/my/roster/open',
  myRosterOpenRange: (start: string, end: string, maxWaitTime = 0) =>
    `/v1/my/roster/open/${encodeURIComponent(start)}/${encodeURIComponent(end)}/${encodeURIComponent(String(maxWaitTime))}`,
  MY_ROSTER_BIDS: '/v1/my/roster/bids',
  myRosterSwapOptions: (start: string, end: string) =>
    `/v1/my/roster/swap/${encodeURIComponent(start)}/${encodeURIComponent(end)}`,
  myRosterSwapDetails: (id: number | string) =>
    `/v1/my/roster/${encodeURIComponent(String(id))}/swapdetails`,
  myRosterOfferStatus: (id: number | string) =>
    `/v1/my/roster/${encodeURIComponent(String(id))}/offer/status`,

  // Write endpoints
  MY_ROSTER_OPEN_CLAIM: '/v1/my/roster/open',
  MY_ROSTER_BIDS_REQUEST: '/v1/my/roster/bids/request',
  MY_ROSTER_BIDS_WITHDRAW: '/v1/my/roster/bids/withdraw',
  MY_ROSTER_CONFIRM: '/v1/my/roster/confirm',
  myRosterSwapAction: (id: number | string, action: 'request' | 'accept' | 'decline' | 'cancel') =>
    `/v1/my/roster/${encodeURIComponent(String(id))}/swap/${encodeURIComponent(action)}`,
  myRosterOffer: (id: number | string) =>
    `/v1/my/roster/${encodeURIComponent(String(id))}/offer`,
  myRosterOfferCancel: (id: number | string) =>
    `/v1/my/roster/${encodeURIComponent(String(id))}/offer/cancel`,
} as const;
