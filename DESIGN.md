# Watermark — design spec

Follows the Least Action persona. One static page: `index.html`, `style.css`, `app.js`, two self-hosted fonts. No build step, no libraries. About 75 KB in total, most of it fonts.

## Views
- **Main page**: one statement, the file list, one action ("Convert N files", then "Save all N"). The whole page is the drop zone.
- **Settings**: a layer that replaces the page (Esc closes). Live preview on the first file in the list, then image, position, size, opacity, colour. Edge gap and photo quality sit behind "More".

## Signal (#FF4F00)
Used only for the "you are here" square beside the list item or action in focus, and beside the "Add a watermark image first." warning. The selected position square is Ink, not Signal.

## Processing
- Photos: canvas → JPEG at the chosen quality (white behind transparent areas).
- Videos: the video plays into a canvas in real time; MediaRecorder records the canvas plus the original sound through Web Audio. MP4 (H.264/AAC) where the browser can write it, WebM otherwise.
- Size and gap are percentages of the media, so the preview matches the output at any resolution.
- Black/white mode keeps a PNG's alpha. For an opaque logo, alpha comes from each pixel's distance from the top-left (background) colour.

## Storage
- Settings: `localStorage["wm.settings"]`.
- Watermark image: IndexedDB `watermark` → store `kv` → key `mark` (`{blob, name}`).
- Bump `?v=N` on `style.css` and `app.js` in `index.html` whenever they change.
