# Local OCR assets

Bundled for offline, on-device OCR of scanned PDFs in the Flutter web build.
No runtime network request or CDN is used.

- `tesseract.min.js`, `worker.min.js`: tesseract.js 7.0.0 (MIT, see LICENSE-tesseract.js.md)
- `tesseract-core-lstm.wasm.js`: tesseract.js-core 6.0.0 LSTM core (Apache-2.0, see LICENSE-tesseract.js-core.txt)
- `eng.traineddata.gz`: Tesseract `4.0.0_fast` English traineddata (Apache-2.0)

OCR quality is best for clear, upright English/Latin-script scans. Low-resolution,
rotated, handwritten, or complex multi-column pages may contain recognition errors.
