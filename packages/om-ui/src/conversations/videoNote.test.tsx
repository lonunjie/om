// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { MessageId } from "@om/platform-api";
import { testCopy } from "./__fixtures__/copy";
import { MessageAttachments } from "./Attachments";
import type { ConversationServices } from "./index";

afterEach(cleanup);

describe("video messages (ADR-0402)", () => {
  it("is named as one and fetches and plays nothing until pressed", () => {
    const services = { client: { attachments: {} } } as unknown as ConversationServices;
    const { container } = render(<MessageAttachments services={services} copy={testCopy.attachments} item={{
      messageId: "m1" as MessageId,
      attachments: [{ index: 0, blobId: "b", mediaType: "video/webm", size: 10, durationMs: 3000, state: "remote" }],
      presentation: { videoNote: { attachmentIndex: 0 } },
    }} />);
    expect(screen.getByText(testCopy.attachments.videoNote.note)).toBeTruthy();
    expect(container.querySelector("video")).toBeNull();
  });
});
