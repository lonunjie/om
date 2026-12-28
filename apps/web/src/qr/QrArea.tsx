// The app's side of the QR code screen: the branded card, and saving or sharing it as a picture.
import { useRef, type ReactNode } from "react";
import { QrScreen, type InviteSeed, type QrImageActions, type QrScreenProps } from "@om/ui";
import { downloadBytes } from "../core/backupServices";
import { inviteCardCopy } from "../copy/en";
import { cardPng, InviteCard } from "./InviteCard";

type Props = Omit<QrScreenProps, "renderCard" | "image" | "seed"> & { readonly name: string; readonly seed: InviteSeed | null };

const pngFile = (bytes: Uint8Array): File => new File([bytes as Uint8Array<ArrayBuffer>], inviteCardCopy.fileName, { type: "image/png" });

/** Whether this browser's share sheet takes a picture. */
function canSharePictures(): boolean {
  try { return typeof navigator.canShare === "function" && navigator.canShare({ files: [pngFile(new Uint8Array(1))] }); } catch { return false; }
}

export function QrArea({ name, seed, ...props }: Props): ReactNode {
  const card = useRef<SVGSVGElement>(null);
  const link = useRef("");
  const png = async (): Promise<Uint8Array | null> => (card.current === null ? null : cardPng(card.current));
  const image: QrImageActions = {
    save: async () => {
      const bytes = await png();
      if (bytes === null) return false;
      return (await downloadBytes(bytes, inviteCardCopy.fileName)) !== "failed";
    },
    share: canSharePictures() ? async () => {
      const bytes = await png();
      if (bytes === null) return "failed";
      try {
        await navigator.share({ files: [pngFile(bytes)], text: `${props.copy.shareText} ${link.current}` });
        return "shared";
      } catch (e) {
        return e instanceof Error && e.name === "AbortError" ? "cancelled" : "failed";
      }
    } : undefined,
  };
  return (
    <QrScreen
      {...props}
      {...(seed === null ? {} : { seed })}
      image={image}
      renderCard={(value, expiresAt) => {
        link.current = value;
        return <InviteCard ref={card} payload={value} name={name} caption={inviteCardCopy.caption} detail={inviteCardCopy.detail(expiresAt)} />;
      }}
    />
  );
}
