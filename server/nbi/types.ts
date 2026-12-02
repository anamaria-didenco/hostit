/**
 * Now Book It platform API types. Field names follow the published OpenAPI
 * specs exactly (Reservation API v1 at …/api/reservations and Webhooks API v1
 * at …/api/comms). Every wall-clock value is venue-local and never carries a
 * "Z" or an offset; createdAt/updatedAt are absolute UTC instants.
 */

export type NbiEnv = "production" | "uat";

/** `U` unconfirmed, `P$` pending payment, `C` confirmed, `X` cancelled,
 *  `NS` cancelled no-show, `S` seated, `F` finished, `SP` standby pending,
 *  `TX` SMS sent or failed. Venues can add their own, so it isn't closed. */
export type ReservationStatusCode = "U" | "P$" | "C" | "X" | "NS" | "S" | "F" | "SP" | "TX" | (string & {});

// ─── Availability ────────────────────────────────────────────────────────────

export interface AvailabilitySection {
  sectionId: string;
  sectionName: string;
  /** "HH:mm:ss", venue-local; seconds always "00". */
  availableTimes: string[];
}

export interface AvailabilityService {
  serviceId: string;
  serviceName: string;
  continuesBack: boolean;
  continuesNext: boolean;
  /** A dated one-off rather than a recurring sitting; exempt from the
   *  venue's future-booking horizon. */
  isEvent: boolean;
  description?: string;
  policyAgreementRequired: boolean;
  policyAgreementText?: string;
  /** Omitted when the integration isn't granted pricing. */
  pricing?: unknown;
  menuOptions?: unknown[];
  menuOptionUpSellItems?: unknown[];
  availableSections: AvailabilitySection[];
}

export interface AvailabilityDay {
  venueId: string;
  /** The venue's own calendar date, "YYYY-MM-DD". */
  date: string;
  isVenueOpen: boolean;
  availableServices: AvailabilityService[];
}

export interface AvailabilityQuery {
  /** "YYYY-MM-DD" (whole day) or "YYYY-MM-DDTHH:mm:ss" (that exact time). */
  startDate: string;
  /** Inclusive; defaults to startDate. Same two forms. */
  endDate?: string;
  partySize: number;
  serviceId?: string;
  sectionId?: string;
  includeDiaryOnlyTables?: boolean;
  includeWalkInOnlyTables?: boolean;
}

// ─── Reservations ────────────────────────────────────────────────────────────

export interface ReservationOption {
  id: string;
  name?: string;
  unitPrice?: number;
  quantity?: number;
  paymentType?: string;
  isUpsell?: boolean;
}

export interface ReservationPaymentDetails {
  paymentType: string;
  pricingType?: string;
  currency?: string;
  total: number;
  paid: number;
  state: string;
  transactionId?: string;
  paidAt?: string;
  dueBy?: string;
}

export interface Reservation {
  /** Addresses the reservation (not bookingRef). */
  id: string;
  /** The reference quoted to a guest; not usable in a path. */
  bookingRef?: string;
  status?: ReservationStatusCode;
  statusId?: string;
  reservationType?: "Booking" | "WaitList" | "StandbyList";
  /** Venue-local wall clock, "YYYY-MM-DDTHH:mm:ss". */
  bookingDateTime: string;
  durationMinutes?: number;
  partySize: number;
  service?: { id?: string; name?: string };
  diner?: { id?: string; firstName?: string; lastName?: string; email?: string; phone?: string };
  tableIds: string[];
  /** The section asked for — often not where the allocated table sits. */
  requestedSectionId?: string;
  /** Set when the reservation replaced another on a date move. */
  movedFromBookingId?: string;
  tagIds: string[];
  optionsSelected: ReservationOption[];
  paymentDetails: ReservationPaymentDetails;
  notes?: string;
  source?: string;
  subscribed: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface SelectedOption {
  menuOptionId: string;
  quantity: number;
  extras?: { menuOptionId: string; quantity: number }[];
}

/** POST /venue/{venueId}/reservation. VenueFlow never lets Now Book It
 *  message a function client, and never records marketing consent, so
 *  `comms` and `subscribed` can only be false. */
export interface CreateReservationRequest {
  localBookingDateAndTime: string;
  partySize: number;
  serviceId: string;
  sectionId?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  /** International format, at most 20 characters. */
  mobileNumber?: string;
  subscribed?: false;
  termsAgreementChecked?: boolean;
  comms?: false;
  companyName?: string;
  membershipNumber?: string;
  notes?: string;
  tagIds?: string[];
  selectedOptions?: SelectedOption[];
  includeDiaryOnlyTables?: boolean;
  includeWalkInOnlyTables?: boolean;
}

/** PATCH /venue/{venueId}/reservation/{id}. Only the fields sent change;
 *  an empty body is a 400. A different date returns a new reservation id. */
export interface UpdateReservationRequest {
  localBookingDateAndTime?: string;
  partySize?: number;
  sectionId?: string;
  serviceId?: string;
  tableId?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  mobileNumber?: string;
  companyName?: string;
  membershipNumber?: string;
  notes?: string;
  tagIds?: string[];
  selectedOptions?: SelectedOption[];
  /** The venue's status id (e.g. "status_confirmed"), not the code. */
  status?: string;
  includeDiaryOnlyTables?: boolean;
  includeWalkInOnlyTables?: boolean;
}

export interface CancelledReservation {
  id: string;
  status?: ReservationStatusCode;
}

// ─── Reference data ──────────────────────────────────────────────────────────

export interface VenueTag {
  id: string;
  name: string;
  tagType?: { id?: string; name?: string };
  icon?: string;
  online?: boolean;
  order?: number;
}

export interface ReservationStatus {
  id: string;
  name: string;
  code?: ReservationStatusCode;
  statusType?: string;
  /** Kept out of the venue's own status picker. */
  hide?: boolean;
  order?: number;
}

// ─── Webhooks (…/api/comms) ──────────────────────────────────────────────────

export interface WebhookEventType {
  eventType: string;
  permission?: string;
  description?: string;
}

export interface WebhookEventsResponse {
  events: WebhookEventType[];
}

// ─── Errors ──────────────────────────────────────────────────────────────────

/** The two documented error bodies: ErrorResponse / ValidationErrorResponse
 *  ({ code, message, requestId, errors? }) for 400/404/500 and the webhooks
 *  API, and DetailResponse ({ detail }) for 409/501 and some 404s. */
export interface NbiErrorBody {
  code?: string;
  message?: string;
  requestId?: string;
  errors?: Record<string, string[]>;
  detail?: string;
}

export type NbiErrorKind =
  | "validation"        // 400
  | "conflict"          // 409
  | "not_implemented"   // 501
  | "not_found"         // 404
  | "auth"              // 401, or 403 from the reservation API (bad key / key for another venue)
  | "permission"        // 403 from the webhooks API (key lacks a permission)
  | "rate_limited"      // 429, or VenueFlow's own pacing
  | "server"            // 5xx, or an answer that couldn't be read
  | "timeout"           // no answer in time
  | "unreachable"       // the connection itself failed
  | "config";           // refused before sending (address not allowed, bad input)
