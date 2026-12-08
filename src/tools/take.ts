import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { DeputyClient } from '../deputy/client.js';
import { ENDPOINTS } from '../deputy/endpoints.js';
import {
  assertWriteEnabled,
  buildBidOpenShiftPayload,
  buildClaimOpenShiftPayload,
  buildConfirmShiftPayload,
  buildWithdrawBidPayload,
} from '../deputy/payloads.js';
import { DeputyMcpError, formatToolError } from '../util/errors.js';

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

export function registerTakeTools(
  server: McpServer,
  deputy: DeputyClient,
  config: AppConfig,
): void {
  server.registerTool(
    'deputy_take_open_shift',
    {
      title: 'Take or Bid on Open Shift',
      description:
        'Claim an open shift (or submit a bid if approval is required). Defaults to confirm=false (preview); blocks overlapping shifts unless allowOverlap=true.',
      inputSchema: {
        shiftId: z.coerce.number().int().positive().describe('Open shift ID.'),
        comment: z.string().optional().describe('Optional comment for the manager/bid.'),
        allowOverlap: z
          .boolean()
          .default(false)
          .describe('Allow taking/bidding even if it overlaps an existing shift.'),
        confirm: z
          .boolean()
          .default(false)
          .describe('false (default) returns a preview; true sends the POST request.'),
        fast: z
          .boolean()
          .default(false)
          .describe(
            '1-RTT fast path when confirm=true: skips pre-flight listOpenShifts and post-POST verification GETs (for callers that already listed and overlap-checked).',
          ),
        claimMode: z
          .enum(['claim', 'bid'])
          .optional()
          .describe('Claim mode when fast=true ("claim" or "bid"; defaults to "claim").'),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    async ({ shiftId, comment, allowOverlap, confirm, fast, claimMode }) => {
      try {
        if (confirm && fast) {
          const mode = claimMode ?? 'claim';
          const action = mode === 'claim' ? 'claim_open_shift' : 'bid_open_shift';
          assertWriteEnabled(action, config.deputyEnableUnverifiedWrites);

          if (mode === 'claim') {
            await deputy.post(
              ENDPOINTS.MY_ROSTER_OPEN_CLAIM,
              buildClaimOpenShiftPayload(shiftId, comment),
            );
            const result = {
              confirmed: true,
              status: 'assigned',
              claimMode: 'claim',
              fast: true,
              shiftId,
            };
            return {
              content: [{ type: 'text', text: `Assigned! Claimed open shift #${shiftId}.` }],
              structuredContent: result as unknown as Record<string, unknown>,
            };
          }

          await deputy.post(
            ENDPOINTS.MY_ROSTER_BIDS_REQUEST,
            buildBidOpenShiftPayload(shiftId, comment),
          );
          const result = {
            confirmed: true,
            status: 'pending_approval',
            claimMode: 'bid',
            fast: true,
            shiftId,
          };
          return {
            content: [{ type: 'text', text: `Pending approval: bid submitted for shift #${shiftId}.` }],
            structuredContent: result as unknown as Record<string, unknown>,
          };
        }

        const { openShifts } = await deputy.listOpenShifts();
        const target = openShifts.find((s) => s.id === shiftId);
        if (!target) {
          // Check if shift exists at all to give a helpful message
          const existing = await deputy.getShift(shiftId).catch(() => null);
          if (existing && !existing.isOpen) {
            throw new DeputyMcpError(
              `Shift #${shiftId} is no longer open (it may already be assigned).`,
              'SHIFT_NOT_OPEN',
            );
          }
          throw new DeputyMcpError(
            `Open shift #${shiftId} was not found or was already taken.`,
            'NOT_FOUND_OR_TAKEN',
          );
        }

        if (target.hasOverlap && !allowOverlap) {
          const conflicts = target.overlapsWith.map((o) => `#${o.id} (${o.humanTime})`).join(', ');
          throw new DeputyMcpError(
            `Open shift #${shiftId} (${target.humanTime}) overlaps with your existing shift(s): ${conflicts}. Pass allowOverlap=true to override.`,
            'SHIFT_OVERLAP',
          );
        }

        const action = target.claimMode === 'claim' ? 'claim_open_shift' : 'bid_open_shift';

        if (!confirm) {
          const preview = {
            preview: true,
            action,
            claimMode: target.claimMode,
            shift: target,
            overlapsWith: target.overlapsWith,
            comment,
          };
          const text = [
            `[PREVIEW] Would ${target.claimMode === 'claim' ? 'claim' : 'bid on'} open shift #${shiftId}: ${target.humanTime}${target.areaName ? ` (${target.areaName})` : ''}.`,
            target.hasOverlap
              ? `Warning: overlaps with ${target.overlapsWith.map((o) => `#${o.id}`).join(', ')} (allowOverlap=true).`
              : 'No schedule overlaps detected.',
            'Call again with confirm=true to execute.',
          ].join(' ');
          return {
            content: [{ type: 'text', text }],
            structuredContent: preview as unknown as Record<string, unknown>,
          };
        }

        assertWriteEnabled(action, config.deputyEnableUnverifiedWrites);

        if (target.claimMode === 'claim') {
          await deputy.post(
            ENDPOINTS.MY_ROSTER_OPEN_CLAIM,
            buildClaimOpenShiftPayload(shiftId, comment),
          );
          const verified = await deputy.getShift(shiftId).catch(() => target);
          const result = {
            confirmed: true,
            status: 'assigned',
            claimMode: 'claim',
            shift: verified,
          };
          return {
            content: [
              { type: 'text', text: `Assigned! Claimed open shift #${shiftId}: ${verified.humanTime}.` },
            ],
            structuredContent: result as unknown as Record<string, unknown>,
          };
        }

        await deputy.post(
          ENDPOINTS.MY_ROSTER_BIDS_REQUEST,
          buildBidOpenShiftPayload(shiftId, comment),
        );
        const bids = await deputy.listMyBids().catch(() => []);
        const bid = bids.find((b) => b.shiftId === shiftId);
        const result = {
          confirmed: true,
          status: 'pending_approval',
          claimMode: 'bid',
          shiftId,
          bidStatus: bid?.status ?? 'pending',
        };
        return {
          content: [
            {
              type: 'text',
              text: `Pending approval: bid submitted for shift #${shiftId} (${target.humanTime}).`,
            },
          ],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );

  server.registerTool(
    'deputy_withdraw_bid',
    {
      title: 'Withdraw Shift Bid',
      description: 'Withdraw a pending open-shift bid. Defaults to confirm=false (preview).',
      inputSchema: {
        shiftId: z.coerce.number().int().positive().describe('Shift ID of the bid to withdraw.'),
        confirm: z
          .boolean()
          .default(false)
          .describe('false (default) returns a preview; true sends the POST request.'),
      },
      annotations: {
        ...WRITE_ANNOTATIONS,
        destructiveHint: true,
      },
    },
    async ({ shiftId, confirm }) => {
      try {
        const bids = await deputy.listMyBids();
        const existingBid = bids.find((b) => b.shiftId === shiftId);
        if (!existingBid) {
          throw new DeputyMcpError(`No active bid found for shift #${shiftId}.`, 'BID_NOT_FOUND');
        }

        if (!confirm) {
          const preview = { preview: true, action: 'withdraw_bid', bid: existingBid };
          return {
            content: [
              {
                type: 'text',
                text: `[PREVIEW] Would withdraw bid for shift #${shiftId} (current status: ${existingBid.status}). Call again with confirm=true to execute.`,
              },
            ],
            structuredContent: preview as unknown as Record<string, unknown>,
          };
        }

        assertWriteEnabled('withdraw_bid', config.deputyEnableUnverifiedWrites);

        // Re-check before POST
        const recheckBids = await deputy.listMyBids();
        if (!recheckBids.some((b) => b.shiftId === shiftId)) {
          throw new DeputyMcpError(
            `Bid for shift #${shiftId} is no longer active.`,
            'BID_NOT_FOUND',
          );
        }

        await deputy.post(ENDPOINTS.MY_ROSTER_BIDS_WITHDRAW, buildWithdrawBidPayload(shiftId));

        // Verify read-back
        const afterBids = await deputy.listMyBids().catch(() => []);
        const stillPresent = afterBids.find((b) => b.shiftId === shiftId);
        const result = {
          confirmed: true,
          status: stillPresent ? stillPresent.status : 'withdrawn',
          shiftId,
        };
        return {
          content: [{ type: 'text', text: `Bid for shift #${shiftId} withdrawn (${result.status}).` }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );

  server.registerTool(
    'deputy_confirm_shift',
    {
      title: 'Confirm Assigned Shift',
      description: 'Confirm a newly published shift assigned to you. Defaults to confirm=false (preview).',
      inputSchema: {
        shiftId: z.coerce.number().int().positive().describe('Assigned shift ID to confirm.'),
        confirm: z
          .boolean()
          .default(false)
          .describe('false (default) returns a preview; true sends the POST request.'),
      },
      annotations: {
        ...WRITE_ANNOTATIONS,
        idempotentHint: true,
      },
    },
    async ({ shiftId, confirm }) => {
      try {
        const shift = await deputy.getShift(shiftId);

        if (!confirm) {
          const preview = { preview: true, action: 'confirm_shift', shift };
          return {
            content: [
              {
                type: 'text',
                text: `[PREVIEW] Would confirm shift #${shiftId}: ${shift.humanTime}${shift.areaName ? ` (${shift.areaName})` : ''}. Call again with confirm=true to execute.`,
              },
            ],
            structuredContent: preview as unknown as Record<string, unknown>,
          };
        }

        assertWriteEnabled('confirm_shift', config.deputyEnableUnverifiedWrites);

        // Re-check latest state before POST
        await deputy.getShift(shiftId);
        await deputy.post(ENDPOINTS.MY_ROSTER_CONFIRM, buildConfirmShiftPayload(shiftId));

        // Verify read-back
        const verified = await deputy.getShift(shiftId);
        const result = {
          confirmed: true,
          status: 'confirmed',
          shift: verified,
        };
        return {
          content: [
            { type: 'text', text: `Confirmed shift #${shiftId}: ${verified.humanTime}.` },
          ],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );
}
