export interface RawMe {
  UserId?: number;
  EmployeeId?: number;
  Name?: string;
  FirstName?: string;
  LastName?: string;
  DisplayName?: string;
  PrimaryEmail?: string;
  Company?: number;
  Portfolio?: string;
  [key: string]: unknown;
}

export interface RawSetup {
  Locations?: Array<{
    Id?: number;
    CompanyName?: string;
    Timezone?: string;
    [key: string]: unknown;
  }>;
  OperationalUnits?: Array<{
    Id?: number;
    OperationalUnitName?: string;
    Company?: number;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

export interface RawShift {
  Id?: number;
  StartTime?: number;
  EndTime?: number;
  Mealbreak?: string | number;
  TotalTime?: number;
  OperationalUnit?: number;
  OperationalUnitObject?: {
    Id?: number;
    OperationalUnitName?: string;
    Company?: number;
    CompanyName?: string;
    [key: string]: unknown;
  };
  Company?: number;
  CompanyName?: string;
  Comment?: string;
  Published?: boolean;
  ConfirmStatus?: number | string;
  Open?: boolean;
  ApprovalRequired?: boolean;
  NeedsApproval?: boolean;
  Employee?: number;
  MatchedByTimesheet?: number;
  [key: string]: unknown;
}

export interface NormalizedUser {
  userId?: number;
  employeeId?: number;
  name: string;
  email?: string;
  companyId?: number;
}

export interface NormalizedLocation {
  id: number;
  name: string;
  timezone?: string;
}

export interface NormalizedArea {
  id: number;
  name: string;
  locationId?: number;
}

export interface NormalizedSetup {
  locations: NormalizedLocation[];
  areas: NormalizedArea[];
  defaultTimezone: string;
}

export interface NormalizedShift {
  id: number;
  startUnix: number;
  endUnix: number;
  startIso: string;
  endIso: string;
  humanTime: string;
  durationHours: number;
  breakMinutes: number;
  timezone: string;
  locationId?: number;
  locationName?: string;
  areaId?: number;
  areaName?: string;
  comment?: string;
  published?: boolean;
  confirmStatus?: string | number;
  isOpen: boolean;
}

export interface NormalizedOpenShift extends NormalizedShift {
  claimMode: 'claim' | 'bid';
  overlapsWith: Array<{
    id: number;
    humanTime: string;
    areaName?: string;
    locationName?: string;
  }>;
  hasOverlap: boolean;
}

export interface NormalizedBid {
  shiftId: number;
  status: string;
  shift?: NormalizedShift;
  raw: Record<string, unknown>;
}
