# Transient Topology

*暂态拓扑 · Interactive installation for three screens, a camera and sound*

A visitor stands in front of a mirror. On a smaller screen, six voices begin discussing what they see. By the time they agree on a drawing, the face has disappeared. A mechanism takes its place.

The drawing runs alone for a few seconds. Then it enters a field of other drawings, where a joint may have to wait for a signal from a stranger before it can move. The visitor can walk away. The mechanism keeps negotiating its place.

## Three screens

| Screen | What the visitor encounters | What changes |
| --- | --- | --- |
| A · Observation | Six points of light pass in front of and behind an indigo reflection. Parts of the face slip out of view. | The camera supplies a contour and facial landmarks. A rendered image of the mirror enters the chat. |
| B · Deliberation | A familiar group chat turns measurements into proposals, code, objections and a moving study. The designer speaks in green. | Six roles share a local language model. A review can alter the rules of the drawing before it appears on C. |
| C · Generation | White mechanisms overlap on black. A pulse travels along a connection. Something clicks, moves or falls silent. | Up to 18 mechanisms remain active. New arrivals displace older ones and may inherit fragments of their geometry. |

The title refers to the short life of each arrangement. What survives a face is a set of relations. Even those relations last only until the next arrival changes them.

## Inside the work

- [Measurement](public/mirror-runtime/measurements.js) and [formation](src/screens/face-formation.js) connect the observed face to the drawing. With a complete 478-point observation, 22 selected points collapse into 11 mechanical joints.
- [Generation](src/generation/) turns constrained model output into a drawing program. The visual vocabulary spans 18 families and 54 base forms. The model cannot replace the canvas engine.
- [Admission](server/coordinator.js) waits for the study to play on B before it can join C. A small [Truss program](native/quota/main.truss) checks whether a mechanism may remain independent.
- [Motion](src/world.js) and [sound](src/audio/) share events. The movement of parts, the light passing between them and their contact with the assembly shape the sound.

The installation runs locally. The conversation and exhibition interface retain their original Chinese. See the [installation notes](docs/INSTALLATION.md) for the equipment, software and data lifecycle.

## Publication

This repository documents the artwork for public viewing. **All rights reserved** for the original code, documentation and artistic material. Please obtain written permission before reuse or exhibition. See the [rights notice](LICENSE) and [third-party components](docs/THIRD_PARTY.md).

The public source excludes visitor records, recordings, private production notes and several local runtime assets. It does not contain a complete exhibition build.
