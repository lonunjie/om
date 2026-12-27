import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DESTRUCTIVE_INTENT_KINDS, INTENT_KINDS, asOperationId, asProfileGeneration, asProfileId, captureProfileContext } from "@om/platform-api";
import type { ConfirmationToken, CoreIntent } from "@om/platform-api";
import type { ActionResult } from "./registry";
import { createActionRegistry, MAX_NEW_GROUP_INVITEES } from "./registry";

const ctx = captureProfileContext(asProfileId("p1"), asProfileGeneration("g1"));
let n = 0;
const registry = createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) });
const intentOf = (r: ActionResult): CoreIntent => {
  if (r.status !== "intent") throw new Error(`expected intent, got ${r.status}`);
  return r.intent;
};
const block = { personId: "person-1", scope: "local" };

describe("Action Registry", () => {
  it("UI-01: send-message yields a typed SendMessage CoreIntent bound to the captured context", () => {
    const intent = intentOf(registry.resolve({ actionId: "send-message", params: { conversationId: "c1", text: "hi" }, ctx, origin: "direct" }));
    expect(INTENT_KINDS).toContain(intent.kind);
    expect(intent).toMatchObject({ kind: "SendMessage", conversationId: "c1", draft: { text: "hi" } });
    expect(intent.ctx).toBe(ctx);
  });

  it("a reply is a draft with the id of the message it answers; a malformed id is refused, never sent without its quote", () => {
    const intent = intentOf(registry.resolve({ actionId: "send-message", params: { conversationId: "c1", text: "yes", replyTo: "msg-7" }, ctx, origin: "direct" }));
    expect(intent).toMatchObject({ kind: "SendMessage", draft: { text: "yes", replyTo: "msg-7" } });
    expect(registry.resolve({ actionId: "send-message", params: { conversationId: "c1", text: "yes", replyTo: "bad id!" }, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    expect(registry.resolve({ actionId: "send-message", params: { conversationId: "c1", text: "yes", replyTo: 5 }, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
  });

  it("react-message sets or removes one reaction and refuses a key Core would refuse", () => {
    const base = { conversationId: "c1", messageId: "msg-1", present: true };
    expect(intentOf(registry.resolve({ actionId: "react-message", params: { ...base, reaction: "\u{1F44D}" }, ctx, origin: "direct" }))).toMatchObject({ kind: "SetReaction", messageId: "msg-1", reaction: "\u{1F44D}", present: true });
    for (const reaction of ["", "  ", "x".repeat(65), "a\u0007b", 5]) {
      expect(registry.resolve({ actionId: "react-message", params: { ...base, reaction }, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    }
    expect(registry.resolve({ actionId: "react-message", params: { ...base, reaction: "x", present: "yes" }, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
  });

  it("joining and leaving a Room call are group steps from a person's own tap only (ADR-0300)", () => {
    const call = "ab".repeat(16);
    const run = (actionId: string, params: Record<string, unknown>, origin: "direct" | "suggestion" = "direct") => registry.resolve({ actionId, params, ctx, origin });
    expect(run("group-join-call", { conversationId: "g1" })).toEqual({ status: "group", intent: { kind: "join_call", conversationId: "g1", mediaFlags: 1 } });
    expect(run("group-join-call", { conversationId: "g1", callId: call, video: true })).toEqual({ status: "group", intent: { kind: "join_call", conversationId: "g1", callId: call, mediaFlags: 3 } });
    expect(run("group-leave-call", { conversationId: "g1", callId: call })).toEqual({ status: "group", intent: { kind: "leave_call", conversationId: "g1", callId: call } });
    expect(run("group-join-call", { conversationId: "g1" }, "suggestion")).toEqual({ status: "rejected", code: "suggestion_cannot_confirm" });
    for (const params of [{ conversationId: "g1", callId: "short" }, { conversationId: "g1", video: "yes" }, { conversationId: "g1", mediaFlags: 7 }]) {
      expect(run("group-join-call", params)).toEqual({ status: "rejected", code: "invalid_params" });
    }
    expect(run("group-leave-call", { conversationId: "g1" })).toEqual({ status: "rejected", code: "invalid_params" });
  });

  it("group reply, reaction, edit and delete are typed group steps from a person's own tap only, and refuse what Core would refuse", () => {
    const group = (actionId: string, params: Record<string, unknown>, origin: "direct" | "suggestion" = "direct") => registry.resolve({ actionId, params, ctx, origin });
    expect(group("group-send-mentions", { conversationId: "g1", text: "hi @Bo", mentions: [{ start: 3, end: 6, account: "acct-bo" }] })).toEqual({ status: "group", intent: { kind: "send_mentions", conversationId: "g1", text: "hi @Bo", mentions: [{ start: 3, end: 6, account: "acct-bo" }] } });
    const none = group("group-send-mentions", { conversationId: "g1", text: "hi @Bo", mentions: [] });
    expect(none.status).not.toBe("group");
    for (const mentions of [[{ start: 3, end: 99, account: "a" }], [{ start: 3, end: 3, account: "a" }], [{ start: 0, end: 2, account: "a" }, { start: 1, end: 3, account: "a" }], [{ start: 0, end: 1, account: "bad id" }], "x"]) {
      expect(group("group-send-mentions", { conversationId: "g1", text: "hi @Bo", mentions }).status).not.toBe("group");
    }
    expect(group("group-send-reply", { conversationId: "g1", text: "yes", replyTo: "m1" })).toEqual({ status: "group", intent: { kind: "send_reply", conversationId: "g1", text: "yes", replyTo: "m1" } });
    expect(group("group-react-message", { conversationId: "g1", messageId: "m1", reaction: "\u{1F44D}", present: true })).toMatchObject({ status: "group", intent: { kind: "set_reaction", key: "\u{1F44D}", present: true } });
    expect(group("group-edit-message", { conversationId: "g1", messageId: "m1", text: "fixed" })).toMatchObject({ status: "group", intent: { kind: "edit_message", text: "fixed" } });
    expect(group("group-delete-message", { conversationId: "g1", messageId: "m1" })).toMatchObject({ status: "group", intent: { kind: "delete_message", messageId: "m1" } });
    expect(group("group-create-topic", { conversationId: "g1", title: "Trip" })).toEqual({ status: "group", intent: { kind: "create_topic", conversationId: "g1", title: "Trip" } });
    expect(group("group-set-topic-status", { conversationId: "g1", topicId: "ab".repeat(16), status: 3 })).toMatchObject({ status: "group", intent: { kind: "set_topic_status", status: 3 } });
    for (const title of ["", "  ", "\u00e9".repeat(129), 5]) expect(group("group-create-topic", { conversationId: "g1", title }).status).not.toBe("group");
    for (const status of [0, 4, "1"]) expect(group("group-set-topic-status", { conversationId: "g1", topicId: "t", status }).status).not.toBe("group");
    const bad = { status: "rejected", code: "invalid_params" };
    expect(group("group-send-reply", { conversationId: "g1", text: "yes" })).toEqual(bad);
    expect(group("group-send-reply", { conversationId: "g1", text: "  ", replyTo: "m1" })).toEqual(bad);
    for (const reaction of ["", "x".repeat(65), "a\u0007b", 5]) expect(group("group-react-message", { conversationId: "g1", messageId: "m1", reaction, present: true })).toEqual(bad);
    expect(group("group-edit-message", { conversationId: "g1", messageId: "m1", text: "" })).toEqual(bad);
    expect(group("group-delete-message", { conversationId: "g1", messageId: "m1", silent: true })).toEqual(bad);
    for (const [id, p] of [["group-delete-message", { conversationId: "g1", messageId: "m1" }], ["group-react-message", { conversationId: "g1", messageId: "m1", reaction: "x", present: true }]] as const) {
      expect(group(id, p, "suggestion")).toEqual({ status: "rejected", code: "suggestion_cannot_confirm" });
    }
  });

  it("every intent-producing action emits a known CoreIntent kind", () => {
    const samples: Record<string, unknown> = {
      "send-message": { conversationId: "c1", text: "x" },
      "send-attachments": { conversationId: "c1", text: "", attachments: [{ blobId: "a".repeat(64) }] },
      "send-attachments-direct": { conversationId: "c1", text: "", attachments: [{ blobId: "a".repeat(64) }] }, "withdraw-direct-offer": { messageId: "m1" },
      "send-location": { conversationId: "c1", latE7: 515_000_000, lonE7: -1_000_000 }, "start-live-location": { conversationId: "c1", latE7: 1, lonE7: 2, durationS: 900 }, "update-live-location": { conversationId: "c1", messageId: "m1", latE7: 1, lonE7: 2 }, "stop-live-location": { conversationId: "c1", messageId: "m1", note: "Live location ended" }, "send-status": { conversationId: "c1", text: "At the beach", until: 1_800_000_000_000 }, "retry-message": { messageId: "m1" }, "edit-message": { conversationId: "c1", messageId: "m1", text: "fixed" }, "delete-message": { conversationId: "c1", messageId: "m1" }, "react-message": { conversationId: "c1", messageId: "m1", reaction: "\u{1F44D}", present: true }, "switch-profile": { profileId: "p2" },
      "accept-introduction": { requestId: "r1" }, "share-contact": { personId: "u1", scope: "full", conversationId: "c2" }, "set-contact-sharing": { enabled: true }, "connect-contact-card": { conversationId: "c1", messageId: "m1" }, "clear-adaptive-navigation": {},
      "open-omnibar-result": { resultId: "x1" }, "create-profile": { label: "Me" }, "confirm-recovery-key-stored": { keyOperationId: "op-9" },
      "create-invite": {}, "accept-invitation": { link: "om:invite/AAAAAAAAAAAAAAAAAAAAAA" },
      "publish-address": { name: "alice" }, "find-address": { address: "alice@example.org" }, "request-contact-by-address": { lookupOperationId: "op-1" }, "unpublish-address": { operationId: "op-1" },
      "offer-device-link": {}, "request-device-link": { link: "om:link/AAAAAAAAAAAAAAAAAAAAAA" }, "reject-device-link": { requestId: "lr-1" },
      "begin-recovery": { recoveryKey: "ABCD EFGH" }, "request-recovery": {}, "cancel-recovery": {}, "check-recovery-again": {}, "offer-recovery-approval": {}, "replace-recovery-key": {}, "retry-recovery-record": {},
      "join-recovery-approval": { link: "om:recover-approve/AAAAAAAAAAAAAAAAAAAAAA" },
    };
    for (const [actionId, params] of Object.entries(samples)) {
      expect(INTENT_KINDS).toContain(intentOf(registry.resolve({ actionId, params, ctx, origin: "direct" })).kind);
    }
  });

  it("address actions (ADR-0290) bound their params and refuse extra flags", () => {
    const r = (actionId: string, params: Record<string, unknown>) => registry.resolve({ actionId, params, ctx, origin: "direct" });
    expect(intentOf(r("publish-address", { name: " alice " }))).toMatchObject({ kind: "PublishAddress", name: "alice" });
    expect("domain" in intentOf(r("publish-address", { name: "alice" }))).toBe(false);
    expect(intentOf(r("publish-address", { name: "alice", domain: "example.org" }))).toMatchObject({ domain: "example.org" });
    expect(intentOf(r("unpublish-address", { operationId: "op-7" }))).toMatchObject({ kind: "RevokeInvite", inviteId: "op-7" });
    expect(intentOf(r("request-contact-by-address", { lookupOperationId: "op-2" }))).toMatchObject({ kind: "RequestContactByAddress", lookupOperationId: "op-2" });
    const bad = { status: "rejected", code: "invalid_params" };
    for (const p of [{}, { name: "" }, { name: "a".repeat(97) }, { name: "a\u0007" }, { name: "a", extra: true }, { name: 5 }]) expect(r("publish-address", p)).toEqual(bad);
    for (const p of [{}, { address: "  " }, { address: "a@b", silent: true }]) expect(r("find-address", p)).toEqual(bad);
    expect(r("request-contact-by-address", { lookupOperationId: "bad id" })).toEqual(bad);
    expect(r("unpublish-address", {})).toEqual(bad);
  });

  it("set-profile-photo (ADR-0357) sets with both fields, removes with neither, and refuses anything else", () => {
    const set = intentOf(registry.resolve({ actionId: "set-profile-photo", params: { mediaType: "image/webp", data: "52494646" }, ctx, origin: "direct" }));
    expect(set).toMatchObject({ kind: "SetProfilePhoto", mediaType: "image/webp", data: "52494646" });
    const clear = intentOf(registry.resolve({ actionId: "set-profile-photo", params: {}, ctx, origin: "direct" }));
    expect(clear).toMatchObject({ kind: "SetProfilePhoto" });
    expect("data" in clear).toBe(false);
    const bad = { status: "rejected", code: "invalid_params" };
    for (const p of [{ mediaType: "image/webp" }, { data: "52" }, { mediaType: "image/gif", data: "52" }, { mediaType: "image/webp", data: "xyz" }, { mediaType: "image/webp", data: "52", extra: 1 }]) {
      expect(registry.resolve({ actionId: "set-profile-photo", params: p, ctx, origin: "direct" })).toEqual(bad);
    }
  });

  it("set-contact-nickname (ADR-0196) is not destructive, sends a trimmed-empty value as no nickname, and rejects extra params", () => {
    const set = intentOf(registry.resolve({ actionId: "set-contact-nickname", params: { conversationId: "c1", nickname: "Al" }, ctx, origin: "direct" }));
    expect(set).toMatchObject({ kind: "SetContactNickname", conversationId: "c1", nickname: "Al" });
    const clear = intentOf(registry.resolve({ actionId: "set-contact-nickname", params: { conversationId: "c1", nickname: "  " }, ctx, origin: "suggestion" }));
    expect(clear).toMatchObject({ kind: "SetContactNickname", conversationId: "c1" });
    expect("nickname" in clear).toBe(false);
    expect(registry.resolve({ actionId: "set-contact-nickname", params: { conversationId: "c1", nickname: "x", extra: 1 }, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    expect(registry.resolve({ actionId: "set-contact-nickname", params: { conversationId: "c1", nickname: 5 }, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
  });

  it("onboarding actions validate params; accept-invitation rejects anything but a strict om: link", () => {
    for (const link of ["https://x.example/a", "om:invite/short", "om:other/AAAAAAAAAAAAAAAAAAAAAA", "", 5]) {
      expect(registry.resolve({ actionId: "accept-invitation", params: { link }, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    }
    // Every shareable form reaches Core in its canonical form.
    for (const link of ["om:invite/AAAAAAAAAAAAAAAAAAAAAA", " https://om.lonunjie.org/#invite/AAAAAAAAAAAAAAAAAAAAAA ", "Join me: https://om.lonunjie.org/#invite/AAAAAAAAAAAAAAAAAAAAAA"]) {
      expect(intentOf(registry.resolve({ actionId: "accept-invitation", params: { link }, ctx, origin: "direct" }))).toMatchObject({ kind: "AcceptInvitation", link: "om:invite/AAAAAAAAAAAAAAAAAAAAAA" });
    }
    expect(registry.resolve({ actionId: "create-profile", params: { label: " " }, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    expect(registry.resolve({ actionId: "confirm-recovery-key-stored", params: {}, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
  });

  it("direct offers: SendAttachmentsDirect is as strict as SendAttachments, and withdrawing needs exactly a message id", () => {
    const blobId = "ab".repeat(32);
    expect(intentOf(registry.resolve({ actionId: "send-attachments-direct", params: { conversationId: "c1", text: "big", attachments: [{ blobId }] }, ctx, origin: "direct" }))).toMatchObject({ kind: "SendAttachmentsDirect", draft: { text: "big" }, attachments: [{ blobId }] });
    expect(intentOf(registry.resolve({ actionId: "withdraw-direct-offer", params: { messageId: "m1" }, ctx, origin: "direct" }))).toMatchObject({ kind: "WithdrawDirectOffer", messageId: "m1" });
    for (const params of [{ conversationId: "c1", text: "", attachments: [] }, { conversationId: "c1", text: "", attachments: [{ blobId: "short" }] }, { conversationId: "c1", text: "" }]) {
      expect(registry.resolve({ actionId: "send-attachments-direct", params, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    }
    for (const params of [{}, { messageId: "m1", extra: 1 }, { messageId: 5 }]) expect(registry.resolve({ actionId: "withdraw-direct-offer", params, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
  });

  it("send-attachments and send-location are strict: anything off the shape synthesizes no intent", () => {
    const blobId = "ab".repeat(32);
    const ok = intentOf(registry.resolve({ actionId: "send-attachments", params: { conversationId: "c1", text: "see", attachments: [{ blobId }, { blobId: "cd".repeat(32), voiceNote: {} }] }, ctx, origin: "direct" }));
    expect(ok).toMatchObject({ kind: "SendAttachments", draft: { text: "see" }, attachments: [{ blobId }, { voiceNote: {} }] });
    const bad: unknown[] = [
      { conversationId: "c1", text: "", attachments: [] },
      { conversationId: "c1", text: "", attachments: Array.from({ length: 9 }, () => ({ blobId })) },
      { conversationId: "c1", text: "", attachments: [{ blobId: "short" }] },
      { conversationId: "c1", text: "", attachments: [{ blobId: blobId.toUpperCase() }] },
      { conversationId: "c1", text: "", attachments: [{ blobId, extra: 1 }].map((x) => ({ blobId: x.blobId, voiceNote: 7 })) },
      { conversationId: "c1", text: "", attachments: [{ blobId, voiceNote: {} }, { blobId, voiceNote: {} }] },
      { conversationId: "c1", text: "", attachments: [{ blobId }], extra: true },
      { conversationId: "c1", attachments: [{ blobId }] },
      { conversationId: "../x", text: "", attachments: [{ blobId }] },
    ];
    for (const params of bad) expect(registry.resolve({ actionId: "send-attachments", params, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    const loc = intentOf(registry.resolve({ actionId: "send-location", params: { conversationId: "c1", latE7: 10, lonE7: 20, accuracyM: 12, label: "Here" }, ctx, origin: "direct" }));
    expect(loc).toMatchObject({ kind: "SendLocation", latE7: 10, lonE7: 20, accuracyM: 12, label: "Here" });
    for (const params of [
      { conversationId: "c1", latE7: 900_000_001, lonE7: 0 }, { conversationId: "c1", latE7: 0, lonE7: 1_800_000_001 }, { conversationId: "c1", latE7: 1.5, lonE7: 0 },
      { conversationId: "c1", latE7: 0, lonE7: 0, accuracyM: 0 }, { conversationId: "c1", latE7: 0, lonE7: 0, label: "x".repeat(257) }, { conversationId: "c1", latE7: 0, lonE7: 0, live: true },
    ]) expect(registry.resolve({ actionId: "send-location", params, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
  });

  it("open-conversation is presentation plus a read-only query, no intent", () => {
    const r = registry.resolve({ actionId: "open-conversation", params: { conversationId: "c1" }, ctx, origin: "direct" });
    expect(r).toMatchObject({ status: "presentation", op: { op: "navigate" }, query: { kind: "GetConversationView" } });
  });

  it("UI-03: unknown ids, prototype keys and hostile params synthesize no intent", () => {
    for (const actionId of ["execute", "revoke-device", "__proto__", "constructor", "toString", ""]) {
      expect(registry.resolve({ actionId, params: {}, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "unknown_action" });
    }
    for (const params of [null, "x", [], { conversationId: "../x", text: "a" }, { conversationId: "c1", text: "   " }, { conversationId: "c1", text: 5 }]) {
      expect(registry.resolve({ actionId: "send-message", params, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    }
  });

  it("UI-03: unfrozen or malformed profile context is rejected", () => {
    const forged = { profileId: asProfileId("p1"), generation: asProfileGeneration("g1") };
    expect(registry.resolve({ actionId: "send-message", params: { conversationId: "c1", text: "a" }, ctx: forged, origin: "direct" }))
      .toEqual({ status: "rejected", code: "invalid_context" });
  });

  it("destructive actions need a registry-issued confirmation bound to action, params and context (UI-11)", () => {
    expect(DESTRUCTIVE_INTENT_KINDS).toEqual(["BlockPerson", "SuspendDevice", "ChangePrivacyPolicy", "ApproveDeviceLink", "RevokeDevice", "StartRecovery", "VetoRecovery", "ConfirmRecovery", "DeclinePeerRecovery", "ConfirmPeerRecovery", "ConfirmControllerChange", "ForgetRecoveryAttempt", "CloseIdentity"]);
    const actions: [string, unknown][] = [
      ["block-person", block], ["suspend-device", { deviceId: "d1" }], ["change-privacy-policy", { policy: "maximum" }],
      ["approve-device-link", { requestId: "lr-1" }], ["finalize-device-revocation", { deviceId: "d1" }],
      ["confirm-controller-change", { requestId: "request-1" }],
      ["forget-recovery-attempt", { recoveryOperationId: "attempt-1" }],
      ["close-identity", { accountId: "ab".repeat(32) }],
      ["start-recovery", { scope: "identity", custodian: "recovery_key" }], ["veto-recovery", { requestId: "rr-1" }],
      ["confirm-peer-recovery", { conversationId: "c1", requestId: "ab12" }], ["decline-peer-recovery", { conversationId: "c1", requestId: "ab12" }],
    ];
    for (const [actionId, params] of actions) {
      expect(registry.resolve({ actionId, params, ctx, origin: "direct" })).toEqual({ status: "needs_confirmation", actionId });
      const issue = registry.issueConfirmation({ actionId, params, ctx, origin: "direct", nonce: "n-1" });
      if (issue.status !== "issued") throw new Error("not issued");
      const intent = intentOf(registry.resolve({ actionId, params, ctx, origin: "direct", confirmation: issue.token }));
      expect(DESTRUCTIVE_INTENT_KINDS).toContain(intent.kind);
      // single use
      expect(registry.resolve({ actionId, params, ctx, origin: "direct", confirmation: issue.token })).toEqual({ status: "rejected", code: "invalid_confirmation" });
    }
  });

  it("ADR-0190: peer recovery actions are strict, destructive and direct-origin only", () => {
    for (const actionId of ["confirm-peer-recovery", "decline-peer-recovery"]) {
      for (const params of [{ conversationId: "c1" }, { requestId: "r1" }, { conversationId: "../x", requestId: "r1" }, { conversationId: "c1", requestId: "r1", silent: true }]) {
        expect(registry.resolve({ actionId, params, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
      }
      const params = { conversationId: "c1", requestId: "r1" };
      expect(registry.resolve({ actionId, params, ctx, origin: "suggestion" })).toEqual({ status: "needs_confirmation", actionId });
      expect(registry.issueConfirmation({ actionId, params, ctx, origin: "suggestion", nonce: "n-1" })).toEqual({ status: "rejected", code: "suggestion_cannot_confirm" });
      const prep = registry.prepareConfirmation({ actionId, params, ctx, origin: "direct" });
      expect(prep).toMatchObject({ status: "intent", intent: { kind: "IssueConfirmation", target: "r1" } });
    }
  });

  it("UI-03/11: forged, replayed-for-other-params and cross-context tokens are rejected", () => {
    const forged = Object.freeze({}) as ConfirmationToken;
    expect(registry.resolve({ actionId: "block-person", params: block, ctx, origin: "direct", confirmation: forged })).toEqual({ status: "rejected", code: "invalid_confirmation" });
    const issue = registry.issueConfirmation({ actionId: "block-person", params: block, ctx, origin: "direct", nonce: "n-1" });
    if (issue.status !== "issued") throw new Error("not issued");
    expect(registry.resolve({ actionId: "block-person", params: { ...block, personId: "person-2" }, ctx, origin: "direct", confirmation: issue.token })).toMatchObject({ status: "rejected" });
    const other = captureProfileContext(asProfileId("p2"), asProfileGeneration("g1"));
    expect(registry.resolve({ actionId: "block-person", params: block, ctx: other, origin: "direct", confirmation: issue.token })).toMatchObject({ status: "rejected" });
    expect(registry.resolve({ actionId: "send-message", params: { conversationId: "c1", text: "a" }, ctx, origin: "direct", confirmation: issue.token })).toMatchObject({ status: "rejected" });
  });

  it("UI-11: a suggestion origin can neither obtain nor use a confirmation", () => {
    expect(registry.issueConfirmation({ actionId: "block-person", params: block, ctx, origin: "suggestion", nonce: "n-1" })).toEqual({ status: "rejected", code: "suggestion_cannot_confirm" });
    const issue = registry.issueConfirmation({ actionId: "block-person", params: block, ctx, origin: "direct", nonce: "n-1" });
    if (issue.status !== "issued") throw new Error("not issued");
    expect(registry.resolve({ actionId: "block-person", params: block, ctx, origin: "suggestion", confirmation: issue.token })).toEqual({ status: "rejected", code: "suggestion_cannot_confirm" });
    expect(registry.resolve({ actionId: "block-person", params: block, ctx, origin: "suggestion" })).toEqual({ status: "needs_confirmation", actionId: "block-person" });
  });

  it("recovery actions: an enrollment link is never an approval link, the wait cannot be skipped, and only the controller's own confirmation signs", () => {
    for (const link of ["om:link/AAAAAAAAAAAAAAAAAAAAAA", "om:invite/AAAAAAAAAAAAAAAAAAAAAA", "om:recover-approve/short", "", 5]) {
      expect(registry.resolve({ actionId: "join-recovery-approval", params: { link }, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    }
    expect(registry.resolve({ actionId: "request-device-link", params: { link: "om:recover-approve/AAAAAAAAAAAAAAAAAAAAAA" }, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    for (const [actionId, params] of [["request-recovery", { skipWait: true }], ["begin-recovery", { recoveryKey: "k", pin: "x" }], ["begin-recovery", { recoveryKey: "  " }], ["check-recovery-again", { now: 1 }]] as const) {
      expect(registry.resolve({ actionId, params, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    }
    expect(registry.resolve({ actionId: "confirm-recovery", params: { requestId: "rr-1" }, ctx, origin: "suggestion" })).toEqual({ status: "needs_confirmation", actionId: "confirm-recovery" });
    expect(registry.issueConfirmation({ actionId: "confirm-recovery", params: { requestId: "rr-1" }, ctx, origin: "suggestion", nonce: "n-2" })).toEqual({ status: "rejected", code: "suggestion_cannot_confirm" });
  });

  it("NoSilentLink: link actions accept no extra flags, and approval cannot come from a suggestion", () => {
    for (const params of [{ requestId: "lr-1", notify: false }, { requestId: "lr-1", silent: true }, { requestId: "../x" }, {}]) {
      expect(registry.resolve({ actionId: "approve-device-link", params, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    }
    for (const link of ["om:invite/AAAAAAAAAAAAAAAAAAAAAA", "https://x.example/om:link/AAAAAAAAAAAAAAAAAAAAAA", "om:link/short", ""]) {
      expect(registry.resolve({ actionId: "request-device-link", params: { link }, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    }
    expect(registry.resolve({ actionId: "request-device-link", params: { link: "om:link/AAAAAAAAAAAAAAAAAAAAAA", autoApprove: true }, ctx, origin: "direct" }))
      .toEqual({ status: "rejected", code: "invalid_params" });
    expect(registry.issueConfirmation({ actionId: "approve-device-link", params: { requestId: "lr-1" }, ctx, origin: "suggestion", nonce: "n-1" }))
      .toEqual({ status: "rejected", code: "suggestion_cannot_confirm" });
  });

  it("suspend and permanent revoke are distinct actions; a suspend token cannot revoke", () => {
    const params = { deviceId: "d1" };
    const issue = registry.issueConfirmation({ actionId: "suspend-device", params, ctx, origin: "direct", nonce: "n-1" });
    if (issue.status !== "issued") throw new Error("not issued");
    expect(registry.resolve({ actionId: "finalize-device-revocation", params, ctx, origin: "direct", confirmation: issue.token })).toEqual({ status: "rejected", code: "invalid_confirmation" });
    expect(intentOf(registry.resolve({ actionId: "suspend-device", params, ctx, origin: "direct", confirmation: issue.token })).kind).toBe("SuspendDevice");
  });

  it("recovery scopes and custodians are closed sets; settings search only opens the dedicated screens", () => {
    for (const params of [{ scope: "everything", custodian: "recovery_key" }, { scope: "identity", custodian: "email" }, { scope: "identity" }]) {
      expect(registry.resolve({ actionId: "start-recovery", params, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    }
    expect(registry.resolve({ actionId: "view-recovery", params: {}, ctx, origin: "suggestion" }))
      .toMatchObject({ status: "presentation", op: { op: "open-settings", section: "recovery" }, query: { kind: "GetRecoveryStatus" } });
    expect(registry.resolve({ actionId: "start-recovery", params: { scope: "identity", custodian: "recovery_key" }, ctx, origin: "suggestion" }))
      .toEqual({ status: "needs_confirmation", actionId: "start-recovery" });
  });

  it("group actions yield typed group intents, only from a person's own tap, and are strict about shape", () => {
    const r = registry.resolve({ actionId: "group-create", params: { name: " Book club ", relationshipIds: ["c1", "c2"] }, ctx, origin: "direct" });
    expect(r).toMatchObject({ status: "group", intent: { kind: "create", relationshipIds: ["c1", "c2"] } });
    expect(registry.resolve({ actionId: "group-leave", params: { conversationId: "g1" }, ctx, origin: "direct" })).toMatchObject({ status: "group", intent: { kind: "leave", conversationId: "g1" } });
    expect(registry.resolve({ actionId: "group-remove-member", params: { conversationId: "g1", account: "ab" }, ctx, origin: "direct" })).toMatchObject({ status: "group", intent: { kind: "remove", account: "ab" } });
    expect(registry.resolve({ actionId: "group-leave", params: { conversationId: "g1" }, ctx, origin: "suggestion" })).toEqual({ status: "rejected", code: "suggestion_cannot_confirm" });
    for (const params of [{}, { name: "x", relationshipIds: [] }, { name: "x", relationshipIds: ["c1", "c1"] }, { name: "x".repeat(65), relationshipIds: ["c1"] }, { name: "x", relationshipIds: Array.from({ length: 512 }, (_, i) => `c${String(i)}`) }]) {
      expect(registry.resolve({ actionId: "group-create", params, ctx, origin: "direct" }).status).toBe("rejected");
    }
  });

  it("change-privacy-policy is the person's own tap only, takes a level code, and needs a Core-issued confirmation", () => {
    const own = { actionId: "change-privacy-policy", params: { policy: "hardened" }, ctx } as const;
    expect(registry.resolve({ ...own, origin: "direct" })).toEqual({ status: "needs_confirmation", actionId: "change-privacy-policy" });
    expect(registry.resolve({ ...own, origin: "suggestion" })).toEqual({ status: "needs_confirmation", actionId: "change-privacy-policy" });
    expect(registry.prepareConfirmation({ ...own, origin: "suggestion" })).toEqual({ status: "rejected", code: "suggestion_cannot_confirm" });
    expect(registry.prepareConfirmation({ ...own, origin: "direct" })).toMatchObject({ status: "intent", intent: { kind: "IssueConfirmation", intentKind: "ChangePrivacyPolicy", target: "hardened" } });
    for (const params of [{}, { policy: "paranoid" }, { policy: "hardened", confirmed: true }]) {
      expect(registry.resolve({ actionId: "change-privacy-policy", params, ctx, origin: "direct" }), JSON.stringify(params)).toEqual({ status: "rejected", code: "invalid_params" });
    }
  });

  it("platform actions map to capabilities, not intents", () => {
    expect(registry.resolve({ actionId: "copy-text", params: { sensitive: true }, ctx, origin: "direct" }))
      .toEqual({ status: "platform", request: { capability: "Clipboard", purpose: "write", sensitive: true } });
  });
});

describe("Core-issued confirmation, step 1 (UI-11, ADR-0181 section 8)", () => {
  const ids = ["op-ic"];
  const reg = () => { let n = 0; return createActionRegistry({ newOperationId: () => asOperationId(ids[n++] ?? `op-${String(n)}`) }); };

  it("asks Core for a nonce bound to the intent kind and the documented target", () => {
    const r = reg();
    const cases: [string, unknown, string, string][] = [
      ["block-person", block, "BlockPerson", "person-1"], ["suspend-device", { deviceId: "d1" }, "SuspendDevice", "d1"],
      ["finalize-device-revocation", { deviceId: "d1" }, "RevokeDevice", "d1"], ["approve-device-link", { requestId: "lr-1" }, "ApproveDeviceLink", "lr-1"],
      ["veto-recovery", { requestId: "rr-1" }, "VetoRecovery", "rr-1"], ["change-privacy-policy", { policy: "maximum" }, "ChangePrivacyPolicy", "maximum"],
      ["start-recovery", { scope: "history", custodian: "recovery_key" }, "StartRecovery", "history:recovery_key"],
    ];
    for (const [actionId, params, intentKind, target] of cases) {
      const prep = r.prepareConfirmation({ actionId, params, ctx, origin: "direct" });
      expect(prep).toMatchObject({ status: "intent", intent: { kind: "IssueConfirmation", intentKind, target } });
    }
  });

  it("a suggestion, an unknown action or a non-destructive action never reaches Core for a nonce", () => {
    const r = reg();
    expect(r.prepareConfirmation({ actionId: "block-person", params: block, ctx, origin: "suggestion" })).toEqual({ status: "rejected", code: "suggestion_cannot_confirm" });
    expect(r.prepareConfirmation({ actionId: "nope", params: {}, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "unknown_action" });
    expect(r.prepareConfirmation({ actionId: "send-message", params: { conversationId: "c1", text: "a" }, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    expect(r.prepareConfirmation({ actionId: "block-person", params: { personId: "../x" }, ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    // An empty nonce is not a confirmation.
    expect(r.issueConfirmation({ actionId: "block-person", params: block, ctx, origin: "direct", nonce: "" })).toEqual({ status: "rejected", code: "invalid_params" });
  });
});


describe("opening a view-once message", () => {
  it("takes a chat's message id and a group's file reference, and nothing else with a slash", () => {
    const open = (messageId: string) => createActionRegistry().resolve({ actionId: "view-once-open", params: { conversationId: "c1", messageId }, ctx, origin: "direct" });
    const ref = `room/${"ab".repeat(32)}/msg-1`;
    expect(intentOf(open("msg-1"))).toMatchObject({ kind: "ConsumeViewOnce", messageId: "msg-1" });
    expect(intentOf(open(ref))).toMatchObject({ kind: "ConsumeViewOnce", messageId: ref });
    expect(open("room/../x")).toEqual({ status: "rejected", code: "invalid_params" });
  });
});

describe("how many people a new group takes", () => {
  it("is Core's device cap less the creator's", () => {
    const core = readFileSync(new URL("../../../../crates/om-core/src/groups.rs", import.meta.url), "utf8");
    expect(MAX_NEW_GROUP_INVITEES).toBe(Number(/PRODUCT_LEAF_CAP_LARGE: u64 = (\d+);/.exec(core)?.[1]) - 1);
  });
});
