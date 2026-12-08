import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { DeputyClient } from '../deputy/client.js';
import { ENDPOINTS } from '../deputy/endpoints.js';
import {
  assertWriteEnabled,
  buildCancelSwapPayload,
  buildRequestSwapPayload,
  buildRespondSwapPayload,
} from '../deputy/payloads.js';
import { DeputyMcpError, formatToolError } from '../util/errors.js';
import { findOverlappingShifts } from '../util/overlap.js';

function extractSourceRosterId(details: Record<string, unknown>): number | undefined {
  if (typeof details.SourceRoster === 'number' && details.SourceRoster > 0) {
    return details.SourceRoster;
  }
  const incoming = details.ShiftSwapRequestIn;
  if (Array.isArray(incoming) && incoming.length > 0 && typeof incoming[0] === 'object' && incoming[0] !== null) {
    const first = incoming[0] as Record<string, unknown>;
    if (typeof first.SourceRoster === 'number' && first.SourceRoster > 0) {
      return first.SourceRoster;
    }
  } else if (incoming && typeof incoming === 'object') {
    const obj = incoming as Record<string, unknown>;
    if (typeof obj.SourceRoster === 'number' && obj.SourceRoster > 0) {
      return obj.SourceRoster;
    }
  }
  return undefined;
}

const SWAP_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

export function registerSwapTools(
  server: McpServer,
  deputy: DeputyClient,
  config: AppConfig,
): void {
  server.registerTool(
    'deputy_request_swap',
    {
      title: 'Request Shift Swap',
      description:
        'Request to swap one of your shifts with another shift. Defaults to confirm=false (preview); blocks overlapping shifts unless allowOverlap=true.',
      inputSchema: {
        myShiftId: z.coerce.number().int().positive().describe('Your shift ID to swap out of.'),
        targetShiftId: z.coerce.number().int().positive().describe('Target shift ID to swap into.'),
        message: z.string().optional().describe('Optional message for the swap request.'),
        allowOverlap: z
          .boolean()
          .default(false)
          .describe('Allow requesting the swap even if the target shift overlaps another of your shifts.'),
        confirm: z
          .boolean()
          .default(false)
          .describe('false (default) returns a preview; true sends the POST request.'),
      },
      annotations: SWAP_ANNOTATIONS,
    },
    async ({ myShiftId, targetShiftId, message, allowOverlap, confirm }) => {
      try {
        const [myShift, targetShift, roster] = await Promise.all([
          deputy.getShift(myShiftId),
          deputy.getShift(targetShiftId),
          deputy.listMyShifts(),
        ]);

        const otherShifts = roster.shifts.filter((s) => s.id !== myShiftId);
        const overlaps = findOverlappingShifts(targetShift, otherShifts);
        if (overlaps.length > 0 && !allowOverlap) {
          const conflicts = overlaps.map((o) => `#${o.id} (${o.humanTime})`).join(', ');
          throw new DeputyMcpError(
            `Target shift #${targetShiftId} (${targetShift.humanTime}) overlaps with your existing shift(s): ${conflicts}. Pass allowOverlap=true to override.`,
            'SHIFT_OVERLAP',
          );
        }

        if (!confirm) {
          const preview = {
            preview: true,
            action: 'request_swap',
            myShift,
            targetShift,
            overlapsWith: overlaps,
            message,
          };
          return {
            content: [
              {
                type: 'text',
                text: `[PREVIEW] Would request swap: your shift #${myShiftId} (${myShift.humanTime}) -> target shift #${targetShiftId} (${targetShift.humanTime}). Call again with confirm=true to execute.`,
              },
            ],
            structuredContent: preview as unknown as Record<string, unknown>,
          };
        }

        assertWriteEnabled('request_swap', config.deputyEnableUnverifiedWrites);

        // Re-check latest state before POST
        const [recheckTarget, recheckRoster] = await Promise.all([
          deputy.getShift(targetShiftId),
          deputy.listMyShifts(),
        ]);
        const recheckOverlaps = findOverlappingShifts(
          recheckTarget,
          recheckRoster.shifts.filter((s) => s.id !== myShiftId),
        );
        if (recheckOverlaps.length > 0 && !allowOverlap) {
          throw new DeputyMcpError(
            `Target shift #${targetShiftId} now overlaps with an existing shift; aborting.`,
            'SHIFT_OVERLAP',
          );
        }

        await deputy.post(
          ENDPOINTS.myRosterSwapAction(myShiftId, 'request'),
          buildRequestSwapPayload(myShiftId, targetShiftId, message),
        );

        const details = await deputy.getSwapDetails(myShiftId).catch(() => ({}));
        const result = {
          confirmed: true,
          status: 'swap_requested',
          myShiftId,
          targetShiftId,
          details,
        };
        return {
          content: [
            {
              type: 'text',
              text: `Swap requested: shift #${myShiftId} -> #${targetShiftId}.`,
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
    'deputy_respond_swap',
    {
      title: 'Respond to Shift Swap',
      description:
        'Accept or decline an incoming shift swap. Defaults to confirm=false (preview); checks overlaps when accepting unless allowOverlap=true.',
      inputSchema: {
        shiftId: z.coerce.number().int().positive().describe('Target shift ID associated with the swap.'),
        action: z.enum(['accept', 'decline']).describe('Whether to accept or decline the swap.'),
        sourceShiftId: z.coerce
          .number()
          .int()
          .positive()
          .optional()
          .describe('Requester source shift ID (SourceRoster); auto-resolved from swap details if omitted.'),
        message: z.string().optional().describe('Optional decline message when action=decline.'),
        allowOverlap: z
          .boolean()
          .default(false)
          .describe('Allow accepting even if the shift overlaps an existing shift.'),
        confirm: z
          .boolean()
          .default(false)
          .describe('false (default) returns a preview; true sends the POST request.'),
      },
      annotations: SWAP_ANNOTATIONS,
    },
    async ({ shiftId, action, sourceShiftId, message, allowOverlap, confirm }) => {
      try {
        const [details, shift] = await Promise.all([
          deputy.getSwapDetails(shiftId),
          deputy.getShift(shiftId),
        ]);
        const resolvedSourceId = sourceShiftId ?? extractSourceRosterId(details);

        let overlaps: Array<{ id: number; humanTime: string }> = [];
        if (action === 'accept') {
          const roster = await deputy.listMyShifts();
          overlaps = findOverlappingShifts(shift, roster.shifts).map((o) => ({
            id: o.id,
            humanTime: o.humanTime,
          }));
          if (overlaps.length > 0 && !allowOverlap) {
            const conflicts = overlaps.map((o) => `#${o.id} (${o.humanTime})`).join(', ');
            throw new DeputyMcpError(
              `Accepting swap shift #${shiftId} (${shift.humanTime}) overlaps with your existing shift(s): ${conflicts}. Pass allowOverlap=true to override.`,
              'SHIFT_OVERLAP',
            );
          }
        }

        if (!confirm) {
          const preview = {
            preview: true,
            action: 'respond_swap',
            swapAction: action,
            sourceShiftId: resolvedSourceId,
            message,
            shift,
            details,
            overlapsWith: overlaps,
          };
          return {
            content: [
              {
                type: 'text',
                text: `[PREVIEW] Would ${action} swap for shift #${shiftId} (${shift.humanTime}). Call again with confirm=true to execute.`,
              },
            ],
            structuredContent: preview as unknown as Record<string, unknown>,
          };
        }

        assertWriteEnabled('respond_swap', config.deputyEnableUnverifiedWrites);

        // Re-check before POST
        const latestDetails = await deputy.getSwapDetails(shiftId);
        const finalSourceId = resolvedSourceId ?? extractSourceRosterId(latestDetails);
        if (!finalSourceId) {
          throw new DeputyMcpError(
            'Could not determine SourceRoster ID from swap details; pass sourceShiftId explicitly.',
            'MISSING_SOURCE_ROSTER',
          );
        }

        if (action === 'accept' && !allowOverlap) {
          const [recheckShift, recheckRoster] = await Promise.all([
            deputy.getShift(shiftId),
            deputy.listMyShifts(),
          ]);
          if (findOverlappingShifts(recheckShift, recheckRoster.shifts).length > 0) {
            throw new DeputyMcpError(
              `Swap shift #${shiftId} now overlaps with an existing shift; aborting.`,
              'SHIFT_OVERLAP',
            );
          }
        }

        await deputy.post(
          ENDPOINTS.myRosterSwapAction(shiftId, action),
          buildRespondSwapPayload(finalSourceId, action, message),
        );

        const afterDetails = await deputy.getSwapDetails(shiftId).catch(() => ({}));
        const result = {
          confirmed: true,
          status: action === 'accept' ? 'swap_accepted' : 'swap_declined',
          shiftId,
          details: afterDetails,
        };
        const pastTense = action === 'accept' ? 'accepted' : 'declined';
        return {
          content: [{ type: 'text', text: `Swap ${pastTense} for shift #${shiftId}.` }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );

  server.registerTool(
    'deputy_cancel_swap',
    {
      title: 'Cancel Shift Swap',
      description: 'Cancel a pending shift swap request. Defaults to confirm=false (preview).',
      inputSchema: {
        shiftId: z.coerce.number().int().positive().describe('Shift ID of the pending swap.'),
        confirm: z
          .boolean()
          .default(false)
          .describe('false (default) returns a preview; true sends the POST request.'),
      },
      annotations: {
        ...SWAP_ANNOTATIONS,
        destructiveHint: true,
      },
    },
    async ({ shiftId, confirm }) => {
      try {
        const [details, shift] = await Promise.all([
          deputy.getSwapDetails(shiftId),
          deputy.getShift(shiftId),
        ]);

        if (!confirm) {
          const preview = { preview: true, action: 'cancel_swap', shift, details };
          return {
            content: [
              {
                type: 'text',
                text: `[PREVIEW] Would cancel swap for shift #${shiftId} (${shift.humanTime}). Call again with confirm=true to execute.`,
              },
            ],
            structuredContent: preview as unknown as Record<string, unknown>,
          };
        }

        assertWriteEnabled('cancel_swap', config.deputyEnableUnverifiedWrites);

        await deputy.getSwapDetails(shiftId);
        await deputy.post(
          ENDPOINTS.myRosterSwapAction(shiftId, 'cancel'),
          buildCancelSwapPayload(shiftId),
        );

        const afterDetails = await deputy.getSwapDetails(shiftId).catch(() => ({}));
        const result = {
          confirmed: true,
          status: 'swap_cancelled',
          shiftId,
          details: afterDetails,
        };
        return {
          content: [{ type: 'text', text: `Cancelled swap for shift #${shiftId}.` }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );
}
