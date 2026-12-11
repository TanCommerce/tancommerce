import { useEffect, useState } from "react";
import { Button } from "./components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "./components/ui/sheet";

type Screenshot = { src: string; title: string; alt: string; group: string };

export function Lightbox() {
  const [screenshots, setScreenshots] = useState<Array<Screenshot>>([]);
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const current = screenshots[index];
  const change = (step: number) =>
    setIndex((value) => (value + step + screenshots.length) % screenshots.length);
  useEffect(() => {
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>(".gallery figure a"));
    const items: Array<Screenshot> = links.map((link) => ({
      src: link.getAttribute("href") ?? "",
      title:
        link.closest("figure")?.querySelector("figcaption")?.textContent?.trim() ?? "Screenshot",
      alt: link.querySelector("img")?.alt ?? "",
      group: link.closest(".gallery")?.previousElementSibling?.textContent?.trim() ?? "Starter",
    }));
    function openImage(event: MouseEvent) {
      const link = links.find(
        (candidate) =>
          Array.from(candidate.querySelectorAll("*")).some((child) => child === event.target) ||
          candidate === event.target,
      );
      if (
        !link ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const next = links.indexOf(link);
      if (next === -1) {
        return;
      }
      event.preventDefault();
      setScreenshots(items);
      setIndex(next);
      setOpen(true);
    }
    document.addEventListener("click", openImage);
    return () => document.removeEventListener("click", openImage);
  }, []);
  if (!current) {
    return null;
  }
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent
        side="top"
        className="lightbox-content"
        showCloseButton={false}
        initialFocus="content"
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            change(-1);
          }
          if (event.key === "ArrowRight") {
            event.preventDefault();
            change(1);
          }
        }}
      >
        <header className="lightbox-header">
          <div>
            <span className="lightbox-group">{current.group}</span>
            <SheetTitle className="lightbox-title">{current.title}</SheetTitle>
          </div>
          <SheetClose
            render={<Button variant="ghost" size="icon-lg" className="lightbox-close" />}
            aria-label="Close screenshot viewer"
          >
            ✕
          </SheetClose>
        </header>
        <SheetDescription className="lightbox-description">
          Use the arrow keys or controls to browse. Press Escape to close.
        </SheetDescription>
        <div className="lightbox-image">
          <img src={current.src} alt={current.alt} />
        </div>
        <div className="lightbox-footer">
          <span aria-live="polite">
            {index + 1} / {screenshots.length}{" "}
            <span className="lightbox-current">· {current.title}</span>
          </span>
          <div className="lightbox-controls">
            <Button variant="outline" onClick={() => change(-1)} aria-label="Previous screenshot">
              ← <span>Previous</span>
            </Button>
            <Button variant="outline" onClick={() => change(1)} aria-label="Next screenshot">
              <span>Next</span> →
            </Button>
            <a href={current.src} target="_blank" rel="noreferrer" className="lightbox-original">
              Open original ↗
            </a>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
