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
 * Per-action verification registry. Flip an action to `true` after confirming
 * its request body against a live capture in docs/api-notes.md.
 */
export const VERIFIED_ACTIONS: Record<WriteAction, boolean> = {
  claim_open_shift: false,
  bid_open_shift: false,
  withdraw_bid: false,
  confirm_shift: false,
  request_swap: false,
  respond_swap: false,
  cancel_swap: false,
  offer_shift: false,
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

// UNVERIFIED: confirm via docs/api-notes.md
export function buildClaimOpenShiftPayload(shiftId: number, comment?: string): Record<string, unknown> {
  return {
    Id: shiftId,
    ...(comment ? { Comment: comment } : {}),
  };
}

// UNVERIFIED: confirm via docs/api-notes.md
export function buildBidOpenShiftPayload(shiftId: number, comment?: string): Record<string, unknown> {
  return {
    Roster: shiftId,
    ...(comment ? { Comment: comment } : {}),
  };
}

// UNVERIFIED: confirm via docs/api-notes.md
export function buildWithdrawBidPayload(shiftId: number): Record<string, unknown> {
  return {
    Roster: shiftId,
  };
}

// UNVERIFIED: confirm via docs/api-notes.md
export function buildConfirmShiftPayload(shiftId: number): Record<string, unknown> {
  return {
    Id: shiftId,
  };
}

// UNVERIFIED: confirm via docs/api-notes.md
export function buildRequestSwapPayload(
  myShiftId: number,
  targetShiftId: number,
  message?: string,
): Record<string, unknown> {
  return {
    Roster: myShiftId,
    TargetRoster: targetShiftId,
    ...(message ? { Message: message } : {}),
  };
}

// UNVERIFIED: confirm via docs/api-notes.md
export function buildRespondSwapPayload(
  shiftId: number,
  action: 'accept' | 'decline',
): Record<string, unknown> {
  return {
    Roster: shiftId,
    Action: action,
  };
}

// UNVERIFIED: confirm via docs/api-notes.md
export function buildCancelSwapPayload(shiftId: number): Record<string, unknown> {
  return {
    Roster: shiftId,
  };
}

// UNVERIFIED: confirm via docs/api-notes.md
export function buildOfferShiftPayload(
  shiftId: number,
  employeeIds?: readonly number[],
  message?: string,
): Record<string, unknown> {
  return {
    Roster: shiftId,
    ...(employeeIds && employeeIds.length > 0 ? { Employees: employeeIds } : {}),
    ...(message ? { Message: message } : {}),
  };
}

// UNVERIFIED: confirm via docs/api-notes.md
export function buildCancelOfferPayload(shiftId: number): Record<string, unknown> {
  return {
    Roster: shiftId,
  };
}
