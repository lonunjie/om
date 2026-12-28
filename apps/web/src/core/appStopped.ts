// SPDX-License-Identifier: MPL-2.0
// The last writes of the app that ran here before (drafts, and a Core step that was being saved). The app restarts in the same page
// when the Home changes, and stops when OM moves to another window: whoever comes next reads the store only once these are done.
let last: Promise<unknown> = Promise.resolve();

export const appStopping = (writes: Promise<unknown>): void => { last = Promise.allSettled([last, writes]); };
export const appStopped = async (): Promise<void> => { await last; };
