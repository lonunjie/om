// SPDX-License-Identifier: MPL-2.0
// The channel screens (ADR-0365): channels as rows in the chat list, the channel page and its composer, and the sheets to make,
// open, follow, share and delete one, and to ask to post in one or let someone (ADR-0444). Everything comes from a `ChannelStore`; the
// shell places the pieces.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type SyntheticEvent, type KeyboardEvent, type ReactNode } from "react";
import { asConversationId, type ConversationId, type ConversationSummary, type ShareApi } from "@om/platform-api";
import { Button, Icon, IconButton, publicPhoto, type PublicPhoto, type PublicPhotoProblem, MessageActionsSheet, Sheet, Text, TouchBubble, useReturnAfterBusy, useTouchScreen, useStickToEnd, useMessageKeys, JumpToNewest, linked, type ConversationDigest, type IconName } from "@om/ui";
import { channelsCopy as copy, conversationCopy } from "../copy/en";
import { intlLocale } from "../i18n/i18n";
import { ChannelChoice, useChannelPrefs } from "./choices";
import { CHANNEL_TEXT_MAX_LENGTH, parsePosterLink } from "./link";
import type { Channel, ChannelPost, ChannelProblem, ChannelStore, ChannelsSnapshot, Poster, WatchState } from "./types";
import "./screens.css";

const ROW_PREFIX = "channel:";
export const channelRowId = (id: string): ConversationId => asConversationId(`${ROW_PREFIX}${id}`);
export const channelOfRow = (rowId: string | null): string | null => (rowId?.startsWith(ROW_PREFIX) === true ? rowId.slice(ROW_PREFIX.length) : null);

/** How often followed channels are looked at while OM is on screen; the store itself asks a Beacon at most every 15 minutes. */
const TICK_MS = 60_000;
const clock = new Intl.DateTimeFormat(intlLocale(), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const formatTime = (ms: number): string => clock.format(new Date(ms));

const problemText = (p: ChannelProblem, retryAtMs?: number): string =>
  retryAtMs === undefined ? copy.problems[p] : `${copy.problems[p]}. ${copy.page.retryAt(formatTime(retryAtMs))}`;

export interface ChannelSharing {
  readonly renderQr: (payload: string) => ReactNode;
  readonly copyText: (text: string) => Promise<boolean>;
  /** The system share sheet, where the device has one. */
  readonly share?: ShareApi["share"] | undefined;
}

const NONE: ChannelsSnapshot = { ready: false, channels: [] };
const noSubscribe = (): (() => void) => () => undefined;

/** A group on this device, as a channel's discussion group is chosen and named (ADR-0439). Names come from here, never from the channel. */
export interface ChannelGroup {
  readonly id: string;
  readonly name: string;
}

export interface ChannelGroups {
  readonly list: readonly ChannelGroup[];
  readonly open: (id: string) => void;
}

const groupName = (g: ChannelGroup): string => (g.name === "" ? copy.discussion.untitled : g.name);

type Open =
  | { readonly kind: "create" }
  | { readonly kind: "open"; readonly link?: string | undefined }
  | { readonly kind: "share"; readonly id: string }
  | { readonly kind: "about"; readonly id: string }
  | { readonly kind: "discussion"; readonly id: string }
  | { readonly kind: "ask"; readonly id: string }
  | { readonly kind: "removePoster"; readonly id: string; readonly keyRef: string }
  | { readonly kind: "stopSharing"; readonly id: string }
  | { readonly kind: "remove"; readonly id: string }
  | { readonly kind: "takeBack"; readonly id: string; readonly postId: string }
  | { readonly kind: "actions"; readonly id: string; readonly postId: string };

type ChannelList = Pick<ChannelSurface, "rows" | "digests" | "unread" | "marks" | "markIcons">;

function listOf(channels: readonly Channel[]): ChannelList {
  const rows: ConversationSummary[] = [];
  const digests = new Map<ConversationId, ConversationDigest>();
  const unread = new Map<ConversationId, number>();
  const marks = new Map<ConversationId, string>();
  const markIcons = new Map<ConversationId, IconName>();
  for (const c of channels) {
    const row = channelRowId(c.id);
    const at = c.lastPost?.timeMs ?? null;
    rows.push({ id: row, personId: row as unknown as ConversationSummary["personId"], displayName: c.name === "" ? copy.untitled : c.name, lastMessageAt: at, notices: [], relationship: "active" });
    const lastText = c.lastPost === undefined ? null : c.lastPost.text === "" && c.lastPost.photos !== undefined && c.lastPost.photos.length > 0 ? copy.photo.alt : c.lastPost.text;
    digests.set(row, { lastText, lastFromMe: false, lastDelivery: null, lastSentAt: at, incomingAt: [] });
    if (c.unread > 0) unread.set(row, c.unread);
    marks.set(row, copy.kind);
    markIcons.set(row, "megaphone");
  }
  return { rows, digests, unread, marks, markIcons };
}

export interface ChannelSurface {
  /** Channels as chat list rows, with what the list needs to draw them. */
  readonly rows: readonly ConversationSummary[];
  readonly digests: ReadonlyMap<ConversationId, ConversationDigest>;
  readonly unread: ReadonlyMap<ConversationId, number>;
  readonly marks: ReadonlyMap<ConversationId, string>;
  readonly markIcons: ReadonlyMap<ConversationId, IconName>;
  /** Stored channels have been read, so a channel that is not there really is gone. */
  readonly ready: boolean;
  /** Offered only where this person's Beacon can hold a channel. */
  readonly canCreate: boolean;
  /** The channel page and the owner's composer, when the selected row is a channel. */
  readonly detail: ReactNode;
  readonly composer: ReactNode;
  readonly sheets: ReactNode;
  readonly openCreate: () => void;
  readonly openLink: (link?: string) => void;
  /** Asks again whether a channel can be offered (the person may just have set up or updated a Beacon). */
  readonly check: () => void;
}

export function useChannelSurface({ store, selected, sharing, groups, onSelect, onBack, pendingLink, onPendingTaken }: {
  readonly store: ChannelStore | undefined;
  /** The selected chat list row. */
  readonly selected: string | null;
  readonly sharing: ChannelSharing;
  /** Absent where this build or device has no groups: discussion groups are then neither offered nor shown. */
  readonly groups?: ChannelGroups | undefined;
  readonly onSelect: (row: ConversationId) => void;
  readonly onBack: () => void;
  /** A channel link opened in the address bar. */
  readonly pendingLink: string | null;
  readonly onPendingTaken: () => void;
}): ChannelSurface {
  const snapshot = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getSnapshot ?? (() => NONE), store?.getSnapshot ?? (() => NONE));
  const [open, setOpen] = useState<Open | null>(null);
  const [canCreate, setCanCreate] = useState(false);
  const [texts, setTexts] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [editing, setEditing] = useState<{ readonly id: string; readonly post: ChannelPost; readonly text: string } | null>(null);
  /** A post just taken back: the button that asked is gone with it, so focus goes to the post. */
  const [takenBack, setTakenBack] = useState<string | null>(null);

  useEffect(() => {
    if (store === undefined) return undefined;
    void store.resume().catch(() => undefined);
    const due = (): void => { if (document.visibilityState !== "hidden") void store.refreshDue().catch(() => undefined); };
    const timer = setInterval(due, TICK_MS);
    document.addEventListener("visibilitychange", due);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", due); };
  }, [store]);

  const check = useCallback((): void => {
    // `offline` still offers it: creating then says why not. Without a Beacon, or with an old one, there is no button.
    void store?.canCreate().then((p) => { setCanCreate(p === undefined || p === "offline"); }, () => { setCanCreate(false); });
  }, [store]);

  const id = channelOfRow(selected);
  const current = id === null ? undefined : snapshot.channels.find((c) => c.id === id);
  useEffect(() => {
    if (store !== undefined && id !== null && snapshot.ready) void store.open(id).catch(() => undefined);
  }, [store, id, snapshot.ready]);
  useEffect(() => {
    if (store !== undefined && current !== undefined && current.unread > 0) void store.markRead(current.id).catch(() => undefined);
  }, [store, current?.id, current?.unread]);
  // What was being edited or asked about belongs to the page that was open.
  useEffect(() => { setEditing((e) => (e === null || e.id === id ? e : null)); }, [id]);

  // Memoised: the shell's search entries are rebuilt only when a channel changes.
  const list = useMemo(() => listOf(snapshot.channels), [snapshot.channels]);

  const page = store === undefined || id === null ? null : current === undefined ? <div className="om-page"><Text>{snapshot.ready ? copy.problems.deleted : copy.open.working}</Text></div> : (
    <ChannelPage
      key={current.id} channel={current} store={store} groups={groups} onBack={onBack}
      onShare={() => { setOpen({ kind: "share", id: current.id }); }} onAbout={() => { setOpen({ kind: "about", id: current.id }); }}
      onEdit={(post) => { setEditing({ id: current.id, post, text: post.text }); }}
      onTakeBack={(post) => { setOpen({ kind: "takeBack", id: current.id, postId: post.postId }); }}
      onActions={(post) => { setOpen({ kind: "actions", id: current.id, postId: post.postId }); }}
      focusPost={takenBack} onPostFocused={() => { setTakenBack(null); }}
    />
  );
  const edit = editing !== null && editing.id === id ? editing : null;
  const canPost = current !== undefined && (current.own || current.posting === "listed") && !current.deleting;
  const composer = store === undefined || current === undefined || !canPost ? undefined : (
    <ChannelComposer
      key={current.id} editId={edit?.post.postId}
      text={edit?.text ?? texts.get(current.id) ?? ""}
      onText={(text) => { if (edit === null) setTexts((m) => new Map(m).set(current.id, text)); else setEditing({ ...edit, text }); }}
      onCancel={() => { setEditing(null); }}
      keepsPhoto={(edit?.post.photos?.length ?? 0) > 0}
      send={async (text, photo) => {
        const result = edit === null ? await store.post(current.id, text, photo) : await store.edit(current.id, edit.post.postId, text);
        if (result.kind === "refused") return result.problem;
        // The box stays open while this is sent: words typed further are not part of what went out, so they stay.
        if (edit === null) setTexts((m) => ((m.get(current.id) ?? "").trim() === text ? new Map(m).set(current.id, "") : m));
        else setEditing((e) => (e?.id === edit.id && e.post.postId === edit.post.postId && e.text.trim() === text ? null : e));
        return undefined;
      }}
    />
  );

  // A link opened in the address bar stays held until its sheet is closed, so it is not lost if this screen is made again.
  const shown: Open | null = pendingLink === null ? open : { kind: "open", link: pendingLink };
  // Which Beacon addresses are allowed is for the store to say; here the link only has to read as a request to post.
  const request = shown?.kind === "open" && shown.link !== undefined ? parsePosterLink(shown.link, { allowLoopbackHttp: true }) : null;
  const close = (): void => { setOpen(null); if (pendingLink !== null) onPendingTaken(); };
  let sheets: ReactNode = null;
  if (store !== undefined && shown !== null) {
    const goTo = (channel: string): void => { close(); onSelect(channelRowId(channel)); };
    if (shown.kind === "create") sheets = <CreateSheet store={store} onClose={close} onCreated={goTo} />;
    else if (shown.kind === "open" && shown.link !== undefined && request !== null) {
      sheets = <AddPosterSheet key={shown.link} store={store} link={shown.link} channel={snapshot.channels.find((c) => c.id === request.id)} ready={snapshot.ready} onClose={close} onAdded={goTo} />;
    } else if (shown.kind === "open") sheets = <OpenSheet key={shown.link ?? ""} store={store} link={shown.link} onRequest={(link) => { setOpen({ kind: "open", link }); }} onClose={close} onOpened={goTo} />;
    else {
      const channel = snapshot.channels.find((c) => c.id === shown.id);
      if (channel !== undefined) {
        if (shown.kind === "share") sheets = <ShareSheet channel={channel} sharing={sharing} onClose={close} />;
        else if (shown.kind === "about") {
          sheets = (
            <AboutSheet
              store={store} channel={channel} groups={groups} onClose={close} onRemove={() => { setOpen({ kind: "remove", id: channel.id }); }}
              onDiscussion={() => { setOpen({ kind: "discussion", id: channel.id }); }}
              onUnfollow={() => { close(); onBack(); void store.unfollow(channel.id).catch(() => undefined); }}
              onAsk={() => { setOpen({ kind: "ask", id: channel.id }); }}
              onRemovePoster={(keyRef) => { setOpen({ kind: "removePoster", id: channel.id, keyRef }); }}
              onStopSharing={() => { setOpen({ kind: "stopSharing", id: channel.id }); }}
            />
          );
        } else if (shown.kind === "discussion") {
          if (groups !== undefined && channel.own) sheets = <DiscussionSheet store={store} channel={channel} groups={groups.list} onClose={close} />;
        } else if (shown.kind === "ask") sheets = <AskSheet store={store} channel={channel} sharing={sharing} onClose={close} />;
        else if (shown.kind === "removePoster") {
          const poster = channel.posters?.find((p) => p.keyRef === shown.keyRef);
          if (poster !== undefined) sheets = <RemovePosterSheet store={store} channel={channel} poster={poster} onClose={close} />;
        } else if (shown.kind === "stopSharing") sheets = <StopSharingSheet store={store} channel={channel} onClose={close} />;
        else if (shown.kind === "remove") sheets = <RemoveSheet store={store} channel={channel} onClose={close} onRemoved={() => { close(); onBack(); }} />;
        else {
          const post = channel.posts.find((p) => p.postId === shown.postId);
          if (post !== undefined && shown.kind === "takeBack") sheets = <TakeBackSheet store={store} channel={channel} post={post} onClose={close} onTakenBack={() => { setTakenBack(post.postId); close(); }} />;
          else if (post !== undefined) {
            sheets = (
              <MessageActionsSheet
                title={copy.page.actions} closeLabel={copy.close} onClose={() => { setOpen((o) => (o?.kind === "actions" ? null : o)); }}
                actions={[
                  ...(post.mine ? [{ key: "edit", label: copy.page.edit, icon: "edit" as const, run: () => { setEditing({ id: channel.id, post, text: post.text }); } }] : []),
                  { key: "takeBack", label: copy.page.takeBack, icon: "trash", run: () => { setOpen({ kind: "takeBack", id: channel.id, postId: post.postId }); } },
                ]}
              />
            );
          }
        }
      }
    }
  }

  return {
    ...list, ready: snapshot.ready, canCreate, detail: page, composer, sheets,
    openCreate: () => { setOpen({ kind: "create" }); },
    openLink: (link) => { setOpen({ kind: "open", ...(link === undefined ? {} : { link }) }); },
    check,
  };
}

/** One photo of a post, fetched when the post is shown. */
function PostPhoto({ store, channelId, postId, index, width, height }: { readonly store: ChannelStore; readonly channelId: string; readonly postId: string; readonly index: number; readonly width: number; readonly height: number }) {
  const [url, setUrl] = useState<string | undefined>();
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let made: string | undefined;
    let gone = false;
    void store.photo(channelId, postId, index).then((r) => {
      if (gone) return;
      if ("problem" in r) { setMissing(true); return; }
      made = URL.createObjectURL(new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: r.mediaType }));
      setUrl(made);
    }, () => { if (!gone) setMissing(true); });
    return () => { gone = true; if (made !== undefined) URL.revokeObjectURL(made); };
  }, [store, channelId, postId, index]);
  if (missing) return <p className="om-channel__text om-channel__gone">{copy.photo.missing}</p>;
  const shape = { aspectRatio: `${String(width)} / ${String(height)}` };
  return url === undefined
    ? <div className="om-channel__photo" style={shape} role="img" aria-label={copy.photo.loading} />
    : <img className="om-channel__photo" style={shape} src={url} alt={copy.photo.alt} onError={() => { setMissing(true); }} />;
}

export function ChannelPage({ channel, store, groups, onBack, onShare, onAbout, onEdit, onTakeBack, onActions, focusPost, onPostFocused }: {
  readonly channel: Channel;
  readonly store: ChannelStore;
  readonly groups?: ChannelGroups | undefined;
  readonly onBack: () => void;
  readonly onShare: () => void;
  readonly onAbout: () => void;
  readonly onEdit: (post: ChannelPost) => void;
  readonly onTakeBack: (post: ChannelPost) => void;
  readonly onActions: (post: ChannelPost) => void;
  readonly focusPost: string | null;
  readonly onPostFocused: () => void;
}) {
  const stick = useStickToEnd(channel.posts.length, channel.own || channel.posting === "listed");
  const own = channel.own && !channel.deleting;
  const posting = channel.posting === "listed";
  // The owner takes back any post and edits their own; a poster does both to theirs, while they may post.
  const canEdit = (post: ChannelPost): boolean => post.mine && !post.retracted && (own || posting);
  const canTakeBack = (post: ChannelPost): boolean => !post.retracted && (own || (posting && post.mine));
  // Shown only to someone who is in the group already: the channel's ID for it lets no one in.
  const discussion = groups?.list.find((g) => g.id === channel.discussion);
  const timeline = useRef<HTMLOListElement>(null);
  const keys = useMessageKeys((id, command) => {
    const post = channel.posts.find((x) => x.postId === id);
    if (post === undefined) return false;
    if (command === "menu" && canTakeBack(post)) onActions(post);
    else if (command === "edit" && canEdit(post)) onEdit(post);
    else if (command === "delete" && canTakeBack(post)) onTakeBack(post);
    else return false;
    return true;
  });
  const tabIndexOf = keys.tabStop(channel.posts.map((x) => x.postId));
  // After the sheet has gone (its own focus return runs first).
  useEffect(() => {
    if (focusPost === null) return;
    [...(timeline.current?.children ?? [])].find((el): el is HTMLElement => el instanceof HTMLElement && el.dataset.post === focusPost)?.focus({ preventScroll: true });
    onPostFocused();
  }, [focusPost]);
  return (
    <div className="om-conv-view">
      <header className="om-conv-view__header">
        <IconButton className="om-conv-view__back" label={copy.page.back} icon={<Icon name="back" />} onClick={onBack} />
        <div className="om-conv-view__who">
          <Text as="h2" size="md" weight="bold"><bdi>{channel.name === "" ? copy.untitled : channel.name}</bdi></Text>
          <Text size="sm">{copy.kind}</Text>
        </div>
        <div className="om-channel__share">
          <IconButton label={copy.page.share} icon={<Icon name="share" />} onClick={onShare} />
          <IconButton label={copy.page.about} icon={<Icon name="info" />} onClick={onAbout} />
        </div>
      </header>
      <div className="om-conv-view__notes">
        {channel.deleting ? <p className="om-conv-view__relationship" role="status">{copy.page.deleting}</p> : null}
        {channel.problem === undefined ? null : <p className="om-conv-view__relationship" role="status">{problemText(channel.problem, channel.retryAtMs)}</p>}
        {channel.waiting && !channel.deleting ? <p className="om-conv-view__relationship" role="status">{copy.page.waiting}</p> : null}
        {channel.posting === "removed" || channel.posting === "full" ? <p className="om-conv-view__relationship" role="status">{copy.ask[channel.posting]}</p> : null}
        {discussion === undefined || channel.deleting ? null : <Button className="om-channel__discussion" onClick={() => { groups?.open(discussion.id); }}><bdi>{copy.discussion.open(groupName(discussion))}</bdi></Button>}
      </div>
      <div className="om-conv-view__log" role="log" aria-label={copy.page.log}>
        {channel.posts.length === 0 ? <p className="om-conv-view__empty">{channel.own ? copy.page.emptyOwn : copy.page.emptyFollowed}</p> : (
          <ol ref={timeline} className="om-conv-view__timeline" {...keys.listProps}>
            {channel.posts.map((post) => (
              <li key={post.postId} tabIndex={tabIndexOf(post.postId)} data-post={post.postId} data-message={post.postId} className="om-conv-view__item" data-direction={channel.own || post.mine ? "outgoing" : "incoming"} data-last="true">
                <div className="om-conv-view__row">
                  <TouchBubble className="om-conv-view__bubble" onOpenActions={canTakeBack(post) ? () => { onActions(post); } : undefined}>
                    {post.retracted ? <p className="om-channel__text om-channel__gone">{copy.page.takenBack}</p> : (
                      <>
                        {(post.photos ?? []).slice(0, 4).map((photo, i) => <PostPhoto key={photo.log} store={store} channelId={channel.id} postId={post.postId} index={i} width={photo.width} height={photo.height} />)}
                        {post.text === "" ? null : <p className="om-channel__text"><bdi>{linked(post.text, conversationCopy.richText.opensExternally)}</bdi></p>}
                      </>
                    )}
                  </TouchBubble>
                  {canEdit(post) ? <IconButton className="om-conv-view__reply" label={copy.page.edit} icon={<Icon name="edit" />} onClick={() => { onEdit(post); }} /> : null}
                  {canTakeBack(post) ? <IconButton className="om-conv-view__reply" label={copy.page.takeBack} icon={<Icon name="trash" />} onClick={() => { onTakeBack(post); }} /> : null}
                </div>
                <span className="om-conv-view__foot">
                  <span>{formatTime(post.timeMs)}</span>
                  {post.by === undefined ? null : <span><bdi>{copy.posters.by(post.by)}</bdi></span>}
                  {post.edited && !post.retracted ? <span className="om-conv-view__edited">{copy.page.edited}</span> : null}
                  {post.retracted ? <span>{copy.page.takenBackNote}</span> : null}
                </span>
              </li>
            ))}
          </ol>
        )}
        <div ref={stick.end} className="om-conv-view__end" />
      </div>
      <JumpToNewest state={stick} copy={conversationCopy.view.jump} />
    </div>
  );
}

export function ChannelComposer({ text, editId, keepsPhoto = false, onText, onCancel, send }: {
  readonly text: string;
  /** The post being edited, if one is. */
  readonly editId: string | undefined;
  /** The edited post has a photo, so its words may be emptied. */
  readonly keepsPhoto?: boolean;
  readonly onText: (text: string) => void;
  readonly onCancel: () => void;
  /** Undefined once signed (sent, or kept to send); otherwise why nothing was. */
  readonly send: (text: string, photo?: PublicPhoto) => Promise<ChannelProblem | undefined>;
}) {
  const touch = useTouchScreen();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ChannelProblem | undefined>();
  const editing = editId !== undefined;
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<{ readonly photo: PublicPhoto; readonly url: string } | undefined>();
  const [photoProblem, setPhotoProblem] = useState<PublicPhotoProblem | undefined>();
  useEffect(() => () => { if (picked !== undefined) URL.revokeObjectURL(picked.url); }, [picked]);
  const pick = async (file: File): Promise<void> => {
    setPhotoProblem(undefined);
    const r = await publicPhoto(file).catch((): PublicPhotoProblem => "not_a_photo");
    if (typeof r === "string") setPhotoProblem(r);
    else setPicked({ photo: r, url: URL.createObjectURL(new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: r.mediaType })) });
    input.current?.focus({ preventScroll: true });
  };
  const attached = editing ? undefined : picked;
  const nothing = text.trim() === "" && attached === undefined && !(editing && keepsPhoto);
  const edited = useRef(editId);
  // Starting, saving or cancelling an edit leaves the button that did it: the writing box is where to go on. As in chats, a touch
  // screen is not given the box (and its keyboard) again unless there is something to edit in it.
  useEffect(() => {
    if (edited.current === editId) return;
    edited.current = editId;
    setProblem(undefined);
    if (editId !== undefined || !touch) input.current?.focus({ preventScroll: true });
  }, [editId]);
  const submit = async (e?: SyntheticEvent): Promise<void> => {
    e?.preventDefault();
    const body = text.trim();
    if (nothing || busy) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const refused = await send(body, attached?.photo);
      setProblem(refused);
      if (refused === undefined) setPicked((p) => (p === attached ? undefined : p));
      // The send button switches itself off on an empty box.
      if (refused === undefined && !touch) input.current?.focus({ preventScroll: true });
    } catch { setProblem("failed"); } finally { setBusy(false); }
  };
  // As in chats: a real keyboard sends on Enter, a touch screen keeps Enter as a new line.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === "Escape" && editing) { e.preventDefault(); onCancel(); return; }
    if (e.key !== "Enter" || e.shiftKey || touch || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void submit();
  };
  return (
    <form className="om-composer" onSubmit={(e) => { void submit(e); }}>
      {editing ? (
        <div className="om-composer__reply">
          <span className="om-composer__reply-text"><span className="om-composer__reply-who">{copy.composer.editing}</span></span>
          <IconButton label={copy.composer.cancel} icon={<Icon name="close" />} onClick={onCancel} />
        </div>
      ) : null}
      {problem === undefined ? null : <p className="om-composer__notice" role="alert">{copy.problems[problem]}</p>}
      {photoProblem === undefined || editing ? null : <p className="om-composer__notice" role="alert">{copy.photo[photoProblem]}</p>}
      {attached === undefined ? null : (
        <div className="om-channel__picked">
          <img src={attached.url} alt={copy.photo.chosen} />
          <p role="status">{copy.photo.warning}</p>
          <IconButton label={copy.photo.remove} icon={<Icon name="close" />} disabled={busy} onClick={() => { setPicked(undefined); }} />
        </div>
      )}
      {editing ? null : (
        <>
          <IconButton className="om-composer__more" label={copy.photo.add} icon={<Icon name="attach" />} disabled={busy} onClick={() => picker.current?.click()} />
          <input ref={picker} type="file" accept="image/*" hidden tabIndex={-1} data-testid="channel-photo" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file !== undefined) void pick(file); }} />
        </>
      )}
      <textarea
        ref={input} className="om-composer__input" rows={1} aria-label={copy.composer.label} placeholder={copy.composer.placeholder} maxLength={CHANNEL_TEXT_MAX_LENGTH}
        value={text} onChange={(e) => { setProblem(undefined); onText(e.target.value); }} onKeyDown={onKeyDown}
      />
      <IconButton type="submit" className="om-composer__send" data-variant="primary" label={editing ? copy.composer.save : copy.composer.send} icon={<Icon name="send" />} disabled={busy || nothing} />
    </form>
  );
}

function CreateSheet({ store, onClose, onCreated }: { readonly store: ChannelStore; readonly onClose: () => void; readonly onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const nameField = useRef<HTMLInputElement>(null);
  const remember = useReturnAfterBusy(busy);
  const submit = async (e: SyntheticEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    if (name.trim() === "") { setProblem(copy.invalidName); nameField.current?.focus(); return; }
    remember();
    setBusy(true);
    setProblem(undefined);
    try {
      const made = await store.create(name, description);
      if ("id" in made) { onCreated(made.id); return; }
      setProblem(made.problem === "invalid" ? copy.invalidName : copy.problems[made.problem]);
    } catch { setProblem(copy.problems.failed); }
    setBusy(false);
  };
  return (
    <Sheet title={copy.newChannel} closeLabel={copy.close} onClose={onClose}>
      <form className="om-channel__form" onSubmit={(e) => { void submit(e); }}>
        {copy.create.facts.map((f) => <Text key={f} as="p" size="sm">{f}</Text>)}
        <label className="om-onb__field">{copy.create.name}<input className="om-onb__input om-onb__input--text" ref={nameField} data-sheet-initial value={name} maxLength={64} aria-invalid={problem === copy.invalidName} onChange={(e) => { setName(e.target.value); }} /></label>
        <label className="om-onb__field">{copy.create.description}<textarea className="om-onb__input om-onb__input--text" rows={3} value={description} maxLength={500} onChange={(e) => { setDescription(e.target.value); }} /></label>
        {problem === undefined ? null : <Text as="p" role="alert">{problem}</Text>}
        <Button type="submit" variant="primary" disabled={busy}>{busy ? copy.create.working : copy.create.submit}</Button>
      </form>
    </Sheet>
  );
}

/** A link pasted or opened: what is there, and Follow. The link's Beacon is asked only from here. */
function OpenSheet({ store, link, onRequest, onClose, onOpened }: { readonly store: ChannelStore; readonly link: string | undefined; readonly onRequest: (link: string) => void; readonly onClose: () => void; readonly onOpened: (id: string) => void }) {
  const [text, setText] = useState(link ?? "");
  const [found, setFound] = useState<{ readonly link: string; readonly channel: Channel } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const remember = useReturnAfterBusy(busy);
  const panel = useRef<HTMLDivElement>(null);
  // The link field gives way to the channel: focus moves to it, so what was found is read.
  useEffect(() => { if (found !== null) panel.current?.focus({ preventScroll: true }); }, [found]);
  const look = async (value: string): Promise<void> => {
    if (value.trim() === "") return;
    if (parsePosterLink(value, { allowLoopbackHttp: true }) !== null) { onRequest(value.trim()); return; }
    remember();
    setBusy(true);
    setProblem(undefined);
    try {
      const r = await store.preview(value);
      if ("problem" in r) setProblem(problemText(r.problem, r.retryAtMs));
      else if (r.channel.own || r.followed) { onOpened(r.channel.id); return; }
      else setFound({ link: value, channel: r.channel });
    } catch { setProblem(copy.problems.failed); }
    setBusy(false);
  };
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current || link === undefined) return;
    asked.current = true;
    void look(link);
  }, []);
  const follow = async (at: { readonly link: string; readonly channel: Channel }): Promise<void> => {
    remember();
    setBusy(true);
    setProblem(undefined);
    try {
      const r = await store.follow(at.link);
      if (r.problem === undefined) { onOpened(at.channel.id); return; }
      setProblem(copy.problems[r.problem]);
    } catch { setProblem(copy.problems.failed); }
    setBusy(false);
  };
  return (
    <Sheet title={found === null ? copy.openLink : found.channel.name} closeLabel={copy.close} onClose={onClose}>
      {found === null ? (
        <form className="om-channel__form" onSubmit={(e) => { e.preventDefault(); void look(text); }}>
          <label className="om-onb__field">{copy.open.label}<input className="om-onb__input" data-sheet-initial value={text} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => { setText(e.target.value); }} /></label>
          {problem === undefined ? null : <Text as="p" role="alert">{problem}</Text>}
          <Button type="submit" variant="primary" disabled={busy || text.trim() === ""}>{busy ? copy.open.working : copy.open.submit}</Button>
        </form>
      ) : (
        <div ref={panel} className="om-channel__form" role="group" aria-label={found.channel.name} tabIndex={-1}>
          <Text size="sm">{copy.kind}</Text>
          {found.channel.description === "" ? null : <Text as="p"><bdi>{found.channel.description}</bdi></Text>}
          {found.channel.posts.some((p) => !p.retracted) ? (
            <ul className="om-channel__posts" aria-label={copy.open.latest}>
              {found.channel.posts.filter((p) => !p.retracted).slice(-3).map((p) => <li key={p.postId}><p className="om-channel__text"><bdi>{p.text === "" ? copy.photo.alt : p.text}</bdi></p></li>)}
            </ul>
          ) : <Text as="p">{copy.page.emptyFollowed}</Text>}
          <Text as="p" size="sm">{copy.open.privacy}</Text>
          {found.channel.posterServices === undefined ? null : <Text as="p" size="sm">{copy.open.posterServices(found.channel.posterServices)}</Text>}
          <Text as="p" size="sm">{copy.open.counted}</Text>
          <Text as="p" size="sm">{copy.open.alertsOff}</Text>
          {problem === undefined ? null : <Text as="p" role="alert">{problem}</Text>}
          <Button variant="primary" disabled={busy} onClick={() => { void follow(found); }}>{busy ? copy.open.following : copy.open.follow}</Button>
        </div>
      )}
    </Sheet>
  );
}

function ShareSheet({ channel, sharing, onClose }: { readonly channel: Channel; readonly sharing: ChannelSharing; readonly onClose: () => void }) {
  const [said, setSaid] = useState<string | undefined>();
  // Written out only when it cannot be copied, so it can be selected by hand.
  const [showLink, setShowLink] = useState(false);
  const link = channel.link;
  const copyLink = async (): Promise<void> => { const ok = await sharing.copyText(link); setShowLink(!ok); setSaid(ok ? copy.share.copied : copy.problems.failed); };
  const share = sharing.share;
  return (
    <Sheet title={copy.share.title} closeLabel={copy.close} onClose={onClose}>
      <div className="om-channel__form">
        {link === "" ? <Text as="p">{copy.share.unknown}</Text> : (
          <>
            <Text as="p" size="sm">{copy.share.note}</Text>
            <figure className="om-onb__qr" aria-label={copy.share.qr} data-channel-link={link}>{sharing.renderQr(link)}</figure>
            {showLink ? <code className="om-channel__link" translate="no">{link}</code> : null}
            <Button onClick={() => { void copyLink(); }}><Icon name="copy" size={20} />{copy.share.copy}</Button>
            {share === undefined ? null : <Button variant="primary" onClick={() => { void share({ title: channel.name, url: link }).then((r) => { if (r === "failed") setSaid(copy.problems.failed); }, () => { setSaid(copy.problems.failed); }); }}><Icon name="share" size={20} />{copy.share.send}</Button>}
          </>
        )}
        {said === undefined ? null : <Text as="p" role="status">{said}</Text>}
      </div>
    </Sheet>
  );
}

/** Whether channel alerts can reach this device, asked when the sheet opens. */
function useWatchState(store: ChannelStore): WatchState | undefined {
  const [state, setState] = useState<WatchState>();
  useEffect(() => {
    let live = true;
    void store.watchState().then((s) => { if (live) setState(s); }, () => undefined);
    return () => { live = false; };
  }, [store]);
  return state;
}

function AboutSheet({ store, channel, groups, onClose, onUnfollow, onRemove, onDiscussion, onAsk, onRemovePoster, onStopSharing }: { readonly store: ChannelStore; readonly channel: Channel; readonly groups: ChannelGroups | undefined; readonly onClose: () => void; readonly onUnfollow: () => void; readonly onRemove: () => void; readonly onDiscussion: () => void; readonly onAsk: () => void; readonly onRemovePoster: (keyRef: string) => void; readonly onStopSharing: () => void }) {
  const linked = groups?.list.find((g) => g.id === channel.discussion);
  const prefs = useChannelPrefs();
  const reach = useWatchState(store);
  const alerts = (
    <>
      {reach === "none" || reach === "unfinished" ? <Text as="p" size="sm">{copy.alerts[reach]}</Text> : (
        <ChannelChoice
          label={channel.own ? copy.alerts.own : copy.alerts.follow} value={channel.alerts} setting={channel.own ? prefs.ownAlerts : prefs.followAlerts} warn={!channel.own}
          onChange={(v) => { void store.setAlerts(channel.id, v).catch(() => undefined); }}
        />
      )}
      {reach === "off" ? <Text as="p" size="sm">{copy.alerts.notificationsOff}</Text> : null}
    </>
  );
  return (
    <Sheet title={channel.name === "" ? copy.untitled : channel.name} closeLabel={copy.close} onClose={onClose}>
      <div className="om-channel__actions">
        <Text size="sm">{copy.kind}</Text>
        {channel.description === "" ? null : <Text as="p"><bdi>{channel.description}</bdi></Text>}
        {groups === undefined || channel.discussion === undefined ? null : channel.own ? (
          <Text as="p" size="sm"><bdi>{linked === undefined ? copy.discussion.elsewhere : copy.discussion.linked(groupName(linked))}</bdi></Text>
        ) : linked === undefined ? <Text as="p" size="sm">{copy.discussion.notMember}</Text> : null}
        {groups === undefined || !channel.own ? null : <Button disabled={channel.deleting} onClick={onDiscussion}>{channel.discussion === undefined ? copy.discussion.add : copy.discussion.change}</Button>}
        {channel.own ? (
          <>
            <Text as="h3" size="md" weight="bold">{copy.posters.title}</Text>
            {(channel.posters ?? []).length === 0 ? null : (
              <ul className="om-channel__posters">
                {people(channel.posters ?? []).map((devices) => {
                  const p = devices.find((d) => d.label !== "") ?? devices[0];
                  if (p === undefined) return null;
                  const name = p.label === "" ? copy.posters.unnamed : p.label;
                  return (
                    <li key={p.keyRef}>
                      <bdi>{name}</bdi>
                      {devices.length === 1 ? null : <span>{copy.posters.devices(devices.length)}</span>}
                      <Button variant="quiet" disabled={channel.deleting} aria-label={copy.posters.removeOf(name)} onClick={() => { onRemovePoster(p.keyRef); }}>{copy.posters.remove}</Button>
                    </li>
                  );
                })}
              </ul>
            )}
            <Text as="p" size="sm">{copy.posters.how}</Text>
            {(channel.posters ?? []).length === 0 ? null : alerts}
            {channel.followers === undefined ? null : (
              <>
                <Text as="h3" size="md" weight="bold">{copy.followers.count(channel.followers.count)}</Text>
                {channel.followers.names.length === 0 ? null : (
                  <ul className="om-channel__posters" aria-label={copy.followers.named}>
                    {channel.followers.names.map((n, i) => <li key={`${String(i)}-${n}`}><bdi>{n}</bdi></li>)}
                  </ul>
                )}
                <Text as="p" size="sm">{copy.followers.hint}</Text>
              </>
            )}
            <Button variant="danger" disabled={channel.deleting} onClick={onRemove}>{copy.about.remove}</Button>
          </>
        ) : (
          <>
            {channel.posterServices === undefined ? null : <Text as="p" size="sm">{copy.about.posterServices(channel.posterServices)}</Text>}
            {alerts}
            <ChannelChoice label={copy.showName.label} value={channel.showName} setting={prefs.showName} onChange={(v) => { void store.setShowName(channel.id, v).catch(() => undefined); }} />
            <Text as="p" size="sm">{copy.showName.hint}</Text>
            {channel.posting === undefined ? null : <Text as="p" size="sm">{copy.ask[channel.posting]}</Text>}
            {channel.posting === "listed" ? <Text as="p" size="sm">{copy.ask.unfollowKeeps}</Text> : <Button onClick={onAsk}>{channel.posting === "waiting" ? copy.ask.showLink : copy.ask.open}</Button>}
            {channel.posting === undefined || (channel.posting === "waiting" && !channel.posts.some((p) => p.mine && !p.retracted)) ? null : <Button variant="danger" onClick={onStopSharing}>{copy.ask.stop}</Button>}
            <Button onClick={onUnfollow}>{copy.about.unfollow}</Button>
          </>
        )}
      </div>
    </Sheet>
  );
}

/** The owner names one of their groups as the channel's discussion group, or none. */
function DiscussionSheet({ store, channel, groups, onClose }: { readonly store: ChannelStore; readonly channel: Channel; readonly groups: readonly ChannelGroup[]; readonly onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const remember = useReturnAfterBusy(busy);
  const choose = async (group: string | null): Promise<void> => {
    remember();
    setBusy(true);
    setProblem(undefined);
    try {
      const r = await store.setDiscussion(channel.id, group);
      // Waiting is kept and sent later; the channel page says so.
      if (r.kind !== "refused") { onClose(); return; }
      setProblem(r.problem === "limit" ? copy.discussion.fixed : copy.problems[r.problem]);
    } catch { setProblem(copy.problems.failed); }
    setBusy(false);
  };
  const others = groups.filter((g) => g.id !== channel.discussion);
  return (
    <Sheet title={copy.discussion.title} closeLabel={copy.close} onClose={onClose}>
      <div className="om-channel__actions">
        {copy.discussion.facts.map((f) => <Text key={f} as="p" size="sm">{f}</Text>)}
        {groups.length === 0 ? <Text as="p">{copy.discussion.none}</Text> : others.map((g) => (
          <Button key={g.id} disabled={busy} onClick={() => { void choose(g.id); }}><bdi>{groupName(g)}</bdi></Button>
        ))}
        {channel.discussion === undefined ? null : <Button variant="danger" disabled={busy} onClick={() => { void choose(null); }}>{copy.discussion.remove}</Button>}
        {problem === undefined ? null : <Text as="p" role="alert">{problem}</Text>}
      </div>
    </Sheet>
  );
}

function RemoveSheet({ store, channel, onClose, onRemoved }: { readonly store: ChannelStore; readonly channel: Channel; readonly onClose: () => void; readonly onRemoved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ChannelProblem | undefined>();
  const remember = useReturnAfterBusy(busy);
  const remove = async (): Promise<void> => {
    remember();
    setBusy(true);
    setProblem(undefined);
    try {
      const r = await store.remove(channel.id);
      if (r.problem === undefined) { onRemoved(); return; }
      setProblem(r.problem);
    } catch { setProblem("failed"); }
    setBusy(false);
  };
  return (
    <Sheet title={copy.remove.title} closeLabel={copy.close} onClose={onClose}>
      <div className="om-channel__actions">
        <Text as="p">{copy.remove.body}</Text>
        {problem === undefined ? null : <Text as="p" role="alert">{copy.problems[problem]}</Text>}
        <Button variant="danger" disabled={busy} onClick={() => { void remove(); }}>{busy ? copy.remove.working : copy.remove.confirm}</Button>
      </div>
    </Sheet>
  );
}

function TakeBackSheet({ store, channel, post, onClose, onTakenBack }: { readonly store: ChannelStore; readonly channel: Channel; readonly post: ChannelPost; readonly onClose: () => void; readonly onTakenBack: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ChannelProblem | undefined>();
  const remember = useReturnAfterBusy(busy);
  const takeBack = async (): Promise<void> => {
    remember();
    setBusy(true);
    setProblem(undefined);
    try {
      const r = await store.retract(channel.id, post.postId);
      if (r.kind !== "refused") { onTakenBack(); return; }
      setProblem(r.problem);
    } catch { setProblem("failed"); }
    setBusy(false);
  };
  return (
    <Sheet title={copy.takeBack.title} closeLabel={copy.close} onClose={onClose}>
      <div className="om-channel__actions">
        <Text as="p">{copy.takeBack.body}</Text>
        {problem === undefined ? null : <Text as="p" role="alert">{copy.problems[problem]}</Text>}
        <Button variant="danger" disabled={busy} onClick={() => { void takeBack(); }}>{copy.takeBack.confirm}</Button>
      </div>
    </Sheet>
  );
}

/** The posters by person: keys on one Beacon are one person's devices. */
const people = (posters: readonly Poster[]): Poster[][] => [...posters.reduce((m, p) => m.set(p.beacon, [...(m.get(p.beacon) ?? []), p]), new Map<string, Poster[]>()).values()];

/** A follower asks to post: what others will see, then a link for the owner. */
function AskSheet({ store, channel, sharing, onClose }: { readonly store: ChannelStore; readonly channel: Channel; readonly sharing: ChannelSharing; readonly onClose: () => void }) {
  const [link, setLink] = useState<string | undefined>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | undefined>();
  const [showLink, setShowLink] = useState(false);
  const remember = useReturnAfterBusy(busy);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (link !== undefined) panel.current?.focus({ preventScroll: true }); }, [link]);
  const ask = async (): Promise<void> => {
    remember();
    setBusy(true);
    setSaid(undefined);
    try {
      const r = await store.requestPost(channel.id, name.trim() === "" ? undefined : name.trim());
      if ("link" in r) setLink(r.link);
      else setSaid(copy.problems[r.problem]);
    } catch { setSaid(copy.problems.failed); }
    setBusy(false);
  };
  const share = sharing.share;
  return (
    <Sheet title={copy.ask.title} closeLabel={copy.close} onClose={onClose}>
      {link === undefined ? (
        <div className="om-channel__form">
          {copy.ask.facts.map((f) => <Text key={f} as="p" size="sm">{f}</Text>)}
          <label className="om-onb__field">{copy.ask.publicName}<input className="om-onb__input om-onb__input--text" value={name} maxLength={64} onChange={(e) => { setName(e.target.value); }} /></label>
          {said === undefined ? null : <Text as="p" role="alert">{said}</Text>}
          <Button variant="primary" disabled={busy} onClick={() => { void ask(); }}>{busy ? copy.ask.working : copy.ask.submit}</Button>
        </div>
      ) : (
        <div ref={panel} className="om-channel__form" role="group" aria-label={copy.ask.send} tabIndex={-1}>
          <Text as="p" size="sm">{copy.ask.send}</Text>
          <figure className="om-onb__qr" aria-label={copy.ask.qr} data-channel-link={link}>{sharing.renderQr(link)}</figure>
          {showLink ? <code className="om-channel__link" translate="no">{link}</code> : null}
          <Button onClick={() => { void sharing.copyText(link).then((ok) => { setShowLink(!ok); setSaid(ok ? copy.share.copied : copy.problems.failed); }); }}><Icon name="copy" size={20} />{copy.share.copy}</Button>
          {share === undefined ? null : <Button variant="primary" onClick={() => { void share({ title: channel.name, url: link }).then((r) => { if (r === "failed") setSaid(copy.problems.failed); }, () => { setSaid(copy.problems.failed); }); }}><Icon name="share" size={20} />{copy.share.send}</Button>}
          {said === undefined ? null : <Text as="p" role="status">{said}</Text>}
        </div>
      )}
    </Sheet>
  );
}

/** The owner opened someone's request link. Nothing is granted until confirmed here. */
function AddPosterSheet({ store, link, channel, ready, onClose, onAdded }: { readonly store: ChannelStore; readonly link: string; readonly channel: Channel | undefined; readonly ready: boolean; readonly onClose: () => void; readonly onAdded: (id: string) => void }) {
  const asked = parsePosterLink(link, { allowLoopbackHttp: true });
  const known = channel?.posters?.find((p) => p.beacon === asked?.beacon);
  const [name, setName] = useState(known?.label ?? "");
  const [showName, setShowName] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const remember = useReturnAfterBusy(busy);
  if (channel?.own !== true) {
    return (
      <Sheet title={copy.openLink} closeLabel={copy.close} onClose={onClose}>
        <Text as="p">{ready ? copy.problems.not_yours : copy.open.working}</Text>
      </Sheet>
    );
  }
  const add = async (e: SyntheticEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    remember();
    setBusy(true);
    setProblem(undefined);
    try {
      const r = await store.addPoster(link, name, showName);
      if (r.problem === undefined) { onAdded(channel.id); return; }
      setProblem(copy.problems[r.problem]);
    } catch { setProblem(copy.problems.failed); }
    setBusy(false);
  };
  return (
    <Sheet title={copy.posters.addTitle(channel.name === "" ? copy.untitled : channel.name)} closeLabel={copy.close} onClose={onClose}>
      <form className="om-channel__form" onSubmit={(e) => { void add(e); }}>
        {known === undefined ? null : <Text as="p" size="sm">{copy.posters.again(known.label === "" ? copy.posters.unnamed : known.label)}</Text>}
        {copy.posters.addFacts.map((f) => <Text key={f} as="p" size="sm">{f}</Text>)}
        {asked?.name === undefined ? null : <label><input type="checkbox" checked={showName} onChange={(e) => { setShowName(e.target.checked); }} /><bdi>{copy.posters.showName(asked.name)}</bdi></label>}
        <label className="om-onb__field">{copy.posters.name}<input className="om-onb__input om-onb__input--text" data-sheet-initial value={name} maxLength={64} onChange={(e) => { setName(e.target.value); }} /></label>
        {problem === undefined ? null : <Text as="p" role="alert">{problem}</Text>}
        <Button type="submit" variant="primary" disabled={busy}>{busy ? copy.posters.adding : copy.posters.add}</Button>
      </form>
    </Sheet>
  );
}

function StopSharingSheet({ store, channel, onClose }: { readonly store: ChannelStore; readonly channel: Channel; readonly onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ChannelProblem | undefined>();
  const remember = useReturnAfterBusy(busy);
  const stop = async (): Promise<void> => {
    remember();
    setBusy(true);
    setProblem(undefined);
    try {
      const r = await store.stopServing(channel.id);
      if (r.problem === undefined) { onClose(); return; }
      setProblem(r.problem);
    } catch { setProblem("failed"); }
    setBusy(false);
  };
  return (
    <Sheet title={copy.ask.stopTitle} closeLabel={copy.close} onClose={onClose}>
      <div className="om-channel__actions">
        <Text as="p">{copy.ask.stopBody}</Text>
        {problem === undefined ? null : <Text as="p" role="alert">{copy.problems[problem]}</Text>}
        <Button variant="danger" disabled={busy} onClick={() => { void stop(); }}>{busy ? copy.posters.working : copy.ask.stopConfirm}</Button>
      </div>
    </Sheet>
  );
}

function RemovePosterSheet({ store, channel, poster, onClose }: { readonly store: ChannelStore; readonly channel: Channel; readonly poster: Poster; readonly onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const remember = useReturnAfterBusy(busy);
  const name = poster.label === "" ? copy.posters.unnamed : poster.label;
  const remove = async (): Promise<void> => {
    remember();
    setBusy(true);
    setProblem(undefined);
    try {
      const r = await store.removePoster(channel.id, poster.keyRef);
      if (r.problem === undefined) { onClose(); return; }
      setProblem(copy.problems[r.problem]);
    } catch { setProblem(copy.problems.failed); }
    setBusy(false);
  };
  return (
    <Sheet title={copy.posters.removeTitle(name)} closeLabel={copy.close} onClose={onClose}>
      <div className="om-channel__form">
        <Text as="p">{copy.posters.removeBody}</Text>
        {problem === undefined ? null : <Text as="p" role="alert">{problem}</Text>}
        <Button variant="danger" disabled={busy} onClick={() => { void remove(); }}>{busy ? copy.posters.working : copy.posters.removeConfirm}</Button>
      </div>
    </Sheet>
  );
}
