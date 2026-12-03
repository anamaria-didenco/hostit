/**
 * Now Book It's older POS API ("IPOS Partner API", the one Function Tracker
 * uses). Field names follow its OpenAPI spec exactly. A key is made by the
 * venue in Now Book It's Dashboard → Integrations ("POS Vendor Name") and
 * sent as the X-API-KEY header; it belongs to one venue, so no venue ID.
 */

export interface PosCustomer {
  id?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  company?: string | null;
  email?: string | null;
  /** International format. */
  phone?: string | null;
}

export interface PosLink {
  linkName: string;
  linkURL: string;
}

/** POST /Bookings and POST /Bookings/UpdateBookingAsync (with bookingId). */
export interface PosBookingRequest {
  /** Venue-local "yyyy-MM-dd HH:mm". */
  time?: string;
  bookingTimeAsUtc?: string;
  numOfPeople: number;
  /** Create: our own reference. Update: Now Book It's booking id. */
  bookingId?: string;
  serviceId?: string;
  sectionId?: string;
  customer?: PosCustomer;
  notes?: string;
  /** Now Book It table ids. */
  tables?: string[];
  links?: PosLink[];
  /** A status name from GET /Resources/booking-statuses. */
  status?: string;
  duration?: number;
}

export interface PosCreateResponse {
  bookingId?: string | null;
  time?: string | null;
  numOfPeople?: number;
  bookingStatus?: string | null;
  duration?: number;
  tableNames?: string[] | null;
  serviceId?: string | null;
  serviceName?: string | null;
  sectionId?: string | null;
  isSuccess?: boolean;
  errorMessage?: string | null;
}

export interface PosStatus {
  statusType?: string | null;
  code?: string | null;
  name?: string | null;
}

export interface PosTable {
  _id?: string | null;
  name?: string | null;
  shared?: boolean;
  online?: boolean;
  walkinOnly?: boolean;
  capacity?: number;
  minCapacity?: number;
  sectionId?: string | null;
  sectionName?: string | null;
}

/** GET /Bookings/tables: free tables, by area. */
export interface PosSectionTables {
  sectionName?: string | null;
  sectionId?: string | null;
  layoutId?: string | null;
  layoutName?: string | null;
  tables?: PosTable[] | null;
}

export interface PosBookingTable {
  tableId?: string | null;
  tableName?: string | null;
  sectionId?: string | null;
  sectionName?: string | null;
}

/** GET /Bookings/{id}, and each of GET /Bookings. */
export interface PosBooking {
  bookingId?: string | null;
  locationId?: string | null;
  method?: string | null;
  bookedAt?: string | null;
  /** Venue-local time. */
  bookingTime?: string | null;
  duration?: number;
  people?: number;
  customer?: PosCustomer | null;
  tables?: PosBookingTable[] | null;
  status?: PosStatus | null;
  notes?: string | null;
  serviceId?: string | null;
  serviceName?: string | null;
  lastModifiedDate?: string | null;
}

export interface PosBookingList {
  bookings?: PosBooking[] | null;
  count?: number;
}
