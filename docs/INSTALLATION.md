# Installation notes

The work uses one computer, three displays, a camera and an audio output. The target configuration is a Mac mini with Apple silicon and 16 GB of unified memory. Three Chrome windows face the audience. A separate control page can stay behind them.

## Viewing sequence

A portrait display carries the mirror, with the camera just above it. A smaller portrait display carries the group chat. The landscape display carries the drawing. The chat sits between the scale of a face and the scale of a collective.

| Page | Function |
| --- | --- |
| `/a.html` | Camera, depth, six lights and a rendered mirror |
| `/b.html` | Capture, measurement, direction, generation, review and arrangement |
| `/c.html` | Shared 2D field, connected motion and sound events |
| `/admin.html` | Operator controls, audio activation and recovery |
| `/composition.html` | A study of the field with synthetic inputs and preset arrangements |
| `/specimens.html` | The 54 base forms in isolation |

During a live round, B presents the rendered mirror image for at least 2.2 seconds. If the review changes the drawing, B shows the difference before the final preview. The preview must play for eight seconds and at least 24 frames. C acknowledges the arrival after rendering it.

## Software

The exhibition uses Node.js 22.12 or newer in the 22.x line, Chrome, Ollama and a local copy of Qwen3.5 4B. The six roles share one model. A coordinator assigns the turns and checks proposals against the current state of the work.

MediaPipe supplies landmarks. ONNX Runtime Web uses WebGPU for depth processing on compatible hardware. The main drawing uses p5.js and Canvas 2D. The native Truss check covers one decision about independent placement. A JavaScript implementation takes over if the check is unavailable or disagrees.

The operator enables audio on the control page. Screen C supplies the events. The work includes brief full-screen inversions and abrupt changes in brightness.

## Production workflow

These commands document the artist's local setup. The full installation requires the [local assets](THIRD_PARTY.md) omitted from this edition.

| Command | Purpose |
| --- | --- |
| `npm ci` | Install the locked JavaScript dependencies |
| `npm test` | Check the software contracts, including the presentation sequence |
| `npm run test:benchmark` | Check the benchmark evaluators |
| `npm run build` | Build the browser pages with Vite |
| `bash scripts/start-exhibition.sh --check` | Check local files and the Ollama model tag |
| `bash scripts/start-exhibition.sh` | Build and supervise the local exhibition server on port 18130 |

Opening the live mirror or the combined recording page can activate the camera. The composition study uses synthetic geometry and does not require a camera or a language model.

## What remains after a visitor leaves

The camera frame stays in the browser. The chat receives an image of the rendered mirror, which can still show a recognizable person. The server retains up to four such images in memory for about two minutes. The installation does not perform identity matching.

Contours, geometry, model exchanges, generated programs and checkpoints can persist on the exhibition computer. The default storage directory is `data/`. Rehearsals use a separate directory set through `ART_DATA_DIR`. Live data and recordings are excluded from this publication.
