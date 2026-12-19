// SPDX-License-Identifier: MPL-2.0

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "../shell/primitives/Button";
import { Text } from "../shell/primitives/Text";
import { SecurityNoticeBanner } from "../shell/theme/SecurityNoticeBanner";
import {
  PASSPHRASE_MAX_CODE_POINTS,
  PASSPHRASE_MIN_CODE_POINTS,
  checkNewPassphrase,
} from "../onboarding/passphrase";
import { PortabilityReportView } from "./PortabilityReportView";
import type { PortabilityCopy } from "./copy";
import {
  exportContent,
  type ExportContent,
  type ExportFormat,
  type ExportIntent,
  type HistoryChoice,
  type ImportMode,
  type ImportSource,
  type PortabilityService,
  type PortabilityView,
  type RepackAnswer,
  type RepackIntent,
  type SecretCopyResult,
  type UnlockIntent,
  type UnlockMethod,
} from "./portability";
import { RECOVERY_KEY_CHARACTERS } from "./recoveryKey";
import "./portability.css";

const formats = ["archive", "readable"] as const;
const modes = ["read_only", "same_account"] as const;
const historyKinds = ["chat", "space", "publication"] as const;

type RequestState<T> =
  | { readonly phase: "idle" | "pending" | "failed" }
  | { readonly phase: "answered"; readonly answer: T };

function useRequest<T>() {
  const [state, setState] = useState<RequestState<T>>({ phase: "idle" });
  const inFlight = useRef(false);
  async function run(request: () => Promise<T>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setState({ phase: "pending" });
    try {
      setState({ phase: "answered", answer: await request() });
    } catch {
      setState({ phase: "failed" });
    } finally {
      inFlight.current = false;
    }
  }
  return {
    answer: state.phase === "answered" ? state.answer : null,
    busy: state.phase === "pending",
    failed: state.phase === "failed",
    reset: () => {
      setState({ phase: "idle" });
    },
    run,
  };
}

function Choice({
  type,
  name,
  checked,
  disabled,
  label,
  description,
  onChange,
}: {
  readonly type: "radio" | "checkbox";
  readonly name?: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly label: ReactNode;
  readonly description?: string | undefined;
  readonly onChange: (checked: boolean) => void;
}) {
  const descriptionId = useId();
  return (
    <div>
      <label className="om-portability__choice">
        <input
          type={type}
          name={name}
          checked={checked}
          disabled={disabled}
          aria-describedby={
            description === undefined ? undefined : descriptionId
          }
          onChange={(event) => {
            onChange(event.target.checked);
          }}
        />
        {label}
      </label>
      {description === undefined ? null : (
        <Text id={descriptionId} size="sm" tone="secondary">
          {description}
        </Text>
      )}
    </div>
  );
}

function Status({
  id,
  status,
  error,
}: {
  readonly id?: string;
  readonly status: string | null;
  readonly error: string | null;
}) {
  return (
    <>
      <Text id={id} role="status">
        {status}
      </Text>
      {error === null ? null : <Text role="alert">{error}</Text>}
    </>
  );
}

function PassphraseField({
  label,
  value,
  autoComplete,
  disabled,
  describedBy,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly autoComplete: "new-password" | "current-password";
  readonly disabled?: boolean;
  readonly describedBy?: string | undefined;
  readonly onChange: (value: string) => void;
}) {
  return (
    <label className="om-portability__date">
      {label}
      <input
        type="password"
        value={value}
        autoComplete={autoComplete}
        spellCheck={false}
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </label>
  );
}

type ServiceProps = {
  readonly service: PortabilityService;
  readonly copy: PortabilityCopy;
};

/** Copies a secret through the platform clipboard; the host marks it sensitive where the platform can (ADR-0333 amendment). */
type CopySecret = (text: string) => Promise<SecretCopyResult>;

function ExportWizard({
  service,
  copy,
  view,
  copySecret,
}: ServiceProps & {
  readonly view: PortabilityView;
  readonly copySecret: CopySecret | undefined;
}) {
  const t = copy.export;
  const [format, setFormat] = useState<ExportFormat | null>(null);
  const [all, setAll] = useState(false);
  const [selected, setSelected] = useState<readonly HistoryChoice[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [contents, setContents] = useState<readonly ExportContent[]>([]);
  const [review, setReview] = useState(false);
  const [includeDisappearing, setIncludeDisappearing] = useState(false);
  const [protect, setProtect] = useState(true);
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [recoveryKey, setRecoveryKey] = useState(false);
  const [keyCopy, setKeyCopy] = useState<SecretCopyResult | "idle">("idle");
  const [attempted, setAttempted] = useState(false);
  const savedProtected = useRef(false);
  const request =
    useRequest<Awaited<ReturnType<PortabilityService["exportHistory"]>>>();
  const titleId = useId();
  const formatName = useId();
  const historyName = useId();
  const scopeHintId = useId();
  const dateHintId = useId();
  const plaintextId = useId();
  const retentionId = useId();
  const disappearingId = useId();
  const guidanceId = useId();
  const problemId = useId();
  const statusId = useId();
  const recoveryKeyTitleId = useId();
  const recoveryKeyKeepId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const saved = request.answer?.status === "saved" ? request.answer : null;
  const step = saved ? "saved" : review ? "review" : "scope";
  const previousStep = useRef(step);
  useEffect(() => {
    if (previousStep.current !== step) heading.current?.focus();
    previousStep.current = step;
  }, [step]);

  const choices = format === null ? null : view.formats[format];
  const enabledChoices = typeof choices === "object" ? choices : null;
  const allHistory = all && Boolean(enabledChoices?.history.length);
  const availableContents = contents.filter(
    (item) => enabledChoices?.contents[item] === "available",
  );
  const chosenHistory =
    enabledChoices?.history.filter((target) =>
      selected.some(({ id, kind }) => target.id === id && target.kind === kind),
    ) ?? [];
  const anyFormatAvailable = formats.some(
    (option) => typeof view.formats[option] !== "string",
  );
  const reason =
    enabledChoices === null
      ? anyFormatAvailable
        ? t.chooseFormat
        : t.noFormats
      : allHistory || chosenHistory.length || availableContents.length
        ? null
        : t.chooseScope;

  const protecting = format === "archive" && protect;
  const problem = protecting ? checkNewPassphrase(passphrase, confirm) : null;
  const problemText =
    problem === "too_short"
      ? t.passphraseTooShort(PASSPHRASE_MIN_CODE_POINTS)
      : problem === "too_long"
        ? t.passphraseTooLong(PASSPHRASE_MAX_CODE_POINTS)
        : problem === "mismatch"
          ? t.passphraseMismatch
          : null;
  const showProblem =
    problemText !== null &&
    (attempted || (problem === "mismatch" && confirm.length > 0));

  function clearPassphrase() {
    setPassphrase("");
    setConfirm("");
    setAttempted(false);
  }

  function save() {
    if (format === null || reason !== null || request.busy || saved !== null)
      return;
    if (problem !== null) {
      setAttempted(true);
      return;
    }
    const scope = {
      history: allHistory
        ? ("all" as const)
        : chosenHistory.map(({ id, kind }) => ({ id, kind })),
      from: from || null,
      to: to || null,
      contents: availableContents,
    };
    const intent: ExportIntent =
      format === "archive"
        ? protect
          ? { format, scope, passphrase, recoveryKey }
          : { format, scope, passphrase: null }
        : { format, scope, includeDisappearing };
    savedProtected.current = protecting;
    void request.run(async () => {
      const answer = await service.exportHistory(intent);
      // The passphrase leaves the screen once the archive is written; a refusal keeps it for another try.
      if (answer.status === "saved") clearPassphrase();
      return answer;
    });
  }

  async function copyRecoveryKey(key: string) {
    if (copySecret === undefined) return;
    setKeyCopy("idle");
    let result: SecretCopyResult;
    try {
      result = await copySecret(key);
    } catch {
      result = "failed";
    }
    setKeyCopy(result);
  }

  function back() {
    request.reset();
    setKeyCopy("idle");
    setReview(false);
    setIncludeDisappearing(false);
    clearPassphrase();
  }

  function startAnother() {
    back();
    setFormat(null);
    setAll(false);
    setSelected([]);
    setFrom("");
    setTo("");
    setContents([]);
    setProtect(true);
    setRecoveryKey(false);
  }

  function toggleHistory(target: HistoryChoice, checked: boolean) {
    setSelected((current) =>
      checked
        ? [...current, target]
        : current.filter(
            ({ id, kind }) => target.id !== id || target.kind !== kind,
          ),
    );
  }

  const status = request.busy
    ? t.saving
    : request.answer?.status === "cancelled"
      ? t.cancelled
      : null;
  const error = request.failed
    ? t.failed
    : request.answer?.status === "rejected"
      ? copy.reasons[request.answer.reason]
      : null;

  return (
    <section className="om-portability__section" aria-labelledby={titleId}>
      <Text as="h2" id={titleId} size="lg" weight="bold">
        {t.title}
      </Text>
      <h3 ref={heading} className="om-text" data-weight="bold" tabIndex={-1}>
        {step === "saved" ? t.saved : step === "review" ? t.review : t.scope}
      </h3>
      {saved ? (
        <>
          {savedProtected.current ? <Text>{t.protectedSaved}</Text> : null}
          {saved.recoveryKey === undefined ? null : (
            <div
              className="om-portability__stack"
              role="group"
              aria-labelledby={recoveryKeyTitleId}
            >
              <Text id={recoveryKeyTitleId} weight="bold">
                {t.recoveryKeyTitle}
              </Text>
              <code
                className="om-portability__recovery-key"
                aria-describedby={recoveryKeyKeepId}
              >
                {saved.recoveryKey}
              </code>
              <Text id={recoveryKeyKeepId}>{t.recoveryKeyKeep}</Text>
              {copySecret === undefined ? null : (
                <div className="om-portability__actions">
                  <Button
                    onClick={() => {
                      void copyRecoveryKey(saved.recoveryKey ?? "");
                    }}
                  >
                    {t.recoveryKeyCopy}
                  </Button>
                </div>
              )}
              {keyCopy === "copied" ? (
                <Text role="status">{t.recoveryKeyCopied}</Text>
              ) : keyCopy === "copied_open" ? (
                <Text role="status">{t.recoveryKeyCopiedOpen}</Text>
              ) : keyCopy === "failed" ? (
                <Text role="alert">{t.recoveryKeyCopyFailed}</Text>
              ) : null}
            </div>
          )}
          <PortabilityReportView report={saved.report} copy={copy} />
          <div className="om-portability__actions">
            <Button onClick={startAnother}>{t.again}</Button>
          </div>
        </>
      ) : review && format !== null ? (
        <>
          <div className="om-portability__stack">
            <Text weight="bold">{copy.format[format]}</Text>
            <ul className="om-portability__list">
              {allHistory ? (
                <li>{t.allHistory}</li>
              ) : (
                chosenHistory.map((item) => (
                  <li key={JSON.stringify([item.kind, item.id])}>
                    <bdi>{item.name}</bdi>
                  </li>
                ))
              )}
              {from ? (
                <li>
                  {t.from} <bdi>{from}</bdi>
                </li>
              ) : null}
              {to ? (
                <li>
                  {t.to} <bdi>{to}</bdi>
                </li>
              ) : null}
              {availableContents.map((item) => (
                <li key={item}>{t.content[item]}</li>
              ))}
            </ul>
          </div>
          {format === "archive" ? (
            <div className="om-portability__stack">
              <Choice
                type="checkbox"
                checked={protect}
                disabled={request.busy}
                label={t.protect}
                description={t.protectHint}
                onChange={(checked) => {
                  setProtect(checked);
                  clearPassphrase();
                }}
              />
              {protect ? (
                <>
                  <Text id={guidanceId} size="sm" tone="secondary">
                    {t.passphraseGuidance(PASSPHRASE_MIN_CODE_POINTS)}
                  </Text>
                  <PassphraseField
                    label={t.passphrase}
                    value={passphrase}
                    autoComplete="new-password"
                    disabled={request.busy}
                    describedBy={
                      showProblem ? `${guidanceId} ${problemId}` : guidanceId
                    }
                    onChange={setPassphrase}
                  />
                  <PassphraseField
                    label={t.confirmPassphrase}
                    value={confirm}
                    autoComplete="new-password"
                    disabled={request.busy}
                    describedBy={showProblem ? problemId : undefined}
                    onChange={setConfirm}
                  />
                  {showProblem ? (
                    <Text id={problemId} role="alert">
                      {problemText}
                    </Text>
                  ) : null}
                  <Choice
                    type="checkbox"
                    checked={recoveryKey}
                    disabled={request.busy}
                    label={t.recoveryKeyOption}
                    description={t.recoveryKeyOptionHint}
                    onChange={setRecoveryKey}
                  />
                </>
              ) : null}
            </div>
          ) : null}
          <div className="om-portability__stack" id={plaintextId}>
            {protecting ? (
              <Text>{t.protectedNotice}</Text>
            ) : (
              <SecurityNoticeBanner
                reasonCode="unencrypted_export"
                label={t.plaintext}
              />
            )}
          </div>
          <Text id={retentionId}>
            {format === "archive" ? t.archiveRetention : t.readableRetention}
          </Text>
          {format === "readable" ? (
            <div id={disappearingId}>
              <Choice
                type="checkbox"
                checked={includeDisappearing}
                disabled={request.busy}
                label={t.includeDisappearing}
                description={t.disappearingWarning}
                onChange={setIncludeDisappearing}
              />
            </div>
          ) : null}
          <div className="om-portability__actions">
            <Button
              disabled={request.busy}
              aria-describedby={request.busy ? statusId : undefined}
              onClick={back}
            >
              {copy.back}
            </Button>
            <Button
              variant="primary"
              disabled={request.busy}
              aria-describedby={[
                plaintextId,
                retentionId,
                ...(includeDisappearing ? [disappearingId] : []),
                ...(request.busy ? [statusId] : []),
              ].join(" ")}
              onClick={save}
            >
              {protecting ? t.saveProtected : t.save}
            </Button>
          </div>
          <Status id={statusId} status={status} error={error} />
        </>
      ) : (
        <>
          <fieldset className="om-portability__fieldset">
            <legend>{t.format}</legend>
            {formats.map((option) => {
              const availability = view.formats[option];
              const unavailable = typeof availability === "string";
              return (
                <Choice
                  key={option}
                  type="radio"
                  name={formatName}
                  checked={option === format}
                  disabled={unavailable}
                  label={copy.format[option]}
                  description={
                    unavailable
                      ? copy.reasons[availability]
                      : t.formatHint[option]
                  }
                  onChange={() => {
                    setFormat(option);
                  }}
                />
              );
            })}
          </fieldset>
          {enabledChoices === null ? null : (
            <>
              <fieldset className="om-portability__fieldset">
                <legend>{t.history}</legend>
                <Choice
                  type="radio"
                  name={historyName}
                  checked={!allHistory}
                  label={t.chooseHistory}
                  onChange={() => {
                    setAll(false);
                  }}
                />
                <Choice
                  type="radio"
                  name={historyName}
                  checked={allHistory}
                  disabled={!enabledChoices.history.length}
                  label={t.allHistory}
                  description={
                    enabledChoices.history.length ? undefined : t.noHistory
                  }
                  onChange={() => {
                    setAll(true);
                  }}
                />
                {allHistory
                  ? null
                  : historyKinds.map((kind) => {
                      const targets = enabledChoices.history.filter(
                        (target) => target.kind === kind,
                      );
                      if (!targets.length) return null;
                      return (
                        <fieldset
                          key={kind}
                          className="om-portability__fieldset"
                        >
                          <legend>{t.historyKind[kind]}</legend>
                          {targets.map((target) => (
                            <Choice
                              key={target.id}
                              type="checkbox"
                              checked={chosenHistory.includes(target)}
                              label={<bdi>{target.name}</bdi>}
                              onChange={(checked) => {
                                toggleHistory(target, checked);
                              }}
                            />
                          ))}
                        </fieldset>
                      );
                    })}
              </fieldset>
              <fieldset
                className="om-portability__fieldset om-portability__stack"
                aria-describedby={dateHintId}
              >
                <legend>{t.dates}</legend>
                <Text id={dateHintId} size="sm" tone="secondary">
                  {t.dateHint}
                </Text>
                <label className="om-portability__date">
                  {t.from}
                  <input
                    type="date"
                    value={from}
                    onChange={(event) => {
                      setFrom(event.target.value);
                    }}
                  />
                </label>
                <label className="om-portability__date">
                  {t.to}
                  <input
                    type="date"
                    value={to}
                    onChange={(event) => {
                      setTo(event.target.value);
                    }}
                  />
                </label>
              </fieldset>
              <fieldset className="om-portability__fieldset">
                <legend>{t.contents}</legend>
                {exportContent.map((item) => {
                  const availability = enabledChoices.contents[item];
                  return (
                    <Choice
                      key={item}
                      type="checkbox"
                      checked={availableContents.includes(item)}
                      disabled={availability !== "available"}
                      label={t.content[item]}
                      description={
                        availability === "available"
                          ? undefined
                          : copy.reasons[availability]
                      }
                      onChange={(checked) => {
                        setContents((current) =>
                          checked
                            ? [...current, item]
                            : current.filter((value) => value !== item),
                        );
                      }}
                    />
                  );
                })}
              </fieldset>
            </>
          )}
          <div className="om-portability__actions">
            <Button
              variant="primary"
              disabled={reason !== null}
              aria-describedby={reason === null ? undefined : scopeHintId}
              onClick={() => {
                setReview(true);
              }}
            >
              {t.review}
            </Button>
          </div>
          {reason === null ? null : (
            <Text id={scopeHintId} size="sm" tone="secondary">
              {reason}
            </Text>
          )}
        </>
      )}
    </section>
  );
}

function ImportHistory({
  service,
  copy,
  view,
}: ServiceProps & { readonly view: PortabilityView }) {
  const t = copy.import;
  const [source, setSource] = useState<ImportSource | null>(null);
  const [mode, setMode] = useState<ImportMode>("read_only");
  const [passphrase, setPassphrase] = useState("");
  const [recoveryKeyText, setRecoveryKeyText] = useState("");
  const [method, setMethod] = useState<UnlockMethod>("passphrase");
  const unlocker =
    useRequest<Awaited<ReturnType<PortabilityService["chooseImportSource"]>>>();
  const picker =
    useRequest<Awaited<ReturnType<PortabilityService["chooseImportSource"]>>>();
  const request =
    useRequest<Awaited<ReturnType<PortabilityService["importHistory"]>>>();
  const titleId = useId();
  const modeName = useId();
  const chooseHintId = useId();
  const importHintId = useId();
  const lockedId = useId();
  const recoveryKeyHintId = useId();
  const statusId = useId();
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const imported =
    request.answer?.status === "imported" ? request.answer : null;
  useEffect(() => {
    if (imported !== null) resultHeading.current?.focus();
  }, [imported]);

  const unavailable =
    view.import === "available" ? null : copy.reasons[view.import];
  const busy = request.busy || picker.busy || unlocker.busy;
  const locked = source?.locked === true;
  const canUnlock = service.unlockImportSource !== undefined;
  const methods = source?.unlockWith ?? ["passphrase"];
  const usingKey = methods.includes(method)
    ? method === "recovery_key"
    : methods[0] === "recovery_key";
  const secret = usingKey ? recoveryKeyText : passphrase;
  const selectedMode = locked ? undefined : source?.modes[mode];
  const reason =
    unavailable ??
    (locked
      ? canUnlock
        ? t.locked
        : copy.reasons.key_required
      : selectedMode === undefined
        ? t.chooseFirst
        : selectedMode === "available"
          ? null
          : copy.reasons[selectedMode]);

  function choose() {
    if (busy || unavailable !== null) return;
    void picker.run(async () => {
      const answer = await service.chooseImportSource();
      if (answer.status === "selected") {
        setSource(answer.source);
        setMode("read_only");
        setPassphrase("");
        setRecoveryKeyText("");
        setMethod(answer.source.unlockWith?.[0] ?? "passphrase");
        unlocker.reset();
        request.reset();
      }
      return answer;
    });
  }

  function unlock() {
    const open = service.unlockImportSource?.bind(service);
    if (source === null || !locked || open === undefined || busy) return;
    if (secret.trim().length === 0) return;
    const intent: UnlockIntent = usingKey
      ? { handle: source.handle, recoveryKey: recoveryKeyText }
      : { handle: source.handle, passphrase };
    void unlocker.run(async () => {
      const answer = await open(intent);
      if (answer.status === "selected") {
        setSource(answer.source);
        setMode("read_only");
        setPassphrase("");
        setRecoveryKeyText("");
      }
      return answer;
    });
  }

  function switchMethod() {
    if (busy) return;
    setMethod(usingKey ? "passphrase" : "recovery_key");
    setPassphrase("");
    setRecoveryKeyText("");
    unlocker.reset();
  }

  function start() {
    if (source === null || busy || reason !== null || imported !== null) return;
    picker.reset();
    unlocker.reset();
    void request.run(() =>
      service.importHistory({ handle: source.handle, mode }),
    );
  }

  const status = picker.busy
    ? t.choosing
    : unlocker.busy
      ? t.unlocking
      : request.busy
        ? t.importing
        : picker.answer?.status === "cancelled"
          ? t.fileCancelled
          : request.answer?.status === "cancelled"
            ? t.cancelled
            : null;
  const error = busy
    ? null
    : picker.failed
      ? t.chooseFailed
      : picker.answer?.status === "rejected"
        ? copy.reasons[picker.answer.reason]
        : unlocker.failed
          ? t.unlockFailed
          : unlocker.answer?.status === "rejected"
            ? copy.reasons[unlocker.answer.reason]
            : request.failed
              ? t.failed
              : request.answer?.status === "rejected"
                ? copy.reasons[request.answer.reason]
                : null;

  return (
    <section className="om-portability__section" aria-labelledby={titleId}>
      <Text as="h2" id={titleId} size="lg" weight="bold">
        {t.title}
      </Text>
      <div className="om-portability__actions">
        <Button
          disabled={busy || unavailable !== null}
          aria-describedby={
            unavailable !== null ? chooseHintId : busy ? statusId : undefined
          }
          onClick={choose}
        >
          {source === null ? t.chooseFile : t.changeFile}
        </Button>
      </div>
      {unavailable === null ? null : (
        <Text id={chooseHintId} tone="secondary">
          {unavailable}
        </Text>
      )}
      {source === null ? null : (
        <Text aria-live="polite">
          <bdi>{source.name}</bdi>
        </Text>
      )}
      {imported === null ? (
        <>
          {source === null ? (
            <Text tone="secondary">{t.modeHint.read_only}</Text>
          ) : locked ? (
            canUnlock ? (
              <form
                className="om-portability__stack"
                onSubmit={(event) => {
                  event.preventDefault();
                  unlock();
                }}
              >
                <Text id={lockedId}>
                  {usingKey ? t.lockedRecoveryKey : t.locked}
                </Text>
                {usingKey ? (
                  <>
                    <label className="om-portability__date">
                      {t.recoveryKey}
                      <input
                        type="text"
                        value={recoveryKeyText}
                        autoComplete="off"
                        autoCapitalize="characters"
                        spellCheck={false}
                        disabled={busy}
                        aria-describedby={`${lockedId} ${recoveryKeyHintId}`}
                        onChange={(event) => {
                          setRecoveryKeyText(event.target.value);
                        }}
                      />
                    </label>
                    <Text id={recoveryKeyHintId} size="sm" tone="secondary">
                      {t.recoveryKeyHint(RECOVERY_KEY_CHARACTERS)}
                    </Text>
                  </>
                ) : (
                  <PassphraseField
                    label={t.passphrase}
                    value={passphrase}
                    autoComplete="current-password"
                    disabled={busy}
                    describedBy={lockedId}
                    onChange={setPassphrase}
                  />
                )}
                <div className="om-portability__actions">
                  <Button
                    type="submit"
                    disabled={busy || secret.trim().length === 0}
                    aria-describedby={busy ? statusId : undefined}
                  >
                    {t.unlock}
                  </Button>
                  {methods.length > 1 ? (
                    <Button disabled={busy} onClick={switchMethod}>
                      {usingKey ? t.usePassphrase : t.useRecoveryKey}
                    </Button>
                  ) : null}
                </div>
              </form>
            ) : null
          ) : (
            <fieldset className="om-portability__fieldset" disabled={busy}>
              <legend>{t.mode}</legend>
              {modes.map((option) => {
                const availability = source.modes[option];
                return (
                  <Choice
                    key={option}
                    type="radio"
                    name={modeName}
                    checked={option === mode}
                    label={copy.mode[option]}
                    disabled={availability !== "available"}
                    description={
                      availability === "available"
                        ? t.modeHint[option]
                        : copy.reasons[availability]
                    }
                    onChange={() => {
                      setMode(option);
                      request.reset();
                    }}
                  />
                );
              })}
            </fieldset>
          )}
          <div className="om-portability__actions">
            <Button
              variant="primary"
              disabled={busy || reason !== null}
              aria-describedby={
                busy
                  ? statusId
                  : unavailable !== null
                    ? chooseHintId
                    : reason === null
                      ? undefined
                      : importHintId
              }
              onClick={start}
            >
              {t.start}
            </Button>
          </div>
          {reason === null ||
          unavailable !== null ||
          (locked && canUnlock) ? null : (
            <Text id={importHintId} size="sm" tone="secondary">
              {reason}
            </Text>
          )}
          {source === null || locked ? null : (
            <RepackArchive
              key={source.handle}
              service={service}
              copy={copy}
              source={source}
              disabled={busy}
            />
          )}
        </>
      ) : (
        <>
          <h3
            ref={resultHeading}
            className="om-text"
            data-weight="bold"
            tabIndex={-1}
          >
            {t.imported[imported.mode]}
          </h3>
          <PortabilityReportView report={imported.report} copy={copy} />
        </>
      )}
      <Status id={statusId} status={status} error={error} />
    </section>
  );
}

/** ADR-0348: save an updated copy of the opened archive in the newest format. The original file is never touched. */
function RepackArchive({
  service,
  copy,
  source,
  disabled,
}: ServiceProps & {
  readonly source: ImportSource;
  readonly disabled: boolean;
}) {
  const t = copy.repack;
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [recoveryKey, setRecoveryKey] = useState(false);
  const request = useRequest<RepackAnswer>();
  const titleId = useId();
  const hintId = useId();
  const statusId = useId();
  const repack = service.repackImportSource?.bind(service);
  const mustProtect = source.protected === true;
  const protecting = mustProtect || passphrase.length > 0;
  const problem = protecting ? checkNewPassphrase(passphrase, confirm) : null;
  const saved = request.answer?.status === "saved" ? request.answer : null;
  if (repack === undefined) return null;

  function start() {
    if (repack === undefined || request.busy || disabled || problem !== null)
      return;
    const intent: RepackIntent = protecting
      ? { handle: source.handle, passphrase, recoveryKey }
      : { handle: source.handle, passphrase: null };
    void request.run(async () => {
      const answer = await repack(intent);
      if (answer.status === "saved") {
        setPassphrase("");
        setConfirm("");
      }
      return answer;
    });
  }

  const status = request.busy
    ? t.working
    : request.answer?.status === "cancelled"
      ? t.cancelled
      : saved !== null
        ? t.saved
        : null;
  const error = request.busy
    ? null
    : request.failed
      ? t.failed
      : request.answer?.status === "rejected"
        ? copy.reasons[request.answer.reason]
        : null;

  return (
    <form
      className="om-portability__stack"
      aria-labelledby={titleId}
      onSubmit={(event) => {
        event.preventDefault();
        start();
      }}
    >
      <Text as="h3" id={titleId} weight="bold">
        {t.title}
      </Text>
      <Text id={hintId} tone="secondary">
        {t.hint}
      </Text>
      <Text size="sm" tone="secondary">
        {mustProtect ? t.protectedHint : t.plainHint}
      </Text>
      <PassphraseField
        label={t.passphrase}
        value={passphrase}
        autoComplete="new-password"
        disabled={disabled || request.busy}
        describedBy={hintId}
        onChange={setPassphrase}
      />
      {protecting ? (
        <>
          <PassphraseField
            label={t.confirmPassphrase}
            value={confirm}
            autoComplete="new-password"
            disabled={disabled || request.busy}
            onChange={setConfirm}
          />
          <Choice
            type="checkbox"
            checked={recoveryKey}
            label={t.recoveryKeyOption}
            disabled={disabled || request.busy}
            onChange={setRecoveryKey}
          />
        </>
      ) : null}
      <div className="om-portability__actions">
        <Button
          type="submit"
          disabled={disabled || request.busy || problem !== null}
          aria-describedby={request.busy ? statusId : undefined}
        >
          {t.start}
        </Button>
      </div>
      {saved?.recoveryKey === undefined ? null : (
        <div
          className="om-portability__stack"
          role="group"
          aria-label={copy.export.recoveryKeyTitle}
        >
          <Text weight="bold">{copy.export.recoveryKeyTitle}</Text>
          <code className="om-portability__recovery-key">
            {saved.recoveryKey}
          </code>
          <Text>{copy.export.recoveryKeyKeep}</Text>
        </div>
      )}
      <Status id={statusId} status={status} error={error} />
    </form>
  );
}

type Shown = {
  readonly service: PortabilityService;
  readonly view: PortabilityView | null;
};

export function Portability({
  service,
  copy,
  copySecret,
}: {
  readonly service?: PortabilityService;
  readonly copy: PortabilityCopy;
  /** Absent where the platform has no clipboard: the key is then shown with no Copy button. */
  readonly copySecret?: CopySecret;
}) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [attempt, setAttempt] = useState(0);
  const titleId = useId();
  useEffect(() => {
    if (service === undefined) return;
    let live = true;
    service.state().then(
      (view) => {
        if (live) setShown({ service, view });
      },
      () => {
        if (live) setShown({ service, view: null });
      },
    );
    return () => {
      live = false;
    };
  }, [service, attempt]);

  if (service === undefined) return null;
  const current = shown?.service === service ? shown : null;
  return (
    <section className="om-portability" aria-labelledby={titleId}>
      <Text as="h1" id={titleId} size="xl" weight="bold">
        {copy.title}
      </Text>
      {current === null ? (
        <Text role="status">{copy.loading}</Text>
      ) : current.view === null ? (
        <>
          <Text role="alert">{copy.loadFailed}</Text>
          <div className="om-portability__actions">
            <Button
              onClick={() => {
                setShown(null);
                setAttempt((count) => count + 1);
              }}
            >
              {copy.retry}
            </Button>
          </div>
        </>
      ) : (
        <>
          <ExportWizard
            service={service}
            view={current.view}
            copy={copy}
            copySecret={copySecret}
          />
          <ImportHistory service={service} view={current.view} copy={copy} />
        </>
      )}
    </section>
  );
}
