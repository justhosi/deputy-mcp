import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { DeputyClient } from '../deputy/client.js';
import { formatToolError } from '../util/errors.js';

const READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export function registerReadTools(server: McpServer, deputy: DeputyClient): void {
  server.registerTool(
    'deputy_whoami',
    {
      title: 'Deputy Who Am I',
      description: 'Return the authenticated Deputy employee profile and available locations/areas.',
      annotations: READ_ANNOTATIONS,
    },
    async () => {
      try {
        const [user, setup] = await Promise.all([deputy.whoami(), deputy.getSetup()]);
        const payload = { user, setup };
        const text = `${user.name}${user.email ? ` (${user.email})` : ''} — ${setup.locations.length} location(s), ${setup.areas.length} area(s), timezone ${setup.defaultTimezone}`;
        return {
          content: [{ type: 'text', text }],
          structuredContent: payload as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );

  server.registerTool(
    'deputy_list_my_shifts',
    {
      title: 'List My Shifts',
      description:
        'List your assigned shifts in a date range (YYYY-MM-DD). Defaults to today through 14 days ahead (max 62 days).',
      inputSchema: {
        from: z.string().optional().describe('Start date (YYYY-MM-DD), defaults to today.'),
        to: z.string().optional().describe('End date (YYYY-MM-DD), defaults to 14 days after start.'),
      },
      annotations: READ_ANNOTATIONS,
    },
    async ({ from, to }) => {
      try {
        const res = await deputy.listMyShifts(from, to);
        const lines = res.shifts.map(
          (s) =>
            `• #${s.id}: ${s.humanTime}${s.areaName ? ` — ${s.areaName}` : ''}${s.locationName ? ` (${s.locationName})` : ''}`,
        );
        const text =
          res.shifts.length === 0
            ? `No shifts found between ${res.from} and ${res.to} (${res.timezone}).`
            : `${res.shifts.length} shift(s) from ${res.from} to ${res.to} (${res.timezone}):\n${lines.join('\n')}`;
        return {
          content: [{ type: 'text', text }],
          structuredContent: res as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );

  server.registerTool(
    'deputy_next_shift',
    {
      title: 'Get Next Shift',
      description: 'Return your next upcoming shift.',
      annotations: READ_ANNOTATIONS,
    },
    async () => {
      try {
        const shift = await deputy.nextShift();
        const text = shift
          ? `Next shift #${shift.id}: ${shift.humanTime}${shift.areaName ? ` — ${shift.areaName}` : ''}${shift.locationName ? ` (${shift.locationName})` : ''}`
          : 'No upcoming shifts found.';
        return {
          content: [{ type: 'text', text }],
          structuredContent: { shift } as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );

  server.registerTool(
    'deputy_get_shift',
    {
      title: 'Get Shift Details',
      description: 'Fetch details for a single shift by ID.',
      inputSchema: {
        shiftId: z.coerce.number().int().positive().describe('Deputy shift ID.'),
      },
      annotations: READ_ANNOTATIONS,
    },
    async ({ shiftId }) => {
      try {
        const shift = await deputy.getShift(shiftId);
        const text = `Shift #${shift.id}: ${shift.humanTime}${shift.areaName ? ` — ${shift.areaName}` : ''}${shift.locationName ? ` (${shift.locationName})` : ''}`;
        return {
          content: [{ type: 'text', text }],
          structuredContent: { shift } as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );

  server.registerTool(
    'deputy_list_open_shifts',
    {
      title: 'List Open Shifts',
      description:
        'List available open shifts, marking overlaps with your schedule and whether each is instant-claim or approval-bid.',
      inputSchema: {
        from: z.string().optional().describe('Start date (YYYY-MM-DD).'),
        to: z.string().optional().describe('End date (YYYY-MM-DD).'),
        location: z.string().optional().describe('Filter by location name or ID.'),
        area: z.string().optional().describe('Filter by area / operational unit name or ID.'),
      },
      annotations: READ_ANNOTATIONS,
    },
    async ({ from, to, location, area }) => {
      try {
        const res = await deputy.listOpenShifts({ from, to, location, area });
        const lines = res.openShifts.map(
          (s) =>
            `• #${s.id} [${s.claimMode.toUpperCase()}${s.hasOverlap ? ', OVERLAPS' : ''}]: ${s.humanTime}${s.areaName ? ` — ${s.areaName}` : ''}${s.locationName ? ` (${s.locationName})` : ''}`,
        );
        const text =
          res.openShifts.length === 0
            ? 'No matching open shifts available.'
            : `${res.openShifts.length} open shift(s):\n${lines.join('\n')}`;
        return {
          content: [{ type: 'text', text }],
          structuredContent: res as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );

  server.registerTool(
    'deputy_list_my_bids',
    {
      title: 'List My Shift Bids',
      description: 'List your pending or recent open-shift bids.',
      annotations: READ_ANNOTATIONS,
    },
    async () => {
      try {
        const bids = await deputy.listMyBids();
        const text =
          bids.length === 0
            ? 'You have no open-shift bids.'
            : bids
                .map(
                  (b) =>
                    `• Shift #${b.shiftId} (${b.status})${b.shift ? `: ${b.shift.humanTime}` : ''}`,
                )
                .join('\n');
        return {
          content: [{ type: 'text', text }],
          structuredContent: { bids } as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );

  server.registerTool(
    'deputy_list_swap_options',
    {
      title: 'List Swap Options',
      description: 'List shifts you could swap one of your shifts into within a date range.',
      inputSchema: {
        myShiftId: z.coerce.number().int().positive().describe('Your shift ID to swap out of.'),
        from: z.string().optional().describe('Start date (YYYY-MM-DD).'),
        to: z.string().optional().describe('End date (YYYY-MM-DD).'),
      },
      annotations: READ_ANNOTATIONS,
    },
    async ({ myShiftId, from, to }) => {
      try {
        const res = await deputy.listSwapOptions(myShiftId, from, to);
        const lines = res.options.map(
          (s) =>
            `• #${s.id}: ${s.humanTime}${s.areaName ? ` — ${s.areaName}` : ''}${s.locationName ? ` (${s.locationName})` : ''}`,
        );
        const text =
          res.options.length === 0
            ? `No swap options found for shift #${myShiftId} between ${res.from} and ${res.to}.`
            : `${res.options.length} swap option(s) for shift #${myShiftId}:\n${lines.join('\n')}`;
        return {
          content: [{ type: 'text', text }],
          structuredContent: res as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );

  server.registerTool(
    'deputy_get_swap_details',
    {
      title: 'Get Swap Details',
      description: 'Get swap details for a shift.',
      inputSchema: {
        shiftId: z.coerce.number().int().positive().describe('Shift ID.'),
      },
      annotations: READ_ANNOTATIONS,
    },
    async ({ shiftId }) => {
      try {
        const details = await deputy.getSwapDetails(shiftId);
        return {
          content: [{ type: 'text', text: `Swap details for shift #${shiftId}: ${JSON.stringify(details)}` }],
          structuredContent: { shiftId, details },
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );

  server.registerTool(
    'deputy_get_offer_status',
    {
      title: 'Get Offer Status',
      description: 'Get offer status for one of your shifts.',
      inputSchema: {
        shiftId: z.coerce.number().int().positive().describe('Shift ID.'),
      },
      annotations: READ_ANNOTATIONS,
    },
    async ({ shiftId }) => {
      try {
        const status = await deputy.getOfferStatus(shiftId);
        return {
          content: [{ type: 'text', text: `Offer status for shift #${shiftId}: ${JSON.stringify(status)}` }],
          structuredContent: { shiftId, status },
        };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: formatToolError(err) }] };
      }
    },
  );
}
