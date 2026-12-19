// @vitest-environment jsdom
// SPDX-License-Identifier: MPL-2.0

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testCopy as copy } from "./__fixtures__/copy";
import { Portability, PortabilityReportView } from "./index";
import type {
  ExportAnswer,
  ExportIntent,
  ImportAnswer,
  ImportIntent,
  ImportSource,
  PortabilityReport,
  PortabilityService,
  PortabilityView,
  SecretCopyResult,
} from "./portability";

afterEach(cleanup);

const archiveReport: PortabilityReport = {
  source: "local_history",
  destination: "archive",
  details: { lossy: [{ code: "disappearing", count: 2 }] },
};
const importReport: PortabilityReport = {
  source: "archive",
  destination: "read_only",
  details: {
    preserved: [{ code: "history", count: 3 }],
    lossy: [{ code: "stale_control", count: 1 }],
    unverifiableAuthorship: [{ code: "unverified_authorship" }],
    missingMedia: [{ code: "missing_media", count: 1 }],
    timestampLimitations: [{ code: "unverified_timestamps" }],
    unsupportedFeatures: [{ code: "edits_unavailable" }],
  },
};
const source: ImportSource = {
  handle: "archive-handle",
  name: "history.zip",
  modes: { read_only: "available", same_account: "wrong_account" },
};
const contents = {
  media: "available",
  contacts: "available",
  aliases: "available",
  provenance: "available",
  local_preferences: "available",
} as const;
const view: PortabilityView = {
  formats: {
    archive: {
      history: [
        { id: "a", name: "Alex", kind: "chat" },
        { id: "a", name: "Art club", kind: "space" },
        { id: "c", name: "News", kind: "publication" },
      ],
      contents,
    },
    readable: {
      history: [{ id: "a", name: "Alex", kind: "chat" }],
      contents: {
        media: "unsupported",
        contacts: "unsupported",
        aliases: "unsupported",
        provenance: "unsupported",
        local_preferences: "unsupported",
      },
    },
  },
  import: "available",
};

function fake(overrides: Partial<PortabilityService> = {}) {
  const defaults: PortabilityService = {
    state: () => Promise.resolve(view),
    exportHistory: ({ format }) =>
      Promise.resolve({
        status: "saved",
        report: { ...archiveReport, destination: format },
      }),
    chooseImportSource: () => Promise.resolve({ status: "selected", source }),
    unlockImportSource: () => Promise.resolve({ status: "selected", source }),
    importHistory: () =>
      Promise.resolve({
        status: "imported",
        mode: "read_only",
        report: importReport,
      }),
  };
  const service = { ...defaults, ...overrides };
  return {
    state: vi.fn(service.state),
    exportHistory: vi.fn(service.exportHistory),
    chooseImportSource: vi.fn(service.chooseImportSource),
    unlockImportSource: vi.fn(
      service.unlockImportSource ??
        (() => Promise.resolve({ status: "cancelled" } as const)),
    ),
    importHistory: vi.fn(service.importHistory),
  };
}

async function axeViolations(el: Element) {
  const result = await axe.run(el, {
    rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
  });
  return result.violations.map(
    (violation) => `${violation.id}: ${violation.help}`,
  );
}

async function setup(
  service: PortabilityService = fake(),
  copySecret?: (text: string) => Promise<SecretCopyResult>,
) {
  const user = userEvent.setup();
  render(
    <Portability
      service={service}
      copy={copy}
      {...(copySecret === undefined ? {} : { copySecret })}
    />,
  );
  return {
    user,
    exportView: within(
      await screen.findByRole("region", { name: copy.export.title }),
    ),
    importView: within(
      await screen.findByRole("region", { name: copy.import.title }),
    ),
  };
}

async function reviewReadable(service = fake()) {
  const { user, exportView } = await setup(service);
  await user.click(
    exportView.getByRole("radio", { name: copy.format.readable }),
  );
  await user.click(exportView.getByRole("checkbox", { name: "Alex" }));
  await user.click(
    exportView.getByRole("button", { name: copy.export.review }),
  );
  return { user, exportView };
}

describe("portability", () => {
  it("appears only when the host supplies a service", () => {
    const { container } = render(<Portability copy={copy} />);
    expect(container.childElementCount).toBe(0);
  });

  it("reports loading and failure, then retries the options query on request", async () => {
    const service = fake();
    service.state.mockRejectedValueOnce(new Error("details"));
    const user = userEvent.setup();
    render(<Portability service={service} copy={copy} />);
    expect(screen.getByRole("status").textContent).toBe(copy.loading);
    expect((await screen.findByRole("alert")).textContent).toBe(
      copy.loadFailed,
    );
    await user.click(screen.getByRole("button", { name: copy.retry }));
    await screen.findByRole("region", { name: copy.export.title });
    expect(service.state).toHaveBeenCalledTimes(2);
  });

  it("disables unavailable actions and associates their reasons with the controls", async () => {
    const service = fake({
      state: () =>
        Promise.resolve({
          formats: { archive: "policy_denied", readable: "unsupported" },
          import: "device_unavailable",
        }),
    });
    const { user, exportView, importView } = await setup(service);
    const archive = exportView.getByRole<HTMLInputElement>("radio", {
      name: copy.format.archive,
      description: copy.reasons.policy_denied,
    });
    const picker = importView.getByRole<HTMLButtonElement>("button", {
      name: copy.import.chooseFile,
      description: copy.reasons.device_unavailable,
    });
    expect(archive.disabled).toBe(true);
    expect(picker.disabled).toBe(true);
    expect(
      importView.getByRole<HTMLButtonElement>("button", {
        name: copy.import.start,
        description: copy.reasons.device_unavailable,
      }).disabled,
    ).toBe(true);
    await user.click(picker);
    expect(service.chooseImportSource).not.toHaveBeenCalled();
    expect(
      await axeViolations(screen.getByRole("region", { name: copy.title })),
    ).toEqual([]);
  });

  it("reviews the selected scope before saving a plain archive and shows the returned report", async () => {
    const service = fake();
    const { user, exportView } = await setup(service);
    expect(
      exportView.getByRole<HTMLButtonElement>("button", {
        name: copy.export.review,
      }).disabled,
    ).toBe(true);
    await user.tab();
    expect(document.activeElement).toBe(
      exportView.getByRole("radio", { name: copy.format.archive }),
    );
    await user.keyboard(" ");
    await user.click(exportView.getByRole("checkbox", { name: "Art club" }));
    await user.click(exportView.getByRole("checkbox", { name: "News" }));
    fireEvent.change(exportView.getByLabelText(copy.export.from), {
      target: { value: "2026-01-01" },
    });
    fireEvent.change(exportView.getByLabelText(copy.export.to), {
      target: { value: "2026-02-01" },
    });
    for (const value of Object.values(copy.export.content)) {
      await user.click(exportView.getByRole("checkbox", { name: value }));
    }
    await user.click(
      exportView.getByRole("button", { name: copy.export.review }),
    );
    expect(service.exportHistory).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      exportView.getByRole("heading", { name: copy.export.review }),
    );
    expect(exportView.getByText(copy.export.protectedNotice)).toBeTruthy();
    expect(exportView.queryByText(copy.export.plaintext)).toBeNull();
    await user.click(
      exportView.getByRole("checkbox", { name: copy.export.protect }),
    );
    expect(exportView.getByText(copy.export.plaintext)).toBeTruthy();
    expect(exportView.getByText(copy.export.archiveRetention)).toBeTruthy();
    expect(exportView.getAllByRole("checkbox")).toHaveLength(1);
    expect(exportView.queryByLabelText(copy.export.passphrase)).toBeNull();
    expect(
      await axeViolations(
        screen.getByRole("region", { name: copy.export.title }),
      ),
    ).toEqual([]);
    await user.click(
      exportView.getByRole("button", { name: copy.export.save }),
    );
    await exportView.findByRole("heading", { name: copy.export.saved });
    const intent: ExportIntent = {
      format: "archive",
      passphrase: null,
      scope: {
        history: [
          { kind: "space", id: "a" },
          { kind: "publication", id: "c" },
        ],
        from: "2026-01-01",
        to: "2026-02-01",
        contents: [
          "media",
          "contacts",
          "aliases",
          "provenance",
          "local_preferences",
        ],
      },
    };
    expect(service.exportHistory.mock.calls).toEqual([[intent]]);
    expect(
      exportView.getByText("Disappearing items left out (2)"),
    ).toBeTruthy();
  });

  it("keeps the readable-copy choice per export and asks again after going back", async () => {
    const service = fake();
    service.exportHistory.mockResolvedValueOnce({ status: "cancelled" });
    const { user, exportView } = await reviewReadable(service);
    const optIn = () =>
      exportView.getByRole<HTMLInputElement>("checkbox", {
        name: copy.export.includeDisappearing,
        description: copy.export.disappearingWarning,
      });
    expect(optIn().checked).toBe(false);
    await user.click(optIn());
    await user.click(exportView.getByRole("button", { name: copy.back }));
    expect(document.activeElement).toBe(
      exportView.getByRole("heading", { name: copy.export.scope }),
    );
    expect(
      exportView.getByRole<HTMLInputElement>("checkbox", { name: "Alex" })
        .checked,
    ).toBe(true);
    expect(
      exportView.getByRole<HTMLInputElement>("checkbox", {
        name: copy.export.content.media,
        description: copy.reasons.unsupported,
      }).disabled,
    ).toBe(true);
    await user.click(
      exportView.getByRole("button", { name: copy.export.review }),
    );
    expect(optIn().checked).toBe(false);
    await user.click(
      exportView.getByRole("button", { name: copy.export.save }),
    );
    await exportView.findByText(copy.export.cancelled);
    await user.click(optIn());
    await user.click(
      exportView.getByRole("button", { name: copy.export.save }),
    );
    await exportView.findByRole("heading", { name: copy.export.saved });
    expect(service.exportHistory.mock.calls.map(([intent]) => intent)).toEqual([
      {
        format: "readable",
        scope: {
          history: [{ id: "a", kind: "chat" }],
          from: null,
          to: null,
          contents: [],
        },
        includeDisappearing: false,
      },
      {
        format: "readable",
        scope: {
          history: [{ id: "a", kind: "chat" }],
          from: null,
          to: null,
          contents: [],
        },
        includeDisappearing: true,
      },
    ]);
    await user.click(
      exportView.getByRole("button", { name: copy.export.again }),
    );
    expect(
      exportView.getByRole<HTMLInputElement>("radio", {
        name: copy.format.readable,
      }).checked,
    ).toBe(false);
  });

  it("announces a slow save, prevents duplicate submission and allows retry after a refusal", async () => {
    let complete: (answer: ExportAnswer) => void = () => {
      throw new Error("no export pending");
    };
    const service = fake({
      exportHistory: () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    });
    const { user, exportView } = await reviewReadable(service);
    const save = exportView.getByRole<HTMLButtonElement>("button", {
      name: copy.export.save,
    });
    await user.dblClick(save);
    expect(service.exportHistory).toHaveBeenCalledTimes(1);
    expect(save.disabled).toBe(true);
    expect(exportView.getByText(copy.export.saving)).toBeTruthy();
    expect(
      exportView.getByRole<HTMLButtonElement>("button", { name: copy.back })
        .disabled,
    ).toBe(true);
    complete({ status: "rejected", reason: "write_failed" });
    expect((await exportView.findByRole("alert")).textContent).toBe(
      copy.reasons.write_failed,
    );
    service.exportHistory.mockRejectedValueOnce(new Error("unreachable"));
    await user.click(save);
    expect((await exportView.findByRole("alert")).textContent).toBe(
      copy.export.failed,
    );
  });

  it("saves an updated copy of an opened archive and keeps a protected one protected", async () => {
    const repackImportSource = vi
      .fn<NonNullable<PortabilityService["repackImportSource"]>>()
      .mockResolvedValueOnce({ status: "saved" })
      .mockResolvedValueOnce({ status: "saved", recoveryKey: "AAAA-BBBB" });
    const service = { ...fake(), repackImportSource };
    service.chooseImportSource
      .mockResolvedValueOnce({ status: "selected", source })
      .mockResolvedValueOnce({
        status: "selected",
        source: { ...source, handle: "protected-handle", protected: true },
      });
    const { user, importView } = await setup(service);
    await user.click(
      importView.getByRole("button", { name: copy.import.chooseFile }),
    );
    const update = within(
      await importView.findByRole("form", { name: copy.repack.title }),
    );
    expect(update.getByText(copy.repack.plainHint)).toBeTruthy();
    expect(
      await axeViolations(
        screen.getByRole("region", { name: copy.import.title }),
      ),
    ).toEqual([]);
    await user.click(update.getByRole("button", { name: copy.repack.start }));
    expect(await update.findByText(copy.repack.saved)).toBeTruthy();
    expect(repackImportSource.mock.calls).toEqual([
      [{ handle: source.handle, passphrase: null }],
    ]);

    await user.click(
      importView.getByRole("button", { name: copy.import.changeFile }),
    );
    const again = within(
      await importView.findByRole("form", { name: copy.repack.title }),
    );
    expect(again.getByText(copy.repack.protectedHint)).toBeTruthy();
    const save = again.getByRole<HTMLButtonElement>("button", {
      name: copy.repack.start,
    });
    expect(save.disabled).toBe(true);
    await user.type(
      again.getByLabelText(copy.repack.passphrase),
      "a long new passphrase",
    );
    expect(save.disabled).toBe(true);
    await user.type(
      again.getByLabelText(copy.repack.confirmPassphrase),
      "a long new passphrase",
    );
    await user.click(
      again.getByRole("checkbox", { name: copy.repack.recoveryKeyOption }),
    );
    await user.click(save);
    expect(await again.findByText("AAAA-BBBB")).toBeTruthy();
    expect(repackImportSource.mock.calls[1]).toEqual([
      {
        handle: "protected-handle",
        passphrase: "a long new passphrase",
        recoveryKey: true,
      },
    ]);
  });

  it("imports read-only by default and renders all reported fidelity categories", async () => {
    const service = fake();
    const { user, importView } = await setup(service);
    await user.click(
      importView.getByRole("button", { name: copy.import.chooseFile }),
    );
    const readOnly = await importView.findByRole<HTMLInputElement>("radio", {
      name: copy.mode.read_only,
      description: copy.import.modeHint.read_only,
    });
    expect(readOnly.checked).toBe(true);
    expect(
      importView.getByRole<HTMLInputElement>("radio", {
        name: copy.mode.same_account,
        description: copy.reasons.wrong_account,
      }).disabled,
    ).toBe(true);
    expect(service.importHistory).not.toHaveBeenCalled();
    expect(
      await axeViolations(
        screen.getByRole("region", { name: copy.import.title }),
      ),
    ).toEqual([]);
    await user.click(
      importView.getByRole("button", { name: copy.import.start }),
    );
    const result = await importView.findByRole("heading", {
      name: copy.import.imported.read_only,
    });
    expect(document.activeElement).toBe(result);
    const intent: ImportIntent = { handle: source.handle, mode: "read_only" };
    expect(service.importHistory.mock.calls).toEqual([[intent]]);
    const report = within(
      importView.getByRole("region", { name: copy.report.title }),
    );
    for (const title of Object.values(copy.report.section))
      expect(report.getByText(title)).toBeTruthy();
    expect(report.getByText("History records kept (3)")).toBeTruthy();
    expect(
      await axeViolations(
        screen.getByRole("region", { name: copy.import.title }),
      ),
    ).toEqual([]);
  });

  it("takes the selected import mode from the user and takes the result mode from Core", async () => {
    const service = fake({
      chooseImportSource: () =>
        Promise.resolve({
          status: "selected",
          source: {
            ...source,
            modes: { read_only: "available", same_account: "available" },
          },
        }),
    });
    service.importHistory.mockResolvedValueOnce({
      status: "rejected",
      reason: "unauthorized_device",
    });
    const { user, importView } = await setup(service);
    await user.click(
      importView.getByRole("button", { name: copy.import.chooseFile }),
    );
    const restore = await importView.findByRole<HTMLInputElement>("radio", {
      name: copy.mode.same_account,
    });
    expect(restore.checked).toBe(false);
    await user.click(restore);
    await user.click(
      importView.getByRole("button", { name: copy.import.start }),
    );
    expect((await importView.findByRole("alert")).textContent).toBe(
      copy.reasons.unauthorized_device,
    );
    expect(restore.checked).toBe(true);
    expect(service.importHistory.mock.calls).toEqual([
      [{ handle: source.handle, mode: "same_account" }],
    ]);
    await user.click(
      importView.getByRole("button", { name: copy.import.start }),
    );
    await importView.findByRole("heading", {
      name: copy.import.imported.read_only,
    });
    expect(
      importView.queryByRole("heading", {
        name: copy.import.imported.same_account,
      }),
    ).toBeNull();
  });

  it("asks for a passphrase twice with guidance before saving a protected archive", async () => {
    const service = fake();
    const { user, exportView } = await setup(service);
    await user.click(
      exportView.getByRole("radio", { name: copy.format.archive }),
    );
    await user.click(exportView.getByRole("checkbox", { name: "Alex" }));
    await user.click(
      exportView.getByRole("button", { name: copy.export.review }),
    );
    const save = exportView.getByRole("button", {
      name: copy.export.saveProtected,
    });
    const first = exportView.getByLabelText<HTMLInputElement>(
      copy.export.passphrase,
    );
    const second = exportView.getByLabelText<HTMLInputElement>(
      copy.export.confirmPassphrase,
    );
    expect(first.type).toBe("password");
    expect(first.autocomplete).toBe("new-password");
    expect(
      exportView.getByText(copy.export.passphraseGuidance(12)),
    ).toBeTruthy();
    await user.type(first, "short");
    await user.click(save);
    expect(service.exportHistory).not.toHaveBeenCalled();
    expect(exportView.getByRole("alert").textContent).toBe(
      copy.export.passphraseTooShort(12),
    );
    await user.clear(first);
    await user.type(first, "four quiet harbour lamps");
    await user.type(second, "four quiet harbour lamp");
    expect(exportView.getByRole("alert").textContent).toBe(
      copy.export.passphraseMismatch,
    );
    await user.click(save);
    expect(service.exportHistory).not.toHaveBeenCalled();
    await user.type(second, "s");
    expect(exportView.queryByRole("alert")).toBeNull();
    expect(
      await axeViolations(
        screen.getByRole("region", { name: copy.export.title }),
      ),
    ).toEqual([]);
    await user.click(save);
    await exportView.findByRole("heading", { name: copy.export.saved });
    expect(service.exportHistory.mock.calls[0]?.[0]).toMatchObject({
      format: "archive",
      passphrase: "four quiet harbour lamps",
    });
    expect(exportView.getByText(copy.export.protectedSaved)).toBeTruthy();
    await user.click(
      exportView.getByRole("button", { name: copy.export.again }),
    );
    expect(exportView.queryByLabelText(copy.export.passphrase)).toBeNull();
  });

  it("asks for the passphrase of a protected archive before offering import modes", async () => {
    const locked: ImportSource = {
      ...source,
      locked: true,
      modes: { read_only: "unsupported", same_account: "unsupported" },
    };
    const service = fake({
      chooseImportSource: () =>
        Promise.resolve({ status: "selected", source: locked }),
    });
    service.unlockImportSource.mockResolvedValueOnce({
      status: "rejected",
      reason: "wrong_passphrase",
    });
    const { user, importView } = await setup(service);
    await user.click(
      importView.getByRole("button", { name: copy.import.chooseFile }),
    );
    const field = await importView.findByLabelText<HTMLInputElement>(
      copy.import.passphrase,
    );
    expect(field.autocomplete).toBe("current-password");
    expect(importView.queryByRole("radio")).toBeNull();
    expect(
      importView.getByRole<HTMLButtonElement>("button", {
        name: copy.import.start,
      }).disabled,
    ).toBe(true);
    const open = importView.getByRole<HTMLButtonElement>("button", {
      name: copy.import.unlock,
    });
    expect(open.disabled).toBe(true);
    await user.type(field, "wrong words here");
    await user.click(open);
    expect((await importView.findByRole("alert")).textContent).toBe(
      copy.reasons.wrong_passphrase,
    );
    await user.clear(field);
    await user.type(field, "four quiet harbour lamps{Enter}");
    await importView.findByRole("radio", { name: copy.mode.read_only });
    expect(service.unlockImportSource.mock.calls).toEqual([
      [{ handle: source.handle, passphrase: "wrong words here" }],
      [{ handle: source.handle, passphrase: "four quiet harbour lamps" }],
    ]);
    expect(importView.queryByLabelText(copy.import.passphrase)).toBeNull();
    expect(
      await axeViolations(
        screen.getByRole("region", { name: copy.import.title }),
      ),
    ).toEqual([]);
    await user.click(
      importView.getByRole("button", { name: copy.import.start }),
    );
    await importView.findByRole("heading", {
      name: copy.import.imported.read_only,
    });
  });

  it("offers a recovery key as an extra, off by default, and shows it once after saving", async () => {
    const key =
      "ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567 ABCD EFGH IJKL MNOP QRSA";
    const service = fake({
      exportHistory: (intent) =>
        Promise.resolve({
          status: "saved",
          report: {
            source: "local_history",
            destination: intent.format,
            details: {},
          },
          ...(intent.format === "archive" && intent.recoveryKey === true
            ? { recoveryKey: key }
            : {}),
        }),
    });
    const { user, exportView } = await setup(service);
    await user.click(
      exportView.getByRole("radio", { name: copy.format.archive }),
    );
    await user.click(exportView.getByRole("checkbox", { name: "Alex" }));
    await user.click(
      exportView.getByRole("button", { name: copy.export.review }),
    );
    const option = exportView.getByRole<HTMLInputElement>("checkbox", {
      name: copy.export.recoveryKeyOption,
    });
    expect(option.checked).toBe(false);
    expect(
      exportView.getByText(copy.export.recoveryKeyOptionHint),
    ).toBeTruthy();
    await user.click(option);
    await user.type(
      exportView.getByLabelText(copy.export.passphrase),
      "four quiet harbour lamps",
    );
    await user.type(
      exportView.getByLabelText(copy.export.confirmPassphrase),
      "four quiet harbour lamps",
    );
    await user.click(
      exportView.getByRole("button", { name: copy.export.saveProtected }),
    );
    await exportView.findByRole("heading", { name: copy.export.saved });
    expect(service.exportHistory.mock.calls[0]?.[0]).toMatchObject({
      format: "archive",
      passphrase: "four quiet harbour lamps",
      recoveryKey: true,
    });
    const shown = exportView.getByRole("group", {
      name: copy.export.recoveryKeyTitle,
    });
    expect(shown.textContent).toContain(key);
    expect(shown.textContent).toContain(copy.export.recoveryKeyKeep);
    // With no clipboard the key is shown with no Copy button.
    expect(
      exportView.queryByRole("button", { name: copy.export.recoveryKeyCopy }),
    ).toBeNull();
    expect(
      await axeViolations(
        screen.getByRole("region", { name: copy.export.title }),
      ),
    ).toEqual([]);
    await user.click(
      exportView.getByRole("button", { name: copy.export.again }),
    );
    expect(exportView.queryByText(key)).toBeNull();
    // Turning protection off removes the option: an unprotected archive never asks for a recovery key.
    await user.click(
      exportView.getByRole("radio", { name: copy.format.archive }),
    );
    await user.click(exportView.getByRole("checkbox", { name: "Alex" }));
    await user.click(
      exportView.getByRole("button", { name: copy.export.review }),
    );
    expect(
      exportView.getByRole<HTMLInputElement>("checkbox", {
        name: copy.export.recoveryKeyOption,
      }).checked,
    ).toBe(false);
    await user.click(
      exportView.getByRole("checkbox", { name: copy.export.protect }),
    );
    expect(
      exportView.queryByRole("checkbox", {
        name: copy.export.recoveryKeyOption,
      }),
    ).toBeNull();
    await user.click(
      exportView.getByRole("button", { name: copy.export.save }),
    );
    await exportView.findByRole("heading", { name: copy.export.saved });
    expect(service.exportHistory.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({ passphrase: null }),
    );
    expect(service.exportHistory.mock.calls[1]?.[0]).not.toHaveProperty(
      "recoveryKey",
    );
  });

  it("copies the recovery key on request and says how the copy was kept", async () => {
    const key =
      "ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567 ABCD EFGH IJKL MNOP QRSA";
    const service = fake({
      exportHistory: (intent) =>
        Promise.resolve({
          status: "saved",
          report: {
            source: "local_history",
            destination: intent.format,
            details: {},
          },
          recoveryKey: key,
        }),
    });
    const results: SecretCopyResult[] = ["copied_open", "failed", "copied"];
    const copySecret = vi.fn<(text: string) => Promise<SecretCopyResult>>(() =>
      Promise.resolve(results.shift() ?? "failed"),
    );
    const { user, exportView } = await setup(service, copySecret);
    await user.click(
      exportView.getByRole("radio", { name: copy.format.archive }),
    );
    await user.click(exportView.getByRole("checkbox", { name: "Alex" }));
    await user.click(
      exportView.getByRole("button", { name: copy.export.review }),
    );
    await user.click(
      exportView.getByRole("checkbox", { name: copy.export.recoveryKeyOption }),
    );
    await user.type(
      exportView.getByLabelText(copy.export.passphrase),
      "four quiet harbour lamps",
    );
    await user.type(
      exportView.getByLabelText(copy.export.confirmPassphrase),
      "four quiet harbour lamps",
    );
    await user.click(
      exportView.getByRole("button", { name: copy.export.saveProtected }),
    );
    const shown = await exportView.findByRole("group", {
      name: copy.export.recoveryKeyTitle,
    });
    // Nothing is copied until the person asks.
    expect(copySecret).not.toHaveBeenCalled();
    const button = within(shown).getByRole("button", {
      name: copy.export.recoveryKeyCopy,
    });
    await user.click(button);
    expect(copySecret).toHaveBeenLastCalledWith(key);
    expect((await within(shown).findByRole("status")).textContent).toBe(
      copy.export.recoveryKeyCopiedOpen,
    );
    expect(
      await axeViolations(
        screen.getByRole("region", { name: copy.export.title }),
      ),
    ).toEqual([]);
    await user.click(button);
    expect((await within(shown).findByRole("alert")).textContent).toBe(
      copy.export.recoveryKeyCopyFailed,
    );
    await user.click(button);
    expect((await within(shown).findByRole("status")).textContent).toBe(
      copy.export.recoveryKeyCopied,
    );
    expect(copySecret).toHaveBeenCalledTimes(3);
    await user.click(
      exportView.getByRole("button", { name: copy.export.again }),
    );
    expect(exportView.queryByText(copy.export.recoveryKeyCopied)).toBeNull();
  });

  it("opens a protected archive with its recovery key when the person switches to it", async () => {
    const locked: ImportSource = {
      ...source,
      locked: true,
      unlockWith: ["passphrase", "recovery_key"],
      modes: { read_only: "unsupported", same_account: "unsupported" },
    };
    const service = fake({
      chooseImportSource: () =>
        Promise.resolve({ status: "selected", source: locked }),
    });
    service.unlockImportSource.mockResolvedValueOnce({
      status: "rejected",
      reason: "wrong_recovery_key",
    });
    const { user, importView } = await setup(service);
    await user.click(
      importView.getByRole("button", { name: copy.import.chooseFile }),
    );
    await importView.findByLabelText(copy.import.passphrase);
    await user.click(
      importView.getByRole("button", { name: copy.import.useRecoveryKey }),
    );
    expect(importView.queryByLabelText(copy.import.passphrase)).toBeNull();
    expect(importView.getByText(copy.import.lockedRecoveryKey)).toBeTruthy();
    const field = importView.getByLabelText<HTMLInputElement>(
      copy.import.recoveryKey,
    );
    expect(field.type).toBe("text");
    expect(field.autocomplete).toBe("off");
    expect(importView.getByText(copy.import.recoveryKeyHint(52))).toBeTruthy();
    await user.type(field, "abcd efgh");
    await user.click(
      importView.getByRole("button", { name: copy.import.unlock }),
    );
    expect((await importView.findByRole("alert")).textContent).toBe(
      copy.reasons.wrong_recovery_key,
    );
    expect(
      await axeViolations(
        screen.getByRole("region", { name: copy.import.title }),
      ),
    ).toEqual([]);
    await user.clear(field);
    await user.type(field, "abcd-efgh-right{Enter}");
    await importView.findByRole("radio", { name: copy.mode.read_only });
    expect(service.unlockImportSource.mock.calls).toEqual([
      [{ handle: source.handle, recoveryKey: "abcd efgh" }],
      [{ handle: source.handle, recoveryKey: "abcd-efgh-right" }],
    ]);
    expect(importView.queryByLabelText(copy.import.recoveryKey)).toBeNull();
  });

  it("asks only for the recovery key when that is the only way in, with no switch", async () => {
    const service = fake({
      chooseImportSource: () =>
        Promise.resolve({
          status: "selected",
          source: { ...source, locked: true, unlockWith: ["recovery_key"] },
        }),
    });
    const { user, importView } = await setup(service);
    await user.click(
      importView.getByRole("button", { name: copy.import.chooseFile }),
    );
    await importView.findByLabelText(copy.import.recoveryKey);
    expect(importView.queryByLabelText(copy.import.passphrase)).toBeNull();
    expect(
      importView.queryByRole("button", { name: copy.import.usePassphrase }),
    ).toBeNull();
  });

  it("says a protected archive can't be opened when the host can't unlock it", async () => {
    const full = fake({
      chooseImportSource: () =>
        Promise.resolve({
          status: "selected",
          source: { ...source, locked: true },
        }),
    });
    const service: PortabilityService = {
      state: full.state,
      exportHistory: full.exportHistory,
      chooseImportSource: full.chooseImportSource,
      importHistory: full.importHistory,
    };
    const { user, importView } = await setup(service);
    await user.click(
      importView.getByRole("button", { name: copy.import.chooseFile }),
    );
    await importView.findByText(copy.reasons.key_required);
    expect(importView.queryByLabelText(copy.import.passphrase)).toBeNull();
    expect(
      importView.getByRole<HTMLButtonElement>("button", {
        name: copy.import.start,
      }).disabled,
    ).toBe(true);
  });

  it("shows a refused file and keeps import disabled until a file is selected", async () => {
    const service = fake();
    service.chooseImportSource.mockResolvedValueOnce({
      status: "rejected",
      reason: "key_required",
    });
    service.chooseImportSource.mockResolvedValueOnce({ status: "cancelled" });
    const { user, importView } = await setup(service);
    const choose = importView.getByRole("button", {
      name: copy.import.chooseFile,
    });
    await user.click(choose);
    expect((await importView.findByRole("alert")).textContent).toBe(
      copy.reasons.key_required,
    );
    expect(
      importView.getByRole<HTMLButtonElement>("button", {
        name: copy.import.start,
      }).disabled,
    ).toBe(true);
    await user.click(choose);
    await importView.findByText(copy.import.fileCancelled);
    expect(importView.queryByRole("alert")).toBeNull();
    await user.click(choose);
    expect(
      (
        await importView.findByRole<HTMLButtonElement>("button", {
          name: copy.import.start,
        })
      ).disabled,
    ).toBe(false);
  });

  it("announces a slow import and preserves the selected archive when import is refused", async () => {
    let complete: (answer: ImportAnswer) => void = () => {
      throw new Error("no import pending");
    };
    const service = fake({
      importHistory: () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    });
    const { user, importView } = await setup(service);
    await user.click(
      importView.getByRole("button", { name: copy.import.chooseFile }),
    );
    const start = await importView.findByRole<HTMLButtonElement>("button", {
      name: copy.import.start,
    });
    await user.dblClick(start);
    expect(service.importHistory).toHaveBeenCalledTimes(1);
    expect(start.disabled).toBe(true);
    expect(importView.getByText(copy.import.importing)).toBeTruthy();
    expect(
      importView.getByRole<HTMLButtonElement>("button", {
        name: copy.import.changeFile,
      }).disabled,
    ).toBe(true);
    complete({ status: "rejected", reason: "integrity_failure" });
    expect((await importView.findByRole("alert")).textContent).toBe(
      copy.reasons.integrity_failure,
    );
    expect(importView.getByText(source.name)).toBeTruthy();
    expect(start.disabled).toBe(false);
  });

  it("drops the visible file and mode when the host changes profiles", async () => {
    const { rerender } = render(<Portability service={fake()} copy={copy} />);
    await userEvent.click(
      await screen.findByRole("button", { name: copy.import.chooseFile }),
    );
    await screen.findByText(source.name);
    rerender(<Portability service={fake()} copy={copy} />);
    await screen.findByRole("button", { name: copy.import.chooseFile });
    expect(screen.queryByText(source.name)).toBeNull();
  });

  it("renders an empty report without inferring that everything transferred", () => {
    render(
      <PortabilityReportView
        report={{ ...archiveReport, details: {} }}
        copy={copy}
      />,
    );
    expect(screen.getByText(copy.report.empty)).toBeTruthy();
  });
});
