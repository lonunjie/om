// SPDX-License-Identifier: MPL-2.0
// Device admissions (om.devices.v1, home-api.md 3.7, ADR-0377): one person's linked devices share one Home. Each device makes its own
// admission secret; the holder of the Home's main secret has the Home admit its hash, and takes it back when the device is removed.

export const DEVICES_FEATURE = "om.devices.v1";
export const DEVICES_PATH = "/v1/devices";
/** Device admissions live at once on one Home. */
export const MAX_DEVICE_ADMISSIONS = 16;

const HASH = /^[0-9a-f]{64}$/;
/** An `admissionHash` as it travels: 64 lowercase hex digits. Public, never a capability. */
export const isAdmissionHash = (v: unknown): v is string => typeof v === "string" && HASH.test(v);
