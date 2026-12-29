# Transient Topology

*暂态拓扑 · Interactive installation for three screens, a camera and sound*

![An obscured reflection in blue, a group chat with code and a moving study, and a field of linked white mechanisms.](docs/stills/three-screens.jpg)

*The three screens during a studio run, 13 December 2026.*

A visitor stands in front of a mirror. On a smaller screen, six voices begin discussing what they see. By the time they agree on a drawing, the face has disappeared. A mechanism takes its place.

The drawing runs alone for a few seconds. Then it enters a field of other drawings, where a joint may have to wait for a signal from a stranger before it can move. The visitor can walk away. The mechanism keeps negotiating its place.

## Three screens

| Screen | What the visitor encounters | What changes |
| --- | --- | --- |
| A · Observation | Six points of light pass in front of and behind an indigo reflection. Parts of the face slip out of view. | The camera supplies a contour and facial landmarks. A rendered image of the mirror enters the chat. |
| B · Deliberation | A familiar group chat turns measurements into proposals, code, objections and a moving study. The designer speaks in green. | Six roles share a local language model. A review can alter the rules of the drawing before it appears on C. |
| C · Generation | White mechanisms overlap on black. A pulse travels along a connection. Something clicks, moves or falls silent. | Up to 18 mechanisms remain active. New arrivals displace older ones and may inherit fragments of their geometry. |

The title refers to the short life of each arrangement. What survives a face is a set of relations. Even those relations last only until the next arrival changes them.

## One drawing, from B to C

<p align="center">
  <img src="docs/stills/landmarks.jpg" width="32%" alt="White points mark the brows, eyes, nose and mouth.">
  <img src="docs/stills/collapse.jpg" width="32%" alt="Lines cross the fading face as points from different features converge.">
  <img src="docs/stills/mechanism.jpg" width="32%" alt="The points open out into a tilted mesh with two bright pivots.">
</p>

*Screen B · Study 115, over 2.3 seconds.* Points from different parts of the face meet. The outline fades, leaving a set of joints that can move together.

![A bright mesh enters from the lower left, linked by an angular line to the mechanisms already on screen.](docs/stills/assembly.jpg)

*Screen C · Eighteen seconds later.* The same mesh enters at the lower left. A line now runs from one of its joints to another drawing.

## Inside the work

- [Measurement](public/mirror-runtime/measurements.js) and [formation](src/screens/face-formation.js) connect the observed face to the drawing. With a complete 478-point observation, 22 selected points collapse into 11 mechanical joints.
- [Generation](src/generation/) turns constrained model output into a drawing program. The visual vocabulary spans 18 families and 54 base forms. The model cannot replace the canvas engine.
- [Admission](server/coordinator.js) waits for the study to play on B before it can join C. A small [Truss program](native/quota/main.truss) checks whether a mechanism may remain independent.
- [Motion](src/world.js) and [sound](src/audio/) share events. The movement of parts, the light passing between them and their contact with the assembly shape the sound.

The installation runs locally. The conversation and exhibition interface retain their original Chinese. See the [installation notes](docs/INSTALLATION.md) for the equipment, software and data lifecycle.

## Publication

This repository documents the artwork for public viewing. **All rights reserved** for the original code, documentation and artistic material. Please obtain written permission before reuse or exhibition. See the [rights notice](LICENSE) and [third-party components](docs/THIRD_PARTY.md).

The public source excludes visitor records, full recordings, private production notes and several local runtime assets. It does not contain a complete exhibition build.
