import { formatShiftTimes, parseMealbreakMinutes } from '../util/dates.js';
import type {
  NormalizedArea,
  NormalizedBid,
  NormalizedLocation,
  NormalizedOpenShift,
  NormalizedSetup,
  NormalizedShift,
  NormalizedUser,
  RawMe,
  RawSetup,
  RawShift,
} from './types.js';

export function normalizeMe(raw: RawMe): NormalizedUser {
  const fullName = [raw.FirstName, raw.LastName].filter(Boolean).join(' ').trim();
  const name = raw.DisplayName ?? raw.Name ?? (fullName || 'Unknown User');
  return {
    userId: typeof raw.UserId === 'number' ? raw.UserId : undefined,
    employeeId: typeof raw.EmployeeId === 'number' ? raw.EmployeeId : undefined,
    name,
    email: typeof raw.PrimaryEmail === 'string' ? raw.PrimaryEmail : undefined,
    companyId: typeof raw.Company === 'number' ? raw.Company : undefined,
  };
}

export function normalizeSetup(raw: RawSetup, overrideTimezone?: string): NormalizedSetup {
  const locations: NormalizedLocation[] = [];
  const rawLocs = Array.isArray(raw.Locations) ? raw.Locations : [];
  for (const loc of rawLocs) {
    if (typeof loc.Id === 'number') {
      locations.push({
        id: loc.Id,
        name: loc.CompanyName ?? `Location ${loc.Id}`,
        timezone: typeof loc.Timezone === 'string' && loc.Timezone ? loc.Timezone : undefined,
      });
    }
  }

  const areas: NormalizedArea[] = [];
  const rawUnits = Array.isArray(raw.OperationalUnits) ? raw.OperationalUnits : [];
  for (const unit of rawUnits) {
    if (typeof unit.Id === 'number') {
      areas.push({
        id: unit.Id,
        name: unit.OperationalUnitName ?? `Area ${unit.Id}`,
        locationId: typeof unit.Company === 'number' ? unit.Company : undefined,
      });
    }
  }

  const defaultTimezone =
    overrideTimezone ?? locations.find((l) => l.timezone)?.timezone ?? 'UTC';

  return { locations, areas, defaultTimezone };
}

export function resolveShiftTimezone(
  raw: RawShift,
  setup?: NormalizedSetup,
  overrideTimezone?: string,
): string {
  if (overrideTimezone) {
    return overrideTimezone;
  }
  const companyId = raw.Company ?? raw.OperationalUnitObject?.Company;
  if (companyId !== undefined && setup) {
    const loc = setup.locations.find((l) => l.id === companyId);
    if (loc?.timezone) {
      return loc.timezone;
    }
  }
  return setup?.defaultTimezone ?? 'UTC';
}

export function normalizeShift(
  raw: RawShift,
  setup?: NormalizedSetup,
  overrideTimezone?: string,
): NormalizedShift {
  const id = typeof raw.Id === 'number' ? raw.Id : Number(raw.Id ?? 0);
  const startUnix = typeof raw.StartTime === 'number' ? raw.StartTime : 0;
  const endUnix = typeof raw.EndTime === 'number' ? raw.EndTime : 0;
  const breakMinutes = parseMealbreakMinutes(raw.Mealbreak);
  const timezone = resolveShiftTimezone(raw, setup, overrideTimezone);
  const times = formatShiftTimes(startUnix, endUnix, timezone, breakMinutes);

  const areaId =
    typeof raw.OperationalUnit === 'number'
      ? raw.OperationalUnit
      : raw.OperationalUnitObject?.Id;
  const setupArea = areaId !== undefined ? setup?.areas.find((a) => a.id === areaId) : undefined;
  const areaName =
    raw.OperationalUnitObject?.OperationalUnitName ?? setupArea?.name;

  const locationId =
    typeof raw.Company === 'number'
      ? raw.Company
      : raw.OperationalUnitObject?.Company ?? setupArea?.locationId;
  const setupLoc =
    locationId !== undefined ? setup?.locations.find((l) => l.id === locationId) : undefined;
  const locationName =
    raw.CompanyName ?? raw.OperationalUnitObject?.CompanyName ?? setupLoc?.name;

  return {
    id,
    startUnix,
    endUnix,
    startIso: times.startIso,
    endIso: times.endIso,
    humanTime: times.human,
    durationHours: times.durationHours,
    breakMinutes: times.breakMinutes,
    timezone,
    locationId,
    locationName,
    areaId,
    areaName,
    comment: typeof raw.Comment === 'string' && raw.Comment ? raw.Comment : undefined,
    published: typeof raw.Published === 'boolean' ? raw.Published : undefined,
    confirmStatus: raw.ConfirmStatus,
    isOpen: Boolean(raw.Open),
  };
}

export function normalizeOpenShift(
  raw: RawShift,
  myShifts: readonly NormalizedShift[],
  setup?: NormalizedSetup,
  overrideTimezone?: string,
): NormalizedOpenShift {
  const base = normalizeShift({ ...raw, Open: true }, setup, overrideTimezone);
  const needsApproval = Boolean(raw.ApprovalRequired ?? raw.NeedsApproval);
  const claimMode: 'claim' | 'bid' = needsApproval ? 'bid' : 'claim';

  const overlapsWith = myShifts
    .filter((mine) => mine.id !== base.id && base.startUnix < mine.endUnix && mine.startUnix < base.endUnix)
    .map((mine) => ({
      id: mine.id,
      humanTime: mine.humanTime,
      areaName: mine.areaName,
      locationName: mine.locationName,
    }));

  return {
    ...base,
    claimMode,
    overlapsWith,
    hasOverlap: overlapsWith.length > 0,
  };
}

export function normalizeBid(
  raw: Record<string, unknown>,
  setup?: NormalizedSetup,
  overrideTimezone?: string,
): NormalizedBid {
  const rosterObj =
    raw.RosterObject && typeof raw.RosterObject === 'object'
      ? (raw.RosterObject as RawShift)
      : typeof raw.StartTime === 'number'
        ? (raw as RawShift)
        : undefined;

  const shiftId = Number(raw.Roster ?? raw.RosterId ?? raw.Id ?? rosterObj?.Id ?? 0);
  const status = String(raw.Status ?? raw.BidStatus ?? 'pending');

  return {
    shiftId,
    status,
    shift: rosterObj ? normalizeShift(rosterObj, setup, overrideTimezone) : undefined,
    raw,
  };
}
