// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GroupId } from "@om/platform-api";
import type { ConversationServices } from "@om/ui";
import { CallHost } from "./CallHost";
import { RoomCallHost } from "./RoomCallHost";

vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
afterEach(cleanup);

const stream = {} as MediaStream;

describe("call video names", () => {
  it.each([["Maria", "Video from Maria"], ["", "Their video"]])("names the other side of a call (%s)", (name, label) => {
    const call = { callSessionId: "1", media: "video", state: "active", localMediaFlags: 3, peerMediaFlags: 3, outgoing: true, reason: null };
    const calls = { view: call, pending: false, failure: null, remote: stream, devices: [], canUseCallRoute: true, cameraAvailable: false } as unknown as Parameters<typeof CallHost>[0]["calls"];
    render(<CallHost calls={calls} name={name} identity={undefined} contact={undefined} />);
    expect(screen.getByLabelText(label).tagName).toBe("VIDEO");
  });

  it("names a group peer with no known name", () => {
    const call = { view: () => undefined, liveGroup: "g", pending: false, video: true, muted: false, cameraOn: true, error: null, peers: [{ device: "d", account: null, state: "active", stream }] } as unknown as Parameters<typeof RoomCallHost>[0]["call"];
    render(<RoomCallHost call={call} groupId={"g" as GroupId} services={{ client: {}, ctx: {} } as unknown as ConversationServices} />);
    expect(screen.getByLabelText("Their video").tagName).toBe("VIDEO");
  });
});
