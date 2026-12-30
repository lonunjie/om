import { useEffect, useRef, useState, type ReactNode } from "react";
import { encodePhoto, openPhoto, type PhotoProblem, type PhotoSquare, type PreparedPhoto } from "./photo";
import { PhotoCropper, type PhotoCropCopy } from "./PhotoCropper";
import "./profile.css";

export interface PhotoChooser {
  /** Opens a picked file; the person then chooses the part of it to use. */
  readonly choose: (file: File) => void;
  readonly busy: boolean;
  /** Why the last picture was not taken. */
  readonly problem: PhotoProblem | null;
  /** The crop sheet while a picture is open. Render it anywhere. */
  readonly sheet: ReactNode;
}

/** A picked file, then the person's choice of its square, then the photo ready for Core. Cancel changes nothing. */
export function usePhotoChooser(copy: PhotoCropCopy, onPick: (p: PreparedPhoto) => void): PhotoChooser {
  const [open, setOpen] = useState<ImageBitmap | null>(null);
  const [problem, setProblem] = useState<PhotoProblem | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const held = useRef<ImageBitmap | null>(null);
  const drop = (): void => { held.current?.close(); held.current = null; };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; drop(); }; }, []);

  const choose = (file: File): void => {
    setBusy(true);
    void openPhoto(file).then((r) => {
      if (!mounted.current) { if (typeof r !== "string") r.close(); return; }
      if (typeof r === "string") { setProblem(r); setBusy(false); return; }
      drop();
      held.current = r;
      setProblem(null);
      setOpen(r);
    });
  };
  const cancel = (): void => { setOpen(null); setBusy(false); drop(); };
  const use = (square: PhotoSquare): void => {
    const picture = held.current;
    if (picture === null) return;
    // Taken over here, so a Cancel or an unmount meanwhile does not close it under the encoder.
    held.current = null;
    setOpen(null);
    void encodePhoto(picture, square).then((r) => {
      picture.close();
      if (!mounted.current) return;
      setBusy(false);
      if (typeof r === "string") setProblem(r);
      else onPick(r);
    });
  };
  return { choose, busy, problem, sheet: open === null ? null : <PhotoCropper picture={open} copy={copy} onUse={use} onCancel={cancel} /> };
}
