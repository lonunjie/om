import { describe, expect, it } from "vitest";
import { centreSquare, preparePhoto, PHOTO_MAX_INPUT_BYTES } from "./photo";

describe("the profile photo made ready on the device (ADR-0357)", () => {
  it("cuts the square from the middle of the picture", () => {
    expect(centreSquare(400, 300)).toEqual({ sx: 50, sy: 0, side: 300 });
    expect(centreSquare(300, 401)).toEqual({ sx: 0, sy: 50, side: 300 });
    expect(centreSquare(256, 256)).toEqual({ sx: 0, sy: 0, side: 256 });
  });

  it("refuses a file that is not a picture, or is far too large, before decoding it", async () => {
    expect(await preparePhoto(new Blob(["hello"], { type: "text/plain" }))).toBe("not_a_picture");
    const huge = { size: PHOTO_MAX_INPUT_BYTES + 1, type: "image/jpeg" } as Blob;
    expect(await preparePhoto(huge)).toBe("too_large");
  });
});
