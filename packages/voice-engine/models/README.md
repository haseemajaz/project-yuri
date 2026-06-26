# Vendored speaker-embedding model

`WasmSpeakerIdentifier` (see `../src/speaker-id.ts`) loads a speaker-verification
model via [transformers.js](https://huggingface.co/docs/transformers.js)
(onnxruntime-web / WASM — no native binary).

## Default

By default it loads **`Xenova/wavlm-base-plus-sv`** from the Hugging Face Hub on
first use and caches it. This is fine for development.

## Offline / packaged builds

For the packaged desktop app you should vendor the model **into this directory**
so the app works offline and never downloads at runtime:

1. Download the model files (`config.json`, `preprocessor_config.json`, and the
   `onnx/` weights) for `Xenova/wavlm-base-plus-sv` into
   `packages/voice-engine/models/Xenova/wavlm-base-plus-sv/`.
2. Construct the identifier with `localModelPath` pointing at this `models/` dir:
   ```ts
   createSpeakerIdentifier({
     enabled: true,
     model: 'Xenova/wavlm-base-plus-sv',
     localModelPath: '/abs/path/to/packages/voice-engine/models',
   });
   ```
   This sets `env.localModelPath` and `env.allowRemoteModels = false`.
3. Ensure electron-builder copies `models/**` into the packaged resources.

## License

`wavlm-base-plus-sv` is derived from Microsoft WavLM (MIT). Record the exact
model revision + license here when vendoring.
