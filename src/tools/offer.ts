import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { DeputyClient } from '../deputy/client.js';
import { ENDPOINTS } from '../deputy/endpoints.js';
import {
  assertWriteEnabled,
  buildCancelOfferPayload,
  buildOfferShiftPayload,
} from '../deputy/payloads.js';
import { formatToolError } from '../util/errors.js';

const OFFER_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

export function registerOfferTools(
  server: McpServer,
  deputy: DeputyClient,
  config: AppConfig,
): void {
  server.registerTool(
    'deputy_offer_shift',
    {
      title: 'Offer Shift',
      description:
        'Offer one of your assigned shifts to other employees. Defaults to confirm=false (preview).',
      inputSchema: {
        shiftId: z.coerce.number().int().positive().describe('Your shift ID to offer.'),
        employeeIds: z
          .array(z.coerce.number().int().positive())
          .optional()
          .describe('Optional list of specific employee IDs to offer the shift to.'),
        message: z.string().optional().describe('Optional message for the offer.'),
        confirm: z
          .boolean()
          .default(false)
          .describe('false (default) returns a preview; true sends the POST request.'),
      },
      annotations: OFFER_ANNOTATIONS,
    },
    async ({ shiftId, employeeIds, message, confirm }) => {
      try {
        const [shift, offerStatus] = await Promise.all([
          deputy.getShift(shiftId),
          deputy.getOfferStatus(shiftId).catch(() => ({})),
        ]);

        if (!confirm) {
          const preview = {
            preview: true,
            action: 'offer_shift',
            shift,
            employeeIds,
            message,
            currentOfferStatus: offerStatus,
          };
          return {
            content: [
              {
                type: 'text',
                text: `[PREVIEW] Would offer shift #${shiftId} (${shift.humanTime})${employeeIds?.length ? ` to employee(s) ${employeeIds.join(', ')}` : ' to eligible coworkers'}. Call again with confirm=true to execute.`,
              },
            ],
            structuredContent: preview as unknown as Record<string, unknown>,
          };
        }

        assertWriteEnabled('offer_shift', config.deputyEnableUnverifiedWrites);

        await deputy.getShift(shiftId);
        await deputy.post(
          ENDPOINTS.myRosterOffer(shiftId),
          buildOfferShiftPayload(shiftId, employeeIds, message),
        );

        const afterStatus = await deputy.getOfferStatus(shiftId).catch(() => ({}));
        const result = {
          confirmed: true,
          status: 'offered',
          shiftId,
          offerStatus: afterStatus,
        };
        return {
          content: [{ type: 'text', text: `Offered shift #${shiftId} (${shift.humanTime}).` }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );

  server.registerTool(
    'deputy_cancel_offer',
    {
      title: 'Cancel Shift Offer',
      description: 'Cancel an active offer on one of your shifts. Defaults to confirm=false (preview).',
      inputSchema: {
        shiftId: z.coerce.number().int().positive().describe('Shift ID of the offer to cancel.'),
        confirm: z
          .boolean()
          .default(false)
          .describe('false (default) returns a preview; true sends the POST request.'),
      },
      annotations: {
        ...OFFER_ANNOTATIONS,
        destructiveHint: true,
      },
    },
    async ({ shiftId, confirm }) => {
      try {
        const [shift, offerStatus] = await Promise.all([
          deputy.getShift(shiftId),
          deputy.getOfferStatus(shiftId),
        ]);

        if (!confirm) {
          const preview = {
            preview: true,
            action: 'cancel_offer',
            shift,
            currentOfferStatus: offerStatus,
          };
          return {
            content: [
              {
                type: 'text',
                text: `[PREVIEW] Would cancel offer for shift #${shiftId} (${shift.humanTime}). Call again with confirm=true to execute.`,
              },
            ],
            structuredContent: preview as unknown as Record<string, unknown>,
          };
        }

        assertWriteEnabled('cancel_offer', config.deputyEnableUnverifiedWrites);

        await deputy.getOfferStatus(shiftId);
        await deputy.post(
          ENDPOINTS.myRosterOfferCancel(shiftId),
          buildCancelOfferPayload(shiftId),
        );

        const afterStatus = await deputy.getOfferStatus(shiftId).catch(() => ({}));
        const result = {
          confirmed: true,
          status: 'offer_cancelled',
          shiftId,
          offerStatus: afterStatus,
        };
        return {
          content: [{ type: 'text', text: `Cancelled offer for shift #${shiftId}.` }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );
}
