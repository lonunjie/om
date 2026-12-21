import { createContext, useContext } from "react";
import "./conversations.css";

/** The first letter of a name in a quiet circle: enough to tell chats apart at a glance, with no image to load or leak. */
export const initialOf = (name: string): string => {
  const first = Array.from(name.trim())[0];
  return first === undefined ? "?" : first.toLocaleUpperCase();
};

/**
 * Where a screen finds a contact's profile photo (ADR-0357): the host answers with a data URL Core holds, or
 * `undefined` while there is none or it is still loading. `tag` is the summary's `photoTag`, so a changed photo is read
 * again. Without a host, every avatar stays initials.
 */
export type PhotoSource = (conversationId: string, tag: string | undefined) => string | undefined;
export const PhotoSourceContext = createContext<PhotoSource>(() => undefined);
export const usePhotoSource = (): PhotoSource => useContext(PhotoSourceContext);

/** A photo when the person shared one, otherwise their initial. The picture is decoration: the name beside it is the label. */
export const Avatar = ({ name, size = "md", photo }: { readonly name: string; readonly size?: "md" | "lg"; readonly photo?: string | undefined }) =>
  photo === undefined
    ? <span className="om-avatar" data-size={size} aria-hidden="true">{initialOf(name)}</span>
    : <img className="om-avatar om-avatar--photo" data-size={size} src={photo} alt="" aria-hidden="true" decoding="async" draggable={false} />;
