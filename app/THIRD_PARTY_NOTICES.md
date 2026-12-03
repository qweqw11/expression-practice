# Third-party components

The local component sources are distributed under MIT licenses.

## Speech analysis

- Silero VAD, MIT: https://github.com/snakers4/silero-vad . The unmodified ONNX model is bundled at `server/models/silero-vad/silero_vad.onnx`, pinned to v6.2.1 / commit `7e30209a3e901f9842f81b225f3e93d8199902b1`. SHA-256, source location and the full upstream license are preserved in the same directory. The local Node adapter uses its documented recurrent-state/context interface and implements this application's interval selection; it does not include the upstream Python runtime.
- ONNX Runtime / onnxruntime-node, MIT: https://github.com/microsoft/onnxruntime . Package version is locked in package-lock.json; native binaries stay in project node_modules. CPU execution only.
- Qwen3.8-Omni-Flash and Paraformer are remote Alibaba Cloud APIs, not bundled models. API documentation: https://help.aliyun.com/zh/model-studio/qwen-omni and https://help.aliyun.com/zh/model-studio/paraformer-client-events . Voice prompts and evidence rules are written for this application.

Resume parsing uses installed packages (not copied into the browser bundle):

- PDF.js / pdfjs-dist (Apache-2.0), https://github.com/mozilla/pdf.js
- Mammoth (BSD-2-Clause), https://github.com/mwilliamson/mammoth.js
- word-extractor (MIT), https://github.com/morungos/node-word-extractor
- Tesseract.js (Apache-2.0), https://github.com/naptha/tesseract.js
- @napi-rs/canvas (MIT), https://github.com/Brooooooklyn/canvas
- @tesseract.js-data/chi_sim and @tesseract.js-data/eng language packages (MIT package metadata), https://github.com/naptha/tessdata

Original package licenses and language data remain in node_modules; their dependency versions are locked in package-lock.json.

Independent DOC compatibility fixtures `server/fixtures/word-extractor/test01.doc` and `test16.doc` come from node-word-extractor commit `d971d9f69056245ae129bd2ce31436d518293854`. Source URLs and SHA-256 hashes are in the adjacent `source.json`; the upstream MIT license is preserved in `LICENSE`. Generated fictional Chinese fixtures are defined separately in `server/fixtures/resume-samples.mjs`.

## shadcn/ui

Source: https://ui.shadcn.com/r/styles/new-york/

Local changes: Button, Input, Textarea, Badge and Dialog. Local relative imports and theme styling.

```text
MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## ElevenLabs UI

Source: https://github.com/elevenlabs/ui/tree/main/apps/www/registry/elevenlabs-ui/ui

Local changes: LiveWaveform. Added an external mediaStream input, preserved caller-owned tracks, and guarded pending microphone setup after cleanup.

```text
MIT License

Copyright (c) 2025 Eleven Labs Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
