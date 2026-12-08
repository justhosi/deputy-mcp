import { DeputyMcpError } from '../util/errors.js';

export type WriteAction =
  | 'claim_open_shift'
  | 'bid_open_shift'
  | 'withdraw_bid'
  | 'confirm_shift'
  | 'request_swap'
  | 'respond_swap'
  | 'cancel_swap'
  | 'offer_shift'
  | 'cancel_offer';

/**
 * Per-action verification registry.
 * 8 of 9 actions are verified from Deputy's production web-app bundle (docs/api-notes.md).
 * cancel_offer remains false because the web app migrated it to /api/management/v2/shifts/offers:cancel.
 */
export const VERIFIED_ACTIONS: Record<WriteAction, boolean> = {
  claim_open_shift: true,
  bid_open_shift: true,
  withdraw_bid: true,
  confirm_shift: true,
  request_swap: true,
  respond_swap: true,
  cancel_swap: true,
  offer_shift: true,
  cancel_offer: false,
};

/**
 * Ensures a write action is either individually verified or explicitly enabled
 * via DEPUTY_ENABLE_UNVERIFIED_WRITES=true.
 */
export function assertWriteEnabled(action: WriteAction, enableUnverifiedWrites: boolean): void {
  if (VERIFIED_ACTIONS[action] || enableUnverifiedWrites) {
    return;
  }
  throw new DeputyMcpError(
    `Write action "${action}" is not yet verified against Deputy's live API. Capture its payload in docs/api-notes.md or set DEPUTY_ENABLE_UNVERIFIED_WRITES=true to enable unverified writes (preview with confirm=false still works).`,
    'UNVERIFIED_WRITE_DISABLED',
  );
}

// Verified via Deputy vite-next/index52.js (claimOpenShift)
export function buildClaimOpenShiftPayload(
  shiftId: number,
  _comment?: string,
): Record<string, unknown> {
  return {
    intRosterArray: [shiftId],
  };
}

// Verified via Deputy vite-next/index52.js (requestShiftBid)
export function buildBidOpenShiftPayload(
  shiftId: number,
  _comment?: string,
): Record<string, unknown> {
  return {
    intRosterArray: [shiftId],
  };
}

// Verified via Deputy vite-next/index52.js (withdrawShiftBid)
export function buildWithdrawBidPayload(shiftId: number): Record<string, unknown> {
  return {
    intRosterArray: [shiftId],
  };
}

// Verified via Deputy vite-next/index52.js (confirmShift)
export function buildConfirmShiftPayload(shiftId: number): Record<string, unknown> {
  return {
    intRosterArray: [shiftId],
    blnConfirm: true,
  };
}

// Verified via Deputy vite-next/index52.js (swap/request)
export function buildRequestSwapPayload(
  _myShiftId: number,
  targetShiftId: number,
  message?: string,
): Record<string, unknown> {
  return {
    arrRosterId: [targetShiftId],
    strRequestMessage: (message ?? '').trim(),
  };
}

// Verified via Deputy vite-next/index52.js (swap/accept, swap/decline)
export function buildRespondSwapPayload(
  sourceShiftId: number,
  action: 'accept' | 'decline',
  message?: string,
): Record<string, unknown> {
  if (action === 'decline') {
    return {
      intSourceRosterId: sourceShiftId,
      strDeclinedMessage: (message ?? '').trim(),
    };
  }
  return {
    intSourceRosterId: sourceShiftId,
  };
}

// Verified via Deputy vite-next/index52.js (swap/cancel sends no payload)
export function buildCancelSwapPayload(_shiftId: number): Record<string, unknown> {
  return {};
}

// Verified via Deputy vite-next/index52.js (offer shift)
export function buildOfferShiftPayload(
  _shiftId: number,
  employeeIds?: readonly number[],
  message?: string,
): Record<string, unknown> {
  return {
    arrEmployeeId: employeeIds ? [...employeeIds] : [],
    strOpenShiftMessage: (message ?? '').trim(),
  };
}

// UNVERIFIED: confirm via docs/api-notes.md (web app migrated to /api/management/v2/shifts/offers:cancel)
export function buildCancelOfferPayload(shiftId: number): Record<string, unknown> {
  return {
    Roster: shiftId,
  };
}
