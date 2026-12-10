/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as automation from "../automation.js";
import type * as cleanup from "../cleanup.js";
import type * as crons from "../crons.js";
import type * as delivery from "../delivery.js";
import type * as deliveryAdmin from "../deliveryAdmin.js";
import type * as deliveryAttempt from "../deliveryAttempt.js";
import type * as deliveryClaims from "../deliveryClaims.js";
import type * as deliverySchedule from "../deliverySchedule.js";
import type * as deliverySweeper from "../deliverySweeper.js";
import type * as devSeed from "../devSeed.js";
import type * as http from "../http.js";
import type * as http_auth from "../http/auth.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_clock from "../lib/clock.js";
import type * as lib_dates from "../lib/dates.js";
import type * as lib_events from "../lib/events.js";
import type * as lib_rules from "../lib/rules.js";
import type * as lib_signedRequest from "../lib/signedRequest.js";
import type * as lib_signing from "../lib/signing.js";
import type * as lib_timezone from "../lib/timezone.js";
import type * as lib_toolNames from "../lib/toolNames.js";
import type * as lib_toolStatus from "../lib/toolStatus.js";
import type * as loans from "../loans.js";
import type * as operationResults from "../operationResults.js";
import type * as requests from "../requests.js";
import type * as seenEventIds from "../seenEventIds.js";
import type * as tools from "../tools.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  automation: typeof automation;
  cleanup: typeof cleanup;
  crons: typeof crons;
  delivery: typeof delivery;
  deliveryAdmin: typeof deliveryAdmin;
  deliveryAttempt: typeof deliveryAttempt;
  deliveryClaims: typeof deliveryClaims;
  deliverySchedule: typeof deliverySchedule;
  deliverySweeper: typeof deliverySweeper;
  devSeed: typeof devSeed;
  http: typeof http;
  "http/auth": typeof http_auth;
  "lib/auth": typeof lib_auth;
  "lib/clock": typeof lib_clock;
  "lib/dates": typeof lib_dates;
  "lib/events": typeof lib_events;
  "lib/rules": typeof lib_rules;
  "lib/signedRequest": typeof lib_signedRequest;
  "lib/signing": typeof lib_signing;
  "lib/timezone": typeof lib_timezone;
  "lib/toolNames": typeof lib_toolNames;
  "lib/toolStatus": typeof lib_toolStatus;
  loans: typeof loans;
  operationResults: typeof operationResults;
  requests: typeof requests;
  seenEventIds: typeof seenEventIds;
  tools: typeof tools;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
