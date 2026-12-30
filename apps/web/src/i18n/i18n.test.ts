import { afterEach, describe, expect, it } from "vitest";
import { deviceLanguage, setCatalogue, t } from "./i18n";

afterEach(() => { setCatalogue("en", {}); });

describe("language (ADR-0462)", () => {
  it("follows the first of the device's languages OM has", () => {
    expect(deviceLanguage(["fr-FR", "es-419", "en"])).toBe("es");
    expect(deviceLanguage(["zh-CN"])).toBe("zh-Hans");
    expect(deviceLanguage(["zh-TW"])).toBe("en");
    expect(deviceLanguage([])).toBe("en");
  });
  it("shows the translation, fills its placeholders, and falls back to the English", () => {
    setCatalogue("es", { hello: "Hola {name}", empty: "" });
    expect(t("hello", "Hello {name}", { name: "Ana" })).toBe("Hola Ana");
    expect(t("empty", "Bye")).toBe("Bye");
    expect(t("unknown", "Hello {name}", { name: "Ana" })).toBe("Hello Ana");
  });
});
